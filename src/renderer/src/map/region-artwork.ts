/**
 * Region map artwork edits held in memory, before they are staged.
 *
 * Its own module rather than living beside the panel: both the panel and the
 * canvas need it, and a file that exports a component *and* values it shares
 * defeats fast refresh.
 *
 * Cells and colours are kept apart because they address different things — a
 * cell index is a position in the 64x64 affine screen, a colour index is a slot
 * in the palette — and a single map keyed by "index" would eventually have one
 * read as the other.
 */
export interface PendingArtwork {
  /** Screen cell index → tile id. */
  readonly cells: ReadonlyMap<number, number>
  /** Palette slot → BGR555 colour. */
  readonly colors: ReadonlyMap<number, number>
}

export const NO_PENDING_ARTWORK: PendingArtwork = { cells: new Map(), colors: new Map() }

export function pendingCount(pending: PendingArtwork): number {
  return pending.cells.size + pending.colors.size
}
