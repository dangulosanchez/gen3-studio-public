import { describe, expect, it } from 'vitest'
import {
  appendEventRecord,
  eventArrayShape,
  MAX_EVENTS_PER_ARRAY,
  removeEventRecord
} from './event-array'
import { OBJECT_EVENT_SIZE, WARP_EVENT_SIZE } from './events'

/**
 * Growing and shrinking an event array.
 *
 * Pure, and worth testing hard: this is the first thing in the map editor that
 * makes a structure a different size, and every mistake it can make is one that
 * writes a plausible-looking record in the wrong place.
 */

/** An array of `count` records with a recognisable byte in each. */
function arrayOf(count: number, stride: number): Uint8Array {
  const bytes = new Uint8Array(count * stride)
  for (let index = 0; index < count; index += 1) bytes[index * stride] = index + 1
  return bytes
}

describe('appendEventRecord', () => {
  it('adds exactly one record and leaves the existing ones untouched', () => {
    const existing = arrayOf(3, OBJECT_EVENT_SIZE)

    const grown = appendEventRecord(existing, 'object', { localId: 4 })

    expect(grown.bytes.length).toBe(4 * OBJECT_EVENT_SIZE)
    expect(grown.count).toBe(4)
    expect(grown.index).toBe(3)
    expect([...grown.bytes.subarray(0, existing.length)]).toEqual([...existing])
  })

  it('encodes fields at the offsets the record format declares', () => {
    // localId is byte 0, graphicsId byte 1, x a 16-bit value at byte 4.
    const grown = appendEventRecord(new Uint8Array(0), 'object', {
      localId: 7,
      graphicsId: 0x2a,
      x: 0x0140,
      y: 9
    })

    expect(grown.bytes[0]).toBe(7)
    expect(grown.bytes[1]).toBe(0x2a)
    expect(grown.bytes[4] | (grown.bytes[5] << 8)).toBe(0x0140)
    expect(grown.bytes[6] | (grown.bytes[7] << 8)).toBe(9)
  })

  it('packs both movement ranges into the byte they share', () => {
    // The nibble encodings are the reason this module reuses `encodeField`
    // rather than carrying its own switch: written independently, the second
    // would read a zero and wipe the first.
    const grown = appendEventRecord(new Uint8Array(0), 'object', {
      movementRangeX: 3,
      movementRangeY: 2
    })

    expect(grown.bytes[10]).toBe(0x23)
  })

  it('leaves unspecified fields at zero', () => {
    const grown = appendEventRecord(new Uint8Array(0), 'object', { localId: 1 })

    // Zero is a real value for every optional field: no visibility flag means
    // always shown, and a null script is one the game skips.
    expect([...grown.bytes.subarray(2, 4)]).toEqual([0, 0])
    expect(grown.bytes[20] | (grown.bytes[21] << 8)).toBe(0)
  })

  it('appends rather than inserts, so nothing already there is renumbered', () => {
    // Warps are addressed by index from other maps. A record placed anywhere
    // but the end would silently redirect every warp pointing past it.
    const existing = arrayOf(3, WARP_EVENT_SIZE)

    const grown = appendEventRecord(existing, 'warp', { x: 5 })

    expect(grown.index).toBe(3)
    for (let index = 0; index < 3; index += 1) {
      expect(grown.bytes[index * WARP_EVENT_SIZE]).toBe(index + 1)
    }
  })

  it('starts a copy from the template, pointer included, and lays the values over it', () => {
    const original = new Uint8Array(OBJECT_EVENT_SIZE)
    original[0] = 3 // local id
    original[1] = 0x2a // graphics
    original.set([0x1c, 0x7f, 0x1f, 0x08], 16) // script pointer, which no field carries

    const grown = appendEventRecord(new Uint8Array(0), 'object', { localId: 9, x: 6 }, 0, original)

    expect(grown.bytes[0]).toBe(9)
    expect(grown.bytes[1]).toBe(0x2a)
    expect(grown.bytes[4]).toBe(6)
    expect([...grown.bytes.subarray(16, 20)]).toEqual([0x1c, 0x7f, 0x1f, 0x08])
  })

  it('refuses a field the record does not have', () => {
    expect(() => appendEventRecord(new Uint8Array(0), 'warp', { graphicsId: 1 })).toThrow(
      /no graphicsId field/u
    )
  })

  it('refuses a value outside the field range', () => {
    expect(() => appendEventRecord(new Uint8Array(0), 'object', { elevation: 99 })).toThrow(
      /between 0 and 15/u
    )
  })

  it('refuses to grow past what a one-byte count can hold', () => {
    const full = arrayOf(MAX_EVENTS_PER_ARRAY, OBJECT_EVENT_SIZE)

    expect(() => appendEventRecord(full, 'object', {})).toThrow(/more than 255/u)
  })

  it('refuses an array that is not a whole number of records', () => {
    expect(() => appendEventRecord(new Uint8Array(OBJECT_EVENT_SIZE + 3), 'object', {})).toThrow(
      /whole number/u
    )
  })
})

describe('removeEventRecord', () => {
  it('takes out the named record and closes the gap', () => {
    const existing = arrayOf(4, WARP_EVENT_SIZE)

    const shrunk = removeEventRecord(existing, 'warp', 1)

    expect(shrunk.count).toBe(3)
    expect(shrunk.bytes.length).toBe(3 * WARP_EVENT_SIZE)
    // 1, 3, 4 — record 2 is gone and the rest moved down.
    expect([0, 1, 2].map((index) => shrunk.bytes[index * WARP_EVENT_SIZE])).toEqual([1, 3, 4])
  })

  it('removes the last record without disturbing any other', () => {
    const existing = arrayOf(3, OBJECT_EVENT_SIZE)

    const shrunk = removeEventRecord(existing, 'object', 2)

    expect([...shrunk.bytes]).toEqual([...existing.subarray(0, 2 * OBJECT_EVENT_SIZE)])
  })

  it('empties an array of one', () => {
    const shrunk = removeEventRecord(arrayOf(1, OBJECT_EVENT_SIZE), 'object', 0)

    expect(shrunk.count).toBe(0)
    expect(shrunk.bytes.length).toBe(0)
  })

  it('refuses an index the array does not have', () => {
    const existing = arrayOf(2, OBJECT_EVENT_SIZE)

    expect(() => removeEventRecord(existing, 'object', 2)).toThrow(/no person 2 to remove/iu)
    expect(() => removeEventRecord(existing, 'object', -1)).toThrow(/no person/iu)
  })

  it('round-trips with append for every kind', () => {
    // Adding then removing the record that was added must give back exactly the
    // bytes we started with, whatever the stride and field layout.
    for (const kind of ['object', 'warp', 'coord', 'background'] as const) {
      const stride = eventArrayShape(kind).stride
      const existing = arrayOf(3, stride)

      const grown = appendEventRecord(existing, kind, {})
      const back = removeEventRecord(grown.bytes, kind, grown.index)

      expect([...back.bytes]).toEqual([...existing])
      expect(back.count).toBe(3)
    }
  })
})
