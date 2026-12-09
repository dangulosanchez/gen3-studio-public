import type { TilemapEntry } from '@gen3/rom-maps'

export type BlockLayerKind = 'bottom' | 'top'

export interface CopiedBlockLayer {
  readonly sourceMetatileId: number
  readonly entries: readonly TilemapEntry[]
}

const LAYER_SIZE = 4

export function copyBlockLayer(
  entries: readonly TilemapEntry[],
  kind: BlockLayerKind,
  sourceMetatileId: number
): CopiedBlockLayer {
  const start = kind === 'bottom' ? 0 : LAYER_SIZE
  return {
    sourceMetatileId,
    entries: entries.slice(start, start + LAYER_SIZE).map((entry) => ({ ...entry }))
  }
}

/** Replaces exactly one four-entry layer and leaves the other layer untouched. */
export function pasteBlockLayer(
  entries: readonly TilemapEntry[],
  kind: BlockLayerKind,
  copied: CopiedBlockLayer
): TilemapEntry[] {
  if (copied.entries.length !== LAYER_SIZE) {
    throw new RangeError('A copied metatile layer must contain exactly four tile entries')
  }
  const start = kind === 'bottom' ? 0 : LAYER_SIZE
  return entries.map((entry, slot) =>
    slot >= start && slot < start + LAYER_SIZE ? { ...copied.entries[slot - start] } : { ...entry }
  )
}
