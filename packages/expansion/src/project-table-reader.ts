import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type {
  EditorEntity,
  EditorEntitySummary,
  EditorValue,
  EntityPage,
  EntityQuery
} from '@gen3/editor-core'
import { encodeRgbaPngDataUrl } from '@gen3/gba-graphics'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import {
  numericField,
  readSpecies,
  readTable,
  stringField,
  type DataRecord,
  type TableKind
} from './species'
import {
  DataTableWriteError,
  continuationIndentOf,
  dataFieldClassifier,
  describeDataFieldRefusal,
  parseStringMacroField,
  planDataTableWrite,
  renderStringMacroField,
  setDataField,
  setDataFieldExpression,
  type DataFieldEdit,
  type DataFieldValueKind,
  type DataTableKind,
  type DataTableWritePlan
} from './data-table-write'
import { projectSpeciesPic } from './project-trainers'
import { loadSymbolRegistry, resolve, type SymbolRegistry } from './symbols'

/**
 * A project's data tables, in the shape the catalog editors already consume.
 *
 * The ROM side answers `list`, `readEntityById` and an edit preview from
 * `RomTableReader`, and one `CrudEditorWorkspace` renders whatever it is given.
 * This is the same three answers from a pokeemerald-expansion checkout, so a
 * project user gets the instrument the ROM user got rather than a second panel
 * with the same nouns in it.
 *
 * ## The one decision this file exists to make
 *
 * A ROM field is bytes: it is a number, or it is text, and reading it cannot be
 * wrong about which. A project field is *source*, and a quarter of the field
 * statements in these four tables are expressions the build evaluates:
 *
 * ```c
 * .types = MON_TYPES(TYPE_GRASS, TYPE_POISON),
 * .genderRatio = PERCENT_FEMALE(12.5),
 * .baseSpAttack = P_UPDATED_STATS >= GEN_2 ? 35 : 105,
 * ```
 *
 * **Those are shown as the source states them and refused for edit, with the
 * reason.** Never coerced to a number: `PERCENT_FEMALE(12.5)` has a value the
 * build computes, and putting a guess at it in a box would show a person a
 * number the game disagrees with — and then write it back over the macro. The
 * refusal sentence is `data-table-write.ts`'s own, through
 * `describeDataFieldRefusal`, so the reason a form gives is the reason the
 * writer would give.
 *
 * The classification is that module's too (`dataFieldClassifier`). Deciding
 * here what counts as a plain value would be a second opinion about the same
 * text, and the day the two disagreed the form would offer a box over something
 * the writer refuses.
 *
 * ## Which fields are offered at all
 *
 * `EditorAvailability.writableFields` is per editor, not per entry, and the
 * hazard named in `expansion-loose-ends.md` §11 is that **the field name tells
 * you nothing**: `baseHP` is a plain number on 1,320 of 1,328 species and a
 * ternary on the rest. So the offered set is *measured*, not declared — a field
 * is offered when most of the entries that declare it state it in a shape the
 * control can express (see `measureWritableFields`). That leaves `natDexNum`, which is
 * `NATIONAL_DEX_BULBASAUR` on every entry, and `friendship`, which is
 * `STANDARD_FRIENDSHIP` on 1,318 of them, out — a number box cannot show either
 * of those, and replacing text nobody can see is not an informed edit.
 *
 * The residue is the minority entry: Chansey's `baseSpAttack` is offered a box
 * because 99% of species state that field plainly, and typing into it earns the
 * writer's refusal at preview rather than at read. That is the one place this
 * layer is worse than the panel it replaces, and it is a limit of a per-editor
 * `writableFields`, not of what is known here.
 *
 * ## Cost
 *
 * Reading the 11 MB `species_info` directory takes the better part of a second,
 * so a snapshot is held per project root and re-parsed only when one of the
 * files changes — stamped by size and mtime, which catches an edit made through
 * this tool and one made in an editor beside it. A `WeakMap` on the session
 * would catch neither.
 *
 * ## Items and moves
 *
 * Same reader, two more single-file tables (`items.h`, `moves_info.h`), each
 * with its own `FieldMapping` list matched against `struct ItemInfo` and
 * `struct MoveInfo` rather than against species — see the comments on
 * `ITEMS_FIELDS` and `MOVES_FIELDS` for the catalog fields neither struct has
 * a field for, which are left unmapped rather than pointed at an invented name.
 *
 * One thing verified here that the species template did not have occasion to
 * say out loud: the numeric id this reader hands back (`itemId`/`moveId`, like
 * `speciesId`) is **the enum value from the table's constants header**, and
 * the entry's position in the file only where there is no header to ask. It
 * was the position for both, once, and that was wrong in a way nothing caught
 * for a while: `items.h` groups the Poké Ball family by kind rather than by
 * id, so `ITEM_POTION`, declared thirtieth, is `ITEM_POTION = 28`; species
 * diverge just as far once the regional and Mega forms interleave, and Eevee
 * is the 243rd entry of `species_info` and `SPECIES_EEVEE = 133`. `list`
 * already resolved a summary's `numericId` that way for the party pickers, so
 * the two calls disagreed about the same entry until `readEntityById` did too.
 */

/**
 * The catalog editors a project can answer. Others fall through to their ROM
 * answer.
 *
 * Not all of them by this reader: `trainers` is served by
 * `project-trainers.ts`, because a trainer is not a C entry — it is a record in
 * `.party`, another language with its own reader and its own writer. The list
 * lives here because it is what `expansion-tables.ts` asks before choosing one,
 * and two lists would let a table be offered without a reader behind it.
 */
export const PROJECT_TABLE_EDITOR_IDS: readonly string[] = [
  'species',
  'items',
  'moves',
  'trainers',
  'abilities',
  'types'
]

/**
 * Where each table's constants are declared, for the number a summary carries.
 *
 * A row's position in its data file is not its value: `ITEM_POTION` is the
 * 30th entry of `items.h` and is 28, because the file groups Poké Balls by
 * kind. The party editor's pickers need the value, so a summary states it,
 * resolved through the constants header rather than counted.
 *
 * Abilities and types both happen to declare their entries in the same order
 * their `constants/` enum does, so `entry.index` and this resolved value agree
 * for them today — but a summary's `numericId` is still resolved, never
 * counted, because agreeing today is not a guarantee and a picker asking for
 * `TYPE_STEEL`'s value should get the enum's answer, not a coincidence of file
 * order. `types`' constants are in `pokemon.h`, not a `types.h` — Gen III never
 * split them out, and `TYPE_*` sits beside `SPECIES_*` and friends there.
 */
const CONSTANTS_HEADER: Readonly<Record<string, string>> = {
  species: 'species.h',
  items: 'items.h',
  moves: 'moves.h',
  abilities: 'abilities.h',
  types: 'pokemon.h'
}

const SPECIES_DIRECTORY = 'src/data/pokemon/species_info'

/**
 * Where the single-file tables live, restated from `species.ts` for the same
 * reason `data-table-write.ts` restates them: this module and the writer both
 * have to agree on the same paths for the same keys, and a copy that drifted
 * would show up as a key this reader lists that the writer calls undeclared.
 */
const FLAT_TABLE_FILES: Readonly<Record<TableKind, string>> = {
  items: 'src/data/items.h',
  moves: 'src/data/moves_info.h',
  abilities: 'src/data/abilities.h',
  types: 'src/data/types_info.h'
}

/* -------------------------------------------------------------------------- */
/* What one editor field is, and where it comes from                          */
/* -------------------------------------------------------------------------- */

/**
 * How a project field reaches an editor control.
 *
 * `number` is an integer box: it can only show a number, so it is offered only
 * where the file states one. `symbol` is a text box over a single token —
 * `GROWTH_MEDIUM_SLOW`, `ITEM_ORAN_BERRY` — which is what the reference
 * controls render for a string value. `text` is a string macro
 * (`_("Bulbasaur")`, `COMPOUND_STRING("Seed…")`) and is refused by default:
 * renaming is a whole-text replacement, not a value edit, and this reader has
 * no way to know a renamed species does not also need `sSpeciesToPokedexNum`
 * or a front-pic symbol updated by hand. `stringEditable` marks the fields
 * where that is not true — flavour text with nothing else in the file naming
 * it — and is edited by unwrapping and re-wrapping the string macro itself
 * (`parseStringMacroField` / `renderStringMacroField`), never by replacing an
 * identifier. `boolean` is the `TRUE`/`FALSE` pair.
 */
type FieldShape = 'number' | 'symbol' | 'text' | 'boolean'

interface FieldMapping {
  /** The key `@gen3/editor-catalog` gave the field. */
  readonly key: string
  /** The field the C entry declares, without its leading dot. */
  readonly source: string
  readonly shape: FieldShape
  /**
   * True when several editor fields read one source statement.
   *
   * `MON_TYPES(TYPE_GRASS, TYPE_POISON)` is one value covering `type1Id` and
   * `type2Id`, so neither can be written on its own: an edit would have to
   * replace the whole macro, which is the expression hatch and not a field
   * edit. Both boxes show the macro and both refuse.
   */
  readonly shared?: true
  /**
   * A `shape: 'text'` field whose whole value is a string macro this reader
   * may unwrap, edit and re-wrap — see the type's own comment. Ignored on
   * every other shape.
   */
  readonly stringEditable?: true
}

/**
 * Where a `COMPOUND_STRING` that has to grow a second line indents it, when
 * the field being edited did not already have a continuation line of its own
 * to read the indent from. Every multi-line one in `species_info` indents
 * four spaces past its own `.field =`, which sits eight spaces in.
 */
const STRING_FIELD_CONTINUATION_INDENT = '            '

const SPECIES_FIELDS: readonly FieldMapping[] = [
  { key: 'name', source: 'speciesName', shape: 'text' },
  { key: 'category', source: 'categoryName', shape: 'text', stringEditable: true },
  { key: 'description', source: 'description', shape: 'text', stringEditable: true },
  { key: 'nationalDex', source: 'natDexNum', shape: 'number' },
  { key: 'type1Id', source: 'types', shape: 'symbol', shared: true },
  { key: 'type2Id', source: 'types', shape: 'symbol', shared: true },
  { key: 'bodyColorId', source: 'bodyColor', shape: 'symbol' },
  { key: 'noFlip', source: 'noFlip', shape: 'boolean' },
  { key: 'hp', source: 'baseHP', shape: 'number' },
  { key: 'attack', source: 'baseAttack', shape: 'number' },
  { key: 'defense', source: 'baseDefense', shape: 'number' },
  { key: 'speed', source: 'baseSpeed', shape: 'number' },
  { key: 'specialAttack', source: 'baseSpAttack', shape: 'number' },
  { key: 'specialDefense', source: 'baseSpDefense', shape: 'number' },
  { key: 'catchRate', source: 'catchRate', shape: 'number' },
  { key: 'expYield', source: 'expYield', shape: 'number' },
  { key: 'evYieldHp', source: 'evYield_HP', shape: 'number' },
  { key: 'evYieldAttack', source: 'evYield_Attack', shape: 'number' },
  { key: 'evYieldDefense', source: 'evYield_Defense', shape: 'number' },
  { key: 'evYieldSpeed', source: 'evYield_Speed', shape: 'number' },
  { key: 'evYieldSpecialAttack', source: 'evYield_SpAttack', shape: 'number' },
  { key: 'evYieldSpecialDefense', source: 'evYield_SpDefense', shape: 'number' },
  { key: 'commonItemId', source: 'itemCommon', shape: 'symbol' },
  { key: 'rareItemId', source: 'itemRare', shape: 'symbol' },
  { key: 'ability1Id', source: 'abilities', shape: 'symbol', shared: true },
  { key: 'ability2Id', source: 'abilities', shape: 'symbol', shared: true },
  { key: 'growthRateId', source: 'growthRate', shape: 'symbol' },
  { key: 'genderRatio', source: 'genderRatio', shape: 'number' },
  { key: 'eggCycles', source: 'eggCycles', shape: 'number' },
  { key: 'friendship', source: 'friendship', shape: 'number' },
  { key: 'eggGroup1Id', source: 'eggGroups', shape: 'symbol', shared: true },
  { key: 'eggGroup2Id', source: 'eggGroups', shape: 'symbol', shared: true },
  { key: 'safariZoneFleeRate', source: 'safariZoneFleeRate', shape: 'number' },
  { key: 'height', source: 'height', shape: 'number' },
  { key: 'weight', source: 'weight', shape: 'number' },
  { key: 'pokemonScale', source: 'pokemonScale', shape: 'number' },
  { key: 'pokemonOffset', source: 'pokemonOffset', shape: 'number' },
  { key: 'trainerScale', source: 'trainerScale', shape: 'number' },
  { key: 'trainerOffset', source: 'trainerOffset', shape: 'number' }
]

/**
 * `struct ItemInfo` (`include/item.h`), matched against the catalog's `items`
 * fields (`packages/editor-catalog/src/index.ts`).
 *
 * Two of the catalog's fields have no counterpart here and are left out of
 * this list rather than pointed at an invented source name:
 * `registrability` was a vanilla byte this struct never carried, and
 * `battleUse` was vanilla's separate battle-use function pointer — expansion
 * folds that into `.effect` (a pointer to an effect-parameter table) and
 * `.battleUsage` (the enum id), neither of which is a function to reference.
 * An entry for either would report "does not state" on every item, which is
 * true but implies the reader looked for a field the schema simply does not
 * have; leaving them unmapped means the value comes back absent instead,
 * which is what an absent concept should look like.
 */
const ITEMS_FIELDS: readonly FieldMapping[] = [
  { key: 'name', source: 'name', shape: 'text' },
  { key: 'description', source: 'description', shape: 'text' },
  { key: 'pocket', source: 'pocket', shape: 'symbol' },
  { key: 'price', source: 'price', shape: 'number' },
  { key: 'importance', source: 'importance', shape: 'symbol' },
  { key: 'itemType', source: 'type', shape: 'symbol' },
  { key: 'secondaryId', source: 'secondaryId', shape: 'symbol' },
  { key: 'holdEffect', source: 'holdEffect', shape: 'symbol' },
  { key: 'parameter', source: 'holdEffectParam', shape: 'number' },
  { key: 'battleUsage', source: 'battleUsage', shape: 'symbol' },
  { key: 'fieldUse', source: 'fieldUseFunc', shape: 'symbol' }
]

/**
 * `struct MoveInfo` (`include/move.h`), matched against the catalog's `moves`
 * fields.
 *
 * `secondaryEffectChance` and `flags` are left unmapped for the same reason
 * as `items`' two gaps: expansion moved a secondary effect's chance inside
 * `.additionalEffects[]`, one struct per effect rather than one field on the
 * move, and split the old flag byte into two dozen named booleans
 * (`.makesContact`, `.ignoresProtect`, …). Neither is a single field this
 * reader's flat field-per-statement model can address; a value edit over
 * either would mean choosing which nested entry or which boolean the number
 * meant, which is a decision for the file, not a box.
 */
const MOVES_FIELDS: readonly FieldMapping[] = [
  { key: 'name', source: 'name', shape: 'text' },
  { key: 'description', source: 'description', shape: 'text' },
  { key: 'type', source: 'type', shape: 'symbol' },
  { key: 'power', source: 'power', shape: 'number' },
  { key: 'accuracy', source: 'accuracy', shape: 'number' },
  { key: 'pp', source: 'pp', shape: 'number' },
  { key: 'priority', source: 'priority', shape: 'number' },
  { key: 'effect', source: 'effect', shape: 'symbol' },
  { key: 'target', source: 'target', shape: 'symbol' },
  { key: 'animation', source: 'battleAnimScript', shape: 'symbol' }
]

/**
 * `struct AbilityInfo` (`include/pokemon.h`), matched against the catalog's
 * `abilities` fields.
 *
 * The catalog's `behavior` field has no counterpart here, for the same reason
 * `items`' `registrability`/`battleUse` do not: Gen III abilities carry no data
 * field for "what an ability does" — that dispatch lives in a `switch` on the
 * `ABILITY_*` constant itself, inside the battle engine's C, not in a value
 * this struct states. `aiRating` and the seven `cantBe*`/`breakable` booleans
 * are real fields this struct has, but the catalog does not offer a control
 * for any of them yet, so — the same rule as `behavior` in reverse — none of
 * them appears in this list: a `FieldMapping` with no catalog field behind it
 * would resolve and never be seen, which is a key this reader would carry for
 * no reason a caller could act on.
 */
const ABILITIES_FIELDS: readonly FieldMapping[] = [
  { key: 'name', source: 'name', shape: 'text' },
  { key: 'description', source: 'description', shape: 'text' }
]

/**
 * `struct TypeInfo` (`include/data.h`), matched against the catalog's `types`
 * fields.
 *
 * `matchups` has no counterpart here: a type's effectiveness against the other
 * twenty is `gTypeEffectivenessTable`, a second array in the same file keyed
 * the same way `gTypesInfo` is (see `TABLE_SCAN_FROM` in `species.ts`) but
 * twenty-one values to one field, which this reader's one-field-per-statement
 * model cannot address as a single edit. `icon` has no counterpart either —
 * `.paletteTMHM` points at a palette, not at the icon graphic itself, and
 * nothing in this struct states one.
 */
const TYPES_FIELDS: readonly FieldMapping[] = [
  { key: 'name', source: 'name', shape: 'text' },
  { key: 'damageClass', source: 'damageCategory', shape: 'symbol' },
  { key: 'palette', source: 'palette', shape: 'number' }
]

/**
 * Which mapped-field list, which name field and which derived id key an
 * editor reads through — the only per-table knowledge outside the loader.
 *
 * `nameField` is the source statement a listing reads its label from:
 * `speciesName` on species, plain `name` on items, moves, abilities and types,
 * all wrapped in a string macro the same way. `idKey` is the values key that
 * carries the entry's position in the file — see the comment on
 * `readEntityById` for why that is not the same thing as the project's enum
 * value for it.
 */
interface TableSchema {
  readonly fields: readonly FieldMapping[]
  readonly nameField: string
  readonly idKey: string
}

const TABLE_SCHEMAS: Readonly<Record<string, TableSchema>> = {
  species: { fields: SPECIES_FIELDS, nameField: 'speciesName', idKey: 'speciesId' },
  items: { fields: ITEMS_FIELDS, nameField: 'name', idKey: 'itemId' },
  moves: { fields: MOVES_FIELDS, nameField: 'name', idKey: 'moveId' },
  abilities: { fields: ABILITIES_FIELDS, nameField: 'name', idKey: 'abilityId' },
  types: { fields: TYPES_FIELDS, nameField: 'name', idKey: 'typeId' }
}

function schemaFor(editorId: string): TableSchema {
  const schema = TABLE_SCHEMAS[editorId]
  if (!schema)
    throw new DataTableWriteError(`No project reader is built for the ${editorId} table yet`)
  return schema
}

/** One editor field, resolved against one entry. */
export interface ProjectEntityField {
  readonly key: string
  /** The C field it was read from, without its leading dot. */
  readonly source: string
  /** The value as the file writes it; empty when the entry does not state it. */
  readonly text: string
  /** What the control receives: a number, the source text, or a boolean. */
  readonly value: EditorValue
  readonly valueKind: DataFieldValueKind
  readonly editable: boolean
  /** Why not, when it is not; empty when it is. */
  readonly reason: string
}

export interface ProjectTableAvailability {
  readonly status: 'ready' | 'unavailable'
  readonly entityCount: number
  readonly writableFields: readonly string[]
  readonly reason: string
}

/* -------------------------------------------------------------------------- */
/* The snapshot                                                               */
/* -------------------------------------------------------------------------- */

interface EntrySnapshot {
  readonly index: number
  readonly record: DataRecord
  readonly label: string
  readonly revision: string
  /** Everything a search should match: the label, the key and every value. */
  readonly haystack: string
}

interface TableSnapshot {
  readonly stamp: string
  readonly entries: readonly EntrySnapshot[]
  readonly byKey: ReadonlyMap<string, EntrySnapshot>
  readonly writableFields: readonly string[]
  /** One per source file, because a file's own `#define`s decide the answer. */
  readonly classifiers: ReadonlyMap<string, (text: string) => DataFieldValueKind>
  readonly notes: readonly string[]
}

/** Keyed by `${editorId}:${rootPath}`, so species, items and moves under the same project cache independently. */
const snapshots = new Map<string, TableSnapshot>()

/**
 * A cheap answer to "have these files changed".
 *
 * Size and modification time of every file the table is declared in. Not a
 * hash: hashing 11 MB on every list call would cost more than the parse it is
 * protecting. Nanoseconds rather than milliseconds because an applied edit is
 * followed immediately by the read that displays it, and two writes inside one
 * millisecond would otherwise leave the second one invisible — the same size,
 * the same stamp, and the old parse still in hand.
 */
function stampSpeciesDirectory(rootPath: string): string {
  const directory = join(rootPath, SPECIES_DIRECTORY)
  const names = readdirSync(directory)
    .filter((name) => name.endsWith('.h'))
    .sort()
  return names
    .map((name) => {
      const stats = statSync(join(directory, name), { bigint: true })
      return `${name}:${stats.size}:${stats.mtimeNs}`
    })
    .join('|')
}

/** Items and moves are one file each, so their stamp is one file's stat. */
function stampFlatTable(rootPath: string, relative: string): string {
  const stats = statSync(join(rootPath, relative), { bigint: true })
  return `${relative}:${stats.size}:${stats.mtimeNs}`
}

function stampTable(rootPath: string, editorId: string): string {
  if (editorId === 'species') return stampSpeciesDirectory(rootPath)
  return stampFlatTable(rootPath, FLAT_TABLE_FILES[editorId as TableKind])
}

function loadTable(rootPath: string, editorId: string): TableSnapshot {
  const schema = schemaFor(editorId)
  const stamp = stampTable(rootPath, editorId)
  const cacheKey = `${editorId}:${rootPath}`
  const cached = snapshots.get(cacheKey)
  if (cached && cached.stamp === stamp) return cached

  const table =
    editorId === 'species' ? readSpecies(rootPath) : readTable(rootPath, editorId as TableKind)

  // One classifier per file, not per field: what counts as a value depends on
  // the project's build flags and on the macros the file defines for its own
  // entries, and both are constant across the entries in it.
  const classifiers = new Map<string, (text: string) => DataFieldValueKind>()
  for (const relative of table.sources) {
    let source: string
    try {
      source = readFileSync(join(rootPath, relative), 'utf8')
    } catch {
      continue
    }
    classifiers.set(relative, dataFieldClassifier(rootPath, source))
  }

  const entries = table.records.map((record, index) => toSnapshot(record, index, schema.nameField))
  const duplicateKeys: readonly string[] =
    'duplicateKeys' in table && Array.isArray(table.duplicateKeys) ? table.duplicateKeys : []
  const snapshot: TableSnapshot = {
    stamp,
    entries,
    byKey: new Map(entries.map((entry) => [entry.record.key, entry])),
    writableFields: measureWritableFields(entries, classifiers, schema.fields),
    classifiers,
    notes:
      duplicateKeys.length > 0
        ? [
            `${duplicateKeys.length} ${editorId} are declared more than once; the first ` +
              `declaration is the one listed: ${duplicateKeys.join(', ')}.`
          ]
        : []
  }

  snapshots.set(cacheKey, snapshot)
  return snapshot
}

function toSnapshot(record: DataRecord, index: number, nameField: string): EntrySnapshot {
  const label = stringField(record, nameField) ?? record.key
  const revision = createHash('sha1')
    .update(record.sourcePath)
    .update(' ')
    .update([...record.fields].map(([name, text]) => `${name}=${text}`).join(' '))
    .digest('hex')
    .slice(0, 16)

  return {
    index,
    record,
    label,
    revision,
    // The panel this replaces searched name, key, description and source, and
    // that is the search a person coming from it will expect: "MON_TYPES" and
    // "PERCENT_FEMALE" are things somebody about to edit a file looks for.
    haystack: `${label} ${record.key} ${[...record.fields.values()].join(' ')}`.toLocaleLowerCase()
  }
}

interface LabelGroup {
  readonly count: number
  /** Fewest `_`-separated tokens among the constants sharing this label. */
  readonly baseTokenCount: number
}

/**
 * How many entries share each display name, and how short the shortest of
 * their constants is — `SPECIES_VENUSAUR` (2 tokens) alongside
 * `SPECIES_VENUSAUR_MEGA` and `SPECIES_VENUSAUR_GMAX` (3 each) all read
 * `Venusaur`; the base form is whichever constant has the fewest tokens, and
 * everything past that many tokens on a sibling is its form.
 */
function groupByLabel(entries: readonly EntrySnapshot[]): ReadonlyMap<string, LabelGroup> {
  const groups = new Map<string, LabelGroup>()
  for (const entry of entries) {
    const tokenCount = entry.record.key.split('_').length
    const existing = groups.get(entry.label)
    groups.set(entry.label, {
      count: (existing?.count ?? 0) + 1,
      baseTokenCount: Math.min(existing?.baseTokenCount ?? tokenCount, tokenCount)
    })
  }
  return groups
}

/** `Mega`, `Gmax`, `Original Cap` — a constant's tokens past the base form's, title-cased. */
function titleCaseToken(token: string): string {
  if (token.length === 0) return token
  return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase()
}

/**
 * A listing label, suffixed with its form when its plain name collides.
 *
 * `SPECIES_VENUSAUR_MEGA` sitting alongside `SPECIES_VENUSAUR` and
 * `SPECIES_VENUSAUR_GMAX` all state `.speciesName = _("Venusaur")` — the
 * three are indistinguishable in a list until the constant's own trailing
 * segments are read back onto the label: `Venusaur · Mega`, `Venusaur ·
 * Gmax`. The base form — the sibling whose constant has the fewest tokens —
 * keeps its plain name.
 */
function formSuffixedLabel(entry: EntrySnapshot, group: LabelGroup): string {
  if (group.count <= 1) return entry.label
  const tokens = entry.record.key.split('_')
  if (tokens.length <= group.baseTokenCount) return entry.label
  const form = tokens.slice(group.baseTokenCount).map(titleCaseToken).join(' ')
  return `${entry.label} · ${form}`
}

/**
 * Which fields to offer a control for, counted rather than declared.
 *
 * A field is offered when more than half of the entries that declare it state
 * it in a shape its control can show. That keeps `baseHP` (a number on all but
 * eight species) and drops `natDexNum` and `friendship`, which are named
 * constants on every entry that has them. Under-offering is the safe direction:
 * a field left out can still be edited through the file, while a field wrongly
 * offered invites somebody to type over a macro they cannot see.
 */
function measureWritableFields(
  entries: readonly EntrySnapshot[],
  classifiers: ReadonlyMap<string, (text: string) => DataFieldValueKind>,
  fields: readonly FieldMapping[]
): readonly string[] {
  const offered: string[] = []

  for (const mapping of fields) {
    if ((mapping.shape === 'text' && !mapping.stringEditable) || mapping.shared) continue

    let declared = 0
    let writable = 0
    for (const entry of entries) {
      // A macro-declared entry's fields are never offered for edit (see
      // `#resolve`), so counting them as "declared but unwritable" would only
      // drag down a field that is a plain value on every literal entry that
      // states it — the measurement this loop makes is about the box a
      // literal entry deserves, not about the minority that cannot have one.
      if (entry.record.declaredVia === 'macro') continue
      const text = entry.record.fields.get(mapping.source)
      if (text === undefined) continue
      declared += 1
      const classify = classifiers.get(entry.record.sourcePath)
      if (classify && acceptsKind(mapping.shape, classify(text), text)) writable += 1
    }

    if (declared > 0 && writable * 2 > declared) offered.push(mapping.key)
  }

  return offered
}

/** Whether a control of this shape can show, and honestly replace, this text. */
function acceptsKind(shape: FieldShape, kind: DataFieldValueKind, text: string): boolean {
  if (shape === 'number') return kind === 'number'
  if (shape === 'boolean') return text === 'TRUE' || text === 'FALSE'
  if (shape === 'symbol') return kind === 'number' || kind === 'symbol'
  // Reached only for a `stringEditable` mapping — see `measureWritableFields`.
  if (shape === 'text') return parseStringMacroField(text) !== null
  return false
}

/* -------------------------------------------------------------------------- */
/* The reader                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The surface `CrudEditorWorkspace` is driven through, from a project.
 *
 * Deliberately the same three questions `RomTableReader` answers, plus one:
 * `describeEntity` says per field what `writableFields` cannot, because that
 * list is per editor and the truth here is per entry. A caller that wants to
 * ask about one field before offering a box has `inspectDataField` for it.
 */
export class ProjectTableReader {
  readonly editorId: string
  readonly #rootPath: string
  readonly #kind: DataTableKind

  constructor(rootPath: string, editorId: string) {
    schemaFor(editorId) // throws for anything this reader does not serve
    this.editorId = editorId
    this.#rootPath = rootPath
    this.#kind = editorId as DataTableKind
  }

  availability(): ProjectTableAvailability {
    const snapshot = this.#snapshot()
    return {
      status: 'ready',
      entityCount: snapshot.entries.length,
      writableFields: snapshot.writableFields,
      reason: ''
    }
  }

  list(query: EntityQuery): EntityPage {
    if (!Number.isSafeInteger(query.offset) || query.offset < 0) {
      throw new RangeError('Entity query offset must be a non-negative integer')
    }
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new RangeError('Entity query limit must be a positive integer')
    }

    const snapshot = this.#snapshot()
    // Computed over every entry the table declares, not just the ones a
    // search matches — a search for "mega" would otherwise show the suffix on
    // the one row it found and leave the base form beside it unmarked.
    const labelGroups = groupByLabel(snapshot.entries)
    const search = query.search.trim().toLocaleLowerCase()
    const matches: EditorEntitySummary[] = []
    for (const entry of snapshot.entries) {
      if (search && !entry.haystack.includes(search)) continue
      const numericId = resolve(this.#symbols(), entry.record.key)
      matches.push({
        id: this.#entityId(entry.record.key),
        label: formSuffixedLabel(entry, labelGroups.get(entry.label)!),
        description: `#${entry.index}`,
        ...(numericId === null ? {} : { numericId })
      })
    }

    return {
      items: matches.slice(query.offset, query.offset + query.limit),
      total: matches.length
    }
  }

  /**
   * The entity id a numeric id resolves to, or null when this project
   * declares no entry for it.
   *
   * The generic surface always addresses an entry by its string id
   * (`species:SPECIES_BULBASAUR`). A caller that only has the numeric id the
   * ROM side speaks — a bespoke channel such as the Pokédex description
   * editor, which a ROM and a project still share — resolves it once here
   * rather than paging through `list()` itself.
   */
  entityIdForNumericId(numericId: number): string | null {
    for (const entry of this.#snapshot().entries) {
      if (resolve(this.#symbols(), entry.record.key) === numericId) {
        return this.#entityId(entry.record.key)
      }
    }
    return null
  }

  readEntityById(entityId: string): EditorEntity {
    const entry = this.#require(entityId)
    const values: Record<string, EditorValue> = {}

    // The project's enum value where the constants header states one, and the
    // entry's position in the file only where it does not.
    //
    // This used to be the position, always, on the reasoning that a reader
    // should not invent a number for a name. That reasoning is right and the
    // answer was still wrong, because `list` above already resolves the same
    // entry's `numericId` through the same header: one entity had two
    // different numbers depending on which call you made, and the ROM's own
    // cards — which take a species id and read its learnset and evolutions —
    // were handed the wrong one. Eevee is the 243rd entry of `species_info`
    // and is `SPECIES_EEVEE = 133`; its learnset card was reading species 242.
    // Resolving is not inventing: the header states the number, and the
    // position is the fallback for a table that has no header here.
    const resolvedId = resolve(this.#symbols(), entry.record.key)
    values[schemaFor(this.editorId).idKey] = resolvedId ?? entry.index

    for (const field of this.describeEntity(entityId)) values[field.key] = field.value
    for (const [key, value] of derivedValuesFor(this.editorId, entry.record, this.#rootPath))
      values[key] = value

    return { id: this.#entityId(entry.record.key), revision: entry.revision, values }
  }

  /** Every mapped field of one entry, with whether a plain edit is accepted. */
  describeEntity(entityId: string): readonly ProjectEntityField[] {
    const entry = this.#require(entityId)
    const snapshot = this.#snapshot()
    const classify = snapshot.classifiers.get(entry.record.sourcePath)

    return schemaFor(this.editorId).fields.map((mapping) => this.#resolve(entry, mapping, classify))
  }

  /**
   * Stages nothing and writes nothing: it plans the file edit and hands it back.
   *
   * The session owns staging, undo and apply, and this package owns no session.
   * Every refusal a plan can carry — a value over a macro, a field inside a
   * branch, an entry declared twice — comes out of `planDataTableWrite` in its
   * own words.
   */
  planEntityUpdate(update: {
    readonly entityId: string
    readonly baseRevision: string
    readonly changes: Readonly<
      Record<string, { readonly before: EditorValue; readonly after: EditorValue }>
    >
  }): DataTableWritePlan {
    const entry = this.#require(update.entityId)
    if (entry.revision !== update.baseRevision) {
      throw new DataTableWriteError(
        `${entry.record.key} changed after it was loaded; reload it before editing`
      )
    }

    const changes = Object.entries(update.changes)
    if (changes.length === 0) throw new DataTableWriteError('This update contains no changes')

    const current = new Map(this.describeEntity(update.entityId).map((field) => [field.key, field]))
    const edits: DataFieldEdit[] = []
    const written = new Set<string>()

    const fields = schemaFor(this.editorId).fields
    for (const [key, change] of changes) {
      const mapping = fields.find((candidate) => candidate.key === key)
      const field = current.get(key)
      if (!mapping || !field) {
        throw new DataTableWriteError(`${key} is not a field this project reader writes`)
      }
      if (!field.editable) throw new DataTableWriteError(field.reason)
      if (!editorValuesEqual(field.value, change.before)) {
        throw new DataTableWriteError(
          `${key} changed after it was opened. Reload the entry and try again.`
        )
      }
      if (editorValuesEqual(change.before, change.after)) {
        throw new DataTableWriteError(`${key} has not changed`)
      }
      if (written.has(mapping.source)) {
        throw new DataTableWriteError(
          `Two of these changes address .${mapping.source}, which states one value`
        )
      }
      written.add(mapping.source)

      edits.push(
        mapping.shape === 'text'
          ? this.#stringFieldEdit(entry.record.key, mapping, field.text, change.after)
          : setDataField(
              this.#kind,
              entry.record.key,
              mapping.source,
              sourceTextFor(mapping, change.after)
            )
      )
    }

    return planDataTableWrite(this.#rootPath, edits)
  }

  /**
   * A `stringEditable` field's edit, as the macro the file already calls it
   * with rather than a bare replacement value.
   *
   * `previousText` is the field's own current text — verified parseable by
   * `#resolveField` before this field could ever report `editable: true` — so
   * `parseStringMacroField` here cannot return `null`; it is re-parsed rather
   * than threaded through as a value because all this method is given is the
   * text, the same way `setDataFieldExpression` itself is.
   */
  #stringFieldEdit(
    key: string,
    mapping: FieldMapping,
    previousText: string,
    after: EditorValue
  ): DataFieldEdit {
    if (typeof after !== 'string') {
      throw new DataTableWriteError(`.${mapping.source} on ${key} takes text, not ${typeof after}`)
    }
    const macro = parseStringMacroField(previousText)
    if (!macro) {
      throw new DataTableWriteError(
        `${key}.${mapping.source} no longer reads as a plain string macro; reload the entry.`
      )
    }

    // Collapsed the same way `stringField` displays it: a stray newline from
    // a textarea is whitespace here, not a page break the game should render.
    const value = after.replace(/\s+/g, ' ').trim()
    const indent = continuationIndentOf(previousText, STRING_FIELD_CONTINUATION_INDENT)

    return setDataFieldExpression(
      this.#kind,
      key,
      mapping.source,
      renderStringMacroField(macro.call, value, indent)
    )
  }

  #symbolsCache: SymbolRegistry | null = null

  /** The table's constants, read once per reader; empty for a table without a header here. */
  #symbols(): SymbolRegistry {
    if (this.#symbolsCache) return this.#symbolsCache
    const header = CONSTANTS_HEADER[this.editorId]
    this.#symbolsCache = header
      ? loadSymbolRegistry(this.#rootPath, { headers: [header] })
      : { values: new Map(), names: new Map() }
    return this.#symbolsCache
  }

  #snapshot(): TableSnapshot {
    return loadTable(this.#rootPath, this.editorId)
  }

  #entityId(key: string): string {
    return `${this.editorId}:${key}`
  }

  #require(entityId: string): EntrySnapshot {
    const prefix = `${this.editorId}:`
    if (!entityId.startsWith(prefix)) {
      throw new DataTableWriteError(`Entity ${entityId} belongs to another editor`)
    }
    const entry = this.#snapshot().byKey.get(entityId.slice(prefix.length))
    if (!entry)
      throw new DataTableWriteError(`This project declares no ${entityId.slice(prefix.length)}`)
    return entry
  }

  #resolve(
    entry: EntrySnapshot,
    mapping: FieldMapping,
    classify: ((text: string) => DataFieldValueKind) | undefined
  ): ProjectEntityField {
    const resolved = this.#resolveField(entry, mapping, classify)
    if (entry.record.declaredVia !== 'macro' || !resolved.editable) return resolved

    // A macro-declared entry's field text is real — read from the same
    // `#define` body the ROM's binary data would come from — but writing it
    // back would mean rewriting the macro call, and this reader only ever
    // replaces the span of a value already sitting in the file as one. See
    // `species-macros.ts` and the comment on `DataRecord.declaredVia`.
    return {
      ...resolved,
      editable: false,
      reason: macroFieldRefusal(entry.record.key, mapping.source, entry.record.sourcePath)
    }
  }

  #resolveField(
    entry: EntrySnapshot,
    mapping: FieldMapping,
    classify: ((text: string) => DataFieldValueKind) | undefined
  ): ProjectEntityField {
    const text = entry.record.fields.get(mapping.source)
    if (text === undefined) {
      return {
        key: mapping.key,
        source: mapping.source,
        text: '',
        value: '',
        valueKind: 'absent',
        editable: false,
        reason: undeclaredReason(entry.record, mapping.source)
      }
    }

    const valueKind = classify ? classify(text) : 'expression'
    const where = entry.record.sourcePath
    const shareable = mapping.shared === true

    if (mapping.shape === 'text') {
      // A string macro is unwrapped rather than shown as source, because the
      // text inside it *is* the value — the same characters a ROM holds in the
      // same field. `stringEditable` fields (flavour text nothing else names)
      // are edited that way too — see the type's own comment; every other
      // text field is still not editable, because renaming it replaces the
      // whole statement, which is the expression hatch and a decision of its
      // own.
      const editable = mapping.stringEditable === true && parseStringMacroField(text) !== null
      return {
        key: mapping.key,
        source: mapping.source,
        text,
        value: stringField(entry.record, mapping.source) ?? text,
        valueKind,
        editable,
        reason: editable
          ? ''
          : describeDataFieldRefusal({
              key: entry.record.key,
              field: mapping.source,
              text,
              valueKind: 'expression',
              where
            })
      }
    }

    if (mapping.shape === 'boolean' && (text === 'TRUE' || text === 'FALSE')) {
      return {
        key: mapping.key,
        source: mapping.source,
        text,
        value: text === 'TRUE',
        valueKind,
        editable: true,
        reason: ''
      }
    }

    const plain = valueKind === 'number' ? numericField(entry.record, mapping.source) : null
    const editable = !shareable && acceptsKind(mapping.shape, valueKind, text)

    return {
      key: mapping.key,
      source: mapping.source,
      // The whole point: what is not plainly a value crosses as the text the
      // file states, and a control that cannot render text renders nothing
      // rather than a number nobody computed.
      text,
      value: plain ?? text,
      valueKind,
      editable,
      reason: editable ? '' : refusalFor(entry.record.key, mapping, text, valueKind, where)
    }
  }
}

/**
 * Which of the three reasons a field is not offered.
 *
 * The writer's sentence covers only its own refusals — a macro, a ternary, a
 * name the project defines. The other two are this layer's and have to say so
 * rather than borrow it: `STANDARD_FRIENDSHIP` is a value the writer would
 * happily replace, and calling it "an expression the build evaluates" would be
 * false. What is true is that an integer box cannot show it, and replacing text
 * a person cannot see is not an edit they consented to.
 */
function refusalFor(
  key: string,
  mapping: FieldMapping,
  text: string,
  valueKind: DataFieldValueKind,
  where: string
): string {
  if (mapping.shared) return sharedStatementReason(key, mapping, text, where)
  if (valueKind === 'computed' || valueKind === 'expression') {
    return describeDataFieldRefusal({ key, field: mapping.source, text, valueKind, where })
  }
  return (
    `${key}.${mapping.source} is written as ${text} (${where}), and the control for this field ` +
    `takes ${mapping.shape === 'boolean' ? 'a yes or no' : 'a number'}. Replacing a name with a ` +
    `number is a decision to make in the file, where what the name stands for is visible.`
  )
}

/**
 * The refusal for a field this reader cannot even locate.
 *
 * Distinct from the writer's three messages on purpose: those are re-derived
 * from the located entry and cost a re-read of the directory, and a form
 * drawing forty fields cannot pay that per field. This says the true thing all
 * three have in common — the value belongs to no name a tool can address — and
 * points at the file. `inspectDataField` gives the precise cause on request.
 */
function undeclaredReason(record: DataRecord, field: string): string {
  return (
    `${record.key} does not state .${field} as a field this reader can attribute. It may not ` +
    `declare it at all, or may state it inside a preprocessor branch or straight after a macro ` +
    `that ends without a comma — either way the value belongs to no name a tool can address. ` +
    `${record.sourcePath} is where to change it.`
  )
}

/**
 * The refusal for every field of an entry declared through a macro call.
 *
 * Distinct from `refusalFor`'s reasons on purpose: those are about one field's
 * own shape, and this is about the entry as a whole — the value is genuinely a
 * plain number or a plain symbol, exactly what the control could otherwise
 * take, and the reason to refuse it is not the text but where it lives.
 */
function macroFieldRefusal(key: string, field: string, where: string): string {
  return (
    `${key} is declared through a macro call in ${where}, not written out as its own struct ` +
    `initialiser — .${field} comes from that macro's shared body, with this entry's own arguments ` +
    `substituted in. Setting it here would mean rewriting the macro call itself, which is a hand ` +
    `edit to ${where}.`
  )
}

/** The refusal for two editor fields reading one statement. */
function sharedStatementReason(
  key: string,
  mapping: FieldMapping,
  text: string,
  where: string
): string {
  return (
    `${key}.${mapping.source} states more than one of this editor's fields in a single value: ` +
    `${text} (${where}). Setting one of them would mean rewriting the whole statement, which is ` +
    `an expression edit rather than a field edit.`
  )
}

/** The source text a control's value becomes, on its way back to the file. */
function sourceTextFor(mapping: FieldMapping, value: EditorValue): number | string {
  if (mapping.shape === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return value
  if (typeof value === 'string') return value.trim()
  throw new DataTableWriteError(`.${mapping.source} cannot be set to ${String(value)}`)
}

/* -------------------------------------------------------------------------- */
/* Labels the workspace shows beside the values                               */
/* -------------------------------------------------------------------------- */

/** Which editor's derived-values function to run; items and moves need far less than species. */
function derivedValuesFor(
  editorId: string,
  record: DataRecord,
  rootPath: string
): ReadonlyMap<string, EditorValue> {
  if (editorId === 'species') return derivedSpeciesValues(record, rootPath)
  if (editorId === 'items') return derivedItemValues()
  return new Map()
}

/**
 * The overview text and icon a project reader has no picture or summary for.
 *
 * `CrudEditorWorkspace` draws an image control for `icon` and a read-only
 * summary for `itemOverview` whether or not a reader can fill them; leaving
 * either key out of `values` and leaving it blank read the same to the
 * control, so this states the blank explicitly rather than by omission — the
 * same choice `derivedSpeciesValues` makes for the sprite and cry fields
 * below.
 */
function derivedItemValues(): ReadonlyMap<string, EditorValue> {
  const values = new Map<string, EditorValue>()
  values.set('icon', '')
  values.set('itemOverview', '')
  return values
}

/**
 * The names an overview reads: `type1`, `ability2`, `growthRate`.
 *
 * A ROM looks these up in its own name tables; a project has already written
 * them, so they are lifted straight out of the macro that states them. They are
 * labels, never values: nothing is offered for edit on the strength of one, and
 * the constant is left spelled as the file spells it rather than prettified
 * into something a person cannot grep for.
 */
function derivedSpeciesValues(
  record: DataRecord,
  rootPath: string
): ReadonlyMap<string, EditorValue> {
  const values = new Map<string, EditorValue>()
  const arguments_ = (field: string): readonly string[] => macroArguments(record.fields.get(field))

  const types = arguments_('types')
  values.set('type1', types[0] ?? '')
  values.set('type2', types[1] ?? types[0] ?? '')

  const abilities = arguments_('abilities')
  values.set('ability1', abilities[0] ?? '')
  values.set('ability2', abilities[1] ?? '')
  values.set('abilityHidden', abilities[2] ?? '')

  const eggGroups = arguments_('eggGroups')
  values.set('eggGroup1', eggGroups[0] ?? '')
  values.set('eggGroup2', eggGroups[1] ?? eggGroups[0] ?? '')

  values.set('growthRate', record.fields.get('growthRate') ?? '')
  values.set('bodyColor', record.fields.get('bodyColor') ?? '')
  values.set('commonItem', record.fields.get('itemCommon') ?? '')
  values.set('rareItem', record.fields.get('itemRare') ?? '')

  // The four sheets the editor shows, drawn from the project's own PNGs under
  // its own `.pal` files. `projectSpeciesPic` caches per root and returns `''`
  // for a species it cannot resolve, so the workspace's empty state still
  // answers rather than an image control hanging.
  //
  // A macro-declared entry takes a different path to the same picture.
  // `projectSpeciesPic` walks `species-graphics-write.ts`'s own copy of the
  // species entries to find `.frontPic`'s symbol, and that copy has the same
  // gap this file exists to close — it does not expand `UNOWN_MISC_INFO(...)`
  // either, so it would answer `''` for every one of these 204. This record's
  // own fields already carry the pasted symbol (`gMonFrontPic_UnownB`, not
  // `gMonFrontPic_Unown ##letter`), so `macroSpeciesPic` resolves it directly
  // against `src/data/graphics/pokemon.h` instead.
  const pic =
    record.declaredVia === 'macro'
      ? (picField: 'frontPic' | 'backPic', paletteField: 'palette' | 'shinyPalette'): string =>
          macroSpeciesPic(rootPath, record, picField, paletteField)
      : (picField: 'frontPic' | 'backPic', paletteField: 'palette' | 'shinyPalette'): string =>
          projectSpeciesPic(rootPath, record.key, picField, paletteField)

  values.set('frontSprite', pic('frontPic', 'palette'))
  values.set('backSprite', pic('backPic', 'palette'))
  values.set('frontShinySprite', pic('frontPic', 'shinyPalette'))
  values.set('backShinySprite', pic('backPic', 'shinyPalette'))

  // Cries stay blank: a project reader has no audio path yet, and stating the
  // blank keeps the control from waiting on a value nothing will send.
  values.set('cry', '')
  values.set('cryReversed', '')
  values.set('crySampleRate', '')
  values.set('cryDuration', '')
  values.set('evolutionRules', [])
  values.set('levelUpMoves', [])
  values.set('machineMoves', [])
  values.set('tutorMoves', [])
  values.set('overviewDashboard', '')

  return values
}

/* -------------------------------------------------------------------------- */
/* Sprites for a macro-declared species                                       */
/* -------------------------------------------------------------------------- */

const SPECIES_GRAPHICS_FILE = 'src/data/graphics/pokemon.h'

interface GraphicsSymbolIndex {
  readonly stamp: string
  /** Symbol to the file paths its declarations name, in file order. */
  readonly paths: ReadonlyMap<string, readonly string[]>
}

const graphicsIndexes = new Map<string, GraphicsSymbolIndex>()

/**
 * Every `SYMBOL[] = SOME_INCGFX(...)`-shaped declaration in
 * `src/data/graphics/pokemon.h`, indexed once and reused.
 *
 * This is a narrower reader than `species-graphics-write.ts`'s own — it does
 * not evaluate `#if P_GBA_STYLE_SPECIES_GFX` and the other guards a symbol can
 * sit behind, because a macro-declared species has no writer here to serve and
 * only needs a picture to show. Measured across this project's 204
 * macro-declared species, none of their graphics symbols is declared more than
 * once, so resolving "the one declaration this symbol has" rather than "the
 * one the active configuration keeps" gives the same answer; a symbol that
 * does turn out to have more than one declaration is refused (`paths.length !==
 * 1` below) rather than guessed at.
 */
function graphicsSymbolIndex(rootPath: string): GraphicsSymbolIndex {
  const stamp = stampFlatTable(rootPath, SPECIES_GRAPHICS_FILE)
  const cached = graphicsIndexes.get(rootPath)
  if (cached && cached.stamp === stamp) return cached

  const paths = new Map<string, string[]>()
  try {
    const source = readFileSync(join(rootPath, SPECIES_GRAPHICS_FILE), 'utf8')
    const declaration = /\b([A-Za-z_]\w*)\[\]\s*=\s*[A-Za-z_]\w*\s*\(\s*"([^"]+)"/g
    for (const match of source.matchAll(declaration)) {
      const list = paths.get(match[1])
      if (list) list.push(match[2])
      else paths.set(match[1], [match[2]])
    }
  } catch {
    // Left empty; every lookup then finds nothing, the same as an unreadable
    // file anywhere else in this module.
  }

  const index: GraphicsSymbolIndex = { stamp, paths }
  graphicsIndexes.set(rootPath, index)
  return index
}

/**
 * One species sheet, decoded and recoloured under an external `.pal`, as a
 * data URL — or `''` where any step fails.
 *
 * The same convention `project-trainers.ts`'s `pngDataUrl` uses (index 0
 * transparent), without that function's frame cropping: cropping to one frame
 * needs `MON_PIC_HEIGHT`-style configuration this narrower reader does not
 * carry, so a two-frame sheet draws both frames stacked rather than guessing
 * which one is the first. Still recognisably the species, which is what this
 * path exists to prove — `##` pasting resolved to a real, decodable symbol.
 */
function macroSheetDataUrl(rootPath: string, sheetPath: string, colors: Uint8Array): string {
  const decoded = decodeIndexedPng(new Uint8Array(readFileSync(join(rootPath, sheetPath))))
  const rgba = new Uint8Array(decoded.width * decoded.height * 4)

  for (let pixel = 0; pixel < decoded.width * decoded.height; pixel += 1) {
    const index = decoded.indices[pixel] ?? 0
    if (index === 0) continue
    const source = index * 4
    rgba[pixel * 4] = colors[source] ?? 0
    rgba[pixel * 4 + 1] = colors[source + 1] ?? 0
    rgba[pixel * 4 + 2] = colors[source + 2] ?? 0
    rgba[pixel * 4 + 3] = 255
  }

  return encodeRgbaPngDataUrl(decoded.width, decoded.height, rgba)
}

/**
 * A `.pal` file's colours, as JASC states them — `species-graphics-write.ts`
 * reads the same format for its own (unreachable, for these species) writer;
 * restated here as a small read-only parse rather than imported, since that
 * module's palette reader comes back shaped for an edit this record can never
 * make.
 */
function readMacroSpeciesPalette(rootPath: string, path: string): Uint8Array | null {
  let text: string
  try {
    text = readFileSync(join(rootPath, path), 'utf8')
  } catch {
    return null
  }

  const lines = text.split(/\r?\n/)
  if (lines[0]?.trim() !== 'JASC-PAL') return null
  const count = Number.parseInt((lines[2] ?? '').trim(), 10)
  if (!Number.isInteger(count) || count <= 0) return null

  const colors = new Uint8Array(count * 4)
  for (let slot = 0; slot < count; slot += 1) {
    const parts = (lines[3 + slot] ?? '').trim().split(/\s+/).map(Number)
    if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) return null
    colors[slot * 4] = parts[0]
    colors[slot * 4 + 1] = parts[1]
    colors[slot * 4 + 2] = parts[2]
    colors[slot * 4 + 3] = 255
  }

  return colors
}

/**
 * A macro-declared species' sheet, resolved from this record's own fields
 * rather than from `species-graphics-write.ts`'s independent (and, for these
 * 204 species, equally blind) copy of the species entries. See the comment on
 * `derivedSpeciesValues`'s sprite block for why the two cannot share a path.
 */
function macroSpeciesPic(
  rootPath: string,
  record: DataRecord,
  picField: 'frontPic' | 'backPic',
  paletteField: 'palette' | 'shinyPalette'
): string {
  try {
    const picSymbol = record.fields.get(picField)?.trim()
    const paletteSymbol = record.fields.get(paletteField)?.trim()
    if (!picSymbol || !paletteSymbol) return ''

    const index = graphicsSymbolIndex(rootPath)
    const picPaths = index.paths.get(picSymbol)
    const palettePaths = index.paths.get(paletteSymbol)
    if (!picPaths || picPaths.length !== 1 || !palettePaths || palettePaths.length !== 1) return ''

    const colors = readMacroSpeciesPalette(rootPath, palettePaths[0])
    if (!colors) return ''

    return macroSheetDataUrl(rootPath, picPaths[0], colors)
  } catch {
    return ''
  }
}

/**
 * The arguments of `MACRO(a, b)`, or the braced list `{ a, b, c }`.
 *
 * Both shapes state several of this editor's fields in one value, and both are
 * split only for display. Nested commas are left alone by depth counting, so
 * `MON_TYPES(TYPE_GRASS)` gives one argument rather than a guess at two.
 */
function macroArguments(text: string | undefined): readonly string[] {
  if (text === undefined) return []
  const open = text.search(/[({]/u)
  if (open < 0) return [text.trim()]

  const inner = text.slice(open + 1, text.lastIndexOf(text[open] === '(' ? ')' : '}'))
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index]
    if (character === '(' || character === '{' || character === '[') depth += 1
    else if (character === ')' || character === '}' || character === ']') depth -= 1
    else if (character === ',' && depth === 0) {
      parts.push(inner.slice(start, index).trim())
      start = index + 1
    }
  }
  parts.push(inner.slice(start).trim())
  return parts.filter((part) => part.length > 0)
}

function editorValuesEqual(left: EditorValue, right: EditorValue): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => item === right[index])
  }
  return left === right
}
