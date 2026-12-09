import { ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  locateRoot,
  readHealLocations,
  readMapIndex,
  type MapIndexIssue,
  type MapKey,
  type MapProfileDefinition,
  type RootTable
} from '@gen3/rom-maps'

/**
 * Where flying takes the player.
 *
 * The heal-location table already ships, and it answers a different question.
 * `sHealLocations` is *where you arrive*: a map and a tile. This is *which
 * place on the region map sends you there* — one row per Hoenn MAPSEC, three
 * bytes wide:
 *
 * ```c
 * static const u8 sMapHealLocations[][3] = {
 *     [MAPSEC_LITTLEROOT_TOWN] = {MAP_GROUP(...), MAP_NUM(...), HEAL_LOCATION_...},
 * ```
 *
 * The third byte is a **one-based** heal-location id — `GetHealLocation`
 * returns `&sHealLocations[index - 1]` and treats zero as `HEAL_LOCATION_NONE`.
 * When it is zero the fly code falls back to `SetWarpDestinationToMapWarp` with
 * the first two bytes, which is why every route still names a map: the row is
 * a destination either way, and only the mechanism changes.
 *
 * Two things about this table are code rather than data, and both are reported
 * rather than quietly worked around.
 *
 * **Which sections you can fly to at all** is a `switch` in `GetMapsecType`.
 * Sixteen towns and cities answer `MAPSECTYPE_CITY_CANFLY` behind their own
 * `FLAG_VISITED_*`, the Battle Frontier answers behind `FLAG_LANDMARK_BATTLE_
 * FRONTIER`, and everything else falls through to `MAPSECTYPE_ROUTE`, which the
 * cursor will not select. Editing this table cannot make a new place flyable.
 * Making Route 104 a fly point means patching that switch — engine-patch work.
 *
 * **Four sections never read this table.** `CB2_FlyMap`'s selection switch
 * intercepts Southern Island, the Battle Frontier, Littleroot Town (whose
 * destination depends on the player's gender) and Ever Grande City (whose
 * destination depends on `FLAG_LANDMARK_POKEMON_LEAGUE` and where the cursor
 * sits inside the section) with compiled heal-location immediates. Their rows
 * exist and are still read by other callers, but changing one does not change
 * where flying puts the player. The panel says so on the row rather than
 * letting a user edit three bytes that the game ignores.
 */

/** Hoenn MAPSEC ids run 0 through 49; the table has one row for each. */
export const FLY_DESTINATION_COUNT = 50

/** `u8 mapGroup, u8 mapNum, u8 healLocationId`. */
export const FLY_DESTINATION_SIZE = 3

/** Zero means "no heal location": warp to the map itself instead. */
export const HEAL_LOCATION_NONE = 0

/**
 * `sMapHealLocations` in the Emerald US reference build.
 *
 * Located by scanning for aligned words holding its address: exactly one, in
 * `CB2_FlyMap`'s literal pool. That is a read anchor and a complete one for
 * this table's purpose, because every operation here writes three bytes in
 * place and nothing is ever relocated.
 */
export const EMERALD_US_FLY_DESTINATIONS: RootTable = {
  symbol: 'sMapHealLocations',
  baselineAddress: 0x085a1e3c,
  referenceSites: [0x12_4ed8],
  byteLength: FLY_DESTINATION_COUNT * FLY_DESTINATION_SIZE,
  entryStride: FLY_DESTINATION_SIZE,
  entryCount: FLY_DESTINATION_COUNT,
  description:
    'Fly destinations by MAPSEC. Each row is a map group, a map number, and a one-based heal-location id, zero meaning "warp to the map". Verified against the decompilation: MAPSEC 0 is Littleroot at map 0.9 with heal location 1, and MAPSEC 16 (Route 101) is map 0.16 with no heal location.'
}

/**
 * The sections `GetMapsecType` compiles a fly answer for, and the flag each
 * one is gated behind.
 *
 * Read out of `src/region_map.c`, not out of the ROM, because it is a switch
 * statement. Recorded here so the panel can tell a user which rows the game
 * will ever act on rather than presenting fifty equally-live destinations.
 */
export const FLYABLE_MAP_SECTIONS: ReadonlyMap<number, string> = new Map([
  [0, 'FLAG_VISITED_LITTLEROOT_TOWN'],
  [1, 'FLAG_VISITED_OLDALE_TOWN'],
  [2, 'FLAG_VISITED_DEWFORD_TOWN'],
  [3, 'FLAG_VISITED_LAVARIDGE_TOWN'],
  [4, 'FLAG_VISITED_FALLARBOR_TOWN'],
  [5, 'FLAG_VISITED_VERDANTURF_TOWN'],
  [6, 'FLAG_VISITED_PACIFIDLOG_TOWN'],
  [7, 'FLAG_VISITED_PETALBURG_CITY'],
  [8, 'FLAG_VISITED_SLATEPORT_CITY'],
  [9, 'FLAG_VISITED_MAUVILLE_CITY'],
  [10, 'FLAG_VISITED_RUSTBORO_CITY'],
  [11, 'FLAG_VISITED_FORTREE_CITY'],
  [12, 'FLAG_VISITED_LILYCOVE_CITY'],
  [13, 'FLAG_VISITED_MOSSDEEP_CITY'],
  [14, 'FLAG_VISITED_SOOTOPOLIS_CITY'],
  [15, 'FLAG_VISITED_EVER_GRANDE_CITY']
])

/**
 * Sections whose fly destination `CB2_FlyMap` decides for itself.
 *
 * The value is what the code does instead, in the words a user needs to hear:
 * editing the row will not change it.
 */
export const CODE_OVERRIDDEN_SECTIONS: ReadonlyMap<number, string> = new Map([
  [0, 'The fly code picks Brendan’s or May’s house from the player’s gender, ignoring this row.'],
  [
    15,
    'The fly code picks the Pokémon League when FLAG_LANDMARK_POKEMON_LEAGUE is set and the cursor is on the league half of the section, ignoring this row.'
  ]
])

export interface FlyDestination {
  /** Its MAPSEC id, which is also its index in the table. */
  readonly mapSecId: number
  readonly recordOffset: RomOffset
  readonly map: MapKey
  /** One-based, matching the game's own ids. Zero is "no heal location". */
  readonly healLocationId: number
}

export interface FlyDestinationTable {
  readonly destinations: readonly FlyDestination[]
  readonly issues: readonly MapIndexIssue[]
}

export function readFlyDestinations(
  rom: RomImage,
  root: RootTable = EMERALD_US_FLY_DESTINATIONS
): FlyDestinationTable {
  const issues: MapIndexIssue[] = []
  const stride = root.entryStride ?? FLY_DESTINATION_SIZE
  const count = root.entryCount ?? Math.floor(root.byteLength / stride)
  const destinations: FlyDestination[] = []

  const located = locateRoot(rom, root)
  issues.push(...located.issues, ...located.warnings)
  if (located.offset === null) return { destinations, issues }

  for (let mapSecId = 0; mapSecId < count; mapSecId += 1) {
    const recordOffset = located.offset + mapSecId * stride
    if (recordOffset + stride > rom.size) {
      issues.push({ root: root.symbol, detail: `Fly destination ${mapSecId} runs past the ROM` })
      break
    }
    destinations.push({
      mapSecId,
      recordOffset,
      map: { group: rom.readU8(recordOffset), number: rom.readU8(recordOffset + 1) },
      healLocationId: rom.readU8(recordOffset + 2)
    })
  }

  return { destinations, issues }
}

export class FlyDestinationEditError extends Error {}

export interface FlyDestinationEditRequest {
  readonly mapSecId: number
  readonly map: MapKey
  /** One-based. Zero warps to the map itself instead of to a heal location. */
  readonly healLocationId: number
}

export interface PlannedFlyDestinationEdit {
  readonly changeSet: ChangeSet
  readonly before: FlyDestination
  /** True when the compiled fly switch never consults this row. */
  readonly overriddenByCode: boolean
  /** Null when the section is flyable; otherwise why the game will not offer it. */
  readonly notFlyable: string | null
  /** True when the named map is not one this ROM has. Reported, not refused. */
  readonly unknownMap: boolean
}

/**
 * Three bytes over an existing row.
 *
 * No allocation and nothing to repoint, exactly like a heal-location move —
 * and for the same reason: the table's length is fixed by the MAPSEC list the
 * region map's own grid is written against, so rows are rewritten, never added.
 */
export function planFlyDestinationEdit(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: FlyDestinationEditRequest,
  root: RootTable = EMERALD_US_FLY_DESTINATIONS
): PlannedFlyDestinationEdit {
  const table = readFlyDestinations(rom, root)
  const before = table.destinations.find((destination) => destination.mapSecId === request.mapSecId)
  if (!before) {
    throw new FlyDestinationEditError(`This ROM has no fly destination row ${request.mapSecId}`)
  }

  const healLocations = readHealLocations(rom, profile)
  if (request.healLocationId < 0 || request.healLocationId > healLocations.locations.length) {
    throw new FlyDestinationEditError(
      `Heal location ${request.healLocationId} is outside this ROM's table of ${healLocations.locations.length}`
    )
  }
  for (const value of [request.map.group, request.map.number]) {
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
      throw new FlyDestinationEditError('A map group and number are single bytes')
    }
  }

  const index = readMapIndex(rom, profile)
  const unknownMap = !index.maps.some(
    (map) => map.key.group === request.map.group && map.key.number === request.map.number
  )

  const record = new Uint8Array([request.map.group, request.map.number, request.healLocationId])
  const changeSet = new ChangeSetBuilder(rom, `Fly destination for map section ${request.mapSecId}`)
    .patch(
      before.recordOffset,
      record,
      `sMapHealLocations[${request.mapSecId}] = map ${request.map.group}.${request.map.number}, heal location ${request.healLocationId}`
    )
    .build()

  return {
    changeSet,
    before,
    overriddenByCode: CODE_OVERRIDDEN_SECTIONS.has(request.mapSecId),
    notFlyable: FLYABLE_MAP_SECTIONS.has(request.mapSecId)
      ? null
      : 'GetMapsecType compiles no fly answer for this section, so the region map cursor will not select it. Making it flyable is an engine patch, not an edit to this table.',
    unknownMap
  }
}
