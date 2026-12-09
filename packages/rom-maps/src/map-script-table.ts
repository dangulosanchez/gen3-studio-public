import { MapWriteError } from './map-write'
import { isConditionalScriptType, MAP_SCRIPT_ENTRY_SIZE, MapScriptType } from './map-scripts'

/**
 * Building a longer map-script table.
 *
 * A map's script table is `{ u8 type, u32 pointer }` repeated until a zero type
 * byte ends it. Unaligned, and with **no count anywhere** — the terminator is
 * the length. That makes it the simplest thing in the map domain to grow: the
 * new table is the old entries, one more entry, and the terminator, and the only
 * other write is the map header's `scripts` pointer.
 *
 * Every one of the game's 518 maps has a table, so unlike a connection list
 * there is never a case where one has to be created from nothing.
 *
 * This is the pure half. Finding somewhere to put the bytes belongs to the
 * allocator; repointing belongs to the operation above.
 */

/** The zero byte that ends a table. */
const TERMINATOR = 0

/**
 * A table is entries plus a terminator, so this is its floor.
 *
 * A map with no level scripts still has a table — one byte holding zero.
 */
export const EMPTY_SCRIPT_TABLE_SIZE = 1

/** How many entries a table may hold before this refuses to grow it further. */
export const MAX_SCRIPT_ENTRIES = 32

export interface AppendedScriptTable {
  /** The complete table, one entry longer, terminator included. */
  readonly bytes: Uint8Array
  /** Where the new entry landed, for selecting it afterwards. */
  readonly index: number
}

/**
 * The bytes a table currently occupies, terminator included.
 *
 * Measured by walking rather than trusting a length, because there is no length
 * to trust. A table that runs past the bound is reported rather than truncated:
 * silently keeping the first thirty-two entries of a corrupt table and writing
 * that back would destroy whatever followed.
 */
export function scriptTableLength(read: (at: number) => number, from: number): number {
  for (let index = 0; index <= MAX_SCRIPT_ENTRIES; index += 1) {
    const at = from + index * MAP_SCRIPT_ENTRY_SIZE
    if (read(at) === TERMINATOR) return index * MAP_SCRIPT_ENTRY_SIZE + 1
  }
  throw new MapWriteError(
    `This map's script table has no terminator within ${MAX_SCRIPT_ENTRIES} entries, so its ` +
      'length cannot be established and it will not be rewritten.'
  )
}

/**
 * The table with one more entry before the terminator.
 *
 * Appended rather than inserted. Order is execution order for the several types
 * that can appear more than once, so putting a new entry in the middle would
 * change when existing scripts run — a change nobody asked for.
 */
export function appendScriptEntry(
  existing: Uint8Array,
  type: number,
  pointer: number
): AppendedScriptTable {
  if (!Number.isInteger(type) || type <= 0 || type > 0xff) {
    throw new MapWriteError(
      `${type} is not a script type. Zero is the terminator and cannot be an entry.`
    )
  }
  if (existing.length < EMPTY_SCRIPT_TABLE_SIZE) {
    throw new MapWriteError('A script table is at least its terminator byte.')
  }
  if ((existing.length - 1) % MAP_SCRIPT_ENTRY_SIZE !== 0) {
    throw new MapWriteError(
      `A script table is a whole number of ${MAP_SCRIPT_ENTRY_SIZE}-byte entries plus a ` +
        `terminator; this one is ${existing.length} B.`
    )
  }

  const count = (existing.length - 1) / MAP_SCRIPT_ENTRY_SIZE
  if (count >= MAX_SCRIPT_ENTRIES) {
    throw new MapWriteError(`A map cannot hold more than ${MAX_SCRIPT_ENTRIES} level scripts.`)
  }

  const bytes = new Uint8Array(existing.length + MAP_SCRIPT_ENTRY_SIZE)
  // Everything before the old terminator, then the new entry, then a new one.
  bytes.set(existing.subarray(0, existing.length - 1))

  const at = existing.length - 1
  bytes[at] = type
  new DataView(bytes.buffer).setUint32(at + 1, pointer >>> 0, true)
  bytes[bytes.length - 1] = TERMINATOR

  return { bytes, index: count }
}

export interface ShrunkScriptTable {
  readonly bytes: Uint8Array
  /** The entry that was removed, so the caller can report what it orphaned. */
  readonly removed: { readonly type: number; readonly pointer: number }
}

/**
 * The table with one entry taken out.
 *
 * Order is execution order and the game runs only the first entry of each type,
 * so closing the gap changes nothing about when the survivors run — unlike an
 * array whose position is an address.
 */
export function removeScriptEntry(existing: Uint8Array, index: number): ShrunkScriptTable {
  if (existing.length < EMPTY_SCRIPT_TABLE_SIZE) {
    throw new MapWriteError('A script table is at least its terminator byte.')
  }
  if ((existing.length - 1) % MAP_SCRIPT_ENTRY_SIZE !== 0) {
    throw new MapWriteError(
      `A script table is a whole number of ${MAP_SCRIPT_ENTRY_SIZE}-byte entries plus a ` +
        `terminator; this one is ${existing.length} B.`
    )
  }

  const count = (existing.length - 1) / MAP_SCRIPT_ENTRY_SIZE
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new MapWriteError(`There is no level script ${index} to remove; the map has ${count}.`)
  }

  const at = index * MAP_SCRIPT_ENTRY_SIZE
  const view = new DataView(existing.buffer, existing.byteOffset, existing.byteLength)
  const removed = { type: existing[at], pointer: view.getUint32(at + 1, true) }

  const bytes = new Uint8Array(existing.length - MAP_SCRIPT_ENTRY_SIZE)
  bytes.set(existing.subarray(0, at))
  bytes.set(existing.subarray(at + MAP_SCRIPT_ENTRY_SIZE), at)

  return { bytes, removed }
}

/**
 * Whether a type's pointer leads to a script or to a table of conditions.
 *
 * Re-exported here because anything *writing* an entry has to know: the two
 * table types want the address of a condition list, and pointing one at a plain
 * script would run bytes that are not a condition table.
 */
export function scriptEntryExpectsConditions(type: number): boolean {
  return isConditionalScriptType(type)
}

/** The types it is safe to offer for a new entry that names a script directly. */
export const UNCONDITIONAL_SCRIPT_TYPES: readonly MapScriptType[] = [
  MapScriptType.OnLoad,
  MapScriptType.OnTransition,
  MapScriptType.OnResume,
  MapScriptType.OnDiveWarp,
  MapScriptType.OnReturnToField
]
