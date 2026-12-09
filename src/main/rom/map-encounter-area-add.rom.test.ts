import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  encountersForMap,
  readWildEncounters,
  type EncounterAreaKind,
  type MapKey
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import type { OwnedPayloadOptions } from './owned-payload'
import { EncounterAreaAddError, planEncounterAreaAdd } from './map-encounter-area-add'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Giving a map an encounter area it lacks.
 *
 * 122 of the 124 maps with an encounter entry are missing at least one area, so
 * this is close to the normal state rather than an edge case. What only a ROM
 * can show is that the new nested structures read back through the ordinary
 * reader and that the map's other areas are undisturbed.
 */
describe.skipIf(!romPath)('adding an encounter area', () => {
  let rom: RomImage
  let options: OwnedPayloadOptions

  function optionsFor(image: RomImage): OwnedPayloadOptions {
    const claimed = collectClaimedSpans(image, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(image)
    return {
      claimed,
      scriptOperandOffsets: collectScriptOperandOffsets(image, {
        mapProfile: EMERALD_US_MAP_PROFILE
      }).offsets,
      pointerScan,
      survey: surveyFreeSpace(image, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  }

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    options = optionsFor(rom)
  })

  /** A map with an entry that is missing the given area. */
  function mapMissing(kind: EncounterAreaKind): MapKey {
    const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
    const set = table.sets.find((candidate) => candidate[kind] === null)
    expect(set).toBeDefined()
    return set!.map
  }

  it('adds an area and the ordinary reader sees it', () => {
    // Rock Smash is missing from 118 of the 124, so it is the realistic case.
    const key = mapMissing('rockSmash')

    const plan = planEncounterAreaAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key, kind: 'rockSmash', encounterRate: 20 },
      options
    )

    const after = encountersForMap(
      readWildEncounters(applyChangeSet(rom, plan.changeSet), EMERALD_US_MAP_PROFILE),
      key
    )!
    expect(after.rockSmash).not.toBeNull()
    expect(after.rockSmash!.encounterRate).toBe(20)
    expect(after.rockSmash!.slots).toHaveLength(plan.slotCount)
  })

  it('writes the slots it was given', () => {
    const key = mapMissing('fishing')
    const slotCount = EMERALD_US_MAP_PROFILE.encounters.fishing.weights.length
    const slots = Array.from({ length: slotCount }, (_, at) => ({
      minLevel: 5 + at,
      maxLevel: 10 + at,
      species: 129
    }))

    const plan = planEncounterAreaAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key, kind: 'fishing', encounterRate: 30, slots },
      options
    )

    const after = encountersForMap(
      readWildEncounters(applyChangeSet(rom, plan.changeSet), EMERALD_US_MAP_PROFILE),
      key
    )!
    after.fishing!.slots.forEach((slot, at) => {
      expect(slot.minLevel).toBe(5 + at)
      expect(slot.maxLevel).toBe(10 + at)
      expect(slot.species).toBe(129)
    })
  })

  it('leaves the map’s other areas exactly as they were', () => {
    const key = mapMissing('water')
    const before = encountersForMap(readWildEncounters(rom, EMERALD_US_MAP_PROFILE), key)!

    const plan = planEncounterAreaAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key, kind: 'water', encounterRate: 4 },
      options
    )
    const after = encountersForMap(
      readWildEncounters(applyChangeSet(rom, plan.changeSet), EMERALD_US_MAP_PROFILE),
      key
    )!

    for (const kind of ['land', 'rockSmash', 'fishing'] as const) {
      expect(after[kind] === null).toBe(before[kind] === null)
      if (before[kind]) {
        expect(after[kind]!.encounterRate).toBe(before[kind]!.encounterRate)
        expect(after[kind]!.slots.map((slot) => slot.species)).toEqual(
          before[kind]!.slots.map((slot) => slot.species)
        )
      }
    }
  })

  it('leaves every other map’s encounters alone', () => {
    // The header entry is one row of a shared table; writing the wrong row
    // would give someone else's route a fishing hole.
    const key = mapMissing('rockSmash')
    const before = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)

    const plan = planEncounterAreaAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key, kind: 'rockSmash', encounterRate: 20 },
      options
    )
    const after = readWildEncounters(applyChangeSet(rom, plan.changeSet), EMERALD_US_MAP_PROFILE)

    expect(after.sets).toHaveLength(before.sets.length)
    after.sets.forEach((set, at) => {
      if (set.map.group === key.group && set.map.number === key.number) return
      expect(set.rockSmash === null).toBe(before.sets[at].rockSmash === null)
    })
    expect(after.issues).toEqual([])
  })

  it('refuses a map that has no encounter entry at all', () => {
    // 394 of 518. Giving one its first encounters means lengthening the table
    // itself, which is a different and much larger operation.
    const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
    const listed = new Set(table.sets.map((set) => `${set.map.group}.${set.map.number}`))
    const absent = { group: 0, number: 9 }
    expect(listed.has(`${absent.group}.${absent.number}`)).toBe(false)

    expect(() =>
      planEncounterAreaAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: absent, kind: 'land', encounterRate: 20 },
        options
      )
    ).toThrow(/no wild-encounter entry/u)
  })

  it('refuses to replace an area that is already there', () => {
    const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
    const withLand = table.sets.find((set) => set.land !== null)!

    expect(() =>
      planEncounterAreaAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: withLand.map, kind: 'land', encounterRate: 20 },
        options
      )
    ).toThrow(EncounterAreaAddError)
  })

  it('refuses the wrong number of slots for the kind', () => {
    const key = mapMissing('water')

    expect(() =>
      planEncounterAreaAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key,
          kind: 'water',
          encounterRate: 4,
          slots: [{ minLevel: 1, maxLevel: 2, species: 3 }]
        },
        options
      )
    ).toThrow(/exactly/u)
  })
})
