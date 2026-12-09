import { describe, expect, it } from 'vitest'
import type { ImportedSheetGraphics } from '@gen3/gba-graphics/region-import'
import { EMERALD_US_MAP_PROFILE as PROFILE } from './emerald-us'
import { draftFromRegionMap, withImportedGraphics } from './region-map-draft'
import { readRegionMap } from './region-map-graphics'
import { planSheetRetile } from './region-map-resheet'
import { buildSyntheticEmeraldRom } from './synthetic-rom.fixture'

function loadDraft(): ReturnType<typeof draftFromRegionMap> {
  const { rom } = buildSyntheticEmeraldRom()
  const graphics = readRegionMap(rom, PROFILE).graphics
  if (!graphics) throw new Error('the fixture should always read')
  return draftFromRegionMap(graphics)
}

/**
 * A hand-made background whose numbering deliberately disagrees with the
 * sheet's, which is the whole situation the planner exists for: three solid
 * tiles at ids 0, 1, 2 with colours red, green, blue, arranged so each is
 * used a known number of times.
 */
function knownDraft(): ReturnType<typeof draftFromRegionMap> {
  const base = loadDraft()
  const tiles = new Uint8Array(base.tiles.length)
  // Tile 0 = colour 1 (red), tile 1 = colour 2 (green), tile 2 = colour 3 (blue).
  tiles.fill(base.paletteBaseIndex + 1, 0, 64)
  tiles.fill(base.paletteBaseIndex + 2, 64, 128)
  tiles.fill(base.paletteBaseIndex + 3, 128, 192)

  const palette = new Uint16Array(base.palette.length)
  palette[1] = 0x001f
  palette[2] = 0x03e0
  palette[3] = 0x7c00

  const tilemap = new Uint8Array(base.tilemap.length)
  tilemap.fill(0)
  tilemap[0] = 1
  tilemap[1] = 1
  tilemap[2] = 2

  return { ...base, tiles, palette, tilemap }
}

/** A sheet holding the same art in a different order, plus extras. */
function reorderedSheet(overrides: Partial<ImportedSheetGraphics> = {}): ImportedSheetGraphics {
  // Sheet order: 0 = blue, 1 = red, 2 = white (new), 3 = green.
  const tiles = new Uint8Array(4 * 64)
  tiles.fill(3, 0, 64)
  tiles.fill(1, 64, 128)
  tiles.fill(4, 128, 192)
  tiles.fill(2, 192, 256)

  return {
    tiles,
    tileCount: 4,
    palette: Uint16Array.of(0, 0x001f, 0x03e0, 0x7c00, 0x7fff),
    merges: [],
    problems: [],
    keyedPixels: 0,
    ...overrides
  }
}

describe('planSheetRetile', () => {
  it('renumbers every used tile to its exact sheet position and remaps the map', () => {
    const draft = knownDraft()
    const plan = planSheetRetile(draft, reorderedSheet())

    expect(plan.exact).toBe(3)
    expect(plan.approximate).toBe(0)
    expect(plan.changedCells).toBe(0)
    // red was rom 0 -> sheet 1, green rom 1 -> sheet 3, blue rom 2 -> sheet 0.
    expect(plan.matches).toEqual([
      expect.objectContaining({ romTile: 0, sheetTile: 1, kind: 'exact' }),
      expect.objectContaining({ romTile: 1, sheetTile: 3, kind: 'exact' }),
      expect.objectContaining({ romTile: 2, sheetTile: 0, kind: 'exact' })
    ])
    expect(plan.tilemap[0]).toBe(3)
    expect(plan.tilemap[1]).toBe(3)
    expect(plan.tilemap[2]).toBe(0)
    expect(plan.tilemap[3]).toBe(1)
  })

  it('keeps the composed picture pixel-identical when every match is exact', () => {
    // The property the whole feature hangs on: renumbering must not change a
    // single drawn colour. Composed through the same rebase the write uses.
    const draft = knownDraft()
    const plan = planSheetRetile(draft, reorderedSheet())
    const written = withImportedGraphics(
      draft,
      {
        tiles: plan.tiles,
        tileCount: plan.tileCount,
        palette: plan.palette,
        tilemap: plan.tilemap,
        tilemapWidth: draft.tilemapWidth,
        tilemapHeight: draft.tilemapHeight,
        merges: [],
        problems: [],
        report: {
          quantize: { colorsBefore: 0, colorsAfter: 0, worstShift: 0, transparentPixels: 0 },
          slice: { tilesWide: draft.tilemapWidth, tilesTall: draft.tilemapHeight, tiles: 0 },
          palette: { used: plan.palette.length, capacity: 0, merged: 0, pixelsShifted: 0 },
          dedup: { unique: plan.tileCount, ratio: 0 }
        }
      },
      { originX: 0, originY: 0 }
    )

    const colorAt = (source: typeof draft, cell: number, pixel: number): number => {
      const tile = source.tilemap[cell]
      const value = source.tiles[tile * 64 + pixel]
      return value === 0 ? -1 : source.palette[value - source.paletteBaseIndex]
    }
    for (const cell of [0, 1, 2, 3, 100, 4095]) {
      for (const pixel of [0, 31, 63]) {
        expect(colorAt(written, cell, pixel)).toBe(colorAt(draft, cell, pixel))
      }
    }
  })

  it('maps an edited tile to its closest sheet tile and counts the cells honestly', () => {
    const draft = knownDraft()
    // Edit the ROM's red tile a little: two pixels become green. No sheet tile
    // matches exactly any more; the closest is still the red one.
    const tiles = draft.tiles.slice()
    tiles[0] = draft.paletteBaseIndex + 2
    tiles[1] = draft.paletteBaseIndex + 2

    const plan = planSheetRetile({ ...draft, tiles }, reorderedSheet())
    const edited = plan.matches.find((match) => match.romTile === 0)

    expect(edited).toMatchObject({ sheetTile: 1, kind: 'closest', differingPixels: 2 })
    expect(plan.approximate).toBe(1)
    // Tile 0 fills every cell the fixture did not explicitly reassign.
    expect(plan.changedCells).toBe(edited?.cells)
    expect(plan.changedCells).toBe(4096 - 3)
  })

  it('reports an unchanged sheet as identical rather than staging a no-op', () => {
    const draft = knownDraft()
    // A sheet that IS the current blob's three real tiles, in the same order.
    // It must stop where the zero padding starts: local index 0 writes back as
    // the palette base, so padding inside the sheet's extent cannot round-trip.
    const local = new Uint8Array(3 * 64)
    for (let byte = 0; byte < local.length; byte += 1) {
      local[byte] = draft.tiles[byte] - draft.paletteBaseIndex
    }
    const sheet = reorderedSheet({
      tiles: local,
      tileCount: 3,
      palette: draft.palette.slice()
    })

    const plan = planSheetRetile(draft, sheet)

    expect(plan.identical).toBe(true)
    expect(plan.approximate).toBe(0)
  })

  it('truncates pad tiles past the stream capacity rather than refusing', () => {
    // Exported sheets pad to whole rows, so a round-tripped sheet routinely
    // carries a few extra cells. Only the tail drops; positions are kept.
    const draft = knownDraft()
    const oversized = new Uint8Array(240 * 64)
    oversized.set(reorderedSheet().tiles)

    const plan = planSheetRetile(draft, reorderedSheet({ tiles: oversized, tileCount: 240 }))

    expect(plan.truncatedTiles).toBe(240 - 233)
    expect(plan.tileCount).toBe(233)
    expect(plan.matches.every((match) => match.sheetTile < 233)).toBe(true)
  })

  it('refuses a palette wider than the span', () => {
    const draft = knownDraft()

    expect(() =>
      planSheetRetile(draft, reorderedSheet({ palette: new Uint16Array(draft.palette.length + 1) }))
    ).toThrow(/colours/u)
  })

  it('keeps existing palette slots for colours both sides share', () => {
    // The sheet importer orders colours by use; re-importing unchanged art must
    // not churn every pixel index because of it. Shared colours keep their
    // slots, so an unchanged sheet is byte-identical, not a byte-churning no-op.
    const draft = knownDraft()
    const plan = planSheetRetile(draft, reorderedSheet())

    expect(plan.palette[1]).toBe(0x001f)
    expect(plan.palette[2]).toBe(0x03e0)
    expect(plan.palette[3]).toBe(0x7c00)
    // The one genuinely new colour takes a slot nothing kept claims.
    expect([...plan.palette]).toContain(0x7fff)
  })
})
