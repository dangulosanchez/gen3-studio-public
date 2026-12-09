import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PATHS } from './format-profile'
import { readLayoutIndex } from './layouts'
import { listMapNames, readMap, readMapGroupIndex, type ExpansionMap } from './maps'
import { listTilesets } from './tilesets'

/**
 * What is wrong with a project, before a build has to tell you.
 *
 * `make` takes minutes and answers two of these; the rest it answers not at all
 * because they compile perfectly and are wrong in play. So this is not a
 * substitute for building — it is the part of the answer a build cannot give,
 * plus the part it gives slowly.
 *
 * The checks here were not chosen from a list of things that could go wrong.
 * Each one is a failure this project has actually produced, or the exact
 * inverse of one:
 *
 * - **A script naming a `LOCALID_*` no object declares** is a link error, and
 *   it is the mirror of the refusal in `event-write.ts`. That refusal stops the
 *   tool creating the problem; this finds one already there.
 * - **A warp past the end of its destination's warp list** compiles and drops
 *   the player somewhere arbitrary. Nothing downstream looks at it.
 * - **Two objects sharing a local id** defines the constant twice.
 * - **A one-way connection** is walkable in only one direction, which reads as
 *   a map bug rather than a data one.
 */

export type FindingSeverity = 'error' | 'warning'

export interface Finding {
  readonly severity: FindingSeverity
  /** What it is about — a map name, usually. */
  readonly subject: string
  readonly detail: string
  /** Why it matters, in the terms of what goes wrong. */
  readonly consequence: string
}

export interface CheckReport {
  readonly findings: readonly Finding[]
  readonly mapsChecked: number
  readonly scriptsScanned: number
}

/** Directions that face each other, for the reciprocity check. */
const OPPOSITE: Readonly<Record<string, string>> = {
  up: 'down',
  down: 'up',
  left: 'right',
  right: 'left'
}

export function checkProject(rootPath: string): CheckReport {
  const findings: Finding[] = []
  const index = readMapGroupIndex(rootPath)
  const layouts = readLayoutIndex(rootPath)
  const tilesets = listTilesets(rootPath)

  const maps = new Map<string, ExpansionMap>()
  for (const name of index.positions.keys()) {
    try {
      maps.set(name, readMap(rootPath, name, index))
    } catch (cause) {
      findings.push({
        severity: 'error',
        subject: name,
        detail: (cause as Error).message,
        consequence: 'The map cannot be read, so nothing can edit or build it.'
      })
    }
  }

  // Where every map id resolves, for warp and connection references. Built once
  // rather than per lookup: a project has hundreds of each.
  const byId = new Map<string, string>()
  for (const [name, map] of maps) if (map.id !== '') byId.set(map.id, name)

  const declared = declaredLocalIds(maps)
  for (const builtIn of builtInLocalIds(rootPath)) declared.set(builtIn, '(engine constant)')
  const scriptsScanned = checkScriptReferences(rootPath, maps, declared, findings)

  for (const [name, map] of maps) {
    checkLayout(name, map, layouts, tilesets, findings)
    checkLocalIds(name, map, findings)
    checkWarps(name, map, maps, byId, findings)
    checkConnections(name, map, maps, byId, findings)
  }

  // Directories that build nothing. Expansion ships several deliberately, so
  // this is a note rather than a fault — but a map you cannot reach and cannot
  // see listed is otherwise an afternoon of confusion.
  for (const orphan of listMapNames(rootPath)) {
    if (index.positions.has(orphan)) continue
    findings.push({
      severity: 'warning',
      subject: orphan,
      detail: 'Has a map.json but is not listed in map_groups.json',
      consequence: 'It is not built and cannot be reached in game.'
    })
  }

  return { findings, mapsChecked: maps.size, scriptsScanned }
}

/** Every `LOCALID_*` the project's object events define, by declaring map. */
function declaredLocalIds(maps: ReadonlyMap<string, ExpansionMap>): Map<string, string> {
  const declared = new Map<string, string>()

  for (const [name, map] of maps) {
    for (const event of map.objectEvents) {
      const localId = event.local_id
      if (typeof localId === 'string' && localId.startsWith('LOCALID_')) {
        declared.set(localId, name)
      }
    }
  }

  return declared
}

/**
 * Local ids the engine defines rather than a map.
 *
 * `LOCALID_PLAYER`, `LOCALID_CAMERA`, `LOCALID_FOLLOWING_POKEMON` and their
 * neighbours are `#define`s in `event_objects.h`, not object events. Reading
 * only the maps made this check report 491 findings against a project with
 * none — the very failure mode it exists to catch, produced by the check
 * itself. Two sources define these names and a checker has to know both.
 *
 * Read from `event_objects.h` alone, deliberately. `map_event_ids.h` also holds
 * them, but it is generated from `data/maps/*.json` and so is stale in exactly
 * the situation this check is for: somebody deleted an object and has not
 * rebuilt. Trusting it would answer from the file that has not caught up yet.
 */
function builtInLocalIds(rootPath: string): string[] {
  let source: string
  try {
    source = readFileSync(join(rootPath, 'include/constants/event_objects.h'), 'utf8')
  } catch {
    return []
  }

  return [...source.matchAll(/^\s*#define\s+(LOCALID_[A-Z0-9_]+)\b/gm)].map((match) => match[1])
}

/**
 * Scripts naming a local id nothing declares.
 *
 * The link error this catches is the one that taught the removal refusal:
 * `undefined reference to LOCALID_LITTLEROOT_BIRCH`. Deleting an object by hand
 * — in Porymap, in an editor, anywhere — produces it just as readily as the
 * tool would have, and the build takes minutes to say so.
 *
 * Scanned by token rather than parsed. A script language reader would be a
 * larger thing than this check deserves, and the question is only whether a
 * name appears, which a token scan answers exactly.
 */
function checkScriptReferences(
  rootPath: string,
  maps: ReadonlyMap<string, ExpansionMap>,
  declared: ReadonlyMap<string, string>,
  findings: Finding[]
): number {
  let scanned = 0

  for (const name of maps.keys()) {
    const path = join(rootPath, PATHS.mapDirectory, name, 'scripts.inc')
    if (!existsSync(path)) continue

    let source: string
    try {
      source = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    scanned += 1

    // A third source, after object events and the engine's own defines: a
    // script may define its own with `.set LOCALID_DAYCARE_MON_0, 25` at the
    // top of the file. Route117 does exactly that, and missing it reported two
    // link errors against a project that links.
    const local = new Set(
      [...source.matchAll(/^\s*\.(?:set|equ)\s+(LOCALID_[A-Z0-9_]+)\s*,/gm)].map(
        (match) => match[1]
      )
    )

    const seen = new Set<string>()
    for (const match of source.matchAll(/\bLOCALID_[A-Z0-9_]+\b/g)) {
      const symbol = match[0]
      if (seen.has(symbol) || declared.has(symbol) || local.has(symbol)) continue
      seen.add(symbol)

      findings.push({
        severity: 'error',
        subject: name,
        detail: `scripts.inc uses ${symbol}, which no object event declares`,
        consequence: `The build fails to link: undefined reference to \`${symbol}\`.`
      })
    }
  }

  return scanned
}

function checkLayout(
  name: string,
  map: ExpansionMap,
  layouts: ReturnType<typeof readLayoutIndex>,
  tilesets: ReturnType<typeof listTilesets>,
  findings: Finding[]
): void {
  if (map.layout === '') {
    findings.push({
      severity: 'error',
      subject: name,
      detail: 'Names no layout',
      consequence: 'The map has no grid to draw or walk on.'
    })
    return
  }

  const layout = layouts.byId.get(map.layout)
  if (!layout) {
    findings.push({
      severity: 'error',
      subject: name,
      detail: `Names layout ${map.layout}, which layouts.json does not declare`,
      consequence: 'The build cannot resolve the layout symbol.'
    })
    return
  }

  for (const [role, symbol] of [
    ['primary', layout.primaryTileset],
    ['secondary', layout.secondaryTileset]
  ] as const) {
    // `"0"` is how an unused layout says it has no secondary tileset. Not a
    // missing one, and reporting it as such is the kind of noise that teaches
    // people to stop reading a checker.
    if (symbol !== '' && symbol !== '0' && !tilesets.has(symbol)) {
      findings.push({
        severity: 'error',
        subject: name,
        detail: `Its ${role} tileset ${symbol} has no directory under data/tilesets`,
        consequence: 'The map cannot be drawn, and the build cannot find its graphics.'
      })
    }
  }
}

function checkLocalIds(name: string, map: ExpansionMap, findings: Finding[]): void {
  const seen = new Map<string, number>()

  map.objectEvents.forEach((event, index) => {
    const localId = event.local_id
    if (typeof localId !== 'string' || !localId.startsWith('LOCALID_')) return

    const first = seen.get(localId)
    if (first === undefined) {
      seen.set(localId, index)
      return
    }

    findings.push({
      severity: 'error',
      subject: name,
      detail: `Objects ${first} and ${index} both declare ${localId}`,
      consequence: 'The constant is defined twice and the build rejects it.'
    })
  })
}

/**
 * Warps that will not arrive.
 *
 * The index check is the one worth having: a `dest_warp_id` past the end of the
 * destination's warp list compiles, and drops the player at whatever the engine
 * finds there. `MAP_DYNAMIC` is skipped — it is a deliberate marker meaning
 * "wherever the player came from", not a broken reference.
 */
function checkWarps(
  name: string,
  map: ExpansionMap,
  maps: ReadonlyMap<string, ExpansionMap>,
  byId: ReadonlyMap<string, string>,
  findings: Finding[]
): void {
  map.warpEvents.forEach((warp, index) => {
    const destination = String(warp.dest_map ?? '')
    if (destination === '' || destination === 'MAP_DYNAMIC' || destination === 'MAP_NONE') return

    // What an import writes when the destination is a map that has not been
    // brought across yet. A warning rather than an error, and with its own
    // wording, because the generic message below would be wrong twice over:
    // MAP_UNDEFINED is a real constant so the build is fine, and this is a
    // pending relink rather than a name somebody mistyped.
    if (destination === 'MAP_UNDEFINED') {
      findings.push({
        severity: 'warning',
        subject: name,
        detail: `Warp ${index} has no destination yet; its map was not imported`,
        consequence: 'This builds. In game the door leads nowhere until the pair is relinked.'
      })
      return
    }

    const targetName = byId.get(destination) ?? (maps.has(destination) ? destination : null)
    if (!targetName) {
      findings.push({
        severity: 'error',
        subject: name,
        detail: `Warp ${index} goes to ${destination}, which is not a map in this project`,
        consequence: 'The build cannot resolve the destination.'
      })
      return
    }

    const warpId = Number.parseInt(String(warp.dest_warp_id ?? ''), 10)
    const target = maps.get(targetName)
    if (!target || !Number.isInteger(warpId)) return

    if (warpId >= target.warpEvents.length) {
      findings.push({
        severity: 'error',
        subject: name,
        detail:
          `Warp ${index} arrives at warp ${warpId} of ${targetName}, ` +
          `which has ${target.warpEvents.length}`,
        consequence: 'This builds. In game the player arrives somewhere arbitrary.'
      })
    }
  })
}

/**
 * Connections you can only walk one way.
 *
 * Not a build failure and not always a mistake — a one-way edge is occasionally
 * deliberate — so this is a warning. It is here because the symptom is a player
 * walking off a map and being unable to walk back, which reads as an engine bug
 * rather than as two lines of JSON disagreeing.
 */
function checkConnections(
  name: string,
  map: ExpansionMap,
  maps: ReadonlyMap<string, ExpansionMap>,
  byId: ReadonlyMap<string, string>,
  findings: Finding[]
): void {
  for (const connection of map.connections) {
    const opposite = OPPOSITE[connection.direction]
    if (!opposite) continue

    const targetName =
      byId.get(connection.map) ?? (maps.has(connection.map) ? connection.map : null)
    if (!targetName) {
      findings.push({
        severity: 'error',
        subject: name,
        detail: `Connects ${connection.direction} to ${connection.map}, which is not a map here`,
        consequence: 'The build cannot resolve the neighbour.'
      })
      continue
    }

    const target = maps.get(targetName)
    if (!target) continue

    const returns = target.connections.some(
      (back) => back.direction === opposite && (byId.get(back.map) ?? back.map) === name
    )
    if (!returns) {
      findings.push({
        severity: 'warning',
        subject: name,
        detail: `Connects ${connection.direction} to ${targetName}, which does not connect back`,
        consequence: 'The player can walk one way and not return.'
      })
    }
  }
}

/** Tilesets no layout names, which cost build time and nothing else. */
export function unusedTilesets(rootPath: string): string[] {
  const used = new Set<string>()
  for (const layout of readLayoutIndex(rootPath).layouts) {
    used.add(layout.primaryTileset)
    used.add(layout.secondaryTileset)
  }

  return [...listTilesets(rootPath).keys()].filter((symbol) => !used.has(symbol)).sort()
}

/** Map directories on disk, for the orphan check to compare against. */
export function mapDirectories(rootPath: string): string[] {
  const directory = join(rootPath, PATHS.mapDirectory)
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
}
