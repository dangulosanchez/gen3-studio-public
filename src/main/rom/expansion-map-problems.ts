import type { MapProblem, MapProblemsReport } from '@gen3/contracts'
import {
  listMapNames,
  parseMapScriptEntries,
  readMap,
  readMapScriptFile,
  readProjectScriptLabels,
  scriptReferences,
  type ExpansionMap
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A read-only health pass over every map in a project.
 *
 * The same job `map-problems.ts` does for a ROM, against the other kind of
 * document — and for a sharper reason. A ROM is already built: a bad warp is a
 * crash somebody meets while playing. A project is *not yet built*, so most of
 * what is wrong here is a failure the compiler or the linker will report in
 * twenty minutes, in a file you were not looking at, about a name you last
 * typed an hour ago. Saying it now, beside the map, is the whole point.
 *
 * Only things that are actually wrong. A project legitimately holds vanilla
 * maps nobody has touched, and a list that cries about those is a list nobody
 * reads — so every check here is either something that stops a build or
 * something the engine cannot do, and the one warning that is neither
 * (a one-way connection) is a warning because one-way travel is often meant.
 */

const CHECKED_KINDS = ['object', 'coord', 'background'] as const

export function inspectProjectMapProblems(session: ExpansionDocumentSession): MapProblemsReport {
  const problems: MapProblem[] = []
  const labels = readProjectScriptLabels(session.rootPath).byName
  const names = listMapNames(session.rootPath)
  const known = new Set(names)

  const add = (problem: Omit<MapProblem, 'id'>, discriminator = problem.detail): void => {
    const where = problem.map ? `${problem.map.group}.${problem.map.number}` : 'project'
    const at = problem.index === null ? '' : `:${problem.index}`
    problems.push({
      ...problem,
      id: `${problem.code}:${where}:${problem.subject}${at}:${discriminator}`
    })
  }

  let scanned = 0
  for (const name of names) {
    const at = session.groups.positions.get(name)
    if (!at) continue

    let map: ExpansionMap
    try {
      map = readMap(session.rootPath, name, session.groups)
    } catch (cause) {
      add({
        severity: 'error',
        code: 'map-unreadable',
        title: `${name} cannot be read`,
        detail: cause instanceof Error ? cause.message : String(cause),
        subject: 'map',
        index: null,
        map: { group: at.group, number: at.number, name }
      })
      continue
    }
    scanned += 1
    const here = { group: at.group, number: at.number, name }

    // 1. A script nothing declares. The headline one: the map file is valid
    //    JSON, the build gets as far as the linker, and then it fails on a
    //    name in a file nobody was looking at.
    for (const reference of scriptReferences(map)) {
      if (labels.has(reference.script)) continue
      add({
        severity: 'error',
        code: 'script-missing',
        title: `${name} names a script nothing declares`,
        detail: `${reference.kind} ${reference.index + 1} runs ${reference.script}, which no file in this project declares. The build fails at link time.`,
        subject: 'scripts',
        index: reference.index,
        map: here
      })
    }

    // 2. A layout the project does not declare — the map cannot be drawn and
    //    the build cannot name it.
    if (map.layout !== '' && !session.layouts.byId.has(map.layout)) {
      add({
        severity: 'error',
        code: 'layout-missing',
        title: `${name} uses a layout that is not declared`,
        detail: `${map.layout} is not in layouts.json.`,
        subject: 'layout',
        index: null,
        map: here
      })
    }

    // 3. A warp to a map that is not here, or to a warp that is not on it.
    //    The engine follows a warp id without checking it.
    map.warpEvents.forEach((raw, index) => {
      const destination = String(raw.dest_map ?? '')
      if (destination === '' || destination === 'MAP_DYNAMIC') return
      const target = mapNamed(session, destination)
      if (target === '' || !known.has(target)) {
        add({
          severity: 'error',
          code: 'warp-destination-invalid',
          title: `${name} has a warp to nowhere`,
          detail: `Warp ${index + 1} goes to ${destination}, which is not a map in this project.`,
          subject: 'warp',
          index,
          map: here
        })
        return
      }
      let arrivals: readonly Record<string, unknown>[]
      try {
        arrivals = readMap(session.rootPath, target, session.groups).warpEvents
      } catch {
        return
      }

      // Expansion lets a warp carry a name and another map arrive by it, which
      // is the whole point: the number stops mattering when a door moves. So a
      // `dest_warp_id` is either an index into the destination's warps or one
      // of their names, and reading the first as the second called every named
      // warp in the project broken.
      const wanted = String(raw.dest_warp_id ?? '0').trim()
      if (/^\d+$/u.test(wanted)) {
        const id = Number(wanted)
        if (id >= 0 && id < arrivals.length) return
        add({
          severity: 'error',
          code: 'warp-destination-invalid',
          title: `${name} has a warp to a door that is not there`,
          detail: `Warp ${index + 1} arrives at warp ${id} on ${target}, which has ${arrivals.length}. The engine follows this without checking it.`,
          subject: 'warp',
          index,
          map: here
        })
        return
      }

      if (arrivals.some((arrival) => String(arrival.warp_id ?? '') === wanted)) return
      add({
        severity: 'error',
        code: 'warp-destination-invalid',
        title: `${name} has a warp to a door that is not there`,
        detail: `Warp ${index + 1} arrives at ${wanted} on ${target}, and no warp there is called that.`,
        subject: 'warp',
        index,
        map: here
      })
    })

    // 4. A connection to a map that is not here, and a one-way one.
    map.connections.forEach((connection, index) => {
      const target = mapNamed(session, connection.map)
      if (target === '' || !known.has(target)) {
        add({
          severity: 'error',
          code: 'connection-invalid',
          title: `${name} connects to a map that is not here`,
          detail: `Connection ${index + 1} names ${connection.map}.`,
          subject: 'connection',
          index,
          map: here
        })
        return
      }
      const back = OPPOSITE[connection.direction] ?? ''
      if (back === '') return
      let reciprocated = false
      try {
        reciprocated = readMap(session.rootPath, target, session.groups).connections.some(
          (other) => other.direction === back && mapNamed(session, other.map) === name
        )
      } catch {
        return
      }
      if (!reciprocated) {
        add({
          severity: 'warning',
          code: 'connection-one-way',
          title: `${name} connects one way to ${target}`,
          detail: `Walking ${connection.direction.toLowerCase()} reaches ${target}, which does not connect back. Deliberate one-way travel is a real thing, so this is only worth knowing.`,
          subject: 'connection',
          index,
          map: here
        })
      }
    })

    // 5. A second arrival trigger of a type the game never reaches. Refused
    //    when written here, but a map imported or hand-edited can hold one.
    const file = readMapScriptFile(session.rootPath, name)
    const block = file.index?.statements.find((statement) => statement.kind === 'mapscripts')
    if (block !== undefined) {
      const seen = new Set<string>()
      parseMapScriptEntries(block.text).forEach((entry, index) => {
        if (!seen.has(entry.type)) {
          seen.add(entry.type)
          return
        }
        add({
          severity: 'warning',
          code: 'map-script-duplicate',
          title: `${name} has a level script that never runs`,
          detail: `Entry ${index + 1} is a second ${entry.type}, and the game runs only the first of each type.`,
          subject: 'scripts',
          index,
          map: here
        })
      })
    }

    // 6. Two people sharing a local id. Scripts reach a person by that id, so
    //    the second one is unreachable and the first answers for both.
    const byLocalId = new Map<string, number>()
    map.objectEvents.forEach((raw, index) => {
      const id = String(raw.local_id ?? '')
      if (id === '' || id === '0') return
      const first = byLocalId.get(id)
      if (first === undefined) {
        byLocalId.set(id, index)
        return
      }
      add({
        severity: 'warning',
        code: 'object-local-id-duplicate',
        title: `${name} has two people with the same id`,
        detail: `Person ${first + 1} and person ${index + 1} are both ${id}. A script that moves or hides one reaches whichever the engine finds first.`,
        subject: 'object',
        index,
        map: here
      })
    })

    // 7. A background event the engine has no branch for.
    map.bgEvents.forEach((raw, index) => {
      const kind = String(raw.type ?? '')
      if (kind === 'sign' || kind === 'hidden_item' || kind === 'secret_base') return
      add({
        severity: 'error',
        code: 'background-kind-unknown',
        title: `${name} has a background event the game cannot handle`,
        detail: `Background event ${index + 1} is a "${kind}", which is not one of sign, hidden_item or secret_base.`,
        subject: 'events',
        index,
        map: here
      })
    })
  }

  return {
    status: 'ready',
    reason: '',
    scannedMaps: scanned,
    problems
  }
}

/**
 * A map by whatever the file called it.
 *
 * `dest_map` is a map *id* and `connections[].map` is sometimes a directory
 * name; the same two conventions the map render goes through `mapNameOf` for,
 * and for the same reason — nothing marks which is which.
 */
function mapNamed(session: ExpansionDocumentSession, reference: string): string {
  if (session.groups.positions.has(reference)) return reference
  return session.mapIds.get(reference) ?? ''
}

/** Which way a connection has to point for the way back to exist. */
const OPPOSITE: Readonly<Record<string, string>> = {
  north: 'south',
  south: 'north',
  east: 'west',
  west: 'east',
  up: 'down',
  down: 'up'
}

/** Only the kinds that carry a script, so a warp is never asked about one. */
export const SCRIPTED_EVENT_KINDS = CHECKED_KINDS
