import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { resolveAnchoredOffsets } from './anchors'
import { RomTableReader } from './index'
import { SpeciesTableReader } from './species'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('species roster', () => {
  it('reads types, stats and evolution stage for every named species', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const profile = resolveAnchoredOffsets(
      rom,
      EMERALD_US_TABLE_PROFILE,
      EMERALD_US_TABLE_PROFILE.anchors ?? {}
    ).value
    const roster = new SpeciesTableReader(
      rom,
      new RomTableReader(rom, profile.tables.species),
      profile.speciesDetails!
    ).roster()
    const byName = new Map(roster.map((row) => [row.name, row]))

    // 386 species: the 25 `?` slots between Celebi and Treecko are left out.
    expect(roster).toHaveLength(386)
    expect(byName.get('PIDGEY')).toMatchObject({
      id: 16,
      types: ['NORMAL', 'FLYING'],
      stats: [40, 45, 40, 35, 35, 56],
      evolvesFrom: false,
      evolvesInto: true
    })
    expect(byName.get('PIDGEOTTO')).toMatchObject({ evolvesFrom: true, evolvesInto: true })
    expect(byName.get('TAUROS')).toMatchObject({ evolvesFrom: false, evolvesInto: false })
    // Single-typed species state their type once, not twice.
    expect(byName.get('SWELLOW')?.types).toEqual(['NORMAL', 'FLYING'])
    expect(byName.get('SKARMORY')?.abilities).toEqual(['KEEN EYE', 'STURDY'])
    expect(byName.get('MAGIKARP')?.types).toEqual(['WATER'])
  })
})
