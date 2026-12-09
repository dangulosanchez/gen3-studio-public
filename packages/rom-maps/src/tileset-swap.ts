import { decodeMapCell, type MapGrid } from './map-grid'

/**
 * What re-tiling a map would cost, measured against the map's own cells.
 *
 * Swapping a tileset does not move a single cell. Every cell keeps the metatile
 * id it always had; what changes is which tileset that id is looked up in. So
 * the whole map is redrawn with different art, which is the point — and the one
 * thing that can actually *break* is an id the new tileset does not reach.
 *
 * Metatile ids live in one combined space split at `metatilesInPrimary` (512 in
 * Emerald): below the split the primary tileset answers, at or above it the
 * secondary does, minus the split. A secondary holding 100 metatiles therefore
 * answers ids 512–611 and nothing else. Point a map at it when the map paints
 * id 700 and those cells have no art at all — they render as a hole, not as
 * different scenery.
 *
 * This counts them before anything is written, so the question the mapper
 * actually has — *will this wreck my route?* — has a number rather than a
 * shrug.
 */
export interface UnavailableMetatile {
  readonly metatileId: number
  /** Which half would have answered, had it been long enough. */
  readonly slot: 'primary' | 'secondary'
  /** Index within that tileset, which is what falls off the end. */
  readonly localIndex: number
  readonly cells: number
  /** One place it appears, so the mapper can go and look at it. */
  readonly firstX: number
  readonly firstY: number
}

export interface TilesetSwapAnalysis {
  readonly cells: number
  /** Cells whose art comes from the primary tileset, and from the secondary. */
  readonly primaryCells: number
  readonly secondaryCells: number
  /** Distinct ids in use, per half. */
  readonly distinctPrimary: number
  readonly distinctSecondary: number
  /** Highest local index each half is asked for; the bar a candidate must clear. */
  readonly highestPrimaryLocal: number
  readonly highestSecondaryLocal: number
  /** Ids the proposed pair cannot supply, worst first. */
  readonly unavailable: readonly UnavailableMetatile[]
  readonly unavailableCells: number
}

export interface TilesetSwapCandidate {
  /** How many metatiles the proposed primary tileset supplies. */
  readonly primaryMetatiles: number
  readonly secondaryMetatiles: number
  /** Where the id space splits. From the profile, not from the tilesets. */
  readonly metatilesInPrimary: number
}

/**
 * Measures one grid against a proposed pair of tilesets.
 *
 * Border cells are deliberately not counted here: the border is a separate
 * 2x2 grid and is analysed by the caller passing it in as a grid of its own,
 * so the two counts stay distinguishable in the report.
 */
export function analyseTilesetSwap(
  grid: MapGrid,
  candidate: TilesetSwapCandidate
): TilesetSwapAnalysis {
  const split = candidate.metatilesInPrimary
  const perId = new Map<number, { cells: number; firstX: number; firstY: number }>()

  let primaryCells = 0
  let secondaryCells = 0

  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      const raw = grid.raw(x, y)
      if (raw === undefined) continue
      const id = decodeMapCell(raw).metatileId
      if (id < split) primaryCells += 1
      else secondaryCells += 1

      const seen = perId.get(id)
      if (seen) seen.cells += 1
      else perId.set(id, { cells: 1, firstX: x, firstY: y })
    }
  }

  let highestPrimaryLocal = -1
  let highestSecondaryLocal = -1
  let distinctPrimary = 0
  let distinctSecondary = 0
  const unavailable: UnavailableMetatile[] = []

  for (const [id, use] of perId) {
    const isPrimary = id < split
    const localIndex = isPrimary ? id : id - split

    if (isPrimary) {
      distinctPrimary += 1
      if (localIndex > highestPrimaryLocal) highestPrimaryLocal = localIndex
    } else {
      distinctSecondary += 1
      if (localIndex > highestSecondaryLocal) highestSecondaryLocal = localIndex
    }

    const supplied = isPrimary ? candidate.primaryMetatiles : candidate.secondaryMetatiles
    if (localIndex >= supplied) {
      unavailable.push({
        metatileId: id,
        slot: isPrimary ? 'primary' : 'secondary',
        localIndex,
        cells: use.cells,
        firstX: use.firstX,
        firstY: use.firstY
      })
    }
  }

  unavailable.sort((a, b) => b.cells - a.cells || a.metatileId - b.metatileId)

  return {
    cells: primaryCells + secondaryCells,
    primaryCells,
    secondaryCells,
    distinctPrimary,
    distinctSecondary,
    highestPrimaryLocal,
    highestSecondaryLocal,
    unavailable,
    unavailableCells: unavailable.reduce((sum, entry) => sum + entry.cells, 0)
  }
}
