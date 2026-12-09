import { projectWrites } from '../project-build/coordination'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { RomImage } from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import { decodeGen3WesternText } from '@gen3/rom-text'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import {
  EMERALD_US_MAP_PROFILE,
  encountersForMap,
  readWildEncounters,
  type EncounterAreaKind,
  type MapKey,
  type WildEncounterArea,
  type WildEncounterSet
} from '@gen3/rom-maps'
import {
  applyEncounterWrite,
  invertEncounterWrite,
  legacyMapPath,
  planEncounterEditAt,
  planEncounterEntryAdd,
  readLegacyMap,
  readWildEncounterJson,
  type EncounterEntryRecord,
  type EncounterFieldsRecord,
  type EncounterWritePlan,
  type LegacyMap,
  type SymbolRegistry,
  type WildEncounterFile
} from '@gen3/expansion'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'
import type { ProjectEncounterImportPlan, ProjectEncounterImportReport } from '@gen3/contracts'

/**
 * Bringing a ROM's wild encounters into a source project.
 *
 * The companion to `expansion-import.ts`, and it exists because that importer
 * deliberately brings across none of this: encounters are not part of a map
 * header in a ROM, they live in one global list keyed by `(group, number)`,
 * so a map can be imported perfectly and still have empty grass. Thirty-six of
 * this hack's maps are in the project already and not one of them has a wild
 * Pokémon.
 *
 * Two facts shaped everything here.
 *
 * **Species numbers do not survive the trip, and matching them by value is
 * silently catastrophic.** A Gen 3 ROM numbers species in National Dex order
 * with twenty-five placeholder slots — the "Old Unown" block — occupying 252
 * to 276, so Hoenn starts at 277. pokeemerald-expansion deleted those
 * placeholders, so its `SPECIES_TREECKO` is 252. Every Hoenn species is
 * therefore off by exactly the size of that hole: ROM 286 is POOCHYENA and
 * this project's constant with the value 286 is `SPECIES_BRELOOM`. Writing
 * that constant builds, passes review, and is only discovered by walking into
 * the grass. So the bridge here is the *name* the ROM itself stores in
 * `gSpeciesNames`, looked up against the project's own `SPECIES_*` constants;
 * a name that does not match one of them is reported as a number and its whole
 * table is refused rather than filled with a guess.
 *
 * **A short table is worse than no table.** `ChooseWildMonIndex_Land` picks an
 * index from 0 to 11 before it looks at the array, so a table with fewer
 * entries than the `fields` block declares reads past its end in game. Slot
 * counts come from the project's own `fields` block — never from 12/5/5/10 —
 * and an area the ROM cannot fill to that length is refused, not padded.
 */

/** Every project map constant one ROM map could be written to. */
export interface EncounterImportRequest {
  /**
   * The ROM on disk, because the map correspondence lives beside it.
   *
   * `expansion-import.ts` records `group.number` → `MAP_*` in the migration
   * ledger, `<rom>.migration.json`, and that is the only durable record of
   * which project map a ROM map became. Re-deriving it from names would mint a
   * second correspondence that disagreed with the first the moment a name
   * collided and the import fell back to a `_2` suffix.
   */
  readonly romPath: string
  /** ROM maps to import. Omitted means every map the ledger names. */
  readonly maps?: readonly MapKey[]
  /**
   * `"1.5"` → the `base_label` of the header to overwrite.
   *
   * Only consulted for a map the project holds several headers for. Altering
   * Cave has nine, one per run-time variable value, and picking one of them on
   * a caller's behalf would overwrite an arbitrary eighth of a feature.
   */
  readonly headers?: Readonly<Record<string, string>>
}

export interface ImportedSlot {
  /** `SPECIES_POOCHYENA` — the project's constant, never a number. */
  readonly species: string
  readonly minLevel: number
  readonly maxLevel: number
}

export interface ImportedArea {
  /** The JSON's own type name, `land_mons`, taken from its `fields` block. */
  readonly type: string
  readonly encounterRate: number
  readonly mons: readonly ImportedSlot[]
}

export interface EncounterImportTarget {
  readonly map: MapKey
  /** `MAP_ROUTE101`, from the ledger. */
  readonly mapId: string
  /** The project directory the ledger recorded, for saying which map this is. */
  readonly directory: string
  /** `gWildMonHeaders:12`, or null when the project has no entry for this map yet. */
  readonly entryKey: string | null
  /** The header's `base_label`, existing or the one an add will mint. */
  readonly baseLabel: string
  /** True when this overwrites a table the project already had. */
  readonly replaces: boolean
  readonly areas: readonly ImportedArea[]
  /** Types the project entry holds that this import does not write. */
  readonly untouched: readonly string[]
  readonly notes: readonly string[]
}

export interface EncounterImportPlan {
  readonly targets: readonly EncounterImportTarget[]
  /** Maps and areas that were not imported, each saying what was found. */
  readonly refusals: readonly string[]
  readonly notes: readonly string[]
  /** ROM species numbers no project constant could be matched to, once each. */
  readonly unresolvedSpecies: readonly number[]
  /**
   * Whether a ROM species number means the same species as the project's
   * constant holding that value.
   *
   * False for every stock pairing of an Emerald ROM with expansion, and the
   * single most useful thing this plan reports: it is the difference between
   * "this import is a copy" and "this import is a translation".
   */
  readonly numberingAligned: boolean
}

export interface EncounterImportReport {
  /** Entry keys written, in the order they were written. */
  readonly written: readonly string[]
  readonly added: number
  readonly replaced: number
}

export class EncounterImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EncounterImportError'
  }
}

/**
 * Plans an encounter import, writing nothing.
 *
 * Everything that can go wrong is decided here and reported as a refusal
 * naming what was actually found — an unnamed map, a map with nine headers, a
 * species the project has no constant for. A commit then has no judgement left
 * to make, which is what lets the whole thing be shown to a person first.
 */
export function planEncounterImport(
  rom: RomImage,
  session: ExpansionDocumentSession,
  request: EncounterImportRequest
): EncounterImportPlan {
  const ledger = ledgerFor(request.romPath)
  const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)

  const notes: string[] = []
  const refusals: string[] = []
  for (const issue of table.issues) notes.push(`The ROM's encounter table: ${issue.detail}`)

  const file = session.encounters
  const species = speciesBridge(rom, session.encounterSymbols)
  if (!species.located) {
    notes.push(
      'This ROM does not hold a species name table where an Emerald build does, so no species ' +
        'could be matched by name and every table is refused'
    )
  }

  const keys = request.maps ?? Object.keys(ledger.maps).map(parseKey)
  const targets: EncounterImportTarget[] = []
  const unresolved = new Set<number>()
  let translated = 0

  for (const key of keys) {
    const legacyKey = `${key.group}.${key.number}`
    const name = ledger.maps[legacyKey]
    if (!name) {
      refusals.push(
        `Map ${legacyKey} is not in ${legacyMapPath(request.romPath)}, so nothing records which ` +
          `project map it became; import the map itself first`
      )
      continue
    }

    const set = encountersForMap(table, key)
    if (!set) {
      notes.push(`${name.id} has no encounter table in the ROM, so there was nothing to import`)
      continue
    }

    const chosen = chooseEntry(file, name.id, request.headers?.[legacyKey])
    if (typeof chosen === 'string') {
      refusals.push(chosen)
      continue
    }

    const built = buildAreas(set, file, species, refusals, unresolved, name.id)
    translated += built.translated
    if (built.areas.length === 0) {
      refusals.push(`${name.id} imported no areas, so its entry was left as it is`)
      continue
    }

    targets.push({
      map: key,
      mapId: name.id,
      directory: name.directory,
      entryKey: chosen ? `${chosen.groupLabel}:${chosen.index}` : null,
      baseLabel: chosen ? chosen.baseLabel : labelFor(name.id),
      replaces: chosen !== null,
      areas: built.areas,
      // Left alone rather than deleted. The ROM reader reports "this map has no
      // water table" and "this map's water pointer did not resolve" as the same
      // null, so removing a project table on that evidence would throw away a
      // real table because of a pointer this tool failed to follow.
      untouched: chosen
        ? chosen.areas
            .map((area) => area.type)
            .filter((type) => !built.areas.some((area) => area.type === type))
        : [],
      notes: built.notes
    })
  }

  for (const target of targets) {
    if (target.untouched.length > 0) {
      notes.push(
        `${target.mapId} keeps its ${target.untouched.join(' and ')}, which the ROM's table for ` +
          `that map does not have; remove them by hand if the ROM is meant to be the whole answer`
      )
    }
  }

  const aligned = translated === 0
  if (!aligned) {
    notes.push(
      `${translated} slots name a species whose ROM number is a different species in this ` +
        `project; they were matched by the name the ROM stores, not by their number`
    )
  }

  return {
    targets,
    refusals: [...new Set(refusals)],
    notes: [...new Set(notes)],
    unresolvedSpecies: [...unresolved].sort((a, b) => a - b),
    numberingAligned: aligned
  }
}

/**
 * Writes a planned import through `encounter-write.ts`.
 *
 * One file, several entries, so the plans are made and applied one at a time:
 * each `EncounterWritePlan` carries the bytes it expects to find, and the
 * second plan's `before` is what the first one wrote. Planning them all up
 * front would give every one of them the *original* file as its precondition,
 * and the second would refuse to apply.
 *
 * Indices survive that sequence because `planEncounterEntryAdd` appends: a new
 * entry lands past every index this plan recorded, so an entry key planned
 * before an add is still the same entry after it.
 */
export function commitEncounterImport(
  session: ExpansionDocumentSession,
  plan: EncounterImportPlan
): EncounterImportReport {
  return projectWrites.writeSync(session.rootPath, 'commitEncounterImport', () => {
    if (plan.targets.length === 0) {
      throw new EncounterImportError('This plan has no encounters to import')
    }

    const root = session.rootPath
    const applied: EncounterWritePlan[] = []
    const written: string[] = []
    let added = 0
    let replaced = 0

    try {
      for (const target of plan.targets) {
        let entryKey = target.entryKey

        if (entryKey === null) {
          const add = planEncounterEntryAdd(root, target.mapId)
          applyEncounterWrite(add)
          applied.push(add)
          entryKey = appendedEntryKey(root, target.mapId)
          added += 1
        } else {
          replaced += 1
        }

        const at = splitKey(entryKey)
        const fill = planEncounterEditAt(
          root,
          at.groupLabel,
          at.index,
          `Import ${target.mapId} encounters from the ROM`,
          (entry) => {
            for (const area of target.areas) {
              entry[area.type] = {
                encounter_rate: area.encounterRate,
                mons: area.mons.map((mon) => ({
                  min_level: mon.minLevel,
                  max_level: mon.maxLevel,
                  species: mon.species
                }))
              }
            }
          }
        )
        applyEncounterWrite(fill)
        applied.push(fill)
        written.push(entryKey)
      }
    } catch (cause) {
      // Unwound newest first, so each inverse finds exactly the bytes its forward
      // plan wrote. A partly imported file is the worst outcome available here:
      // the project would be neither what it was nor what it was meant to become,
      // and nothing on disk would say which maps had made it across.
      for (const done of [...applied].reverse()) applyEncounterWrite(invertEncounterWrite(done))
      session.invalidate()
      throw new EncounterImportError(
        `Nothing was imported: ${(cause as Error).message}. The file was put back as it was.`
      )
    }

    // One undo entry for one action, the way a relink is one action. Recorded
    // rather than applied because the writes already happened above — `record`
    // is the session's door for work that writes through its own path.
    session.record(batchPlan(`Import encounters for ${plan.targets.length} maps`, applied))
    return { written, added, replaced }
  })
}

/**
 * The ledger, refusing rather than guessing when it is not there.
 *
 * `readLegacyMap` returns an empty ledger for a ROM never imported from, which
 * is right for the map importer — it is about to mint names — and wrong here,
 * because an empty ledger would make every map "not imported yet" and this
 * would report nothing to do rather than reporting that it cannot tell.
 */
function ledgerFor(romPath: string): LegacyMap {
  let ledger: LegacyMap
  try {
    ledger = readLegacyMap(romPath, createHash('sha1').update(readFileSync(romPath)).digest('hex'))
  } catch (cause) {
    throw new EncounterImportError((cause as Error).message)
  }

  if (Object.keys(ledger.maps).length === 0) {
    throw new EncounterImportError(
      `${legacyMapPath(romPath)} names no maps, so nothing records which project map each ROM ` +
        `map became. Import the maps from this ROM first, or point at the ROM copy their import ` +
        `was run against — the ledger is refused outright against a different image.`
    )
  }

  return ledger
}

/**
 * Which project header this ROM map's table belongs in.
 *
 * Null means the project has no entry for the map and one has to be added.
 * A string is a refusal: several headers share the map position and no caller
 * said which, and choosing would overwrite one of nine tables at random.
 */
function chooseEntry(
  file: WildEncounterFile,
  mapId: string,
  baseLabel: string | undefined
): EncounterEntryRecord | string | null {
  const entries = file.byMap.get(mapId) ?? []
  if (entries.length === 0) return null
  if (entries.length === 1 && baseLabel === undefined) return entries[0]

  if (baseLabel !== undefined) {
    const found = entries.find((entry) => entry.baseLabel === baseLabel)
    if (found) return found
    return (
      `${mapId} has no header called ${baseLabel}; it has ` +
      entries.map((entry) => entry.baseLabel).join(', ')
    )
  }

  return (
    `${mapId} has ${entries.length} headers in this project — ` +
    `${entries.map((entry) => entry.baseLabel).join(', ')} — and nothing said which one this ` +
    `ROM table replaces`
  )
}

interface BuiltAreas {
  readonly areas: readonly ImportedArea[]
  readonly notes: readonly string[]
  /** Slots whose species number means something else in this project. */
  readonly translated: number
}

/**
 * The ROM's four areas as tables the project's own `fields` block accepts.
 *
 * The JSON type names come from that block rather than from a constant here,
 * so a project that renamed or added a type is followed instead of overruled.
 * An area the block does not declare has nowhere to go and is refused: writing
 * `land_mons` into a file whose generator has never heard of it produces a
 * header with no land encounters and no error.
 */
function buildAreas(
  set: WildEncounterSet,
  file: WildEncounterFile,
  species: SpeciesBridge,
  refusals: string[],
  unresolved: Set<number>,
  mapId: string
): BuiltAreas {
  const areas: ImportedArea[] = []
  const notes: string[] = []
  let translated = 0

  const romAreas: readonly (readonly [EncounterAreaKind, WildEncounterArea | null])[] = [
    ['land', set.land],
    ['water', set.water],
    ['rockSmash', set.rockSmash],
    ['fishing', set.fishing]
  ]

  for (const [kind, area] of romAreas) {
    if (!area) continue

    const field = file.fields.find((candidate) => candidate.kind === kind)
    if (!field || field.rates.length === 0) {
      refusals.push(
        `${mapId} has ${kind} encounters in the ROM, but this project's fields block declares ` +
          `no slot distribution for them, so nothing says how long that table has to be`
      )
      continue
    }

    const built = buildArea(area, field, species, mapId, refusals, unresolved)
    if (!built) continue
    translated += built.translated
    for (const note of built.notes) notes.push(note)
    areas.push(built.area)
  }

  return { areas, notes, translated }
}

function buildArea(
  area: WildEncounterArea,
  field: EncounterFieldsRecord,
  species: SpeciesBridge,
  mapId: string,
  refusals: string[],
  unresolved: Set<number>
): { area: ImportedArea; notes: readonly string[]; translated: number } | null {
  const wanted = field.rates.length
  const notes: string[] = []

  // Never padded. The generator turns `encounter_rates` into one cumulative
  // threshold per slot and the engine picks an index against that count before
  // it reads the array, so a table this tool could only fill part of would be
  // read past its end in game — and inventing the rest would put a species in
  // the grass that no ROM ever had there.
  if (area.slots.length < wanted) {
    refusals.push(
      `${mapId}'s ${field.type} has ${area.slots.length} slots in the ROM and this project ` +
        `declares ${wanted}; a short table is read past its end in game, so it was not written`
    )
    return null
  }

  if (area.slots.length > wanted) {
    notes.push(
      `The ROM's ${field.type} has ${area.slots.length} slots and this project declares ` +
        `${wanted}; the last ${area.slots.length - wanted} were dropped`
    )
  }

  const mons: ImportedSlot[] = []
  const missing = new Set<number>()
  let translated = 0

  for (const slot of area.slots.slice(0, wanted)) {
    const resolved = species.constantFor(slot.species)
    if (!resolved) {
      missing.add(slot.species)
      unresolved.add(slot.species)
      continue
    }
    if (resolved.value !== slot.species) translated += 1
    mons.push({ species: resolved.name, minLevel: slot.minLevel, maxLevel: slot.maxLevel })
  }

  if (missing.size > 0) {
    refusals.push(
      `${mapId}'s ${field.type} holds species ${[...missing].sort((a, b) => a - b).join(', ')}, ` +
        `which this project has no constant for; the whole table was refused rather than have a ` +
        `guessed species in it`
    )
    return null
  }

  return {
    area: { type: field.type, encounterRate: area.encounterRate, mons },
    notes,
    translated
  }
}

interface ResolvedSpecies {
  readonly name: string
  /** What the project's constant is worth, which is rarely the ROM's number. */
  readonly value: number
}

interface SpeciesBridge {
  /** Null when the ROM's name for that species matches no project constant. */
  readonly constantFor: (species: number) => ResolvedSpecies | null
  /** False when the ROM holds no species name table this could read. */
  readonly located: boolean
}

/**
 * ROM species number to project constant, through the name the ROM stores.
 *
 * The ROM's `gSpeciesNames` is eleven bytes per species of Gen 3 text, and it
 * is the only thing in the image that says what a species number *means*.
 * Matching that against the project's own `SPECIES_*` constants gets 386 of
 * vanilla Emerald's 411 species; the twenty-five that miss are the Old Unown
 * placeholders at 252 to 276, which decode to a single `?` and are not species
 * any encounter table ever names.
 *
 * The table's address is taken from the anchored table profile rather than
 * assumed, so a hack that repointed it is followed.
 */
function speciesBridge(rom: RomImage, registry: SymbolRegistry): SpeciesBridge {
  const source = EMERALD_US_TABLE_PROFILE.tables.species.sources.find(
    (candidate) => candidate.id === 'names'
  )
  const stride = source?.entryStride ?? 0
  if (!source || stride <= 0) return { constantFor: () => null, located: false }

  const { resolved } = resolveTableAnchor(rom, {
    symbol: source.symbol,
    baselineAddress: (0x0800_0000 + source.romOffset) >>> 0,
    referenceSites: source.referenceSites ?? []
  })
  const base = resolved?.offset ?? source.romOffset
  if (base + stride > rom.size) return { constantFor: () => null, located: false }

  // A normalised name that two constants share is left unresolvable rather
  // than settled by declaration order: two names collapsing to one spelling
  // means this bridge cannot tell them apart, and picking the first is the
  // guess the whole design is avoiding.
  const byName = new Map<string, ResolvedSpecies | null>()
  for (const [name, value] of registry.values) {
    if (!name.startsWith('SPECIES_')) continue
    const key = normalise(name.slice('SPECIES_'.length))
    if (key === '') continue
    byName.set(key, byName.has(key) ? null : { name, value })
  }

  const cache = new Map<number, ResolvedSpecies | null>()

  return {
    located: true,
    constantFor: (speciesNumber: number): ResolvedSpecies | null => {
      const cached = cache.get(speciesNumber)
      if (cached !== undefined) return cached

      const at = base + speciesNumber * stride
      let found: ResolvedSpecies | null = null
      if (speciesNumber >= 0 && at + stride <= rom.size) {
        found = byName.get(normalise(decodeGen3WesternText(rom.readBytes(at, stride)))) ?? null
      }

      cache.set(speciesNumber, found)
      return found
    }
  }
}

/**
 * One spelling for `NIDORAN♀` and `SPECIES_NIDORAN_F`.
 *
 * The two gender signs are turned into the letters the constants use before
 * punctuation is dropped, because dropping them first collapses both Nidoran
 * onto one name — and both live in real encounter tables, so an ambiguity
 * there would refuse the Safari Zone rather than import it.
 */
function normalise(name: string): string {
  return name
    .replace(/♂/g, 'M')
    .replace(/♀/g, 'F')
    .replace(/[^A-Za-z0-9]+/g, '')
    .toUpperCase()
}

/** The entry an add just appended, found by the map it was added for. */
function appendedEntryKey(rootPath: string, mapId: string): string {
  const file = readWildEncounterJson(rootPath)
  const entries = file.byMap.get(mapId) ?? []
  const appended = entries[entries.length - 1]
  if (!appended) {
    throw new EncounterImportError(
      `An entry was added for ${mapId} and the file does not hold it; the write did not land`
    )
  }
  return `${appended.groupLabel}:${appended.index}`
}

/** `gWildMonHeaders:12` back into its two parts, split at the last colon. */
function splitKey(entryKey: string): { groupLabel: string; index: number } {
  const at = entryKey.lastIndexOf(':')
  const index = Number.parseInt(entryKey.slice(at + 1), 10)
  if (at <= 0 || !Number.isInteger(index)) {
    throw new EncounterImportError(`${entryKey} is not an encounter entry key`)
  }
  return { groupLabel: entryKey.slice(0, at), index }
}

/** `"1.5"` back into a ROM map key. */
function parseKey(legacyKey: string): MapKey {
  const [group, number] = legacyKey.split('.')
  return { group: Number.parseInt(group, 10), number: Number.parseInt(number, 10) }
}

/** `MAP_ROUTE101` → `gRoute101`, matching what an added entry is labelled. */
function labelFor(mapId: string): string {
  const bare = mapId.replace(/^MAP_/, '').toLowerCase()
  return `g${bare.replace(/(^|_)([a-z0-9])/g, (_, __, letter: string) => letter.toUpperCase())}`
}

/* -------------------------------------------------------------------------- */
/* The channel layer                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The plan in the shape the renderer takes, and the ROM loaded from its path.
 *
 * Kept beside the planner rather than in a separate adapter because the two
 * shapes are one edit apart, and a reader comparing them should not have to
 * open two files to see that nothing is being reinterpreted on the way across.
 */
export function planProjectEncounterImport(
  session: ExpansionDocumentSession,
  request: {
    readonly romPath: string
    readonly maps?: readonly { readonly group: number; readonly number: number }[]
    readonly headers?: Readonly<Record<string, string>>
  }
): ProjectEncounterImportPlan {
  let plan: EncounterImportPlan
  try {
    plan = planEncounterImport(romAt(request.romPath), session, {
      romPath: request.romPath,
      ...(request.maps === undefined ? {} : { maps: request.maps.map(toMapKey) }),
      ...(request.headers === undefined ? {} : { headers: request.headers })
    })
  } catch (cause) {
    // The common failure is a real one worth spelling out rather than throwing:
    // the ledger lives beside the ROM and refuses on a SHA-1 mismatch, so
    // opening a different copy of the same hack reports "no maps" and looks
    // like the import is broken.
    return {
      status: 'unavailable',
      reason: cause instanceof Error ? cause.message : 'The encounter import could not be planned',
      targets: [],
      refusals: [],
      notes: [],
      unresolvedSpecies: [],
      numberingAligned: false
    }
  }

  return {
    status: 'ready',
    reason: '',
    targets: plan.targets.map((target) => ({
      group: target.map.group,
      number: target.map.number,
      mapId: target.mapId,
      directory: target.directory,
      entryKey: target.entryKey,
      baseLabel: target.baseLabel,
      replaces: target.replaces,
      areas: target.areas.map((area) => ({
        type: area.type,
        encounterRate: area.encounterRate,
        slots: area.mons.length
      })),
      untouched: [...target.untouched],
      notes: [...target.notes]
    })),
    refusals: [...plan.refusals],
    notes: [...plan.notes],
    unresolvedSpecies: [...plan.unresolvedSpecies],
    numberingAligned: plan.numberingAligned
  }
}

export function commitProjectEncounterImport(
  session: ExpansionDocumentSession,
  request: {
    readonly romPath: string
    readonly maps?: readonly { readonly group: number; readonly number: number }[]
    readonly headers?: Readonly<Record<string, string>>
  }
): ProjectEncounterImportReport {
  // Re-planned here rather than carried from the preview, because the plan
  // holds resolved species and levels for every slot and shipping that through
  // the renderer and back would let a caller hand back something the ROM never
  // said.
  const plan = planEncounterImport(romAt(request.romPath), session, {
    romPath: request.romPath,
    ...(request.maps === undefined ? {} : { maps: request.maps.map(toMapKey) }),
    ...(request.headers === undefined ? {} : { headers: request.headers })
  })
  const report = commitEncounterImport(session, plan)
  return { written: [...report.written], added: report.added, replaced: report.replaced }
}

function toMapKey(entry: { readonly group: number; readonly number: number }): MapKey {
  return { group: entry.group, number: entry.number }
}

/** Same two lines `expansion-migration.ts` uses; the ROM is named by its path. */
function romAt(romPath: string): RomImage {
  return RomImage.from(new Uint8Array(readFileSync(romPath)))
}
