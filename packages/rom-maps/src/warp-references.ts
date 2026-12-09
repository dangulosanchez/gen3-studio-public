import type { RomImage } from '@gen3/rom-core'
import { readMapEvents } from './events'
import { readMapIndex, type MapKey } from './map-index'
import type { MapProfileDefinition } from './map-profile'

/**
 * Who warps into a given map, and which warp number they arrive at.
 *
 * A warp's destination is a map and a **warp index** — not an address, not an
 * id, just the position in that map's warp array. Nothing in the ROM records
 * the reverse direction, so the only way to know whether a warp is arrived at
 * is to read every warp in the game and look.
 *
 * This exists because of one hazard. Removing a warp closes the gap behind it,
 * which renumbers every warp after it — and every warp elsewhere in the game
 * that pointed past the removed one now lands somewhere else. Nothing errors.
 * The door simply opens into the wrong room, and it is discovered three hours
 * of playtesting later.
 *
 * So a warp removal is offered only after this has been consulted.
 */

export interface InboundWarp {
  /** The map the warp is in. */
  readonly from: MapKey
  /** Its index in that map's warp array. */
  readonly warpIndex: number
  /** The warp number it arrives at, in the map being examined. */
  readonly arrivesAt: number
}

export interface WarpRemovalImpact {
  /** Warps elsewhere that arrive at exactly the warp being removed. */
  readonly broken: readonly InboundWarp[]
  /**
   * Warps elsewhere that arrive at a *later* warp, and so would silently be
   * redirected one position earlier once the gap closes.
   */
  readonly renumbered: readonly InboundWarp[]
}

/**
 * Every warp in the game that arrives at the given map.
 *
 * Reads all 500-odd maps, which costs one sweep and is why the caller should
 * hold the result rather than asking per warp.
 */
export function warpsInto(
  rom: RomImage,
  profile: MapProfileDefinition,
  destination: MapKey
): InboundWarp[] {
  const index = readMapIndex(rom, profile)
  const found: InboundWarp[] = []

  for (const descriptor of index.maps) {
    const events = readMapEvents(rom, descriptor.header)
    events.warps.forEach((warp, warpIndex) => {
      if (
        warp.destination.group === destination.group &&
        warp.destination.number === destination.number
      ) {
        found.push({ from: descriptor.key, warpIndex, arrivesAt: warp.destinationWarpId })
      }
    })
  }

  return found
}

/**
 * What removing one warp would do to everything that arrives at its map.
 *
 * Split into two lists because they are different problems for the user.
 * `broken` warps pointed at the warp being deleted and will point at nothing
 * meaningful. `renumbered` warps pointed past it and will still work, but will
 * arrive one door earlier — which is the quieter and more dangerous failure,
 * because it looks like it worked.
 */
export function warpRemovalImpact(
  rom: RomImage,
  profile: MapProfileDefinition,
  map: MapKey,
  warpIndex: number
): WarpRemovalImpact {
  const inbound = warpsInto(rom, profile, map)

  return {
    broken: inbound.filter((warp) => warp.arrivesAt === warpIndex),
    renumbered: inbound.filter((warp) => warp.arrivesAt > warpIndex)
  }
}

/** True when nothing anywhere would be disturbed by removing this warp. */
export function isWarpRemovalSafe(impact: WarpRemovalImpact): boolean {
  return impact.broken.length === 0 && impact.renumbered.length === 0
}
