import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { composeMetatileRgba, METATILE_PIXELS, type TilesetPair } from './metatile-image'
import {
  decodeMetatileAttributes,
  decodeTilemapEntry,
  decodeTileset,
  encodeTilemapEntry,
  encodeTileset,
  METATILE_BEHAVIOR_MASK,
  METATILE_LAYER_TYPE_MASK,
  MetatileLayerType,
  PALETTE_BYTES,
  TILE_ID_MASK,
  TILESET_SIZE,
  type Metatile,
  type TilesetGraphics
} from './tileset'

function tilesetBytes(): Uint8Array {
  const bytes = new Uint8Array(TILESET_SIZE)
  const view = new DataView(bytes.buffer)
  bytes[0] = 1 // isCompressed
  bytes[1] = 0 // isSecondary
  view.setUint32(0x04, 0x08dd5010, true)
  view.setUint32(0x08, 0x08dd4e10, true)
  view.setUint32(0x0c, 0x083960f0, true)
  view.setUint32(0x10, 0x083980f0, true)
  view.setUint32(0x14, 0x080a0b21, true)
  return bytes
}

describe('Tileset codec', () => {
  it('decodes the 24-byte header', () => {
    const tileset = decodeTileset(RomImage.from(tilesetBytes()), 0)

    expect(tileset).toMatchObject({
      isCompressed: true,
      isSecondary: false,
      tiles: 0x08dd5010,
      palettes: 0x08dd4e10,
      metatiles: 0x083960f0,
      metatileAttributes: 0x083980f0,
      // Thumb function pointer, low bit set. Animation is code, not data.
      callback: 0x080a0b21
    })
  })

  it('round-trips byte for byte, preserving the alignment padding', () => {
    const bytes = tilesetBytes()
    bytes[2] = 0xaa
    bytes[3] = 0xbb

    const tileset = decodeTileset(RomImage.from(bytes), 0)

    expect([...tileset.padding]).toEqual([0xaa, 0xbb])
    expect([...encodeTileset(tileset)]).toEqual([...bytes])
  })
})

describe('TilemapEntry', () => {
  it('splits tile id, flips, and palette bank', () => {
    // 0x2002 is metatile 1's first entry in a clean Emerald primary tileset.
    expect(decodeTilemapEntry(0x2002)).toMatchObject({
      tileId: 2,
      flipHorizontal: false,
      flipVertical: false,
      palette: 2
    })
    expect(decodeTilemapEntry(0x0c01)).toMatchObject({
      tileId: 1,
      flipHorizontal: true,
      flipVertical: true,
      palette: 0
    })
  })

  it('round-trips every field', () => {
    for (const raw of [0x0000, 0x2002, 0x0c01, 0xffff, TILE_ID_MASK]) {
      expect(encodeTilemapEntry(decodeTilemapEntry(raw)), `0x${raw.toString(16)}`).toBe(raw)
    }
  })
})

describe('MetatileAttributes', () => {
  it('splits behavior from layer type', () => {
    expect(decodeMetatileAttributes(0x1000)).toMatchObject({
      behavior: 0,
      layerType: MetatileLayerType.Covered
    })
    expect(decodeMetatileAttributes(0x2015)).toMatchObject({
      behavior: 0x15,
      layerType: MetatileLayerType.Split
    })
  })

  it('leaves bits 8-11 out of both fields, since Emerald does not use them', () => {
    expect(METATILE_BEHAVIOR_MASK & METATILE_LAYER_TYPE_MASK).toBe(0)
    expect(decodeMetatileAttributes(0x0f00)).toMatchObject({ behavior: 0, layerType: 0 })
  })
})

/**
 * Tile 0 is solid palette index 1, tile 1 solid index 2, and tile 2 solid
 * index 0 — the clear tile a top layer uses when it draws nothing.
 */
const CLEAR_TILE = 2

function fakeGraphics(colors: number[]): TilesetGraphics {
  const palettes = new Uint8Array(PALETTE_BYTES)
  const view = new DataView(palettes.buffer)
  colors.forEach((color, index) => view.setUint16(index * 2, color, true))

  const tiles = new Uint8Array(32 * 3)
  tiles.fill(0x11, 0, 32)
  tiles.fill(0x22, 32, 64)
  tiles.fill(0x00, 64, 96)

  return {
    tileset: decodeTileset(RomImage.from(tilesetBytes()), 0),
    tiles,
    palettes,
    metatileCount: 1,
    issues: []
  }
}

function metatile(entries: number[]): Metatile {
  return {
    index: 0,
    entries: entries.map(decodeTilemapEntry),
    attributes: decodeMetatileAttributes(0)
  }
}

describe('composeMetatileRgba', () => {
  // Palette bank 0: index 0 black, index 1 pure red, index 2 pure green.
  const pair: TilesetPair = { primary: fakeGraphics([0x0000, 0x001f, 0x03e0]), secondary: null }

  it('draws the bottom layer opaque, including palette index 0', () => {
    const rgba = composeMetatileRgba(
      metatile([0, 0, 0, 0, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE]),
      pair,
      EMERALD_US_MAP_PROFILE.tileset
    )

    // Tile 0 is solid index 1, so the whole block is red and fully opaque.
    expect([...rgba.slice(0, 4)]).toEqual([255, 0, 0, 255])
    expect(rgba.byteLength).toBe(METATILE_PIXELS * METATILE_PIXELS * 4)
  })

  it('lays the first four entries out as a 2x2 of 8x8 tiles', () => {
    const rgba = composeMetatileRgba(
      metatile([0, 1, 1, 0, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE]),
      pair,
      EMERALD_US_MAP_PROFILE.tileset
    )
    const at = (x: number, y: number): number[] => [
      ...rgba.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 3)
    ]

    expect(at(0, 0)).toEqual([255, 0, 0]) // top-left  = tile 0 = red
    expect(at(8, 0)).toEqual([0, 255, 0]) // top-right = tile 1 = green
    expect(at(0, 8)).toEqual([0, 255, 0]) // bottom-left
    expect(at(8, 8)).toEqual([255, 0, 0]) // bottom-right
  })

  it('lets the bottom layer show through a clear top layer', () => {
    const clearTop = metatile([0, 0, 0, 0, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE])

    expect([
      ...composeMetatileRgba(clearTop, pair, EMERALD_US_MAP_PROFILE.tileset).slice(0, 4)
    ]).toEqual([255, 0, 0, 255])
  })

  it('draws an opaque top layer over the bottom', () => {
    // Tile 1 is solid index 2, so a top layer using it hides the bottom.
    const opaqueTop = metatile([0, 0, 0, 0, 1, 1, 1, 1])

    expect([
      ...composeMetatileRgba(opaqueTop, pair, EMERALD_US_MAP_PROFILE.tileset).slice(0, 4)
    ]).toEqual([0, 255, 0, 255])
  })

  it('honours horizontal and vertical flips', () => {
    const halfTile = fakeGraphics([0x0000, 0x001f, 0x03e0])
    // Left half of tile 0 is index 1, right half index 0.
    for (let row = 0; row < 8; row += 1) {
      halfTile.tiles[row * 4] = 0x11
      halfTile.tiles[row * 4 + 1] = 0x11
      halfTile.tiles[row * 4 + 2] = 0x00
      halfTile.tiles[row * 4 + 3] = 0x00
    }
    const pairHalf: TilesetPair = { primary: halfTile, secondary: null }
    const at = (rgba: Uint8Array, x: number): number => rgba[x * 4 + 3]

    const clear = [CLEAR_TILE, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE]
    const plain = composeMetatileRgba(
      metatile([0, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE, ...clear]),
      pairHalf,
      EMERALD_US_MAP_PROFILE.tileset
    )
    const flipped = composeMetatileRgba(
      metatile([0x0400, CLEAR_TILE, CLEAR_TILE, CLEAR_TILE, ...clear]),
      pairHalf,
      EMERALD_US_MAP_PROFILE.tileset
    )

    // Unflipped the left edge is drawn; flipped it moves to the right edge.
    expect(at(plain, 0)).toBe(255)
    expect(at(flipped, 7)).toBe(255)
  })
})
