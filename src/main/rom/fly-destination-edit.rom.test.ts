import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import {
  CODE_OVERRIDDEN_SECTIONS,
  FLY_DESTINATION_COUNT,
  FlyDestinationEditError,
  planFlyDestinationEdit,
  readFlyDestinations
} from './fly-destination-edit'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Where flying takes the player.
 *
 * Every expectation below came out of `src/region_map.c` and
 * `include/constants/heal_locations.h` in the reference build, so if the
 * address, the stride, or the one-based heal id drifts, this is what says so.
 */
describe.skipIf(!romPath)('fly destinations', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('reads one row per Hoenn map section', () => {
    const table = readFlyDestinations(rom)
    expect(table.issues).toEqual([])
    expect(table.destinations.length).toBe(FLY_DESTINATION_COUNT)
  })

  it('matches the decompilation on the rows that pin the table', () => {
    const table = readFlyDestinations(rom)

    // [MAPSEC_LITTLEROOT_TOWN] = {MAP_GROUP/NUM(LITTLEROOT_TOWN), HEAL_LOCATION_
    // LITTLEROOT_TOWN_BRENDANS_HOUSE_2F} — heal ids are one-based, so 1.
    expect(table.destinations[0]).toMatchObject({
      map: { group: 0, number: 9 },
      healLocationId: 1
    })
    // [MAPSEC_PETALBURG_CITY] = {..., HEAL_LOCATION_PETALBURG_CITY} == 3.
    expect(table.destinations[7]).toMatchObject({
      map: { group: 0, number: 0 },
      healLocationId: 3
    })
    // Routes name a map and carry HEAL_LOCATION_NONE.
    expect(table.destinations[16]).toMatchObject({
      map: { group: 0, number: 16 },
      healLocationId: 0
    })
  })

  it('steps three bytes, not four', () => {
    const table = readFlyDestinations(rom)
    expect(table.destinations[1].recordOffset - table.destinations[0].recordOffset).toBe(3)
  })

  it('rewrites one row and leaves its neighbours alone', () => {
    const before = readFlyDestinations(rom)

    const planned = planFlyDestinationEdit(rom, EMERALD_US_MAP_PROFILE, {
      mapSecId: 1,
      map: { group: 0, number: 10 },
      healLocationId: 3
    })
    expect(planned.changeSet.changedByteCount).toBe(3)

    const after = readFlyDestinations(applyChangeSet(rom, planned.changeSet))
    expect(after.destinations[1].healLocationId).toBe(3)
    expect(after.destinations[0]).toEqual(before.destinations[0])
    expect(after.destinations[2]).toEqual(before.destinations[2])
  })

  it('reports the rows the fly code overrides rather than refusing them', () => {
    const planned = planFlyDestinationEdit(rom, EMERALD_US_MAP_PROFILE, {
      mapSecId: 0,
      map: { group: 0, number: 9 },
      healLocationId: 2
    })
    expect(planned.overriddenByCode).toBe(true)
    expect(CODE_OVERRIDDEN_SECTIONS.has(0)).toBe(true)
  })

  it('says why a route is not a fly destination, and still writes the row', () => {
    const planned = planFlyDestinationEdit(rom, EMERALD_US_MAP_PROFILE, {
      mapSecId: 16,
      map: { group: 0, number: 16 },
      healLocationId: 4
    })
    expect(planned.notFlyable).toMatch(/GetMapsecType/)
    expect(planned.changeSet.changedByteCount).toBe(3)
  })

  it('refuses a heal location this ROM does not have', () => {
    expect(() =>
      planFlyDestinationEdit(rom, EMERALD_US_MAP_PROFILE, {
        mapSecId: 1,
        map: { group: 0, number: 10 },
        healLocationId: 99
      })
    ).toThrow(FlyDestinationEditError)
  })

  it('flags a map the ROM does not have without refusing the write', () => {
    const planned = planFlyDestinationEdit(rom, EMERALD_US_MAP_PROFILE, {
      mapSecId: 1,
      map: { group: 33, number: 99 },
      healLocationId: 0
    })
    expect(planned.unknownMap).toBe(true)
  })
})
