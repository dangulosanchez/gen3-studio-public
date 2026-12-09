import type { MapReachReport, MapTileSense } from '@gen3/contracts'
import type { RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  areasCutOff,
  edgeDirectionLabel,
  findReach,
  isReported,
  isEdgeConnection,
  layoutForMap,
  metatileBehaviorName,
  readHealLocations,
  readMapConnections,
  readMapEvents,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  readMetatile,
  readTilesetPair,
  walkableWalls,
  type EdgeDirectionLabel,
  type MapProfileDefinition,
  type ReachInput
} from '@gen3/rom-maps'
import { readHealLocationSummariesForProject } from './expansion-heal-locations'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { projectTileSense, romTileSense } from './map-rough-joins'

/**
 * Where a player cannot walk to on a map (`findReach`), for the status bar's
 * "N areas need Surf · N can't be reached", and what blocking the walkable
 * trees and cliffs would cut off, for the walls chip.
 *
 * The flood is cheap; the tile sense the walls come from is not, so it is the
 * rough joins' own, kept per tileset pair until the document changes.
 */

/**
 * `watch` is ground the editor saw Block cut off. Such an area is shown
 * whatever its size until a path reaches it again: the chip warned about it,
 * so the status bar must be able to take the person there, even when it is a
 * walled-in pocket of the kind retail leaves as scenery.
 */
function report(
  input: ReachInput,
  sense: MapTileSense,
  watch: readonly number[] = []
): MapReachReport {
  const now = findReach(input)
  const watched = new Set(watch)
  const walls = new Set<number>()
  for (const side of [sense.primary, sense.secondary])
    for (const tile of side?.tiles ?? []) if (tile.wall) walls.add(tile.id)
  const walked = walls.size ? walkableWalls(input.cells, (id) => walls.has(id)) : []
  let cut: readonly { readonly cells: readonly number[] }[] = []
  if (walked.length) {
    const cells = input.cells.slice()
    for (const i of walked) cells[i] |= 0x0400
    cut = areasCutOff(now, findReach({ ...input, cells }))
  }
  return {
    areas: now.areas
      .filter((area) => isReported(area) || area.cells.some((i) => watched.has(i)))
      .map((area) => ({ kind: area.kind, squares: [...area.cells] })),
    wallsCutOff: cut.length,
    wallsCutOffSquares: cut.flatMap((area) => area.cells),
    fromLargestGround: now.fromLargestGround
  }
}

/** The pieces of a ROM map the flood reads. */
export function romReachInput(
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): ReachInput {
  const descriptor = readMapIndex(rom, profile).get({ group, number })
  if (!descriptor) throw new Error(`Map ${group}.${number} is not in this ROM`)
  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  if (!layout) throw new Error('This map has no resolvable layout')
  const grid = readMapGrid(rom, layout).grid
  if (!grid) throw new Error("This map's blocks cannot be read")
  const pair = readTilesetPair(rom, layout, profile)
  const split = profile.tileset.metatilesInPrimary
  const healed = readHealLocations(rom, profile).locations.filter(
    (l) => l.map.group === group && l.map.number === number
  )
  const connections = readMapConnections(rom, descriptor.header).connections
  const has = (direction: ConnectionDirection): boolean =>
    connections.some((c) => c.direction === direction)
  return {
    width: grid.width,
    height: grid.height,
    cells: grid.cells,
    behaviorOf: (id) => {
      const graphics = id < split ? pair.primary : pair.secondary
      const metatile = graphics ? readMetatile(rom, graphics, id < split ? id : id - split) : null
      return metatile ? metatileBehaviorName(metatile.attributes.behavior) : ''
    },
    arrivals: [...readMapEvents(rom, descriptor.header).warps, ...healed],
    edges: connections
      .filter((c) => isEdgeConnection(c.direction))
      .map((c) => edgeDirectionLabel(c.direction)),
    dive: has(ConnectionDirection.Emerge)
      ? 'underwater'
      : has(ConnectionDirection.Dive)
        ? 'surface'
        : undefined
  }
}

const PROJECT_EDGES: Readonly<Record<string, EdgeDirectionLabel>> = {
  up: 'North',
  down: 'South',
  left: 'West',
  right: 'East'
}

/** The pieces of a project map the flood reads. */
export function projectReachInput(
  project: ExpansionDocumentSession,
  group: number,
  number: number
): ReachInput {
  const name = project.groups.groups[group]?.[number]
  if (!name) throw new Error(`Map ${group}.${number} is not in this project`)
  const map = project.map(name)
  const layout = project.layouts.byId.get(map.layout)
  if (!layout) throw new Error('This map has no resolvable layout')
  const grid = project.layoutGrid(layout)
  // The project numbers its own behaviours; name them from its header.
  const names = new Map<number, string>()
  for (const [symbol, value] of project.symbols.values)
    if (symbol.startsWith('MB_') && !names.has(value)) names.set(value, symbol)
  const primary = layout.primaryTileset ? project.tileset(layout.primaryTileset) : null
  const secondary = layout.secondaryTileset ? project.tileset(layout.secondaryTileset) : null
  // A map that shares another's events arrives by the owner's warps.
  const owner = map.sharedEventsMap ? project.map(map.sharedEventsMap) : map
  const warps = owner.warpEvents.flatMap((w) =>
    typeof w.x === 'number' && typeof w.y === 'number' ? [{ x: w.x, y: w.y }] : []
  )
  const healed = readHealLocationSummariesForProject(project).filter(
    (l) => l.group === group && l.number === number
  )
  return {
    width: grid.width,
    height: grid.height,
    cells: grid.cells,
    behaviorOf: (id) => {
      const data = id < 512 ? primary : secondary
      const local = id < 512 ? id : id - 512
      if (!data || local >= data.metatileCount) return ''
      return names.get(data.attributes[local * 2]) ?? ''
    },
    arrivals: [...warps, ...healed],
    edges: map.connections.flatMap((c) =>
      PROJECT_EDGES[c.direction] ? [PROJECT_EDGES[c.direction]] : []
    ),
    dive: map.connections.some((c) => c.direction === 'emerge')
      ? 'underwater'
      : map.connections.some((c) => c.direction === 'dive')
        ? 'surface'
        : undefined
  }
}

export function readRomReach(
  owner: object,
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number,
  watch?: readonly number[]
): MapReachReport {
  return report(
    romReachInput(rom, profile, group, number),
    romTileSense(owner, rom, profile, group, number).sense,
    watch
  )
}

export function readProjectReach(
  project: ExpansionDocumentSession,
  group: number,
  number: number,
  watch?: readonly number[]
): MapReachReport {
  return report(
    projectReachInput(project, group, number),
    projectTileSense(project, group, number).sense,
    watch
  )
}
