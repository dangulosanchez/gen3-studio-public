import { GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue, type MapKey } from './map-index'
import type { MapProfileDefinition } from './map-profile'

/**
 * Where the player wakes up after a whiteout, and where flying puts them.
 *
 * ```c
 * struct HealLocation { s8 mapGroup; s8 mapNum; u16 x; u16 y; };
 * ```
 *
 * Six bytes by that declaration, and **eight in the ROM**: the array steps
 * eight, with two trailing bytes that are zero in all 22 vanilla entries.
 * Reading it at six finds Petalburg City where Slateport should be, which is
 * why the stride here is measured rather than derived.
 *
 * The table's length is a compile-time constant in the shipped code —
 * `GetHealLocation` bounds-checks with `ARRAY_COUNT(sHealLocations)` and
 * `GetHealLocationIndexByMap` loops to the same value, both compiled to
 * immediates — so entries can be edited freely and the table cannot be
 * lengthened without patching instructions. Moving a heal location is the
 * common intent anyway: "this town's Pokémon Centre puts you here now".
 */

/** `s8 group, s8 map, u16 x, u16 y`, then two bytes the array steps over. */
export const HEAL_LOCATION_SIZE = 8

export interface HealLocation {
  /** Its index in the table. The game refers to these one-based; this is not. */
  readonly index: number
  readonly recordOffset: RomOffset
  readonly map: MapKey
  readonly x: number
  readonly y: number
  /** Zero in every vanilla entry. Kept so a rewrite never invents a value. */
  readonly trailing: number
}

export interface HealLocationTable {
  readonly locations: readonly HealLocation[]
  readonly issues: readonly MapIndexIssue[]
}

export function readHealLocations(rom: RomImage, profile: MapProfileDefinition): HealLocationTable {
  const issues: MapIndexIssue[] = []
  const root = profile.roots.healLocations
  const stride = root.entryStride ?? HEAL_LOCATION_SIZE
  const count = root.entryCount ?? Math.floor(root.byteLength / stride)
  const locations: HealLocation[] = []

  const located = locateRoot(rom, root)
  issues.push(...located.issues, ...located.warnings)
  if (located.offset === null) return { locations, issues }

  for (let index = 0; index < count; index += 1) {
    const recordOffset = located.offset + index * stride
    if (recordOffset + stride > rom.size) {
      issues.push({ root: root.symbol, detail: `Heal location ${index} runs past the ROM` })
      break
    }
    locations.push({
      index,
      recordOffset,
      map: { group: rom.readU8(recordOffset), number: rom.readU8(recordOffset + 1) },
      x: rom.readU16LE(recordOffset + 2),
      y: rom.readU16LE(recordOffset + 4),
      trailing: rom.readU16LE(recordOffset + 6)
    })
  }

  return { locations, issues }
}

/**
 * The heal location on a given map, if it has one.
 *
 * Several maps have none — most of them — and Littleroot has two, one per
 * rival's bedroom, so this returns every match rather than the first.
 */
export function healLocationsOnMap(table: HealLocationTable, key: MapKey): readonly HealLocation[] {
  return table.locations.filter(
    (location) => location.map.group === key.group && location.map.number === key.number
  )
}

/** Where a heal location's record sits, for an operation that rewrites it. */
export function healLocationOffset(
  rom: RomImage,
  profile: MapProfileDefinition,
  index: number
): RomOffset | null {
  const root = profile.roots.healLocations
  const stride = root.entryStride ?? HEAL_LOCATION_SIZE
  const count = root.entryCount ?? Math.floor(root.byteLength / stride)
  if (!Number.isInteger(index) || index < 0 || index >= count) return null

  const located = locateRoot(rom, root)
  if (located.offset === null) return null

  const at = located.offset + index * stride
  return at + stride <= rom.size ? at : null
}

/** True when a pointer resolves — used only to keep the reader honest. */
export function healLocationsAddressable(rom: RomImage): boolean {
  return new GbaAddressSpace(rom.size).tryToOffset(0x08000000) !== null
}
