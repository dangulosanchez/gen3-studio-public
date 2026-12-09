import { scaleFiveBit } from '@gen3/gba-graphics/tiles'
import type { MaterializedTitleAsset, MaterializedTitlePalette } from './title-screen-model'
import { decodeTextTilemapEntry } from './title-screen-model'

function colorAt(palette: MaterializedTitlePalette, absoluteIndex: number): number {
  const at = absoluteIndex * 2
  return (palette.colors[at] ?? 0) | ((palette.colors[at + 1] ?? 0) << 8)
}

function writeColor(
  rgba: Uint8ClampedArray,
  destination: number,
  color: number,
  alpha = 255
): void {
  rgba[destination] = scaleFiveBit(color & 0x1f)
  rgba[destination + 1] = scaleFiveBit((color >>> 5) & 0x1f)
  rgba[destination + 2] = scaleFiveBit((color >>> 10) & 0x1f)
  rgba[destination + 3] = alpha
}

function paletteIndexAt(
  asset: MaterializedTitleAsset,
  tileId: number,
  x: number,
  y: number
): number {
  if (asset.bitsPerPixel === 8) return asset.tiles[tileId * 64 + y * 8 + x] ?? 0
  const pixel = y * 8 + x
  const packed = asset.tiles[tileId * 32 + (pixel >>> 1)] ?? 0
  return pixel & 1 ? packed >>> 4 : packed & 0x0f
}

/** Composes either title background into its complete 32×32 texture. */
export function composeTitleTilemapRgba(
  asset: MaterializedTitleAsset,
  palette: MaterializedTitlePalette,
  paletteOverrides: ReadonlyMap<number, number> = new Map()
): Uint8ClampedArray {
  const width = asset.tilemapWidth * 8
  const height = asset.tilemapHeight * 8
  const rgba = new Uint8ClampedArray(width * height * 4)
  if (!asset.tilemap) return rgba

  for (let cellY = 0; cellY < asset.tilemapHeight; cellY += 1) {
    for (let cellX = 0; cellX < asset.tilemapWidth; cellX += 1) {
      const cell = cellY * asset.tilemapWidth + cellX
      const raw =
        asset.kind === 'affine-bg'
          ? (asset.tilemap[cell] ?? 0)
          : (asset.tilemap[cell * 2] ?? 0) | ((asset.tilemap[cell * 2 + 1] ?? 0) << 8)
      const entry =
        asset.kind === 'affine-bg'
          ? { tileId: raw, palette: 0, flipHorizontal: false, flipVertical: false }
          : decodeTextTilemapEntry(raw)

      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const sourceX = entry.flipHorizontal ? 7 - x : x
          const sourceY = entry.flipVertical ? 7 - y : y
          const local = paletteIndexAt(asset, entry.tileId, sourceX, sourceY)
          // Index zero is transparent for every title layer. Text entries use
          // their encoded palette bank; the affine logo indexes BG memory
          // absolutely and therefore ignores paletteBaseIndex here.
          if (local === 0) continue
          const absolute = asset.bitsPerPixel === 8 ? local : entry.palette * 16 + (local & 0x0f)
          const color = paletteOverrides.get(absolute) ?? colorAt(palette, absolute)
          const destination = ((cellY * 8 + y) * width + cellX * 8 + x) * 4
          writeColor(rgba, destination, color)
        }
      }
    }
  }
  return rgba
}

function cropTopLeft(
  source: Uint8ClampedArray,
  sourceWidth: number,
  width: number,
  height: number
): Uint8ClampedArray {
  const cropped = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    const sourceStart = y * sourceWidth * 4
    cropped.set(source.subarray(sourceStart, sourceStart + width * 4), y * width * 4)
  }
  return cropped
}

/** Renders a positional row-major 4bpp sheet: tile id N sits at grid cell N. */
function composeRowMajorRgba(
  asset: MaterializedTitleAsset,
  palette: MaterializedTitlePalette,
  width: number,
  height: number
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4)
  const columns = width / 8
  const bank = Math.floor(asset.paletteBaseIndex / 16)
  for (let tileId = 0; tileId < asset.tileCount; tileId += 1) {
    const tileX = (tileId % columns) * 8
    const tileY = Math.floor(tileId / columns) * 8
    if (tileY >= height) break
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const local = paletteIndexAt(asset, tileId, x, y)
        if (local === 0) continue
        writeColor(rgba, ((tileY + y) * width + tileX + x) * 4, colorAt(palette, bank * 16 + local))
      }
    }
  }
  return rgba
}

/**
 * Inverts the Emerald Version banner's two-64x32-OBJ-block storage order back
 * into a plain row-major 128x32 sheet, the mirror of `versionObjectOrder` in
 * title-screen-import.ts.
 */
function composeVersionBannerRgba(
  asset: MaterializedTitleAsset,
  palette: MaterializedTitlePalette
): Uint8ClampedArray {
  const width = 128
  const height = 32
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let stored = 0; stored < asset.tileCount; stored += 1) {
    const block = Math.floor(stored / 32)
    const within = stored % 32
    const tileX = (block * 8 + (within % 8)) * 8
    const tileY = Math.floor(within / 8) * 8
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const local = paletteIndexAt(asset, stored, x, y)
        if (local === 0) continue
        writeColor(rgba, ((tileY + y) * width + tileX + x) * 4, colorAt(palette, local))
      }
    }
  }
  return rgba
}

/**
 * Renders one title asset at its native, exact-reimport size — the same size
 * the "Choose exact-size image…" tool requires — by inverting whichever
 * storage convention `importTitleAsset` wrote it with: tilemap placement, the
 * version banner's two-OBJ-block reorder, or plain positional row-major tiles.
 */
export function composeTitleAssetRgba(
  asset: MaterializedTitleAsset,
  palette: MaterializedTitlePalette
): Uint8ClampedArray {
  if (asset.tilemap) {
    const full = composeTitleTilemapRgba(asset, palette)
    return cropTopLeft(full, asset.tilemapWidth * 8, asset.width, asset.height)
  }
  if (asset.id === 'emerald-version') return composeVersionBannerRgba(asset, palette)
  return composeRowMajorRgba(asset, palette, asset.width, asset.height)
}
