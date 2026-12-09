import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PATHS } from './format-profile'

/**
 * Reading a project's maps.
 *
 * `map.json` is Tier 1: structured data with a canonical form, which the tool
 * may parse and re-emit whole. That is a claim about representation, not about
 * exclusivity — Porymap writes these files, agents write them, and so will you.
 * Two obligations follow, and both are enforced here rather than remembered:
 *
 * **Unknown fields survive.** Every record keeps the object it was parsed from.
 * Expansion adds fields (`region`, `floor_number`, `shared_events_map`, the
 * clone-object trio) and will add more; a reader that models only what it
 * recognises would drop them on write. Two maps sharing their events would
 * silently detach, which is the kind of loss nobody notices until much later.
 *
 * **Key order is preserved.** `JSON.parse` keeps insertion order for string
 * keys, so round-tripping a record re-emits its fields where Porymap put them.
 * Reordering would turn every touched file into a whole-file diff and make git
 * useless as the review surface.
 */

export interface MapGroupIndex {
  /** Group names in `group_order`, which is what gives a group its number. */
  readonly groupOrder: readonly string[]
  /** Map names per group, indexed by group number. */
  readonly groups: readonly (readonly string[])[]
  /** Map name to its `(group, number)` position. */
  readonly positions: ReadonlyMap<string, MapPosition>
}

export interface MapPosition {
  readonly group: number
  readonly number: number
}

export interface ExpansionMap {
  /** `MAP_LITTLEROOT_TOWN`. */
  readonly id: string
  /** `LittlerootTown` — the directory name, and how other files refer to it. */
  readonly name: string
  readonly position: MapPosition
  readonly layout: string
  readonly music: string
  readonly regionMapSection: string
  readonly weather: string
  readonly mapType: string
  readonly battleScene: string
  readonly requiresFlash: boolean
  readonly allowCycling: boolean
  readonly allowEscaping: boolean
  readonly allowRunning: boolean
  readonly showMapName: boolean
  /** Absent unless the map declares one; expansion-only. */
  readonly region: string | null
  /** Set when this map borrows another's events rather than declaring its own. */
  readonly sharedEventsMap: string | null
  readonly sharedScriptsMap: string | null
  readonly connections: readonly MapConnectionRecord[]
  readonly objectEvents: readonly Record<string, unknown>[]
  readonly warpEvents: readonly Record<string, unknown>[]
  readonly coordEvents: readonly Record<string, unknown>[]
  readonly bgEvents: readonly Record<string, unknown>[]
  /**
   * The parsed document, untouched.
   *
   * The typed view above is a convenience over this, never a replacement for
   * it. Writes merge into this object so fields no reader models still land in
   * the file exactly as they arrived.
   */
  readonly raw: Record<string, unknown>
  /** Where it was read from, so a write knows where to go. */
  readonly sourcePath: string
}

export interface MapConnectionRecord {
  readonly direction: string
  readonly map: string
  readonly offset: number
}

export class MapReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MapReadError'
  }
}

export function readMapGroupIndex(rootPath: string): MapGroupIndex {
  const path = join(rootPath, PATHS.mapGroups)
  const document = parseJson(path) as Record<string, unknown>

  const groupOrder = document.group_order
  if (!Array.isArray(groupOrder)) {
    throw new MapReadError(`${path} has no group_order array`)
  }

  const groups: string[][] = []
  const positions = new Map<string, MapPosition>()

  groupOrder.forEach((groupName, groupIndex) => {
    const members = document[String(groupName)]
    if (!Array.isArray(members)) {
      throw new MapReadError(`${path} lists group ${groupName} but has no member array for it`)
    }
    const names = members.map(String)
    groups.push(names)
    names.forEach((name, mapIndex) => {
      // First position wins. A name in two groups is a project bug, but the
      // reader's job is to report the project as it is, not to arbitrate.
      if (!positions.has(name)) positions.set(name, { group: groupIndex, number: mapIndex })
    })
  })

  return { groupOrder: groupOrder.map(String), groups, positions }
}

export function listMapNames(rootPath: string): string[] {
  const directory = join(rootPath, PATHS.mapDirectory)
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

export function readMap(rootPath: string, name: string, index: MapGroupIndex): ExpansionMap {
  const sourcePath = join(rootPath, PATHS.mapDirectory, name, 'map.json')
  const raw = parseJson(sourcePath) as Record<string, unknown>

  const position = index.positions.get(name)
  if (!position) {
    throw new MapReadError(
      `${name} has a map.json but does not appear in ${PATHS.mapGroups}, so it has no group or number`
    )
  }

  return {
    id: text(raw.id, ''),
    name: text(raw.name, name),
    position,
    layout: text(raw.layout, ''),
    music: text(raw.music, ''),
    regionMapSection: text(raw.region_map_section, ''),
    weather: text(raw.weather, ''),
    mapType: text(raw.map_type, ''),
    battleScene: text(raw.battle_scene, ''),
    requiresFlash: raw.requires_flash === true,
    allowCycling: raw.allow_cycling === true,
    allowEscaping: raw.allow_escaping === true,
    allowRunning: raw.allow_running === true,
    showMapName: raw.show_map_name === true,
    region: optionalText(raw.region),
    sharedEventsMap: optionalText(raw.shared_events_map),
    sharedScriptsMap: optionalText(raw.shared_scripts_map),
    connections: readConnections(raw.connections),
    objectEvents: records(raw.object_events),
    warpEvents: records(raw.warp_events),
    coordEvents: records(raw.coord_events),
    bgEvents: records(raw.bg_events),
    raw,
    sourcePath
  }
}

/**
 * The events this map actually uses, following `shared_events_map`.
 *
 * A map that shares another's events has empty arrays of its own. Reading it
 * without resolving the reference shows an empty map in the editor and invites
 * somebody to "fix" it by adding events, which detaches the sharing. So the
 * resolution happens here, and the result says whose events these are.
 */
export function resolveMapEvents(
  rootPath: string,
  map: ExpansionMap,
  index: MapGroupIndex
): { readonly owner: ExpansionMap; readonly shared: boolean } {
  if (!map.sharedEventsMap) return { owner: map, shared: false }

  // Measured, not assumed: the field holds a directory name (`ContestHall`),
  // not a map id (`MAP_CONTEST_HALL`). Looking it up as an id resolves nothing
  // and makes every sharing map look like an empty one.
  const ownerName = index.positions.has(map.sharedEventsMap) ? map.sharedEventsMap : null
  if (!ownerName) {
    throw new MapReadError(
      `${map.name} shares events with ${map.sharedEventsMap}, which is not a map in this project`
    )
  }

  return { owner: readMap(rootPath, ownerName, index), shared: true }
}

/** `MAP_LITTLEROOT_TOWN` to `LittlerootTown`. */
export type MapIdIndex = ReadonlyMap<string, string>

/**
 * Builds the id-to-directory index once, for the whole project.
 *
 * The id and the directory name are different strings for the same map, and
 * only the directory name locates a file. They are conventionally related, but
 * nothing enforces it and a hack that broke the convention would silently read
 * the wrong map — so this is built by reading, not by transforming the id.
 *
 * Done in one pass and handed around, because the alternative is a scan per
 * lookup: 939 file reads to answer one question about one shared-events map.
 */
export function buildMapIdIndex(rootPath: string, index: MapGroupIndex): MapIdIndex {
  const ids = new Map<string, string>()

  for (const name of index.positions.keys()) {
    let raw: Record<string, unknown>
    try {
      raw = parseJson(join(rootPath, PATHS.mapDirectory, name, 'map.json')) as Record<
        string,
        unknown
      >
    } catch {
      // A map listed in map_groups.json with no readable map.json is a project
      // problem, reported where the map is opened rather than fatal here.
      continue
    }
    const id = raw.id
    if (typeof id === 'string' && !ids.has(id)) ids.set(id, name)
  }

  return ids
}

function readConnections(value: unknown): MapConnectionRecord[] {
  return records(value).map((entry) => ({
    direction: text(entry.direction, ''),
    map: text(entry.map, ''),
    offset: typeof entry.offset === 'number' ? entry.offset : 0
  }))
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null
  )
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function parseJson(path: string): unknown {
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch {
    throw new MapReadError(`Could not read ${path}`)
  }
  try {
    return JSON.parse(source)
  } catch (cause) {
    throw new MapReadError(`${path} is not valid JSON: ${(cause as Error).message}`)
  }
}
