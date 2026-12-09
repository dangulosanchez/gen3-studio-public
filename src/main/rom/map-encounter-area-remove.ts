import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, type RomImage } from '@gen3/rom-core'
import {
  encountersForMap,
  readWildEncounters,
  type EncounterAreaKind,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import { AREA_POINTER_OFFSETS, entryOffsetFor } from './map-encounter-area-add'

/**
 * Taking one kind of wild encounter off a map.
 *
 * The cheapest write in the whole map domain: **one pointer set back to null**.
 * Four bytes, no allocation, no relocation, nothing to keep in agreement.
 *
 * It is also the only removal whose end state is *provably* one the game
 * already handles, rather than one this tool argues is safe: of the 124 maps
 * with wild encounters, 122 already hold at least one null area pointer, and
 * 394 maps have no encounter row at all. A row with all four areas null is
 * exactly what `map-encounter-entry-add.ts` creates.
 *
 * The area's own bytes — the `WildPokemonInfo` and its slots — are left where
 * they are. Reclaiming them is the allocator's business, and a tool that
 * scrubbed them on the way out would be destroying data on the assumption that
 * nothing else points at it.
 */

export class EncounterAreaRemoveError extends Error {}

export interface EncounterAreaRemoveRequest {
  readonly key: MapKey
  readonly kind: EncounterAreaKind
}

export interface PlannedEncounterAreaRemoval {
  readonly changeSet: ChangeSet
  readonly kind: EncounterAreaKind
  /** Whether the map is left with a row but no encounters at all. */
  readonly leavesRowEmpty: boolean
}

export function planEncounterAreaRemove(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: EncounterAreaRemoveRequest
): PlannedEncounterAreaRemoval {
  const table = readWildEncounters(rom, profile)
  const set = encountersForMap(table, request.key)
  if (!set) {
    throw new EncounterAreaRemoveError(
      `Map ${request.key.group}.${request.key.number} has no wild-encounter entry, so it has no ` +
        `${request.kind} encounters to remove.`
    )
  }
  if (set[request.kind] === null) {
    throw new EncounterAreaRemoveError(`This map already has no ${request.kind} encounters.`)
  }

  const entryOffset = entryOffsetFor(rom, profile, request.key)
  if (entryOffset === null) {
    throw new EncounterAreaRemoveError('That map’s encounter entry could not be located.')
  }

  const builder = new ChangeSetBuilder(rom, `Remove ${request.kind} encounters`)
  builder.patch(
    entryOffset + AREA_POINTER_OFFSETS[request.kind],
    new BinaryWriter(4).u32(0).toBytes(),
    `Null the map's ${request.kind} pointer`
  )
  const changeSet = builder.build()

  // Read back through the ordinary reader — the only thing that can say the
  // area is gone and the map's other three are undisturbed.
  const observed = encountersForMap(
    readWildEncounters(applyChangeSet(rom, changeSet), profile),
    request.key
  )
  if (!observed) {
    throw new EncounterAreaRemoveError(
      'The map lost its encounter row entirely; nothing was staged.'
    )
  }
  if (observed[request.kind] !== null) {
    throw new EncounterAreaRemoveError(
      `The ${request.kind} encounters did not read back as removed.`
    )
  }
  for (const kind of ['land', 'water', 'rockSmash', 'fishing'] as const) {
    if (kind === request.kind) continue
    if ((observed[kind] === null) !== (set[kind] === null)) {
      throw new EncounterAreaRemoveError(`Removing ${request.kind} disturbed the map's ${kind}.`)
    }
  }

  const leavesRowEmpty = (['land', 'water', 'rockSmash', 'fishing'] as const).every(
    (kind) => observed[kind] === null
  )

  return { changeSet, kind: request.kind, leavesRowEmpty }
}
