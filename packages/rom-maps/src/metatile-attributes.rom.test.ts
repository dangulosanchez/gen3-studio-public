import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { layoutForMap, readMapLayoutTable, type MapLayoutTable } from './map-layout'
import { readMapGrid } from './map-grid'
import { decodeMapCell } from './map-grid'
import { readTilesetPair } from './map-image'
import { metatileBehaviorName } from './metatile-behavior'
import { readMetatile, type TilesetGraphics } from './tileset'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Metatile attributes, read out of a real ROM.
 *
 * The tile viewer's whole claim is that it can tell you what a block *does*.
 * That rests on the attribute table being a separate array of one word per
 * metatile, read at the right stride — an off-by-one here would label every
 * block with its neighbour's behavior and look entirely plausible.
 */
describe.skipIf(!romPath)('reading metatile attributes', () => {
  let rom: RomImage
  let layouts: MapLayoutTable

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
  })

  /** Every metatile of a map's two tilesets, in the map's own id space. */
  function blocksOf(
    group: number,
    number: number
  ): {
    readonly behaviors: Map<number, number>
    readonly primary: TilesetGraphics | null
  } {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get({ group, number })!
    const layout = layoutForMap(layouts, descriptor.header)!
    const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)
    const behaviors = new Map<number, number>()

    for (const [graphics, base] of [
      [pair.primary, 0],
      [pair.secondary, EMERALD_US_MAP_PROFILE.tileset.metatilesInPrimary]
    ] as const) {
      if (!graphics) continue
      for (let local = 0; local < graphics.metatileCount; local += 1) {
        const metatile = readMetatile(rom, graphics, local)
        if (metatile) behaviors.set(base + local, metatile.attributes.behavior)
      }
    }

    return { behaviors, primary: pair.primary }
  }

  it('finds tall grass in Route 101, and finds it on the ground', () => {
    // Route 101 is the first patch of grass in the game. If the attribute table
    // is read correctly, some metatile there carries MB_TALL_GRASS, and the map
    // grid actually places it.
    const route101 = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 16 })!
    const layout = layoutForMap(layouts, route101.header)!
    const grid = readMapGrid(rom, layout).grid!
    const { behaviors } = blocksOf(0, 16)

    const grassBlocks = [...behaviors].filter(([, behavior]) => behavior === 0x02)
    expect(grassBlocks.length).toBeGreaterThan(0)

    const grassIds = new Set(grassBlocks.map(([id]) => id))
    let placed = 0
    for (const cell of grid.cells) {
      if (grassIds.has(decodeMapCell(cell).metatileId)) placed += 1
    }

    expect(placed).toBeGreaterThan(0)
  })

  it('reads a water behavior on a surfable route', () => {
    // Route 103's south half is open water.
    const { behaviors } = blocksOf(0, 18)
    const water = [...behaviors.values()].filter(
      (behavior) => metatileBehaviorName(behavior) === 'MB_OCEAN_WATER'
    )

    expect(water.length).toBeGreaterThan(0)
  })

  it('keeps every behavior inside the range Emerald defines', () => {
    // A misaligned read would scatter values across the whole byte range and
    // land far outside the 240 defined behaviors.
    const { behaviors } = blocksOf(0, 16)
    const named = [...behaviors.values()].filter(
      (behavior) => metatileBehaviorName(behavior) !== ''
    )

    expect(named.length).toBe(behaviors.size)
  })

  it('does not give every metatile the same behavior', () => {
    // Reading the wrong array — the metatile entries, say — would produce
    // something, and a constant or near-constant result is how that shows.
    const { behaviors } = blocksOf(0, 16)
    const distinct = new Set(behaviors.values())

    expect(distinct.size).toBeGreaterThan(3)
    expect(distinct.has(0x00)).toBe(true)
  })

  it('reads the layer type from the high nibble, not the behavior byte', () => {
    const { primary } = blocksOf(0, 16)
    const layerTypes = new Set<number>()
    for (let local = 0; local < primary!.metatileCount; local += 1) {
      const metatile = readMetatile(rom, primary!, local)
      if (metatile) layerTypes.add(metatile.attributes.layerType)
    }

    // Emerald documents three: normal, covered, split.
    for (const layerType of layerTypes) expect(layerType).toBeLessThanOrEqual(2)
    expect(layerTypes.size).toBeGreaterThan(1)
  })
})
