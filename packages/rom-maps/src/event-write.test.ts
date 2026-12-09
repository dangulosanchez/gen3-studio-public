import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  bgEventFields,
  OBJECT_EVENT_FIELDS,
  prepareEventWrites,
  WARP_EVENT_FIELDS,
  type EventFieldDefinition
} from './event-write'
import { BgEventKind } from './events'
import { MapWriteError } from './map-write'

const EVENT_OFFSET = 0x100

function rom(bytes: Record<number, number> = {}): RomImage {
  const buffer = new Uint8Array(0x400)
  for (const [offset, value] of Object.entries(bytes)) buffer[Number(offset)] = value
  return RomImage.from(buffer)
}

function field(key: string): EventFieldDefinition {
  const found = OBJECT_EVENT_FIELDS.find((candidate) => candidate.key === key)
  if (!found) throw new Error(`No object field ${key}`)
  return found
}

describe('prepareEventWrites', () => {
  it('writes a byte field at its own offset', () => {
    const writes = prepareEventWrites(rom(), EVENT_OFFSET, [
      { field: field('elevation'), value: 3 }
    ])

    expect(writes).toEqual([
      { offset: EVENT_OFFSET + 8, bytes: Uint8Array.of(3), reason: 'Set Elevation to 3' }
    ])
  })

  it('writes a 16-bit field little-endian', () => {
    const [write] = prepareEventWrites(rom(), EVENT_OFFSET, [
      { field: field('flagId'), value: 0x364 }
    ])

    expect(write.offset).toBe(EVENT_OFFSET + 20)
    expect([...write.bytes]).toEqual([0x64, 0x03])
  })

  it('joins adjacent bytes into one patch', () => {
    // X and Y are neighbouring 16-bit fields, so four bytes become one write.
    const writes = prepareEventWrites(rom(), EVENT_OFFSET, [
      { field: field('x'), value: 1 },
      { field: field('y'), value: 2 }
    ])

    expect(writes).toHaveLength(1)
    expect([...writes[0].bytes]).toEqual([1, 0, 2, 0])
  })

  it('keeps both movement range nibbles when they are edited together', () => {
    // Both live in one byte. Prepared independently, the second would read the
    // original and discard the first.
    const writes = prepareEventWrites(rom(), EVENT_OFFSET, [
      { field: field('movementRangeX'), value: 1 },
      { field: field('movementRangeY'), value: 2 }
    ])

    expect(writes).toHaveLength(1)
    expect([...writes[0].bytes]).toEqual([0x21])
  })

  it('leaves the other nibble alone when only one is edited', () => {
    const source = rom({ [EVENT_OFFSET + 10]: 0x21 })

    const [write] = prepareEventWrites(source, EVENT_OFFSET, [
      { field: field('movementRangeX'), value: 5 }
    ])

    expect([...write.bytes]).toEqual([0x25])
  })

  it('drops a change that leaves the byte as it was', () => {
    const source = rom({ [EVENT_OFFSET + 8]: 3 })

    expect(
      prepareEventWrites(source, EVENT_OFFSET, [{ field: field('elevation'), value: 3 }])
    ).toEqual([])
  })

  it('produces patches that never overlap', () => {
    const writes = prepareEventWrites(
      rom(),
      EVENT_OFFSET,
      OBJECT_EVENT_FIELDS.map((entry) => ({
        field: entry,
        value: entry.key === 'localId' ? 1 : 1
      }))
    )

    for (let index = 1; index < writes.length; index += 1) {
      const previous = writes[index - 1]
      expect(previous.offset + previous.bytes.byteLength).toBeLessThanOrEqual(writes[index].offset)
    }
  })

  it('refuses a value outside the field range', () => {
    expect(() =>
      prepareEventWrites(rom(), EVENT_OFFSET, [{ field: field('elevation'), value: 16 }])
    ).toThrow(MapWriteError)
    expect(() =>
      prepareEventWrites(rom(), EVENT_OFFSET, [{ field: field('localId'), value: 0 }])
    ).toThrow(/between 1 and 255/u)
  })

  it('refuses a value that is not whole', () => {
    expect(() =>
      prepareEventWrites(rom(), EVENT_OFFSET, [{ field: field('x'), value: 1.5 }])
    ).toThrow(MapWriteError)
  })
})

describe('field inventories', () => {
  it('never exposes a pointer field', () => {
    const all = [
      ...OBJECT_EVENT_FIELDS,
      ...WARP_EVENT_FIELDS,
      ...bgEventFields(BgEventKind.ScriptFacingAny),
      ...bgEventFields(BgEventKind.HiddenItem)
    ]

    // A script address is a reference; repointing belongs to the reference
    // graph, not to a field edit.
    expect(all.some((entry) => entry.key.toLowerCase().includes('script'))).toBe(false)
  })

  it('offers a background event only the fields its kind actually has', () => {
    const script = bgEventFields(BgEventKind.ScriptFacingAny).map((entry) => entry.key)
    const item = bgEventFields(BgEventKind.HiddenItem).map((entry) => entry.key)
    const base = bgEventFields(BgEventKind.SecretBase).map((entry) => entry.key)

    expect(script).toEqual(['x', 'y', 'elevation'])
    expect(item).toContain('hiddenItemId')
    expect(base).toContain('secretBaseId')
    // The kind byte selects how the payload is read, so it is not editable.
    expect([...script, ...item, ...base]).not.toContain('kind')
  })

  it('keeps every field inside its record', () => {
    for (const entry of OBJECT_EVENT_FIELDS) expect(entry.offset).toBeLessThan(24)
    for (const entry of WARP_EVENT_FIELDS) expect(entry.offset).toBeLessThan(8)
    for (const entry of bgEventFields(BgEventKind.HiddenItem)) expect(entry.offset).toBeLessThan(12)
  })
})
