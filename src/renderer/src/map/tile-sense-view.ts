import type { MapReachReport, MapTileSense, TilesetSense } from '@gen3/contracts'
import {
  decodeMapCell,
  findPathKits,
  fixShape,
  keptByArea,
  learnCoast,
  planCliffPen,
  planFillToSketch,
  planMaterialPaint,
  planPathPaint,
  roleFromShares,
  type Autotiler,
  type Coast,
  type ShapeKnowledge,
  type SketchFill,
  type MaterialEdit,
  type KitKind,
  type PairCounts,
  type PieceSet
} from '@gen3/rom-maps'
import { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * The Understanding view's reading of a map: what each block is, as the main
 * process learned it from every map sharing the tileset (or from the verified
 * retail table). The canvas colours by material; the status bar and legend say
 * the rest in words.
 */

export type SenseSide = 'primary' | 'secondary'

export interface SenseCell {
  /** Which tileset's reading this comes from, and the material's index in it. */
  readonly side: SenseSide
  readonly index: number
  readonly material: string
  readonly color: string
  readonly role: string
  readonly tree: string
  readonly tag: string
  readonly walk: number
  readonly source: TilesetSense['source']
}

const ROLE_WORDS: Readonly<Record<string, string>> = {
  interior: 'inside',
  top: 'top edge',
  bottom: 'bottom edge',
  left: 'left edge',
  right: 'right edge',
  'corner-tl': 'top-left corner',
  'corner-tr': 'top-right corner',
  'corner-bl': 'bottom-left corner',
  'corner-br': 'bottom-right corner',
  'inner-tl': 'inside corner, top-left',
  'inner-tr': 'inside corner, top-right',
  'inner-bl': 'inside corner, bottom-left',
  'inner-br': 'inside corner, bottom-right',
  'strip-h': 'thin strip, across',
  'strip-v': 'thin strip, up and down',
  standalone: 'stands alone',
  varies: 'varies'
}

const TREE_WORDS: Readonly<Record<string, string>> = {
  stack: 'tree into tree',
  'canopy-walk': 'treetop you walk behind',
  'canopy-surf': 'treetop you Surf behind',
  trunk: 'trunk row',
  side: 'forest side',
  'canopy-solid': 'tree tip over rock',
  other: 'tree piece'
}

/** Metatile id → what it is, or null for a block no map paints. */
export function senseLookup(sense: MapTileSense | null): (metatileId: number) => SenseCell | null {
  const table = new Map<number, SenseCell>()
  for (const which of ['primary', 'secondary'] as const) {
    const side = sense?.[which]
    if (!side) continue
    for (const tile of side.tiles) {
      const material = side.materials[tile.material]
      if (!material) continue
      table.set(tile.id, {
        side: which,
        index: tile.material,
        material: material.name,
        color: material.color,
        role: tile.role,
        tree: tile.tree,
        tag: tile.tag,
        walk: tile.walk,
        source: side.source
      })
    }
  }
  return (metatileId): SenseCell | null => table.get(metatileId) ?? null
}

/** "Mountain and cliff · top edge · ledge, jump south" */
export function describeSense(cell: SenseCell): string {
  const parts = [
    cell.material,
    cell.tree ? (TREE_WORDS[cell.tree] ?? cell.tree) : (ROLE_WORDS[cell.role] ?? cell.role)
  ]
  if (cell.tag) parts.push(cell.tag)
  if (cell.source === 'learned') parts.push('learned')
  return parts.join(' · ')
}

export interface SenseLegendEntry {
  readonly side: SenseSide
  readonly index: number
  readonly name: string
  readonly color: string
  readonly cells: number
}

/** The materials this map actually paints, most cells first. */
export function senseLegend(
  lookup: (metatileId: number) => SenseCell | null,
  cells: Uint16Array
): SenseLegendEntry[] {
  const tally = new Map<string, SenseLegendEntry>()
  for (const raw of cells) {
    const cell = lookup(decodeMapCell(raw).metatileId)
    if (!cell) continue
    const key = `${cell.side}:${cell.index}`
    const held = tally.get(key)
    tally.set(key, {
      side: cell.side,
      index: cell.index,
      name: cell.material,
      color: cell.color,
      cells: (held?.cells ?? 0) + 1
    })
  }
  return [...tally.values()].sort((a, b) => b.cells - a.cells)
}

/**
 * Reads the map's tile sense while the view is up.
 *
 * Re-read when `version` changes (an applied edit changes the evidence), and not
 * at all while the view is off: it sweeps every map sharing the tileset.
 */
export function useMapTileSense(
  sessionId: string,
  group: number,
  number: number,
  enabled: boolean,
  version: unknown
): { readonly sense: MapTileSense | null; readonly error: string | null } {
  const [state, setState] = useState<{ sense: MapTileSense | null; error: string | null }>({
    sense: null,
    error: null
  })
  // A renderer built ahead of its main process says so rather than failing.
  const available = typeof requireStudioApi().readMapTileSense === 'function'
  useEffect(() => {
    if (!enabled || !available) return
    let canceled = false
    requireStudioApi()
      .readMapTileSense(sessionId, group, number)
      .then((sense) => {
        if (!canceled) setState({ sense, error: null })
      })
      .catch((cause: unknown) => {
        if (!canceled)
          setState({
            sense: null,
            error: cause instanceof Error ? cause.message : 'Reading tile meanings failed.'
          })
      })
    return () => {
      canceled = true
    }
  }, [sessionId, group, number, enabled, available, version])
  return available ? state : { sense: null, error: 'This build cannot read tile meanings yet.' }
}

/**
 * Rough joins on the map as committed (`readMapRoughJoins`): read again when
 * `version` changes — the render, re-read after every commit and undo — and
 * not at all while Paint is not up. Empty when the main process cannot say.
 */
export function useRoughJoins(
  sessionId: string,
  group: number,
  number: number,
  enabled: boolean,
  version: unknown
): readonly number[] {
  const [state, setState] = useState<{ key: string; squares: readonly number[] }>({
    key: '',
    squares: []
  })
  const key = `${sessionId}:${group}.${number}`
  const available = typeof requireStudioApi().readMapRoughJoins === 'function'
  useEffect(() => {
    if (!enabled || !available) return
    let canceled = false
    requireStudioApi()
      .readMapRoughJoins(sessionId, group, number)
      .then(({ squares }) => {
        if (!canceled) setState({ key, squares })
      })
      .catch(() => {
        if (!canceled) setState({ key, squares: [] })
      })
    return () => {
      canceled = true
    }
  }, [sessionId, group, number, key, enabled, available, version])
  return enabled && state.key === key ? state.squares : []
}

/**
 * Where a player cannot walk to on the committed map (`readMapReach`), read
 * like the rough joins: again when `version` changes, not while Paint is
 * down. Null when the main process cannot say.
 */
export function useMapReach(
  sessionId: string,
  group: number,
  number: number,
  enabled: boolean,
  version: unknown,
  /** Squares Block cut off on this map, reported whatever their size (stable identity). */
  watch: readonly number[]
): MapReachReport | null {
  const [state, setState] = useState<{ key: string; report: MapReachReport | null }>({
    key: '',
    report: null
  })
  const key = `${sessionId}:${group}.${number}`
  const available = typeof requireStudioApi().readMapReach === 'function'
  useEffect(() => {
    if (!enabled || !available) return
    let canceled = false
    requireStudioApi()
      .readMapReach(sessionId, group, number, watch)
      .then((report) => {
        if (!canceled) setState({ key, report })
      })
      .catch(() => {
        if (!canceled) setState({ key, report: null })
      })
    return () => {
      canceled = true
    }
  }, [sessionId, group, number, key, enabled, available, version, watch])
  return enabled && state.key === key ? state.report : null
}

/** "2 areas need Surf · 1 can't be reached", or '' when there is nothing to say. */
export function reachLabel(report: MapReachReport | null): string {
  if (!report) return ''
  const surf = report.areas.filter((a) => a.kind === 'surf').length
  const none = report.areas.length - surf
  const parts: string[] = []
  if (surf) parts.push(`${surf} ${surf === 1 ? 'area needs' : 'areas need'} Surf`)
  if (none) parts.push(`${none}${surf ? '' : none === 1 ? ' area' : ' areas'} can't be reached`)
  return parts.join(' · ')
}

/** The square to centre an area on: the one of its own nearest its middle. */
export function areaCentre(squares: readonly number[], width: number): number {
  let sx = 0
  let sy = 0
  for (const i of squares) {
    sx += i % width
    sy += Math.floor(i / width)
  }
  const cx = sx / squares.length
  const cy = sy / squares.length
  let best = squares[0]
  let bestD = Infinity
  for (const i of squares) {
    const d = ((i % width) - cx) ** 2 + (Math.floor(i / width) - cy) ** 2
    if (d < bestD) {
      best = i
      bestD = d
    }
  }
  return best
}

/** A material armed as the brush: paint it and its edges are chosen for you. */
export interface MaterialBrush {
  readonly side: SenseSide
  readonly index: number
  readonly name: string
  readonly color: string
  /**
   * A path kit: paint exactly these pieces (see `findPathKits`), never the
   * material's other blocks. `seed` is its inside piece, which tells two kits
   * of one material apart.
   */
  readonly kit?: PieceSet
  readonly seed?: number
  /** Which list the kit is in: a path, water, or a mountain. */
  readonly kind?: KitKind
}

/** Whether two brushes are the same choice. */
export const sameBrush = (a: MaterialBrush | null, b: MaterialBrush | null): boolean =>
  a !== null && b !== null && a.side === b.side && a.index === b.index && a.seed === b.seed

/** A tileset's tile-to-tile joins, as maps. */
function pairCountsOf(side: TilesetSense): PairCounts {
  const pairs: PairCounts = { right: new Map(), down: new Map() }
  for (const [key, list] of [
    ['right', side.pairs.right],
    ['down', side.pairs.down]
  ] as const) {
    const into = pairs[key] as Map<number, Map<number, number>>
    for (const [a, b, c] of list) {
      const row = into.get(a) ?? new Map<number, number>()
      row.set(b, c)
      into.set(a, row)
    }
  }
  return pairs
}

const kitCache = new WeakMap<MapTileSense, MaterialBrush[]>()

/** Every path both tilesets have, as brushes, the commonest first. */
export function pathKitBrushes(sense: MapTileSense | null): MaterialBrush[] {
  if (!sense) return []
  const cached = kitCache.get(sense)
  if (cached) return cached
  const out: MaterialBrush[] = []
  for (const which of ['primary', 'secondary'] as const) {
    const side = sense[which]
    if (!side) continue
    for (const kit of findPathKits(side.tiles, pairCountsOf(side))) {
      const material = side.materials[kit.material]
      out.push({
        side: which,
        index: kit.material,
        name: material?.name ?? 'Path',
        color: material?.color ?? NO_ANSWER,
        kit: kit.pieces,
        seed: kit.seed,
        kind: kit.kind
      })
    }
  }
  kitCache.set(sense, out)
  return out
}

/**
 * The path or water a block is a piece of, if any. Not a mountain: right-click
 * a cliff and you get its material, whose Fix shapes reads a cliff drawn as a
 * line — a mountain kit paints areas.
 */
export function kitOfBlock(sense: MapTileSense | null, metatileId: number): MaterialBrush | null {
  return (
    pathKitBrushes(sense).find(
      (b) => b.kind !== 'mountain' && Object.values(b.kit ?? {}).includes(metatileId)
    ) ?? null
  )
}

/** Grey marks "no answer" (too rare to group, not in the verified table). */
const NO_ANSWER = '#71717a'

/** Every material a brush can paint, from both tilesets, the commonest first. */
export function brushMaterials(sense: MapTileSense | null): MaterialBrush[] {
  const out: (MaterialBrush & { uses: number })[] = []
  for (const which of ['primary', 'secondary'] as const) {
    const side = sense?.[which]
    if (!side) continue
    side.materials.forEach((m, index) => {
      if (m.color === NO_ANSWER) return
      const uses = side.tiles.filter((t) => t.material === index).reduce((s, t) => s + t.uses, 0)
      out.push({ side: which, index, name: m.name, color: m.color, uses })
    })
  }
  return out
    .sort((a, b) => b.uses - a.uses)
    .map(({ side, index, name, color }) => ({ side, index, name, color }))
}

/** The unapplied edits a material stroke makes, in the shape `pendingEdits` holds. */
export function materialStroke(
  sense: MapTileSense,
  brush: MaterialBrush,
  tiler: Autotiler,
  width: number,
  height: number,
  shown: Uint16Array,
  stroke: readonly number[]
): MaterialEdit[] {
  const side = sense[brush.side]
  if (!side) return []
  // An area keeps what is already drawn inside it (`keptByArea`).
  const kept = keptByArea({
    width,
    cells: shown,
    painted: stroke,
    material: brush.index,
    tiles: side.tiles
  })
  const painted = stroke.filter((i) => !kept.has(i))
  if (!painted.length) return []
  if (brush.kit) {
    const byId = new Map(side.tiles.map((t) => [t.id, t]))
    return planPathPaint({
      width,
      height,
      cells: shown,
      painted,
      kit: brush.kit,
      blockOf: (id) => byId.get(id),
      tiles: side.tiles
    })
  }
  return planMaterialPaint({ width, height, cells: shown, painted, material: brush.index, tiler })
}

/** The squares a brush owns on the grid: its kit's pieces, or its material's blocks. */
export function brushSquares(
  sense: MapTileSense,
  brush: MaterialBrush,
  shown: Uint16Array
): number[] {
  const side = sense[brush.side]
  if (!side) return []
  const material = new Map(side.tiles.map((t) => [t.id, t.material]))
  const members = brush.kit ? new Set(Object.values(brush.kit)) : null
  const out: number[] = []
  shown.forEach((cell, i) => {
    const id = cell & 0x3ff
    if (members ? members.has(id) : material.get(id) === brush.index) out.push(i)
  })
  return out
}

/**
 * "Fix shapes" for the armed material: the squares of it you drew turned into
 * the right pieces. The scope is the current gesture. A line drawn with a
 * cliff edge block uses that set’s cliff logic, including its high side,
 * corners and inside bends, and a connecting square where a one-tile diagonal
 * step has no valid piece. An area drawn with a fill block is re-picked square
 * by square, as the material brush paints.
 */
export function fixShapeEdits(
  sense: MapTileSense,
  brush: MaterialBrush,
  tiler: Autotiler,
  width: number,
  height: number,
  shown: Uint16Array,
  /** What was drawn since the last commit; nothing else is touched. */
  only: ReadonlySet<number>
): MaterialEdit[] {
  const side = sense[brush.side]
  if (!side || only.size === 0) return []
  const byId = new Map(side.tiles.map((t) => [t.id, t]))
  const blocks = Array.from(shown, (cell) => cell & 0x3ff)
  const targets = brushSquares(sense, brush, shown).filter((i) => only.has(i))
  if (!targets.length) return []
  // A path or water — or a mountain painted as an area, some square with the
  // shape on all four sides — is re-edged with its kit. A mountain drawn as a
  // line goes on to the cliff logic below.
  const inside = new Set(targets)
  const area = targets.some((i) =>
    [i - width, i + width, i - 1, i + 1].every(
      (j, k) => inside.has(j) && (k < 2 || Math.floor(j / width) === Math.floor(i / width))
    )
  )
  if (brush.kit && (brush.kind !== 'mountain' || area))
    return planPathPaint({
      width,
      height,
      cells: shown,
      painted: targets,
      kit: brush.kit,
      blockOf: (id) => byId.get(id),
      tiles: side.tiles
    })

  const EDGE = new Set(['top', 'bottom', 'left', 'right'])
  const edged = targets.filter((i) => EDGE.has(byId.get(blocks[i])?.role ?? '')).length
  if (edged * 2 >= targets.length) {
    const pairs = pairCountsOf(side)
    const fixed = fixShape({
      width,
      height,
      blocks,
      targets,
      knowledge: {
        pairs,
        roleOf: (b) => byId.get(b)?.role ?? '',
        materialOf: (b) => byId.get(b)?.material ?? -1,
        neighboursOf: (b) => byId.get(b)?.neighbours ?? null,
        roleFromShares
      }
    })
    if (fixed)
      return [...fixed.blocks].map(([index, id]) => ({
        index,
        metatileId: id,
        collision: byId.get(id)?.collision ?? 1,
        elevation: byId.get(id)?.elevation ?? 0
      }))
  }
  return planMaterialPaint({
    width,
    height,
    cells: shown,
    painted: targets,
    material: brush.index,
    tiler
  })
}

/**
 * What the document says about coasts, for the map being edited: both
 * tilesets' joins with the map's own saved drawing taken back out
 * (`learnCoast`), so a sketch does not vouch for itself.
 */
export function coastOf(
  sense: MapTileSense,
  width: number,
  height: number,
  applied: Uint16Array
): Coast {
  return learnCoast([sense.primary, sense.secondary], { width, height, cells: applied })
}

/** Fix shapes' knowledge of one tileset, as `fixShapeEdits` builds it. */
function shapeKnowledge(side: TilesetSense): ShapeKnowledge {
  const byId = new Map(side.tiles.map((t) => [t.id, t]))
  return {
    pairs: pairCountsOf(side),
    roleOf: (b) => byId.get(b)?.role ?? '',
    materialOf: (b) => byId.get(b)?.material ?? -1,
    neighboursOf: (b) => byId.get(b)?.neighbours ?? null,
    roleFromShares
  }
}

/** The cliff a line draws with: which tileset, and the face it starts from. */
export interface CliffPen {
  readonly side: SenseSide
  readonly seed: number
}

/**
 * Whether a line drawn now is the cliff pen, and with what: a mountain kit
 * (its face), a material whose commonest blocked face is a cliff piece, or a
 * single cliff block held. Null for anything else — the line paints as before.
 */
export function cliffPenOf(
  sense: MapTileSense,
  coast: Coast,
  brush: MaterialBrush | null,
  held: number | null
): CliffPen | null {
  if (brush) {
    const side = sense[brush.side]
    if (!side) return null
    const face =
      brush.kit?.bottom ??
      side.tiles
        .filter(
          (t) =>
            t.material === brush.index && t.role === 'bottom' && t.walk < 0.5 && !t.tag && !t.tree
        )
        .sort((a, b) => b.uses - a.uses)[0]?.id
    if (brush.kit && brush.kind !== 'mountain') return null
    return face !== undefined && coast.cliff(face) ? { side: brush.side, seed: face } : null
  }
  if (held === null || !coast.cliff(held)) return null
  return { side: held < 512 ? 'primary' : 'secondary', seed: held }
}

/** The cliff pen's pieces for a line (`planCliffPen`). */
export function cliffPenEdits(
  sense: MapTileSense,
  pen: CliffPen,
  coast: Coast,
  width: number,
  height: number,
  shown: Uint16Array,
  line: readonly number[]
): MaterialEdit[] {
  const side = sense[pen.side]
  if (!side) return []
  return planCliffPen({
    width,
    height,
    cells: shown,
    line,
    seed: pen.seed,
    coast,
    knowledge: shapeKnowledge(side)
  })
}

/**
 * Fill to the sketch (`planFillToSketch`) for a material brush clicked on
 * water; null when the click is not water or the brush is a kit, and the
 * fill goes on as before.
 */
export function sketchFill(
  brush: MaterialBrush,
  tiler: Autotiler,
  coast: Coast,
  width: number,
  height: number,
  shown: Uint16Array,
  at: number
): SketchFill | null {
  if (brush.kit) return null
  return planFillToSketch({ width, height, cells: shown, at, material: brush.index, tiler, coast })
}
