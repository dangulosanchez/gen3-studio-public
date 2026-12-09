import { scaleFiveBit } from '@gen3/gba-graphics/tiles'
import {
  BYTES_PER_TILE,
  PALETTE_COLORS,
  TILES_PER_METATILE,
  type Metatile,
  type TilemapEntry,
  type TilesetGraphics
} from './tileset'

/**
 * The two capacities composition needs.
 *
 * Narrower than a whole profile so the renderer, which has no profile, can
 * supply them from the values that came over the wire.
 */
export interface MetatileCapacities {
  readonly tilesInPrimary: number
  readonly palettesInPrimary: number
}

export const METATILE_PIXELS = 16
const TILE_PIXELS = 8
const BYTES_PER_PALETTE = PALETTE_COLORS * 2

/** The primary and secondary tilesets a map combines into one id space. */
export interface TilesetPair {
  readonly primary: TilesetGraphics | null
  readonly secondary: TilesetGraphics | null
}

/**
 * The two arrays drawing a metatile actually needs.
 *
 * Narrower than `TilesetGraphics`, which also carries the tileset header and
 * its ROM pointers. The compositor never reads those, and saying so in the type
 * is what lets a source project — whose tilesets have no addresses to offer —
 * go through the same drawing path instead of a parallel one. A `TilesetPair`
 * satisfies this structurally, so every existing caller is unaffected.
 */
export interface TilesetPixels {
  readonly tiles: Uint8Array
  readonly palettes: Uint8Array
}

export interface TilesetPixelPair {
  readonly primary: TilesetPixels | null
  readonly secondary: TilesetPixels | null
}

/**
 * Chooses which tileset supplies a tile id.
 *
 * Ids below the primary count come from the primary; the rest come from the
 * secondary, re-based to its own array.
 */
function resolveTile(
  pair: TilesetPixelPair,
  capacities: MetatileCapacities,
  tileId: number
): { tiles: Uint8Array; index: number } | null {
  const split = capacities.tilesInPrimary
  if (tileId < split) {
    return pair.primary ? { tiles: pair.primary.tiles, index: tileId } : null
  }
  return pair.secondary ? { tiles: pair.secondary.tiles, index: tileId - split } : null
}

/**
 * Chooses which tileset supplies a palette bank.
 *
 * Unlike tiles, palettes are **absolutely** indexed in both tilesets: bank 6
 * lives at the secondary's slot 6, not slot 0. A clean ROM makes this visible —
 * the secondary's banks 0-5 are unused duplicates of the primary's.
 */
function resolvePalette(
  pair: TilesetPixelPair,
  capacities: MetatileCapacities,
  bank: number
): Uint8Array | null {
  const source = bank < capacities.palettesInPrimary ? pair.primary : pair.secondary
  if (!source) return null

  const start = bank * BYTES_PER_PALETTE
  if (start + BYTES_PER_PALETTE > source.palettes.length) return null
  return source.palettes.subarray(start, start + BYTES_PER_PALETTE)
}

/**
 * Draws one 8x8 tile into an RGBA buffer.
 *
 * `transparentIndex0` distinguishes the two layers: the bottom layer paints
 * palette index 0 as a real colour so the map has no holes, while the top layer
 * leaves it clear so the bottom shows through.
 */
function blitTile(
  target: Uint8Array,
  targetWidth: number,
  originX: number,
  originY: number,
  entry: TilemapEntry,
  pair: TilesetPixelPair,
  capacities: MetatileCapacities,
  transparentIndex0: boolean
): void {
  const tile = resolveTile(pair, capacities, entry.tileId)
  const palette = resolvePalette(pair, capacities, entry.palette)
  if (!tile || !palette) return

  const base = tile.index * BYTES_PER_TILE
  if (base + BYTES_PER_TILE > tile.tiles.length) return

  for (let y = 0; y < TILE_PIXELS; y += 1) {
    for (let x = 0; x < TILE_PIXELS; x += 1) {
      const sourceX = entry.flipHorizontal ? TILE_PIXELS - 1 - x : x
      const sourceY = entry.flipVertical ? TILE_PIXELS - 1 - y : y
      const pixel = sourceY * TILE_PIXELS + sourceX
      const packed = tile.tiles[base + (pixel >>> 1)]
      const paletteIndex = pixel & 1 ? packed >>> 4 : packed & 0x0f

      if (paletteIndex === 0 && transparentIndex0) continue

      const color = palette[paletteIndex * 2] | (palette[paletteIndex * 2 + 1] << 8)
      const destination = ((originY + y) * targetWidth + originX + x) * 4
      target[destination] = scaleFiveBit(color & 0x1f)
      target[destination + 1] = scaleFiveBit((color >>> 5) & 0x1f)
      target[destination + 2] = scaleFiveBit((color >>> 10) & 0x1f)
      target[destination + 3] = 255
    }
  }
}

/**
 * Composes a metatile's two layers into a 16x16 RGBA image.
 *
 * Entries 0-3 are the bottom layer as a 2x2 of 8x8 tiles; entries 4-7 are the
 * top layer drawn over it. Which background layers the game assigns those to
 * depends on the metatile's layer type, which changes whether the player is
 * drawn above or below the top half; for a static map view both simply stack.
 */
export function composeMetatileRgba(
  metatile: Metatile,
  pair: TilesetPixelPair,
  capacities: MetatileCapacities,
  target = new Uint8Array(METATILE_PIXELS * METATILE_PIXELS * 4),
  originX = 0,
  originY = 0,
  targetWidth = METATILE_PIXELS
): Uint8Array {
  for (let slot = 0; slot < TILES_PER_METATILE; slot += 1) {
    const entry = metatile.entries[slot]
    if (!entry) continue

    const isTopLayer = slot >= TILES_PER_METATILE / 2
    const quadrant = slot % 4
    blitTile(
      target,
      targetWidth,
      originX + (quadrant % 2) * TILE_PIXELS,
      originY + Math.floor(quadrant / 2) * TILE_PIXELS,
      entry,
      pair,
      capacities,
      isTopLayer
    )
  }

  return target
}
