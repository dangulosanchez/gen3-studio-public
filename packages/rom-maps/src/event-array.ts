import { MapWriteError } from './map-write'
import { encodeField, type FieldChange, type FieldDefinition } from './record-write'
import { BG_EVENT_SIZE, COORD_EVENT_SIZE, OBJECT_EVENT_SIZE, WARP_EVENT_SIZE } from './events'
import {
  bgEventFields,
  COORD_EVENT_FIELDS,
  OBJECT_EVENT_FIELDS,
  WARP_EVENT_FIELDS
} from './event-write'

/**
 * Building a longer or shorter event array.
 *
 * A map's four event arrays each have **their own pointer and their own count
 * byte**, side by side in the 20-byte header the map points at:
 *
 * ```
 * +0 object count   +4  → objects
 * +1 warp count     +8  → warps
 * +2 coord count    +12 → coords
 * +3 bg count       +16 → backgrounds
 * ```
 *
 * So adding a person is not a matter of shifting the other three arrays along.
 * It is: write a longer objects array somewhere it fits, point `+4` at it, and
 * put a bigger number in `+0`. The other three never move. That is the whole
 * operation, and it is the same operation for all four kinds — and, later, for
 * connection arrays and level-script tables, which are shaped the same way.
 *
 * This module is the pure half: given the bytes an array holds now, produce the
 * bytes it should hold instead. Finding somewhere to put them belongs to the
 * allocator, and repointing belongs to the operation above it.
 */

/** Which of a map's four arrays. */
export type EventArrayKind = 'object' | 'warp' | 'coord' | 'background'

/** A count is one byte, and the reader refuses anything longer regardless. */
export const MAX_EVENTS_PER_ARRAY = 255

export interface EventArrayShape {
  readonly stride: number
  readonly fields: readonly FieldDefinition[]
  readonly label: string
}

/**
 * Background events are four record types sharing a stride.
 *
 * Their last eight bytes mean different things depending on the `kind` byte, so
 * the field list depends on which is being written. Everything else about the
 * array is identical, which is why the kind travels as a parameter rather than
 * as a fifth array.
 */
export function eventArrayShape(kind: EventArrayKind, bgKind = 0): EventArrayShape {
  switch (kind) {
    case 'object':
      return { stride: OBJECT_EVENT_SIZE, fields: OBJECT_EVENT_FIELDS, label: 'Person' }
    case 'warp':
      return { stride: WARP_EVENT_SIZE, fields: WARP_EVENT_FIELDS, label: 'Warp' }
    case 'coord':
      return { stride: COORD_EVENT_SIZE, fields: COORD_EVENT_FIELDS, label: 'Trigger' }
    case 'background':
      return { stride: BG_EVENT_SIZE, fields: bgEventFields(bgKind), label: 'Sign' }
  }
}

export interface AppendedArray {
  /** The complete array, one record longer. */
  readonly bytes: Uint8Array
  /** What the count byte beside the pointer must become. */
  readonly count: number
  /** Where the new record landed, for selecting it afterwards. */
  readonly index: number
}

/**
 * The array with one more record at the end.
 *
 * Appended rather than inserted, and that is a correctness decision rather than
 * a convenience. Warps are addressed **by index from other maps** — a warp's
 * destination names a map and a warp number — so inserting one in the middle
 * silently redirects every warp in the game that pointed past it. Appending
 * cannot renumber anything that already exists.
 *
 * Fields not given are left at zero, which is a valid record for every kind:
 * an object with no visibility flag is always shown, and a script pointer of
 * zero is one the game skips.
 */
export function appendEventRecord(
  existing: Uint8Array,
  kind: EventArrayKind,
  values: Readonly<Record<string, number>>,
  bgKind = 0,
  /**
   * A whole record to start from instead of zeroes, for duplicating one.
   * Copied byte for byte, so the pointers and kind bytes no field describes
   * come along, and then `values` is laid over it.
   */
  template?: Uint8Array
): AppendedArray {
  const shape = eventArrayShape(kind, bgKind)

  if (existing.length % shape.stride !== 0) {
    throw new MapWriteError(
      `${shape.label} array is ${existing.length} B, which is not a whole number of ` +
        `${shape.stride}-byte records`
    )
  }

  const count = existing.length / shape.stride
  if (count >= MAX_EVENTS_PER_ARRAY) {
    throw new MapWriteError(
      `A map cannot hold more than ${MAX_EVENTS_PER_ARRAY} ${shape.label.toLowerCase()} events; ` +
        'the count is one byte.'
    )
  }

  const bytes = new Uint8Array(existing.length + shape.stride)
  bytes.set(existing)

  const record = bytes.subarray(existing.length)
  if (template) {
    if (template.length !== shape.stride) {
      throw new MapWriteError(
        `A ${shape.label.toLowerCase()} record is ${shape.stride} B, not ${template.length}`
      )
    }
    record.set(template)
  }
  writeRecord(record, shape, values)

  return { bytes, count: count + 1, index: count }
}

export interface RemovedArray {
  readonly bytes: Uint8Array
  readonly count: number
}

/**
 * The array with one record taken out.
 *
 * Everything after the removed record moves down, which **renumbers it**. Whether
 * that matters depends entirely on how the game finds one: people are addressed
 * by `localId` and signs and triggers by coordinate, so renumbering is harmless
 * for them. Warps are addressed by array index from other maps, so it is not —
 * `warp-references.ts` is what has to clear a warp removal before it is offered.
 *
 * The full account is in `docs/architecture/deletion-register.md`. Nothing calls
 * this yet: the first pass adds only.
 */
export function removeEventRecord(
  existing: Uint8Array,
  kind: EventArrayKind,
  index: number,
  bgKind = 0
): RemovedArray {
  const shape = eventArrayShape(kind, bgKind)

  if (existing.length % shape.stride !== 0) {
    throw new MapWriteError(
      `${shape.label} array is ${existing.length} B, which is not a whole number of ` +
        `${shape.stride}-byte records`
    )
  }

  const count = existing.length / shape.stride
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new MapWriteError(
      `There is no ${shape.label.toLowerCase()} ${index} to remove; the map has ${count}`
    )
  }

  const bytes = new Uint8Array(existing.length - shape.stride)
  bytes.set(existing.subarray(0, index * shape.stride))
  bytes.set(existing.subarray((index + 1) * shape.stride), index * shape.stride)

  return { bytes, count: count - 1 }
}

/** Lays a record's fields into a zeroed buffer, by the shared encoding rules. */
function writeRecord(
  record: Uint8Array,
  shape: EventArrayShape,
  values: Readonly<Record<string, number>>
): void {
  const byField = new Map(shape.fields.map((field) => [field.key, field]))

  for (const [key, value] of Object.entries(values)) {
    const field = byField.get(key)
    if (!field) {
      throw new MapWriteError(`A ${shape.label.toLowerCase()} event has no ${key} field`)
    }
    const change: FieldChange = { field, value }
    encodeField(
      change,
      0,
      (offset) => record[offset] ?? 0,
      (offset, byte) => {
        record[offset] = byte & 0xff
      }
    )
  }
}
