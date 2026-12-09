import { GBA_ROM_BASE, type RomImage } from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'

/**
 * Reference-build offset to the literal-pool sites that hold its address.
 *
 * Table definitions name their addresses in many ways — `romOffset`,
 * `frontTableOffset`, `iconTableOffset` and so on — so anchoring each field
 * individually would mean changing every definition shape. Keying by the
 * reference-build offset instead lets one pass rewrite them all.
 */
export type OffsetAnchorMap = Readonly<Record<number, readonly number[]>>

/**
 * Values below this are counts, strides, and widths rather than addresses.
 * Anchors are matched exactly, so this only guards against a future anchor
 * being recorded for an implausibly small offset.
 */
const MIN_ANCHORED_OFFSET = 0x1_0000

export interface AnchoredResolution<T> {
  readonly value: T
  /** Reference-build offsets this ROM has moved, and where they now point. */
  readonly relocations: ReadonlyMap<number, number>
}

/**
 * Rewrites every anchored offset in a definition tree to its current address.
 *
 * Applied once to a whole profile, this leaves every downstream reader working
 * on resolved offsets without any of them knowing that relocation exists.
 */
export function resolveAnchoredOffsets<T>(
  rom: RomImage,
  value: T,
  anchors: OffsetAnchorMap
): AnchoredResolution<T> {
  const relocations = new Map<number, number>()
  const cache = new Map<number, number>()

  const resolveOne = (offset: number): number => {
    const cached = cache.get(offset)
    if (cached !== undefined) return cached

    const referenceSites = anchors[offset]
    let result = offset

    if (referenceSites && referenceSites.length > 0) {
      const { resolved } = resolveTableAnchor(rom, {
        symbol: `0x${offset.toString(16)}`,
        baselineAddress: (GBA_ROM_BASE + offset) >>> 0,
        referenceSites
      })
      if (resolved) {
        result = resolved.offset
        if (resolved.relocated) relocations.set(offset, resolved.offset)
      }
    }

    cache.set(offset, result)
    return result
  }

  const walk = (node: unknown): unknown => {
    if (typeof node === 'number') {
      if (!Number.isInteger(node) || node < MIN_ANCHORED_OFFSET) return node
      return Object.hasOwn(anchors, node) ? resolveOne(node) : node
    }
    if (Array.isArray(node)) return node.map(walk)
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, entry]) => [key, walk(entry)]))
    }
    return node
  }

  return { value: walk(value) as T, relocations }
}
