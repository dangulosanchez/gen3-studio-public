import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { measureLayoutTableExtent } from './table-extents'
import { readMapIndex } from './map-index'
import { locateRoot } from './map-index'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Measuring a table's real length from the ROM.
 *
 * The alternative — recording the length in a file beside the ROM — fails the
 * moment somebody sends a friend the `.gba` on its own, and it fails silently:
 * `layoutForMap` resolves by id, so a map whose id sits past the believed end
 * of the table reads back with no layout at all.
 */
describe.skipIf(!romPath)('measuring the layout table', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))

  it('measures untouched vanilla as exactly what the profile declares', () => {
    // A hack that has grown nothing must measure no differently, or every ROM
    // pays for the one that did.
    const measured = measureLayoutTableExtent(rom, EMERALD_US_MAP_PROFILE)

    expect(measured.entries).toBe(measured.declared)
    expect(measured.declared).toBe(441)
    expect(measured.issues).toEqual([])
  })

  it('follows a map that claims an id past the reference build', () => {
    // Forge the evidence a real detach leaves: point the last slot's successor
    // at a real layout and have one map claim it.
    const root = EMERALD_US_MAP_PROFILE.roots.mapLayouts
    const tableAt = locateRoot(rom, root).offset as number
    const declared = root.entryCount as number

    const bytes = new Uint8Array(rom.readBytes(0, rom.size))
    // Slot 441 (the 442nd) gets a copy of slot 0's pointer — any resolvable one.
    bytes.set(rom.readBytes(tableAt, 4), tableAt + declared * 4)

    const space = new GbaAddressSpace(rom.size)
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps[0]
    const headerAt = space.tryToOffset(descriptor.headerAddress) as number
    bytes[headerAt + 0x12] = (declared + 1) & 0xff
    bytes[headerAt + 0x13] = ((declared + 1) >> 8) & 0xff

    const measured = measureLayoutTableExtent(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(measured.entries).toBe(declared + 1)
    expect(measured.issues).toEqual([])
  })

  it('refuses to follow a claim whose slot holds nothing usable', () => {
    // A corrupt header claiming id 600 must not make the reader walk 159 slots
    // of whatever follows the table.
    const space = new GbaAddressSpace(rom.size)
    const bytes = new Uint8Array(rom.readBytes(0, rom.size))
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps[0]
    const headerAt = space.tryToOffset(descriptor.headerAddress) as number
    bytes[headerAt + 0x12] = 600 & 0xff
    bytes[headerAt + 0x13] = (600 >> 8) & 0xff

    const measured = measureLayoutTableExtent(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(measured.entries).toBe(measured.declared)
    expect(measured.issues.length).toBe(1)
    expect(measured.issues[0].detail).toMatch(/does not hold a usable pointer/u)
  })

  it('ignores a wildly corrupt id rather than reasoning about it', () => {
    const space = new GbaAddressSpace(rom.size)
    const bytes = new Uint8Array(rom.readBytes(0, rom.size))
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps[0]
    const headerAt = space.tryToOffset(descriptor.headerAddress) as number
    bytes[headerAt + 0x12] = 0xff
    bytes[headerAt + 0x13] = 0xff

    const measured = measureLayoutTableExtent(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(measured.entries).toBe(measured.declared)
    expect(measured.issues[0].detail).toMatch(/Ignored as corrupt/u)
  })
})
