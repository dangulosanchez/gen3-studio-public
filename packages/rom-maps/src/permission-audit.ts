import type { RomImage } from '@gen3/rom-core'
import { decodeMapCell, readMapGrid } from './map-grid'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { readMapIndex, type MapKey } from './map-index'
import type { MapProfileDefinition } from './map-profile'
import { readTilesetPair } from './map-image'
import { tilesetOfMetatile, type CollisionKnowledge } from './collision-knowledge'

/**
 * Where a map's permissions disagree with what the rest of the game does.
 *
 * Reports, never rewrites. The disagreements are not all mistakes: the plain
 * ground block is walkable in 96% of its 36,112 uses, and the other 4% are
 * invisible walls put there on purpose. A tool that flattened those would be
 * destroying the very thing that makes a map feel built.
 *
 * So this is the cheap half of automatic permissions and, for a map already
 * finished, the more useful one: it finds the tree you painted and left
 * walkable, without touching anything.
 */

/**
 * How one-sided the game has to be before a disagreement is worth raising.
 *
 * 95% is where the evidence separates: below it the coverage barely improves
 * and what is left is genuinely two answers. See `collision-knowledge.ts`.
 */
export const DEFAULT_CONFIDENCE = 0.95

/** How many example cells a finding carries, so a list stays a list. */
const EXAMPLES = 8

export interface PermissionFinding {
  readonly metatileId: number
  /** What the rest of the game gives this block. */
  readonly expected: number
  /** What this map gives it, on the cells that disagree. */
  readonly found: number
  /** How one-sided the evidence is, 0 to 1. */
  readonly share: number
  /** How many painted cells across the ROM that rests on. */
  readonly samples: number
  /** How many cells on this map disagree. */
  readonly cells: number
  /** A few of them, for going and looking. */
  readonly examples: readonly { readonly x: number; readonly y: number }[]
}

export interface PermissionAudit {
  readonly findings: readonly PermissionFinding[]
  /** Cells whose block the game never paints anywhere, so nothing can be said. */
  readonly unknownCells: number
  /** Cells whose block is genuinely used both ways. */
  readonly ambiguousCells: number
  readonly checkedCells: number
}

export function auditMapPermissions(
  rom: RomImage,
  profile: MapProfileDefinition,
  key: MapKey,
  knowledge: CollisionKnowledge,
  confidence: number = DEFAULT_CONFIDENCE
): PermissionAudit {
  const empty: PermissionAudit = {
    findings: [],
    unknownCells: 0,
    ambiguousCells: 0,
    checkedCells: 0
  }

  const descriptor = readMapIndex(rom, profile).get(key)
  if (!descriptor) return empty

  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  if (!layout) return empty

  const grid = readMapGrid(rom, layout).grid
  if (!grid) return empty

  const pair = readTilesetPair(rom, layout, profile)
  const metatilesInPrimary = pair.primary?.metatileCount ?? 0
  if (metatilesInPrimary === 0) return empty

  // Grouped by block rather than by cell: a map disagreeing about one tree
  // disagrees about it forty times, and forty rows saying the same thing is a
  // worse answer than one row that counts them.
  const grouped = new Map<
    number,
    { finding: PermissionFinding; examples: { x: number; y: number }[] }
  >()
  let unknownCells = 0
  let ambiguousCells = 0
  let checkedCells = 0

  for (let y = 0; y < layout.height; y += 1) {
    for (let x = 0; x < layout.width; x += 1) {
      const raw = grid.raw(x, y)
      if (raw === undefined) continue
      const cell = decodeMapCell(raw)
      checkedCells += 1

      const tileset = tilesetOfMetatile(layout, cell.metatileId, metatilesInPrimary)
      const evidence = knowledge.of(tileset, cell.metatileId)
      if (!evidence) {
        unknownCells += 1
        continue
      }
      if (evidence.share < confidence) {
        ambiguousCells += 1
        continue
      }
      if (cell.collision === evidence.collision) continue

      const existing = grouped.get(cell.metatileId)
      if (existing) {
        grouped.set(cell.metatileId, {
          finding: { ...existing.finding, cells: existing.finding.cells + 1 },
          examples:
            existing.examples.length < EXAMPLES
              ? [...existing.examples, { x, y }]
              : existing.examples
        })
      } else {
        grouped.set(cell.metatileId, {
          finding: {
            metatileId: cell.metatileId,
            expected: evidence.collision,
            found: cell.collision,
            share: evidence.share,
            samples: evidence.samples,
            cells: 1,
            examples: []
          },
          examples: [{ x, y }]
        })
      }
    }
  }

  // Most cells first: the biggest disagreement is the one worth looking at.
  const findings = [...grouped.values()]
    .map(({ finding, examples }) => ({ ...finding, examples }))
    .sort((left, right) => right.cells - left.cells)

  return { findings, unknownCells, ambiguousCells, checkedCells }
}

/**
 * The collision the rest of the game would give every square on this map.
 *
 * The same walk the audit makes, emitting edits instead of counting findings.
 * Separate from `auditMapPermissions` because they answer different questions
 * about the same evidence: that one asks "where does this finished map disagree
 * with the world", which is a report; this asks "fill in what the world already
 * knows", which is a proposal a person reviews.
 *
 * The audit's refusal to rewrite still stands and is not contradicted here.
 * Its reasoning — that 4% of the ground block's uses are invisible walls put
 * there on purpose — is about a map somebody already finished. A map drawn ten
 * minutes ago has no such intent to destroy, and hand-setting collision on
 * every square of it is the job this exists to remove.
 *
 * Measured by leave-one-out across all 520 maps of the user's hack, holding out
 * the map being predicted: at 95% confidence this answers **68% of squares and
 * is right about 97.2% of them**. It declines the rest rather than guessing,
 * which is why the counts it returns matter as much as the edits.
 *
 * Elevation is deliberately absent. The same measurement gives it 47% coverage,
 * and the reason is not that the evidence is thinner: collision is a property of
 * the block, and elevation is a property of the *area* a block sits in. The same
 * cliff face is level 3 on one map and level 5 on another. Filling a region is
 * the right tool for it, and this is the wrong one.
 */
export interface CollisionEdit {
  readonly index: number
  readonly collision: number
}

export interface CollisionProposal {
  readonly edits: readonly CollisionEdit[]
  /** Squares the world already agrees with, so there is nothing to do. */
  readonly agreed: number
  /** Squares whose block the game never paints, so nothing can be said. */
  readonly unknownCells: number
  /** Squares whose block is genuinely used both ways. */
  readonly ambiguousCells: number
  readonly checkedCells: number
  readonly width: number
  readonly height: number
}

export function proposeMapCollision(
  rom: RomImage,
  profile: MapProfileDefinition,
  key: MapKey,
  knowledge: CollisionKnowledge,
  confidence: number = DEFAULT_CONFIDENCE
): CollisionProposal {
  const empty: CollisionProposal = {
    edits: [],
    agreed: 0,
    unknownCells: 0,
    ambiguousCells: 0,
    checkedCells: 0,
    width: 0,
    height: 0
  }

  const descriptor = readMapIndex(rom, profile).get(key)
  if (!descriptor) return empty
  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  if (!layout) return empty
  const grid = readMapGrid(rom, layout).grid
  if (!grid) return empty
  const pair = readTilesetPair(rom, layout, profile)
  const metatilesInPrimary = pair.primary?.metatileCount ?? 0
  if (metatilesInPrimary === 0) return empty

  const edits: CollisionEdit[] = []
  let agreed = 0
  let unknownCells = 0
  let ambiguousCells = 0
  let checkedCells = 0

  for (let y = 0; y < layout.height; y += 1) {
    for (let x = 0; x < layout.width; x += 1) {
      const raw = grid.raw(x, y)
      if (raw === undefined) continue
      const cell = decodeMapCell(raw)
      checkedCells += 1

      const tileset = tilesetOfMetatile(layout, cell.metatileId, metatilesInPrimary)
      const evidence = knowledge.of(tileset, cell.metatileId)
      if (!evidence) {
        unknownCells += 1
        continue
      }
      if (evidence.share < confidence) {
        ambiguousCells += 1
        continue
      }
      if (cell.collision === evidence.collision) {
        agreed += 1
        continue
      }
      edits.push({ index: y * layout.width + x, collision: evidence.collision })
    }
  }

  return {
    edits,
    agreed,
    unknownCells,
    ambiguousCells,
    checkedCells,
    width: layout.width,
    height: layout.height
  }
}
