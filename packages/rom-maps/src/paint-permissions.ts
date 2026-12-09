import { decodeMapCell, encodeMapCell } from './map-grid'

/**
 * What a painted block should walk like, so painting is one pass and not two.
 *
 * Painting used to write the block and nothing else: water laid over grass was
 * still walkable grass at level 3, trees laid over a path still let you walk
 * through them, and every stroke wanted the same shape repainted in
 * Permissions. The game has already answered the question for nearly every
 * block — every placed cell carries both a block and how it walks — so the
 * evidence is the maps themselves, read by tile sense on either backend
 * (`SenseTile.walk`, `.collision`, `.surf`).
 *
 * Measured on retail Emerald's outdoor primary, every placement of a block the
 * evidence decides (123,671 cells):
 *
 * - **Collision** is decided when one side has 95% of a block's placements
 *   (`collision-knowledge.ts` has the curve: 91.3% of painted cells). Below the
 *   bar the cell keeps what it had — those are judgement calls such as an
 *   invisible wall, which Permissions paints on purpose.
 * - **Trees and cliffs** are blocked by what they are, not by vote
 *   (`SenseTile.wall`). A single map with walkable trees can otherwise skew
 *   the counts for every map sharing its tileset.
 * - **Water** (surfable behaviour) is elevation 1 in 96.8% of 44,775 cells.
 * - **Walkable ground** takes its level from the walkable ground beside it:
 *   the commonest level among its four neighbours is right for 98.0% of
 *   31,434 cells and exists for 96.6% of them. The block's own commonest
 *   elevation is right for only 88.1% — a grass block is grass on a plateau
 *   too — and no walkable land block is ≥95% one non-level value (0 or 15),
 *   so a per-block elevation would add nothing and is not learned.
 * - **Blocked** squares keep their elevation: it barely matters on a square
 *   nobody stands on, and rewriting it would churn bytes for nothing.
 *
 * End to end — every decided placement repainted as if it had been a wall, so
 * its level must be found, and compared with what retail stores — the rule
 * gets both fields right for 98.1% of 43,146 water cells and 95.0% of 31,434
 * ground cells (`paint-permissions.rom.test.ts`).
 *
 * A cell that was already walkable ground keeps its elevation, transition (0)
 * and bridge (15) included: someone put a staircase or a crossing there, and
 * redrawing its art is not a reason to flatten it. Only a cell coming from
 * water or a wall needs a level found for it.
 */

/** A block's evidence: the fields of `SenseTile` this reads. */
export interface PermissionEvidence {
  /** Share of placements that are walkable (collision 0). */
  readonly walk: number
  /** The collision it is most often given. */
  readonly collision: number
  /** Surfable water. */
  readonly surf?: boolean
  /** A tree or cliff piece (`SenseTile.wall`): blocked whatever the placements say. */
  readonly wall?: boolean
}

/** How one-sided the evidence must be before it overrides what a cell had. */
export const PERMISSION_EVIDENCE_BAR = 0.95

/** The engine's level for surfable water. */
const ELEVATION_SURF = 1
/** What the engine calls ordinary ground, used when a map gives no level at all. */
const ELEVATION_DEFAULT = 3

/** A level a walker stands on: not transition (0), water (1) or bridge (15). */
const isWalkingLevel = (elevation: number): boolean => elevation >= 2 && elevation <= 14

export interface PaintedPermissions {
  readonly index: number
  readonly collision: number
  readonly elevation: number
}

/**
 * The collision and elevation each painted square should get.
 *
 * `cells` is the grid as it stands before the blocks land (unapplied paint
 * included); `painted` the squares and the blocks going onto them. A block
 * with no evidence keeps the cell's permissions exactly.
 */
export function planPaintPermissions(input: {
  readonly width: number
  readonly height: number
  readonly cells: Uint16Array
  readonly painted: readonly { readonly index: number; readonly metatileId: number }[]
  readonly evidenceOf: (metatileId: number) => PermissionEvidence | null | undefined
}): PaintedPermissions[] {
  const { width, height, cells, painted, evidenceOf } = input
  const working = cells.slice()
  const out = new Map<number, { collision: number; elevation: number }>()
  /** Walkable squares still waiting for a level, which their neighbours must not lend. */
  const unresolved = new Set<number>()

  for (const { index, metatileId } of painted) {
    const was = decodeMapCell(cells[index])
    const evidence = evidenceOf(metatileId)
    let collision = was.collision
    let elevation = was.elevation
    if (evidence) {
      if (evidence.wall) collision = evidence.collision || 1
      else if (evidence.walk >= PERMISSION_EVIDENCE_BAR) collision = 0
      else if (1 - evidence.walk >= PERMISSION_EVIDENCE_BAR) collision = evidence.collision || 1
    }
    const wasGround = was.collision === 0 && was.elevation !== ELEVATION_SURF
    if (evidence?.surf) elevation = ELEVATION_SURF
    else if (evidence && collision === 0 && !wasGround) unresolved.add(index)
    out.set(index, { collision, elevation })
    working[index] = encodeMapCell({ metatileId, collision, elevation })
  }

  // A square takes its level from walkable neighbours; one surrounded by other
  // new squares waits for them, so a lake filled in with grass is levelled
  // from its shore inwards rather than from the map's average.
  const levelBeside = (index: number): number | null => {
    const x = index % width
    const y = Math.floor(index / width)
    const tally = new Map<number, number>()
    for (const [nx, ny] of [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1]
    ]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
      const at = ny * width + nx
      if (unresolved.has(at)) continue
      const cell = decodeMapCell(working[at])
      if (cell.collision === 0 && isWalkingLevel(cell.elevation))
        tally.set(cell.elevation, (tally.get(cell.elevation) ?? 0) + 1)
    }
    let best: number | null = null
    let times = 0
    for (const [level, count] of tally)
      if (count > times || (count === times && best !== null && level < best)) {
        best = level
        times = count
      }
    return best
  }

  const settle = (index: number, elevation: number): void => {
    const edit = out.get(index)!
    edit.elevation = elevation
    working[index] = (working[index] & 0x0fff) | (elevation << 12)
    unresolved.delete(index)
  }

  for (let progress = true; progress && unresolved.size > 0;) {
    progress = false
    // Decided per pass against the pass's start, so the order squares were
    // painted in cannot change which level wins.
    const found = [...unresolved].map((index) => [index, levelBeside(index)] as const)
    for (const [index, level] of found)
      if (level !== null) {
        settle(index, level)
        progress = true
      }
  }

  if (unresolved.size > 0) {
    const level = commonestWalkingLevel(working, unresolved)
    for (const index of [...unresolved]) settle(index, level)
  }

  return [...out].map(([index, { collision, elevation }]) => ({ index, collision, elevation }))
}

/**
 * The squares a player walks through a tree or a cliff on: a wall piece
 * (`SenseTile.wall`) with collision 0. What the paint bar offers to block in
 * one go. The reverse — plain ground with collision 1 — is never offered:
 * that is how an invisible wall is drawn, on purpose.
 */
export function walkableWalls(
  cells: Uint16Array,
  isWall: (metatileId: number) => boolean | undefined
): number[] {
  const out: number[] = []
  cells.forEach((raw, index) => {
    if ((raw & 0x0c00) === 0 && isWall(raw & 0x3ff)) out.push(index)
  })
  return out
}

/** The level most walkable ground on the map stands on; ground's when there is none. */
function commonestWalkingLevel(cells: Uint16Array, skip: ReadonlySet<number>): number {
  const tally = new Array<number>(16).fill(0)
  cells.forEach((raw, index) => {
    if (skip.has(index)) return
    const cell = decodeMapCell(raw)
    if (cell.collision === 0 && isWalkingLevel(cell.elevation)) tally[cell.elevation] += 1
  })
  let best = ELEVATION_DEFAULT
  tally.forEach((count, level) => {
    if (count > tally[best]) best = level
  })
  return best
}
