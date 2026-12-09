import type { TitleScreenAssetPayload } from '@gen3/contracts'
import {
  importTiledGraphics,
  type ImportedGraphics,
  type ImportReport
} from '@gen3/gba-graphics/import'
import {
  importRegionGraphics,
  type ImportedRegionGraphics,
  type RegionImportReport
} from '@gen3/gba-graphics/region-import'
import type {
  MaterializedTitleAsset,
  MaterializedTitlePalette,
  TitleScreenEdit
} from './title-screen-model'
import { toBase64 } from './title-screen-model'

export interface TitleAssetImport {
  readonly edit: Extract<TitleScreenEdit, { kind: 'replace-asset' }>
  readonly problems: readonly string[]
  readonly report: ImportReport | RegionImportReport
  readonly changedSharedPalette: boolean
}

function writePaletteWindow(
  stored: Uint8Array,
  base: number,
  capacity: number,
  imported: ArrayLike<number>
): Uint8Array {
  const next = stored.slice()
  for (let index = 0; index < capacity; index += 1) {
    const color = imported[index] ?? 0
    next[(base + index) * 2] = color & 0xff
    next[(base + index) * 2 + 1] = (color >>> 8) & 0xff
  }
  return next
}

function imported4bppPixel(
  converted: ImportedGraphics,
  position: number,
  x: number,
  y: number
): number {
  const entry = converted.entries[position]
  if (!entry) return 0
  const sourceX = entry.flipHorizontal ? 7 - x : x
  const sourceY = entry.flipVertical ? 7 - y : y
  const sourcePixel = sourceY * 8 + sourceX
  const packed = converted.tiles[entry.tileId * 32 + (sourcePixel >>> 1)] ?? 0
  return sourcePixel & 1 ? packed >>> 4 : packed & 0x0f
}

/** Expands deduplicated importer output back into the fixed source-sheet slots. */
function expand4bpp(
  converted: ImportedGraphics,
  storedTileCount: number,
  hardwareTileCount = storedTileCount
): { readonly tiles: Uint8Array; readonly discardedOpaqueTiles: number } {
  const positions = converted.report.slice.tiles
  const tiles = new Uint8Array(storedTileCount * 32)
  let discardedOpaqueTiles = 0

  for (let position = 0; position < positions; position += 1) {
    let opaque = false
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const value = imported4bppPixel(converted, position, x, y)
        if (value !== 0) opaque = true
        if (position >= hardwareTileCount) continue
        const pixel = y * 8 + x
        const at = position * 32 + (pixel >>> 1)
        if (pixel & 1) tiles[at] |= value << 4
        else tiles[at] |= value
      }
    }
    if (position >= hardwareTileCount && opaque) discardedOpaqueTiles += 1
  }

  return { tiles, discardedOpaqueTiles }
}

function expanded8bpp(converted: ImportedRegionGraphics): Uint8Array {
  const tiles = new Uint8Array(converted.tilemap.length * 64)
  for (let position = 0; position < converted.tilemap.length; position += 1) {
    const tileId = converted.tilemap[position]
    tiles.set(converted.tiles.subarray(tileId * 64, tileId * 64 + 64), position * 64)
  }
  return tiles
}

/** Stores one imported 4bpp bank as byte-per-pixel OBJ tiles. */
function expanded4bppAs8bpp(converted: ImportedGraphics): Uint8Array {
  const tiles = new Uint8Array(converted.report.slice.tiles * 64)
  for (let position = 0; position < converted.report.slice.tiles; position += 1) {
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        tiles[position * 64 + y * 8 + x] = imported4bppPixel(converted, position, x, y)
      }
    }
  }
  return tiles
}

function textMapInPaletteBank(tilemap: Uint8Array, bank: number): Uint8Array {
  const next = tilemap.slice()
  for (let at = 0; at + 1 < next.length; at += 2) {
    next[at + 1] = (next[at + 1] & 0x0f) | ((bank & 0x0f) << 4)
  }
  return next
}

/** Changes row-major 128×32 tiles into the two 64×32 OBJ blocks in ROM. */
function versionObjectOrder(rowMajor: Uint8Array): Uint8Array {
  const tiles = new Uint8Array(64 * 64)
  for (let block = 0; block < 2; block += 1) {
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const source = (y * 16 + block * 8 + x) * 64
        const destination = (block * 32 + y * 8 + x) * 64
        tiles.set(rowMajor.subarray(source, source + 64), destination)
      }
    }
  }
  return tiles
}

function paletteCapacity(asset: TitleScreenAssetPayload): number {
  if (asset.bitsPerPixel === 4) return 16
  // BG palette bank 14 belongs to Rayquaza/clouds; the logo is constrained to
  // the fourteen banks below it even though its pixel format could name 256.
  if (asset.id === 'pokemon-logo') return 224
  return 16
}

/**
 * The decomp's source PNGs are indexed-looking RGB images without an alpha
 * plane. Honour real alpha when a file supplies it; otherwise use the
 * top-left RGB colour as the conventional transparency key. This keeps the
 * stock padding colour out of palette slots and, crucially, out of trailing
 * sprite-sheet positions the runtime never loads or the ROM does not store.
 */
function normalizeTitleTransparency(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const byteLength = width * height * 4
  if (rgba.length < byteLength) return rgba

  for (let at = 3; at < byteLength; at += 4) {
    if (rgba[at] < 128) return rgba
  }

  const red = rgba[0]
  const green = rgba[1]
  const blue = rgba[2]
  const normalized = rgba.slice()
  for (let at = 0; at < byteLength; at += 4) {
    if (rgba[at] === red && rgba[at + 1] === green && rgba[at + 2] === blue) {
      normalized[at + 3] = 0
    }
  }
  return normalized
}

/** Makes absolute affine palette index zero transparent even for opaque input art. */
function reserveLogoTransparentIndex(converted: ImportedRegionGraphics): {
  readonly tiles: Uint8Array
  readonly palette: Uint16Array
} {
  if (converted.report.quantize.transparentPixels > 0) {
    return { tiles: converted.tiles, palette: converted.palette }
  }
  const tiles = converted.tiles.slice()
  for (let index = 0; index < tiles.length; index += 1) tiles[index] += 1
  const palette = new Uint16Array(converted.palette.length + 1)
  palette.set(converted.palette, 1)
  return { tiles, palette }
}

function transparent8bppTile(tiles: Uint8Array): number | null {
  const tileCount = Math.floor(tiles.length / 64)
  for (let tile = 0; tile < tileCount; tile += 1) {
    let transparent = true
    for (let pixel = 0; pixel < 64; pixel += 1) {
      if (tiles[tile * 64 + pixel] !== 0) {
        transparent = false
        break
      }
    }
    if (transparent) return tile
  }
  return null
}

/**
 * Converts one exact-dimension image into a whole-asset direct-ROM replacement.
 *
 * Tile sheets retain their positional tile IDs because the stock tilemaps and
 * OAM frame offsets name those positions. The affine logo is the exception: it
 * carries its regenerated tilemap, so exact deduplication is safe and reduces
 * the stream the allocator must place.
 */
export function importTitleAsset(
  asset: MaterializedTitleAsset,
  palette: MaterializedTitlePalette,
  rgba: Uint8Array,
  width: number,
  height: number
): TitleAssetImport {
  if (width !== asset.width || height !== asset.height) {
    throw new RangeError(
      `${asset.label} is fixed at ${asset.width}×${asset.height}; the image is ${width}×${height}.`
    )
  }

  const sourceRgba = normalizeTitleTransparency(rgba, width, height)

  if (asset.bitsPerPixel === 8) {
    // The version art is physically 8bpp, but stock OAM gives it one sixteen-
    // colour OBJ palette. Using the tiled importer reserves local index zero
    // for transparency, then we widen its packed nibbles into 8bpp bytes.
    if (asset.id === 'emerald-version') {
      const converted = importTiledGraphics(sourceRgba, {
        width,
        height,
        maxBanks: 1,
        maxTiles: asset.maxTiles,
        reserveTransparent: true
      })
      const rowMajor = expanded4bppAs8bpp(converted)
      const nextPalette = writePaletteWindow(
        palette.colors,
        asset.paletteBaseIndex,
        16,
        converted.palettes
      )
      return {
        edit: {
          kind: 'replace-asset',
          assetId: asset.id,
          tilesBase64: toBase64(versionObjectOrder(rowMajor)),
          tilemapBase64: null,
          paletteBase64: toBase64(nextPalette)
        },
        problems: converted.problems,
        report: converted.report,
        changedSharedPalette: false
      }
    }

    const converted = importRegionGraphics(sourceRgba, {
      width,
      height,
      maxColors: paletteCapacity(asset),
      maxTiles: asset.maxTiles
    })
    const logoIndexed = reserveLogoTransparentIndex(converted)
    const nextPalette = writePaletteWindow(
      palette.colors,
      asset.paletteBaseIndex,
      paletteCapacity(asset),
      logoIndexed.palette
    )

    if (asset.id === 'pokemon-logo') {
      let blankTile = transparent8bppTile(logoIndexed.tiles)
      if (blankTile === null) {
        const uniqueTiles = Math.floor(logoIndexed.tiles.length / 64)
        if (uniqueTiles >= asset.maxTiles || uniqueTiles > 0xff) {
          throw new RangeError(
            'The Pokémon logo needs one fully transparent tile for the unused affine-map area. ' +
              'Leave one 8×8 tile blank or simplify the artwork to free a tile slot.'
          )
        }
        // The fixed output below is already zero-filled, so the first unused
        // slot is a real transparent tile without changing any source IDs.
        blankTile = uniqueTiles
      }
      const tilemap = new Uint8Array(asset.tilemapWidth * asset.tilemapHeight).fill(blankTile)
      const tiles = new Uint8Array(asset.maxTiles * 64)
      tiles.set(logoIndexed.tiles.subarray(0, tiles.length))
      const sourceWidth = width / 8
      const sourceHeight = height / 8
      for (let y = 0; y < sourceHeight; y += 1) {
        tilemap.set(
          converted.tilemap.subarray(y * sourceWidth, (y + 1) * sourceWidth),
          y * asset.tilemapWidth
        )
      }
      return {
        edit: {
          kind: 'replace-asset',
          assetId: asset.id,
          // The affine map may deduplicate its source art, but the stock VRAM
          // allocation remains a fixed 256-tile stream. Unused slots stay zero,
          // and the unused affine-map cells name a verified blank slot.
          tilesBase64: toBase64(tiles),
          tilemapBase64: toBase64(tilemap),
          paletteBase64: toBase64(nextPalette)
        },
        problems: converted.problems,
        report: converted.report,
        changedSharedPalette: true
      }
    }

    const tiles = expanded8bpp(converted)
    return {
      edit: {
        kind: 'replace-asset',
        assetId: asset.id,
        tilesBase64: toBase64(tiles.subarray(0, asset.tileCount * 64)),
        tilemapBase64: asset.tilemap === null ? null : toBase64(asset.tilemap),
        paletteBase64: toBase64(nextPalette)
      },
      problems: converted.problems,
      report: converted.report,
      changedSharedPalette: false
    }
  }

  const converted = importTiledGraphics(sourceRgba, {
    width,
    height,
    maxBanks: 1,
    maxTiles: asset.maxTiles,
    reserveTransparent: true
  })
  // The prompt resource is 48 stored tiles, but the runtime SpriteSheet copies
  // only 0x520 bytes: tiles 0–40, exactly through the final animation frame.
  const hardwareTileCount = asset.id === 'press-start' ? 41 : asset.tileCount
  const expanded = expand4bpp(converted, asset.tileCount, hardwareTileCount)
  const problems = [...converted.problems]
  if (expanded.discardedOpaqueTiles > 0) {
    problems.push(
      `${expanded.discardedOpaqueTiles} nonblank trailing tile(s) fall outside this asset's ` +
        `${hardwareTileCount}-tile hardware-loaded range. Clear the padding area before preparing the import.`
    )
  }

  const isMask = asset.kind === 'window-mask'
  const nextPalette = isMask
    ? null
    : writePaletteWindow(palette.colors, asset.paletteBaseIndex, 16, converted.palettes)

  return {
    edit: {
      kind: 'replace-asset',
      assetId: asset.id,
      tilesBase64: toBase64(expanded.tiles),
      // Both text BGs are loaded in BG palette bank 14. Keep tile ids and flip
      // flags, but repair the bank bits even if an earlier draft picked one of
      // the logo banks.
      tilemapBase64:
        asset.tilemap === null
          ? null
          : toBase64(
              asset.id === 'rayquaza' || asset.id === 'clouds'
                ? textMapInPaletteBank(asset.tilemap, 14)
                : asset.tilemap
            ),
      paletteBase64: nextPalette === null ? null : toBase64(nextPalette)
    },
    problems,
    report: converted.report,
    changedSharedPalette: asset.paletteId === 'backgrounds' || asset.paletteId === 'prompt'
  }
}
