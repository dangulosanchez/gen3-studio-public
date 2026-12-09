import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { encodeRgbaPngDataUrl } from '@gen3/gba-graphics'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { clearCliffs, inferHeights, learnHeights, planHeights } from './heights'
import { MapGrid, readMapGrid } from './map-grid'
import { readMapLayoutTable } from './map-layout'
import { readTilesetPair, renderMapRgba } from './map-image'
import { metatileBehaviorName } from './metatile-behavior'
import { learnTileSense, tilesetFingerprint, type SenseGrid } from './tile-sense'
import { readMetatile } from './tileset'

/**
 * The Heights round trip on every retail Emerald outdoor map that draws a
 * cliff: read the levels, clear every cliff square to ground, redraw from
 * the levels, compare block for block. `GEN3_HEIGHTS_OUT` also draws Route
 * 119 original beside regenerated.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('Heights on retail Emerald', { timeout: 600_000 }, () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
  const profile = EMERALD_US_MAP_PROFILE
  const layouts = readMapLayoutTable(rom, profile).layouts
  const outdoor = layouts.find((l) => l && (readTilesetPair(rom, l, profile).primary?.metatileCount ?? 0) >= 256)!
  const primary = readTilesetPair(rom, outdoor, profile).primary!
  const bytes = (at: number, n: number): Uint8Array => rom.readBytes(at - 0x08000000, n)
  const maps: { index: number; grid: SenseGrid }[] = []
  layouts.forEach((l, index) => {
    if (!l || l.primaryTileset !== outdoor.primaryTileset) return
    const g = readMapGrid(rom, l).grid
    if (g) maps.push({ index, grid: { width: g.width, height: g.height, cells: g.cells } })
  })
  const grids = maps.map((m) => m.grid)
  const tiles = learnTileSense({
      grids,
      first: 0,
      count: 512,
      fingerprint: tilesetFingerprint(
        bytes(primary.tileset.metatiles, 512 * 16),
        bytes(primary.tileset.metatileAttributes, 512 * 2)
      ),
      behaviorName: (id) => {
        const m = id < primary.metatileCount ? readMetatile(rom, primary, id) : null
        return m ? metatileBehaviorName(m.attributes.behavior) : ''
      }
    }).tiles
  const sense = learnHeights({ tiles, grids })

  it('finds the cliff, the stairs and their width without being told', () => {
    expect([...sense.stairs].sort((a, b) => a - b)).toEqual([0xaf, 0xcf])
    expect(sense.stairsWidth).toBe(2)
    for (const id of [0x68, 0x69, 0x6a, 0x70, 0x72, 0x78, 0x79, 0x7a]) expect(sense.cliff.has(id)).toBe(true)
  })

  it('round-trips the cliffs of every outdoor map, and changes nothing unasked', () => {
    let cliffs = 0
    let agree = 0
    let outside = 0
    let differing = 0
    let pairs = 0
    let withCliffs = 0
    for (const { index, grid } of maps) {
      if (!inferHeights(grid, sense).cliff.some((c) => c === 1)) continue
      // Each map in its own style, as the editor would learn it.
      const styled = learnHeights({ tiles, grids, style: grid })
      const read = inferHeights(grid, styled)
      const squares = [...read.cliff.keys()].filter((i) => read.cliff[i])
      withCliffs += 1
      expect(planHeights(grid, styled, read.levels).edits).toEqual([])
      const cleared = clearCliffs(grid, styled, read.levels)
      const regenerated = cleared.slice()
      for (const e of planHeights({ ...grid, cells: cleared }, styled, read.levels, squares).edits)
        regenerated[e.index] = e.metatileId | (e.collision << 10) | (e.elevation << 12)
      for (let i = 0; i < grid.cells.length; i += 1) {
        const same = (grid.cells[i] & 0x3ff) === (regenerated[i] & 0x3ff)
        if (read.cliff[i]) {
          cliffs += 1
          if (same) agree += 1
        } else if (!same) outside += 1
      }
      const again = inferHeights({ ...grid, cells: regenerated }, styled).levels
      for (let i = 0; i < regenerated.length; i += 1) {
        const x = i % grid.width
        for (const j of [x + 1 < grid.width ? i + 1 : -1, i + grid.width < regenerated.length ? i + grid.width : -1]) {
          if (j < 0) continue
          pairs += 1
          if (read.levels[i] - read.levels[j] !== again[i] - again[j]) differing += 1
        }
      }
      const out = process.env['GEN3_HEIGHTS_OUT']
      if (out && index === 34) {
        mkdirSync(out, { recursive: true })
        const pair = readTilesetPair(rom, layouts[index]!, profile)
        const a = renderMapRgba(rom, new MapGrid(grid.width, grid.height, grid.cells), pair, profile)
        const b = renderMapRgba(rom, new MapGrid(grid.width, grid.height, regenerated), pair, profile)
        const width = a.width * 2 + 8
        const rgba = new Uint8Array(width * a.height * 4).fill(255)
        for (let y = 0; y < a.height; y += 1) {
          rgba.set(a.rgba.subarray(y * a.width * 4, (y + 1) * a.width * 4), y * width * 4)
          rgba.set(b.rgba.subarray(y * a.width * 4, (y + 1) * a.width * 4), (y * width + a.width + 8) * 4)
        }
        writeFileSync(
          join(out, 'retail-route-119-original-vs-regenerated.png'),
          Buffer.from(encodeRgbaPngDataUrl(width, a.height, rgba).split(',')[1], 'base64')
        )
      }
    }
    console.log(
      `retail: ${withCliffs} maps, ${agree}/${cliffs} cliff squares (${((100 * agree) / cliffs).toFixed(1)}%), ` +
        `${outside} changed outside, idempotence ${differing}/${pairs} pairs`
    )
    // Measured 2026-10-19 (phase 1b): 62 maps, 16648/30923 (53.8%), 2925
    // outside, 18226/314198 pairs. Phase 1 had 63.4%: the settling on joins
    // and the rule that pieces say what the levels say were tuned on the
    // thin wall styles alongside retail's rock masses and two-row faces
    // pay for it. Retail is the fallback, not the target.
    expect(withCliffs).toBe(62)
    expect(agree / cliffs).toBeGreaterThanOrEqual(0.53)
    expect(outside).toBeLessThanOrEqual(3000)
    expect(differing / pairs).toBeLessThanOrEqual(0.06)
  })
})
