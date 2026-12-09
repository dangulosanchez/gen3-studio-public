import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, healLocationsOnMap, readHealLocations } from '@gen3/rom-maps'
import { planHealLocationEdit, HealLocationEditError } from './heal-location-edit'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Moving where the player wakes up.
 *
 * The table was not in any profile and had to be found. Its location is pinned
 * here against values read out of the decompilation, because a table found by
 * scanning is only as trustworthy as the check that it is the right one.
 */
describe.skipIf(!romPath)('heal locations', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('reads the table the decompilation describes', () => {
    // Every one of these came from src/data/heal_locations.h. If the profile's
    // address or stride drifts, this is what says so.
    const table = readHealLocations(rom, EMERALD_US_MAP_PROFILE)

    expect(table.locations.length).toBe(22)
    expect(table.issues).toEqual([])
    expect(table.locations[0]).toMatchObject({ map: { group: 1, number: 1 }, x: 4, y: 2 })
    expect(table.locations[2]).toMatchObject({ map: { group: 0, number: 0 }, x: 20, y: 17 })
    expect(table.locations[3]).toMatchObject({ map: { group: 0, number: 1 }, x: 19, y: 20 })
    expect(table.locations[5]).toMatchObject({ map: { group: 0, number: 3 }, x: 16, y: 39 })
  })

  it('steps eight bytes, not the six the struct declares', () => {
    // Read at six, entry 2 lands mid-record and Petalburg appears where
    // Slateport should be. This is the measurement the profile depends on.
    const table = readHealLocations(rom, EMERALD_US_MAP_PROFILE)
    const first = table.locations[0].recordOffset
    const second = table.locations[1].recordOffset

    expect(second - first).toBe(8)
  })

  it('finds both of the heal locations on Littleroot, and the maps with none', () => {
    // One per rival's bedroom, so a lookup that returned the first would hide
    // half the answer.
    const table = readHealLocations(rom, EMERALD_US_MAP_PROFILE)
    const littleroot = healLocationsOnMap(table, { group: 0, number: 9 })
    expect(littleroot.length).toBe(2)
    expect(healLocationsOnMap(table, { group: 0, number: 16 })).toEqual([])
  })

  it('moves one without touching the rest of the table', () => {
    const before = readHealLocations(rom, EMERALD_US_MAP_PROFILE)

    const planned = planHealLocationEdit(rom, EMERALD_US_MAP_PROFILE, {
      index: 2,
      map: { group: 0, number: 9 },
      x: 7,
      y: 8
    })
    // Six bytes. The whole write.
    expect(planned.changeSet.changedByteCount).toBe(6)

    const after = readHealLocations(applyChangeSet(rom, planned.changeSet), EMERALD_US_MAP_PROFILE)
    expect(after.locations[2]).toMatchObject({ map: { group: 0, number: 9 }, x: 7, y: 8 })
    before.locations.forEach((was, at) => {
      if (at === 2) return
      expect(after.locations[at]).toMatchObject({ map: was.map, x: was.x, y: was.y })
    })
  })

  it('leaves the two trailing bytes exactly as it found them', () => {
    // Zero everywhere in vanilla and read by nothing known, which is a reason
    // to leave them rather than a reason to overwrite them.
    const planned = planHealLocationEdit(rom, EMERALD_US_MAP_PROFILE, {
      index: 4,
      map: { group: 0, number: 9 },
      x: 1,
      y: 1
    })
    const after = readHealLocations(applyChangeSet(rom, planned.changeSet), EMERALD_US_MAP_PROFILE)

    expect(after.locations[4].trailing).toBe(
      readHealLocations(rom, EMERALD_US_MAP_PROFILE).locations[4].trailing
    )
  })

  it('reports a tile outside the destination map without refusing it', () => {
    // Littleroot is 20x20, so this is off the end of it.
    const planned = planHealLocationEdit(rom, EMERALD_US_MAP_PROFILE, {
      index: 2,
      map: { group: 0, number: 9 },
      x: 90,
      y: 90
    })

    expect(planned.outsideMap).toBe(true)
    expect(planned.changeSet.changedByteCount).toBe(6)
  })

  it('refuses an entry that is not there and a map that is not in the ROM', () => {
    expect(() =>
      planHealLocationEdit(rom, EMERALD_US_MAP_PROFILE, {
        index: 99,
        map: { group: 0, number: 9 },
        x: 1,
        y: 1
      })
    ).toThrow(HealLocationEditError)

    expect(() =>
      planHealLocationEdit(rom, EMERALD_US_MAP_PROFILE, {
        index: 0,
        map: { group: 99, number: 99 },
        x: 1,
        y: 1
      })
    ).toThrow(/not in this ROM/u)
  })
})
