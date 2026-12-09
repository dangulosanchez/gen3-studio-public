import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet, ChangeSetBuilder, StaleRomError } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { decodeMapCell, readMapGrid } from './map-grid'
import { readMapIndex } from './map-index'
import { layoutForMap, readMapLayoutTable, type MapLayout } from './map-layout'
import { cellWriteBytes, prepareMapCellWrites } from './map-write'

/**
 * The first write, end to end.
 *
 * Paints a cell, applies the ChangeSet, and reads the grid back out of the
 * result. Also checks the bytes nobody asked to change did not, which is the
 * property that makes a ROM editor trustworthy.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('painting a real map', () => {
  let rom: RomImage
  let layout: MapLayout

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    layout = layoutForMap(table, index.get({ group: 0, number: 9 })!.header)!
  })

  function paint(edits: { x: number; y: number; metatileId: number }[]): RomImage {
    const writes = prepareMapCellWrites(rom, layout, edits, 1024)
    const builder = new ChangeSetBuilder(rom, 'Paint test')
    for (const write of writes) builder.patch(write.offset, cellWriteBytes(write), write.reason)
    return applyChangeSet(rom, builder.build())
  }

  it('changes the painted cell and leaves the rest of the ROM alone', () => {
    const before = readMapGrid(rom, layout).grid!
    const painted = paint([{ x: 5, y: 5, metatileId: 1 }])
    const after = readMapGrid(painted, layout).grid!

    expect(after.get(5, 5)?.metatileId).toBe(1)

    // Exactly two bytes differ across the whole 16 MiB image.
    const source = rom.exportBytes()
    const result = painted.exportBytes()
    let differing = 0
    for (let index = 0; index < source.length; index += 1) {
      if (source[index] !== result[index]) differing += 1
    }
    expect(differing).toBe(2)

    // And every other cell of the map is untouched.
    for (let index = 0; index < before.cells.length; index += 1) {
      if (index === 5 * before.width + 5) continue
      expect(after.cells[index]).toBe(before.cells[index])
    }
  })

  it('keeps collision and elevation while repainting the art', () => {
    const original = readMapGrid(rom, layout).grid!.get(0, 0)!
    const after = readMapGrid(paint([{ x: 0, y: 0, metatileId: 7 }]), layout).grid!.get(0, 0)!

    expect(after.metatileId).toBe(7)
    expect(after.collision).toBe(original.collision)
    expect(after.elevation).toBe(original.elevation)
  })

  it('never mutates the ROM it was given', () => {
    const digest = createHash('sha1').update(rom.exportBytes()).digest('hex')
    paint([{ x: 1, y: 1, metatileId: 3 }])

    expect(createHash('sha1').update(rom.exportBytes()).digest('hex')).toBe(digest)
  })

  it('refuses a stale ChangeSet, so a second edit cannot clobber the first', () => {
    const writes = prepareMapCellWrites(rom, layout, [{ x: 2, y: 2, metatileId: 4 }], 1024)
    const builder = new ChangeSetBuilder(rom, 'Paint test')
    for (const write of writes) builder.patch(write.offset, cellWriteBytes(write), write.reason)
    const changeSet = builder.build()

    // Someone else painted the same cell first.
    const moved = paint([{ x: 2, y: 2, metatileId: 9 }])

    expect(() => applyChangeSet(moved, changeSet)).toThrow(StaleRomError)
  })

  it('paints a whole stroke as one change', () => {
    const edits = Array.from({ length: 12 }, (_, step) => ({
      x: 3 + step,
      y: 7,
      metatileId: 2
    }))
    const after = readMapGrid(paint(edits), layout).grid!

    for (const edit of edits) {
      expect(decodeMapCell(after.raw(edit.x, edit.y)!).metatileId).toBe(2)
    }
  })
})
