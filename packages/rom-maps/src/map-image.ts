import type { RomImage } from '@gen3/rom-core'
import type { MapGrid } from './map-grid'
import { decodeMapCell } from './map-grid'
import type { MapLayout } from './map-layout'
import type { MapProfileDefinition } from './map-profile'
import { composeMetatileRgba, METATILE_PIXELS, type TilesetPair } from './metatile-image'
import { readMetatile, readTilesetGraphics, type Metatile } from './tileset'

export interface MapImage {
  readonly width: number
  readonly height: number
  readonly rgba: Uint8Array
  /** Distinct metatile ids the grid used that no tileset could supply. */
  readonly missingMetatiles: readonly number[]
}

/**
 * Loads the tilesets a layout references.
 *
 * Kept separate from rendering so a caller can hold the pair across redraws
 * rather than decompressing graphics every frame.
 */
export function readTilesetPair(
  rom: RomImage,
  layout: MapLayout,
  profile: MapProfileDefinition
): TilesetPair {
  return {
    primary: readTilesetGraphics(rom, layout.primaryTileset, profile),
    secondary: readTilesetGraphics(rom, layout.secondaryTileset, profile)
  }
}

/**
 * Renders a grid to RGBA at one pixel per pixel.
 *
 * Metatile images are composed once per distinct id and reused, because a map
 * typically draws a few dozen metatiles across thousands of cells.
 */
export function renderMapRgba(
  rom: RomImage,
  grid: MapGrid,
  pair: TilesetPair,
  profile: MapProfileDefinition
): MapImage {
  const width = grid.width * METATILE_PIXELS
  const height = grid.height * METATILE_PIXELS
  const rgba = new Uint8Array(width * height * 4)

  const cache = new Map<number, Metatile | null>()
  const missing = new Set<number>()
  const split = profile.tileset.metatilesInPrimary

  const metatileFor = (id: number): Metatile | null => {
    const cached = cache.get(id)
    if (cached !== undefined) return cached

    const graphics = id < split ? pair.primary : pair.secondary
    const local = id < split ? id : id - split
    const metatile = graphics ? readMetatile(rom, graphics, local) : null
    if (!metatile) missing.add(id)
    cache.set(id, metatile)
    return metatile
  }

  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      const raw = grid.raw(x, y)
      if (raw === undefined) continue

      const metatile = metatileFor(decodeMapCell(raw).metatileId)
      if (!metatile) continue

      composeMetatileRgba(
        metatile,
        pair,
        profile.tileset,
        rgba,
        x * METATILE_PIXELS,
        y * METATILE_PIXELS,
        width
      )
    }
  }

  return { width, height, rgba, missingMetatiles: [...missing].sort((a, b) => a - b) }
}
