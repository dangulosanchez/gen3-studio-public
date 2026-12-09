import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue } from './map-index'
import type { MapProfileDefinition } from './map-profile'
import { measureGroupExtents } from './group-extents'
import { MAP_HEADER_SIZE } from './map-header'

/**
 * How long a table in *this* ROM is, when the profile only knows how long it
 * was in the reference build.
 *
 * A profile records `entryCount` as a constant — 441 layouts, 34 map groups —
 * because that is what the game shipped with. The moment a tool makes one
 * longer in order to create something new, that constant is a lie, and the
 * reader silently stops at the old end. For `gMapLayouts` the consequence is
 * severe: `layoutForMap` resolves `layouts[layoutId - 1]`, exactly as
 * `GetMapLayout` does, so a map pointed at a new slot reads back as having
 * **no layout at all**.
 *
 * The obvious fix — write the new length into the project sidecar — is the
 * wrong one. The sidecar holds names for flags and variables, where losing the
 * file costs you some labels. Losing a table's length costs you the ability to
 * read the ROM correctly, and a ROM that can only be understood with a JSON
 * file beside it is not a ROM anybody else can open.
 *
 * So it is measured from the bytes instead. A table's real length is written
 * into the ROM by everything that uses it: **the table is at least as long as
 * the largest index anything claims.** For layouts that evidence is the
 * `u16 mapLayoutId` in every map header, which the game itself resolves
 * through. That makes the measurement self-healing — open the ROM anywhere,
 * with any tool, and the length comes back.
 *
 * The reference build's count stays the floor. A hack that has not grown
 * anything measures exactly what the profile already said.
 */

/** `u16 mapLayoutId`, the field the running game resolves a layout through. */
const HEADER_LAYOUT_ID_OFFSET = 0x12

/**
 * A ceiling on how far a claimed id may stretch a table.
 *
 * A corrupt or misread header can claim id 0xFFFF, and believing it would make
 * the reader walk a quarter of a megabyte past the table. Growth is accepted
 * only while the slots it implies stay inside the ROM *and* hold pointers that
 * resolve — a real grown table has real entries, and garbage does not.
 */
const MAX_MEASURED_GROWTH = 4096

export interface MeasuredExtent {
  /** How many entries to read. Never below the profile's own count. */
  readonly entries: number
  /** How many the reference build had, for anything reporting the difference. */
  readonly declared: number
  /** Ids claimed by a map that the table cannot satisfy. */
  readonly issues: readonly MapIndexIssue[]
}

/** Every `mapLayoutId` any map header claims. */
function claimedLayoutIds(rom: RomImage, profile: MapProfileDefinition): number[] {
  const space = new GbaAddressSpace(rom.size)
  const located = locateRoot(rom, profile.roots.mapGroups)
  if (located.offset === null) return []

  // Group lengths come from the ROM, not the profile. A map added to a group is
  // the most likely map to claim a layout the profile has never heard of, so
  // reading the profile's count here would stop exactly one entry short of the
  // claim this function exists to find.
  const measured = new Map(
    measureGroupExtents(rom, profile).groups.map((group) => [group.index, group.count])
  )

  const ids: number[] = []
  for (const group of profile.mapGroups) {
    if (located.offset + group.index * 4 + 4 > rom.size) continue
    const groupOffset = space.tryToOffset(rom.readU32LE(located.offset + group.index * 4))
    if (groupOffset === null) continue

    const mapCount = measured.get(group.index) ?? group.mapCount
    for (let mapNumber = 0; mapNumber < mapCount; mapNumber += 1) {
      const entry = groupOffset + mapNumber * 4
      if (entry + 4 > rom.size) break
      const headerOffset = space.tryToOffset(rom.readU32LE(entry))
      if (headerOffset === null || headerOffset + MAP_HEADER_SIZE > rom.size) continue
      ids.push(rom.readU16LE(headerOffset + HEADER_LAYOUT_ID_OFFSET))
    }
  }
  return ids
}

/**
 * How many entries `gMapLayouts` holds in this ROM.
 *
 * Reads only two bytes per map rather than decoding 518 headers, because this
 * runs on every read of the layout table.
 */
export function measureLayoutTableExtent(
  rom: RomImage,
  profile: MapProfileDefinition
): MeasuredExtent {
  const root = profile.roots.mapLayouts
  const stride = root.entryStride ?? 4
  const declared = root.entryCount ?? Math.floor(root.byteLength / stride)

  const located = locateRoot(rom, root)
  if (located.offset === null) return { entries: declared, declared, issues: [] }

  const space = new GbaAddressSpace(rom.size)
  const issues: MapIndexIssue[] = []
  let entries = declared

  for (const id of claimedLayoutIds(rom, profile)) {
    if (id <= entries) continue
    if (id > declared + MAX_MEASURED_GROWTH) {
      issues.push({
        root: root.symbol,
        detail: `A map claims layout id ${id}, more than ${MAX_MEASURED_GROWTH} past the ${declared} this ROM's profile knows. Ignored as corrupt.`
      })
      continue
    }

    // Believe the claim only if the slot it names is really there: inside the
    // ROM, and holding a pointer that resolves. That is what separates a table
    // somebody grew from a header somebody corrupted.
    const slot = located.offset + (id - 1) * stride
    if (slot + stride > rom.size || space.tryToOffset(rom.readU32LE(slot)) === null) {
      issues.push({
        root: root.symbol,
        detail: `A map claims layout id ${id}, but slot ${id - 1} does not hold a usable pointer, so the table was not extended to reach it.`
      })
      continue
    }
    entries = id
  }

  return { entries, declared, issues }
}
