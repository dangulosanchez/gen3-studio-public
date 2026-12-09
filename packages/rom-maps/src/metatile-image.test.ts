import { describe, expect, it } from 'vitest'
import {
  composeMetatileRgba,
  METATILE_PIXELS,
  type MetatileCapacities,
  type TilesetPair
} from './metatile-image'
import {
  decodeMetatileAttributes,
  decodeTilemapEntry,
  encodeTilemapEntry,
  PALETTE_BYTES,
  PALETTE_COLORS,
  type Metatile,
  type Tileset,
  type TilesetGraphics
} from './tileset'

/**
 * How the compositor picks a tile and a palette out of the two tilesets.
 *
 * `tileset.test.ts` already covers layering, the 2x2 arrangement, transparency,
 * and flips against a single tileset. What it never exercises is the pair, and
 * the pair is where the format's one genuine asymmetry lives:
 *
 *   tiles are **re-based**    — id 512 is the secondary's tile 0
 *   palettes are **absolute** — bank 6 is the secondary's bank 6, not its bank 0
 *
 * Getting the second one wrong draws a recognisable map in the wrong colours,
 * which is exactly the sort of bug that survives a visual check.
 */

const RED = 0x001f
const GREEN = 0x03e0
const BLUE = 0x7c00
const WHITE = 0x7fff

/** Small capacities keep the arithmetic in the tests readable. */
const CAPACITIES: MetatileCapacities = { tilesInPrimary: 2, palettesInPrimary: 1 }

/**
 * Tile slot 0 of every set is clear and slot 1 is solid.
 *
 * The top layer needs a genuinely transparent tile or it paints over the thing
 * under test, so "clear" gets the first slot in both sets and every probe uses
 * it for slots 4-7.
 */
const CLEAR = 0
const SOLID = 1

/** A 4bpp tile of one repeated palette index. Index 0 is the clear one. */
function solidTile(paletteIndex: number): Uint8Array {
  return new Uint8Array(32).fill((paletteIndex << 4) | paletteIndex)
}

function graphics(options: {
  /** Colour placed at index 1 of each named bank; index 0 stays black. */
  readonly colorsByBank: Readonly<Record<number, number>>
  readonly isSecondary?: boolean
}): TilesetGraphics {
  const tiles = new Uint8Array(64)
  tiles.set(solidTile(0), CLEAR * 32)
  tiles.set(solidTile(1), SOLID * 32)

  const palettes = new Uint8Array(PALETTE_BYTES)
  const view = new DataView(palettes.buffer)
  for (const [bank, color] of Object.entries(options.colorsByBank)) {
    view.setUint16(Number(bank) * PALETTE_COLORS * 2 + 2, color, true)
  }

  const tileset: Tileset = {
    address: 0,
    isCompressed: false,
    isSecondary: options.isSecondary ?? false,
    tiles: 0,
    palettes: 0,
    metatiles: 0,
    metatileAttributes: 0,
    callback: 0,
    padding: new Uint8Array(2),
    raw: new Uint8Array(0)
  }

  return { tileset, tiles, palettes, metatileCount: 1, issues: [] }
}

/** A metatile whose bottom layer is the entry under test, top layer clear. */
function probe(tileId: number, palette: number): Metatile {
  const entry = encodeTilemapEntry({
    tileId,
    palette,
    flipHorizontal: false,
    flipVertical: false,
    raw: 0
  })
  const clear = encodeTilemapEntry({
    tileId: CLEAR,
    palette: 0,
    flipHorizontal: false,
    flipVertical: false,
    raw: 0
  })

  return {
    index: 0,
    entries: [entry, entry, entry, entry, clear, clear, clear, clear].map(decodeTilemapEntry),
    attributes: decodeMetatileAttributes(0)
  }
}

/** The top-left pixel's RGB, which is where every probe writes. */
function topLeft(rgba: Uint8Array): number[] {
  return [...rgba.slice(0, 3)]
}

/** Nothing was drawn: the bottom layer skipped and the top layer was clear. */
function untouched(rgba: Uint8Array): number[] {
  return [...rgba.slice(0, 4)]
}

describe('choosing a tileset for a tile id', () => {
  const pair: TilesetPair = {
    primary: graphics({ colorsByBank: { 0: RED } }),
    secondary: graphics({ colorsByBank: { 0: GREEN, 1: BLUE }, isSecondary: true })
  }

  it('takes a tile below the split from the primary', () => {
    expect(topLeft(composeMetatileRgba(probe(SOLID, 0), pair, CAPACITIES))).toEqual([255, 0, 0])
  })

  it('re-bases a tile at the split to the secondary tile zero', () => {
    // tilesInPrimary is 2, so id 2 is the secondary's tile 0 — its clear tile.
    // On the *bottom* layer index 0 is painted opaque, so a correct resolution
    // gives black at full alpha. Alpha 0 would mean the lookup was skipped
    // entirely, which is what a re-basing bug looks like.
    expect(untouched(composeMetatileRgba(probe(2, 1), pair, CAPACITIES))).toEqual([0, 0, 0, 255])
  })

  it('re-bases the tile after the split too', () => {
    // Id 3 is the secondary's tile 1, its solid tile. Bank 1 lives in the
    // secondary, whose bank 1 is blue.
    expect(topLeft(composeMetatileRgba(probe(3, 1), pair, CAPACITIES))).toEqual([0, 0, 255])
  })

  it('draws nothing rather than guessing when the secondary is absent', () => {
    const alone: TilesetPair = { primary: pair.primary, secondary: null }

    // Not a wrong tile borrowed from the primary.
    expect(untouched(composeMetatileRgba(probe(3, 1), alone, CAPACITIES))).toEqual([0, 0, 0, 0])
  })

  it('skips a tile id past the end of the tile data', () => {
    expect(untouched(composeMetatileRgba(probe(1_000, 0), pair, CAPACITIES))).toEqual([0, 0, 0, 0])
  })
})

describe('choosing a tileset for a palette bank', () => {
  /**
   * The secondary holds different colours at banks 0 and 1, so a re-basing bug
   * picks the wrong one instead of coincidentally matching.
   */
  const pair: TilesetPair = {
    primary: graphics({ colorsByBank: { 0: RED, 1: WHITE } }),
    secondary: graphics({ colorsByBank: { 0: GREEN, 1: BLUE }, isSecondary: true })
  }

  it('indexes the secondary absolutely, not re-based like tiles', () => {
    // Bank 1 with palettesInPrimary 1 lives in the secondary. Absolute indexing
    // reads the secondary's bank 1, blue. Re-basing to its bank 0 would read
    // green, which is the bug this test exists to catch.
    expect(topLeft(composeMetatileRgba(probe(3, 1), pair, CAPACITIES))).toEqual([0, 0, 255])
  })

  it('takes a bank below the split from the primary', () => {
    expect(topLeft(composeMetatileRgba(probe(SOLID, 0), pair, CAPACITIES))).toEqual([255, 0, 0])
  })

  it('reads the primary for a low bank even when the tile is secondary', () => {
    // The two lookups are independent: a secondary tile drawn in a primary bank
    // is legal, and vanilla ROMs do it.
    expect(topLeft(composeMetatileRgba(probe(3, 0), pair, CAPACITIES))).toEqual([255, 0, 0])
  })

  it('skips a bank the palette data does not reach', () => {
    // Two primary banks claimed, but only one bank of colours present.
    const capacities: MetatileCapacities = { tilesInPrimary: 2, palettesInPrimary: 2 }
    const short = graphics({ colorsByBank: { 0: RED } })
    const truncated: TilesetGraphics = { ...short, palettes: short.palettes.subarray(0, 32) }
    const pairShort: TilesetPair = { primary: truncated, secondary: null }

    expect(topLeft(composeMetatileRgba(probe(SOLID, 0), pairShort, capacities))).toEqual([
      255, 0, 0
    ])
    expect(untouched(composeMetatileRgba(probe(SOLID, 1), pairShort, capacities))).toEqual([
      0, 0, 0, 0
    ])
  })
})

describe('drawing into a larger buffer', () => {
  const pair: TilesetPair = {
    primary: graphics({ colorsByBank: { 0: RED } }),
    secondary: null
  }

  it('writes at the origin it is given and nowhere else', () => {
    // The map canvas and the metatile picker both compose many blocks into one
    // wide buffer, so the origin arithmetic is load-bearing.
    const width = METATILE_PIXELS * 2
    const target = new Uint8Array(width * METATILE_PIXELS * 4)

    composeMetatileRgba(probe(SOLID, 0), pair, CAPACITIES, target, METATILE_PIXELS, 0, width)

    const at = (x: number, y: number): number[] => [
      ...target.slice((y * width + x) * 4, (y * width + x) * 4 + 4)
    ]

    expect(at(METATILE_PIXELS, 0)).toEqual([255, 0, 0, 255])
    expect(at(width - 1, METATILE_PIXELS - 1)).toEqual([255, 0, 0, 255])
    // The left half belongs to a different block and must be untouched.
    expect(at(0, 0)).toEqual([0, 0, 0, 0])
    expect(at(METATILE_PIXELS - 1, METATILE_PIXELS - 1)).toEqual([0, 0, 0, 0])
  })

  it('returns the buffer it was given rather than a copy', () => {
    const target = new Uint8Array(METATILE_PIXELS * METATILE_PIXELS * 4)

    expect(composeMetatileRgba(probe(SOLID, 0), pair, CAPACITIES, target)).toBe(target)
  })
})
