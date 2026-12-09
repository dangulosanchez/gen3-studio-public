import { writeFileSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { composeTilemap8bppRgba } from '@gen3/gba-graphics/tiles'
import { encodeRgbaPngDataUrl } from '@gen3/gba-graphics'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readRegionMap } from './region-map-graphics'

/**
 * Composes the region map background from a real image, proving the whole
 * pipeline — anchor resolution, LZ77, 8bpp composition, the palette window —
 * produces a picture rather than noise. Opt-in via GEN3_EMERALD_ROM.
 *
 * Set GEN3_REGION_MAP_PNG to a path to also write the composed image out for
 * eyeballing; the assertion itself needs no file.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('Emerald US region map composition', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('composes an image with real colour variety inside the visible screen', () => {
    const { graphics } = readRegionMap(rom, EMERALD_US_MAP_PROFILE)
    const width = graphics!.tilemapWidth * 8
    const rgba = composeTilemap8bppRgba(
      graphics!.tiles,
      graphics!.tilemap,
      graphics!.tilemapWidth,
      graphics!.tilemapHeight,
      graphics!.palette,
      graphics!.paletteBaseIndex
    )

    // Every pixel of the visible 30×20-tile screen is inside the loaded
    // palette window, so the composition must leave none transparent.
    const colors = new Set<number>()
    for (let y = 0; y < 20 * 8; y += 1) {
      for (let x = 0; x < 30 * 8; x += 1) {
        const at = (y * width + x) * 4
        expect(rgba[at + 3], `pixel ${x},${y}`).toBe(255)
        colors.add((rgba[at] << 16) | (rgba[at + 1] << 8) | rgba[at + 2])
      }
    }
    expect(colors.size).toBeGreaterThan(15)

    const pngPath = process.env['GEN3_REGION_MAP_PNG']
    if (pngPath) {
      const dataUrl = encodeRgbaPngDataUrl(width, graphics!.tilemapHeight * 8, rgba)
      writeFileSync(pngPath, Buffer.from(dataUrl.split(',')[1], 'base64'))
    }
  })
})
