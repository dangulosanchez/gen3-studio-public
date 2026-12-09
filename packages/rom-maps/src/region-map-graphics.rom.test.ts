import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readRegionMap, sectionIdAt } from './region-map-graphics'
import { readRegionMapSections } from './region-map'

/**
 * Region map verification against a real cartridge image, opt-in via
 * GEN3_EMERALD_ROM like the rest of the ROM suite.
 *
 * This is the fixture that verifies the claims in
 * docs/research/emerald-region-map.md.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('Emerald US region map against a local ROM', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('decompresses the background exactly as the research records it', () => {
    const { graphics, issues } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)

    expect(issues).toEqual([])
    expect(graphics).not.toBeNull()
    expect(graphics!.tileCount).toBe(233)
    expect(graphics!.tiles.byteLength).toBe(233 * 64)
    expect(graphics!.tilemap.byteLength).toBe(64 * 64)
    expect(graphics!.palette.byteLength).toBe(0x40)
  })

  it('uses every tile and no tilemap entry names one that does not exist', () => {
    const { graphics } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)
    const used = new Set(graphics!.tilemap)

    expect(Math.max(...graphics!.tilemap)).toBe(232)
    expect(used.size).toBe(233)
  })

  it('keeps every pixel inside the palette window loaded at bank 7', () => {
    const { graphics } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)
    const colorCount = graphics!.palette.byteLength / 2

    for (const pixel of graphics!.tiles) {
      expect(pixel).toBeGreaterThanOrEqual(graphics!.paletteBaseIndex)
      expect(pixel).toBeLessThan(graphics!.paletteBaseIndex + colorCount)
    }
    expect(graphics!.paletteBaseIndex).toBe(112)
  })

  it('reads the MAPSEC grid the cursor code reads', () => {
    const { layout } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)

    expect(layout).toMatchObject({ width: 28, height: 15, cursorOffsetX: 1, cursorOffsetY: 2 })
    // Spot values observed in the matching build: the top-left cell is empty,
    // Route 115 territory begins beside it, and Littleroot sits at (4, 11) —
    // matching gRegionMapEntries[MAPSEC_LITTLEROOT_TOWN].
    expect(sectionIdAt(layout!, 0, 0)).toBe(0xd5)
    expect(sectionIdAt(layout!, 1, 0)).toBe(29)
    expect(sectionIdAt(layout!, 3, 0)).toBe(4)
    expect(sectionIdAt(layout!, 4, 11)).toBe(0)
  })

  it('names a real section for every occupied cell', () => {
    const { layout } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)
    const table = readRegionMapSections(rom, EMERALD_US_MAP_PROFILE)
    const occupied: number[] = []

    for (const id of layout!.grid) {
      if (id >= table.sections.length) continue
      occupied.push(id)
      expect(table.sections[id], `MAPSEC ${id}`).not.toBeNull()
    }

    // Surveyed from the matching build: 158 occupied cells over 54 sections.
    expect(occupied).toHaveLength(158)
    expect(new Set(occupied).size).toBe(54)
  })

  it('mostly agrees with the declared section bounds, with four known strays', () => {
    // Vanilla data is not perfectly self-consistent: four occupied cells sit
    // outside their section's declared x/y/width/height. The viewer draws the
    // grid from the layout, not the bounds, so these are informative only.
    const { layout } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)
    const table = readRegionMapSections(rom, EMERALD_US_MAP_PROFILE)
    let strays = 0

    for (let y = 0; y < layout!.height; y += 1) {
      for (let x = 0; x < layout!.width; x += 1) {
        const id = layout!.grid[y * layout!.width + x]
        const section = table.sections[id]
        if (!section) continue
        const inside =
          x >= section.x &&
          x < section.x + section.width &&
          y >= section.y &&
          y < section.y + section.height
        if (!inside) strays += 1
      }
    }

    expect(strays).toBe(4)
  })
})
