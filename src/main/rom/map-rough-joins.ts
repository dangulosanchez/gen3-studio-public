import type { MapTileSense } from '@gen3/contracts'
import type { RomImage } from '@gen3/rom-core'
import {
  layoutForMap,
  learnCoast,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  roughJoins,
  seaLines,
  sketchShores,
  type MapProfileDefinition,
  type SenseGrid
} from '@gen3/rom-maps'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { readMapTileSense, readMapTileSenseForExpansion } from './map-tile-sense'

/**
 * Rough joins: the squares of a map whose cliff or coast piece has a join the
 * document's other maps on its tileset draw too rarely (`roughJoins`) — the
 * spots a person finishes by hand, marked faintly in Paint (`roughMarks`).
 *
 * The tile sense is the costly part, a sweep of every layout on the pair, so
 * it is kept per tileset pair and dropped when the document changes: a ROM's
 * image is a new object after every apply, undo and redo, and a project's
 * layout grids are read again after a write to them. The map's own learning
 * (`learnCoast` with the map left out) is cheap and done on every read.
 */

interface Held {
  readonly token: readonly unknown[]
  readonly sense: MapTileSense
}

/** Per open document, per tileset pair. */
const held = new WeakMap<object, Map<string, Held>>()

function sensed(
  owner: object,
  pair: string,
  token: readonly unknown[],
  read: () => MapTileSense
): MapTileSense {
  const pairs = held.get(owner) ?? new Map<string, Held>()
  held.set(owner, pairs)
  const was = pairs.get(pair)
  if (was && was.token.length === token.length && was.token.every((t, n) => t === token[n]))
    return was.sense
  const sense = read()
  pairs.set(pair, { token, sense })
  return sense
}

/**
 * Leaving out squares beside an enclosed pocket of water: an outline not
 * filled yet is a sketch in progress, and its joins against the water are
 * unfinished. The same rule applies to a new cliff line drawn on open water
 * before its land is filled (`seaLines`).
 */
export function roughMarks(sense: MapTileSense, grid: SenseGrid): number[] {
  const coast = learnCoast([sense.primary, sense.secondary], grid)
  const sketch = sketchShores(coast, grid)
  const lines = seaLines(coast, grid)
  return roughJoins(coast, grid).filter((i) => !sketch.has(i) && !lines.has(i))
}

/** The project's tile sense for a map's pair, kept until a layout on the pair is written. */
export function projectTileSense(
  project: ExpansionDocumentSession,
  group: number,
  number: number
): { sense: MapTileSense; grid: SenseGrid } {
  const name = project.groups.groups[group]?.[number]
  if (!name) throw new Error(`Map ${group}.${number} is not in this project`)
  const layout = project.layouts.byId.get(project.map(name).layout)
  if (!layout) throw new Error('This map has no resolvable layout')
  // The grids the tile sense reads, by identity: the session keeps each until
  // a write to its file.
  const token: unknown[] = []
  for (const l of project.layouts.layouts) {
    if (
      l.primaryTileset !== layout.primaryTileset &&
      l.secondaryTileset !== layout.secondaryTileset
    )
      continue
    try {
      token.push(project.layoutGrid(l))
    } catch {
      token.push(null)
    }
  }
  const sense = sensed(project, `${layout.primaryTileset}|${layout.secondaryTileset}`, token, () =>
    readMapTileSenseForExpansion(project, group, number)
  )
  return { sense, grid: project.layoutGrid(layout) }
}

export function readProjectRoughJoins(
  project: ExpansionDocumentSession,
  group: number,
  number: number
): number[] {
  const { sense, grid } = projectTileSense(project, group, number)
  return roughMarks(sense, grid)
}

/** The ROM's tile sense for a map's pair, kept until the image changes. */
export function romTileSense(
  owner: object,
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): { sense: MapTileSense; grid: SenseGrid } {
  const descriptor = readMapIndex(rom, profile).get({ group, number })
  if (!descriptor) throw new Error(`Map ${group}.${number} is not in this ROM`)
  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  if (!layout) throw new Error('This map has no resolvable layout')
  const grid = readMapGrid(rom, layout).grid
  if (!grid) throw new Error("This map's blocks cannot be read")
  const sense = sensed(owner, `${layout.primaryTileset}|${layout.secondaryTileset}`, [rom], () =>
    readMapTileSense(rom, profile, group, number)
  )
  return { sense, grid }
}

export function readRomRoughJoins(
  owner: object,
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): number[] {
  const { sense, grid } = romTileSense(owner, rom, profile, group, number)
  return roughMarks(sense, grid)
}
