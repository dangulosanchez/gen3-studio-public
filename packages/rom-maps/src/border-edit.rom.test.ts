import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet, ChangeSetBuilder } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { layoutForMap, readMapLayoutTable, type MapLayout } from './map-layout'
import { decodeMapCell, readMapBorder, readMapGrid } from './map-grid'
import { cellWriteBytes, prepareCellWrites, type CellGridTarget } from './map-write'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Writing a map's border block.
 *
 * The border is the same 16-bit cells as the map itself at a different pointer,
 * which is exactly why it is worth a test: the two grids are written by the same
 * code, and a target that resolved to the wrong pointer would paint the map
 * while claiming to paint its surround.
 */
describe.skipIf(!romPath)('editing a map border', () => {
  let rom: RomImage
  let layout: MapLayout

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    layout = layoutForMap(layouts, index.get({ group: 0, number: 9 })!.header)!
  })

  function borderTarget(): CellGridTarget {
    return {
      pointer: layout.border,
      width: EMERALD_US_MAP_PROFILE.border.width,
      height: EMERALD_US_MAP_PROFILE.border.height
    }
  }

  function apply(
    target: CellGridTarget,
    edits: { x: number; y: number; metatileId: number }[]
  ): RomImage {
    const writes = prepareCellWrites(rom, target, edits, 1024)
    const builder = new ChangeSetBuilder(rom, 'Border test')
    for (const write of writes) builder.patch(write.offset, cellWriteBytes(write), write.reason)
    return applyChangeSet(rom, builder.build())
  }

  it('writes into the border and reads it back', () => {
    const painted = apply(borderTarget(), [{ x: 1, y: 1, metatileId: 0x123 }])
    const after = readMapBorder(painted, layout, EMERALD_US_MAP_PROFILE).grid!

    expect(after.get(1, 1)?.metatileId).toBe(0x123)
  })

  it('leaves the map grid completely alone', () => {
    // The pointers are different but adjacent in spirit; writing the border
    // must not stray into the map's own cells.
    const before = readMapGrid(rom, layout).grid!
    const painted = apply(borderTarget(), [{ x: 0, y: 0, metatileId: 0x0ff }])
    const after = readMapGrid(painted, layout).grid!

    expect([...after.cells]).toEqual([...before.cells])
  })

  it('keeps collision and elevation like any other cell', () => {
    const before = readMapBorder(rom, layout, EMERALD_US_MAP_PROFILE).grid!.get(0, 1)!
    const painted = apply(borderTarget(), [{ x: 0, y: 1, metatileId: 0x201 }])
    const after = readMapBorder(painted, layout, EMERALD_US_MAP_PROFILE).grid!.get(0, 1)!

    expect(after.metatileId).toBe(0x201)
    expect(after.collision).toBe(before.collision)
    expect(after.elevation).toBe(before.elevation)
  })

  it('writes two bytes per border cell', () => {
    const writes = prepareCellWrites(
      rom,
      borderTarget(),
      [
        { x: 0, y: 0, metatileId: 0x011 },
        { x: 1, y: 1, metatileId: 0x022 }
      ],
      1024
    )

    expect(writes).toHaveLength(2)
    for (const write of writes) expect(cellWriteBytes(write)).toHaveLength(2)
  })

  it('refuses a cell outside the 2x2 block', () => {
    expect(() =>
      prepareCellWrites(rom, borderTarget(), [{ x: 2, y: 0, metatileId: 1 }], 1024)
    ).toThrow()
  })

  it('reads as a 2x2 block on every map in the game', () => {
    // The profile claims 2x2 for Emerald. If any map disagreed, a border editor
    // sized from the profile would write off the end of it.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    let checked = 0

    for (const descriptor of index.maps) {
      const each = layoutForMap(layouts, descriptor.header)
      if (!each) continue
      const grid = readMapBorder(rom, each, EMERALD_US_MAP_PROFILE).grid
      if (!grid) continue

      expect([grid.width, grid.height]).toEqual([2, 2])
      checked += 1
    }

    expect(checked).toBe(518)
  })

  it('never mutates the ROM it was given', () => {
    const border = readMapBorder(rom, layout, EMERALD_US_MAP_PROFILE).grid!
    const before = decodeMapCell(border.cells[0])

    apply(borderTarget(), [{ x: 0, y: 0, metatileId: 0x3ff }])

    expect(
      decodeMapCell(readMapBorder(rom, layout, EMERALD_US_MAP_PROFILE).grid!.cells[0])
    ).toEqual(before)
  })
})
