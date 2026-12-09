import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Where the player wakes up after a whiteout, and where flying puts them.
 *
 * `src/data/heal_locations.json` is Tier 1 — structured data with a canonical
 * form — and it round-trips exactly under `JSON.stringify(value, null, 2)` plus
 * a trailing newline, the same as `map.json` and `wild_encounters.json`. So the
 * shape here is the shape of the encounter pair: read into records, edit the
 * object the file was parsed from, re-emit whole.
 *
 * The specification is not the JSON — it is `src/data/heal_locations.json.txt`,
 * the Inja template the build renders into `heal_locations.h`, plus
 * `heal_locations.constants.json.txt` for the enum. Reading those settled four
 * things the data does not say out loud.
 *
 * **Only the coordinates are truly required.** The template guards
 * `respawn_map`, `respawn_npc`, `respawn_x` and `respawn_y` with `existsIn`,
 * so every one of them is optional by the generator's own rules. Measured
 * across this project's 42 records: `id`, `map`, `x` and `y` are on all 42;
 * `respawn_map` and `respawn_npc` are also on all 42; `respawn_x` and
 * `respawn_y` are on **7**. A record without them is not incomplete — the
 * template substitutes `DEFAULT_POKEMON_CENTER_X` (7) and `_Y` (4), which is
 * where a Pokémon Centre's counter is on the stock interior. That is why the
 * declared value and the effective one are separate here: writing 7/4 into the
 * file where nothing was declared would look like a no-op edit and would in
 * fact pin a value that used to track the template.
 *
 * **Order is the enum.** `heal_locations.constants.json.txt` emits
 * `HEAL_LOCATION_NONE` and then one member per record in file order, so a
 * record's value is its index plus one, and `sHealLocations` is indexed by it.
 * Reordering or removing a record therefore renumbers every record after it.
 * Scripts name the constant and are fine; a save file stores the number and is
 * not. `planHealLocationAdd` appends for that reason, and the removal plan says
 * so in its reason text rather than pretending the edit is local.
 *
 * **The build rewrites this file.** `clean_heal_locations` in
 * `tools/mapjson/mapjson.cpp` runs on every `make`, reads the JSON *line by
 * line*, and for any record whose `respawn_map` names a map that
 * `map_groups.json` does not list, replaces the following `LOCALID_*` with
 * `"0"` — the engine's own repair for a respawn point whose map was deleted.
 * All 42 of this project's respawn maps are listed today, so it is currently a
 * no-op; point one at a map that is not built and the build will edit the file
 * under you. Two consequences. A diff on this file after a `make` may be the
 * build's, not the tool's. And the two-space pretty form is load-bearing rather
 * than cosmetic: that cleaner is line-oriented and needs `respawn_map` and
 * `respawn_npc` on separate lines with the NPC after the map. A compact re-emit
 * would satisfy the compiler and quietly defeat the cleaner.
 *
 * **A map can hold more than one.** Littleroot Town has two (both houses) and
 * Ever Grande has two (the city and the League), so `byMap` keys to a list.
 *
 * Nothing here is checked against a symbol table. `MAP_LITTLEROOT_TOWN` and
 * `LOCALID_PLAYERS_HOUSE_1F_MOM` are constants this file does not own, and
 * `LOCALID_NONE` — which one record carries — is a legitimate value, not a hole.
 */

/** Where the file lives in a project. Belongs in `PATHS` once this is wired. */
export const HEAL_LOCATIONS_PATH = 'src/data/heal_locations.json'

/** The template's fallbacks for a record that declares no respawn tile. */
export const DEFAULT_RESPAWN_X = 7
export const DEFAULT_RESPAWN_Y = 4

export interface HealLocationRecord {
  /** Position in file order. Its enum value is this plus one. */
  readonly index: number
  /** The enum member the rest of the engine refers to it by. */
  readonly id: string
  /** Where flying or a whiteout drops the player, `MAP_PETALBURG_CITY`. */
  readonly map: string
  readonly x: number
  readonly y: number
  /** Null when the record declares none, which the generator allows. */
  readonly respawnMap: string | null
  /** The healer's local id. `LOCALID_NONE` is a value, not an absence. */
  readonly respawnNpc: string | null
  /** As declared. Null means the template's default, not zero. */
  readonly respawnX: number | null
  readonly respawnY: number | null
  /** The tile the build actually emits, defaults applied. */
  readonly effectiveRespawnX: number
  readonly effectiveRespawnY: number
  /** The parsed object, so an unmodelled field can be read and written back. */
  readonly raw: Record<string, unknown>
}

export interface HealLocationFile {
  /** In file order, which is enum order. */
  readonly locations: readonly HealLocationRecord[]
  readonly byId: ReadonlyMap<string, HealLocationRecord>
  /** Map id to its records. Several per map is normal — see the note above. */
  readonly byMap: ReadonlyMap<string, readonly HealLocationRecord[]>
  readonly sourcePath: string
  /**
   * The parsed document, untouched, so a write can merge into it.
   *
   * Same obligation as `map.json` and `wild_encounters.json`: an unmodelled
   * field has to survive a round trip. This file has grown fields twice already
   * — `respawn_npc` and then the `respawn_x`/`respawn_y` pair — and will again.
   */
  readonly raw: Record<string, unknown>
}

export class HealLocationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HealLocationError'
  }
}

export function readHealLocationsJson(rootPath: string): HealLocationFile {
  const sourcePath = join(rootPath, HEAL_LOCATIONS_PATH)

  let source: string
  try {
    source = readFileSync(sourcePath, 'utf8')
  } catch (cause) {
    throw new HealLocationError(`Could not read ${sourcePath}: ${(cause as Error).message}`)
  }

  const { document, list } = parse(source, sourcePath)
  const locations: HealLocationRecord[] = []
  const byId = new Map<string, HealLocationRecord>()
  const byMap = new Map<string, HealLocationRecord[]>()

  list.forEach((raw, index) => {
    const record = readRecord(raw, index)
    locations.push(record)
    if (!byId.has(record.id)) byId.set(record.id, record)
    const held = byMap.get(record.map)
    if (held) held.push(record)
    else byMap.set(record.map, [record])
  })

  return { locations, byId, byMap, sourcePath, raw: document }
}

/** Every heal location on a map, in file order. Two is ordinary. */
export function healLocationsOnMap(
  file: HealLocationFile,
  mapId: string
): readonly HealLocationRecord[] {
  return file.byMap.get(mapId) ?? []
}

/** The file's own format: two-space indent, trailing newline. */
export function serializeHealLocations(document: Record<string, unknown>): string {
  return `${JSON.stringify(document, null, 2)}\n`
}

export interface HealLocationWritePlan {
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  /** True when the edit made no difference, so nothing needs writing. */
  readonly unchanged: boolean
  /**
   * False when the file was not canonically formatted before this edit.
   *
   * The edit is safe either way — no data is lost — but the diff will carry a
   * reformat of untouched lines, and `git diff` stops being a usable review of
   * what the tool did. This project's file *is* canonical today; a hand edit
   * elsewhere is what would change that, and the caller deserves to be told.
   */
  readonly wasCanonical: boolean
}

/**
 * What every edit here goes through.
 *
 * The change runs against the parsed record, not against a `HealLocationRecord`,
 * for the reason in the file comment: an unmodelled field only survives if the
 * object written back is the object that was read.
 */
export function planHealLocationEdit(
  rootPath: string,
  id: string,
  reason: string,
  change: (record: Record<string, unknown>) => void
): HealLocationWritePlan {
  const path = join(rootPath, HEAL_LOCATIONS_PATH)
  const before = readFileSync(path, 'utf8')
  const { document, list } = parse(before, path)

  const target = list.find((record) => record.id === id)
  if (!target) throw new HealLocationError(`This project has no heal location ${id}`)

  change(target)
  return finish(path, before, document, reason)
}

export interface HealLocationChanges {
  /** The map flying arrives at. */
  readonly map?: string
  readonly x?: number
  readonly y?: number
}

/** Moves where flying and a whiteout put the player. */
export function planHealLocationMove(
  rootPath: string,
  id: string,
  changes: HealLocationChanges
): HealLocationWritePlan {
  return planHealLocationEdit(rootPath, id, `Move ${id}`, (record) => {
    if (changes.map !== undefined) record.map = requireConstant(changes.map, 'map')
    if (changes.x !== undefined) record.x = requireCoordinate(changes.x, 'x')
    if (changes.y !== undefined) record.y = requireCoordinate(changes.y, 'y')
  })
}

/**
 * Changes where a whiteout puts the player, and who talks to them there.
 *
 * `null` removes the field rather than writing an empty one, because the
 * template's `existsIn` guard is what distinguishes "no respawn declared" from
 * one declared badly — and for the coordinates, absence is what keeps the
 * record tracking `DEFAULT_POKEMON_CENTER_X`/`_Y` instead of pinning 7 and 4.
 */
export interface RespawnChanges {
  readonly respawnMap?: string | null
  readonly respawnNpc?: string | null
  readonly respawnX?: number | null
  readonly respawnY?: number | null
}

export function planRespawnEdit(
  rootPath: string,
  id: string,
  changes: RespawnChanges
): HealLocationWritePlan {
  return planHealLocationEdit(rootPath, id, `Edit the respawn point for ${id}`, (record) => {
    assign(record, 'respawn_map', changes.respawnMap, (value) =>
      requireConstant(value, 'respawn_map')
    )
    assign(record, 'respawn_npc', changes.respawnNpc, (value) =>
      requireConstant(value, 'respawn_npc')
    )
    assign(record, 'respawn_x', changes.respawnX, (value) => requireCoordinate(value, 'respawn_x'))
    assign(record, 'respawn_y', changes.respawnY, (value) => requireCoordinate(value, 'respawn_y'))
  })
}

export interface NewHealLocation {
  /** The enum member. Must be a C identifier, and must not already exist. */
  readonly id: string
  readonly map: string
  readonly x: number
  readonly y: number
  readonly respawnMap?: string
  readonly respawnNpc?: string
  readonly respawnX?: number
  readonly respawnY?: number
}

/**
 * Adds a heal location at the end of the list.
 *
 * At the end, and not anywhere else, because the enum is generated in file
 * order: inserting renumbers every record below the insertion point, and a save
 * file holds the number. Appending gives the new record the next value and
 * leaves every existing one where it was.
 */
export function planHealLocationAdd(
  rootPath: string,
  location: NewHealLocation
): HealLocationWritePlan {
  const path = join(rootPath, HEAL_LOCATIONS_PATH)
  const before = readFileSync(path, 'utf8')
  const { document, list } = parse(before, path)

  const id = requireIdentifier(location.id)
  if (list.some((record) => record.id === id)) {
    throw new HealLocationError(
      `${id} is already a heal location; the enum cannot declare it twice`
    )
  }

  const record: Record<string, unknown> = {
    id,
    map: requireConstant(location.map, 'map'),
    x: requireCoordinate(location.x, 'x'),
    y: requireCoordinate(location.y, 'y')
  }
  if (location.respawnMap !== undefined) {
    record.respawn_map = requireConstant(location.respawnMap, 'respawn_map')
  }
  if (location.respawnNpc !== undefined) {
    record.respawn_npc = requireConstant(location.respawnNpc, 'respawn_npc')
  }
  if (location.respawnX !== undefined) {
    record.respawn_x = requireCoordinate(location.respawnX, 'respawn_x')
  }
  if (location.respawnY !== undefined) {
    record.respawn_y = requireCoordinate(location.respawnY, 'respawn_y')
  }

  list.push(record)
  return finish(path, before, document, `Add the heal location ${id}`)
}

/**
 * Removes a heal location.
 *
 * The reason text carries the renumbering warning because there is nowhere else
 * to put it: every record below this one loses one from its enum value, and a
 * save made before the edit will respawn the player somewhere else afterwards.
 */
export function planHealLocationRemove(rootPath: string, id: string): HealLocationWritePlan {
  const path = join(rootPath, HEAL_LOCATIONS_PATH)
  const before = readFileSync(path, 'utf8')
  const { document, list } = parse(before, path)

  const at = list.findIndex((record) => record.id === id)
  if (at === -1) throw new HealLocationError(`This project has no heal location ${id}`)

  list.splice(at, 1)
  const following = list.length - at
  const warning =
    following > 0 ? ` (renumbers ${following} heal location${following === 1 ? '' : 's'})` : ''

  return finish(path, before, document, `Remove the heal location ${id}${warning}`)
}

/**
 * Moves every point on one map by the same amount, because its map moved under
 * it — a resize that kept a corner other than the top-left.
 *
 * Both halves of a record can be on the map: where flying lands (`map`, `x`,
 * `y`) and where a whiteout wakes you (`respawn_map` and its tile). A respawn
 * tile the record never declared is the template's 7/4, which was a place on
 * this map until the map moved; it is pinned at its new place, since leaving
 * it undeclared would quietly put the player somewhere else. Null when nothing
 * on the file names this map, so a caller adds no file to the change.
 */
export function planHealLocationShift(
  rootPath: string,
  mapId: string,
  dx: number,
  dy: number
): HealLocationWritePlan | null {
  const path = join(rootPath, HEAL_LOCATIONS_PATH)
  // A project with no heal-location file has no heal point to move; the
  // placements reader already treats it that way, and so must the writer.
  if (!existsSync(path)) return null
  const before = readFileSync(path, 'utf8')
  const { document, list } = parse(before, path)

  let moved = 0
  for (const record of list) {
    if (record.map === mapId) {
      record.x = Number(record.x) + dx
      record.y = Number(record.y) + dy
      moved += 1
    }
    if (record.respawn_map === mapId) {
      record.respawn_x = (numberOrNull(record.respawn_x) ?? DEFAULT_RESPAWN_X) + dx
      record.respawn_y = (numberOrNull(record.respawn_y) ?? DEFAULT_RESPAWN_Y) + dy
      moved += 1
    }
  }
  if (moved === 0 || (dx === 0 && dy === 0)) return null
  return finish(
    path,
    before,
    document,
    `Move ${moved} heal point${moved === 1 ? '' : 's'} on ${mapId}`
  )
}

export function applyHealLocationWrite(plan: HealLocationWritePlan): void {
  if (plan.unchanged) return

  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new HealLocationError(
      `${plan.path} changed since this edit was planned; reopen the list and try again`
    )
  }
  writeFileSync(plan.path, plan.after, 'utf8')
}

export function invertHealLocationWrite(plan: HealLocationWritePlan): HealLocationWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    wasCanonical: plan.wasCanonical
  }
}

interface HealLocationDocument {
  readonly document: Record<string, unknown>
  readonly list: Record<string, unknown>[]
}

function parse(source: string, path: string): HealLocationDocument {
  let document: Record<string, unknown>
  try {
    document = JSON.parse(source) as Record<string, unknown>
  } catch (cause) {
    throw new HealLocationError(`${path} is not valid JSON: ${(cause as Error).message}`)
  }

  const list = document.heal_locations
  if (!Array.isArray(list)) {
    throw new HealLocationError(`${path} has no heal_locations array`)
  }

  return { document, list: list as Record<string, unknown>[] }
}

function readRecord(raw: Record<string, unknown>, index: number): HealLocationRecord {
  const respawnX = numberOrNull(raw.respawn_x)
  const respawnY = numberOrNull(raw.respawn_y)

  return {
    index,
    id: stringOrEmpty(raw.id),
    map: stringOrEmpty(raw.map),
    x: typeof raw.x === 'number' ? raw.x : 0,
    y: typeof raw.y === 'number' ? raw.y : 0,
    respawnMap: typeof raw.respawn_map === 'string' ? raw.respawn_map : null,
    respawnNpc: typeof raw.respawn_npc === 'string' ? raw.respawn_npc : null,
    respawnX,
    respawnY,
    effectiveRespawnX: respawnX ?? DEFAULT_RESPAWN_X,
    effectiveRespawnY: respawnY ?? DEFAULT_RESPAWN_Y,
    raw
  }
}

function finish(
  path: string,
  before: string,
  document: Record<string, unknown>,
  reason: string
): HealLocationWritePlan {
  const after = serializeHealLocations(document)
  return {
    path,
    before,
    after,
    reason,
    unchanged: after === before,
    wasCanonical: canonical(before)
  }
}

/**
 * Whether the file already reads back as the writer would emit it.
 *
 * Computed from the parse rather than by re-reading: if it does not hold, this
 * edit's diff also carries a reformat, and the caller wants to know before it
 * shows somebody a change list.
 */
function canonical(source: string): boolean {
  try {
    return serializeHealLocations(JSON.parse(source) as Record<string, unknown>) === source
  } catch {
    return false
  }
}

/** Sets a field, or deletes it when the caller passed null. */
function assign<T>(
  record: Record<string, unknown>,
  key: string,
  value: T | null | undefined,
  check: (value: T) => T
): void {
  if (value === undefined) return
  if (value === null) {
    delete record[key]
    return
  }
  record[key] = check(value)
}

/**
 * A constant is written as the project writes it, and not resolved.
 *
 * `MAP_LITTLEROOT_TOWN` and `LOCALID_PLAYERS_HOUSE_1F_MOM` belong to headers
 * this module does not own, and a hack adds to both constantly. All that is
 * checked is that the value is a bare identifier — a blank or a quoted string
 * would render into the template and fail the build with a message pointing at
 * generated C rather than at the edit that caused it.
 */
function requireConstant(value: string, field: string): string {
  const trimmed = value.trim()
  if (!/^[A-Za-z_]\w*$/.test(trimmed)) {
    throw new HealLocationError(`${field} must be a constant name, not ${JSON.stringify(value)}`)
  }
  return trimmed
}

function requireIdentifier(value: string): string {
  const trimmed = value.trim()
  if (!/^[A-Za-z_]\w*$/.test(trimmed)) {
    throw new HealLocationError(
      `A heal location id becomes an enum member, so it must be an identifier, not ${JSON.stringify(value)}`
    )
  }
  return trimmed
}

/** `x` and `y` render into `u16` struct fields, so a fraction is a build error. */
function requireCoordinate(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new HealLocationError(`${field} must be a whole tile between 0 and 65535, not ${value}`)
  }
  return value
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
