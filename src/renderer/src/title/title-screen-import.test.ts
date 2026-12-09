import { describe, expect, it } from 'vitest'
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

function fillImage(
  pixels: Uint8Array,
  color: readonly [number, number, number],
  alpha = 255
): void {
  for (let at = 0; at < pixels.length; at += 4) {
    pixels[at] = color[0]
    pixels[at + 1] = color[1]
    pixels[at + 2] = color[2]
    pixels[at + 3] = alpha
  }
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

describe('title asset image import', () => {
  it('uses the top-left colour as index zero for an opaque affine logo image', () => {
    const asset: MaterializedTitleAsset = {
      id: 'pokemon-logo',
      label: 'Pokémon logo',
      kind: 'affine-bg',
      bitsPerPixel: 8,
      width: 8,
      height: 8,
      tileCount: 4,
      maxTiles: 4,
      tilesBase64: '',
      tilemapBase64: '',
      tilemapWidth: 1,
      tilemapHeight: 4,
      paletteId: 'backgrounds',
      paletteBaseIndex: 0,
      tilesSource: source,
      tilemapSource: source,
      tiles: new Uint8Array(4 * 64),
      tilemap: new Uint8Array(4)
    }
    const pixels = rgba(8, 8)
    fillImage(pixels, [0, 0, 0])
    pixels[4] = 30
    pixels[5] = 170
    pixels[6] = 230

    const imported = importTitleAsset(asset, palette('backgrounds', 240), pixels, 8, 8)
    const tiles = fromBase64(imported.edit.tilesBase64)
    const tilemap = fromBase64(imported.edit.tilemapBase64 ?? '')
    const colors = fromBase64(imported.edit.paletteBase64 ?? '')
    expect(tiles[0]).toBe(0)
    expect(tiles[1]).toBe(1)
    expect(tiles).toHaveLength(4 * 64)
    expect(tilemap).toEqual(new Uint8Array([0, 1, 1, 1]))
    expect(tiles.slice(64, 128)).toEqual(new Uint8Array(64))
    expect(tiles.slice(64)).toEqual(new Uint8Array(3 * 64))
    expect(colors[0] | (colors[1] << 8)).toBe(0)
    expect(colors[2] | (colors[3] << 8)).toBeGreaterThan(0)
  })

  it('rejects a full affine tile set that has no transparent filler tile', () => {
    const asset: MaterializedTitleAsset = {
      id: 'pokemon-logo',
      label: 'Pokémon logo',
      kind: 'affine-bg',
      bitsPerPixel: 8,
      width: 16,
      height: 8,
      tileCount: 2,
      maxTiles: 2,
      tilesBase64: '',
      tilemapBase64: '',
      tilemapWidth: 2,
      tilemapHeight: 2,
      paletteId: 'backgrounds',
      paletteBaseIndex: 0,
      tilesSource: source,
      tilemapSource: source,
      tiles: new Uint8Array(2 * 64),
      tilemap: new Uint8Array(4)
    }
    const pixels = rgba(16, 8)
    fillImage(pixels, [0, 0, 0])
    pixels[4] = 220
    pixels[5] = 30
    pixels[6] = 50
    pixels[8 * 4 + 4] = 30
    pixels[8 * 4 + 5] = 210
    pixels[8 * 4 + 6] = 70

    expect(() => importTitleAsset(asset, palette('backgrounds', 240), pixels, 16, 8)).toThrow(
      /fully transparent tile/
    )
  })

  it('imports the official opaque prompt-sheet shape without treating black padding as art', () => {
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
    const pixels = rgba(160, 24)
    fillImage(pixels, [0, 0, 0])
    fillTile(pixels, 160, 8, 0, [245, 245, 245])

    const imported = importTitleAsset(asset, palette('prompt', 16), pixels, 160, 24)
    const tiles = fromBase64(imported.edit.tilesBase64)
    expect(imported.problems).not.toEqual(
      expect.arrayContaining([expect.stringContaining('fall outside')])
    )
    expect(tiles.slice(0, 32)).toEqual(new Uint8Array(32))
    expect(tiles.slice(32, 64).some((pixel) => pixel !== 0)).toBe(true)

    fillTile(pixels, 160, 8, 16, [245, 245, 245])
    const padded = importTitleAsset(asset, palette('prompt', 16), pixels, 160, 24)
    expect(padded.problems).toEqual(
      expect.arrayContaining([expect.stringContaining('fall outside')])
    )
    expect(fromBase64(padded.edit.tilesBase64).slice(41 * 32)).toEqual(new Uint8Array(7 * 32))
  })

  it('honours supplied alpha instead of chroma-keying an opaque top-left colour', () => {
    const asset: MaterializedTitleAsset = {
      id: 'rayquaza',
      label: 'Rayquaza',
      kind: 'text-bg',
      bitsPerPixel: 4,
      width: 8,
      height: 8,
      tileCount: 1,
      maxTiles: 1,
      tilesBase64: '',
      tilemapBase64: '',
      tilemapWidth: 1,
      tilemapHeight: 1,
      paletteId: 'backgrounds',
      paletteBaseIndex: 224,
      tilesSource: source,
      tilemapSource: source,
      tiles: new Uint8Array(32),
      tilemap: new Uint8Array(2)
    }
    const pixels = rgba(8, 8)
    fillImage(pixels, [0, 0, 0])
    pixels[pixels.length - 1] = 0

    const imported = importTitleAsset(asset, palette('backgrounds', 240), pixels, 8, 8)
    const tiles = fromBase64(imported.edit.tilesBase64)
    expect(tiles[0] & 0x0f).toBeGreaterThan(0)
  })

  it('keeps text backgrounds in hardware BG palette bank 14', () => {
    const asset: MaterializedTitleAsset = {
      id: 'rayquaza',
      label: 'Rayquaza',
      kind: 'text-bg',
      bitsPerPixel: 4,
      width: 8,
      height: 8,
      tileCount: 1,
      maxTiles: 1,
      tilesBase64: '',
      tilemapBase64: '',
      tilemapWidth: 1,
      tilemapHeight: 1,
      paletteId: 'backgrounds',
      paletteBaseIndex: 224,
      tilesSource: source,
      tilemapSource: source,
      tiles: new Uint8Array(32),
      // Preserve H/V flip bits while the importer repairs a stale bank zero.
      tilemap: new Uint8Array([0, 0x0c])
    }
    const pixels = rgba(8, 8)
    fillTile(pixels, 8, 0, 0, [40, 200, 90])

    const imported = importTitleAsset(asset, palette('backgrounds', 240), pixels, 8, 8)
    const map = fromBase64(imported.edit.tilemapBase64 ?? '')
    expect(map).toEqual(new Uint8Array([0, 0xec]))
  })

  it('expands version pixels and stores two contiguous 64×32 OBJ blocks', () => {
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
    const pixels = rgba(128, 32)
    fillTile(pixels, 128, 0, 0, [230, 40, 40])
    fillTile(pixels, 128, 64, 0, [30, 210, 80])

    const imported = importTitleAsset(asset, palette('version', 16), pixels, 128, 32)
    const tiles = fromBase64(imported.edit.tilesBase64)
    expect(tiles).toHaveLength(64 * 64)
    expect(tiles[0]).toBeGreaterThan(0)
    expect(tiles[8 * 64]).toBe(0)
    expect(tiles[32 * 64]).toBeGreaterThan(0)
  })
})
