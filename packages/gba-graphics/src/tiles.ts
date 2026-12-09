/**
 * GBA tiled graphics decoding.
 *
 * Deliberately free of Node built-ins so this can run in the renderer, where
 * the map canvas will decode tiles directly. PNG encoding lives in `png.ts`,
 * which does depend on Node, and is combined with this in `render.ts`.
 */

/** A 15-bit GBA colour, stored as blue-green-red five bits each. */
export type Bgr555 = number

export const BYTES_PER_4BPP_TILE = 32
export const BYTES_PER_8BPP_TILE = 64
export const TILE_SIZE = 8

/** Expands a five-bit channel to eight bits. */
export function scaleFiveBit(value: number): number {
  return Math.round((value * 255) / 31)
}

/** Splits a BGR555 colour into eight-bit red, green, and blue. */
export function decodeBgr555(color: Bgr555): { r: number; g: number; b: number } {
  return {
    r: scaleFiveBit(color & 0x1f),
    g: scaleFiveBit((color >>> 5) & 0x1f),
    b: scaleFiveBit((color >>> 10) & 0x1f)
  }
}

/** Reads a 16-colour palette stored as little-endian BGR555 pairs. */
export function decodePalette(palette: Uint8Array, colorCount = 16): Bgr555[] {
  const colors: Bgr555[] = []
  for (let index = 0; index < colorCount; index += 1) {
    colors.push(palette[index * 2] | (palette[index * 2 + 1] << 8))
  }
  return colors
}

/**
 * Composes an 8bpp affine tilemap into RGBA.
 *
 * Affine backgrounds are simpler than everything else on the GBA: one byte per
 * tilemap entry naming an 8×8 tile, one byte per pixel indexing BG palette
 * memory absolutely. No flips, no per-entry palette banks, no metatiles.
 *
 * `paletteBaseIndex` is the absolute palette index of the supplied palette's
 * first colour — the game may load its palette partway into BG palette memory
 * (the Emerald region map loads at bank 7, index 112). Pixel value 0 is the
 * hardware backdrop and any index outside the supplied window has no colour
 * here; both come out transparent.
 */
export function composeTilemap8bppRgba(
  tiles: Uint8Array,
  tilemap: Uint8Array,
  widthTiles: number,
  heightTiles: number,
  palette: Uint8Array,
  paletteBaseIndex = 0
): Uint8Array {
  if (tilemap.length < widthTiles * heightTiles) {
    throw new RangeError('The tilemap is smaller than the requested dimensions')
  }

  const width = widthTiles * TILE_SIZE
  const rgba = new Uint8Array(width * heightTiles * TILE_SIZE * 4)
  const colorCount = palette.length >>> 1

  for (let mapY = 0; mapY < heightTiles; mapY += 1) {
    for (let mapX = 0; mapX < widthTiles; mapX += 1) {
      const tileOffset = tilemap[mapY * widthTiles + mapX] * BYTES_PER_8BPP_TILE

      for (let pixelY = 0; pixelY < TILE_SIZE; pixelY += 1) {
        for (let pixelX = 0; pixelX < TILE_SIZE; pixelX += 1) {
          const value = tiles[tileOffset + pixelY * TILE_SIZE + pixelX] ?? 0
          const index = value - paletteBaseIndex
          if (value === 0 || index < 0 || index >= colorCount) continue

          const color = palette[index * 2] | (palette[index * 2 + 1] << 8)
          const destination = ((mapY * TILE_SIZE + pixelY) * width + mapX * TILE_SIZE + pixelX) * 4

          rgba[destination] = scaleFiveBit(color & 0x1f)
          rgba[destination + 1] = scaleFiveBit((color >>> 5) & 0x1f)
          rgba[destination + 2] = scaleFiveBit((color >>> 10) & 0x1f)
          rgba[destination + 3] = 255
        }
      }
    }
  }

  return rgba
}

const TEXT_TILE_ID_MASK = 0x03ff
const TEXT_TILE_FLIP_H = 0x0400
const TEXT_TILE_FLIP_V = 0x0800
const TEXT_TILE_PALETTE_SHIFT = 12

/**
 * Composes a 4bpp regular ("text mode") tilemap into RGBA.
 *
 * This is the GBA's other background format, alongside the affine one
 * `composeTilemap8bppRgba` handles above. Each tilemap entry is 16 bits: a
 * 10-bit tile id, horizontal/vertical flip bits, and a 4-bit palette bank
 * selecting a 16-colour window within the supplied palette buffer. It is the
 * same bit layout `packages/rom-maps/src/tileset.ts`'s `decodeTilemapEntry`
 * reads for map tilesets, kept local here since gba-graphics has no
 * dependency on rom-maps.
 *
 * Local palette index 0 is always transparent, matching `decodeTiled4bppRgba`
 * below.
 */
export function composeTilemap4bppRgba(
  tiles: Uint8Array,
  tilemap: Uint8Array,
  widthTiles: number,
  heightTiles: number,
  palette: Uint8Array
): Uint8Array {
  const entryCount = widthTiles * heightTiles
  if (tilemap.length < entryCount * 2) {
    throw new RangeError('The tilemap is smaller than the requested dimensions')
  }

  const width = widthTiles * TILE_SIZE
  const rgba = new Uint8Array(width * heightTiles * TILE_SIZE * 4)
  const colorCount = palette.length >>> 1

  for (let mapY = 0; mapY < heightTiles; mapY += 1) {
    for (let mapX = 0; mapX < widthTiles; mapX += 1) {
      const cell = mapY * widthTiles + mapX
      const raw = tilemap[cell * 2] | (tilemap[cell * 2 + 1] << 8)
      const tileId = raw & TEXT_TILE_ID_MASK
      const flipHorizontal = (raw & TEXT_TILE_FLIP_H) !== 0
      const flipVertical = (raw & TEXT_TILE_FLIP_V) !== 0
      const paletteBank = raw >>> TEXT_TILE_PALETTE_SHIFT

      for (let pixelY = 0; pixelY < TILE_SIZE; pixelY += 1) {
        for (let pixelX = 0; pixelX < TILE_SIZE; pixelX += 1) {
          const sourceX = flipHorizontal ? TILE_SIZE - 1 - pixelX : pixelX
          const sourceY = flipVertical ? TILE_SIZE - 1 - pixelY : pixelY
          const pixelInTile = sourceY * TILE_SIZE + sourceX
          const packed = tiles[tileId * BYTES_PER_4BPP_TILE + (pixelInTile >>> 1)] ?? 0
          const localIndex = pixelInTile & 1 ? packed >>> 4 : packed & 0x0f
          if (localIndex === 0) continue

          const index = paletteBank * 16 + localIndex
          if (index >= colorCount) continue

          const color = palette[index * 2] | (palette[index * 2 + 1] << 8)
          const destination =
            ((mapY * TILE_SIZE + pixelY) * width + mapX * TILE_SIZE + pixelX) * 4

          rgba[destination] = scaleFiveBit(color & 0x1f)
          rgba[destination + 1] = scaleFiveBit((color >>> 5) & 0x1f)
          rgba[destination + 2] = scaleFiveBit((color >>> 10) & 0x1f)
          rgba[destination + 3] = 255
        }
      }
    }
  }

  return rgba
}

/**
 * Decodes tile-major 4bpp graphics into RGBA.
 *
 * Tiles are stored 8x8, two pixels per byte, low nibble first. The palette is
 * 16 BGR555 colours; one index is treated as transparent.
 */
export function decodeTiled4bppRgba(
  tiles: Uint8Array,
  palette: Uint8Array,
  width: number,
  height: number,
  transparentPaletteIndex = 0
): Uint8Array {
  if (width % TILE_SIZE !== 0 || height % TILE_SIZE !== 0) {
    throw new RangeError('GBA tiled graphics dimensions must be multiples of eight')
  }

  const expectedTileBytes = (width * height) / 2
  if (tiles.length < expectedTileBytes || palette.length < 32) {
    throw new RangeError('Decoded graphics or palette is smaller than its profile definition')
  }

  const rgba = new Uint8Array(width * height * 4)
  const tilesPerRow = width / TILE_SIZE

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const tileIndex = Math.floor(y / TILE_SIZE) * tilesPerRow + Math.floor(x / TILE_SIZE)
      const pixelInTile = (y & 7) * TILE_SIZE + (x & 7)
      const packed = tiles[tileIndex * BYTES_PER_4BPP_TILE + (pixelInTile >>> 1)]
      const paletteIndex = pixelInTile & 1 ? packed >>> 4 : packed & 0x0f
      const color = palette[paletteIndex * 2] | (palette[paletteIndex * 2 + 1] << 8)
      const destination = (y * width + x) * 4

      rgba[destination] = scaleFiveBit(color & 0x1f)
      rgba[destination + 1] = scaleFiveBit((color >>> 5) & 0x1f)
      rgba[destination + 2] = scaleFiveBit((color >>> 10) & 0x1f)
      rgba[destination + 3] = paletteIndex === transparentPaletteIndex ? 0 : 255
    }
  }

  return rgba
}

/**
 * Expands tile-major 4bpp data into one palette index per row-major pixel.
 *
 * Keeping this separate from RGBA is important for editors: changing palettes
 * must not rewrite pixels, and painting a pixel should select a stored index
 * rather than a display colour that then has to be guessed back into one.
 */
export function decodeTiled4bppIndices(
  tiles: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  assertTiled4bppShape(width, height)
  const expectedTileBytes = (width * height) / 2
  if (tiles.length < expectedTileBytes) {
    throw new RangeError('4bpp graphics are smaller than the requested dimensions')
  }

  const pixels = new Uint8Array(width * height)
  const tilesPerRow = width / TILE_SIZE
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const tileIndex = Math.floor(y / TILE_SIZE) * tilesPerRow + Math.floor(x / TILE_SIZE)
      const pixelInTile = (y & 7) * TILE_SIZE + (x & 7)
      const packed = tiles[tileIndex * BYTES_PER_4BPP_TILE + (pixelInTile >>> 1)]
      pixels[y * width + x] = pixelInTile & 1 ? packed >>> 4 : packed & 0x0f
    }
  }
  return pixels
}

/** Packs row-major palette indices into the GBA's tile-major 4bpp layout. */
export function encodeTiled4bppIndices(
  pixels: ArrayLike<number>,
  width: number,
  height: number
): Uint8Array {
  assertTiled4bppShape(width, height)
  if (pixels.length !== width * height) {
    throw new RangeError(`A ${width}×${height} frame needs exactly ${width * height} pixels`)
  }

  const tiles = new Uint8Array((width * height) / 2)
  const tilesPerRow = width / TILE_SIZE
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = pixels[y * width + x]
      if (!Number.isInteger(value) || value < 0 || value > 0x0f) {
        throw new RangeError(`Pixel ${y * width + x} has invalid 4bpp palette index ${value}`)
      }

      const tileIndex = Math.floor(y / TILE_SIZE) * tilesPerRow + Math.floor(x / TILE_SIZE)
      const pixelInTile = (y & 7) * TILE_SIZE + (x & 7)
      const offset = tileIndex * BYTES_PER_4BPP_TILE + (pixelInTile >>> 1)
      if (pixelInTile & 1) tiles[offset] |= value << 4
      else tiles[offset] |= value
    }
  }
  return tiles
}

function assertTiled4bppShape(width: number, height: number): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width % TILE_SIZE !== 0 ||
    height % TILE_SIZE !== 0
  ) {
    throw new RangeError('GBA tiled graphics dimensions must be positive multiples of eight')
  }
}
