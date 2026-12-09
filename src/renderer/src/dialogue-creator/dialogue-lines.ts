/**
 * Game text as lines to edit, and back again — for the project dialogue
 * editor, where the source spells its breaks `\n`, `\l`, `\p` (and, inside
 * `format()`, `\N`).
 *
 * The escape stays visible, because a new line, a scroll and a new box are
 * three different things and the author has to be able to tell which one is
 * where; a real newline is put after it, so the box reads as the lines it will
 * draw as. Every display line is therefore exactly one line of the layout,
 * which is what lets the editor put a row, a width and a cut mark beside it.
 *
 * The round trip is exact in both directions for any source (a newline that
 * follows a break was put there by `toDisplay` and comes out again), and a
 * newline the author typed or pasted anywhere else becomes `bare` — whatever
 * break the caller says a bare newline means. An escaped backslash (`\\`) is
 * never read as the start of a break.
 */

const BREAKS_PLAIN = new Set(['n', 'l', 'p'])
const BREAKS_FORMAT = new Set(['n', 'l', 'p', 'N'])

export interface DialogueLinesOptions {
  /** `format()` text also breaks on `\N`. */
  readonly format?: boolean
}

function breaksOf(options: DialogueLinesOptions): ReadonlySet<string> {
  return options.format === true ? BREAKS_FORMAT : BREAKS_PLAIN
}

/** Source → what the editor shows. */
export function toDisplay(source: string, options: DialogueLinesOptions = {}): string {
  const breaks = breaksOf(options)
  let result = ''
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (character === '\\' && index + 1 < source.length) {
      const next = source[index + 1]
      result += character + next
      index += 1
      if (breaks.has(next)) result += '\n'
      continue
    }
    result += character
  }
  return result
}

/** What the editor shows → source. A newline not after a break becomes `bare`. */
export function toSource(
  display: string,
  bare: string,
  options: DialogueLinesOptions = {}
): string {
  const breaks = breaksOf(options)
  let result = ''
  for (let index = 0; index < display.length; index += 1) {
    const character = display[index]
    if (character === '\r') continue
    if (character === '\\' && index + 1 < display.length && display[index + 1] !== '\n') {
      const next = display[index + 1]
      result += character + next
      index += 1
      if (breaks.has(next)) {
        // The newline `toDisplay` put after it.
        if (display[index + 1] === '\r') index += 1
        if (display[index + 1] === '\n') index += 1
      }
      continue
    }
    result += character === '\n' ? bare : character
  }
  return result
}

/** The source offset a display caret sits at. */
export function sourceOffset(
  display: string,
  displayCaret: number,
  bare: string,
  options: DialogueLinesOptions = {}
): number {
  return toSource(display.slice(0, displayCaret), bare, options).length
}

/** The display offset for a source caret — after a break, the start of the next line. */
export function displayOffset(
  source: string,
  sourceCaret: number,
  options: DialogueLinesOptions = {}
): number {
  return toDisplay(source.slice(0, sourceCaret), options).length
}
