import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, encountersForMap, readWildEncounters } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { planEncounterEntryAdd } from './map-encounter-entry-add'
import { entryOffsetFor, planEncounterAreaAdd } from './map-encounter-area-add'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * A map given its first encounters must then be findable.
 *
 * `entryOffsetFor` scanned only as far as the count in the profile — 125, what
 * the reference build has. Adding a row puts the new map at index 125, one past
 * that, so the sequence a user actually performs failed on its second step:
 * "give this map encounters" succeeded, and "add tall grass" answered "that
 * map's encounter entry could not be located". Same shape as the layout table
 * bounding by its declared 441 while the ROM had grown to 443.
 */
describe.skipIf(!romPath)('finding a row this tool appended', () => {
  const key = { group: 0, number: 24 }

  function optionsFor(rom: RomImage): OwnedPayloadOptions {
    const claimed = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    return {
      claimed,
      scriptOperandOffsets: collectScriptOperandOffsets(rom, {
        mapProfile: EMERALD_US_MAP_PROFILE
      }).offsets,
      pointerScan,
      survey: surveyFreeSpace(rom, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  }

  /** A map with no encounter row of its own, whatever ROM this is. */
  function mapWithoutEncounters(rom: RomImage): { group: number; number: number } {
    const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
    for (let number = 0; number < 60; number += 1) {
      const candidate = { group: 0, number }
      if (!encountersForMap(table, candidate)) return candidate
    }
    throw new Error('every map in group 0 already has encounters')
  }

  it('is found by the operation that adds an area to it', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const subject = mapWithoutEncounters(rom)

    const added = planEncounterEntryAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: subject },
      optionsFor(rom)
    )
    if (isPayloadRefusal(added)) throw new Error(added.refusal.detail)
    const withRow = applyChangeSet(rom, added.plan.changeSet)

    // The reader always saw it; the lookup the next operation uses did not.
    expect(
      encountersForMap(readWildEncounters(withRow, EMERALD_US_MAP_PROFILE), subject)
    ).toBeTruthy()
    expect(entryOffsetFor(withRow, EMERALD_US_MAP_PROFILE, subject)).not.toBeNull()

    // The second step of the sequence a user actually performs.
    expect(() =>
      planEncounterAreaAdd(
        withRow,
        EMERALD_US_MAP_PROFILE,
        { key: subject, kind: 'land', encounterRate: 20 },
        optionsFor(withRow)
      )
    ).not.toThrow()
  })

  it('still answers null for a map that has no row', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const subject = mapWithoutEncounters(rom)
    expect(entryOffsetFor(rom, EMERALD_US_MAP_PROFILE, subject)).toBeNull()
  })

  it('finds a row that was always there', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    expect(entryOffsetFor(rom, EMERALD_US_MAP_PROFILE, key)).not.toBeNull()
  })
})
