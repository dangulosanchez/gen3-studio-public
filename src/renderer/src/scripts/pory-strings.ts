import { autoStringValue } from '@gen3/rom-text'
import type { DialogueForm, DialogueFormatArguments } from '../dialogue-creator/dialogue-fit'

/**
 * The strings in a poryscript file, found the way its lexer finds them.
 *
 * `dialogueAroundCaret` used to look for the nearest `(` above the caret and
 * `)` below it, so a line of dialogue with a parenthesis in it — "(He looks
 * tired.)" — lost its preview, a `text` block's `{ … }` had none, and a string
 * that runs over several lines was not a string at all. This reads the file
 * once, as poryscript does: comments (`#`, `//`) and `raw` blocks are not
 * code, a string runs from quote to quote across lines, and quoted pieces with
 * only whitespace or comments between them are one string continued
 * (`readString` in `lexer.go` joins them).
 */

/** One `"…"` — offsets of what is between the quotes. */
export interface PoryStringRun {
  readonly start: number
  readonly end: number
}

/** Every string literal in the file, in order. */
export function poryStringRuns(source: string): readonly PoryStringRun[] {
  const runs: PoryStringRun[] = []
  let index = 0
  while (index < source.length) {
    const character = source[index]
    if (character === '#' || (character === '/' && source[index + 1] === '/')) {
      const newline = source.indexOf('\n', index)
      index = newline === -1 ? source.length : newline + 1
      continue
    }
    if (character === '`') {
      const close = source.indexOf('`', index + 1)
      index = close === -1 ? source.length : close + 1
      continue
    }
    if (character === '"') {
      const start = index + 1
      let scan = start
      while (scan < source.length && source[scan] !== '"') scan += source[scan] === '\\' ? 2 : 1
      runs.push({ start, end: Math.min(scan, source.length) })
      index = scan + 1
      continue
    }
    index += 1
  }
  return runs
}

/** True when nothing but whitespace and comments lies between two offsets. */
function onlyGap(source: string, from: number, to: number): boolean {
  return /^(?:\s|#[^\n]*|\/\/[^\n]*)*$/u.test(source.slice(from, to))
}

export interface PoryDialogueAtCaret {
  /** The quoted pieces of this one string, in order. */
  readonly runs: readonly PoryStringRun[]
  /** The piece the caret is in. */
  readonly runIndex: number
  /** What the string is, in escaped form — a multi-line piece already read as the lexer reads it. */
  readonly text: string
  /** The same, up to the caret: what Enter's choice of break is made from. */
  readonly textBeforeCaret: string
  readonly form: DialogueForm
  readonly format: DialogueFormatArguments | null
  /** From the first opening quote to after the last closing one. */
  readonly start: number
  readonly end: number
}

/** The string the caret is inside, with how the build will treat it; null outside one. */
export function dialogueAt(source: string, caret: number): PoryDialogueAtCaret | null {
  const runs = poryStringRuns(source)
  const at = runs.findIndex((run) => caret >= run.start && caret <= run.end)
  if (at === -1) return null

  let first = at
  while (first > 0 && onlyGap(source, runs[first - 1].end + 1, runs[first].start - 1)) first -= 1
  let last = at
  while (last < runs.length - 1 && onlyGap(source, runs[last].end + 1, runs[last + 1].start - 1)) {
    last += 1
  }
  const group = runs.slice(first, last + 1)
  const start = group[0].start - 1
  const end = group[group.length - 1].end + 1

  const formatted = /\bformat\s*\(\s*$/u.test(source.slice(Math.max(0, start - 64), start))
  const format = formatted ? formatArgumentsAfter(source, end) : null
  const contents = group.map((run) => source.slice(run.start, run.end))
  const auto = !formatted && group.length === 1 && /[\r\n]/u.test(contents[0])
  const read = (pieces: readonly string[]): string =>
    auto ? autoStringValue(pieces.join('')) : pieces.join('')

  const runIndex = at - first
  const before = [...contents.slice(0, runIndex), source.slice(group[runIndex].start, caret)]
  return {
    runs: group,
    runIndex,
    text: read(contents),
    // A break the lexer writes only once something follows it still counts
    // before the caret, so read the prefix with something following.
    textBeforeCaret: auto ? read([...before, 'x']).slice(0, -1) : read(before),
    form: formatted ? 'format' : auto ? 'auto' : 'plain',
    format,
    start,
    end
  }
}

/** `format("…", "font", 180)` or `format("…", numLines=3)`: what follows the text. */
function formatArgumentsAfter(source: string, from: number): DialogueFormatArguments {
  const found = {
    fontId: null as string | null,
    maxLineLength: null as number | null,
    numLines: null as number | null,
    cursorOverlapWidth: null as number | null
  }
  const close = source.indexOf(')', from)
  const rest = source.slice(from, close === -1 ? source.length : close)
  for (const piece of rest
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)) {
    const named = /^(\w+)\s*=\s*(.+)$/u.exec(piece)
    const value = named === null ? piece : named[2].trim()
    const text = /^"(.*)"$/u.exec(value)?.[1] ?? null
    const number = /^-?(?:0x[0-9a-f]+|\d+)$/iu.test(value) ? Number(value) : null
    const key = named?.[1] ?? (text !== null ? 'fontId' : 'maxLineLength')
    if (key === 'fontId' && text !== null) found.fontId = text
    else if (key === 'maxLineLength' && number !== null) found.maxLineLength = number
    else if (key === 'numLines' && number !== null) found.numLines = number
    else if (key === 'cursorOverlapWidth' && number !== null) found.cursorOverlapWidth = number
  }
  return found
}
