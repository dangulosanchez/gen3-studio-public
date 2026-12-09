import { existsSync, readFileSync, readdirSync, writeFileSync, type Dirent } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { blankComments } from './c-reader'

/**
 * Reading and writing every string a project declares — the source-side answer
 * to the Text Search workspace, which until now could only search a ROM.
 *
 * ## The text is raw, and that is the whole design
 *
 * A caller gets a string back **exactly as it is written between the quotes**:
 * `"{PLAYER} looks up at the\nsky restlessly.\pWould you like to use FLY?$"`.
 * Nothing is decoded, nothing is normalised, and the round trip is byte-exact
 * by construction rather than by care.
 *
 * That is not laziness about escapes, it is the consequence of what they are.
 * These files are read by `tools/preproc`, not by a C compiler, and its
 * `charmap.txt` is the authority. Measured against this project's charmap,
 * exactly three backslash escapes exist:
 *
 * | source | byte | what it does                    |
 * |--------|------|---------------------------------|
 * | `\n`   | FE   | new line, within the same box   |
 * | `\l`   | FA   | scroll the box up one line      |
 * | `\p`   | FB   | end the box, start a new one    |
 * | `$`    | FF   | terminator                      |
 *
 * All three would render as "a line break" in any decoded form, and the three
 * are not interchangeable: `\l` in a two-line box scrolls, `\n` in a full box
 * runs off it, and `\p` waits for the player. A reader that handed back decoded
 * newlines could not tell them apart, so writing the string back would have to
 * guess — and the guess is wrong roughly two times in three. `{PLAYER}`,
 * `{STR_VAR_1}`, `{COLOR RED}` and the other 780 charmap constants have the
 * same property: each is a distinct byte sequence with no plain-text spelling.
 *
 * So raw is the only form in which "read it, write it back" can be a no-op, and
 * `previewText` exists separately for display, documented as one-way.
 *
 * There is one thing that makes raw safe here and would not make it safe in C:
 * `charmap.txt` defines **no mapping for `"` or `\`**, so `\"` and `\\` are
 * compile errors in game text rather than rare cases to escape around. Across
 * this project's 29,501 strings there is not one of either, and the writer
 * refuses to introduce one rather than emitting something that will not build.
 *
 * ## Five forms, because the project uses five
 *
 * ```c
 * static const u8 sText_Foo[] = _("…");   // terminator appended by preproc
 * static const u8 sName[]     = __("…$"); // no terminator appended — write it
 * .description = COMPOUND_STRING("…"),    // deduplicated; has no symbol at all
 * ```
 * ```asm
 * Foo_Text_Bar::
 *     .string "line one\n"                // one string, several directives
 *     .string "line two$"
 * SomeCave_Braille_DigHere:
 *     brailleformat 4, 6, 26, 13, 7, 9
 *     .braille "DIG HERE.$"               // braille charmap, same syntax
 * ```
 *
 * `_` and `COMPOUND_STRING` get their `$` from preproc (`c_file.cpp` appends
 * `0xFF`); `__`, `.string` and `.braille` do not, so their `$` is part of the
 * text and dropping it is a crash. The writer enforces that difference.
 *
 * ## Not everything has a name
 *
 * `COMPOUND_STRING` is content-addressed — preproc hashes the bytes and emits
 * `sCompoundString_<fnv1a>` — so all 8,186 of this project's `COMPOUND_STRING`s
 * have no symbol by design. Nor does a `_()` written as a struct field or a
 * designated array entry, which is another 6,585 of them: half the C strings in
 * the project are addressable only by where they are. Those are reported with `symbol: null` and a `declaration` snippet,
 * and every string carries an `id` of `file:line:column`, which is what a
 * caller needs to find it again. `planTextReplacement` re-reads the file and
 * checks the lines still say what the reader said they said, so a stale id
 * fails loudly instead of overwriting a neighbour.
 *
 * ## Generated files are read, never written
 *
 * `src/data/trainers.h` and its siblings carry `DO NOT MODIFY THIS FILE!` in
 * their first lines and name what they are generated from. They are indexed —
 * hiding 1,478 trainer names from a project-wide search would be the wrong
 * trade — but flagged with `generatedFrom`, and a write is refused with the
 * source named, exactly as `party-write.ts` refuses the same header.
 *
 * ## Surgical, like `party-write.ts`
 *
 * These are hand-formatted files whose alignment and comments are an author's.
 * An edit compiles to line operations against the lines the reader numbered:
 * the parts of a multi-line string that still match the new text keep their
 * lines untouched, and only the run that actually changed is re-emitted. Change
 * the last line of a six-line text block and the diff is one line.
 *
 * ## Not supported, deliberately
 *
 * Eleven strings in this project sit inside `#if IS_FRLG` or `.if OW_BERRY_…`,
 * where the source holds two texts and only the build picks one. They are read
 * — with `conditional: true` and both branches concatenated, which is visibly
 * wrong text rather than a confident wrong answer — and refused for writing.
 * Creating, deleting or moving a string is also out of scope: this replaces the
 * text of a string that already exists, which is what a search workspace needs.
 */

export class ProjectTextError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectTextError'
  }
}

/* -------------------------------------------------------------------------- */
/* The record                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * How the string is spelled in the source, named after the spelling itself.
 *
 * A discriminator invented for this module would need a legend; `'.string'`
 * and `'COMPOUND_STRING'` are already what a reader of the file would call it.
 */
export type ProjectStringForm = '_' | '__' | 'COMPOUND_STRING' | '.string' | '.braille'

/** Forms where `tools/preproc` appends the `0xFF` terminator for you. */
const TERMINATOR_APPENDED: ReadonlySet<ProjectStringForm> = new Set<ProjectStringForm>([
  '_',
  'COMPOUND_STRING'
])

/**
 * One quoted literal, and the rest of the line it sits on.
 *
 * `prefix` and `suffix` are what make an edit surgical without a C parser:
 * whatever else the line holds — `static const u8 sText_Foo[] = `, `.name = `,
 * a closing `),`, a second string on the same line, a trailing `@` comment —
 * is carried verbatim and put back. Thirty-one lines in this project declare
 * two strings; editing one of them leaves the other's bytes alone.
 */
export interface ProjectStringPart {
  /** One-based, matching an editor's gutter. */
  readonly line: number
  /** Everything on the line before the opening quote. */
  readonly prefix: string
  /** The literal's contents, exactly as written. */
  readonly text: string
  /** Everything on the line after the closing quote. */
  readonly suffix: string
}

export interface ProjectString {
  /**
   * `file:line:column` of the opening quote, one-based.
   *
   * The only stable handle a text file offers. It is a relocation key, not a
   * primary key: `planTextReplacement` verifies the lines before writing, so a
   * record read before an unrelated edit fails loudly rather than quietly
   * rewriting whatever moved into its place.
   */
  readonly id: string
  /** Project-relative, forward slashes on every platform. */
  readonly file: string
  /** One-based line of the opening quote. */
  readonly line: number
  /** One-based column of the opening quote. */
  readonly column: number
  /** One-based line of the last part's closing quote. */
  readonly endLine: number
  readonly form: ProjectStringForm
  /** The declared array symbol, or null for the forms and sites that have none. */
  readonly symbol: string | null
  /**
   * What the source says immediately before the string, for the unnamed ones.
   *
   * `.description =`, `[ITEM_POTION] =`, `{`. Not parsed and not promised to
   * mean anything — it is there so a search result for a `COMPOUND_STRING` says
   * more than a file and a line.
   */
  readonly declaration: string | null
  /** The raw source text, parts joined, escapes untouched. See the file's doc. */
  readonly text: string
  /** The literals this string is written as, in order. */
  readonly parts: readonly ProjectStringPart[]
  /** True when the text itself ends in `$`. See `terminatorIsWritten`. */
  readonly terminated: boolean
  /** Set when the file declares itself generated; names what from. */
  readonly generatedFrom: string | null
  /** True when the string is split across `#if` / `.if` branches. Not writable. */
  readonly conditional: boolean
}

/** True when this form's `$` must appear in the source rather than being added. */
export function terminatorIsWritten(form: ProjectStringForm): boolean {
  return !TERMINATOR_APPENDED.has(form)
}

export interface ProjectTextIndex {
  readonly rootPath: string
  readonly strings: readonly ProjectString[]
  readonly byId: ReadonlyMap<string, ProjectString>
  /** Files that were opened, whether or not they held any text. */
  readonly filesScanned: number
  /** Generated files that hold text, and the source each names. */
  readonly generated: readonly { readonly file: string; readonly source: string }[]
}

/* -------------------------------------------------------------------------- */
/* Where the text lives                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The directories game text is declared in, measured over this project.
 *
 * Every one of its 57,098 strings is under `src`, `data` or `include`. `tools`
 * holds the host programs that read these files — including preproc's own test
 * strings — and `test` holds the battle-test framework, whose 103 strings are
 * assertions rather than game text; indexing either would put things in a
 * player-facing search that a player can never see. `build` is output.
 */
export const PROJECT_TEXT_ROOTS: readonly string[] = ['src', 'data', 'include']

const C_EXTENSIONS: readonly string[] = ['.c', '.h']
/** `.s` is not a leftover: `data/event_scripts.s` alone declares 101 strings. */
const ASM_EXTENSIONS: readonly string[] = ['.inc', '.s']

const SKIP_DIRECTORIES: ReadonlySet<string> = new Set(['.git', 'build', 'node_modules'])

/**
 * The banner a generated file opens with, and the source it names.
 *
 * Both spellings occur — `auto-generated from src/data/trainers.party` for the
 * Inja and trainerproc outputs, `auto-generated by tools/…` for the script
 * ones — and the trailing text is the answer a refusal has to give.
 */
const GENERATED_BANNER = /DO NOT MODIFY THIS FILE!\s*It is auto-generated (?:from|by) ([^\n]+)/

function generatedSource(source: string): string | null {
  const match = GENERATED_BANNER.exec(source.slice(0, 2048))
  return match ? match[1].trim().replace(/\s*$/, '') : null
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                    */
/* -------------------------------------------------------------------------- */

export interface ReadProjectTextOptions {
  /** Defaults to `PROJECT_TEXT_ROOTS`. */
  readonly roots?: readonly string[]
}

export function readProjectText(
  rootPath: string,
  options: ReadProjectTextOptions = {}
): ProjectTextIndex {
  const roots = options.roots ?? PROJECT_TEXT_ROOTS
  const strings: ProjectString[] = []
  const generated: { file: string; source: string }[] = []
  let filesScanned = 0

  for (const root of roots) {
    for (const path of walk(join(rootPath, root))) {
      const file = toProjectPath(rootPath, path)
      const kind = fileKind(file)
      if (kind === null) continue

      filesScanned += 1
      const source = readFileSync(path, 'utf8')
      const found = parseTextSource(source, file, kind)
      if (found.length === 0) continue

      const banner = found[0].generatedFrom
      if (banner !== null) generated.push({ file, source: banner })
      strings.push(...found)
    }
  }

  const byId = new Map<string, ProjectString>()
  for (const entry of strings) byId.set(entry.id, entry)

  return { rootPath, strings, byId, filesScanned, generated }
}

/** Every string in one file, addressed the way the index addresses them. */
export function readProjectTextFile(rootPath: string, file: string): ProjectString[] {
  const kind = fileKind(file)
  if (kind === null) throw new ProjectTextError(`${file} is not a C or assembly source file`)
  return markPoryGenerated(
    rootPath,
    file,
    parseTextSource(readFileSync(join(rootPath, file), 'utf8'), file, kind)
  )
}

/**
 * A `.inc` beside a `.pory` is the poryscript compiler's output, not a source.
 *
 * Poryscript's output carries no banner — only `# line` markers — so the
 * banner rule above cannot see it. The sibling file is the evidence instead,
 * and the strings are marked generated from it so `planTextReplacement`
 * refuses with the same message it gives any other generated file: the edit
 * belongs in the `.pory`, where the string is inline in its `msgbox`.
 */
function markPoryGenerated(
  rootPath: string,
  file: string,
  strings: ProjectString[]
): ProjectString[] {
  if (!file.endsWith('.inc') || strings.length === 0) return strings
  const pory = file.replace(/\.inc$/u, '.pory')
  if (!existsSync(join(rootPath, pory))) return strings
  return strings.map((entry) =>
    entry.generatedFrom === null ? { ...entry, generatedFrom: pory } : entry
  )
}

export type SourceKind = 'c' | 'asm'

function fileKind(file: string): SourceKind | null {
  if (C_EXTENSIONS.some((extension) => file.endsWith(extension))) return 'c'
  if (ASM_EXTENSIONS.some((extension) => file.endsWith(extension))) return 'asm'
  return null
}

export function parseTextSource(source: string, file: string, kind: SourceKind): ProjectString[] {
  return kind === 'c' ? parseCText(source, file) : parseAsmText(source, file)
}

function* walk(directory: string): Generator<string> {
  let entries: Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue
      yield* walk(join(directory, entry.name))
    } else if (entry.isFile()) {
      yield join(directory, entry.name)
    }
  }
}

function toProjectPath(rootPath: string, path: string): string {
  return relative(rootPath, path).split(sep).join('/')
}

/* -------------------------------------------------------------------------- */
/* Line arithmetic                                                            */
/* -------------------------------------------------------------------------- */

interface LineTable {
  readonly starts: readonly number[]
  readonly source: string
}

function lineTable(source: string): LineTable {
  const starts = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') starts.push(index + 1)
  }
  return { starts, source }
}

/** One-based line holding `offset`. */
function lineAt(table: LineTable, offset: number): number {
  let low = 0
  let high = table.starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (table.starts[middle] <= offset) low = middle
    else high = middle - 1
  }
  return low + 1
}

function lineBounds(table: LineTable, line: number): { start: number; end: number } {
  const start = table.starts[line - 1]
  const next = table.starts[line]
  const end = next === undefined ? table.source.length : next - 1
  // A CRLF file would otherwise leave the \r inside `suffix` and round-trip it
  // fine, but the writer would then have to reproduce it; keep it in `suffix`
  // deliberately rather than trimming, so bytes are preserved either way.
  return { start, end }
}

/* -------------------------------------------------------------------------- */
/* C                                                                          */
/* -------------------------------------------------------------------------- */

/**
 * `_(`, `__(` and `COMPOUND_STRING(` where they begin a token.
 *
 * `__` is listed first so the alternation does not read `__(` as `_` followed
 * by a stray underscore, and the lookbehind is what keeps `STR_VAR_1` and every
 * other identifier ending in `_` out of the results.
 */
const C_MACRO = /(?<![A-Za-z0-9_])(__|_|COMPOUND_STRING)\s*\(/g

/**
 * A C string literal, with no case for `\"`.
 *
 * There is none to have: `charmap.txt` maps neither `"` nor `\`, so a game
 * string containing either does not compile. `\\.` is still matched so the
 * scanner does not walk off the end of `"…\n"`.
 */
const C_LITERAL = /"((?:[^"\\]|\\.)*)"/y

/** `sText_Foo[] =` immediately before the macro. Anything else has no symbol. */
const C_DECLARATOR = /(?:^|[^.\w])([A-Za-z_]\w*)\s*(?:\[[^\]]*\])+\s*=\s*$/

export function parseCText(source: string, file: string): ProjectString[] {
  // Comments are blanked, offsets preserved, string literals kept — exactly
  // what `c-reader.ts` built this for, and the reason a `// _("old text")`
  // left in a file is not indexed as live text.
  const blanked = blankComments(source)
  const table = lineTable(source)
  const generatedFrom = generatedSource(source)
  const out: ProjectString[] = []

  C_MACRO.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = C_MACRO.exec(blanked)) !== null) {
    const form = match[1] as ProjectStringForm
    let cursor = skipSpace(blanked, match.index + match[0].length)

    const spans: { start: number; end: number; text: string }[] = []
    while (blanked[cursor] === '"') {
      C_LITERAL.lastIndex = cursor
      const literal = C_LITERAL.exec(blanked)
      if (literal === null) break
      spans.push({ start: literal.index, end: literal.index + literal[0].length, text: literal[1] })
      cursor = skipSpace(blanked, literal.index + literal[0].length)
    }
    if (spans.length === 0) continue

    const parts = spans.map((span) => toPart(table, span.start, span.end, span.text))
    const before = blanked.slice(Math.max(0, match.index - 400), match.index)
    const declarator = C_DECLARATOR.exec(before)

    out.push(
      buildString({
        file,
        form,
        // `COMPOUND_STRING` is hashed into a shared symbol by preproc, so it
        // never has one of its own no matter what surrounds it.
        symbol: form === 'COMPOUND_STRING' ? null : (declarator?.[1] ?? null),
        declaration: declarationSnippet(source, table, match.index),
        parts,
        generatedFrom,
        conditional: false
      })
    )

    C_MACRO.lastIndex = cursor
  }

  return out
}

function skipSpace(source: string, index: number): number {
  let cursor = index
  while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1
  return cursor
}

function toPart(
  table: LineTable,
  quoteStart: number,
  quoteEnd: number,
  text: string
): ProjectStringPart {
  const line = lineAt(table, quoteStart)
  const bounds = lineBounds(table, line)
  return {
    line,
    prefix: table.source.slice(bounds.start, quoteStart),
    text,
    suffix: table.source.slice(quoteEnd, bounds.end)
  }
}

/** Up to 80 characters of what precedes the string, for the unnamed ones. */
function declarationSnippet(source: string, table: LineTable, offset: number): string | null {
  const line = lineAt(table, offset)
  const bounds = lineBounds(table, line)
  const text = source.slice(bounds.start, offset).trim()
  if (text !== '') return text.length > 80 ? `…${text.slice(-79)}` : text

  // A declaration broken across lines — `static const u8 x[] =` then the macro
  // on its own line — is common enough to be worth the second look.
  for (let previous = line - 1; previous >= Math.max(1, line - 3); previous -= 1) {
    const above = source
      .slice(lineBounds(table, previous).start, lineBounds(table, previous).end)
      .trim()
    if (above !== '') return above.length > 80 ? `…${above.slice(-79)}` : above
  }
  return null
}

/* -------------------------------------------------------------------------- */
/* Assembly                                                                   */
/* -------------------------------------------------------------------------- */

const ASM_LABEL = /^([A-Za-z_]\w*):{1,2}\s*(?:@.*)?$/
const ASM_STRING = /^(\s*\.(string|braille)\s+)"((?:[^"\\]|\\.)*)"(.*)$/
/** `#if` from the C preprocessor and `.if` from gas both occur; both are fatal. */
const ASM_CONDITIONAL =
  /^\s*(?:#\s*(?:if|ifdef|ifndef|else|elif|endif)\b|\.(?:if|ifdef|ifndef|ifeq|ifne|else|elseif|endif)\b)/
/**
 * Lines allowed between a label and the run it names.
 *
 * Measured: only `brailleformat` (52 blocks, where the macro carries the sign's
 * window geometry), `.align`, conditionals and comments ever appear there.
 * Anything else means the label belongs to code, not to this text.
 */
const ASM_INTERTITLE = /^\s*(?:brailleformat\b|\.align\b|@|#|\.if\b|\.else\b|\.endif\b)/

export function parseAsmText(source: string, file: string): ProjectString[] {
  const lines = source.split('\n')
  const generatedFrom = generatedSource(source)
  const out: ProjectString[] = []

  let pendingSymbol: string | null = null
  let pendingConditional = false
  let index = 0

  while (index < lines.length) {
    const label = ASM_LABEL.exec(lines[index])
    if (label !== null) {
      pendingSymbol = label[1]
      pendingConditional = false
      index += 1
      continue
    }

    const first = ASM_STRING.exec(lines[index])
    if (first !== null) {
      const directive = first[2]
      const parts: ProjectStringPart[] = []
      let conditional = pendingConditional
      let cursor = index

      while (cursor < lines.length) {
        const string = ASM_STRING.exec(lines[cursor])
        if (string !== null) {
          // A `.braille` run and a `.string` run are two strings even when
          // adjacent; they are read through different charmaps.
          if (string[2] !== directive) break
          parts.push({
            line: cursor + 1,
            prefix: string[1],
            text: string[3],
            suffix: string[4]
          })
          cursor += 1
          continue
        }
        if (ASM_CONDITIONAL.test(lines[cursor])) {
          conditional = true
          cursor += 1
          continue
        }
        break
      }

      out.push(
        buildString({
          file,
          form: directive === 'braille' ? '.braille' : '.string',
          symbol: pendingSymbol,
          declaration: null,
          parts,
          generatedFrom,
          conditional
        })
      )

      pendingSymbol = null
      pendingConditional = false
      index = cursor
      continue
    }

    if (pendingSymbol !== null && ASM_INTERTITLE.test(lines[index])) {
      if (ASM_CONDITIONAL.test(lines[index])) pendingConditional = true
      index += 1
      continue
    }

    // A blank line, a script command, `.byte 0` — the label named that, not
    // the next block of text further down the file.
    pendingSymbol = null
    pendingConditional = false
    index += 1
  }

  return out
}

/* -------------------------------------------------------------------------- */
/* Assembling one record                                                      */
/* -------------------------------------------------------------------------- */

function buildString(fields: {
  file: string
  form: ProjectStringForm
  symbol: string | null
  declaration: string | null
  parts: readonly ProjectStringPart[]
  generatedFrom: string | null
  conditional: boolean
}): ProjectString {
  const { parts } = fields
  const first = parts[0]
  const column = first.prefix.length + 1
  const text = parts.map((part) => part.text).join('')

  return {
    id: `${fields.file}:${first.line}:${column}`,
    file: fields.file,
    line: first.line,
    column,
    endLine: parts[parts.length - 1].line,
    form: fields.form,
    symbol: fields.symbol,
    declaration: fields.declaration,
    text,
    parts,
    terminated: text.endsWith('$'),
    generatedFrom: fields.generatedFrom,
    conditional: fields.conditional
  }
}

/* -------------------------------------------------------------------------- */
/* Search and display                                                         */
/* -------------------------------------------------------------------------- */

export interface SearchOptions {
  readonly caseSensitive?: boolean
  readonly limit?: number
  /** Generated files are searched by default; they are still refused for writing. */
  readonly includeGenerated?: boolean
  /** Also match against the symbol, which is how a developer looks a string up. */
  readonly includeSymbols?: boolean
}

/**
 * Substring search over both the raw text and a flattened copy of it.
 *
 * Both, because both are how people look. Somebody who knows the file types
 * `great\nabout`; somebody who saw the box in the game types `great about`, and
 * the line break they saw is a `\n` sitting between the two words. Matching
 * only the raw form loses the second reader, and matching only the flattened
 * one makes it impossible to search for a control at all.
 */
export function searchProjectText(
  index: ProjectTextIndex,
  query: string,
  options: SearchOptions = {}
): ProjectString[] {
  if (query === '') return []

  const fold = (value: string): string => (options.caseSensitive ? value : value.toLowerCase())
  const needle = fold(query)
  const limit = options.limit ?? Number.POSITIVE_INFINITY
  const matches: ProjectString[] = []

  for (const entry of index.strings) {
    if (matches.length >= limit) break
    if (entry.generatedFrom !== null && options.includeGenerated === false) continue

    const hit =
      fold(entry.text).includes(needle) ||
      fold(flattenText(entry.text)).includes(needle) ||
      (options.includeSymbols !== false &&
        entry.symbol !== null &&
        fold(entry.symbol).includes(needle))

    if (hit) matches.push(entry)
  }

  return matches
}

/** Line and page controls collapsed to single spaces, for matching only. */
export function flattenText(text: string): string {
  return text
    .replace(/\\[nlp]/g, ' ')
    .replace(/\$$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Text laid out roughly as a text box shows it. **One-way.**
 *
 * `\n` and `\l` both become a newline here and the difference between them is
 * gone, which is exactly why this is not what the reader returns and not what
 * the writer accepts. For display, and for nothing else.
 */
export function previewText(text: string): string {
  return text
    .replace(/\$$/, '')
    .replace(/\\p/g, '\n\n')
    .replace(/\\[nl]/g, '\n')
}

/* -------------------------------------------------------------------------- */
/* Validating a replacement                                                   */
/* -------------------------------------------------------------------------- */

/** Backslash sequences other than the three the charmap defines. */
const BAD_ESCAPE = /\\(?![nlp])(.|$)/

/**
 * What must be true of a replacement before it is worth planning a write.
 *
 * Everything refused here is something that either fails to build or corrupts
 * the game at runtime. Nothing about *style* is refused: a text box that is too
 * wide, a `\n` where `\l` would scroll better and a string with no line breaks
 * at all are all judgements the author gets to make.
 */
export function validateReplacement(target: ProjectString, text: string): string | null {
  if (text.includes('"')) {
    return 'A double quote cannot appear in game text — charmap.txt maps no character to it'
  }

  const escape = BAD_ESCAPE.exec(text)
  if (escape !== null) {
    const shown = escape[1] === '' ? 'end of text' : `\\${escape[1]}`
    return `${shown} is not one of the escapes this project defines: \\n (new line), \\l (scroll), \\p (new box)`
  }

  if (text.includes('\n') || text.includes('\r')) {
    return 'A replacement is one line of source text; use \\n, \\l or \\p for line breaks'
  }

  if (terminatorIsWritten(target.form)) {
    if (target.terminated && !text.endsWith('$')) {
      return `${target.form} does not add a terminator, so dropping the trailing $ leaves the string running into whatever follows it in ROM`
    }
  }

  return null
}

/* -------------------------------------------------------------------------- */
/* Writing                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A change to one run of lines, addressed the way the reader numbers them.
 *
 * The same shape as `PartyLineOp` and for the same reason: a line nobody asked
 * about is never retyped, so `git diff` stays a usable review of what the tool
 * did to a file somebody hand-formatted.
 */
export interface TextLineOp {
  /** One-based. */
  readonly at: number
  readonly remove: number
  readonly insert: readonly string[]
}

export interface TextWritePlan {
  /** Absolute, for the write itself. */
  readonly path: string
  /** Project-relative, for the change list. */
  readonly file: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly unchanged: boolean
  /** What the edit compiled to, so a caller can show the shape of the change. */
  readonly ops: readonly TextLineOp[]
  /** Observations that do not stop the write. */
  readonly notes: readonly string[]
}

/**
 * Where a re-emitted string breaks across `.string` directives or literals.
 *
 * After each control, which is what every multi-line block in the project does
 * and the only split point that means anything: a break anywhere else is
 * invisible in the game and arbitrary in the file. Only ever applied to the run
 * an edit actually replaced — parts that still match keep their own lines.
 */
function splitOnControls(text: string): string[] {
  const segments = text.match(/[\s\S]*?\\[nlp]|[\s\S]+/g)
  return segments === null || segments.length === 0 ? [text] : segments
}

/**
 * Plans a replacement of one string's text.
 *
 * Re-reads the file and checks every line the record claims still says exactly
 * what it said when it was read. That check is the whole reason an `id` of
 * `file:line:column` is honest: a stale record fails here instead of writing
 * over whatever moved into those lines.
 */
export function planTextReplacement(
  rootPath: string,
  target: ProjectString,
  text: string,
  options: {
    /**
     * How to read the file back, when its extension does not say: the
     * `.string` lines of a `raw` block in a `.pory` are assembly, and are
     * written as assembly in place.
     */
    readonly kind?: SourceKind
  } = {}
): TextWritePlan {
  if (target.generatedFrom !== null) {
    throw new ProjectTextError(
      `${target.file} is generated from ${target.generatedFrom}; an edit written here is gone on the next make — edit ${target.generatedFrom} instead`
    )
  }
  if (target.conditional) {
    throw new ProjectTextError(
      `${target.id} is split across a conditional, so the source holds more than one text here and only the build knows which; edit ${target.file} by hand`
    )
  }

  const problem = validateReplacement(target, text)
  if (problem !== null) throw new ProjectTextError(problem)

  const path = join(rootPath, target.file)
  const before = readFileSync(path, 'utf8')
  const endsWithNewline = before.endsWith('\n')
  const lines = before.split('\n')
  if (endsWithNewline) lines.pop()

  verifyParts(target, lines)

  const ops = planOps(target, text)
  const after = ops.length === 0 ? before : joinSource(applyLineOps(lines, ops), endsWithNewline)

  // The one refusal about the result rather than the request: if re-reading the
  // file we are about to write does not produce the text we were asked for, the
  // renderer and the reader disagree and neither of them should win silently.
  if (after !== before) {
    const kind = options.kind ?? fileKind(target.file)
    if (kind === null)
      throw new ProjectTextError(`${target.file} is not a C or assembly source file`)
    const reread = parseTextSource(after, target.file, kind)
    const written = reread.find(
      (entry) => entry.line === target.line && entry.column === target.column
    )
    if (written === undefined || written.text !== text) {
      throw new ProjectTextError(
        `This edit would produce a file whose string at ${target.id} reads back as ${written === undefined ? 'nothing' : JSON.stringify(written.text)} rather than what was asked for`
      )
    }
  }

  const notes: string[] = []
  if (TERMINATOR_APPENDED.has(target.form) && text.includes('$')) {
    notes.push(
      `${target.form} appends the terminator itself, so the $ in this text is an extra one — deliberate padding in a fixed-width name, a mistake anywhere else`
    )
  }

  return {
    path,
    file: target.file,
    before,
    after,
    reason: target.symbol === null ? `Replace text at ${target.id}` : `Replace ${target.symbol}`,
    unchanged: after === before,
    ops,
    notes
  }
}

function verifyParts(target: ProjectString, lines: readonly string[]): void {
  for (const part of target.parts) {
    const actual = lines[part.line - 1]
    const expected = `${part.prefix}"${part.text}"${part.suffix}`
    if (actual !== expected) {
      throw new ProjectTextError(
        `${target.file}:${part.line} has changed since this string was read; re-read the file and try again`
      )
    }
  }

  for (let index = 1; index < target.parts.length; index += 1) {
    if (target.parts[index].line !== target.parts[index - 1].line + 1) {
      throw new ProjectTextError(
        `${target.id} is written across non-adjacent lines, which this writer does not re-emit; edit ${target.file} by hand`
      )
    }
  }
}

/**
 * Compiles a replacement into the smallest run of lines that can express it.
 *
 * The leading parts that the new text still begins with keep their lines, and
 * so do the trailing parts it still ends with; only what is left between them
 * is re-emitted. Editing the last line of a six-line block touches one line,
 * and re-writing a string with its own text touches none — which is what makes
 * the round trip exact rather than lucky.
 */
function planOps(target: ProjectString, text: string): TextLineOp[] {
  const parts = target.parts
  if (text === target.text) return []

  let head = 0
  let headLength = 0
  while (head < parts.length - 1) {
    const next = headLength + parts[head].text.length
    if (next > text.length || text.slice(headLength, next) !== parts[head].text) break
    headLength = next
    head += 1
  }

  let tail = 0
  let tailLength = 0
  while (head + tail < parts.length - 1) {
    const part = parts[parts.length - 1 - tail]
    const start = text.length - tailLength - part.text.length
    if (start < headLength || text.slice(start, start + part.text.length) !== part.text) break
    tailLength += part.text.length
    tail += 1
  }

  const middle = text.slice(headLength, text.length - tailLength)
  const replaced = parts.slice(head, parts.length - tail)
  // A C literal replaced alone stays one literal: its line carries the
  // declaration, which a second line would repeat. A `.string` directive has
  // nothing on its line but itself, so a break typed into one gets the line
  // of its own every other run in the project gives it.
  const segments =
    replaced.length === 1 && target.form !== '.string' ? [middle] : splitOnControls(middle)

  const continuation = parts[Math.min(head + 1, parts.length - 1)]
  const insert = segments.map((segment, offset) => {
    const original = replaced[offset]
    const prefix = offset === 0 ? replaced[0].prefix : (original?.prefix ?? continuation.prefix)
    const suffix =
      offset === segments.length - 1
        ? replaced[replaced.length - 1].suffix
        : (original?.suffix ?? '')
    return `${prefix}"${segment}"${suffix}`
  })

  return [{ at: replaced[0].line, remove: replaced.length, insert }]
}

function applyLineOps(lines: readonly string[], ops: readonly TextLineOp[]): string[] {
  const out = [...lines]
  let delta = 0
  for (const op of [...ops].sort((a, b) => a.at - b.at)) {
    if (op.at < 1 || op.at + op.remove - 1 > lines.length) {
      throw new ProjectTextError(`An edit addressed line ${op.at}, which this file does not have`)
    }
    out.splice(op.at - 1 + delta, op.remove, ...op.insert)
    delta += op.insert.length - op.remove
  }
  return out
}

function joinSource(lines: readonly string[], endsWithNewline: boolean): string {
  const text = lines.join('\n')
  return endsWithNewline ? `${text}\n` : text
}

/** Applies a plan, refusing if the file moved since it was made. */
export function applyTextWrite(plan: TextWritePlan): void {
  if (plan.unchanged) return

  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new ProjectTextError(
      `${plan.path} changed since this edit was planned; re-read the file and try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

/** Undo, by the same route and with the same precondition check. */
export function invertTextWrite(plan: TextWritePlan): TextWritePlan {
  return {
    path: plan.path,
    file: plan.file,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    ops: [],
    notes: []
  }
}
