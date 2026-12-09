import type { MapProblem, MapProblemsReport } from '@gen3/contracts'
import { GbaAddressSpace, type GbaPointer, type RomImage } from '@gen3/rom-core'
import {
  isEdgeConnection,
  layoutForMap,
  locateRoot,
  mapKeyToString,
  readMapConnections,
  readMapEvents,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  readMapScripts,
  readRegionMapSections,
  readWildEncounters,
  sectionNameForMap,
  type MapDescriptor,
  type MapIndexIssue,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import { mapRecordSemanticProblem } from './map-record-validation'
import { FIRST_LOCAL_ID, LAST_LOCAL_ID, localIdProblem } from './object-local-ids'
import { OPPOSITE_DIRECTION } from './map-connection-remove'
import { warpDestinationProblem } from './warp-destination'

/**
 * A read-only health pass over every map in the live image.
 *
 * Writers stop new invalid data at the boundary. This report answers the other
 * half of the problem: what was already in the ROM before this version of the
 * editor opened it? Nothing here proposes or applies a repair. In particular,
 * a missing reciprocal connection is a warning because one-way travel can be
 * deliberate, while an invalid warp is an error because the engine follows it
 * without a bounds check.
 */
export function inspectMapProblems(
  rom: RomImage,
  profile: MapProfileDefinition
): MapProblemsReport {
  const index = readMapIndex(rom, profile)
  const layouts = readMapLayoutTable(rom, profile)
  const regions = readRegionMapSections(rom, profile)
  const encounters = readWildEncounters(rom, profile)
  const space = new GbaAddressSpace(rom.size)
  const problems: MapProblem[] = []

  const mapIdentity = (descriptor: MapDescriptor): NonNullable<MapProblem['map']> => ({
    group: descriptor.key.group,
    number: descriptor.key.number,
    name: sectionNameForMap(regions, descriptor.header) ?? ''
  })

  const add = (problem: Omit<MapProblem, 'id'>, discriminator = problem.detail): void => {
    const where = problem.map ? `${problem.map.group}.${problem.map.number}` : 'rom'
    const at = problem.index === null ? '' : `:${problem.index}`
    problems.push({
      ...problem,
      id: `${problem.code}:${where}:${problem.subject}${at}:${discriminator}`
    })
  }

  const addReaderIssues = (
    issues: readonly MapIndexIssue[],
    subject: MapProblem['subject'],
    map: MapProblem['map'],
    severity: MapProblem['severity'] = 'error'
  ): void => {
    for (const issue of issues) {
      add({
        severity,
        code: `${subject}-${severity === 'warning' ? 'different' : 'unreadable'}`,
        title:
          severity === 'warning'
            ? `${subjectLabel(subject)} structure differs from the reference profile`
            : `${subjectLabel(subject)} data could not be read`,
        detail: `${issue.root}: ${issue.detail}`,
        subject,
        index: null,
        map
      })
    }
  }

  addReaderIssues(index.issues, 'map', null)
  // Expansion and relocated roots are expected facts about a hack, not map
  // problems. They remain available in the ROM/profile diagnostics; counting
  // them here would make every expanded project look unhealthy forever.
  addReaderIssues(layouts.issues, 'layout', null)
  addReaderIssues(regions.issues, 'region', null)
  addReaderIssues(encounters.issues, 'encounters', null)

  const layoutRoot = locateRoot(rom, profile.roots.mapLayouts)
  const layoutStride = profile.roots.mapLayouts.entryStride ?? 4
  const eventStructures = new Map(
    index.maps.map((descriptor) => [
      mapKeyToString(descriptor.key),
      readMapEvents(rom, descriptor.header)
    ])
  )
  const connectionStructures = new Map(
    index.maps.map((descriptor) => [
      mapKeyToString(descriptor.key),
      readMapConnections(rom, descriptor.header)
    ])
  )

  for (const descriptor of index.maps) {
    const map = mapIdentity(descriptor)
    const key = descriptor.key

    if (
      descriptor.header.regionMapSectionId >= regions.sections.length ||
      regions.sections[descriptor.header.regionMapSectionId] === null
    ) {
      add({
        severity: 'error',
        code: 'region-section-invalid',
        title: 'Region section cannot be resolved',
        detail:
          `Map ${mapKeyToString(key)} names region section ` +
          `${descriptor.header.regionMapSectionId}, but that entry is not readable in this ROM.`,
        subject: 'region',
        index: null,
        map
      })
    }

    const layout = layoutForMap(layouts, descriptor.header)
    if (!layout) {
      add({
        severity: 'error',
        code: 'layout-missing',
        title: 'Layout cannot be resolved',
        detail:
          `Map ${mapKeyToString(key)} names layout ${descriptor.header.layoutId}, ` +
          'but the live layout table has no readable entry there.',
        subject: 'layout',
        index: null,
        map
      })
    } else {
      // The header carries both a one-based table id and the resolved pointer.
      // The game follows the pointer; editors commonly resolve by id. If they
      // disagree, two readers see two different maps.
      if (layoutRoot.offset !== null && descriptor.header.layoutId > 0) {
        const entry = layoutRoot.offset + (descriptor.header.layoutId - 1) * layoutStride
        if (entry + 4 <= rom.size) {
          const tablePointer = rom.readU32LE(entry)
          if (tablePointer !== descriptor.header.layout) {
            add({
              severity: 'error',
              code: 'layout-authorities-disagree',
              title: 'Layout ID and pointer disagree',
              detail:
                `Map ${mapKeyToString(key)} says layout ${descriptor.header.layoutId}, whose table ` +
                `pointer is ${hex(tablePointer)}, but its header stores ${hex(descriptor.header.layout)}.`,
              subject: 'layout',
              index: null,
              map
            })
          }
        }
      }
      addReaderIssues(readMapGrid(rom, layout).issues, 'layout', map)
    }

    const events = eventStructures.get(mapKeyToString(key))!
    addStructurePointerProblem(add, space, descriptor.header.events, 'Event header', 'events', map)
    if (events.issues.length > 0 && space.tryToOffset(descriptor.header.events) !== null) {
      add({
        severity: 'error',
        code: 'events-structure-invalid',
        title: 'Event arrays cannot be trusted',
        detail:
          `Event header ${hex(descriptor.header.events)} has structural conflicts: ` +
          `${[...new Set(events.issues.map((issue) => issue.detail))].join('; ')}. ` +
          'Checks inside the affected arrays were skipped ' +
          'because those bytes are not trustworthy event records.',
        subject: 'events',
        index: null,
        map
      })
    }

    if (!events.invalidKinds.has('objects')) {
      for (const [objectIndex, object] of events.objects.entries()) {
        const detail = localIdProblem(events, object.localId, objectIndex)
        if (detail) {
          add({
            severity: 'error',
            code:
              object.localId < FIRST_LOCAL_ID || object.localId > LAST_LOCAL_ID
                ? 'local-id-reserved'
                : 'local-id-duplicate',
            title:
              object.localId < FIRST_LOCAL_ID || object.localId > LAST_LOCAL_ID
                ? `Person ${objectIndex} uses an engine local ID`
                : `Person ${objectIndex} shares a local ID`,
            detail,
            subject: 'object',
            index: objectIndex,
            map
          })
        }
        addScriptPointerProblem(
          add,
          space,
          object.script,
          true,
          `Person ${objectIndex}`,
          'object',
          objectIndex,
          map
        )
      }
    }

    if (!events.invalidKinds.has('warps')) {
      for (const [warpIndex, warp] of events.warps.entries()) {
        const destinationEvents = eventStructures.get(mapKeyToString(warp.destination))
        // The destination already owns a structural finding. Treating its
        // unreadable array as an empty array would manufacture one extra
        // "bad index" finding for every incoming warp.
        if (destinationEvents?.invalidKinds.has('warps')) continue

        const problem = warpDestinationProblem(
          rom,
          profile,
          warp.destination,
          warp.destinationWarpId
        )
        if (problem) {
          add({
            severity: problem.dangerous ? 'error' : 'warning',
            code: 'warp-destination-invalid',
            title: `Warp ${warpIndex} cannot be arrived at safely`,
            detail: problem.detail,
            subject: 'warp',
            index: warpIndex,
            map
          })
        }
      }
    }

    if (!events.invalidKinds.has('coordEvents')) {
      for (const [coordIndex, event] of events.coordEvents.entries()) {
        addScriptPointerProblem(
          add,
          space,
          event.script,
          true,
          `Trigger ${coordIndex}`,
          'events',
          coordIndex,
          map
        )
      }
    }

    if (!events.invalidKinds.has('bgEvents')) {
      for (const [backgroundIndex, event] of events.bgEvents.entries()) {
        if (event.type === 'script') {
          addScriptPointerProblem(
            add,
            space,
            event.script,
            true,
            `Background event ${backgroundIndex}`,
            'events',
            backgroundIndex,
            map
          )
        } else if (event.type === 'unknown') {
          add({
            severity: 'warning',
            code: 'background-kind-unknown',
            title: `Background event ${backgroundIndex} has an unknown kind`,
            detail:
              `Kind ${event.kind} is preserved as raw data because this profile cannot say what ` +
              'its payload means.',
            subject: 'events',
            index: backgroundIndex,
            map
          })
        }
      }
    }

    const connections = connectionStructures.get(mapKeyToString(key))!
    if (!connections.valid) {
      add({
        severity: 'error',
        code: 'connections-structure-invalid',
        title: 'Connection list cannot be trusted',
        detail:
          `Connection list ${hex(descriptor.header.connections)} has structural conflicts: ` +
          `${[...new Set(connections.issues.map((issue) => issue.detail))].join('; ')}. ` +
          'Checks inside the list were skipped because those bytes are not trustworthy records.',
        subject: 'connection',
        index: null,
        map
      })
    }
    for (const [connectionIndex, connection] of connections.connections.entries()) {
      const semantic = mapRecordSemanticProblem(
        { record: 'connection', index: connectionIndex },
        {
          direction: connection.direction,
          offset: connection.offset,
          group: connection.destination.group,
          number: connection.destination.number
        },
        {
          mapExists: (group, number) => index.get({ group, number }) !== undefined,
          regionSectionCount: regions.sections.length
        }
      )
      if (semantic) {
        add({
          severity: 'error',
          code: 'connection-invalid',
          title: `Connection ${connectionIndex} cannot be followed safely`,
          detail: semantic,
          subject: 'connection',
          index: connectionIndex,
          map
        })
        continue
      }

      const destinationConnections = connectionStructures.get(
        mapKeyToString(connection.destination)
      )
      // The destination owns the structural finding. Treating its withheld
      // records as an empty list would manufacture a one-way warning for every
      // otherwise valid connection that arrives there.
      if (destinationConnections && !destinationConnections.valid) continue

      const reciprocalCount = countExactReciprocals(
        destinationConnections?.connections ?? [],
        key,
        connection
      )
      if (reciprocalCount === 0) {
        add({
          severity: 'warning',
          code: 'connection-one-way',
          title: `Connection ${connectionIndex} has no exact way back`,
          detail:
            `Map ${mapKeyToString(key)} connects to ${mapKeyToString(connection.destination)}, ` +
            'but that map has no opposite connection at the negated offset. This may be deliberate.',
          subject: 'connection',
          index: connectionIndex,
          map
        })
      } else if (reciprocalCount > 1) {
        add({
          severity: 'error',
          code: 'connection-reciprocal-ambiguous',
          title: `Connection ${connectionIndex} has ${reciprocalCount} possible ways back`,
          detail:
            'Direction, destination, and negated offset identify more than one return connection. ' +
            'The editor will refuse to guess which one is its partner.',
          subject: 'connection',
          index: connectionIndex,
          map
        })
      }
    }

    const scripts = readMapScripts(rom, descriptor.header)
    addStructurePointerProblem(
      add,
      space,
      descriptor.header.scripts,
      'Level-script table',
      'scripts',
      map
    )
    const invalidScriptPointers: string[] = []
    for (const [scriptIndex, entry] of scripts.entries.entries()) {
      if (entry.script !== null && space.tryToOffset(entry.script) === null) {
        invalidScriptPointers.push(`level script ${scriptIndex}: ${hex(entry.script)}`)
      }
      for (const [conditionIndex, condition] of entry.conditions.entries()) {
        if (space.tryToOffset(condition.script) === null) {
          invalidScriptPointers.push(
            `level script ${scriptIndex}, condition ${conditionIndex}: ${hex(condition.script)}`
          )
        }
      }
    }
    if (
      space.tryToOffset(descriptor.header.scripts) !== null &&
      (scripts.issues.length > 0 || invalidScriptPointers.length > 0)
    ) {
      const shown = invalidScriptPointers.slice(0, 3).join('; ')
      const remainder = invalidScriptPointers.length - 3
      const evidence = [
        ...scripts.issues.map((issue) => issue.detail),
        invalidScriptPointers.length > 0
          ? `unresolvable pointer${invalidScriptPointers.length === 1 ? '' : 's'} ${shown}` +
            (remainder > 0 ? `; and ${remainder} more` : '')
          : null
      ].filter((part): part is string => part !== null)
      add({
        severity: 'error',
        code: 'script-table-malformed',
        title: 'Level-script table cannot be followed safely',
        detail:
          `Table ${hex(descriptor.header.scripts)} contains ${evidence.join('; ')}. ` +
          'Child findings are folded into this structural cause.',
        subject: 'scripts',
        index: null,
        map
      })
    }
  }

  for (const set of encounters.sets) {
    const descriptor = index.get(set.map)
    const map: MapProblem['map'] = descriptor
      ? mapIdentity(descriptor)
      : { group: set.map.group, number: set.map.number, name: '' }
    if (!descriptor) {
      add({
        severity: 'error',
        code: 'encounters-map-missing',
        title: 'Encounter row names a missing map',
        detail: `The wild-encounter table contains map ${mapKeyToString(set.map)}, which is not in this ROM.`,
        subject: 'encounters',
        index: null,
        map
      })
    }

    for (const area of [set.land, set.water, set.rockSmash, set.fishing]) {
      if (!area) continue
      for (const slot of area.slots) {
        if (slot.minLevel > slot.maxLevel) {
          add({
            severity: 'error',
            code: 'encounter-levels-reversed',
            title: `${area.kind} encounter slot ${slot.slot} has reversed levels`,
            detail:
              `Minimum level ${slot.minLevel} is above maximum level ${slot.maxLevel}. ` +
              'The bytes are readable, but the range has no valid result.',
            subject: 'encounters',
            index: slot.slot,
            map
          })
        }
      }
    }
  }

  const unique = [...new Map(problems.map((problem) => [problem.id, problem])).values()]
  unique.sort(compareProblems)
  const errors = unique.filter((problem) => problem.severity === 'error').length
  const warnings = unique.length - errors

  return {
    status: 'ready',
    reason:
      unique.length === 0
        ? `Scanned ${index.maps.length} maps and found no problems.`
        : `Scanned ${index.maps.length} maps and found ${errors} error${errors === 1 ? '' : 's'} ` +
          `and ${warnings} warning${warnings === 1 ? '' : 's'}.`,
    scannedMaps: index.maps.length,
    problems: unique
  }
}

type AddProblem = (problem: Omit<MapProblem, 'id'>, discriminator?: string) => void

function addStructurePointerProblem(
  add: AddProblem,
  space: GbaAddressSpace,
  pointer: GbaPointer,
  owner: string,
  subject: MapProblem['subject'],
  map: NonNullable<MapProblem['map']>
): void {
  // A null pointer means this map simply has none of that optional structure.
  if (pointer === 0 || space.tryToOffset(pointer) !== null) return
  add({
    severity: 'error',
    code: `${subject}-pointer-invalid`,
    title: `${owner} points outside the ROM`,
    detail: `${owner} pointer ${hex(pointer)} cannot be resolved in this ROM.`,
    subject,
    index: null,
    map
  })
}

function addScriptPointerProblem(
  add: AddProblem,
  space: GbaAddressSpace,
  pointer: GbaPointer,
  zeroMeansNone: boolean,
  owner: string,
  subject: MapProblem['subject'],
  index: number,
  map: NonNullable<MapProblem['map']>
): void {
  if (zeroMeansNone && pointer === 0) return
  if (space.tryToOffset(pointer) !== null) return
  add({
    severity: 'error',
    code: 'script-pointer-invalid',
    title: `${owner} points outside the ROM`,
    detail:
      `${owner}'s script pointer is ${hex(pointer)}. The script interpreter cannot resolve ` +
      'that address in this ROM.',
    subject,
    index,
    map
  })
}

function countExactReciprocals(
  candidates: ReturnType<typeof readMapConnections>['connections'],
  from: MapKey,
  connection: ReturnType<typeof readMapConnections>['connections'][number]
): number {
  const opposite = OPPOSITE_DIRECTION[connection.direction]
  if (opposite === undefined) return 0
  return candidates.filter(
    (candidate) =>
      candidate.direction === opposite &&
      candidate.destination.group === from.group &&
      candidate.destination.number === from.number &&
      (isEdgeConnection(connection.direction)
        ? candidate.offset === -connection.offset
        : candidate.offset === 0)
  ).length
}

function compareProblems(left: MapProblem, right: MapProblem): number {
  if (left.severity !== right.severity) return left.severity === 'error' ? -1 : 1
  if (left.map === null) return right.map === null ? left.title.localeCompare(right.title) : -1
  if (right.map === null) return 1
  return (
    left.map.group - right.map.group ||
    left.map.number - right.map.number ||
    left.subject.localeCompare(right.subject) ||
    (left.index ?? -1) - (right.index ?? -1) ||
    left.title.localeCompare(right.title)
  )
}

function subjectLabel(subject: MapProblem['subject']): string {
  return subject === 'events' ? 'Event' : subject[0]!.toUpperCase() + subject.slice(1)
}

function hex(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(8, '0')}`
}
