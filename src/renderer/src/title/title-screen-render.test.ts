import { describe, expect, it } from 'vitest'
import { composeTitleAssetRgba } from './title-screen-render'
import { importTitleAsset } from './title-screen-import'
import {
  fromBase64,
  type MaterializedTitleAsset,
  type MaterializedTitlePalette
} from './title-screen-model'

const source = { offset: 0, length: 1, compressed: false, ownerOffsets: [] }

function palette(id: MaterializedTitlePalette['id'], colorCount: number): MaterializedTitlePalette {
  return {
    id,
    label: id,
    colorsBase64: '',
    colorCount,
    source,
    colors: new Uint8Array(colorCount * 2)
  }
}

function rgba(width: number, height: number): Uint8Array {
  return new Uint8Array(width * height * 4)
}

function fillTile(
  pixels: Uint8Array,
  imageWidth: number,
  left: number,
  top: number,
  color: readonly [number, number, number]
): void {
  for (let y = top; y < top + 8; y += 1) {
    for (let x = left; x < left + 8; x += 1) {
      const at = (y * imageWidth + x) * 4
      pixels[at] = color[0]
      pixels[at + 1] = color[1]
      pixels[at + 2] = color[2]
      pixels[at + 3] = 255
    }
  }
}

/** True once every pixel in the tile has a dominant channel matching `dominant`. */
function tileIsDominantly(
  rendered: Uint8ClampedArray,
  width: number,
  left: number,
  top: number,
  dominant: 0 | 1 | 2
): boolean {
  for (let y = top; y < top + 8; y += 1) {
    for (let x = left; x < left + 8; x += 1) {
      const at = (y * width + x) * 4
      const [r, g, b] = [rendered[at], rendered[at + 1], rendered[at + 2]]
      const channels = [r, g, b]
      if (channels[dominant] !== Math.max(r, g, b) || channels[dominant] === 0) return false
    }
  }
  return true
}

describe('composeTitleAssetRgba', () => {
  it('round-trips the Emerald Version banner through import and export', () => {
    const asset: MaterializedTitleAsset = {
      id: 'emerald-version',
      label: 'Emerald Version',
      kind: 'sprite-sheet',
      bitsPerPixel: 8,
      width: 128,
      height: 32,
      tileCount: 64,
      maxTiles: 64,
      tilesBase64: '',
      tilemapBase64: null,
      tilemapWidth: 0,
      tilemapHeight: 0,
      paletteId: 'version',
      paletteBaseIndex: 0,
      tilesSource: source,
      tilemapSource: null,
      tiles: new Uint8Array(64 * 64),
      tilemap: null
    }
    const sourcePixels = rgba(128, 32)
    // Left block: red top row, green bottom row. Right block: blue top row, white bottom row.
    fillTile(sourcePixels, 128, 0, 0, [230, 20, 20])
    fillTile(sourcePixels, 128, 0, 24, [20, 210, 20])
    fillTile(sourcePixels, 128, 64, 0, [20, 20, 230])
    fillTile(sourcePixels, 128, 120, 24, [230, 230, 230])

    const importedPalette = palette('version', 16)
    const imported = importTitleAsset(asset, importedPalette, sourcePixels, 128, 32)
    const importedAsset: MaterializedTitleAsset = {
      ...asset,
      tiles: fromBase64(imported.edit.tilesBase64)
    }
    const finalPalette: MaterializedTitlePalette = {
      ...importedPalette,
      colors: fromBase64(imported.edit.paletteBase64 ?? '')
    }

    const rendered = composeTitleAssetRgba(importedAsset, finalPalette)
    expect(rendered).toHaveLength(128 * 32 * 4)
    expect(tileIsDominantly(rendered, 128, 0, 0, 0)).toBe(true)
    expect(tileIsDominantly(rendered, 128, 0, 24, 1)).toBe(true)
    expect(tileIsDominantly(rendered, 128, 64, 0, 2)).toBe(true)
    // White is not dominant in any single channel; just confirm it rendered opaque.
    expect(rendered[(24 * 128 + 120) * 4 + 3]).toBe(255)
  })

  it('round-trips a plain row-major sheet (press-start) through import and export', () => {
    const asset: MaterializedTitleAsset = {
      id: 'press-start',
      label: 'Press Start and copyright',
      kind: 'sprite-sheet',
      bitsPerPixel: 4,
      width: 160,
      height: 24,
      tileCount: 48,
      maxTiles: 48,
      tilesBase64: '',
      tilemapBase64: null,
      tilemapWidth: 0,
      tilemapHeight: 0,
      paletteId: 'prompt',
      paletteBaseIndex: 0,
      tilesSource: source,
      tilemapSource: null,
      tiles: new Uint8Array(48 * 32),
      tilemap: null
    }
    const sourcePixels = rgba(160, 24)
    fillTile(sourcePixels, 160, 8, 0, [230, 20, 20])

    const importedPalette = palette('prompt', 16)
    const imported = importTitleAsset(asset, importedPalette, sourcePixels, 160, 24)
    const importedAsset: MaterializedTitleAsset = {
      ...asset,
      tiles: fromBase64(imported.edit.tilesBase64)
    }
    const finalPalette: MaterializedTitlePalette = {
      ...importedPalette,
      colors: fromBase64(imported.edit.paletteBase64 ?? '')
    }

    const rendered = composeTitleAssetRgba(importedAsset, finalPalette)
    expect(rendered).toHaveLength(160 * 24 * 4)
    expect(tileIsDominantly(rendered, 160, 8, 0, 0)).toBe(true)
    expect(tileIsDominantly(rendered, 160, 0, 0, 0)).toBe(false)
  })

  it('crops a tilemap asset to its exact-reimport size, not the full stored tilemap', () => {
    // Tile 1 is fully opaque (every packed nibble is local index 1).
    const tiles = new Uint8Array(2 * 32)
    tiles.fill(0x11, 32, 64)
    const asset: MaterializedTitleAsset = {
      id: 'rayquaza',
      label: 'Rayquaza',
      kind: 'text-bg',
      bitsPerPixel: 4,
      width: 8,
      height: 8,
      tileCount: 2,
      maxTiles: 512,
      tilesBase64: '',
      tilemapBase64: '',
      tilemapWidth: 2,
      tilemapHeight: 1,
      paletteId: 'backgrounds',
      paletteBaseIndex: 224,
      tilesSource: source,
      tilemapSource: source,
      tiles,
      // Cell (0,0) holds transparent tile 0; cell (1,0) holds opaque tile 1,
      // outside the 8x8 (one-cell-wide) export region.
      tilemap: new Uint8Array([0, 0xe0, 1, 0xe0])
    }
    const backgroundPalette = palette('backgrounds', 240)
    backgroundPalette.colors[(224 + 1) * 2] = 0xff
    backgroundPalette.colors[(224 + 1) * 2 + 1] = 0x7f

    const rendered = composeTitleAssetRgba(asset, backgroundPalette)
    expect(rendered).toHaveLength(8 * 8 * 4)
    expect(rendered.some((value) => value !== 0)).toBe(false)
  })
})
