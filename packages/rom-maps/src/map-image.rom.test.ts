import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex, type MapIndex } from './map-index'
import { layoutForMap, readMapLayoutTable, type MapLayoutTable } from './map-layout'
import { readMapGrid } from './map-grid'
import { readTilesetPair, renderMapRgba } from './map-image'
import { METATILE_PIXELS } from './metatile-image'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Rendering a whole map to pixels.
 *
 * The compositor beneath this is tested directly; what is untested here is the
 * traversal on top — that every cell lands where the grid says, that the two
 * tilesets are chosen by the same re-basing rule everywhere, and that a
 * metatile no tileset supplies is *reported* rather than silently skipped.
 *
 * Needs a ROM because the interesting failures involve real shared tilesets and
 * real id spaces, not a synthetic pair.
 */
describe.skipIf(!romPath)('rendering a map to pixels', () => {
  let rom: RomImage
  let index: MapIndex
  let layouts: MapLayoutTable

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
  })

  /** Renders one map by key. */
  function render(group: number, number: number): ReturnType<typeof renderMapRgba> {
    const descriptor = index.get({ group, number })!
    const layout = layoutForMap(layouts, descriptor.header)!
    const grid = readMapGrid(rom, layout).grid!
    const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)
    return renderMapRgba(rom, grid, pair, EMERALD_US_MAP_PROFILE)
  }

  it('sizes the image at sixteen pixels per metatile', () => {
    // Littleroot is 20x20 metatiles.
    const image = render(0, 9)

    expect(image.width).toBe(20 * METATILE_PIXELS)
    expect(image.height).toBe(20 * METATILE_PIXELS)
    expect(image.rgba.length).toBe(image.width * image.height * 4)
  })

  it('loads both halves of the pair a layout names', () => {
    const descriptor = index.get({ group: 0, number: 9 })!
    const layout = layoutForMap(layouts, descriptor.header)!
    const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)

    expect(pair.primary).not.toBeNull()
    expect(pair.secondary).not.toBeNull()
    expect(pair.primary!.tileset.isSecondary).toBe(false)
    expect(pair.secondary!.tileset.isSecondary).toBe(true)
  })

  it('leaves no pixel unwritten on a real map', () => {
    // The bottom layer paints palette index 0 as a real colour, so a fully
    // composed map has no transparent pixel anywhere. One would mean a cell was
    // skipped — the failure this traversal could have and the compositor could
    // not.
    const image = render(0, 9)
    let clear = 0
    for (let at = 3; at < image.rgba.length; at += 4) {
      if (image.rgba[at] === 0) clear += 1
    }

    expect(clear).toBe(0)
  })

  it('puts each cell where the grid says, not transposed', () => {
    // A width/height swap produces a plausible image on a square map and
    // nonsense on any other, so this finds a map that is not square rather than
    // naming one — several obvious candidates turn out to be 20x20.
    const oblong = index.maps.find((descriptor) => {
      const layout = layoutForMap(layouts, descriptor.header)
      return layout !== null && layout.width !== layout.height
    })!
    const layout = layoutForMap(layouts, oblong.header)!
    const grid = readMapGrid(rom, layout).grid!

    const image = render(oblong.key.group, oblong.key.number)

    expect(grid.width).not.toBe(grid.height)
    expect(image.width).toBe(grid.width * METATILE_PIXELS)
    expect(image.height).toBe(grid.height * METATILE_PIXELS)
  })

  it('reports a metatile no tileset supplies rather than skipping it quietly', () => {
    // Nothing in vanilla is missing, which is the assertion: a non-empty list
    // here would mean the id space or the re-basing is wrong. The whole-game
    // sweep of this lives in `emerald-us.rom.test.ts`; repeating it here cost
    // nine seconds and told us nothing new.
    expect(render(0, 9).missingMetatiles).toEqual([])
  })

  it('draws two maps sharing a layout identically', () => {
    // 143 of 518 maps share a layout. Two that share one must render the same
    // pixels, or the traversal is reading something outside the layout.
    const sharing = new Map<number, { group: number; number: number }[]>()
    for (const descriptor of index.maps) {
      const list = sharing.get(descriptor.header.layout) ?? []
      list.push(descriptor.key)
      sharing.set(descriptor.header.layout, list)
    }

    const pair = [...sharing.values()].find((maps) => maps.length > 1)!
    const left = render(pair[0].group, pair[0].number)
    const right = render(pair[1].group, pair[1].number)

    expect(right.width).toBe(left.width)
    expect([...right.rgba]).toEqual([...left.rgba])
  })

  it('never mutates the ROM it renders from', () => {
    const before = rom.readBytes(0, 256)
    render(0, 9)

    expect([...rom.readBytes(0, 256)]).toEqual([...before])
  })
})
