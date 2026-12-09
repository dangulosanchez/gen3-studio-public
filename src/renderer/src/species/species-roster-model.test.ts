import type { SpeciesRosterEntry } from '@gen3/contracts'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FILTERS,
  abilityName,
  filterRoster,
  rosterRows,
  rosterTypes,
  speciesName,
  typeCounts,
  typeName
} from './species-roster-model'

const entry = (
  id: number,
  name: string,
  types: string[],
  stats: number[],
  evolvesFrom: boolean,
  evolvesInto: boolean,
  abilities: string[] = []
): SpeciesRosterEntry => ({ id, name, types, abilities, stats, evolvesFrom, evolvesInto })

// Spelled as a ROM's name tables spell them.
const rows = rosterRows([
  entry(16, 'PIDGEY', ['NORMAL', 'FLYING'], [40, 45, 40, 35, 35, 56], false, true, ['KEEN EYE']),
  entry(17, 'PIDGEOTTO', ['NORMAL', 'FLYING'], [63, 60, 55, 50, 50, 71], true, true),
  entry(18, 'PIDGEOT', ['NORMAL', 'FLYING'], [83, 80, 75, 70, 70, 91], true, false),
  entry(128, 'TAUROS', ['NORMAL'], [75, 100, 95, 40, 70, 110], false, false, ['INTIMIDATE']),
  entry(227, 'SKARMORY', ['STEEL', 'FLYING'], [65, 80, 140, 40, 70, 70], false, false),
  entry(62, 'POLIWRATH', ['WATER', 'FIGHT'], [90, 85, 95, 70, 90, 70], true, false)
])
const names = (filters: Partial<typeof DEFAULT_FILTERS>): string[] =>
  filterRoster(rows, { ...DEFAULT_FILTERS, ...filters }).map((row) => row.name)

describe('species roster model', () => {
  it('speaks one vocabulary for both backends', () => {
    expect(typeName('FIGHT')).toBe('Fighting')
    expect(typeName('TYPE_FIGHTING')).toBe('Fighting')
    expect(typeName('PSYCHC')).toBe('Psychic')
    expect(abilityName('ABILITY_KEEN_EYE')).toBe('Keen Eye')
    expect(abilityName('KEEN EYE')).toBe('Keen Eye')
    expect(speciesName({ name: 'HO-OH' })).toBe('Ho-Oh')
    expect(speciesName({ name: 'Farfetch’d' })).toBe('Farfetch’d')
    expect(speciesName({ name: 'SPECIES_MINIOR_METEOR_RED' })).toBe('Minior Meteor Red')
  })

  it('finds every flying type, and a second chip narrows to that dual type', () => {
    expect(names({ types: ['Flying'] })).toEqual(['Pidgey', 'Pidgeotto', 'Pidgeot', 'Skarmory'])
    expect(names({ types: ['Flying', 'Steel'] })).toEqual(['Skarmory'])
  })

  it('filters by evolution stage, single-stage species counting as fully evolved', () => {
    expect(names({ types: ['Flying'], stage: 'unevolved' })).toEqual(['Pidgey'])
    expect(names({ types: ['Flying'], stage: 'middle' })).toEqual(['Pidgeotto'])
    expect(names({ types: ['Flying'], stage: 'final' })).toEqual(['Pidgeot', 'Skarmory'])
  })

  it('searches types, abilities and numbers as well as names', () => {
    expect(names({ query: 'intimidate' })).toEqual(['Tauros'])
    expect(names({ query: 'fighting' })).toEqual(['Poliwrath'])
    expect(names({ query: 'flying keen' })).toEqual(['Pidgey'])
    expect(names({ query: '18' })).toEqual(['Pidgeot'])
  })

  it('sorts strongest first by a stat or the total', () => {
    expect(names({ types: ['Flying'], sort: 'def' })[0]).toBe('Skarmory')
    expect(names({ sort: 'bst' })[0]).toBe('Poliwrath')
    expect(names({ sort: 'name' })[0]).toBe('Pidgeot')
  })

  it('counts what each chip would leave, and lists types in the games’ order', () => {
    const counts = typeCounts(rows, { ...DEFAULT_FILTERS, types: ['Flying'] })
    expect(counts.get('Steel')).toBe(1)
    expect(counts.get('Normal')).toBe(3)
    expect(counts.get('Water')).toBeUndefined()
    expect(rosterTypes(rows)).toEqual(['Normal', 'Water', 'Fighting', 'Flying', 'Steel'])
  })
})
