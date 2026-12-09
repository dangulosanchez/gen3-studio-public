import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readRegionMap, sectionIdAt } from './region-map-graphics'
import {
  buildSyntheticEmeraldRom,
  syntheticRegionColor,
  syntheticRegionPixel,
  syntheticSectionLayoutId
} from './synthetic-rom.fixture'

describe('readRegionMap', () => {
  it('decompresses the background graphics the profile describes', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const result = readRegionMap(rom, EMERALD_US_MAP_PROFILE)

    expect(result.issues).toEqual([])
    expect(result.graphics).not.toBeNull()
    expect(result.graphics?.tileCount).toBe(233)
    expect(result.graphics?.tilemapWidth).toBe(64)
    expect(result.graphics?.tilemapHeight).toBe(64)
    expect(result.graphics?.tilemap).toHaveLength(64 * 64)
    expect(result.graphics?.paletteBaseIndex).toBe(112)

    // Tile 5 is solid, and the tilemap names each row's tile by its index.
    expect(result.graphics?.tiles[5 * 64]).toBe(syntheticRegionPixel(5))
    expect(result.graphics?.tilemap[7 * 64]).toBe(7)

    const palette = result.graphics!.palette
    expect(palette).toHaveLength(0x40)
    expect(palette[3 * 2] | (palette[3 * 2 + 1] << 8)).toBe(syntheticRegionColor(3))
  })

  it('reads the semantic MAPSEC grid with its cursor offsets', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const { layout } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)

    expect(layout).not.toBeNull()
    expect(layout).toMatchObject({ width: 28, height: 15, cursorOffsetX: 1, cursorOffsetY: 2 })
    expect(sectionIdAt(layout!, 4, 0)).toBe(0xd5)
    expect(sectionIdAt(layout!, 4, 11)).toBe(syntheticSectionLayoutId(4, 11))
  })

  it('answers null outside the semantic grid rather than clamping', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const { layout } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)

    expect(sectionIdAt(layout!, -1, 0)).toBeNull()
    expect(sectionIdAt(layout!, 28, 0)).toBeNull()
    expect(sectionIdAt(layout!, 0, 15)).toBeNull()
  })

  it('keeps the grid when the graphics are corrupt, because they are independent', () => {
    const { bytes, space } = buildSyntheticEmeraldRom()
    // Destroy the LZ77 header of the tile graphics only.
    bytes[space.toOffset(EMERALD_US_MAP_PROFILE.roots.regionMapTiles.baselineAddress)] = 0xff
    const result = readRegionMap(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(result.graphics).toBeNull()
    expect(result.layout).not.toBeNull()
    expect(result.issues.some((issue) => issue.root === 'sRegionMapBg_GfxLZ')).toBe(true)
  })

  it('reports rather than throws when the ROM is too small to hold anything', () => {
    const result = readRegionMap(RomImage.from(new Uint8Array(1024)), EMERALD_US_MAP_PROFILE)

    expect(result.graphics).toBeNull()
    expect(result.layout).toBeNull()
    expect(result.issues.length).toBeGreaterThan(0)
  })
})
