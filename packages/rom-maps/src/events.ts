import {
  BinaryReader,
  GbaAddressSpace,
  type GbaPointer,
  type RomImage,
  type RomOffset
} from '@gen3/rom-core'
import type { MapHeader } from './map-header'
import type { MapIndexIssue, MapKey } from './map-index'

export const MAP_EVENTS_SIZE = 20
export const OBJECT_EVENT_SIZE = 24
export const WARP_EVENT_SIZE = 8
export const COORD_EVENT_SIZE = 16
export const BG_EVENT_SIZE = 12

/** Guards against a corrupt count byte allocating for nothing. */
const MAX_EVENTS_PER_KIND = 255

/**
 * An NPC, item ball, or any other placed object.
 *
 * `localId` is what scripts address, and what lets a template be applied to a
 * map by number rather than by position.
 */
export interface ObjectEventTemplate {
  /** Where this record starts in the ROM, so it can be written in place. */
  readonly recordOffset: RomOffset
  readonly localId: number
  readonly graphicsId: number
  readonly kind: number
  readonly x: number
  readonly y: number
  readonly elevation: number
  readonly movementType: number
  /** Packed as one byte: X in the low nibble, Y in the high. */
  readonly movementRangeX: number
  readonly movementRangeY: number
  readonly trainerType: number
  readonly trainerRangeOrBerryTreeId: number
  readonly script: GbaPointer
  /** Visibility flag. Zero means always shown. */
  readonly flagId: number
  readonly raw: Uint8Array
}

/**
 * Marks a warp whose destination the game chooses at runtime.
 *
 * 45 warps in a clean ROM carry 0x7F as group, map, and warp id: escape rope
 * returns and similar. They are valid data, not a dangling reference, so an
 * editor must not report them as broken.
 */
export const WARP_DESTINATION_NONE = 0x7f

export interface WarpEvent {
  /** Where this record starts in the ROM, so it can be written in place. */
  readonly recordOffset: RomOffset
  readonly x: number
  readonly y: number
  readonly elevation: number
  /** Index of the warp on the destination map that the player arrives at. */
  readonly destinationWarpId: number
  readonly destination: MapKey
  readonly raw: Uint8Array
}

export function isDynamicWarp(warp: WarpEvent): boolean {
  return (
    warp.destination.group === WARP_DESTINATION_NONE &&
    warp.destination.number === WARP_DESTINATION_NONE
  )
}

export interface CoordEvent {
  /** Where this record starts in the ROM, so it can be written in place. */
  readonly recordOffset: RomOffset
  readonly x: number
  readonly y: number
  readonly elevation: number
  readonly triggerVariable: number
  readonly comparisonValue: number
  readonly script: GbaPointer
  readonly raw: Uint8Array
}

/**
 * Background event kinds.
 *
 * Verified by surveying every background event in a clean ROM: kinds 0, 1, 3,
 * and 4 hold script pointers, 7 holds an item and its hidden-item id, and 8
 * holds a secret base id. Kind 2 is defined but unused in vanilla.
 */
export enum BgEventKind {
  ScriptFacingAny = 0,
  ScriptFacingNorth = 1,
  ScriptFacingSouth = 2,
  ScriptFacingEast = 3,
  ScriptFacingWest = 4,
  HiddenItem = 7,
  SecretBase = 8
}

interface BgEventBase {
  /** Where this record starts in the ROM, so it can be written in place. */
  readonly recordOffset: RomOffset
  readonly x: number
  readonly y: number
  readonly elevation: number
  readonly kind: number
  readonly raw: Uint8Array
}

export interface ScriptBgEvent extends BgEventBase {
  readonly type: 'script'
  readonly script: GbaPointer
}

export interface HiddenItemBgEvent extends BgEventBase {
  readonly type: 'hidden-item'
  readonly itemId: number
  readonly hiddenItemId: number
}

export interface SecretBaseBgEvent extends BgEventBase {
  readonly type: 'secret-base'
  readonly secretBaseId: number
}

/** A kind the profile cannot interpret, kept as raw bytes rather than guessed. */
export interface UnknownBgEvent extends BgEventBase {
  readonly type: 'unknown'
  readonly payload: number
}

export type BgEvent = ScriptBgEvent | HiddenItemBgEvent | SecretBaseBgEvent | UnknownBgEvent

export type MapEventArrayKind = 'objects' | 'warps' | 'coordEvents' | 'bgEvents'

export interface MapEvents {
  readonly objects: readonly ObjectEventTemplate[]
  readonly warps: readonly WarpEvent[]
  readonly coordEvents: readonly CoordEvent[]
  readonly bgEvents: readonly BgEvent[]
  /** Arrays deliberately withheld because their stored ranges are not trustworthy. */
  readonly invalidKinds: ReadonlySet<MapEventArrayKind>
  readonly issues: readonly MapIndexIssue[]
}

const EMPTY: MapEvents = {
  objects: [],
  warps: [],
  coordEvents: [],
  bgEvents: [],
  invalidKinds: new Set(),
  issues: []
}

const ALL_EVENT_ARRAY_KINDS: readonly MapEventArrayKind[] = [
  'objects',
  'warps',
  'coordEvents',
  'bgEvents'
]

interface EventArrayRange {
  readonly kind: MapEventArrayKind
  readonly label: string
  readonly start: number
  readonly end: number
}

function rangesOverlap(left: EventArrayRange, right: EventArrayRange): boolean {
  return left.start < right.end && right.start < left.end
}

function isScriptKind(kind: number): boolean {
  return kind <= BgEventKind.ScriptFacingWest
}

function decodeBgEvent(rom: RomImage, offset: number): BgEvent {
  const reader = new BinaryReader(rom, offset)
  const base = {
    recordOffset: offset,
    x: reader.s16(),
    y: reader.s16(),
    elevation: reader.u8(),
    kind: reader.u8(),
    raw: rom.readBytes(offset, BG_EVENT_SIZE)
  }
  // Two bytes of padding keep the union word aligned.
  reader.skip(2)
  const payload = rom.readU32LE(offset + 8)

  if (isScriptKind(base.kind)) return { ...base, type: 'script', script: payload }
  if (base.kind === BgEventKind.HiddenItem) {
    return {
      ...base,
      type: 'hidden-item',
      itemId: rom.readU16LE(offset + 8),
      hiddenItemId: rom.readU16LE(offset + 10)
    }
  }
  if (base.kind === BgEventKind.SecretBase) {
    return { ...base, type: 'secret-base', secretBaseId: payload }
  }
  return { ...base, type: 'unknown', payload }
}

/**
 * Reads a map's four event arrays.
 *
 * `MapEvents` stores four counts then four pointers, which is why a visual
 * editor can show all of them without walking a terminator.
 *
 * Reports rather than throws: a hack can leave one array unreadable, and that
 * should cost that array rather than the whole map.
 */
export function readMapEvents(rom: RomImage, header: MapHeader): MapEvents {
  const space = new GbaAddressSpace(rom.size)
  const eventsOffset = space.tryToOffset(header.events)
  if (eventsOffset === null) {
    if (header.events === 0) return EMPTY
    return {
      ...EMPTY,
      invalidKinds: new Set(ALL_EVENT_ARRAY_KINDS),
      issues: [{ root: 'events', detail: 'Event header does not address this ROM' }]
    }
  }

  const issues: MapIndexIssue[] = []
  if (eventsOffset + MAP_EVENTS_SIZE > rom.size) {
    issues.push({ root: 'events', detail: 'Event header runs past the end of the ROM' })
    return { ...EMPTY, invalidKinds: new Set(ALL_EVENT_ARRAY_KINDS), issues }
  }

  const objectCount = rom.readU8(eventsOffset)
  const warpCount = rom.readU8(eventsOffset + 1)
  const coordCount = rom.readU8(eventsOffset + 2)
  const bgCount = rom.readU8(eventsOffset + 3)

  const arraySpecs = [
    {
      kind: 'objects',
      label: 'Object event',
      pointerOffset: eventsOffset + 4,
      count: objectCount,
      stride: OBJECT_EVENT_SIZE
    },
    {
      kind: 'warps',
      label: 'Warp',
      pointerOffset: eventsOffset + 8,
      count: warpCount,
      stride: WARP_EVENT_SIZE
    },
    {
      kind: 'coordEvents',
      label: 'Coordinate event',
      pointerOffset: eventsOffset + 12,
      count: coordCount,
      stride: COORD_EVENT_SIZE
    },
    {
      kind: 'bgEvents',
      label: 'Background event',
      pointerOffset: eventsOffset + 16,
      count: bgCount,
      stride: BG_EVENT_SIZE
    }
  ] as const

  const invalidKinds = new Set<MapEventArrayKind>()
  const ranges = new Map<MapEventArrayKind, EventArrayRange>()

  for (const spec of arraySpecs) {
    if (spec.count === 0 || spec.count > MAX_EVENTS_PER_KIND) continue

    const start = space.tryToOffset(rom.readU32LE(spec.pointerOffset))
    const end = start === null ? null : start + spec.count * spec.stride
    if (start === null || end === null || end > rom.size) {
      invalidKinds.add(spec.kind)
      issues.push({ root: 'events', detail: `${spec.label} array does not address this ROM` })
      continue
    }

    const range = { kind: spec.kind, label: spec.label, start, end }
    const headerRange = {
      kind: spec.kind,
      label: 'Event header',
      start: eventsOffset,
      end: eventsOffset + MAP_EVENTS_SIZE
    }
    if (rangesOverlap(range, headerRange)) {
      invalidKinds.add(spec.kind)
      issues.push({ root: 'events', detail: `${spec.label} array overlaps its own event header` })
      continue
    }
    ranges.set(spec.kind, range)
  }

  const presentRanges = [...ranges.values()]
  for (let leftIndex = 0; leftIndex < presentRanges.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < presentRanges.length; rightIndex += 1) {
      const left = presentRanges[leftIndex]
      const right = presentRanges[rightIndex]
      if (!rangesOverlap(left, right)) continue
      invalidKinds.add(left.kind)
      invalidKinds.add(right.kind)
      issues.push({
        root: 'events',
        detail: `${left.label} array overlaps ${right.label.toLowerCase()} array`
      })
    }
  }

  const readArray = <T>(
    kind: MapEventArrayKind,
    count: number,
    stride: number,
    decode: (offset: number) => T
  ): T[] => {
    const range = ranges.get(kind)
    if (!range || invalidKinds.has(kind)) return []

    const items: T[] = []
    for (let index = 0; index < count; index += 1) {
      items.push(decode(range.start + index * stride))
    }
    return items
  }

  const objects = readArray(
    'objects',
    objectCount,
    OBJECT_EVENT_SIZE,
    (offset): ObjectEventTemplate => {
      const range = rom.readU8(offset + 10)
      return {
        recordOffset: offset,
        localId: rom.readU8(offset),
        graphicsId: rom.readU8(offset + 1),
        kind: rom.readU8(offset + 2),
        x: rom.readS16LE(offset + 4),
        y: rom.readS16LE(offset + 6),
        elevation: rom.readU8(offset + 8),
        movementType: rom.readU8(offset + 9),
        movementRangeX: range & 0x0f,
        movementRangeY: (range >> 4) & 0x0f,
        trainerType: rom.readU16LE(offset + 12),
        trainerRangeOrBerryTreeId: rom.readU16LE(offset + 14),
        script: rom.readU32LE(offset + 16),
        flagId: rom.readU16LE(offset + 20),
        raw: rom.readBytes(offset, OBJECT_EVENT_SIZE)
      }
    }
  )

  const warps = readArray('warps', warpCount, WARP_EVENT_SIZE, (offset): WarpEvent => ({
    recordOffset: offset,
    x: rom.readS16LE(offset),
    y: rom.readS16LE(offset + 2),
    elevation: rom.readU8(offset + 4),
    destinationWarpId: rom.readU8(offset + 5),
    // Map number comes before map group in the stored order.
    destination: { group: rom.readU8(offset + 7), number: rom.readU8(offset + 6) },
    raw: rom.readBytes(offset, WARP_EVENT_SIZE)
  }))

  const coordEvents = readArray(
    'coordEvents',
    coordCount,
    COORD_EVENT_SIZE,
    (offset): CoordEvent => ({
      recordOffset: offset,
      x: rom.readS16LE(offset),
      y: rom.readS16LE(offset + 2),
      elevation: rom.readU8(offset + 4),
      triggerVariable: rom.readU16LE(offset + 6),
      comparisonValue: rom.readU16LE(offset + 8),
      script: rom.readU32LE(offset + 12),
      raw: rom.readBytes(offset, COORD_EVENT_SIZE)
    })
  )

  const bgEvents = readArray('bgEvents', bgCount, BG_EVENT_SIZE, (offset) =>
    decodeBgEvent(rom, offset)
  )

  return { objects, warps, coordEvents, bgEvents, invalidKinds, issues }
}
