import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet, ChangeSetBuilder } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex, type MapDescriptor } from './map-index'
import {
  layoutForMap,
  layoutPointerAt,
  MapLayoutError,
  prepareLayoutAssignment,
  readMapLayoutTable
} from './map-layout'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Pointing a map at a different layout.
 *
 * A header names its layout twice: a one-based index into the layout table, and
 * the resolved pointer the engine loads. Writing either alone leaves a header
 * that contradicts itself — the game would follow the pointer while every tool
 * read the index — so the two are one operation, and these check they stay
 * consistent.
 */
describe.skipIf(!romPath)('assigning a map layout', () => {
  let rom: RomImage
  let littleroot: MapDescriptor

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    littleroot = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 9 })!
  })

  function assign(layoutId: number): RomImage {
    const { writes } = prepareLayoutAssignment(
      rom,
      EMERALD_US_MAP_PROFILE,
      littleroot.headerOffset,
      layoutId
    )
    const builder = new ChangeSetBuilder(rom, 'Layout assignment test')
    for (const write of writes) builder.patch(write.offset, write.bytes, write.reason)
    return applyChangeSet(rom, builder.build())
  }

  it('writes the id and the pointer together', () => {
    // Six bytes: a u32 pointer at +0x00 and a u16 id at +0x12.
    const { writes } = prepareLayoutAssignment(
      rom,
      EMERALD_US_MAP_PROFILE,
      littleroot.headerOffset,
      20
    )

    expect(writes).toHaveLength(2)
    expect(writes.reduce((total, write) => total + write.bytes.byteLength, 0)).toBe(6)
  })

  it('leaves the header naming a layout that resolves', () => {
    const applied = assign(20)
    const after = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 9 })!
    const layouts = readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE)

    expect(after.header.layoutId).toBe(20)
    expect(layoutForMap(layouts, after.header)).not.toBeNull()
  })

  it('keeps the pointer and the id agreeing with each other', () => {
    // The failure this whole operation exists to prevent.
    const applied = assign(20)
    const after = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 9 })!

    expect(after.header.layout).toBe(layoutPointerAt(applied, EMERALD_US_MAP_PROFILE, 20))
  })

  it('changes the map dimensions to the new layout', () => {
    const before = layoutForMap(readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE), littleroot.header)!
    const applied = assign(20)
    const after = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 9 })!
    const layout = layoutForMap(readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE), after.header)!

    // Littleroot is 20x20; layout 20 is some other size, which is the visible
    // consequence of the assignment.
    expect([layout.width, layout.height]).not.toEqual([before.width, before.height])
  })

  it('touches nothing else in the header', () => {
    const applied = assign(20)
    const after = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 9 })!

    expect(after.header.events).toBe(littleroot.header.events)
    expect(after.header.scripts).toBe(littleroot.header.scripts)
    expect(after.header.connections).toBe(littleroot.header.connections)
    expect(after.header.music).toBe(littleroot.header.music)
    expect(after.header.regionMapSectionId).toBe(littleroot.header.regionMapSectionId)
    expect(after.header.weather).toBe(littleroot.header.weather)
  })

  it('produces no write when the map already uses that layout', () => {
    const { writes } = prepareLayoutAssignment(
      rom,
      EMERALD_US_MAP_PROFILE,
      littleroot.headerOffset,
      littleroot.header.layoutId
    )

    expect(writes).toEqual([])
  })

  it('refuses a layout id outside the table', () => {
    for (const layoutId of [0, -1, 99_999]) {
      expect(
        () =>
          prepareLayoutAssignment(rom, EMERALD_US_MAP_PROFILE, littleroot.headerOffset, layoutId),
        `layout ${layoutId}`
      ).toThrow(MapLayoutError)
    }
  })

  it('resolves layout pointers one-based, matching the header', () => {
    // Off by one here silently assigns a neighbouring layout.
    const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const own = layoutPointerAt(rom, EMERALD_US_MAP_PROFILE, littleroot.header.layoutId)

    expect(own).toBe(littleroot.header.layout)
    expect(layouts.layouts[littleroot.header.layoutId - 1]).not.toBeNull()
  })
})
