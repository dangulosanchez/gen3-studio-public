import { byteToGen3Character } from './gen3-text'
import { GEN3_FONT_NORMAL_WIDTHS } from './text-layout'

/**
 * A project's text, measured the way its own build measures it.
 *
 * A decomp project does not wrap text with the game's glyph table: it wraps
 * with poryscript, and poryscript reads `tools/poryscript/font_config.json`
 * — per-character widths, a line length, a line count, an allowance for the
 * continue arrow, and a list of shorthand replacements. So that file is the
 * authority for "where does this cut" in a project, the same way `gbagfx` is
 * the authority for palette bytes: a preview that measured with anything else
 * could call a line fitting that the build then breaks somewhere else.
 *
 * This is a port of poryscript's `parser/formattext.go` (3.6.1) —
 * `FormatText`, `ValidateLineWidths`, the width lookup and
 * `ApplyTextReplacements` — kept close enough to the Go that the two read
 * side by side, and held to the binary's own output by `pory-text.test.ts`,
 * whose expectations were produced by running poryscript itself. On top of
 * that it lays text out into the screens the game shows, using the engine's
 * rules for `\n`, `\l` and `\p` (see `text-layout.ts`), because "fits" means
 * nothing until you know which row a line prints on.
 *
 * Everything here works on source spelling — `\n`, `{PLAYER}`, `\e` — so the
 * renderer can measure while you type, with no charmap and no round trip.
 */

export interface PoryFontMetrics {
  readonly widths: Readonly<Record<string, number>>
  readonly maxLineLength: number
  readonly numLines: number
  readonly cursorOverlapWidth: number
}

export interface PoryTextReplacement {
  readonly pattern: string
  readonly replacement: string
  readonly regex?: boolean
}

export interface PoryFontConfig {
  readonly defaultFontId: string
  readonly fonts: Readonly<Record<string, PoryFontMetrics>>
  readonly textReplacements?: readonly PoryTextReplacement[]
}

/** Where the numbers came from, so the UI can say so. */
export type PoryFontSource = 'project' | 'vanilla'

/**
 * Reads a `font_config.json` document, keeping only what poryscript reads.
 * Throws with a sentence when the shape is not one poryscript would accept.
 */
export function parsePoryFontConfig(json: unknown): PoryFontConfig {
  if (typeof json !== 'object' || json === null)
    throw new Error('font_config.json is not an object.')
  const record = json as Record<string, unknown>
  const fontsValue = record.fonts
  if (typeof fontsValue !== 'object' || fontsValue === null) {
    throw new Error('font_config.json has no "fonts".')
  }
  const fonts: Record<string, PoryFontMetrics> = {}
  for (const [id, value] of Object.entries(fontsValue as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) continue
    const font = value as Record<string, unknown>
    const widths: Record<string, number> = {}
    if (typeof font.widths === 'object' && font.widths !== null) {
      for (const [key, width] of Object.entries(font.widths as Record<string, unknown>)) {
        if (typeof width === 'number') widths[key] = width
      }
    }
    // Go unmarshals a missing number as zero; so does this.
    const number = (key: string): number =>
      typeof font[key] === 'number' ? (font[key] as number) : 0
    fonts[id] = {
      widths,
      maxLineLength: number('maxLineLength'),
      numLines: number('numLines'),
      cursorOverlapWidth: number('cursorOverlapWidth')
    }
  }
  const replacements: PoryTextReplacement[] = []
  if (Array.isArray(record.textReplacements)) {
    for (const entry of record.textReplacements) {
      if (typeof entry !== 'object' || entry === null) continue
      const { pattern, replacement, regex } = entry as Record<string, unknown>
      if (typeof pattern !== 'string' || typeof replacement !== 'string') continue
      replacements.push({ pattern, replacement, regex: regex === true })
    }
  }
  return {
    defaultFontId: typeof record.defaultFontId === 'string' ? record.defaultFontId : '',
    fonts,
    textReplacements: replacements
  }
}

/**
 * A config for a project without poryscript's file: the vanilla
 * `FONT_NORMAL` table (`text-layout.ts`), spelled as characters, with the
 * placeholder widths and box shape poryscript ships. A fallback, and said to
 * be one wherever it is used.
 *
 * It measures what the game draws, which is not always what poryscript's
 * shipped table says: that table gives `:` 5px where `fonts.c` has 3. A
 * project's own file stays the authority for a project — its build wraps by
 * it — but without one there is no build-side number to agree with.
 */
export const VANILLA_PORY_FONT_CONFIG: PoryFontConfig = (() => {
  const widths: Record<string, number> = {}
  for (let byte = 0; byte < 0xf7; byte += 1) {
    const character = byteToGen3Character(byte)
    if (character === undefined || Array.from(character).length !== 1) continue
    if (widths[character] === undefined) widths[character] = GEN3_FONT_NORMAL_WIDTHS[byte] ?? 0
  }
  // charmap.txt spells B4 both ways; the table above only knows it as ’.
  widths["'"] = widths['’'] ?? 3
  Object.assign(widths, {
    '{PLAYER}': 42,
    '{STR_VAR_1}': 80,
    '{STR_VAR_2}': 80,
    '{STR_VAR_3}': 80,
    '{RIVAL}': 56,
    '{KUN}': 0
  })
  return {
    defaultFontId: '1_latin_rse',
    fonts: {
      '1_latin_rse': { widths, maxLineLength: 208, numLines: 2, cursorOverlapWidth: 0 }
    },
    textReplacements: []
  }
})()

// ─── Width lookup (`getWidth`, `getRunePixelWidth`, `getControlCodePixelWidth`)

function widthOf(config: PoryFontConfig, value: string, fontId: string): number {
  const font = config.fonts[fontId]
  if (font === undefined) return 0
  const width = font.widths[value]
  if (width !== undefined) return width
  return font.widths.default ?? 0
}

export function resolvePoryFontId(config: PoryFontConfig, fontId?: string | null): string {
  return fontId !== undefined && fontId !== null && fontId.length > 0
    ? fontId
    : config.defaultFontId
}

export function poryFontMetrics(config: PoryFontConfig, fontId?: string | null): PoryFontMetrics {
  return (
    config.fonts[resolvePoryFontId(config, fontId)] ?? {
      widths: {},
      maxLineLength: 208,
      numLines: 2,
      cursorOverlapWidth: 0
    }
  )
}

// ─── `ApplyTextReplacements`

const compiledReplacements = new WeakMap<PoryFontConfig, readonly ((text: string) => string)[]>()

/**
 * Go's `regexp` and JavaScript's agree on everything the shipped patterns use
 * (classes, groups, `\d`); `$1` means the same in both replacement strings.
 * A pattern JavaScript cannot compile is skipped rather than fatal — the
 * build would refuse it with its own message.
 */
function replacementsOf(config: PoryFontConfig): readonly ((text: string) => string)[] {
  const cached = compiledReplacements.get(config)
  if (cached !== undefined) return cached
  const compiled: ((text: string) => string)[] = []
  for (const entry of config.textReplacements ?? []) {
    if (entry.regex === true) {
      try {
        const pattern = new RegExp(entry.pattern, 'gu')
        compiled.push((text) => text.replace(pattern, entry.replacement))
      } catch {
        continue
      }
    } else if (entry.pattern.length > 0) {
      compiled.push((text) => text.split(entry.pattern).join(entry.replacement))
    }
  }
  compiledReplacements.set(config, compiled)
  return compiled
}

export function applyPoryTextReplacements(config: PoryFontConfig, text: string): string {
  let result = text
  for (const replace of replacementsOf(config)) result = replace(result)
  return result
}

// ─── `computeLinePixelWidth`

/**
 * The width of one line of text as written — every space counted, a control
 * code measured as one entry, an escape that is not a break measured as its
 * two characters (that is what poryscript does, and it matches no glyph, so
 * it usually measures as zero or the `default`).
 */
export function measurePoryLine(config: PoryFontConfig, line: string, fontId?: string): number {
  const font = resolvePoryFontId(config, fontId)
  let width = 0
  let level = 0
  let code = ''
  let escape = false
  for (const character of line) {
    if (escape) {
      width += widthOf(config, '\\', font)
      width += widthOf(config, character, font)
      escape = false
      continue
    }
    if (character === '\\' && level === 0) {
      escape = true
      continue
    }
    if (character === '{') {
      level += 1
      code += character
      continue
    }
    if (character === '}' && level > 0) {
      code += character
      level -= 1
      if (level === 0) {
        width += widthOf(config, code, font)
        code = ''
      }
      continue
    }
    if (level > 0) {
      code += character
      continue
    }
    width += widthOf(config, character, font)
  }
  return width
}

// ─── `FormatText`

const BREAK_LETTERS = new Set(['l', 'n', 'p', 'N'])

/** `getNextWord`, over code points: `[end, word]`, `end` relative to `from`. */
function nextWord(text: readonly string[], from: number): readonly [number, string] {
  let escape = false
  let endPos = 0
  let startPos = 0
  let foundNonSpace = false
  let foundRegularRune = false
  let endOnNext = false
  let level = 0
  for (let pos = 0; pos < text.length - from; pos += 1) {
    const character = text[from + pos]
    if (endOnNext) return [pos, text.slice(from + startPos, from + pos).join('')]
    if (escape && BREAK_LETTERS.has(character)) {
      if (foundRegularRune) return [endPos, text.slice(from + startPos, from + endPos).join('')]
      endOnNext = true
    } else if (character === '\\' && level === 0) {
      escape = true
      if (!foundRegularRune) startPos = pos
      foundNonSpace = true
      endPos = pos
    } else {
      if (character === ' ') {
        if (foundNonSpace && level === 0) {
          return [pos, text.slice(from + startPos, from + pos).join('')]
        }
      } else {
        if (!foundNonSpace) startPos = pos
        foundRegularRune = true
        foundNonSpace = true
        if (character === '{') level += 1
        else if (character === '}' && level > 0) level -= 1
      }
      escape = false
    }
  }
  if (!foundNonSpace) return [text.length - from, '']
  return [text.length - from, text.slice(from + startPos).join('')]
}

const isLineBreak = (word: string): boolean =>
  word === '\\n' || word === '\\l' || word === '\\p' || word === '\\N'

/** `getWordPixelWidth`: control codes first, by `{[^}]*}`, then the rest by character. */
function wordWidth(config: PoryFontConfig, word: string, font: string): number {
  let width = 0
  const stripped = word.replace(/\{[^}]*\}/gu, (code) => {
    width += widthOf(config, code, font)
    return ''
  })
  for (const character of stripped) width += widthOf(config, character, font)
  return width
}

export interface PoryFormatOptions {
  readonly fontId?: string | null
  /** Overrides the font's, as `format()`'s third argument does. ≤ 0 means the font's. */
  readonly maxLineLength?: number
  readonly numLines?: number
  readonly cursorOverlapWidth?: number
}

/**
 * What `format("…")` turns this text into. The result keeps poryscript's
 * line structure — a real newline after every break it wrote, which the
 * compiler emits as separate `.string` lines — so `.split('\n')` is the
 * `.string` lines and `.replace(/\n/g, '')` is the one string.
 *
 * Replacements are applied first, as the parser does before calling
 * `FormatText`.
 */
export function formatPoryText(
  config: PoryFontConfig,
  source: string,
  options: PoryFormatOptions = {}
): string {
  const font = resolvePoryFontId(config, options.fontId)
  const metrics = poryFontMetrics(config, font)
  const maxWidth =
    options.maxLineLength !== undefined && options.maxLineLength > 0
      ? options.maxLineLength
      : metrics.maxLineLength
  const numLines =
    options.numLines !== undefined && options.numLines > 0 ? options.numLines : metrics.numLines
  const cursorOverlapWidth =
    options.cursorOverlapWidth !== undefined && options.cursorOverlapWidth >= 0
      ? options.cursorOverlapWidth
      : metrics.cursorOverlapWidth

  const text = Array.from(applyPoryTextReplacements(config, source).replace(/\n/gu, ' '))
  let formatted = ''
  let line = ''
  let curWidth = 0
  let curLineNum = 0
  let isFirstWord = true
  const spaceWidth = widthOf(config, ' ', font)

  let [pos, word] = nextWord(text, 0)
  if (word.length === 0) return formatted

  while (word.length > 0) {
    const [endPos, followingWord] = nextWord(text, pos)
    pos += endPos
    if (isLineBreak(word)) {
      curWidth = 0
      formatted += line
      if (word === '\\N') formatted += curLineNum < numLines - 1 ? '\\n' : '\\l'
      else formatted += word
      formatted += '\n'
      if (word === '\\p') curLineNum = 0
      else curLineNum += 1
      isFirstWord = true
      line = ''
    } else {
      const width = wordWidth(config, word, font)
      let nextWordWidth = width
      if (!isFirstWord) nextWordWidth += spaceWidth
      let nextWidth = curWidth + nextWordWidth
      // poryscript's own "good enough": the arrow is allowed for against the
      // current word only, on a line that will wait.
      if (followingWord.length > 0 && (curLineNum >= numLines - 1 || followingWord === '\\p')) {
        nextWidth += cursorOverlapWidth
      }
      if (nextWidth > maxWidth && line.length > 0) {
        formatted += line
        formatted += curLineNum >= numLines - 1 ? '\\l' : '\\n'
        curLineNum += 1
        formatted += '\n'
        isFirstWord = false
        line = word
        curWidth = width
      } else {
        curWidth += nextWordWidth
        if (!isFirstWord) line += ' '
        line += word
        isFirstWord = false
      }
    }
    word = followingWord
  }
  if (line.length > 0) formatted += line
  return formatted
}

// ─── Fit: `format()` applied by hand

/**
 * Re-flows text so it fits, spelling the breaks exactly as `format()` would,
 * for text that is not inside a `format()` — a message box you want to see
 * the breaks of, or an `.inc` string. `\n` and `\l` are soft (they are what
 * fit writes, so fit must be able to undo them); `\p` is the author's own new
 * box and `\N` their own "break here", and both stay. Running it twice gives the same text.
 */
export function fitPoryText(
  config: PoryFontConfig,
  source: string,
  options: PoryFormatOptions = {}
): string {
  const softened = source.replace(/\\\\|\\[nl]/gu, (escape) => (escape === '\\\\' ? escape : ' '))
  return formatPoryText(config, softened, options).replace(/\n/gu, '')
}

// ─── Screens: where a line prints

export type PoryLineBoundary = 'newline' | 'scroll' | 'clear' | 'end'

export interface PoryLineLayout {
  /** The line as written, escapes and codes intact, without its break. */
  readonly text: string
  /** Offsets of `text` in the measured source. */
  readonly start: number
  readonly end: number
  readonly pixelWidth: number
  /** The width it has to fit: the line length, less the arrow's allowance on a line that waits. */
  readonly limit: number
  readonly overflows: boolean
  /**
   * Where in `text` the line runs past its limit — the first character, code
   * or escape that does not fit — or null when it fits. What an editor marks.
   */
  readonly cutAt: number | null
  readonly boundary: PoryLineBoundary
  /** 0 is the top row; at or past the font's line count it prints below the box. */
  readonly row: number
}

export interface PoryScreenLayout {
  readonly lines: readonly PoryLineLayout[]
  /** What a scroll moved to the top row, still on screen. */
  readonly carried: PoryLineLayout | null
  readonly tooManyLines: boolean
}

/**
 * Lays source text out into the screens the player sees, one per wait for A.
 *
 * Widths are poryscript's (`measurePoryLine` after replacements); rows follow
 * the engine: `\n` moves down, `\l` waits and scrolls and stays on its row,
 * `\p` waits and clears to the top. The limit on a line that waits is the
 * line length less `cursorOverlapWidth`, as `ValidateLineWidths` has it.
 * Real newlines are ignored — they are layout in a textarea, not text.
 */
export function layoutPoryText(
  config: PoryFontConfig,
  source: string,
  fontId?: string | null
): readonly PoryScreenLayout[] {
  const font = resolvePoryFontId(config, fontId)
  const metrics = poryFontMetrics(config, font)
  const screens: PoryScreenLayout[] = []
  let lines: PoryLineLayout[] = []
  let carried: PoryLineLayout | null = null
  let row = 0
  let lineStart = 0
  let level = 0

  const finishLine = (end: number, boundary: PoryLineBoundary): PoryLineLayout => {
    const text = source.slice(lineStart, end).replace(/[\r\n]/gu, '')
    const pixelWidth = measurePoryLine(config, applyPoryTextReplacements(config, text), font)
    const limit =
      boundary === 'scroll' || boundary === 'clear'
        ? metrics.maxLineLength - metrics.cursorOverlapWidth
        : metrics.maxLineLength
    const line: PoryLineLayout = {
      text,
      start: lineStart,
      end,
      pixelWidth,
      limit,
      overflows: pixelWidth > limit,
      cutAt: pixelWidth > limit ? cutIndex(config, text, limit, font) : null,
      boundary,
      row
    }
    lines.push(line)
    return line
  }
  const finishScreen = (): void => {
    screens.push({
      lines,
      carried,
      tooManyLines: lines.some((line) => line.row >= metrics.numLines)
    })
    lines = []
    carried = null
  }

  let index = 0
  while (index < source.length) {
    const character = source[index]
    if (character === '{') level += 1
    else if (character === '}' && level > 0) level -= 1
    if (character === '\\' && level === 0 && index + 1 < source.length) {
      const letter = source[index + 1]
      if (letter === 'n') {
        finishLine(index, 'newline')
        row += 1
        index += 2
        lineStart = index
        continue
      }
      if (letter === 'l') {
        const scrolled = finishLine(index, 'scroll')
        finishScreen()
        carried = row >= 1 ? scrolled : null
        index += 2
        lineStart = index
        continue
      }
      if (letter === 'p') {
        finishLine(index, 'clear')
        finishScreen()
        row = 0
        index += 2
        lineStart = index
        continue
      }
      // Any other escape is two characters of text; don't let its second
      // character be read as the start of something.
      index += 2
      continue
    }
    index += 1
  }
  finishLine(source.length, 'end')
  finishScreen()
  return screens
}

/**
 * Splits a line into what is measured as one thing: an escape and its letter,
 * a `{…}` code, or a character. Offsets are UTF-16, as a textarea counts.
 */
function atomsOf(text: string): readonly { readonly start: number; readonly end: number }[] {
  const atoms: { start: number; end: number }[] = []
  let index = 0
  while (index < text.length) {
    let end: number
    if (text[index] === '\\' && index + 1 < text.length) end = index + 2
    else if (text[index] === '{') {
      const close = text.indexOf('}', index)
      end = close === -1 ? text.length : close + 1
    } else {
      const code = text.codePointAt(index) ?? 0
      end = index + (code > 0xffff ? 2 : 1)
    }
    atoms.push({ start: index, end })
    index = end
  }
  return atoms
}

/** The offset of the first atom whose end runs past `limit`. */
function cutIndex(config: PoryFontConfig, text: string, limit: number, font: string): number {
  for (const atom of atomsOf(text)) {
    const prefix = applyPoryTextReplacements(config, text.slice(0, atom.end))
    if (measurePoryLine(config, prefix, font) > limit) return atom.start
  }
  return text.length
}

/** The first thing wrong with how this text will show, or null. */
export function poryTextFitProblem(
  config: PoryFontConfig,
  source: string,
  fontId?: string | null
): string | null {
  for (const screen of layoutPoryText(config, source, fontId)) {
    const wide = screen.lines.find((line) => line.overflows)
    if (wide !== undefined) {
      return `"${wide.text}" is ${wide.pixelWidth}px; the box fits ${wide.limit}px.`
    }
    if (screen.tooManyLines) {
      const below = screen.lines.find(
        (line) => line.row >= poryFontMetrics(config, fontId).numLines
      )
      return `"${below?.text ?? ''}" prints below the box.`
    }
  }
  return null
}

/**
 * What Enter should type at the end of this text: a new line while there is
 * a row free below, a new box once the caret is on the bottom row — the same
 * choice the ROM editors make, in poryscript's spelling. A scroll is what
 * Shift+Enter is for.
 */
export function decidePoryBreak(
  config: PoryFontConfig,
  textBeforeCaret: string,
  fontId?: string | null
): '\\n' | '\\p' {
  const screens = layoutPoryText(config, textBeforeCaret, fontId)
  const lines = screens[screens.length - 1]?.lines ?? []
  const row = lines[lines.length - 1]?.row ?? 0
  return row < poryFontMetrics(config, fontId).numLines - 1 ? '\\n' : '\\p'
}

// ─── Multi-line strings

/**
 * The value of a poryscript multi-line string — its lexer's rule
 * (`lexer.go`, `readString`): a line break inside the quotes becomes `\n` for
 * the first break of a box and `\l` after, a blank line becomes `\p` and
 * starts a new box, and the indentation of a continued line is not text.
 */
export function autoStringValue(raw: string): string {
  let value = ''
  let newParagraph = true
  const lines = raw.split(/\r?\n/u)
  let newlines = 0
  lines.forEach((line, index) => {
    if (index === 0) {
      value += line
      return
    }
    newlines += 1
    const content = line.replace(/^[ \t]+/u, '')
    if (content.length === 0 && index < lines.length - 1) return
    if (content.length === 0) return
    if (newlines >= 2) {
      value += '\\p'
      newParagraph = true
    } else if (newParagraph) {
      value += '\\n'
      newParagraph = false
    } else {
      value += '\\l'
    }
    newlines = 0
    value += content
  })
  return value
}

/**
 * Escaped text back into a multi-line string, laid out with `indent` — or
 * null when the breaks are not ones the lexer would have written (a `\l`
 * where a box's first break goes, say), because then the multi-line form
 * cannot say it and the one-line form has to.
 */
export function toAutoString(value: string, indent: string): string | null {
  const parts = value.split(/(\\[nlp])/u)
  let result = parts[0] ?? ''
  let newParagraph = true
  for (let index = 1; index < parts.length; index += 2) {
    const escape = parts[index]
    const expected = newParagraph ? '\\n' : '\\l'
    if (escape === '\\p') {
      result += `\n\n${indent}`
      newParagraph = true
    } else if (escape === expected) {
      result += `\n${indent}`
      newParagraph = false
    } else {
      return null
    }
    result += parts[index + 1] ?? ''
  }
  return autoStringValue(result) === value ? result : null
}

/**
 * Escaped text as quoted pieces, one per line of the box — the layout
 * poryscript's own `format()` output and vanilla's `.string` lines have:
 *
 * ```
 * msgbox("I like shorts!\n"
 *        "They're comfy and easy to wear!")
 * ```
 *
 * `indent` is what goes before each continued piece, normally the opening
 * quote's column so the pieces line up.
 */
export function asQuotedPieces(text: string, indent: string): string {
  const pieces = text.split(/(?<=(?<!\\)(?:\\\\)*\\[nlp])/u)
  return pieces.map((piece) => `"${piece}"`).join(`\n${indent}`)
}
