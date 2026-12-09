import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet, ChangeSetBuilder } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { OBJECT_EVENT_FIELDS, prepareEventWrites, WARP_EVENT_FIELDS } from './event-write'
import { readMapEvents } from './events'
import { readMapIndex, type MapDescriptor } from './map-index'

const romPath = process.env['GEN3_EMERALD_ROM']

/** Moves a real NPC and a real warp, then reads them back out of the result. */
describe.skipIf(!romPath)('editing a real event', () => {
  let rom: RomImage
  let littleroot: MapDescriptor

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    littleroot = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 9 })!
  })

  function edit(offset: number, changes: { key: string; value: number }[]): RomImage {
    const prepared = prepareEventWrites(
      rom,
      offset,
      changes.map(({ key, value }) => ({
        field: [...OBJECT_EVENT_FIELDS, ...WARP_EVENT_FIELDS].find(
          (candidate) => candidate.key === key
        )!,
        value
      }))
    )
    const builder = new ChangeSetBuilder(rom, 'Event edit test')
    for (const write of prepared) builder.patch(write.offset, write.bytes, write.reason)
    return applyChangeSet(rom, builder.build())
  }

  it('moves an object and leaves its other fields alone', () => {
    const before = readMapEvents(rom, littleroot.header).objects[0]
    const after = readMapEvents(
      edit(before.recordOffset, [
        { key: 'x', value: 4 },
        { key: 'y', value: 6 }
      ]),
      littleroot.header
    ).objects[0]

    expect([after.x, after.y]).toEqual([4, 6])
    expect(after.localId).toBe(before.localId)
    expect(after.graphicsId).toBe(before.graphicsId)
    expect(after.elevation).toBe(before.elevation)
    expect(after.movementType).toBe(before.movementType)
    expect(after.flagId).toBe(before.flagId)
    // The script pointer is not an editable field, so it must be untouched.
    expect(after.script).toBe(before.script)
  })

  it('edits one movement range nibble without disturbing the other', () => {
    const before = readMapEvents(rom, littleroot.header).objects[0]
    const after = readMapEvents(
      edit(before.recordOffset, [{ key: 'movementRangeX', value: 5 }]),
      littleroot.header
    ).objects[0]

    expect(after.movementRangeX).toBe(5)
    expect(after.movementRangeY).toBe(before.movementRangeY)
  })

  it('repoints a warp to another map', () => {
    const before = readMapEvents(rom, littleroot.header).warps[0]
    const after = readMapEvents(
      edit(before.recordOffset, [
        { key: 'destinationGroup', value: 0 },
        { key: 'destinationNumber', value: 16 },
        { key: 'destinationWarpId', value: 0 }
      ]),
      littleroot.header
    ).warps[0]

    expect(after.destination).toEqual({ group: 0, number: 16 })
    expect(after.destinationWarpId).toBe(0)
    expect([after.x, after.y]).toEqual([before.x, before.y])
  })

  it('changes only the bytes of the fields it was given', () => {
    const before = readMapEvents(rom, littleroot.header).objects[0]
    const painted = edit(before.recordOffset, [{ key: 'elevation', value: 1 }])

    const source = rom.exportBytes()
    const result = painted.exportBytes()
    let differing = 0
    for (let index = 0; index < source.length; index += 1) {
      if (source[index] !== result[index]) differing += 1
    }

    // Elevation is a single byte.
    expect(differing).toBe(1)
  })

  it('never mutates the ROM it was given', () => {
    const digest = createHash('sha1').update(rom.exportBytes()).digest('hex')
    const target = readMapEvents(rom, littleroot.header).objects[1]
    edit(target.recordOffset, [{ key: 'graphicsId', value: 12 }])

    expect(createHash('sha1').update(rom.exportBytes()).digest('hex')).toBe(digest)
  })

  it('leaves every other event on the map untouched', () => {
    const before = readMapEvents(rom, littleroot.header)
    const after = readMapEvents(
      edit(before.objects[0].recordOffset, [{ key: 'x', value: 9 }]),
      littleroot.header
    )

    for (let index = 1; index < before.objects.length; index += 1) {
      expect([...after.objects[index].raw]).toEqual([...before.objects[index].raw])
    }
    for (let index = 0; index < before.warps.length; index += 1) {
      expect([...after.warps[index].raw]).toEqual([...before.warps[index].raw])
    }
  })
})
