import type { MapRender, MapTileSense, PaintSolverMaps } from '@gen3/contracts'
import { decodeMapCell, paintSolver, type MaterialEdit } from '@gen3/rom-maps'
import { fromBase64 } from './payload'
import { brushMaterials, type MaterialBrush } from './tile-sense-view'

export interface PaintSolverContext {
  readonly catalog: paintSolver.PaintCatalog
  readonly table: paintSolver.PaintTable
}

export function solverApplies(render: MapRender | null): boolean {
  return render?.status === 'ready' && Boolean(render.primary?.symbol)
}

/** Below this share of the material's blocks, the chip has no one class and keeps the old brush. */
const MAJORITY = 0.6
const UNPAINTABLE = /^(rock|stamp|secondary)/

/**
 * The solver class a material chip paints: the class most of its blocks have,
 * weighted by how often the maps use them. Null — the old brush — for a path
 * kit, a secondary material, mountains, stamps, or no clear majority.
 */
export function solverClass(
  sense: MapTileSense | null,
  brush: MaterialBrush | null,
  catalog: paintSolver.PaintCatalog
): string | null {
  if (!brush || brush.kit || brush.side !== 'primary' || !sense?.primary) return null
  const members = sense.primary.tiles.filter(
    (t) => t.material === brush.index && t.id < catalog.length
  )
  const byUse = members.some((t) => t.uses > 0)
  const votes = new Map<string, number>()
  let total = 0
  for (const t of members) {
    const w = byUse ? t.uses : 1
    votes.set(catalog[t.id].cls, (votes.get(catalog[t.id].cls) ?? 0) + w)
    total += w
  }
  let best: string | null = null
  let most = 0
  for (const [k, n] of votes)
    if (n > most) {
      best = k
      most = n
    }
  return best && most >= MAJORITY * total && !UNPAINTABLE.test(best) ? best : null
}

/** The eyedropper: the chip painting the class under the cursor, null when nothing paints it. */
export function solverBrushAt(
  sense: MapTileSense | null,
  raw: number,
  catalog: paintSolver.PaintCatalog
): MaterialBrush | 'none' | null {
  const k = paintSolver.pickClass(1, [raw & 0x3ff], 0, 0, catalog)
  if (k === null) return 'none' // a cliff, a stamp, a secondary block: nothing happens
  return brushMaterials(sense).find((b) => solverClass(sense, b, catalog) === k) ?? null
}

/**
 * The lookup table, learned once per project and map (the map itself left
 * out) the first time a solver chip is armed there. Layouts are processed one at a time, yielding between them.
 */
// Only the last map's table is kept: the table is learned from every *other*
// map, so coming back to a map after editing another must learn again.
let last: { key: string; table: Promise<PaintSolverContext | null> } | null = null
export function solverTable(
  key: string,
  read: () => Promise<PaintSolverMaps | null>
): Promise<PaintSolverContext | null> {
  if (last?.key !== key) {
    const entry = { key, table: read().then(learnSliced) }
    entry.table.catch(() => {
      if (last === entry) last = null
    })
    last = entry
  }
  return last.table
}

export async function learnSliced(
  maps: PaintSolverMaps | null
): Promise<PaintSolverContext | null> {
  if (!maps) return null
  const tab: paintSolver.PaintCounts = new Map()
  for (const m of maps.maps) {
    if (m.name === maps.skip) continue
    paintSolver.learnMap(tab, m.width, m.height, blocksOf(m.blocksBase64), maps.catalog)
    await new Promise((r) => setTimeout(r, 0))
  }
  return { table: paintSolver.ranked(tab), catalog: maps.catalog }
}

export function blocksOf(base64: string): number[] {
  const bytes = fromBase64(base64)
  return Array.from(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2))
}

/** Mouse down: a stroke on the blocks as shown. */
export function startStroke(
  shown: Uint16Array,
  width: number,
  height: number,
  context: PaintSolverContext,
  klass: string
): paintSolver.Stroke {
  return new paintSolver.Stroke(
    width,
    height,
    Array.from(shown, (c) => c & 0x3ff),
    context.table,
    klass,
    context.catalog
  )
}

/** A brush event: every square the cursor crossed since the last one (events skip squares). */
export function feedBrush(
  stroke: paintSolver.Stroke,
  last: { x: number; y: number } | null,
  at: { x: number; y: number }
): void {
  const from = last ?? at
  for (const [x, y] of paintSolver.line(from.x, from.y, at.x, at.y)) stroke.move(x, y, 1)
}

/**
 * A rectangle, line or fill: the stroke becomes exactly these squares, solved
 * once from the snapshot at mouse down (the same blocks as a fresh Stroke
 * moved over them), so a rectangle dragged smaller lets go of what it left.
 */
export function replaceStroke(
  stroke: paintSolver.Stroke,
  squares: readonly (readonly [number, number])[]
): number[] {
  stroke.paint.clear()
  return stroke.moveAll(squares)
}

/**
 * The squares whose block the stroke changes, in the material brush's shape.
 * Only the block id is the solver's; collision and elevation are what the
 * brush's own rule (`permissionsFor` in `stageMaterialEdits`) gives them.
 */
export function strokeEdits(blocks: readonly number[], shown: Uint16Array): MaterialEdit[] {
  const out: MaterialEdit[] = []
  blocks.forEach((b, index) => {
    if (b === (shown[index] & 0x3ff)) return
    const { collision, elevation } = decodeMapCell(shown[index])
    out.push({ index, metatileId: b, collision, elevation })
  })
  return out
}
