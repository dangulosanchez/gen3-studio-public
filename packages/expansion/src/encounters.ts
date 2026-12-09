import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EncounterAreaSummary, EventFieldSummary } from '@gen3/contracts'
import {
  ENCOUNTER_AREA_FIELDS,
  ENCOUNTER_SLOT_FIELDS,
  type EncounterAreaKind,
  type FieldDefinition
} from '@gen3/rom-maps'
import { blankComments } from './c-reader'
import { PATHS } from './format-profile'
import { loadSymbolRegistry, resolveValue, type SymbolRegistry } from './symbols'

/**
 * What lives in the grass, in the water, under a rock and on a hook.
 *
 * `src/data/wild_encounters.json` is not compiled directly: the build runs
 * `tools/wild_encounters/wild_encounters_to_header.py` over it to write
 * `src/data/wild_encounters.h`. That generator is the specification this reader
 * follows, and reading it settled four things the JSON does not say out loud.
 *
 * **`base_label` carries meaning.** A label containing `FireRed` or `LeafGreen`
 * has its header wrapped in `#ifdef FIRERED` / `#ifdef LEAFGREEN`, because this
 * engine builds three games from one checkout. That is why 124 of the 240 maps
 * with encounters appear twice with no other difference: the pair is one map's
 * table for two builds, not a duplicate to reconcile.
 *
 * **A time-of-day suffix folds two entries into one header.** With
 * `OW_TIME_OF_DAY_ENCOUNTERS` off, only the fallback time is emitted at all.
 * No entry in this project uses the form, but a reader that treated
 * `gRoute101_Night` as a second table for Route 101 would show a map two sets
 * of encounters where the game has one.
 *
 * **The same map may legitimately hold several entries.** Altering Cave has
 * nine, each its own header at the same map position, chosen at run time by a
 * variable. So encounters are keyed by map to a *list*, never to one record.
 *
 * **`min_level` and `max_level` are optional**, and the generator's defaults
 * are 2 and 100. Reading a missing level as zero would put level-zero Pokemon
 * in the grass in the editor while the built ROM disagreed.
 *
 * The `fields` block at the top of the file is the slot distribution — what the
 * binary backend has to take from a ROM profile, because Emerald compiles those
 * thresholds into its code rather than storing them. Here the project states
 * them, so `weight` is measured rather than assumed.
 */

/** How the three games this engine builds are told apart in a `base_label`. */
export type EncounterVersion = 'emerald' | 'firered' | 'leafgreen'

export interface EncounterSlotRecord {
  readonly slot: number
  readonly minLevel: number
  readonly maxLevel: number
  /** The species as the project writes it, `SPECIES_ZIGZAGOON`. */
  readonly species: string
  /** Chance of this slot being chosen, from the file's own `fields` block. */
  readonly weight: number
  /** Rod label for fishing slots, which are grouped rather than uniform. */
  readonly group: string | null
  readonly raw: Record<string, unknown>
}

export interface EncounterAreaRecord {
  /** The JSON's own name for this kind of encounter, `land_mons`. */
  readonly type: string
  /** Null for a type the map contract has no kind for, which is kept but not shown. */
  readonly kind: EncounterAreaKind | null
  readonly encounterRate: number
  readonly slots: readonly EncounterSlotRecord[]
  readonly raw: Record<string, unknown>
}

export interface EncounterEntryRecord {
  /** `gWildMonHeaders`, or one of the two frontier tables. */
  readonly groupLabel: string
  /** Position within that group's `encounters` array, which is its header index. */
  readonly index: number
  /** `MAP_ROUTE101`, or null in a group that is not keyed by map. */
  readonly map: string | null
  readonly baseLabel: string
  /** `base_label` with any time-of-day suffix removed — the header's identity. */
  readonly sharedLabel: string
  /** `TIME_NIGHT` when the label names a time, otherwise null. */
  readonly timeOfDay: string | null
  readonly version: EncounterVersion
  readonly areas: readonly EncounterAreaRecord[]
  readonly raw: Record<string, unknown>
}

export interface EncounterFieldsRecord {
  readonly type: string
  readonly kind: EncounterAreaKind | null
  readonly rates: readonly number[]
  /** Per slot, so a fishing slot knows its rod and every other slot knows it has none. */
  readonly groups: readonly (string | null)[]
  readonly raw: Record<string, unknown>
}

export interface EncounterGroupRecord {
  readonly label: string
  readonly forMaps: boolean
  /** Whether this group declared the `fields` block, or borrowed the file's. */
  readonly declaresFields: boolean
  readonly entries: readonly EncounterEntryRecord[]
  readonly raw: Record<string, unknown>
}

export interface WildEncounterFile {
  readonly groups: readonly EncounterGroupRecord[]
  /**
   * The slot distribution every group is generated against.
   *
   * The generator collects field types across all groups into one list and
   * applies it to every header, so the frontier tables — which declare no
   * fields of their own — are shaped by the map group's declaration.
   */
  readonly fields: readonly EncounterFieldsRecord[]
  /** Map id to its entries, in file order. Several entries per map is normal. */
  readonly byMap: ReadonlyMap<string, readonly EncounterEntryRecord[]>
  readonly sourcePath: string
  /**
   * The parsed document, untouched, so a write can merge into it.
   *
   * Same obligation as `map.json`: an unmodelled field has to survive a
   * round trip, and this file gains fields as the engine does.
   */
  readonly raw: Record<string, unknown>
}

export class EncounterReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EncounterReadError'
  }
}

/** The map contract's four kinds, against the JSON type names that carry them. */
const KIND_BY_TYPE: Readonly<Record<string, EncounterAreaKind>> = {
  land_mons: 'land',
  water_mons: 'water',
  rock_smash_mons: 'rockSmash',
  fishing_mons: 'fishing'
}

/**
 * Level defaults, taken from the generator rather than invented.
 *
 * `wild_encounters_to_header.py` writes 2 for a missing `min_level` and 100 for
 * a missing `max_level`, so those are the levels the built ROM would hold.
 */
const DEFAULT_MIN_LEVEL = 2
const DEFAULT_MAX_LEVEL = 100

/**
 * `enum TimeOfDay` in `include/constants/rtc.h`, title-cased the way the
 * generator does it, which is how a time-tagged `base_label` is spelled.
 *
 * The generator looks for these anywhere in the label; this reader requires
 * them as a suffix after an underscore, which is the only form its own stripping
 * step handles. The looser test would read `gDayCareRoute` as a daytime table.
 */
const TIMES_OF_DAY: readonly (readonly [string, string])[] = [
  ['TIME_MORNING', 'Morning'],
  ['TIME_DAY', 'Day'],
  ['TIME_EVENING', 'Evening'],
  ['TIME_NIGHT', 'Night']
]

/**
 * The constants this domain needs, which is species and nothing else.
 *
 * Passed rather than added to `MAP_DOMAIN_HEADERS`: pulling 1,674 species into
 * the namespace a map header resolves against buys nothing and gives a
 * collision somewhere to hide.
 */
export const ENCOUNTER_DOMAIN_HEADERS = ['species.h'] as const

export function readWildEncounterJson(rootPath: string): WildEncounterFile {
  const sourcePath = join(rootPath, PATHS.wildEncounters)

  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(readFileSync(sourcePath, 'utf8')) as Record<string, unknown>
  } catch (cause) {
    throw new EncounterReadError(`Could not read ${sourcePath}: ${(cause as Error).message}`)
  }

  const rawGroups = raw.wild_encounter_groups
  if (!Array.isArray(rawGroups)) {
    throw new EncounterReadError(`${sourcePath} has no wild_encounter_groups array`)
  }

  const fields = readFields(rawGroups)
  const fieldsByType = new Map(fields.map((field) => [field.type, field]))

  const groups: EncounterGroupRecord[] = []
  const byMap = new Map<string, EncounterEntryRecord[]>()

  for (const rawGroup of rawGroups) {
    if (typeof rawGroup !== 'object' || rawGroup === null) continue
    const group = rawGroup as Record<string, unknown>
    const label = typeof group.label === 'string' ? group.label : ''
    const entries: EncounterEntryRecord[] = []

    const rawEntries = Array.isArray(group.encounters) ? group.encounters : []
    rawEntries.forEach((rawEntry, index) => {
      if (typeof rawEntry !== 'object' || rawEntry === null) return
      const entry = readEntry(
        label,
        index,
        rawEntry as Record<string, unknown>,
        fields,
        fieldsByType
      )
      entries.push(entry)
      if (entry.map === null) return
      const existing = byMap.get(entry.map)
      if (existing) existing.push(entry)
      else byMap.set(entry.map, [entry])
    })

    groups.push({
      label,
      forMaps: group.for_maps === true,
      declaresFields: Array.isArray(group.fields),
      entries,
      raw: group
    })
  }

  return { groups, fields, byMap, sourcePath, raw }
}

/**
 * A registry that knows species, whatever the shared reader can see today.
 *
 * `loadSymbolRegistry` is the path, and it stays the path. What it cannot do
 * yet is read `enum __attribute__((packed)) Species`, because its enum pattern
 * expects at most a plain tag between `enum` and the brace — so `species.h`
 * resolves to nothing and every slot on every map would be Pokemon zero. Ten
 * constants headers are written that way here, species, items, moves,
 * abilities and trainers among them, so the repair belongs in `symbols.ts` and
 * not in one domain. Until it lands, the species enum is read directly and
 * merged in; the day the shared reader sees it, this fallback goes quiet on its
 * own and can be deleted with nothing else changing.
 */
export function loadEncounterSymbols(rootPath: string): SymbolRegistry {
  const registry = loadSymbolRegistry(rootPath, { headers: ENCOUNTER_DOMAIN_HEADERS })
  if (registry.values.has('SPECIES_NONE')) return registry

  const values = new Map(registry.values)
  for (const [name, value] of readSpeciesEnum(rootPath)) {
    if (!values.has(name)) values.set(name, value)
  }

  const names = new Map<number, string>()
  for (const [name, value] of values) {
    if (!names.has(value)) names.set(value, name)
  }

  return { values, names }
}

/** Every entry for a map, in file order, or an empty list for a map with none. */
export function encounterEntriesForMap(
  file: WildEncounterFile,
  mapId: string
): readonly EncounterEntryRecord[] {
  return file.byMap.get(mapId) ?? []
}

export interface EncounterSelectOptions {
  /**
   * Which build's tables to prefer. The Makefile's default is Emerald, and a
   * map whose only tables belong to another build still shows them rather than
   * nothing — the file is the thing being edited, and hiding half of it because
   * of a build flag would make 124 maps look encounterless.
   */
  readonly version?: EncounterVersion
  /** The header to show when a map has several, by `base_label`. */
  readonly baseLabel?: string
}

/**
 * The one header a map editor should show for a map.
 *
 * Preference order is the requested label, then the requested build, then the
 * first entry the file declares — which is the one the engine's own lookup
 * finds first when nothing selects otherwise.
 */
export function selectEncounterEntry(
  file: WildEncounterFile,
  mapId: string,
  options: EncounterSelectOptions = {}
): EncounterEntryRecord | null {
  const entries = encounterEntriesForMap(file, mapId)
  if (entries.length === 0) return null

  if (options.baseLabel !== undefined) {
    return entries.find((entry) => entry.baseLabel === options.baseLabel) ?? null
  }

  const version = options.version ?? 'emerald'
  return entries.find((entry) => entry.version === version) ?? entries[0]
}

export interface EncounterConvertOptions {
  /**
   * What to call a species, given its symbol and resolved number.
   *
   * Defaults to the symbol. A project states names in
   * `src/data/pokemon/species_info/` — `readSpeciesDisplayNames` reads them —
   * and that field is the authority, because it carries the spellings no rule
   * recovers from a constant: `Nidoran♀`, `Mr. Mime`, `Ho-Oh`, `Farfetch'd`.
   * Left unset the symbol is still a truthful answer, where a prettified
   * `SPECIES_NIDORAN_F` would be a guess.
   */
  readonly speciesName?: (symbol: string, species: number) => string
  /**
   * A picture for a species, given its symbol; '' where there is none.
   *
   * The ROM path has always drawn these and the project path always sent an
   * empty string, which is the whole of why the same panel looked finished on
   * one document and bare on the other.
   */
  readonly speciesSprite?: (symbol: string, species: number) => string
  /** A picture for a rod, given the group label the file uses; '' where none. */
  readonly groupSprite?: (group: string) => string
}

/** One entry, in the shape `MapRender.encounters` is declared in. */
export function toEncounterAreas(
  entry: EncounterEntryRecord,
  registry: SymbolRegistry,
  options: EncounterConvertOptions = {}
): EncounterAreaSummary[] {
  const nameOf = options.speciesName ?? ((symbol) => symbol)
  const spriteOf = options.speciesSprite ?? (() => '')
  const rodOf = options.groupSprite ?? (() => '')

  return entry.areas
    .filter((area): area is EncounterAreaRecord & { kind: EncounterAreaKind } => area.kind !== null)
    .map((area) => ({
      kind: area.kind,
      encounterRate: area.encounterRate,
      fields: describeFields(ENCOUNTER_AREA_FIELDS, { encounterRate: area.encounterRate }),
      slots: area.slots.map((slot) => {
        // An unresolved species is reported as zero rather than dropped: the
        // slot exists in the file, and hiding it would make the area look
        // shorter than the game will read it. The name still carries the
        // symbol, so the row says which species could not be resolved.
        const species = resolveValue(registry, slot.species) ?? 0
        return {
          slot: slot.slot,
          minLevel: slot.minLevel,
          maxLevel: slot.maxLevel,
          species,
          speciesName: nameOf(slot.species, species),
          speciesSprite: spriteOf(slot.species, species),
          weight: slot.weight,
          group: slot.group,
          groupSprite: slot.group === null ? '' : rodOf(slot.group),
          fields: describeFields(ENCOUNTER_SLOT_FIELDS, {
            minLevel: slot.minLevel,
            maxLevel: slot.maxLevel,
            species
          })
        }
      })
    }))
}

/** The encounters a map's canvas should show, or an empty list for a map with none. */
export function encounterAreasForMap(
  file: WildEncounterFile,
  mapId: string,
  registry: SymbolRegistry,
  options: EncounterSelectOptions & EncounterConvertOptions = {}
): EncounterAreaSummary[] {
  const entry = selectEncounterEntry(file, mapId, options)
  return entry === null ? [] : toEncounterAreas(entry, registry, options)
}

/**
 * Species symbols this registry cannot resolve, once, in file order.
 *
 * Its own function because an unresolved species is invisible in the payload —
 * it arrives as Pokemon zero — and a project that renamed a species wants to be
 * told, not shown a table full of nothing.
 */
export function findUnresolvedSpecies(file: WildEncounterFile, registry: SymbolRegistry): string[] {
  const unresolved: string[] = []
  const seen = new Set<string>()

  for (const group of file.groups) {
    for (const entry of group.entries) {
      for (const area of entry.areas) {
        for (const slot of area.slots) {
          if (seen.has(slot.species)) continue
          seen.add(slot.species)
          if (resolveValue(registry, slot.species) === null) unresolved.push(slot.species)
        }
      }
    }
  }

  return unresolved
}

function readFields(rawGroups: readonly unknown[]): EncounterFieldsRecord[] {
  const fields: EncounterFieldsRecord[] = []
  const seen = new Set<string>()

  for (const rawGroup of rawGroups) {
    if (typeof rawGroup !== 'object' || rawGroup === null) continue
    const declared = (rawGroup as Record<string, unknown>).fields
    if (!Array.isArray(declared)) continue

    for (const rawField of declared) {
      if (typeof rawField !== 'object' || rawField === null) continue
      const field = rawField as Record<string, unknown>
      const type = typeof field.type === 'string' ? field.type : ''
      if (type === '' || seen.has(type)) continue
      seen.add(type)

      const rates = Array.isArray(field.encounter_rates)
        ? field.encounter_rates.map((rate) => (typeof rate === 'number' ? rate : 0))
        : []

      fields.push({
        type,
        kind: KIND_BY_TYPE[type] ?? null,
        rates,
        groups: readSlotGroups(field.groups, rates.length),
        raw: field
      })
    }
  }

  return fields
}

/**
 * The rod each slot belongs to, spelled the way the binary backend spells it.
 *
 * The file says `old_rod` and lists the slots it owns; the map panel labels the
 * slot `Old Rod` and looks up a rod icon by that string. Two spellings of the
 * same fact in one panel would be a bug nobody would think to look for.
 */
function readSlotGroups(value: unknown, slotCount: number): (string | null)[] {
  const groups: (string | null)[] = new Array(slotCount).fill(null)
  if (typeof value !== 'object' || value === null) return groups

  for (const [name, slots] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(slots)) continue
    const label = titleCase(name)
    for (const slot of slots) {
      if (typeof slot !== 'number' || slot < 0 || slot >= slotCount) continue
      groups[slot] = label
    }
  }

  return groups
}

function readEntry(
  groupLabel: string,
  index: number,
  raw: Record<string, unknown>,
  fields: readonly EncounterFieldsRecord[],
  fieldsByType: ReadonlyMap<string, EncounterFieldsRecord>
): EncounterEntryRecord {
  const baseLabel = typeof raw.base_label === 'string' ? raw.base_label : ''
  const timed = splitTimeOfDay(baseLabel)

  const areas: EncounterAreaRecord[] = []
  // Declaration order, so the panel shows land before water before fishing
  // because the project says so rather than because this reader decided.
  for (const field of fields) {
    const area = raw[field.type]
    if (typeof area !== 'object' || area === null) continue
    areas.push(readArea(field.type, area as Record<string, unknown>, fieldsByType))
  }

  return {
    groupLabel,
    index,
    map: typeof raw.map === 'string' && raw.map !== '' ? raw.map : null,
    baseLabel,
    sharedLabel: timed.sharedLabel,
    timeOfDay: timed.timeOfDay,
    version: versionOf(timed.sharedLabel),
    areas,
    raw
  }
}

function readArea(
  type: string,
  raw: Record<string, unknown>,
  fieldsByType: ReadonlyMap<string, EncounterFieldsRecord>
): EncounterAreaRecord {
  const field = fieldsByType.get(type)
  const mons = Array.isArray(raw.mons) ? raw.mons : []

  const slots = mons.map((rawMon, slot): EncounterSlotRecord => {
    const mon = (typeof rawMon === 'object' && rawMon !== null ? rawMon : {}) as Record<
      string,
      unknown
    >
    return {
      slot,
      minLevel: typeof mon.min_level === 'number' ? mon.min_level : DEFAULT_MIN_LEVEL,
      maxLevel: typeof mon.max_level === 'number' ? mon.max_level : DEFAULT_MAX_LEVEL,
      species: typeof mon.species === 'string' ? mon.species : String(mon.species ?? ''),
      weight: field?.rates[slot] ?? 0,
      group: field?.groups[slot] ?? null,
      raw: mon
    }
  })

  return {
    type,
    kind: KIND_BY_TYPE[type] ?? null,
    encounterRate: typeof raw.encounter_rate === 'number' ? raw.encounter_rate : 0,
    slots,
    raw
  }
}

/**
 * Which build compiles this header.
 *
 * The generator's test is a substring of the label, and it is repeated here
 * exactly: this decides whether a table exists in a build at all, so agreeing
 * with the generator matters more than a tidier rule would.
 */
function versionOf(sharedLabel: string): EncounterVersion {
  if (sharedLabel.includes('FireRed')) return 'firered'
  if (sharedLabel.includes('LeafGreen')) return 'leafgreen'
  return 'emerald'
}

function splitTimeOfDay(baseLabel: string): {
  readonly sharedLabel: string
  readonly timeOfDay: string | null
} {
  for (const [constant, suffix] of TIMES_OF_DAY) {
    const tail = `_${suffix}`
    if (baseLabel.endsWith(tail)) {
      return { sharedLabel: baseLabel.slice(0, -tail.length), timeOfDay: constant }
    }
  }
  return { sharedLabel: baseLabel, timeOfDay: null }
}

/**
 * The species enum, read directly.
 *
 * Numbering follows C and stops where it becomes unknowable: an implicit member
 * after an entry this reader could not evaluate has no defensible value, and a
 * guess would put a different Pokemon in the grass with nothing to complain
 * about. A member naming an earlier one keeps the count going, which is what
 * lets a hack's own species — added implicitly between `SPECIES_CUSTOM_START`
 * and `SPECIES_CUSTOM_END`, as the header invites — resolve at all. Forward
 * references, `SPECIES_CASTFORM` naming a form declared below it, are settled
 * in a second pass rather than dropped.
 */
function readSpeciesEnum(rootPath: string): Map<string, number> {
  const values = new Map<string, number>()

  let source: string
  try {
    source = blankComments(readFileSync(join(rootPath, PATHS.constants, 'species.h'), 'utf8'))
  } catch {
    return values
  }

  const declaration = source.search(/enum\b[^;{]*\bSpecies\b/)
  if (declaration === -1) return values

  const opened = source.indexOf('{', declaration)
  const closed = source.indexOf('}', opened)
  if (opened === -1 || closed === -1) return values

  const pending: [string, string][] = []
  let next = 0
  let counted = true

  for (const rawEntry of source.slice(opened + 1, closed).split(',')) {
    const entry = rawEntry.trim()
    if (entry === '') continue

    const assignment = entry.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/s)
    if (assignment) {
      const expression = assignment[2].trim()
      const value = readInteger(expression) ?? values.get(expression) ?? null
      if (value === null) {
        pending.push([assignment[1], expression])
        counted = false
        continue
      }
      values.set(assignment[1], value)
      next = value + 1
      counted = true
      continue
    }

    const bare = entry.match(/^([A-Za-z_]\w*)$/)
    if (!bare || !counted) {
      counted = false
      continue
    }
    values.set(bare[1], next)
    next += 1
  }

  // Aliases can name a member declared further down, so one pass is not enough;
  // repeating until nothing new resolves costs a few iterations over a list
  // this size and gets every alias rather than the backward-looking ones.
  let resolved = true
  while (resolved) {
    resolved = false
    for (const [name, expression] of pending) {
      if (values.has(name)) continue
      const target = values.get(expression)
      if (target === undefined) continue
      values.set(name, target)
      resolved = true
    }
  }

  return values
}

function readInteger(text: string): number | null {
  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10)
  if (/^0[xX][0-9a-fA-F]+$/.test(text)) return Number.parseInt(text.slice(2), 16)
  return null
}

function describeFields(
  definitions: readonly FieldDefinition[],
  values: Readonly<Record<string, number>>
): EventFieldSummary[] {
  return definitions.map((definition) => ({
    key: definition.key,
    label: definition.label,
    value: values[definition.key] ?? 0,
    minimum: definition.minimum,
    maximum: definition.maximum,
    note: definition.note ?? null,
    presentation: definition.presentation
  }))
}

/** `old_rod` to `Old Rod`. */
function titleCase(name: string): string {
  return name
    .split('_')
    .filter((word) => word !== '')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
}
