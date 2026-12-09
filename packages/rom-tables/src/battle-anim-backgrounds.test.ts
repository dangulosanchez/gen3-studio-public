import { compressGbaLz77 } from '@gen3/gba-graphics/lz77'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { readBattleAnimBackgrounds } from './battle-anim-backgrounds'
import {
  BATTLE_BACKGROUND_LABELS,
  type BattleAnimBackgroundTableAnchor
} from './profiles/emerald-us-battle-backgrounds'

const TABLE_OFFSET = 0x100
const REFERENCE_SITE_A = 0x10
const REFERENCE_SITE_B = 0x20
const ENTRY_STRIDE = 12
const ENTRY_COUNT = BATTLE_BACKGROUND_LABELS.length

const GOOD_TILES_OFFSET = 0x300
const GOOD_PALETTE_OFFSET = 0x340
const GOOD_TILEMAP_OFFSET = 0x380
const CORRUPT_STREAM_OFFSET = 0x3f0

/** One solid 4bpp tile, 16 flat BGR555 colours, and a 32-entry (one row) tilemap. */
const GOOD_TILES = new Uint8Array(32).fill(0x11)
const GOOD_PALETTE = (() => {
  const bytes = new Uint8Array(32)
  bytes[2] = 0x1f // color 1 = red
  return bytes
})()
const GOOD_TILEMAP = new Uint8Array(64) // 32 entries of tile id 0, no flip/bank

function pointerFor(offset: number): number {
  return (GBA_ROM_BASE + offset) >>> 0
}

/**
 * A compact synthetic ROM matching `BattleAnimBackgroundTableAnchor`'s shape:
 * a 27-entry table at `TABLE_OFFSET`, agreed on by two reference sites, where
 * every entry points at the same small LZ77 payloads except for two
 * deliberately broken ones.
 */
function buildRom(options: { relocateTableTo?: number; corruptSites?: boolean } = {}): {
  rom: RomImage
  anchor: BattleAnimBackgroundTableAnchor
} {
  const size = 0x1000
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)

  const tableOffset = options.relocateTableTo ?? TABLE_OFFSET
  const siteValue = options.corruptSites ? 0xdeadbeef : pointerFor(tableOffset)
  view.setUint32(REFERENCE_SITE_A, siteValue, true)
  view.setUint32(REFERENCE_SITE_B, siteValue, true)

  const goodTiles = compressGbaLz77(GOOD_TILES)
  const goodPalette = compressGbaLz77(GOOD_PALETTE)
  const goodTilemap = compressGbaLz77(GOOD_TILEMAP)
  bytes.set(goodTiles, GOOD_TILES_OFFSET)
  bytes.set(goodPalette, GOOD_PALETTE_OFFSET)
  bytes.set(goodTilemap, GOOD_TILEMAP_OFFSET)
  bytes[CORRUPT_STREAM_OFFSET] = 0x99 // not an LZ77 header

  for (let id = 0; id < ENTRY_COUNT; id += 1) {
    const entryOffset = tableOffset + id * ENTRY_STRIDE
    if (id === 5) {
      // A null image pointer: this entry's art was never anchored.
      view.setUint32(entryOffset, 0, true)
      view.setUint32(entryOffset + 4, pointerFor(GOOD_PALETTE_OFFSET), true)
      view.setUint32(entryOffset + 8, pointerFor(GOOD_TILEMAP_OFFSET), true)
    } else if (id === 10) {
      // A valid pointer at a corrupt LZ77 stream.
      view.setUint32(entryOffset, pointerFor(CORRUPT_STREAM_OFFSET), true)
      view.setUint32(entryOffset + 4, pointerFor(GOOD_PALETTE_OFFSET), true)
      view.setUint32(entryOffset + 8, pointerFor(GOOD_TILEMAP_OFFSET), true)
    } else {
      view.setUint32(entryOffset, pointerFor(GOOD_TILES_OFFSET), true)
      view.setUint32(entryOffset + 4, pointerFor(GOOD_PALETTE_OFFSET), true)
      view.setUint32(entryOffset + 8, pointerFor(GOOD_TILEMAP_OFFSET), true)
    }
  }

  const anchor: BattleAnimBackgroundTableAnchor = {
    symbol: 'gBattleAnimBackgroundTable',
    baselineAddress: pointerFor(TABLE_OFFSET),
    referenceSites: [REFERENCE_SITE_A, REFERENCE_SITE_B],
    entryStride: ENTRY_STRIDE,
    entryCount: ENTRY_COUNT
  }

  return { rom: RomImage.from(bytes), anchor }
}

describe('readBattleAnimBackgrounds', () => {
  it('decodes every entry at the unchanged reference location', () => {
    const { rom, anchor } = buildRom()
    const result = readBattleAnimBackgrounds(rom, anchor)

    // 27 labels minus the two deliberately broken entries (ids 5 and 10).
    expect(result.backgrounds).toHaveLength(ENTRY_COUNT - 2)
    expect(result.issues.map((issue) => issue.symbol)).toEqual(
      expect.arrayContaining(['BG_IMPACT_PLAYER', 'BG_HIGHSPEED_PLAYER'])
    )

    const cosmic = result.backgrounds.find((entry) => entry.symbol === 'BG_COSMIC')
    expect(cosmic).toBeDefined()
    expect(cosmic!.label).toBe('Cosmic')
    expect(cosmic!.usedByMoves).toEqual(['Cosmic Power', 'Meteor Mash'])
    expect(cosmic!.tiles).toEqual(GOOD_TILES)
    expect(cosmic!.palette).toEqual(GOOD_PALETTE)
    expect(cosmic!.tilemapWidth).toBe(32)
    expect(cosmic!.tilemapHeight).toBe(1)
  })

  it('follows the table to a relocated address', () => {
    const { rom, anchor } = buildRom({ relocateTableTo: 0x500 })
    const result = readBattleAnimBackgrounds(rom, anchor)

    expect(result.backgrounds).toHaveLength(ENTRY_COUNT - 2)
    const cosmic = result.backgrounds.find((entry) => entry.symbol === 'BG_COSMIC')
    expect(cosmic!.tiles).toEqual(GOOD_TILES)
  })

  it('reports a null per-entry pointer as an issue without failing the rest', () => {
    const { rom, anchor } = buildRom()
    const result = readBattleAnimBackgrounds(rom, anchor)

    // Entry id 5 is BG_IMPACT_PLAYER.
    expect(result.issues.some((issue) => issue.symbol === 'BG_IMPACT_PLAYER')).toBe(true)
    expect(result.backgrounds.some((entry) => entry.symbol === 'BG_IMPACT_PLAYER')).toBe(false)
  })

  it('reports a corrupt LZ77 stream as an issue without failing the rest', () => {
    const { rom, anchor } = buildRom()
    const result = readBattleAnimBackgrounds(rom, anchor)

    // Entry id 10 is BG_HIGHSPEED_PLAYER.
    expect(result.issues.some((issue) => issue.symbol === 'BG_HIGHSPEED_PLAYER')).toBe(true)
    expect(result.backgrounds.some((entry) => entry.symbol === 'BG_HIGHSPEED_PLAYER')).toBe(false)
  })

  it('reports rather than throws when both reference sites agree on an address outside the ROM', () => {
    const { rom, anchor } = buildRom({ corruptSites: true })
    const result = readBattleAnimBackgrounds(rom, anchor)

    expect(result.backgrounds).toEqual([])
    expect(result.issues.some((issue) => issue.detail.includes('not inside this ROM'))).toBe(true)
  })

  it('reports rather than throws when the table itself runs past the end of a short ROM', () => {
    const { rom, anchor } = buildRom()
    // Both reference sites and the table's start are intact, but the ROM ends
    // partway through the 27*12-byte table.
    const bytes = rom.exportBytes().subarray(0, TABLE_OFFSET + 100)
    const shortRom = RomImage.from(bytes)
    const result = readBattleAnimBackgrounds(shortRom, anchor)

    expect(result.backgrounds).toEqual([])
    expect(result.issues.some((issue) => issue.detail.includes('past the end of the ROM'))).toBe(
      true
    )
  })
})
