import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  numericField,
  readKeyedBlocks,
  readSpecies,
  readTable,
  splitTopLevel,
  stringField,
  type DataRecord,
  type DataTable,
  type TableKind
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Species, items, moves and abilities, for reading.
 *
 * The four tables a hack spends most of its time in, and the four the project
 * states in a form no reader can fully evaluate. Expansion computes half of
 * what looks numeric — `.genderRatio` is `PERCENT_FEMALE(12.5)`, `.frontPicSize`
 * a ternary on a build flag, `.expYield` a ternary on which generation's yields
 * the project is configured for — so `numericField` returns null for those on
 * purpose, and this payload carries **the source text of every field beside the
 * number where there plainly is one**. A blank cell would read as "this species
 * has no gender ratio", which is false; `PERCENT_FEMALE(12.5)` is true, and is
 * also the string somebody about to edit the file will search for.
 *
 * `unattributed` exists for the other half of the same problem, and it is the
 * thing this domain would otherwise get quietly wrong. A field declared inside
 * `#if P_UPDATED_TYPES >= GEN_6` is not a field the reader can attribute to a
 * name — Marill's `.types` and, because the split also swallows what follows
 * `#endif`, its `.catchRate` — and 36 species declare almost nothing directly
 * because a macro such as `VIVILLON_MISC_INFO(Polar, ...)` fills them in.
 * Reporting those entries as sparse would be a lie about the project; reporting
 * the text verbatim is what the file actually says.
 *
 * Read-only, and there is no write path here on purpose: a species entry is
 * hand-written C with preprocessor branches through it, and writing one back
 * needs a plan of its own rather than a re-emit.
 */

export type ProjectDataTableKind = 'species' | TableKind

/** A field as the file states it, plus the number when it plainly is one. */
export interface ProjectDataFieldValue {
  /** `genderRatio`, without the leading dot. */
  readonly name: string
  /** The source text: `45`, `PERCENT_FEMALE(12.5)`, `MON_TYPES(TYPE_GRASS, TYPE_POISON)`. */
  readonly text: string
  /** Null wherever the build computes the value; never a guess at one. */
  readonly value: number | null
}

export interface ProjectDataEntry {
  /** `SPECIES_BULBASAUR`. */
  readonly key: string
  /** Empty when the entry names itself with a symbol instead of a string. */
  readonly name: string
  /** The Pokédex entry, item text or move text, joined across its source lines. */
  readonly summary: string
  readonly sourcePath: string
  readonly fields: readonly ProjectDataFieldValue[]
  /**
   * Top-level text inside the entry that belongs to no field name: preprocessor
   * branches, and the entry-filling macros several form families use.
   */
  readonly unattributed: readonly string[]
}

/** How many entries state a field, and how many state it as a plain number. */
export interface ProjectDataFieldCensus {
  readonly name: string
  readonly declaredBy: number
  readonly statedAsNumber: number
}

export interface ProjectDataTableView {
  readonly kind: ProjectDataTableKind
  readonly label: string
  readonly entries: readonly ProjectDataEntry[]
  /** The files read, relative to the project root. */
  readonly sources: readonly string[]
  /** Fields worth showing before the long tail, in the order to show them. */
  readonly headline: readonly string[]
  /** Every field name the table uses, most widely declared first. */
  readonly fields: readonly ProjectDataFieldCensus[]
  readonly notes: readonly string[]
}

export interface ProjectDataTablesView {
  readonly status: 'ready' | 'unavailable'
  readonly reason: string
  readonly tables: readonly ProjectDataTableView[]
}

/**
 * What a session that is not a project reports.
 *
 * These tables are source files, so a ROM has none of them. That is an ordinary
 * state rather than a failure, and it says so the way `MapProblemsReport` does
 * — an unavailable status with a reason — because a thrown error would reach
 * the panel as a red card for the most common case there is.
 */
export const DATA_TABLES_UNAVAILABLE: ProjectDataTablesView = {
  status: 'unavailable',
  reason:
    'Species, items, moves and abilities are read from a pokeemerald-expansion project. Open one to browse them.',
  tables: []
}

const LABELS: Readonly<Record<ProjectDataTableKind, string>> = {
  species: 'Species',
  items: 'Items',
  moves: 'Moves',
  abilities: 'Abilities',
  types: 'Types'
}

/**
 * The key prefix per table, restated rather than imported.
 *
 * The package keeps its own copy private, and this needs one to find the same
 * entries a second time for their raw text. The two have to agree; a
 * disagreement would show as a table whose entries all report no source.
 */
const PREFIXES: Readonly<Record<ProjectDataTableKind, string>> = {
  species: 'SPECIES_',
  items: 'ITEM_',
  moves: 'MOVE_',
  abilities: 'ABILITY_',
  types: 'TYPE_'
}

/**
 * Fields to lead with, chosen so the honest cases are visible immediately.
 *
 * Half of what a species leads with is computed — types, abilities, egg groups
 * and gender ratio are all macros — so a panel that shows these first shows a
 * reader what kind of data this is before they go hunting for a number that is
 * not there.
 */
const HEADLINE: Readonly<Record<ProjectDataTableKind, readonly string[]>> = {
  species: [
    'speciesName',
    'categoryName',
    'types',
    'abilities',
    'baseHP',
    'baseAttack',
    'baseDefense',
    'baseSpAttack',
    'baseSpDefense',
    'baseSpeed',
    'catchRate',
    'expYield',
    'growthRate',
    'genderRatio',
    'eggGroups',
    'eggCycles',
    'friendship',
    'bodyColor',
    'height',
    'weight'
  ],
  items: [
    'name',
    'pluralName',
    'price',
    'pocket',
    'type',
    'sortType',
    'holdEffect',
    'holdEffectParam',
    'flingPower',
    'battleUsage',
    'fieldUseFunc',
    'importance',
    'secondaryId'
  ],
  moves: [
    'name',
    'type',
    'category',
    'power',
    'accuracy',
    'pp',
    'priority',
    'target',
    'effect',
    'contestCategory',
    'contestEffect'
  ],
  abilities: ['name', 'aiRating'],
  types: ['name', 'damageCategory', 'palette']
}

/** The field each table states its display name in. */
const NAME_FIELD: Readonly<Record<ProjectDataTableKind, string>> = {
  species: 'speciesName',
  items: 'name',
  moves: 'name',
  abilities: 'name',
  types: 'name'
}

/**
 * Built once per session and held.
 *
 * Reading and parsing the four tables takes the better part of a second — 1,364
 * species across nine files, then the same files again for their raw text — and
 * the panel asks for them on every mount. Keyed on the session object so it goes
 * when the session does, and nothing here writes, so the only thing that can
 * stale it is an edit made outside the tool.
 */
const cache = new WeakMap<ExpansionDocumentSession, ProjectDataTablesView>()

export function readDataTablesForExpansion(
  session: ExpansionDocumentSession
): ProjectDataTablesView {
  const cached = cache.get(session)
  if (cached) return cached

  const species = readSpecies(session.rootPath)
  const view: ProjectDataTablesView = {
    status: 'ready',
    reason: '',
    tables: [
      toView(session.rootPath, 'species', species, speciesNotes(species)),
      ...(['items', 'moves', 'abilities'] as const).map((kind) =>
        toView(session.rootPath, kind, readTable(session.rootPath, kind), [])
      )
    ]
  }

  cache.set(session, view)
  return view
}

function toView(
  rootPath: string,
  kind: ProjectDataTableKind,
  table: DataTable,
  extraNotes: readonly string[]
): ProjectDataTableView {
  const bodies = rawBodies(rootPath, kind, table)
  const entries = table.records.map((record) =>
    toEntry(kind, record, bodies.get(record.key) ?? null)
  )

  const branching = entries.filter((entry) =>
    entry.unattributed.some((part) => part.startsWith('#'))
  ).length
  const notes = [...extraNotes]
  if (branching > 0) {
    notes.push(
      `${branching} of ${entries.length} entries declare something inside a preprocessor branch. A field written that way belongs to no name the reader can report, so it is shown as source rather than counted as a field — and the field written immediately after the #endif goes the same way.`
    )
  }

  return {
    kind,
    label: LABELS[kind],
    entries,
    sources: table.sources,
    headline: HEADLINE[kind],
    fields: census(entries),
    notes
  }
}

function toEntry(
  kind: ProjectDataTableKind,
  record: DataRecord,
  body: string | null
): ProjectDataEntry {
  const fields: ProjectDataFieldValue[] = []
  for (const [name, text] of record.fields) {
    fields.push({ name, text, value: numericField(record, name) })
  }

  return {
    key: record.key,
    name: stringField(record, NAME_FIELD[kind]) ?? '',
    summary: stringField(record, 'description') ?? '',
    sourcePath: record.sourcePath,
    fields,
    unattributed: body === null ? [] : unattributedParts(body)
  }
}

/**
 * The entry's own text, keyed the way the record list is.
 *
 * A second pass over files the package has already read, which is the price of
 * `DataRecord` carrying interpreted fields rather than the span they came from.
 * Worth paying: without it every entry that a macro fills, and every field a
 * `#if` guards, reads as absent.
 */
function rawBodies(
  rootPath: string,
  kind: ProjectDataTableKind,
  table: DataTable
): Map<string, string> {
  const bodies = new Map<string, string>()

  for (const relative of table.sources) {
    let source: string
    try {
      source = readFileSync(join(rootPath, relative), 'utf8')
    } catch {
      continue
    }
    // First wins, matching how the readers resolve a key declared twice.
    for (const block of readKeyedBlocks(source, PREFIXES[kind])) {
      if (!bodies.has(block.key)) bodies.set(block.key, block.body.text)
    }
  }

  return bodies
}

function unattributedParts(body: string): readonly string[] {
  const parts: string[] = []
  for (const part of splitTopLevel(body)) {
    const text = part.text.trim()
    if (text.length === 0) continue
    if (/^\.\s*[A-Za-z_]\w*\s*=/.test(text)) continue
    parts.push(text)
  }
  return parts
}

function census(entries: readonly ProjectDataEntry[]): readonly ProjectDataFieldCensus[] {
  const declared = new Map<string, number>()
  const numeric = new Map<string, number>()

  for (const entry of entries) {
    for (const field of entry.fields) {
      declared.set(field.name, (declared.get(field.name) ?? 0) + 1)
      if (field.value !== null) numeric.set(field.name, (numeric.get(field.name) ?? 0) + 1)
    }
  }

  return [...declared]
    .map(([name, declaredBy]) => ({
      name,
      declaredBy,
      statedAsNumber: numeric.get(name) ?? 0
    }))
    .sort((a, b) => b.declaredBy - a.declaredBy || a.name.localeCompare(b.name))
}

function speciesNotes(species: ReturnType<typeof readSpecies>): readonly string[] {
  const notes: string[] = []

  const contributing = new Set(species.records.map((record) => record.sourcePath))
  const barren = species.sources.filter((source) => !contributing.has(source))
  if (barren.length > 0) {
    // Shared dex text and shared animation tables live beside the family files
    // and declare no species. Silence here would look like a file that failed.
    notes.push(
      `${barren.length} of the ${species.sources.length} files in the species directory declare no species of their own: ${barren.join(', ')}.`
    )
  }

  if (species.duplicateKeys.length > 0) {
    notes.push(
      `${species.duplicateKeys.length} species are declared more than once, and the first declaration is the one shown: ${species.duplicateKeys.join(', ')}.`
    )
  }

  return notes
}
