import type { RegionMapPayload } from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'

/**
 * The region map is one read per ROM, not one per component.
 *
 * Decoding it costs an LZ77 decompress and a 64×64 tilemap composition. The map
 * locator re-reads on every map switch and the region picker on every open, so
 * both share this rather than each paying for it.
 */
const cache = new Map<string, Promise<RegionMapPayload>>()

export function readRegionMapCached(sessionId: string): Promise<RegionMapPayload> {
  const existing = cache.get(sessionId)
  if (existing) return existing

  const pending = requireStudioApi()
    .readRegionMap(sessionId)
    .catch((cause: unknown) => {
      // A failure must not be remembered, or nothing can ever recover from it.
      cache.delete(sessionId)
      throw cause
    })

  cache.set(sessionId, pending)
  return pending
}

/** Drops the cached read, for when the ROM underneath it changed. */
export function forgetRegionMap(sessionId: string): void {
  cache.delete(sessionId)
}
