import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  encountersForMap,
  readWildEncounters,
  type MapKey
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { planEncounterEntryAdd } from './map-encounter-entry-add'
import { planEncounterAreaAdd } from './map-encounter-area-add'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Giving a map its first wild Pokemon.
 *
 * The largest operation in the map domain: it moves a table every map reads and
 * rewrites thirteen references in the game's own code. The failure worth
 * catching is a shifted row — a route that quietly acquires another's Pokemon.
 */
describe.skipIf(!romPath)('adding a row to the encounter table', () => {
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

  /** Littleroot: a real map with no encounters at all. */
  const WITHOUT: MapKey = { group: 0, number: 9 }

  it('gives a map a row it did not have', () => {
    expect(encountersForMap(readWildEncounters(rom, EMERALD_US_MAP_PROFILE), WITHOUT)).toBeNull()

    const outcome = planEncounterEntryAdd(rom, EMERALD_US_MAP_PROFILE, { key: WITHOUT }, options)
    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    const after = readWildEncounters(
      applyChangeSet(rom, outcome.plan.changeSet),
      EMERALD_US_MAP_PROFILE
    )
    const set = encountersForMap(after, WITHOUT)
    expect(set).not.toBeNull()
    // A row with no areas yet, which is what a map declared but unfilled is.
    expect(set!.land).toBeNull()
    expect(set!.water).toBeNull()
    expect(after.issues).toEqual([])
  })

  it('keeps every existing row where it was, with what it had', () => {
    const before = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)

    const outcome = planEncounterEntryAdd(rom, EMERALD_US_MAP_PROFILE, { key: WITHOUT }, options)
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const after = readWildEncounters(
      applyChangeSet(rom, outcome.plan.changeSet),
      EMERALD_US_MAP_PROFILE
    )
    expect(after.sets.length).toBe(before.sets.length + 1)
    before.sets.forEach((set, at) => {
      expect(after.sets[at].map).toEqual(set.map)
      expect(after.sets[at].land?.slots.map((s) => s.species)).toEqual(
        set.land?.slots.map((s) => s.species)
      )
    })
  })

  it('refuses a map that already has a row', () => {
    const existing = readWildEncounters(rom, EMERALD_US_MAP_PROFILE).sets[0].map

    const outcome = planEncounterEntryAdd(rom, EMERALD_US_MAP_PROFILE, { key: existing }, options)

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.detail).toMatch(/already has a row/u)
  })

  it('composes with adding an area, which is the whole point', () => {
    // A row alone gives a map nothing. The two operations together are what
    // "give this map wild Pokemon" actually means.
    const outcome = planEncounterEntryAdd(rom, EMERALD_US_MAP_PROFILE, { key: WITHOUT }, options)
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)
    const withRow = applyChangeSet(rom, outcome.plan.changeSet)

    const plan = planEncounterAreaAdd(
      withRow,
      EMERALD_US_MAP_PROFILE,
      { key: WITHOUT, kind: 'land', encounterRate: 20 },
      optionsFor(withRow)
    )
    const final = readWildEncounters(
      applyChangeSet(withRow, plan.changeSet),
      EMERALD_US_MAP_PROFILE
    )
    const set = encountersForMap(final, WITHOUT)!

    expect(set.land).not.toBeNull()
    expect(set.land!.encounterRate).toBe(20)
    expect(final.issues).toEqual([])
  })
})
