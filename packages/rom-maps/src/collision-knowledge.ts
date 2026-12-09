import type { RomImage } from '@gen3/rom-core'
import { layoutForMap, readMapLayoutTable, type MapLayout } from './map-layout'
import { decodeMapCell, readMapGrid } from './map-grid'
import { readMapIndex } from './map-index'
import type { MapProfileDefinition } from './map-profile'
import { readTilesetPair } from './map-image'

/**
 * What the game itself believes each block should block.
 *
 * Not a heuristic and not a table anybody wrote down: every painted cell in the
 * ROM carries both a metatile and a collision, so the game has already answered
 * "is this walkable" a few hundred thousand times. Reading those answers back
 * gives, per block, the collision it is nearly always given and how nearly.
 *
 * Measured on a real Emerald, for the main outdoor tileset — 438 blocks across
 * 125,924 painted cells:
 *
 * ```
 * bar    blocks decided   painted cells decided
 * 100%      376/438              47.1%
 *  99%      378/438              57.0%
 *  95%      403/438              91.3%
 *  80%      421/438              94.5%
 * ```
 *
 * The cliff at 95% is one block: `0x170`, the plain ground, used 36,112 times
 * and walkable in 96% of them. The other 4% are deliberate — invisible walls
 * behind buildings and along map edges — which is the whole reason this reports
 * rather than rewrites.
 *
 * Below 95% there is almost nothing left to win, and what remains is genuinely
 * two answers: `0x71` is used 5,732 times and blocks in 61% of them. No rule
 * recovers a judgement call.
 */

/** Where a block's evidence comes from and how one-sided it is. */
export interface CollisionEvidence {
  /** The collision this block is given when the game is consistent about it. */
  readonly collision: number
  /** How often, from 0 to 1. */
  readonly share: number
  /** How many painted cells the answer rests on. */
  readonly samples: number
}

export interface CollisionKnowledge {
  /**
   * What the game does with this block, or null if it never paints it.
   *
   * Keyed by the tileset the block belongs to as well as its id, because ids
   * are positions in a pair and mean different things under a different one.
   */
  readonly of: (tileset: number, metatileId: number) => CollisionEvidence | null
  /** How much of the world the answers rest on, for saying so out loud. */
  readonly mapsRead: number
  readonly cellsRead: number
  /** Distinct blocks seen painted anywhere. */
  readonly blocksSeen: number
}

/** Which tileset a block belongs to, given the pair a map loads. */
export function tilesetOfMetatile(
  layout: MapLayout,
  metatileId: number,
  metatilesInPrimary: number
): number {
  return metatileId < metatilesInPrimary ? layout.primaryTileset : layout.secondaryTileset
}

/**
 * Reads every painted cell in the ROM and tallies what each block is given.
 *
 * One pass over all 518 maps. The caller is expected to hold the result rather
 * than ask twice — it is a fact about the whole ROM, not about a map.
 */
export function learnCollisions(rom: RomImage, profile: MapProfileDefinition): CollisionKnowledge {
  const tally = new Map<string, Map<number, number>>()
  const index = readMapIndex(rom, profile)
  const layouts = readMapLayoutTable(rom, profile)
  let mapsRead = 0
  let cellsRead = 0

  for (const descriptor of index.maps) {
    const layout = layoutForMap(layouts, descriptor.header)
    if (!layout) continue
    const grid = readMapGrid(rom, layout).grid
    if (!grid) continue

    const pair = readTilesetPair(rom, layout, profile)
    const metatilesInPrimary = pair.primary?.metatileCount ?? 0
    if (metatilesInPrimary === 0) continue
    mapsRead += 1

    for (let y = 0; y < layout.height; y += 1) {
      for (let x = 0; x < layout.width; x += 1) {
        const raw = grid.raw(x, y)
        if (raw === undefined) continue
        const cell = decodeMapCell(raw)
        const tileset = tilesetOfMetatile(layout, cell.metatileId, metatilesInPrimary)
        const key = `${tileset}:${cell.metatileId}`
        const counts = tally.get(key) ?? new Map<number, number>()
        tally.set(key, counts)
        counts.set(cell.collision, (counts.get(cell.collision) ?? 0) + 1)
        cellsRead += 1
      }
    }
  }

  const answers = new Map<string, CollisionEvidence>()
  for (const [key, counts] of tally) {
    let collision = 0
    let best = 0
    let samples = 0
    for (const [value, times] of counts) {
      samples += times
      if (times > best) {
        best = times
        collision = value
      }
    }
    answers.set(key, { collision, share: best / samples, samples })
  }

  return {
    of: (tileset, metatileId) => answers.get(`${tileset}:${metatileId}`) ?? null,
    mapsRead,
    cellsRead,
    blocksSeen: answers.size
  }
}
