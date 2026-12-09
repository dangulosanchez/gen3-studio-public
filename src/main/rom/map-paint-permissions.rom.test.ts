import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ChangeSetBuilder } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  cellWriteBytes,
  decodeMapCell,
  layoutForMap,
  planPaintPermissions,
  prepareMapCellWrites,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable
} from '@gen3/rom-maps'
import { createDocumentSession } from './document-sessions'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * A painted block and the permissions painted with it are one edit: one change
 * set, one history entry, so one undo puts back the block *and* how the square
 * walked. The stroke the map editor sends is exactly this — metatile, collision
 * and elevation in each cell edit — through `prepareCellWrites`.
 */
describe.skipIf(!romPath)('undoing a stroke that painted permissions', () => {
  it('restores the old block, collision and elevation in one step', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const profile = EMERALD_US_MAP_PROFILE
    const descriptor = readMapIndex(rom, profile).get({ group: 0, number: 9 })!
    const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)!
    const grid = readMapGrid(rom, layout).grid!
    // The first walkable square of the town, painted over with ocean.
    const at = [...grid.cells].findIndex((raw) => decodeMapCell(raw).collision === 0)
    const before = decodeMapCell(grid.cells[at])
    const [planned] = planPaintPermissions({
      width: grid.width,
      height: grid.height,
      cells: grid.cells,
      painted: [{ index: at, metatileId: 0x170 }],
      evidenceOf: () => ({ walk: 0.96, collision: 0, surf: true })
    })
    const edit = {
      x: at % grid.width,
      y: Math.floor(at / grid.width),
      metatileId: 0x170,
      collision: planned.collision,
      elevation: planned.elevation
    }
    expect(edit.elevation).toBe(1)
    expect(edit.elevation).not.toBe(before.elevation)

    const session = createDocumentSession(romPath!, rom.exportBytes())
    const builder = new ChangeSetBuilder(session.image, 'paint')
    for (const write of prepareMapCellWrites(session.image, layout, [edit], 0x400))
      builder.patch(write.offset, cellWriteBytes(write), write.reason)
    const changeSet = builder.build()
    session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(changeSet.id)

    const cell = (): ReturnType<typeof decodeMapCell> =>
      readMapGrid(session.image, layout).grid!.get(edit.x, edit.y)!
    expect(cell()).toEqual({ metatileId: 0x170, collision: 0, elevation: 1 })

    session.undo()
    expect(cell()).toEqual(before)
  })
})
