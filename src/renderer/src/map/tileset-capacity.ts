import type { MapRender, TilesetCapacity } from '@gen3/contracts'
import { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * What a tileset is holding and what is spare.
 *
 * The measurement behind this is not cheap and not local: "free" means no
 * metatile in *any* of the maps that share the tileset paints the block, and no
 * metatile anywhere in it references the tile. A slot the open map never draws
 * is very likely drawn by one of the other two hundred maps that load the same
 * primary, so the answer cannot be computed from the map on screen.
 *
 * Read through a hook because it is now wanted in three places — import
 * placement, the usage summary, and the question "is this block safe to
 * repurpose" — and each of them re-deriving it would mean three sweeps of the
 * game and three chances to interpret a run differently.
 */
export function useTilesetCapacity(
  sessionId: string,
  mapRef: { readonly group: number; readonly number: number },
  which: 'primary' | 'secondary',
  /** Re-reads when the tileset underneath changed, not when this re-renders. */
  render: MapRender
): { capacity: TilesetCapacity | null; error: string | null } {
  const [capacity, setCapacity] = useState<TilesetCapacity | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readTilesetCapacity(sessionId, mapRef.group, mapRef.number, which)
      .then((result) => {
        if (canceled) return
        setCapacity(result)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (canceled) return
        setCapacity(null)
        setError(cause instanceof Error ? cause.message : 'Reading the tileset failed.')
      })

    return () => {
      canceled = true
    }
  }, [sessionId, mapRef.group, mapRef.number, which, render])

  return { capacity, error }
}

/** How many slots the runs add up to, for a "N of M spare" summary. */
export function freeTotal(runs: readonly { readonly length: number }[]): number {
  return runs.reduce((total, run) => total + run.length, 0)
}

/**
 * Whether a metatile is painted nowhere, and so is safe to repurpose.
 *
 * Takes the id in the map's shared space and asks the question in the tileset's
 * own, which is the re-basing that every part of this format needs and that
 * nothing about the id itself makes obvious.
 *
 * Null when the id belongs to the other half of the pair — an honest "this
 * measurement does not cover that block" rather than a misleading "in use".
 */
export function isMetatileSpare(capacity: TilesetCapacity, metatileId: number): boolean | null {
  const local = metatileId - capacity.metatileBase
  if (local < 0 || local >= capacity.metatileCount) return null

  return capacity.freeMetatileRuns.some(
    (run) => local >= run.start && local < run.start + run.length
  )
}

/** Tile runs are already reported in the pair's absolute id space. */
export function isTileSpare(capacity: TilesetCapacity, tileId: number): boolean {
  return capacity.freeTileRuns.some((run) => tileId >= run.start && tileId < run.start + run.length)
}
