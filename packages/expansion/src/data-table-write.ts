import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readFieldsIn, readKeyedBlocks, splitTopLevel, type SourceSpan } from './c-reader'
import type { TableKind } from './species'

/**
 * Writing species, items, moves and abilities back to their C files.
 *
 * The plan/apply/invert shape is `map-write.ts`'s and the unit of change is
 * `party-write.ts`'s, for the reason that module gives: these are hand-written
 * files whose aligned `=` columns, comments and field order are an author's, so
 * **nothing here re-emits an entry.** An edit replaces the source span of one
 * value and leaves every other byte of the file where it was. A species entry
 * is 60 lines long and changing `.baseHP` moves one of them.
 *
 * **Most of what looks like data is not a value, and that is what this module
 * is mostly about.** Of the 84,640 field statements the four tables of a real
 * project make, 21,249 are expressions the build evaluates:
 *
 * ```c
 * .expYield = (P_UPDATED_EXP_YIELDS >= GEN_5) ? 62 : 65,
 * .genderRatio = PERCENT_FEMALE(12.5),
 * .types = MON_TYPES(TYPE_GRASS),
 * ```
 *
 * `numericField` returns null for those on purpose, and the panel shows the
 * source text instead of a number nobody computed. A writer that "set baseHP to
 * 45" over `P_UPDATED_STATS >= GEN_7 ? 60 : 50` — which six species write —
 * would delete a conditional the author put there and quietly change what one
 * of the two builds produces. So `setDataField` **refuses** anything that is
 * not a single literal token, and names the expression when it does.
 * `setDataFieldExpression` replaces the whole field text for a caller who knows
 * what the expression is; it is deliberately a different function to call.
 *
 * Two things extend that rule past the obvious ternaries, both measured rather
 * than guessed. A value that is a bare identifier is usually an ordinary named
 * constant — `TYPE_GRASS`, `GROWTH_MEDIUM_SLOW` — and replaceable. But 61
 * statements name a build-configuration flag outright (`.importance =
 * I_REUSABLE_TMS`), and 215 name a macro the same file defines a few hundred
 * lines above (`.expYield = PIKACHU_EXP_YIELD`, `.holdEffectParam =
 * GEM_BOOST_PARAM`, and `AEGISLASH_MAIN_STAT`, which four fields share). Both
 * are values the build decides, and the second is shared with every other entry
 * that names it, so overwriting one with a number desynchronises a family.
 * Those are recognised — from `include/config/*.h` and from the file's own
 * `#define`s — and refused the same way.
 *
 * The line stops there. `STANDARD_FRIENDSHIP` is
 * `((P_UPDATED_FRIENDSHIP >= GEN_8) ? 50 : 70)` in `include/constants`, and
 * 1,318 species write it; chasing it would mean following every constant header
 * in the project, which is `c-reader.ts`'s "forty percent of a C front end"
 * exactly. A person who sees `STANDARD_FRIENDSHIP` in the panel and types 70 is
 * making a decision. A person who sees `62` has no idea a ternary is under it.
 *
 * **Preprocessor branches are not written into, ever.** `readFieldsIn` skips a
 * part headed by `#if`/`#else`/`#elif` because it is one arm of a choice only
 * the build resolves — the comment on that function records the bug where
 * stepping over them instead made both arms match and the last one win. A field
 * this module cannot see the condition of is a field it declines to address:
 * the refusal says the entry declares it inside a branch, rather than pretending
 * it is absent. What follows an `#endif` is unconditional and is editable, and
 * the value-span arithmetic here handles that part starting with `#endif`
 * because `readFieldsIn` hands back a span covering the whole part.
 *
 * **What is not validated, deliberately.** No symbol table: `TYPE_GRASS`, `47`
 * and `gMonFrontPic_Treecko` are all legal text for a field, this module has no
 * way to know which fields take which, and refusing an unknown name would refuse
 * every new species a hack adds. What is checked instead is that the file still
 * parses into the same entries with the same fields afterwards — a statement
 * about the bytes written rather than a judgement about the data.
 */

export type DataTableKind = 'species' | TableKind

export class DataTableWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DataTableWriteError'
  }
}

/**
 * Where each table lives, restated rather than imported.
 *
 * `species.ts` keeps its copies private and this needs the same paths to find
 * the same entries for writing. The two have to agree; `expansion-data-tables.ts`
 * restates the key prefixes for the same reason. A disagreement shows up as a
 * key this module reports as undeclared while the panel is displaying it.
 */
const SPECIES_DIRECTORY = 'src/data/pokemon/species_info'

const TABLE_FILES: Readonly<Record<TableKind, string>> = {
  items: 'src/data/items.h',
  moves: 'src/data/moves_info.h',
  abilities: 'src/data/abilities.h',
  types: 'src/data/types_info.h'
}

const KEY_PREFIX: Readonly<Record<DataTableKind, string>> = {
  species: 'SPECIES_',
  items: 'ITEM_',
  moves: 'MOVE_',
  abilities: 'ABILITY_',
  types: 'TYPE_'
}

/**
 * Restated from `species.ts` — see its comment on `TABLE_SCAN_FROM` for why.
 * `types_info.h` states `[TYPE_STEEL]` twice before `gTypesInfo`'s own block,
 * once per type in a positional effectiveness table, and `locate` below has to
 * find the same block the reader does or an edit would land on a block with no
 * `.field` to write into — or, since that block still has a closing brace,
 * `locate`'s duplicate-declaration check would refuse every type outright
 * because it counts two blocks for one key.
 */
const TYPES_ARRAY_MARKER = 'struct TypeInfo gTypesInfo'

/** Where the project states which features are compiled in. */
const CONFIG_DIRECTORY = 'include/config'

const NUMBER = /^[-+]?(?:\d+|0[xX][0-9a-fA-F]+)$/
const IDENTIFIER = /^[A-Za-z_]\w*$/
const FIELD_HEAD = /^\.\s*[A-Za-z_]\w*\s*=/
const CONDITIONAL = /#\s*(?:if|ifdef|ifndef|else|elif)\b/
const ANY_PREPROCESSOR = /#\s*(?:if|ifdef|ifndef|else|elif|endif)\b/
const DEFINE = /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)/gm

/**
 * Markers a generated file announces itself with.
 *
 * Read from the head of the file only: a Pokédex entry two hundred lines down
 * says a fossil Pokémon "was regenerated from DNA", and a substring match over
 * the whole file would refuse to edit Kabuto.
 */
const GENERATED_MARKERS = [
  /@generated\b/i,
  /\bgenerated by\b/i,
  /\bauto-?generated\b/i,
  /\bdo not (edit|modify)\b/i
]
const GENERATED_HEAD_BYTES = 2000

/* -------------------------------------------------------------------------- */
/* Classifying what a field currently says                                    */
/* -------------------------------------------------------------------------- */

/**
 * What kind of thing the source text of a field is.
 *
 * `symbol` is the only one besides `number` that a routine set will overwrite:
 * a single identifier that this project does not define as a build flag or as a
 * macro of the file it sits in, which is what an ordinary named constant looks
 * like. `computed` is such an identifier that the project *does* define that
 * way, and `expression` is everything with structure in it.
 */
/**
 * What a field's text is, from an editor's point of view.
 *
 * The last three are the reasons a plain edit is refused, and they are answers
 * rather than errors on purpose. `absent`, `branchOnly` and `ambiguous` used to
 * throw out of `inspectDataField` — which meant a panel asking "can I edit
 * this" got the same class of information down two different channels and had
 * to hedge about which it was holding.
 */
export type DataFieldValueKind =
  'number' | 'symbol' | 'computed' | 'expression' | 'absent' | 'branchOnly' | 'ambiguous'

export interface DataFieldInspection {
  readonly kind: DataTableKind
  readonly key: string
  readonly field: string
  /** Relative to the project root. */
  readonly sourcePath: string
  /** The value exactly as the file writes it. */
  readonly text: string
  /** One-based, for a caller that wants to point at it. */
  readonly line: number
  readonly valueKind: DataFieldValueKind
  /** True when `setDataField` would accept an edit here. */
  readonly editable: boolean
  /** Why not, when it is not; empty when it is. */
  readonly reason: string
  /** True when the entry contains a preprocessor branch somewhere. */
  readonly entryHasBranch: boolean
}

function classify(text: string, computed: ReadonlySet<string>): DataFieldValueKind {
  if (NUMBER.test(text)) return 'number'
  if (!IDENTIFIER.test(text)) return 'expression'
  return computed.has(text) ? 'computed' : 'symbol'
}

/* -------------------------------------------------------------------------- */
/* String macros — `_("…")` and `COMPOUND_STRING("…" "…")`                    */
/* -------------------------------------------------------------------------- */

/**
 * A field whose whole value is a call wrapping nothing but string literals.
 *
 * `classify` calls this shape `expression` — it has parentheses — and every
 * caller so far has been right to refuse it: `MON_TYPES(TYPE_GRASS)` is a
 * computed value in a string-shaped wrapper. `_("Bulbasaur")` and
 * `COMPOUND_STRING("Bulbasaur can be seen…\n" "napping…")` are not that. There
 * is nothing the build computes; the characters inside the quotes *are* the
 * value, in exactly the sense `stringField` already unwraps them for display.
 * A caller that knows the value is meant to be edited as text — species'
 * `.description` and `.categoryName`, so far — parses it with this, edits the
 * joined text, and writes it back with `renderStringMacroField` rather than
 * reaching for `setDataFieldExpression` and hand-building quoted lines itself.
 *
 * `null` for anything else: a macro with an argument that is not a string
 * literal, an empty call, or text with no macro at all. A caller gets a plain
 * "not a string" answer rather than a half-parsed guess.
 */
export interface StringMacroField {
  /** `_` or `COMPOUND_STRING` — the only two this project uses this way. */
  readonly call: string
  /** One raw (still-escaped) literal per quoted line the file states. */
  readonly literals: readonly string[]
}

const STRING_MACRO_CALL = /^([A-Za-z_]\w*)\s*\(([\s\S]*)\)$/
const STRING_MACRO_NAMES = new Set(['_', 'COMPOUND_STRING'])

export function parseStringMacroField(text: string): StringMacroField | null {
  const match = STRING_MACRO_CALL.exec(text.trim())
  if (!match) return null
  const [, call, args] = match
  if (!STRING_MACRO_NAMES.has(call)) return null

  const literals: string[] = []
  let rest = args
  while (true) {
    const trimmed = rest.replace(/^\s+/, '')
    if (trimmed === '') break
    if (trimmed[0] !== '"') return null
    const close = endOfString(trimmed, 0)
    literals.push(trimmed.slice(1, close - 1))
    rest = trimmed.slice(close)
  }
  return literals.length > 0 ? { call, literals } : null
}

/**
 * How wide a quoted line of Pokédex-style flavour text runs in this project.
 *
 * Measured off `gen_1_families.h`'s own `COMPOUND_STRING` bodies rather than
 * chosen: its wrapped lines run 39–45 characters. This is a greedy fill, not a
 * reproduction of any one entry's hand-wrapping — an edited description gets
 * every one of its own lines rewritten, and that is what "the description
 * changed" means in the diff a project write is checked against.
 */
const COMPOUND_STRING_WIDTH = 44

/**
 * The continuation indent an existing multi-line value already uses.
 *
 * A field's raw text is sliced verbatim out of the file, so a `COMPOUND_STRING`
 * that already wraps carries its own indentation on every line after the
 * first — this just reads it back rather than guessing. `fallback` is what a
 * field with no continuation yet (a one-line value that is about to grow one)
 * is given instead: this project's species entries indent a field four spaces
 * past its own `.name =`, which is what every multi-line one already does.
 */
export function continuationIndentOf(currentText: string, fallback: string): string {
  const match = /\n([ \t]*)"/.exec(currentText)
  return match ? match[1] : fallback
}

/**
 * Renders edited text back as the macro the file already calls it with.
 *
 * `_(...)` never wraps — every field it is used for here is short — and
 * neither does a `COMPOUND_STRING` short enough to fit one line, which is the
 * shape several one-liner entries already use. A longer `COMPOUND_STRING` is
 * greedily word-wrapped at `COMPOUND_STRING_WIDTH` and each line but the last
 * gets the `\n` the game's text engine reads as a forced line break, matching
 * every multi-line entry already in the file.
 */
export function renderStringMacroField(
  call: string,
  value: string,
  continuationIndent: string
): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

  if (call !== 'COMPOUND_STRING' || escaped.length <= COMPOUND_STRING_WIDTH) {
    return `${call}("${escaped}")`
  }

  const words = escaped.split(/\s+/).filter((word) => word !== '')
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    if (current === '') current = word
    else if (current.length + 1 + word.length <= COMPOUND_STRING_WIDTH) current += ` ${word}`
    else {
      lines.push(current)
      current = word
    }
  }
  if (current !== '') lines.push(current)

  const body = lines
    .map((line, index) => (index === lines.length - 1 ? `"${line}"` : `"${line}\\n"`))
    .join(`\n${continuationIndent}`)

  return `${call}(\n${continuationIndent}${body})`
}

/* -------------------------------------------------------------------------- */
/* Finding the entry                                                          */
/* -------------------------------------------------------------------------- */

function sourceFilesFor(rootPath: string, kind: DataTableKind): string[] {
  if (kind !== 'species') return [TABLE_FILES[kind]]

  try {
    return readdirSync(join(rootPath, SPECIES_DIRECTORY))
      .filter((name) => name.endsWith('.h'))
      .sort()
      .map((name) => `${SPECIES_DIRECTORY}/${name}`)
  } catch {
    throw new DataTableWriteError(`${SPECIES_DIRECTORY} is not readable`)
  }
}

interface LocatedEntry {
  readonly key: string
  readonly relative: string
  readonly path: string
  readonly source: string
  readonly block: SourceSpan
}

/**
 * The one block a key names, or a refusal.
 *
 * A key declared twice is refused rather than resolved. The readers take the
 * first declaration and report the rest through `duplicateKeys`, but C takes the
 * *last* one — a later `[SPECIES_X] = { ... }` overrides an earlier one — so the
 * entry the panel is showing and the entry the build uses are different entries,
 * and writing to either would be a coin flip. This project declares none, so
 * refusing costs nothing and the message is worth more than a guess.
 */
function locate(rootPath: string, kind: DataTableKind, key: string): LocatedEntry {
  const prefix = KEY_PREFIX[kind]
  if (!key.startsWith(prefix)) {
    throw new DataTableWriteError(`${key} is not a ${kind} key; those start with ${prefix}`)
  }

  const found: LocatedEntry[] = []
  for (const relative of sourceFilesFor(rootPath, kind)) {
    const path = join(rootPath, relative)
    let source: string
    try {
      source = readFileSync(path, 'utf8')
    } catch {
      continue
    }

    const fromIndex = kind === 'types' ? Math.max(source.indexOf(TYPES_ARRAY_MARKER), 0) : 0

    for (const block of readKeyedBlocks(source, prefix, fromIndex)) {
      if (block.key === key) found.push({ key, relative, path, source, block: block.body })
    }
  }

  if (found.length === 0) {
    throw new DataTableWriteError(`This project declares no ${key}`)
  }
  if (found.length > 1) {
    const where = [...new Set(found.map((entry) => entry.relative))].join(', ')
    throw new DataTableWriteError(
      `${key} is declared ${found.length} times (${where}). The build uses the last one and the ` +
        `editor shows the first, so this tool will not choose between them — remove the duplicate first.`
    )
  }

  const entry = found[0]
  refuseIfGenerated(entry.relative, entry.source)
  return entry
}

function refuseIfGenerated(relative: string, source: string): void {
  const head = source.slice(0, GENERATED_HEAD_BYTES)
  if (GENERATED_MARKERS.some((marker) => marker.test(head))) {
    throw new DataTableWriteError(
      `${relative} says it is generated, so an edit here would be gone on the next build. ` +
        `Edit whatever it is generated from instead.`
    )
  }
}

/* -------------------------------------------------------------------------- */
/* Finding the value inside the entry                                         */
/* -------------------------------------------------------------------------- */

/** Just the value, which is the only thing an edit replaces. */
interface FieldSite {
  readonly start: number
  readonly end: number
  readonly text: string
}

/**
 * The span of one field's value within a located entry.
 *
 * `readFieldsIn` returns the value *text* alongside the span of the whole part,
 * which is what a reader needs and not what a writer does: the part may open
 * with an `#endif` line, and it certainly opens with `.field  = `. The value is
 * the tail of the part — everything after the `=`, trimmed — so it ends at the
 * part's last non-space character and runs back exactly as far as the text the
 * reader handed over. That is checked against the file rather than assumed; a
 * mismatch means the two disagree about what the value is, and the only safe
 * response to that is to write nothing.
 */
function siteOf(entry: LocatedEntry, field: string): FieldSite {
  // The name goes into a pattern below, and a field is a C identifier anywhere
  // these files are concerned; anything else is a caller mistake, not input.
  if (!IDENTIFIER.test(field)) {
    throw new DataTableWriteError(`${field} is not a field name`)
  }

  const attributed = readFieldsIn(entry.block)
  const part = attributed.get(field)
  if (!part) throw missingField(entry, field)

  const parts = splitTopLevel(entry.block.text)
  const declarations = parts.filter((candidate) =>
    new RegExp(`^(?:\\s*#\\s*(?:endif|pragma)[^\\n]*\\n)*\\s*\\.\\s*${field}\\s*=`).test(
      candidate.text
    )
  )
  if (declarations.length > 1) {
    throw new DataTableWriteError(
      `${entry.key} states .${field} ${declarations.length} times outside any branch; this tool ` +
        `will not choose which one the build means.`
    )
  }

  const raw = entry.source.slice(part.start, part.end)
  const end = part.start + raw.trimEnd().length
  const start = end - part.text.length
  if (entry.source.slice(start, end) !== part.text) {
    throw new DataTableWriteError(
      `The value of .${field} on ${entry.key} could not be located exactly in ${entry.relative}; ` +
        `refusing to write a span this tool is not certain of.`
    )
  }
  if (part.text.includes('//') || part.text.includes('/*')) {
    throw new DataTableWriteError(
      `The value of .${field} on ${entry.key} has a comment inside it — ${part.text} — and ` +
        `replacing the span would take the comment with it. Edit this one by hand.`
    )
  }

  return { start, end, text: part.text }
}

/**
 * The refusal for a field that is not there, which usually means it *is*.
 *
 * A field declared inside `#if P_UPDATED_TYPES >= GEN_6` belongs to no name the
 * reader will report, because only the build knows which arm compiles. Saying
 * "this entry has no .types" about Marill would be false and would invite the
 * caller to add one. Saying which branch it is in is the true answer.
 */
function missingField(entry: LocatedEntry, field: string): DataTableWriteError {
  const guarded = splitTopLevel(entry.block.text).some(
    (part) => CONDITIONAL.test(part.text) && new RegExp(`\\.\\s*${field}\\s*=`).test(part.text)
  )

  if (guarded) {
    return new DataTableWriteError(
      `${entry.key} states .${field} inside a preprocessor branch, so which value it has is ` +
        `decided by the build. This tool will not write into a branch it cannot resolve — edit ` +
        `${entry.relative} by hand.`
    )
  }

  // The other way a field can be present and unaddressable, and the reason this
  // is a separate message: `SHADOW(...) FOOTPRINT(...) OVERWORLD(...)` carry no
  // trailing comma, so the field written straight after them shares one
  // top-level part with all three and no name can be attributed to it. 920 of
  // this project's species state `.levelUpLearnset` exactly there. Telling
  // somebody their species "does not state" a field their file plainly states
  // would send them looking for a bug that is here rather than there.
  if (new RegExp(`(^|\\n)\\s*\\.\\s*${field}\\s*=`).test(entry.block.text)) {
    return new DataTableWriteError(
      `${entry.key} states .${field}, but not as a field of its own: it sits inside a macro ` +
        `invocation, or straight after one that ends without a comma, so it belongs to no name ` +
        `this tool can address. Edit ${entry.relative} by hand.`
    )
  }

  return new DataTableWriteError(
    `${entry.key} does not state .${field}. This tool edits fields an entry already declares; ` +
      `adding one means choosing where it goes among macros and branches, which is a hand edit.`
  )
}

/* -------------------------------------------------------------------------- */
/* Names the build decides                                                    */
/* -------------------------------------------------------------------------- */

const configCache = new Map<string, ReadonlySet<string>>()

/**
 * Every name `include/config` defines, which is what a build flag is.
 *
 * Cached per project root and read once: 23 small headers, 1,475 names. An
 * unreadable directory yields an empty set rather than an error — the writer
 * still refuses every expression, it just cannot recognise the 61 statements
 * whose whole value is a bare flag, and the plan says so in its notes.
 */
function buildFlags(rootPath: string): ReadonlySet<string> {
  const cached = configCache.get(rootPath)
  if (cached) return cached

  const names = new Set<string>()
  try {
    for (const file of readdirSync(join(rootPath, CONFIG_DIRECTORY))) {
      if (!file.endsWith('.h')) continue
      collectDefines(readFileSync(join(rootPath, CONFIG_DIRECTORY, file), 'utf8'), names)
    }
  } catch {
    // Left empty on purpose; reported through the plan's notes.
  }

  configCache.set(rootPath, names)
  return names
}

function collectDefines(source: string, into: Set<string>): Set<string> {
  DEFINE.lastIndex = 0
  for (const match of source.matchAll(DEFINE)) into.add(match[1])
  return into
}

/** The build flags plus the macros this file defines for its own entries. */
function computedNames(rootPath: string, source: string): ReadonlySet<string> {
  return collectDefines(source, new Set(buildFlags(rootPath)))
}

/* -------------------------------------------------------------------------- */
/* Edits                                                                      */
/* -------------------------------------------------------------------------- */

export interface DataFieldEdit {
  readonly kind: DataTableKind
  readonly key: string
  readonly field: string
  /** The source text to write, exactly. */
  readonly text: string
  /**
   * True only for `setDataFieldExpression`.
   *
   * The whole point of the split: a caller that means "this number is now 45"
   * cannot land on a ternary by accident, and a caller that means "replace this
   * expression with that one" has said so at the call site, where a reviewer
   * reading the diff of the *tool* can see it.
   */
  readonly replacesExpression: boolean
  readonly reason: string
}

/**
 * Sets a field that currently states a plain value.
 *
 * Refused when the field states anything the build works out. Both directions
 * are allowed between the two literal shapes — `.friendship = 70` over
 * `STANDARD_FRIENDSHIP` and back — because a field's spelling as a number or as
 * a named constant is a choice the file makes per entry, not a type.
 */
export function setDataField(
  kind: DataTableKind,
  key: string,
  field: string,
  value: number | string
): DataFieldEdit {
  const text = typeof value === 'number' ? String(value) : value.trim()
  if (!NUMBER.test(text) && !IDENTIFIER.test(text)) {
    throw new DataTableWriteError(
      `${text || '(nothing)'} is not a plain value. Use setDataFieldExpression if .${field} on ` +
        `${key} really should read as an expression.`
    )
  }

  return {
    kind,
    key,
    field,
    text,
    replacesExpression: false,
    reason: `Set ${key}.${field} to ${text}`
  }
}

/**
 * Replaces the whole source text of a field, whatever it currently says.
 *
 * For someone who knows what they are replacing — a `MON_TYPES(...)` call, a
 * ternary they are rewriting on purpose. The text is written verbatim, so it is
 * the caller's job for it to compile; what is checked here is only that it
 * cannot restructure the file around it.
 */
export function setDataFieldExpression(
  kind: DataTableKind,
  key: string,
  field: string,
  text: string
): DataFieldEdit {
  const trimmed = text.trim()
  refuseUnwritableText(trimmed, key, field)

  return {
    kind,
    key,
    field,
    text: trimmed,
    replacesExpression: true,
    reason: `Set ${key}.${field} to ${collapse(trimmed)}`
  }
}

/**
 * The three ways a replacement could stop being one field's value.
 *
 * A comma at depth zero would split the field in two and invent a neighbour; an
 * unbalanced bracket would swallow the rest of the table; a `#` would put a
 * branch in the file that nothing here can resolve afterwards — the one thing
 * this module refuses to read is exactly the thing it must refuse to write.
 */
function refuseUnwritableText(text: string, key: string, field: string): void {
  const where = `.${field} on ${key}`
  if (text === '') throw new DataTableWriteError(`A field needs a value; ${where} was given none`)
  if (text.includes('//') || text.includes('/*')) {
    throw new DataTableWriteError(`${where}: a comment in the value would be written into the file`)
  }
  if (/#/.test(text)) {
    throw new DataTableWriteError(
      `${where}: this tool does not write preprocessor directives, because it cannot read back ` +
        `which arm of one the build takes`
    )
  }

  let depth = 0
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '"') {
      index = endOfString(text, index) - 1
      continue
    }
    if (character === '{' || character === '(' || character === '[') depth += 1
    else if (character === '}' || character === ')' || character === ']') depth -= 1
    else if (character === ',' && depth === 0) {
      throw new DataTableWriteError(
        `${where}: a comma outside brackets would end the field and start another one`
      )
    }
    if (depth < 0) throw new DataTableWriteError(`${where}: brackets close more than they open`)
  }
  if (depth !== 0) throw new DataTableWriteError(`${where}: brackets are left open`)
}

function endOfString(text: string, openQuote: number): number {
  let index = openQuote + 1
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2
      continue
    }
    if (text[index] === '"') return index + 1
    index += 1
  }
  return text.length
}

function collapse(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > 60 ? `${single.slice(0, 57)}...` : single
}

/* -------------------------------------------------------------------------- */
/* Plan, apply, invert                                                        */
/* -------------------------------------------------------------------------- */

export interface DataFieldChange {
  readonly key: string
  readonly field: string
  /** The text that was there, so a change list can show both. */
  readonly before: string
  readonly after: string
  /** One-based line of the value in the file. */
  readonly line: number
}

export interface DataTableWritePlan {
  /** Absolute, as `applyDataTableWrite` will open it. */
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  /** True when the edit made no difference, so nothing needs writing. */
  readonly unchanged: boolean
  /**
   * False when an entry this edit touches carries a preprocessor branch.
   *
   * Not a warning about *this* write — the write is a span replacement either
   * way and nothing outside it moves. It answers "is this entry in the shape we
   * would write", which for these files means: are all of its fields ones a
   * reader can attribute and a writer can address. An entry with an `#if` in it
   * has fields that belong to no name, and a caller offering an edit UI over it
   * should say so rather than show a form with holes in it.
   *
   * There is no `planCanonicalize` counterpart here on purpose. The map and
   * party writers can offer one because they can re-emit a record; this module
   * never emits an entry, and "canonicalising" a species would mean resolving
   * the author's `#if` — picking one arm of a choice that is not ours.
   */
  readonly wasCanonical: boolean
  /** What each edit did, for a change list. */
  readonly changes: readonly DataFieldChange[]
  /** Observations that do not stop the write. */
  readonly notes: readonly string[]
}

/**
 * Prepares a write without performing it.
 *
 * Reads the file rather than trusting anything the caller parsed earlier, so
 * `before` is what is on disk and `apply` can refuse a file that moved. Several
 * edits are planned against the *same* original text and spliced back to front,
 * which is what makes "changing six base stats changes six lines" true rather
 * than approximately true: no edit sees offsets another one shifted.
 */
export function planDataTableWrite(
  rootPath: string,
  edits: DataFieldEdit | readonly DataFieldEdit[]
): DataTableWritePlan {
  const list = Array.isArray(edits) ? (edits as readonly DataFieldEdit[]) : [edits as DataFieldEdit]
  if (list.length === 0) throw new DataTableWriteError('A write needs at least one edit')

  const entries = new Map<string, LocatedEntry>()
  for (const edit of list) {
    const identity = `${edit.kind}:${edit.key}`
    if (!entries.has(identity)) entries.set(identity, locate(rootPath, edit.kind, edit.key))
  }

  const paths = new Set([...entries.values()].map((entry) => entry.relative))
  if (paths.size > 1) {
    throw new DataTableWriteError(
      `These edits span ${paths.size} files (${[...paths].join(', ')}). Plan one write per file, ` +
        `so each plan holds the bytes of the file it changes.`
    )
  }

  const first = [...entries.values()][0]
  const before = first.source
  const computed = computedNames(rootPath, before)

  const notes: string[] = []
  if (buildFlags(rootPath).size === 0) {
    notes.push(
      `${CONFIG_DIRECTORY} could not be read, so a field whose value is a bare build-configuration ` +
        `flag cannot be told apart from one naming an ordinary constant.`
    )
  }

  const replacements: (DataFieldChange & { start: number; end: number })[] = []
  for (const edit of list) {
    const entry = entries.get(`${edit.kind}:${edit.key}`) as LocatedEntry
    const site = siteOf(entry, edit.field)

    if (!edit.replacesExpression) refuseComputed(entry, edit, site, computed)

    replacements.push({
      key: edit.key,
      field: edit.field,
      before: site.text,
      after: edit.text,
      line: lineOf(before, site.start),
      start: site.start,
      end: site.end
    })
  }

  const after = splice(before, replacements)

  for (const entry of entries.values()) {
    if (ANY_PREPROCESSOR.test(entry.block.text)) {
      notes.push(
        `${entry.key} states something inside a preprocessor branch. Those fields belong to no ` +
          `name this tool can address, and neither this edit nor the reader touched them.`
      )
    }
  }

  verifyShape(before, after, KEY_PREFIX[list[0].kind], replacements, first.relative)

  return {
    path: first.path,
    before,
    after,
    reason: list.map((edit) => edit.reason).join('; '),
    unchanged: after === before,
    wasCanonical: [...entries.values()].every((entry) => !ANY_PREPROCESSOR.test(entry.block.text)),
    changes: replacements.map(({ key, field, before: was, after: now, line }) => ({
      key,
      field,
      before: was,
      after: now,
      line
    })),
    notes
  }
}

function refuseComputed(
  entry: LocatedEntry,
  edit: DataFieldEdit,
  site: FieldSite,
  computed: ReadonlySet<string>
): void {
  const valueKind = classify(site.text, computed)
  if (valueKind === 'number' || valueKind === 'symbol') return

  throw new DataTableWriteError(
    refusalMessage(entry, edit.field, site.text, valueKind, lineOf(entry.source, site.start))
  )
}

function refusalMessage(
  entry: LocatedEntry,
  field: string,
  text: string,
  valueKind: DataFieldValueKind,
  line: number
): string {
  return describeDataFieldRefusal({
    key: entry.key,
    field,
    text,
    valueKind,
    where: `${entry.relative}:${line}`
  })
}

/**
 * Why a plain edit is refused, in the one place that sentence is written.
 *
 * Exported because a reader that offers a form has to say the same thing this
 * module would say when it refused — and a second copy of the sentence is a
 * second thing to keep true. `where` is already formatted, so a caller with a
 * line number gives `file.h:1234` and one without gives just the file.
 */
export function describeDataFieldRefusal(refusal: {
  readonly key: string
  readonly field: string
  readonly text: string
  readonly valueKind: DataFieldValueKind
  readonly where: string
}): string {
  const { key, field, text, valueKind, where } = refusal
  const tail =
    `Setting a value over it would delete it and change what one build produces. ` +
    `setDataFieldExpression replaces the whole field text, if that is what you mean.`

  if (valueKind === 'computed') {
    return (
      `${key}.${field} is written as ${text}, a name the project defines rather than a ` +
      `value — the build decides what it means, and every other entry naming it shares the ` +
      `answer (${where}). ${tail}`
    )
  }
  return (
    `${key}.${field} is written as an expression the build evaluates, not a value: ` +
    `${collapse(text)} (${where}). ${tail}`
  )
}

/**
 * Asks "is this text a value" for a whole file at once.
 *
 * `inspectDataField` answers it for one field and costs a re-read of the
 * directory to do it; a reader building a form for every field of an entry
 * needs the same answer forty times over and cannot pay that each time. The
 * names the build decides are a property of the project and of the file, not of
 * the field, so they are gathered once here and the returned function is a
 * string test.
 *
 * It is exported rather than reimplemented because the form and the refusal
 * have to agree by construction: a reader that classified text its own way
 * would eventually offer a box over something this module then refuses to
 * write, which is the failure the split into two functions exists to prevent.
 */
export function dataFieldClassifier(
  rootPath: string,
  source: string
): (text: string) => DataFieldValueKind {
  const computed = computedNames(rootPath, source)
  return (text: string) => classify(text, computed)
}

function lineOf(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === '\n') line += 1
  }
  return line
}

function splice(
  source: string,
  replacements: readonly { start: number; end: number; after: string }[]
): string {
  const sorted = [...replacements].sort((a, b) => a.start - b.start)
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index].start < sorted[index - 1].end) {
      throw new DataTableWriteError('Two of these edits address overlapping text')
    }
  }

  let out = source
  // Back to front, so every remaining offset is still the one it was planned at.
  for (const replacement of [...sorted].reverse()) {
    out = out.slice(0, replacement.start) + replacement.after + out.slice(replacement.end)
  }
  return out
}

/* -------------------------------------------------------------------------- */
/* Verification                                                               */
/* -------------------------------------------------------------------------- */

interface BlockShape {
  readonly key: string
  readonly fields: readonly (readonly [string, string])[]
  readonly otherParts: number
}

function shapeOf(source: string, prefix: string): BlockShape[] {
  return readKeyedBlocks(source, prefix).map((block) => ({
    key: block.key,
    fields: [...readFieldsIn(block.body)].map(([name, span]) => [name, span.text] as const),
    otherParts: splitTopLevel(block.body.text).filter((part) => !FIELD_HEAD.test(part.text)).length
  }))
}

/**
 * Confirms the file still says everything it said, apart from the edits.
 *
 * The one class of accident a span replacement can still cause is a *structural*
 * one: text that closes a brace early, or that the splitter reads as two parts.
 * Re-reading both versions with the same reader catches all of it — a field that
 * vanished, a field that appeared, an entry that swallowed its neighbour — and
 * says so before anything is written. It is not a validation of the data; the
 * new text is never compared against any table of legal values.
 */
function verifyShape(
  before: string,
  after: string,
  prefix: string,
  replacements: readonly DataFieldChange[],
  relative: string
): void {
  const was = shapeOf(before, prefix)
  const now = shapeOf(after, prefix)

  const refuse = (detail: string): never => {
    throw new DataTableWriteError(
      `This edit would change the structure of ${relative} — ${detail}. Nothing was written.`
    )
  }

  if (was.length !== now.length)
    refuse(`it declares ${now.length} entries instead of ${was.length}`)

  const intended = new Map(replacements.map((change) => [`${change.key}.${change.field}`, change]))

  for (let index = 0; index < was.length; index += 1) {
    const left = was[index]
    const right = now[index]
    if (left.key !== right.key) refuse(`entry ${index + 1} is ${right.key}, not ${left.key}`)
    if (left.fields.length !== right.fields.length) {
      refuse(`${left.key} states ${right.fields.length} fields instead of ${left.fields.length}`)
    }
    if (left.otherParts !== right.otherParts) {
      refuse(`${left.key} has ${right.otherParts} unattributed parts instead of ${left.otherParts}`)
    }

    for (let field = 0; field < left.fields.length; field += 1) {
      const [name, wasText] = left.fields[field]
      const [nowName, nowText] = right.fields[field]
      if (name !== nowName) refuse(`${left.key} states .${nowName} where it stated .${name}`)

      const change = intended.get(`${left.key}.${name}`)
      const expected = change ? change.after : wasText
      if (nowText !== expected) {
        refuse(
          `${left.key}.${name} would read ${collapse(nowText)} rather than ${collapse(expected)}`
        )
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Apply and invert                                                           */
/* -------------------------------------------------------------------------- */

export function applyDataTableWrite(plan: DataTableWritePlan): void {
  if (plan.unchanged) return

  // Refuse if the file moved under us since planning, rather than clobbering
  // somebody else's edit — the same precondition the other two writers hold.
  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new DataTableWriteError(
      `${plan.path} changed since this edit was planned; re-read the table and try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

/** Undo, by the same route and with the same precondition check. */
export function invertDataTableWrite(plan: DataTableWritePlan): DataTableWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    wasCanonical: plan.wasCanonical,
    changes: plan.changes.map((change) => ({
      key: change.key,
      field: change.field,
      before: change.after,
      after: change.before,
      line: change.line
    })),
    notes: []
  }
}

/* -------------------------------------------------------------------------- */
/* Asking before planning                                                     */
/* -------------------------------------------------------------------------- */

/**
 * What a field says and whether a routine edit would be accepted.
 *
 * So a panel can grey out the fields it cannot offer a spinner for, instead of
 * offering one and catching a refusal after the user has typed a number.
 */
/**
 * Which of the three unreachable cases a field is in.
 *
 * Re-derived from the block rather than plumbed out of the thrower, because the
 * distinction is about the file and not about which check happened to fire
 * first. A field named inside a `#if` and one stated four times are different
 * things to tell somebody.
 */
function unreachable(entry: LocatedEntry, field: string): DataFieldValueKind {
  const mentions = entry.block.text.match(new RegExp(`\\.\\s*${field}\\s*=`, 'g')) ?? []
  if (mentions.length === 0) return 'absent'
  if (mentions.length > 1) return 'ambiguous'
  return ANY_PREPROCESSOR.test(entry.block.text) ? 'branchOnly' : 'absent'
}

export function inspectDataField(
  rootPath: string,
  kind: DataTableKind,
  key: string,
  field: string
): DataFieldInspection {
  const entry = locate(rootPath, kind, key)

  // Asking is not writing, so the three ways a field is unreachable come back
  // as answers here. `siteOf` still throws for a write, where refusing is the
  // whole point; an editor deciding whether to draw a box wants to be told.
  let site: FieldSite
  try {
    site = siteOf(entry, field)
  } catch (cause) {
    const why = unreachable(entry, field)
    return {
      kind,
      key,
      field,
      sourcePath: entry.relative,
      text: '',
      line: 0,
      valueKind: why,
      editable: false,
      reason: cause instanceof Error ? cause.message : `.${field} cannot be edited here`,
      entryHasBranch: ANY_PREPROCESSOR.test(entry.block.text)
    }
  }
  const valueKind = classify(site.text, computedNames(rootPath, entry.source))
  const editable = valueKind === 'number' || valueKind === 'symbol'

  return {
    kind,
    key,
    field,
    sourcePath: entry.relative,
    text: site.text,
    line: lineOf(entry.source, site.start),
    valueKind,
    editable,
    reason: editable
      ? ''
      : refusalMessage(entry, field, site.text, valueKind, lineOf(entry.source, site.start)),
    entryHasBranch: ANY_PREPROCESSOR.test(entry.block.text)
  }
}
