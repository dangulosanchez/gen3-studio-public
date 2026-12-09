import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, type RomImage } from '@gen3/rom-core'
import {
  healLocationOffset,
  layoutForMap,
  mapKeyToString,
  readHealLocations,
  readMapIndex,
  readMapLayoutTable,
  type HealLocation,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'

/**
 * Moving where the player wakes up.
 *
 * The cheapest write in the map domain after nulling an encounter pointer: six
 * bytes over an existing record. No allocation, no relocation, nothing to
 * repoint — the table is indexed directly by code that already knows where it
 * is.
 *
 * **Adding a heal location is deliberately not offered.** The table's length is
 * a compile-time constant in this build: `GetHealLocation` bounds-checks with
 * `ARRAY_COUNT(sHealLocations)` and `GetHealLocationIndexByMap` loops to the
 * same value, and both compile to immediates in the instruction stream. Growing
 * the table means patching code, which is engine-patch work and not map work.
 * Moving one is the common intent anyway — "this town's Pokémon Centre puts you
 * here now" — and that is what this does.
 */

export class HealLocationEditError extends Error {}

export interface HealLocationEditRequest {
  /** Which entry to rewrite. Zero-based, unlike the game's own ids. */
  readonly index: number
  /** The map the player arrives on. */
  readonly map: MapKey
  readonly x: number
  readonly y: number
}

export interface PlannedHealLocationEdit {
  readonly changeSet: ChangeSet
  readonly before: HealLocation
  /** True when the tile is outside the destination map's grid. */
  readonly outsideMap: boolean
}

export function planHealLocationEdit(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: HealLocationEditRequest
): PlannedHealLocationEdit {
  const table = readHealLocations(rom, profile)
  const before = table.locations[request.index]
  if (!before) {
    throw new HealLocationEditError(
      `There is no heal location ${request.index}; this ROM has ${table.locations.length}.`
    )
  }

  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.map)
  if (!descriptor) {
    throw new HealLocationEditError(
      `Map ${mapKeyToString(request.map)} is not in this ROM, so the player cannot wake up there.`
    )
  }
  if (request.x < 0 || request.y < 0 || request.x > 0xffff || request.y > 0xffff) {
    throw new HealLocationEditError('A heal location’s coordinates are two unsigned bytes each.')
  }

  // Landing outside the grid is reported rather than refused: a hack that has
  // resized a map may legitimately be mid-edit, and this is a warning about the
  // result rather than a fact about the write.
  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  const outsideMap = layout !== null && (request.x >= layout.width || request.y >= layout.height)

  const offset = healLocationOffset(rom, profile, request.index)
  if (offset === null) {
    throw new HealLocationEditError('That heal location’s record could not be located.')
  }

  const builder = new ChangeSetBuilder(rom, `Move heal location ${request.index}`)
  builder.patch(
    offset,
    new BinaryWriter(6)
      .u8(request.map.group)
      .u8(request.map.number)
      .u16(request.x)
      .u16(request.y)
      .toBytes(),
    `Wake up on map ${mapKeyToString(request.map)} at ${request.x}, ${request.y}`
  )
  // The two trailing bytes are left exactly as they were. They are zero in
  // every vanilla entry and nothing is known to read them, which is a reason to
  // leave them alone rather than a reason to write over them.

  const changeSet = builder.build()

  const after = readHealLocations(applyChangeSet(rom, changeSet), profile).locations[request.index]
  if (!after) {
    throw new HealLocationEditError('The heal location did not read back; nothing was staged.')
  }
  if (
    after.map.group !== request.map.group ||
    after.map.number !== request.map.number ||
    after.x !== request.x ||
    after.y !== request.y
  ) {
    throw new HealLocationEditError('The heal location read back as something else.')
  }
  if (after.trailing !== before.trailing) {
    throw new HealLocationEditError('The write disturbed bytes it should not have touched.')
  }

  return { changeSet, before, outsideMap }
}
