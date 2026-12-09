import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readFieldsIn, readKeyedBlocks, type SourceSpan } from './c-reader'
import { readMacroExpandedSpecies } from './species-macros'

/**
 * Species, items, moves, abilities and types, as the project declares them.
 *
 * Read-only, and shaped for an editor to display rather than to compile: every
 * field arrives as the source text it was written as, plus a small number of
 * interpreted conveniences where the interpretation is unambiguous.
 *
 * **Nothing here is compiled, and nothing here pretends to be.** Expansion
 * guards individual species with `#if P_FAMILY_BULBASAUR` and computes half of
 * the numeric fields from configuration — `.frontPicSize` is a ternary on
 * `P_GBA_STYLE_SPECIES_GFX`, `.genderRatio` is `PERCENT_FEMALE(12.5)`. This
 * reports what the file *declares*, which is what an editor needs and what a
 * person is looking at. Deciding what the build actually produces would mean
 * being the preprocessor, and being wrong about it quietly.
 */

const SPECIES_DIRECTORY = 'src/data/pokemon/species_info'

const TABLE_FILES = {
  items: 'src/data/items.h',
  moves: 'src/data/moves_info.h',
  abilities: 'src/data/abilities.h',
  types: 'src/data/types_info.h'
} as const

export type TableKind = keyof typeof TABLE_FILES

const KEY_PREFIX: Readonly<Record<TableKind | 'species', string>> = {
  species: 'SPECIES_',
  items: 'ITEM_',
  moves: 'MOVE_',
  abilities: 'ABILITY_',
  types: 'TYPE_'
}

/**
 * Where a table's real entries start, for a file that states the same
 * designators earlier for something unrelated.
 *
 * `types_info.h` opens with `gTypeEffectivenessTable`, a positional
 * `[TYPE_STEEL] = {X(2.0), ...}` array keyed by the same `TYPE_*` names
 * `gTypesInfo` uses for its own entries further down. A block in that table
 * has no `.field = value` statements — `readFieldsIn` finds none in it — so a
 * reader that matched it instead of `gTypesInfo`'s own block would read every
 * type as declaring nothing, which looks like an empty file rather than like
 * a reader that stopped in the wrong place. Scanning from this marker instead
 * of from the top of the file is what tells the two apart.
 */
const TABLE_SCAN_FROM: Partial<Readonly<Record<TableKind, string>>> = {
  types: 'struct TypeInfo gTypesInfo'
}

export class DataReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DataReadError'
  }
}

export interface DataRecord {
  /** `SPECIES_BULBASAUR`. */
  readonly key: string
  /** Field name to the source text of its value, in declaration order. */
  readonly fields: ReadonlyMap<string, string>
  /** Which file it came from, relative to the project root. */
  readonly sourcePath: string
  /**
   * `'macro'` when this entry was `[KEY] = SOME_MACRO(args)` rather than a
   * literal `[KEY] = { ... }` — Unown, Alcremie and their kin (see
   * `species-macros.ts`). The fields read exactly like a literal entry's, but
   * they live inside a `#define` body this project states once and shares
   * across every call, so a caller that offers them for editing has to know:
   * writing one back would mean rewriting the macro call, not the field.
   */
  readonly declaredVia: 'literal' | 'macro'
}

export interface DataTable {
  readonly records: readonly DataRecord[]
  readonly byKey: ReadonlyMap<string, DataRecord>
  /** Files read, so a caller can say where an answer came from. */
  readonly sources: readonly string[]
}

/**
 * Every species the project declares, across all the generation files.
 *
 * A species appears once; a duplicate key would mean two families defining the
 * same slot, which is a project bug rather than something to silently merge, so
 * the first wins and the duplicate is reported through `duplicateKeys`.
 */
export function readSpecies(rootPath: string): DataTable & { duplicateKeys: readonly string[] } {
  const directory = join(rootPath, SPECIES_DIRECTORY)

  let files: string[]
  try {
    files = readdirSync(directory)
      .filter((name) => name.endsWith('.h'))
      .sort()
  } catch {
    throw new DataReadError(`${SPECIES_DIRECTORY} is not readable`)
  }

  const records: DataRecord[] = []
  const byKey = new Map<string, DataRecord>()
  const duplicateKeys: string[] = []
  const sources: string[] = []

  for (const file of files) {
    const relative = `${SPECIES_DIRECTORY}/${file}`
    sources.push(relative)
    const source = read(rootPath, relative)

    for (const block of readKeyedBlocks(source, KEY_PREFIX.species)) {
      const record = toRecord(block.key, block.body, relative, 'literal')
      if (byKey.has(record.key)) {
        duplicateKeys.push(record.key)
        continue
      }
      records.push(record)
      byKey.set(record.key, record)
    }

    // A macro call site names the same key a literal entry would, so a
    // duplicate here means the same thing it means above — first wins,
    // reported rather than merged.
    for (const block of readMacroExpandedSpecies(source)) {
      const record = toRecord(block.key, block.body, relative, 'macro')
      if (byKey.has(record.key)) {
        duplicateKeys.push(record.key)
        continue
      }
      records.push(record)
      byKey.set(record.key, record)
    }
  }

  return { records, byKey, sources, duplicateKeys }
}

export function readTable(rootPath: string, kind: TableKind): DataTable {
  const relative = TABLE_FILES[kind]
  const source = read(rootPath, relative)
  const records: DataRecord[] = []
  const byKey = new Map<string, DataRecord>()

  const marker = TABLE_SCAN_FROM[kind]
  const fromIndex = marker === undefined ? 0 : Math.max(source.indexOf(marker), 0)

  for (const block of readKeyedBlocks(source, KEY_PREFIX[kind], fromIndex)) {
    const record = toRecord(block.key, block.body, relative, 'literal')
    if (byKey.has(record.key)) continue
    records.push(record)
    byKey.set(record.key, record)
  }

  return { records, byKey, sources: [relative] }
}

/**
 * A field as a number, where it plainly is one.
 *
 * Null for everything else — a macro call, a ternary on a config flag, a
 * symbol. That is most of the interesting fields, and returning null is the
 * point: `PERCENT_FEMALE(12.5)` has a numeric value the build computes, and
 * guessing it here would put a number on screen that the game disagrees with.
 */
export function numericField(record: DataRecord, field: string): number | null {
  const text = record.fields.get(field)
  if (text === undefined) return null

  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10)
  if (/^0[xX][0-9a-fA-F]+$/.test(text)) return Number.parseInt(text.slice(2), 16)
  return null
}

/**
 * The display name a record carries, unwrapped from its string macro.
 *
 * `.speciesName = _("Bulbasaur")` and `.name = _("Potion")` are the same shape.
 * `COMPOUND_STRING(...)` spans several quoted lines and is joined, because a
 * Pokédex entry split across four source lines is one sentence to a reader.
 */
export function stringField(record: DataRecord, field: string): string | null {
  const text = record.fields.get(field)
  if (text === undefined) return null

  const literals = [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1])
  if (literals.length === 0) return null

  return literals
    .join('')
    .replace(/\\n/g, ' ')
    .replace(/\\l/g, ' ')
    .replace(/\\p/g, ' ')
    .replace(/\\(.)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function toRecord(
  key: string,
  body: SourceSpan,
  sourcePath: string,
  declaredVia: 'literal' | 'macro'
): DataRecord {
  const fields = new Map<string, string>()
  for (const [name, span] of readFieldsIn(body)) fields.set(name, span.text)
  return { key, fields, sourcePath, declaredVia }
}

function read(rootPath: string, relative: string): string {
  try {
    return readFileSync(join(rootPath, relative), 'utf8')
  } catch {
    throw new DataReadError(`${relative} is not readable`)
  }
}
