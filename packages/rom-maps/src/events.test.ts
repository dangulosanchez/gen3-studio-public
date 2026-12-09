import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  BgEventKind,
  isDynamicWarp,
  readMapEvents,
  WARP_DESTINATION_NONE,
  type MapEvents
} from './events'
import type { MapHeader } from './map-header'

/**
 * Decoding a map's four event arrays.
 *
 * The interesting part is not the field offsets but the shapes around them: a
 * background event's meaning depends on its kind byte, a warp stores its
 * destination map *before* its group, and a hack can leave any one array
 * pointing nowhere without that costing the other three.
 */

const ROM_SIZE = 0x1000
const EVENTS_OFFSET = 0x100
const OBJECTS_OFFSET = 0x200
const WARPS_OFFSET = 0x300
const COORDS_OFFSET = 0x400
const BG_OFFSET = 0x500

/** A GBA pointer for a ROM offset in the synthetic image. */
function pointer(offset: number): number {
  return 0x08000000 + offset
}

interface Arrays {
  readonly objects?: readonly number[][]
  readonly warps?: readonly number[][]
  readonly coords?: readonly number[][]
  readonly bgEvents?: readonly number[][]
  /** Overrides a pointer to test an array that does not address the ROM. */
  readonly brokenPointers?: Partial<Record<'objects' | 'warps' | 'coords' | 'bg', number>>
}

/**
 * A ROM holding one `MapEvents` header and whichever arrays a test supplies.
 *
 * Records are given as byte lists so a test states the exact bytes it is
 * asserting about, rather than encoding them through the same code under test.
 */
function build(arrays: Arrays): { rom: RomImage; header: MapHeader } {
  const bytes = new Uint8Array(ROM_SIZE)
  const view = new DataView(bytes.buffer)

  const groups = [
    { records: arrays.objects ?? [], at: OBJECTS_OFFSET, countAt: 0, pointerAt: 4, key: 'objects' },
    { records: arrays.warps ?? [], at: WARPS_OFFSET, countAt: 1, pointerAt: 8, key: 'warps' },
    { records: arrays.coords ?? [], at: COORDS_OFFSET, countAt: 2, pointerAt: 12, key: 'coords' },
    { records: arrays.bgEvents ?? [], at: BG_OFFSET, countAt: 3, pointerAt: 16, key: 'bg' }
  ] as const

  for (const group of groups) {
    bytes[EVENTS_OFFSET + group.countAt] = group.records.length
    const override = arrays.brokenPointers?.[group.key]
    view.setUint32(EVENTS_OFFSET + group.pointerAt, override ?? pointer(group.at), true)

    let cursor = group.at
    for (const record of group.records) {
      bytes.set(record, cursor)
      cursor += record.length
    }
  }

  const header = { events: pointer(EVENTS_OFFSET) } as MapHeader
  return { rom: RomImage.from(bytes), header }
}

/** A 24-byte object event with the fields a test cares about filled in. */
function objectEvent(fields: {
  localId?: number
  graphicsId?: number
  x?: number
  y?: number
  elevation?: number
  movementRange?: number
  script?: number
  flagId?: number
}): number[] {
  const record = new Uint8Array(24)
  const view = new DataView(record.buffer)
  record[0] = fields.localId ?? 0
  record[1] = fields.graphicsId ?? 0
  view.setInt16(4, fields.x ?? 0, true)
  view.setInt16(6, fields.y ?? 0, true)
  record[8] = fields.elevation ?? 0
  record[10] = fields.movementRange ?? 0
  view.setUint32(16, fields.script ?? 0, true)
  view.setUint16(20, fields.flagId ?? 0, true)
  return [...record]
}

/** An 8-byte warp. Note the stored order: map number, then map group. */
function warp(x: number, y: number, warpId: number, number: number, group: number): number[] {
  const record = new Uint8Array(8)
  new DataView(record.buffer).setInt16(0, x, true)
  new DataView(record.buffer).setInt16(2, y, true)
  record[4] = 0
  record[5] = warpId
  record[6] = number
  record[7] = group
  return [...record]
}

/** A 12-byte background event: coords, elevation, kind, then a union word. */
function bgEvent(kind: number, payload: number): number[] {
  const record = new Uint8Array(12)
  const view = new DataView(record.buffer)
  view.setInt16(0, 3, true)
  view.setInt16(2, 4, true)
  record[4] = 1
  record[5] = kind
  view.setUint32(8, payload, true)
  return [...record]
}

function read(arrays: Arrays): MapEvents {
  const { rom, header } = build(arrays)
  return readMapEvents(rom, header)
}

describe('object events', () => {
  it('decodes the fields a mapper edits', () => {
    const events = read({
      objects: [
        objectEvent({
          localId: 3,
          graphicsId: 0x2b,
          x: 9,
          y: 12,
          elevation: 3,
          script: pointer(0x800),
          flagId: 0x1f4
        })
      ]
    })

    expect(events.objects).toHaveLength(1)
    expect(events.objects[0]).toMatchObject({
      localId: 3,
      graphicsId: 0x2b,
      x: 9,
      y: 12,
      elevation: 3,
      script: pointer(0x800),
      flagId: 0x1f4
    })
  })

  it('splits the movement range byte into low X and high Y', () => {
    // One byte holds both, and an editor that writes one must not lose the
    // other. 0x52 is Y=5, X=2.
    const events = read({ objects: [objectEvent({ movementRange: 0x52 })] })

    expect(events.objects[0].movementRangeX).toBe(2)
    expect(events.objects[0].movementRangeY).toBe(5)
  })

  it('reads coordinates as signed', () => {
    // Object coordinates are s16 in the struct; a map can place one off-grid.
    const events = read({ objects: [objectEvent({ x: -1, y: -3 })] })

    expect([events.objects[0].x, events.objects[0].y]).toEqual([-1, -3])
  })

  it('records where each record starts, so it can be written in place', () => {
    const events = read({ objects: [objectEvent({}), objectEvent({})] })

    expect(events.objects[0].recordOffset).toBe(OBJECTS_OFFSET)
    expect(events.objects[1].recordOffset).toBe(OBJECTS_OFFSET + 24)
  })

  it('keeps the raw bytes alongside the decoded fields', () => {
    const record = objectEvent({ localId: 7, graphicsId: 9 })
    const events = read({ objects: [record] })

    expect([...events.objects[0].raw]).toEqual(record)
  })
})

describe('warps', () => {
  it('reads the destination map number before its group', () => {
    // The stored order is number-then-group, which is the reverse of how the
    // pair is written everywhere else. Swapping them silently sends the player
    // to a real but wrong map.
    const events = read({ warps: [warp(5, 6, 2, 16, 0)] })

    expect(events.warps[0].destination).toEqual({ group: 0, number: 16 })
    expect(events.warps[0].destinationWarpId).toBe(2)
  })

  it('recognises a runtime destination as valid data, not a broken link', () => {
    // 0x7F in group and map means the game picks the destination — escape rope
    // returns and similar. A clean ROM has 45 of them.
    const events = read({
      warps: [warp(1, 1, WARP_DESTINATION_NONE, WARP_DESTINATION_NONE, WARP_DESTINATION_NONE)]
    })

    expect(isDynamicWarp(events.warps[0])).toBe(true)
    expect(events.issues).toEqual([])
  })

  it('does not call an ordinary warp dynamic', () => {
    const events = read({ warps: [warp(1, 1, 0, 16, 0)] })

    expect(isDynamicWarp(events.warps[0])).toBe(false)
  })
})

describe('background events', () => {
  it('reads every script-facing kind as a script', () => {
    const kinds = [
      BgEventKind.ScriptFacingAny,
      BgEventKind.ScriptFacingNorth,
      BgEventKind.ScriptFacingSouth,
      BgEventKind.ScriptFacingEast,
      BgEventKind.ScriptFacingWest
    ]
    const events = read({ bgEvents: kinds.map((kind) => bgEvent(kind, pointer(0x900))) })

    expect(events.bgEvents).toHaveLength(kinds.length)
    for (const event of events.bgEvents) {
      expect(event.type).toBe('script')
      if (event.type === 'script') expect(event.script).toBe(pointer(0x900))
    }
  })

  it('splits a hidden item into its item and its hidden-item id', () => {
    // The union word is two u16s here, not one pointer.
    const events = read({ bgEvents: [bgEvent(BgEventKind.HiddenItem, 0x00230011)] })
    const event = events.bgEvents[0]

    expect(event.type).toBe('hidden-item')
    if (event.type === 'hidden-item') {
      expect(event.itemId).toBe(0x0011)
      expect(event.hiddenItemId).toBe(0x0023)
    }
  })

  it('reads a secret base id', () => {
    const events = read({ bgEvents: [bgEvent(BgEventKind.SecretBase, 0x1234)] })
    const event = events.bgEvents[0]

    expect(event.type).toBe('secret-base')
    if (event.type === 'secret-base') expect(event.secretBaseId).toBe(0x1234)
  })

  it('keeps an unrecognised kind as raw payload rather than guessing', () => {
    // A hack may define its own kinds. Interpreting one as a script pointer
    // would present a number as an address and invite a jump to nowhere.
    const events = read({ bgEvents: [bgEvent(9, 0xdeadbeef)] })
    const event = events.bgEvents[0]

    expect(event.type).toBe('unknown')
    if (event.type === 'unknown') expect(event.payload).toBe(0xdeadbeef)
  })

  it('shares the common fields across every kind', () => {
    const events = read({ bgEvents: [bgEvent(BgEventKind.HiddenItem, 0)] })

    expect(events.bgEvents[0]).toMatchObject({ x: 3, y: 4, elevation: 1 })
  })
})

describe('coordinate events', () => {
  it('decodes the variable test that fires the script', () => {
    const record = new Uint8Array(16)
    const view = new DataView(record.buffer)
    view.setInt16(0, 7, true)
    view.setInt16(2, 8, true)
    record[4] = 3
    view.setUint16(6, 0x4001, true)
    view.setUint16(8, 2, true)
    view.setUint32(12, pointer(0xa00), true)

    const events = read({ coords: [[...record]] })

    expect(events.coordEvents[0]).toMatchObject({
      x: 7,
      y: 8,
      elevation: 3,
      triggerVariable: 0x4001,
      comparisonValue: 2,
      script: pointer(0xa00)
    })
  })
})

describe('surviving damaged data', () => {
  it('returns nothing at all when the event header does not address the ROM', () => {
    const bytes = new Uint8Array(ROM_SIZE)
    const header = { events: 0 } as MapHeader
    const events = readMapEvents(RomImage.from(bytes), header)

    expect(events.objects).toEqual([])
    expect(events.warps).toEqual([])
    expect(events.invalidKinds.size).toBe(0)
    expect(events.issues).toEqual([])
  })

  it('reports a non-null event header that does not address the ROM', () => {
    const bytes = new Uint8Array(ROM_SIZE)
    const header = { events: pointer(ROM_SIZE + 4) } as MapHeader
    const events = readMapEvents(RomImage.from(bytes), header)

    expect(events.invalidKinds).toEqual(new Set(['objects', 'warps', 'coordEvents', 'bgEvents']))
    expect(events.issues[0].detail).toContain('Event header')
  })

  it('costs one array, not the whole map, when a pointer is bad', () => {
    // A hack can leave one array pointing at nothing. The other three are
    // still readable and a mapper should still see them.
    const events = read({
      objects: [objectEvent({ localId: 1 })],
      warps: [warp(1, 1, 0, 16, 0)],
      bgEvents: [bgEvent(BgEventKind.HiddenItem, 0x00230011)],
      brokenPointers: { objects: 0 }
    })

    expect(events.objects).toEqual([])
    expect(events.invalidKinds.has('objects')).toBe(true)
    expect(events.issues).toHaveLength(1)
    expect(events.issues[0].root).toBe('events')

    // The arrays that were fine are still there.
    expect(events.warps).toHaveLength(1)
    expect(events.warps[0].destination).toEqual({ group: 0, number: 16 })
    expect(events.bgEvents).toHaveLength(1)
  })

  it('reports an array that runs past the end of the ROM', () => {
    const events = read({
      objects: [objectEvent({})],
      brokenPointers: { objects: pointer(ROM_SIZE - 8) }
    })

    expect(events.objects).toEqual([])
    expect(events.issues[0].detail).toContain('Object event')
  })

  it('rejects an array that overlaps its own event header', () => {
    const events = read({
      objects: [objectEvent({ localId: 1 })],
      warps: [warp(1, 1, 0, 16, 0)],
      brokenPointers: { objects: pointer(EVENTS_OFFSET - 12) }
    })

    expect(events.objects).toEqual([])
    expect(events.invalidKinds).toEqual(new Set(['objects']))
    expect(events.issues[0].detail).toContain('overlaps its own event header')
    expect(events.warps).toHaveLength(1)
  })

  it('rejects both arrays when sibling ranges overlap, while preserving the others', () => {
    const events = read({
      objects: [objectEvent({ localId: 1 })],
      warps: [warp(1, 1, 0, 16, 0)],
      bgEvents: [bgEvent(BgEventKind.HiddenItem, 0x00230011)],
      brokenPointers: { warps: pointer(OBJECTS_OFFSET + 8) }
    })

    expect(events.objects).toEqual([])
    expect(events.warps).toEqual([])
    expect(events.invalidKinds).toEqual(new Set(['objects', 'warps']))
    expect(events.issues[0].detail).toContain('overlaps')
    expect(events.bgEvents).toHaveLength(1)
  })

  it('reads no array when its count is zero, without reporting a problem', () => {
    const events = read({})

    expect(events.objects).toEqual([])
    expect(events.issues).toEqual([])
  })
})
