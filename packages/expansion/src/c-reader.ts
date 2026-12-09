/**
 * Reading the small, regular subset of C that pokeemerald's data files are.
 *
 * **This is not a C parser, and the main job of this module is staying that
 * way.** Expansion uses macros, nested macros, conditionals and several
 * generations of table style; an agent working through it will keep discovering
 * one more syntax case, and the natural end state is forty percent of a C front
 * end that nobody asked for and nobody can maintain.
 *
 * The rule: **parse only the syntax a supported reader currently needs, and
 * leave everything else as text.** Every function here returns the *source
 * span* of a value rather than an interpreted value, so a caller that does not
 * recognise something still holds it exactly, and a writer can put it back
 * untouched. Unparsed never means lost.
 *
 * Three shapes cover every file the map domain needs:
 *
 * ```c
 * [KEY] = value,                      // designated array   -> readDesignatedArray
 * const struct T sym = { .f = v };    // struct initialiser -> readStructFields
 * MACRO(a, b, c)                      // macro invocation   -> readMacroCalls
 * ```
 */

export interface SourceSpan {
  /**
   * The value exactly as written, trimmed of surrounding whitespace and of
   * surrounding comments.
   *
   * Raw, never a normalised or comment-stripped rewrite: a caller that puts a
   * span back must put back what was there. A comment *inside* the value is
   * therefore still in here, which is what lets the writers refuse to splice
   * one.
   */
  readonly text: string
  readonly start: number
  readonly end: number
}

/**
 * The last few files read, blanked and indexed.
 *
 * Readers walk a chain one symbol at a time and every step re-reads the same
 * file: the sprite grid asked the followers' pic-table file for 1,200 tables
 * and the animation file twice per sprite, and blanking plus a regex scan from
 * the top each time was nine of the twelve seconds it took to open. A source
 * string is its own key; a handful is plenty, since a chain uses few files.
 */
const HELD_FILES = 16
const blankedSources = new Map<string, string>()
const declarationIndexes = new Map<string, Map<string, number>>()

function hold<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= HELD_FILES) cache.delete(cache.keys().next().value as string)
  cache.set(key, value)
  return value
}

/** Strips comments while preserving offsets, so spans stay accurate. */
export function blankComments(source: string): string {
  return blankedSources.get(source) ?? hold(blankedSources, source, blank(source))
}

function blank(source: string): string {
  let out = ''
  let index = 0

  while (index < source.length) {
    if (source.startsWith('/*', index)) {
      const close = source.indexOf('*/', index + 2)
      const stop = close === -1 ? source.length : close + 2
      // Replace with spaces and keep newlines, so every later offset is
      // unchanged and error messages can still name a line.
      out += source.slice(index, stop).replace(/[^\n]/g, ' ')
      index = stop
      continue
    }
    if (source.startsWith('//', index)) {
      const stop = source.indexOf('\n', index)
      const end = stop === -1 ? source.length : stop
      out += ' '.repeat(end - index)
      index = end
      continue
    }
    if (source[index] === '"') {
      const end = endOfString(source, index)
      out += source.slice(index, end)
      index = end
      continue
    }
    out += source[index]
    index += 1
  }

  return out
}

/** Every `name … = {` in a file, to the offset of its brace; the first wins. */
function declarationIndex(blanked: string): Map<string, number> {
  const held = declarationIndexes.get(blanked)
  if (held) return held
  const index = new Map<string, number>()
  for (const match of blanked.matchAll(/\b([A-Za-z_]\w*)\b\s*(?:\[[^\]]*\]\s*)*=\s*\{/g)) {
    if (!index.has(match[1])) index.set(match[1], match.index + match[0].length - 1)
  }
  return hold(declarationIndexes, blanked, index)
}

function endOfString(source: string, openQuote: number): number {
  let index = openQuote + 1
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2
      continue
    }
    if (source[index] === '"') return index + 1
    index += 1
  }
  return source.length
}

/**
 * Finds the braced body of a top-level declaration named `symbol`.
 *
 * Matched by the symbol immediately preceding `=` or `[]  =`, which is how
 * every declaration in these files is written. Returns null rather than
 * throwing: a symbol this project does not declare is a normal outcome for a
 * reader walking a chain, and the caller has better context for the message.
 */
export function findDeclarationBody(source: string, symbol: string): SourceSpan | null {
  const blanked = blankComments(source)
  const open = declarationIndex(blanked).get(symbol)
  if (open === undefined) return null

  const close = matchBrace(blanked, open)
  if (close === null) return null

  return { text: source.slice(open + 1, close), start: open + 1, end: close }
}

/** Index of the `}` closing the `{` at `open`, or null if unbalanced. */
function matchBrace(source: string, open: number): number | null {
  let depth = 0
  let index = open

  while (index < source.length) {
    const character = source[index]
    if (character === '"') {
      index = endOfString(source, index)
      continue
    }
    if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth === 0) return index
    }
    index += 1
  }

  return null
}

/**
 * Splits a brace body on commas that are not inside nested brackets or strings.
 *
 * The workhorse. Naive `split(',')` breaks on the first `ANIMCMD_FRAME(2, 16)`
 * or nested `{...}`, which is most of these files.
 *
 * **Commas inside comments are not commas.** Splitting the raw text on one is
 * how a commented-out field eats the field written after it:
 *
 * ```c
 *     .frontAnimFrames = sAnims_SingleFramePlaceHolder,
 *     /*.frontAnimId = ANIM_V_SQUISH_AND_BOUNCE,*\/
 *     .backPic = gMonBackPic_TaurosPaldeaCombat,
 * ```
 *
 * The comment's own comma ends a part, so the next part opens with `*\/` and
 * `readFieldsIn`'s `^\.name` match fails against it — Tauros Paldea comes back
 * with no `.backPic` at all, which reads as data the file does not state rather
 * than as an error. Measured against this project: 154 entries (17 species, 73
 * items, 64 moves) lose at least one field that way, `.importance` on 50 items
 * and `.effect` on 31 moves among them.
 *
 * So the scan runs over a comment-blanked copy. `blankComments` replaces a
 * comment with spaces rather than deleting it, so **every offset below still
 * indexes `body`** — which matters, because `data-table-write.ts`,
 * `fly-destinations.ts` and `region-map-write.ts` all splice the file by these
 * offsets and a shift of one byte corrupts it.
 */
export function splitTopLevel(body: string): SourceSpan[] {
  const scan = blankComments(body)
  const parts: SourceSpan[] = []
  let depth = 0
  let start = 0
  let index = 0

  const push = (end: number): void => {
    const scanned = scan.slice(start, end)
    const trimmed = scanned.trim()
    // A part that is nothing but a comment scans as empty, and is dropped the
    // same way a stray trailing comma is.
    if (trimmed === '') return

    const leading = scanned.length - scanned.trimStart().length
    const from = start + leading
    // Sliced from `body` and not from `scan`: `text` means "as written", and
    // two move descriptions in this project carry a `//ANIM TODO` *inside* the
    // value. Handing back the blanked form would silently rewrite them, and the
    // writers refuse to splice a value with a comment in it — a check that only
    // works while the comment is still visible in the text. Blanking only ever
    // turns non-space into space, so a non-space in `scan` is a non-space in
    // `body`: the trimmed bounds hold for both, and only an interior comment
    // survives into `text`.
    parts.push({ text: body.slice(from, from + trimmed.length), start: from, end })
  }

  while (index < scan.length) {
    const character = scan[index]
    if (character === '"') {
      index = endOfString(scan, index)
      continue
    }
    if (character === '{' || character === '(' || character === '[') depth += 1
    else if (character === '}' || character === ')' || character === ']') depth -= 1
    else if (character === ',' && depth === 0) {
      push(index)
      start = index + 1
    }
    index += 1
  }

  push(scan.length)
  return parts
}

/**
 * Reads `[KEY] = value` entries in declaration order.
 *
 * Entries without a designator are skipped rather than positionally numbered.
 * C would number them, but a file that mixes the two is not one of ours, and
 * guessing a position is the kind of silent wrong answer this module exists to
 * avoid — a mis-keyed graphics id draws the wrong sprite and nothing complains.
 */
export function readDesignatedArray(source: string, symbol: string): Map<string, SourceSpan> {
  const entries = new Map<string, SourceSpan>()
  const body = findDeclarationBody(source, symbol)
  if (!body) return entries

  for (const part of splitTopLevel(body.text)) {
    // The same rule readFieldsIn follows, for the same reason. A part headed
    // by `#endif` holds an unconditional entry: the first sprite after
    // `#endif // IS_FRLG` (VENTURE_GRUNT_M in the user's hack) failed `^\[`
    // and was missing from every reader. Arms of `#if`/`#else` stay skipped.
    if (/^\s*#\s*(if|ifdef|ifndef|else|elif)\b/.test(part.text)) continue
    // Measured on the comment-blanked copy (same offsets): a comment between
    // the `#endif` and the entry is whitespace there, as it is to the compiler.
    const prefix =
      /^(?:\s*#\s*(?:endif|pragma)[^\n]*\n)*\s*/.exec(blankComments(part.text))?.[0] ?? ''
    const text = part.text.slice(prefix.length)
    const match = /^\[\s*([A-Za-z_]\w*)\s*\]\s*=\s*([\s\S]+)$/.exec(text)
    if (!match) continue
    const value = match[2].trim()
    entries.set(match[1], {
      text: value,
      // After the `#endif`, so a writer replacing the entry leaves it standing.
      start: body.start + part.start + prefix.length,
      end: body.start + part.end
    })
  }

  return entries
}

/** Reads `.field = value` entries from a struct initialiser. */
export function readStructFields(source: string, symbol: string): Map<string, SourceSpan> {
  const fields = new Map<string, SourceSpan>()
  const body = findDeclarationBody(source, symbol)
  if (!body) return fields

  for (const part of splitTopLevel(body.text)) {
    const match = /^\.\s*([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(part.text)
    if (!match) continue
    fields.set(match[1], {
      text: match[2].trim(),
      start: body.start + part.start,
      end: body.start + part.end
    })
  }

  return fields
}

export interface MacroCall {
  readonly name: string
  /** Arguments as written, unevaluated. */
  readonly args: readonly string[]
}

/** Reads `MACRO(a, b, c)` invocations from a declaration body, in order. */
export function readMacroCalls(source: string, symbol: string): MacroCall[] {
  const body = findDeclarationBody(source, symbol)
  if (!body) return []

  const calls: MacroCall[] = []
  for (const part of splitTopLevel(body.text)) {
    const match = /^([A-Za-z_]\w*)\s*\(([\s\S]*)\)$/.exec(part.text)
    if (!match) continue
    calls.push({
      name: match[1],
      args: splitTopLevel(match[2]).map((argument) => argument.text)
    })
  }

  return calls
}

/**
 * The first string literal in a span, unescaped only for the cases that occur.
 *
 * Used for `INCGFX_U32("graphics/.../twin.png", ...)` and its siblings, where
 * the path is the whole point and the rest of the macro is build detail.
 */
export function firstStringLiteral(text: string): string | null {
  const match = /"((?:[^"\\]|\\.)*)"/.exec(text)
  return match ? match[1].replace(/\\(.)/g, '$1') : null
}

function escape(symbol: string): string {
  return symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface KeyedBlock {
  /** The designator, without its brackets: `SPECIES_BULBASAUR`. */
  readonly key: string
  /** The braced body, so `readFieldsIn` can take it apart. */
  readonly body: SourceSpan
}

/**
 * Finds `[KEY] = { ... }` blocks that are not inside one declaration.
 *
 * Species data needs this and `readDesignatedArray` cannot serve it. The array
 * opening sits behind `#ifdef __INTELLISENSE__` — it exists so an editor can
 * make sense of the file and is not compiled — and every entry is individually
 * guarded by `#if P_FAMILY_BULBASAUR`. There is no balanced brace pair spanning
 * the array to find, so a reader that looks for the declaration first finds
 * nothing and reports a file with a thousand species as empty.
 *
 * Scanning for the entries directly is the honest response: the preprocessor
 * decides which of them compile, this is not the preprocessor, and reporting
 * every entry the file declares is the answer an editor wants anyway.
 *
 * `fromIndex` skips matches before an offset, without slicing the string —
 * `types_info.h` states `[TYPE_STEEL]` twice, once in a positional
 * effectiveness table above `gTypesInfo` and once as that table's own entry,
 * and a caller that knows where the real declaration starts needs the second
 * one without losing the absolute offsets a slice would shift. Every existing
 * caller passes none and sees every match, as before.
 */
export function readKeyedBlocks(source: string, keyPrefix: string, fromIndex = 0): KeyedBlock[] {
  const blanked = blankComments(source)
  const pattern = new RegExp(`\\[\\s*(${escape(keyPrefix)}\\w*)\\s*\\]\\s*=\\s*\\{`, 'g')
  const blocks: KeyedBlock[] = []

  for (const match of blanked.matchAll(pattern)) {
    if (match.index < fromIndex) continue
    const open = match.index + match[0].length - 1
    const close = matchBrace(blanked, open)
    if (close === null) continue

    blocks.push({
      key: match[1],
      body: { text: source.slice(open + 1, close), start: open + 1, end: close }
    })
  }

  return blocks
}

/**
 * `.field = value` entries within an already-located body.
 *
 * Which preprocessor lines are stepped over is the whole subtlety here, and
 * getting it half right is worse than not trying.
 *
 * Splitting on commas puts `#endif` at the head of the part *after* a
 * conditional, so `.catchRate` in the shape below failed a `^\.name` match and
 * vanished — fifty species read as having no catch rate, which looks like data
 * the file does not state rather than like an error.
 *
 * ```c
 * #if P_UPDATED_TYPES >= GEN_6
 *     .types = MON_TYPES(TYPE_WATER, TYPE_FAIRY),
 * #else
 *     .types = MON_TYPES(TYPE_WATER),
 * #endif
 *     .catchRate = 190,
 * ```
 *
 * So `#endif` is stepped over: it closes a block, and what follows it is
 * unconditional. But a part headed by `#if`, `#else` or `#elif` is **skipped
 * entirely**, because it is one arm of a choice only the build resolves.
 * Stepping over those too was the first attempt and it was worse than the bug
 * it fixed: both arms then matched, the last one won, and Marill came back
 * Water instead of Water/Fairy — a confident wrong answer in place of a
 * visible absence. The caller shows such a field as the branch it is.
 */
export function readFieldsIn(body: SourceSpan): Map<string, SourceSpan> {
  const fields = new Map<string, SourceSpan>()

  for (const part of splitTopLevel(body.text)) {
    if (/^\s*#\s*(if|ifdef|ifndef|else|elif)\b/.test(part.text)) continue

    const withoutEndif = part.text.replace(/^(?:\s*#\s*(?:endif|pragma)[^\n]*\n)+/, '')
    if (/#\s*(if|ifdef|ifndef|else|elif)\b/.test(withoutEndif)) continue

    const match = /^\.\s*([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(withoutEndif.trim())
    if (!match) continue
    fields.set(match[1], {
      text: match[2].trim(),
      start: body.start + part.start,
      end: body.start + part.end
    })
  }

  return fields
}
