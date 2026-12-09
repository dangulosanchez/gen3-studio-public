import type { MapTileSense } from '@gen3/contracts'
import type { RomImage } from '@gen3/rom-core'
import {
  inferHeights,
  layoutForMap,
  learnHeights,
  planHeights,
  planStairs,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  type HeightBlock,
  type HeightsAnswer,
  type HeightsSense,
  type MapProfileDefinition,
  type SenseGrid
} from '@gen3/rom-maps'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { readMapTileSense, readMapTileSenseForExpansion } from './map-tile-sense'

/**
 * What Heights learns about a project map: the evidence each backend has,
 * gathered for `learnHeights` (packages/rom-maps/src/heights.ts). No
 * contract yet — this is phase 1's harness and phase 2's starting point.
 */

/**
 * Both halves of a map's tile sense as one block list. Each half numbers
 * its materials from 0, so the secondary's are moved past the primary's;
 * otherwise a town's "Group 1" would read as the primary's cliff.
 */
export function heightBlocks(sense: MapTileSense): HeightBlock[] {
  const primary = sense.primary?.tiles ?? []
  const offset = sense.primary?.materials.length ?? 0
  const secondary = (sense.secondary?.tiles ?? []).map((t) => ({
    ...t,
    material: t.material + offset,
    neighbours: t.neighbours.map((side) =>
      side.map(([m, c]): [number, number] => [m < 0 ? m : m + offset, c])
    )
  }))
  return [...primary, ...secondary]
}

/**
 * Heights' knowledge from every layout of a project that shares a primary
 * tileset — the cliffs live in the primary, so those are the maps whose
 * cliffs are evidence — in the style of `style` (the map being edited).
 * `except` leaves a layout out, for measuring how well the rest of the
 * document predicts it.
 */
export function learnProjectHeights(
  project: ExpansionDocumentSession,
  primaryTileset: string,
  tiles: readonly HeightBlock[],
  style: SenseGrid | null,
  except?: string
): HeightsSense {
  const grids: SenseGrid[] = []
  for (const l of project.layouts.layouts) {
    if (l.primaryTileset !== primaryTileset || l.id === except) continue
    try {
      const g = project.layoutGrid(l)
      grids.push({ width: g.width, height: g.height, cells: g.cells })
    } catch {
      continue
    }
  }
  return learnHeights({ tiles, grids, style })
}

/** Heights' knowledge for editing one project map, in that map's style. */
export function projectHeightsSense(
  project: ExpansionDocumentSession,
  group: number,
  number: number,
  except?: string
): { sense: HeightsSense; grid: SenseGrid; tiles: HeightBlock[] } {
  const name = project.groups.groups[group]?.[number]
  if (!name) throw new Error(`Map ${group}.${number} is not in this project`)
  const layout = project.layouts.byId.get(project.map(name).layout)
  if (!layout) throw new Error('This map has no resolvable layout')
  const g = project.layoutGrid(layout)
  const grid = { width: g.width, height: g.height, cells: g.cells }
  const tiles = heightBlocks(readMapTileSenseForExpansion(project, group, number))
  return {
    sense: learnProjectHeights(project, layout.primaryTileset ?? '', tiles, grid, except),
    grid,
    tiles
  }
}

/**
 * Heights' knowledge for editing one ROM map, in that map's style: every
 * layout sharing its primary tileset is evidence. `layoutKey` names the
 * layout for the sidecar's answers (its index in the layout table).
 */
export function romHeightsSense(
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): { sense: HeightsSense; grid: SenseGrid; layoutKey: string } {
  const descriptor = readMapIndex(rom, profile).get({ group, number })
  if (!descriptor) throw new Error(`Map ${group}.${number} is not in this ROM`)
  const table = readMapLayoutTable(rom, profile)
  const layout = layoutForMap(table, descriptor.header)
  if (!layout) throw new Error('This map has no resolvable layout')
  const own = readMapGrid(rom, layout).grid
  if (!own) throw new Error("This map's blocks cannot be read")
  const grids: SenseGrid[] = []
  for (const l of table.layouts) {
    if (!l || l.primaryTileset !== layout.primaryTileset) continue
    const g = readMapGrid(rom, l).grid
    if (g) grids.push({ width: g.width, height: g.height, cells: g.cells })
  }
  const grid = { width: own.width, height: own.height, cells: own.cells }
  return {
    sense: learnHeights({
      tiles: heightBlocks(readMapTileSense(rom, profile, group, number)),
      grids,
      style: grid
    }),
    grid,
    layoutKey: String(descriptor.header.layoutId)
  }
}

/** What the editor shows for a map's heights. */
export interface HeightsView {
  readonly width: number
  readonly height: number
  readonly levels: number[]
  readonly cliff: number[]
  readonly stairs: number[]
  readonly locked: number[]
  readonly keeper: number[]
  readonly ambiguities: {
    readonly kind: string
    readonly note: string
    readonly squares: number[]
    readonly ask?: { readonly at: number; readonly axis: 'ns' | 'we' }
  }[]
  readonly answers: HeightsAnswer[]
}

/** The cell edits and problems of one Heights gesture. */
export interface HeightsGesture {
  readonly cells: { index: number; metatileId: number; collision: number; elevation: number }[]
  readonly problems: { kind: string; note: string; squares: number[] }[]
}

/** A grid with the editor's unapplied paint laid over it: what the person sees. */
export function shownGrid(
  grid: SenseGrid,
  pending: readonly { index: number; metatileId: number; collision: number; elevation: number }[]
): SenseGrid {
  if (!pending.length) return grid
  const cells = grid.cells.slice()
  for (const p of pending)
    if (p.index >= 0 && p.index < cells.length)
      cells[p.index] =
        (p.metatileId & 0x3ff) | ((p.collision & 3) << 10) | ((p.elevation & 15) << 12)
  return { ...grid, cells }
}

export function heightsView(
  sense: HeightsSense,
  grid: SenseGrid,
  answers: readonly HeightsAnswer[]
): HeightsView {
  const read = inferHeights(grid, sense, answers)
  return {
    width: grid.width,
    height: grid.height,
    levels: [...read.levels],
    cliff: [...read.cliff],
    stairs: [...read.stairs],
    locked: [...read.locked],
    keeper: [...read.keeper],
    ambiguities: read.ambiguities.map((a) => ({
      kind: a.kind,
      note: a.note,
      squares: [...a.squares],
      ...(a.ask ? { ask: a.ask } : {})
    })),
    answers: [...answers]
  }
}

/**
 * One Raise or Lower stroke: every covered square goes to the level at the
 * stroke's start, one up or one down — so a stroke makes one flat terrace —
 * and the cliffs are redrawn to match.
 */
export function heightsStroke(
  sense: HeightsSense,
  grid: SenseGrid,
  answers: readonly HeightsAnswer[],
  squares: readonly number[],
  start: number,
  direction: 1 | -1
): HeightsGesture {
  const read = inferHeights(grid, sense, answers)
  const covered = [...new Set(squares)].filter((i) => i >= 0 && i < grid.cells.length)
  if (!covered.length || start < 0 || start >= grid.cells.length) return { cells: [], problems: [] }
  const target = read.levels[start] + direction
  const levels = Int16Array.from(read.levels)
  // Trees and rocks the stroke covers that belong to a wood carrying on past
  // it stay where they stood: the terrace's edge is drawn on the ground
  // beside them, where it can be seen and read back, not hidden in a wood
  // that would then stand on two levels at once. A clump the stroke takes
  // whole goes up with it.
  const inside = new Set(covered)
  const { width } = grid
  const stays = new Set<number>()
  const queue: number[] = []
  for (const i of covered) {
    if (!read.keeper[i]) continue
    const x = i % width
    for (const j of [x > 0 ? i - 1 : -1, x + 1 < width ? i + 1 : -1, i - width, i + width])
      if (j >= 0 && j < levels.length && !inside.has(j) && read.keeper[j]) {
        stays.add(i)
        queue.push(i)
        break
      }
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q]
    const x = i % width
    for (const j of [x > 0 ? i - 1 : -1, x + 1 < width ? i + 1 : -1, i - width, i + width])
      if (j >= 0 && inside.has(j) && read.keeper[j] && !stays.has(j)) {
        stays.add(j)
        queue.push(j)
      }
  }
  for (const i of covered) if (!stays.has(i)) levels[i] = target
  const plan = planHeights(
    grid,
    sense,
    levels,
    covered.filter((i) => levels[i] === target),
    answers
  )
  return {
    cells: plan.edits.map((e) => ({ ...e })),
    problems: plan.problems.map((p) => ({ ...p, squares: [...p.squares] }))
  }
}

/** Stairs added at a cliff square, or the stairs there taken away. */
export function heightsStairs(
  sense: HeightsSense,
  grid: SenseGrid,
  answers: readonly HeightsAnswer[],
  at: number
): HeightsGesture {
  const read = inferHeights(grid, sense, answers)
  const plan = planStairs(grid, sense, read.levels, at, answers)
  return {
    cells: plan.edits.map((e) => ({ ...e })),
    problems: plan.problems.map((p) => ({ ...p, squares: [...p.squares] }))
  }
}

/** A project map's grid as it is now, without learning anything. */
export function projectHeightsGrid(
  project: ExpansionDocumentSession,
  group: number,
  number: number
): SenseGrid {
  const name = project.groups.groups[group]?.[number]
  if (!name) throw new Error(`Map ${group}.${number} is not in this project`)
  const layout = project.layouts.byId.get(project.map(name).layout)
  if (!layout) throw new Error('This map has no resolvable layout')
  const g = project.layoutGrid(layout)
  return { width: g.width, height: g.height, cells: g.cells }
}

/** A ROM map's grid as it is now, without learning anything. */
export function romHeightsGrid(
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): SenseGrid {
  const descriptor = readMapIndex(rom, profile).get({ group, number })
  if (!descriptor) throw new Error(`Map ${group}.${number} is not in this ROM`)
  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  const own = layout ? readMapGrid(rom, layout).grid : null
  if (!own) throw new Error("This map's blocks cannot be read")
  return { width: own.width, height: own.height, cells: own.cells }
}

/**
 * What Heights learned from depends on cliffs only: a fingerprint of where
 * the map's cliff pieces are and which they are. Painting grass or trees
 * leaves it alone, so nothing is learned again for it.
 */
export function cliffSignature(grid: SenseGrid, sense: HeightsSense): number {
  let hash = 0x811c9dc5
  grid.cells.forEach((cell, index) => {
    const block = cell & 0x3ff
    if (!sense.cliff.has(block)) return
    hash = Math.imul(hash ^ index, 0x01000193)
    hash = Math.imul(hash ^ block, 0x01000193)
  })
  return hash >>> 0
}

/** The sidecar's key for a ROM map's layout: its layout id. */
export function romHeightsLayoutKey(
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): string {
  const descriptor = readMapIndex(rom, profile).get({ group, number })
  if (!descriptor) throw new Error(`Map ${group}.${number} is not in this ROM`)
  return String(descriptor.header.layoutId)
}
