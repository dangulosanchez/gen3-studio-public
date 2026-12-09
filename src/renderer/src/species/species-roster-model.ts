import type { SpeciesRosterEntry } from '@gen3/contracts'

/**
 * The species picker's vocabulary and its filtering, kept free of React.
 *
 * A ROM and a project spell the same type differently -- Emerald's name table
 * says `FIGHT` and `PSYCHC` to fit its six-character box, a project says
 * `TYPE_FIGHTING` -- so both are turned into one name here, and that name is
 * what the chips, colours and search agree on.
 */

const TYPE_ALIASES: Readonly<Record<string, string>> = {
  FIGHT: 'Fighting',
  PSYCHC: 'Psychic',
  ELECTR: 'Electric',
  '???': 'Mystery'
}

/** The order the games list types in; a hack's extra types follow, as found. */
export const TYPE_ORDER = [
  'Normal',
  'Fire',
  'Water',
  'Grass',
  'Electric',
  'Ice',
  'Fighting',
  'Poison',
  'Ground',
  'Flying',
  'Psychic',
  'Bug',
  'Rock',
  'Ghost',
  'Dragon',
  'Dark',
  'Steel',
  'Fairy'
] as const

const TYPE_COLORS: Readonly<Record<string, string>> = {
  Normal: '#9a9a6e',
  Fire: '#e8762b',
  Water: '#5585ec',
  Grass: '#62b33c',
  Electric: '#d9b41c',
  Ice: '#5fbdb9',
  Fighting: '#c22e28',
  Poison: '#a33ea1',
  Ground: '#c9a24a',
  Flying: '#8f73e6',
  Psychic: '#f14f7f',
  Bug: '#92a519',
  Rock: '#a8952f',
  Ghost: '#735797',
  Dragon: '#6f35fc',
  Dark: '#6b5444',
  Steel: '#8f8fae',
  Fairy: '#d06ba1'
}

export function typeColor(type: string): string {
  return TYPE_COLORS[type] ?? '#68a090'
}

/** `KEEN EYE`, `ABILITY_KEEN_EYE`, `SPECIES_MR_MIME` → words a person reads. */
function titleWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/_/gu, ' ')
    .replace(
      /(^|[\s-])(\p{L})/gu,
      (_match, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`
    )
}

export function typeName(raw: string): string {
  const bare = raw
    .replace(/^TYPE_/u, '')
    .trim()
    .toUpperCase()
  return TYPE_ALIASES[bare] ?? titleWords(bare)
}

export function abilityName(raw: string): string {
  return titleWords(raw.replace(/^ABILITY_/u, '').trim())
}

/**
 * A ROM's `PIDGEY` as `Pidgey`, and a project row the listing could only name
 * by its constant as the words in it. A name already in mixed case is the
 * project's own `_("...")` and is left exactly as written.
 */
export function speciesName(entry: Pick<SpeciesRosterEntry, 'name'>): string {
  if (entry.name.startsWith('SPECIES_')) return titleWords(entry.name.slice('SPECIES_'.length))
  return entry.name === entry.name.toUpperCase() ? titleWords(entry.name) : entry.name
}

export type StageFilter = 'any' | 'unevolved' | 'middle' | 'final'
export const STAGE_LABELS: Readonly<Record<StageFilter, string>> = {
  any: 'Any stage',
  unevolved: 'Unevolved',
  middle: 'Middle',
  final: 'Fully evolved'
}

export type SortKey = 'dex' | 'name' | 'bst' | 'hp' | 'atk' | 'def' | 'spa' | 'spd' | 'spe'
export const SORT_LABELS: Readonly<Record<SortKey, string>> = {
  dex: 'Number',
  name: 'Name',
  bst: 'Base stat total',
  hp: 'HP',
  atk: 'Attack',
  def: 'Defense',
  spa: 'Sp. Atk',
  spd: 'Sp. Def',
  spe: 'Speed'
}
const STAT_INDEX: Partial<Record<SortKey, number>> = {
  hp: 0,
  atk: 1,
  def: 2,
  spa: 3,
  spd: 4,
  spe: 5
}
export const STAT_LABELS = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'] as const

/** A roster entry with its names resolved once, not on every keystroke. */
export interface RosterRow {
  readonly entry: SpeciesRosterEntry
  readonly name: string
  readonly types: readonly string[]
  readonly abilities: readonly string[]
  readonly bst: number
  readonly haystack: string
}

export function rosterRows(roster: readonly SpeciesRosterEntry[]): RosterRow[] {
  return roster.map((entry) => {
    const name = speciesName(entry)
    const types = entry.types.map(typeName)
    const abilities = entry.abilities.map(abilityName)
    return {
      entry,
      name,
      types,
      abilities,
      bst: entry.stats.reduce<number>((sum, stat) => sum + (stat ?? 0), 0),
      haystack: normalize([name, entry.constant ?? '', ...types, ...abilities].join(' '))
    }
  })
}

export function stageOf(entry: SpeciesRosterEntry): Exclude<StageFilter, 'any'> {
  if (!entry.evolvesInto) return 'final'
  return entry.evolvesFrom ? 'middle' : 'unevolved'
}

export interface RosterFilters {
  readonly query: string
  /** Every one must be among the species' types, so two chips mean that dual type. */
  readonly types: readonly string[]
  readonly stage: StageFilter
  readonly sort: SortKey
}

export const DEFAULT_FILTERS: RosterFilters = { query: '', types: [], stage: 'any', sort: 'dex' }

function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9♀♂]+/gu, ' ')
    .trim()
}

/**
 * Whether a row passes everything except the type chips.
 *
 * Each word of the query must match: a bare number is the species number, and
 * anything else is found in the name, constant, types or abilities -- so
 * `flying intimidate` narrows to the flying types with that ability.
 */
function passesQueryAndStage(
  row: RosterRow,
  words: readonly string[],
  stage: StageFilter
): boolean {
  if (stage !== 'any' && stageOf(row.entry) !== stage) return false
  return words.every((word) =>
    /^\d+$/u.test(word) ? row.entry.id === Number(word) : row.haystack.includes(word)
  )
}

export function filterRoster(rows: readonly RosterRow[], filters: RosterFilters): RosterRow[] {
  const words = normalize(filters.query).split(' ').filter(Boolean)
  const matched = rows.filter(
    (row) =>
      passesQueryAndStage(row, words, filters.stage) &&
      filters.types.every((type) => row.types.includes(type))
  )
  const stat = STAT_INDEX[filters.sort]
  const key = (row: RosterRow): number =>
    filters.sort === 'bst' ? row.bst : stat === undefined ? 0 : (row.entry.stats[stat] ?? 0)
  return matched.sort((left, right) => {
    if (filters.sort === 'dex') return left.entry.id - right.entry.id
    if (filters.sort === 'name') return left.name.localeCompare(right.name)
    return key(right) - key(left) || left.entry.id - right.entry.id
  })
}

/**
 * How many rows each type chip would leave, given everything else chosen.
 * A chip that would leave none is still shown, dimmed, so the row of chips
 * never reflows while someone is using it.
 */
export function typeCounts(
  rows: readonly RosterRow[],
  filters: RosterFilters
): ReadonlyMap<string, number> {
  const words = normalize(filters.query).split(' ').filter(Boolean)
  const counts = new Map<string, number>()
  for (const row of rows) {
    if (!passesQueryAndStage(row, words, filters.stage)) continue
    if (!filters.types.every((type) => row.types.includes(type))) continue
    for (const type of row.types) counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  return counts
}

/** The types this document has, in the games' order, then any a hack added. */
export function rosterTypes(rows: readonly RosterRow[]): string[] {
  const present = new Set(rows.flatMap((row) => row.types))
  const known = TYPE_ORDER.filter((type) => present.has(type))
  const extra = [...present].filter((type) => !(TYPE_ORDER as readonly string[]).includes(type))
  return [...known, ...extra.sort()]
}
