import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { decodeMapCell, MapGrid } from './map-grid'
import { readTilesetPair, renderMapRgba } from './map-image'
import { composeMetatileRgba, METATILE_PIXELS, type MetatileCapacities } from './metatile-image'
import {
  decodeMetatileAttributes,
  decodeTilemapEntry,
  readMetatile,
  TILES_PER_METATILE,
  type Metatile,
  type TilemapEntry,
  type TilesetGraphics
} from './tileset'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { readMapIndex } from './map-index'
import { readMapGrid } from './map-grid'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Draws the way the renderer does: from serialised metatile words and decoded
 * graphics, with no ROM in reach.
 *
 * The canvas rebuilds metatiles from a base64 payload rather than reading them
 * out of the ROM. If that path and the ROM-side renderer ever disagree, the app
 * shows something different from what every test asserts, so they are compared
 * directly here.
 */
function renderFromWire(
  grid: MapGrid,
  primary: TilesetGraphics | null,
  secondary: TilesetGraphics | null,
  primaryWords: Uint16Array,
  secondaryWords: Uint16Array,
  metatilesInPrimary: number,
  capacities: MetatileCapacities
): Uint8Array {
  const width = grid.width * METATILE_PIXELS
  const rgba = new Uint8Array(width * grid.height * METATILE_PIXELS * 4)

  const metatileFor = (id: number): Metatile | null => {
    const isPrimary = id < metatilesInPrimary
    const words = isPrimary ? primaryWords : secondaryWords
    const local = isPrimary ? id : id - metatilesInPrimary
    const base = local * TILES_PER_METATILE
    if (base + TILES_PER_METATILE > words.length) return null

    const entries: TilemapEntry[] = []
    for (let slot = 0; slot < TILES_PER_METATILE; slot += 1) {
      entries.push(decodeTilemapEntry(words[base + slot]))
    }
    return { index: local, entries, attributes: decodeMetatileAttributes(0) }
  }

  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      const metatile = metatileFor(decodeMapCell(grid.raw(x, y) ?? 0).metatileId)
      if (!metatile) continue
      composeMetatileRgba(
        metatile,
        { primary, secondary },
        capacities,
        rgba,
        x * METATILE_PIXELS,
        y * METATILE_PIXELS,
        width
      )
    }
  }

  return rgba
}

/** Serialises a tileset's metatiles the way the IPC payload does. */
function metatileWords(rom: RomImage, graphics: TilesetGraphics | null): Uint16Array {
  if (!graphics) return new Uint16Array(0)

  const words = new Uint16Array(graphics.metatileCount * TILES_PER_METATILE)
  for (let index = 0; index < graphics.metatileCount; index += 1) {
    const metatile = readMetatile(rom, graphics, index)
    if (!metatile) continue
    metatile.entries.forEach((entry, slot) => {
      words[index * TILES_PER_METATILE + slot] = entry.raw
    })
  }
  return words
}

describe.skipIf(!romPath)('wire payload equivalence', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('renders Littleroot identically from serialised metatiles and from the ROM', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const descriptor = index.get({ group: 0, number: 9 })!
    const layout = layoutForMap(table, descriptor.header)!
    const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)
    const grid = readMapGrid(rom, layout).grid!

    const fromRom = renderMapRgba(rom, grid, pair, EMERALD_US_MAP_PROFILE)
    const fromWire = renderFromWire(
      grid,
      pair.primary,
      pair.secondary,
      metatileWords(rom, pair.primary),
      metatileWords(rom, pair.secondary),
      EMERALD_US_MAP_PROFILE.tileset.metatilesInPrimary,
      EMERALD_US_MAP_PROFILE.tileset
    )

    // Real pixels, not an empty buffer: a match between two blank images
    // would prove nothing.
    const colors = new Set<number>()
    for (let index = 0; index < fromRom.rgba.length; index += 4) {
      colors.add(
        (fromRom.rgba[index] << 16) | (fromRom.rgba[index + 1] << 8) | fromRom.rgba[index + 2]
      )
    }
    expect(colors.size).toBeGreaterThan(20)

    expect(fromWire.byteLength).toBe(fromRom.rgba.byteLength)
    expect(Buffer.from(fromWire).equals(Buffer.from(fromRom.rgba))).toBe(true)
  })
})
