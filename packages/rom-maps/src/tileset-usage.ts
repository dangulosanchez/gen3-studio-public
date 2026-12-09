import type { GbaPointer, RomImage } from '@gen3/rom-core'
import { decodeMapCell, readMapGrid } from './map-grid'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { readMapIndex, type MapKey } from './map-index'
import { readTilesetPair } from './map-image'
import type { MapProfileDefinition } from './map-profile'
import { readMetatile, type TilesetGraphics } from './tileset'

/**
 * What a tileset's slots are being used for, across the whole game.
 *
 * "Free" cannot be decided from the open map. Emerald runs on three primary
 * tilesets across 518 maps, so a tile the current map never draws is very
 * likely drawn by another of the two hundred that share the tileset. Placing
 * imported art into slots judged free from one map would quietly overwrite art
 * somewhere the user was not looking.
 */
export interface TilesetUsage {
  /**
   * Tile ids any metatile of this tileset or its partners references.
   *
   * Deliberately conservative: it counts every metatile the tilesets hold, not
   * only the ones some map paints. An unpainted metatile is still a block a
   * mapper may reach for, and freeing its tiles would break it silently.
   */
  readonly referencedTiles: ReadonlySet<number>
  /** Palette banks those metatiles name. */
  readonly referencedPalettes: ReadonlySet<number>
  /** Local metatile indices some map's grid actually places. */
  readonly paintedMetatiles: ReadonlySet<number>
  readonly mapsUsing: readonly MapKey[]
  readonly metatileCount: number
  /** Where this tileset's metatile ids start in the combined space. */
  readonly metatileBase: number
}

export function analyseTilesetUsage(
  rom: RomImage,
  profile: MapProfileDefinition,
  tilesetAddress: GbaPointer
): TilesetUsage {
  const index = readMapIndex(rom, profile)
  const layouts = readMapLayoutTable(rom, profile)

  const referencedTiles = new Set<number>()
  const referencedPalettes = new Set<number>()
  const paintedMetatiles = new Set<number>()
  const mapsUsing: MapKey[] = []
  const scanned = new Set<number>()

  let metatileCount = 0
  let metatileBase = 0

  const scanMetatiles = (graphics: TilesetGraphics): void => {
    if (scanned.has(graphics.tileset.address)) return
    scanned.add(graphics.tileset.address)

    for (let local = 0; local < graphics.metatileCount; local += 1) {
      const metatile = readMetatile(rom, graphics, local)
      if (!metatile) continue
      for (const entry of metatile.entries) {
        referencedTiles.add(entry.tileId)
        referencedPalettes.add(entry.palette)
      }
    }
  }

  for (const descriptor of index.maps) {
    const layout = layoutForMap(layouts, descriptor.header)
    if (!layout) continue

    const pair = readTilesetPair(rom, layout, profile)
    const isPrimary = pair.primary?.tileset.address === tilesetAddress
    const isSecondary = pair.secondary?.tileset.address === tilesetAddress
    if (!isPrimary && !isSecondary) continue

    mapsUsing.push(descriptor.key)
    metatileBase = isPrimary ? 0 : profile.tileset.metatilesInPrimary
    metatileCount = (isPrimary ? pair.primary : pair.secondary)?.metatileCount ?? 0

    // Both halves, because a secondary's metatile may reference the primary's
    // tiles and banks.
    for (const graphics of [pair.primary, pair.secondary]) {
      if (graphics) scanMetatiles(graphics)
    }

    // A metatile slot is used when a map's grid names it — that is the only
    // thing that makes a block reachable in play.
    const grid = readMapGrid(rom, layout).grid
    if (!grid) continue
    for (const cell of grid.cells) {
      const id = decodeMapCell(cell).metatileId
      const local = id - metatileBase
      if (local >= 0 && local < metatileCount) paintedMetatiles.add(local)
    }
  }

  return {
    referencedTiles,
    referencedPalettes,
    paintedMetatiles,
    mapsUsing,
    metatileCount,
    metatileBase
  }
}

export interface FreeRun {
  readonly start: number
  readonly length: number
}

/**
 * Runs of consecutive free slots, longest first.
 *
 * Imported art needs contiguous room — tile ids in a metatile entry are
 * independent, but a block of metatiles is addressed as a range — so the answer
 * a caller wants is not "how many are free" but "where is there room for N".
 */
export function freeRuns(used: ReadonlySet<number>, capacity: number, base = 0): FreeRun[] {
  const runs: FreeRun[] = []
  let start: number | null = null

  for (let index = 0; index <= capacity; index += 1) {
    const free = index < capacity && !used.has(base + index)
    if (free && start === null) start = index
    if (!free && start !== null) {
      runs.push({ start: base + start, length: index - start })
      start = null
    }
  }

  return runs.sort((left, right) => right.length - left.length)
}

/** The first run long enough to hold `needed`, or null. */
export function firstRunFor(runs: readonly FreeRun[], needed: number): FreeRun | null {
  return (
    [...runs].sort((left, right) => left.start - right.start).find((run) => run.length >= needed) ??
    null
  )
}
