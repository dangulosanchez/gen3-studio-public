import { autoStringValue } from '@gen3/rom-text'
import { indexPory, type PoryIndexedStatement } from './pory'
import { splitArguments } from './pory-summary'

/**
 * The words one script shows the player, found and replaced in place.
 *
 * Over half of everything on a map is a single `msgbox`, and changing what a
 * person says is the commonest edit there is. Until now it meant opening the
 * Scripts workspace, finding the label, finding the string inside it and
 * editing poryscript — which is the right way in for a story beat and far too
 * much ceremony for "this sign should say Route 2 instead".
 *
 * **Raw, exactly as written between the quotes.** `\n`, `\l`, `\p` and
 * `{PLAYER}` all come back untouched, for the reason `project-text.ts` sets out
 * at length: each is a distinct byte and no decoded form can tell them apart,
 * so raw is the only form in which reading and writing back is a no-op. The
 * preview is a separate, one-way thing.
 *
 * Only the strings a script *shows* are offered. A movement label, a flag, a
 * trainer id and a script it jumps to are all identifiers, and offering them as
 * text to type over is how a map stops building.
 */

/** A string one script shows, and where it sits in the file it was read from. */
export interface PoryMessage {
  /** Offsets into the whole file, of the text between the quotes. */
  readonly start: number
  readonly end: number
  /** Raw source form: `Hi, {PLAYER}!\nGood to see you.` */
  readonly text: string
  /** `msgbox`, `message`, `trainerbattle_single`… — what shows it. */
  readonly command: string
  /**
   * The `text` block it lives in, when it is not written inline.
   *
   * Shared by anything that names the same label, so an edit reaches every one
   * of them; a caller says so before writing rather than surprising somebody.
   */
  readonly sharedAs: string | null
  /**
   * How the build turns these words into lines. `plain` text breaks where it
   * says; `format` is wrapped by poryscript when the project builds, with
   * `format`'s own arguments; `auto` is poryscript's multi-line string, whose
   * line breaks become `\n`, `\l` and `\p` — and then `text` is already in
   * that escaped form, so every caller measures and edits one spelling.
   */
  readonly form: PoryMessageForm
  readonly format: PoryFormatArguments | null
  /** How many quoted pieces the file writes it as — one per line of the box, often. */
  readonly pieces: number
}

export type PoryMessageForm = 'plain' | 'format' | 'auto'

/** `format("…", fontId, maxLineLength)` or its named parameters, as written. */
export interface PoryFormatArguments {
  readonly fontId: string | null
  readonly maxLineLength: number | null
  readonly numLines: number | null
  readonly cursorOverlapWidth: number | null
}

/** Reads `format`'s arguments after the text, positional or named. */
function formatArguments(argument: string): PoryFormatArguments | null {
  const call = /^\s*format\s*\(/u.exec(argument)
  if (call === null) return null
  const inside = argument.slice(call[0].length).replace(/\)\s*$/u, '')
  // Strip the text itself — quoted runs up to the first top-level comma.
  const rest = inside.replace(/^\s*(?:"(?:\\.|[^"\\])*"\s*)+/u, '')
  const found: {
    fontId: string | null
    maxLineLength: number | null
    numLines: number | null
    cursorOverlapWidth: number | null
  } = { fontId: null, maxLineLength: null, numLines: null, cursorOverlapWidth: null }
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

/** The commands whose arguments are words rather than identifiers. */
const SHOWS_TEXT = /\b(trainerbattle\w*|msgbox|message)\s*\(/gu

/**
 * Every message a script shows, in the order it shows them.
 *
 * A `trainerbattle` carries two — the challenge and what they say after losing
 * — and both are worth editing, so both are reported rather than only the one
 * the row happens to quote.
 */
export function findMessages(fileText: string, label: string): PoryMessage[] {
  const index = indexPory(fileText)
  const script = index.statements.find(
    (statement) => statement.kind === 'script' && statement.name === label
  )
  if (script === undefined) return []

  const texts = new Map<string, PoryIndexedStatement>()
  for (const statement of index.statements) {
    if (statement.kind === 'text' && statement.name !== null) texts.set(statement.name, statement)
  }

  const messages: PoryMessage[] = []
  const body = fileText.slice(script.start, script.end)
  for (const call of body.matchAll(SHOWS_TEXT)) {
    const command = call[1]
    const open = script.start + call.index + call[0].length
    for (const argument of splitArguments(fileText, open)) {
      const format = formatArguments(argument)
      // Only the text: a `format()` font name is quoted too.
      const quoted = textRuns(fileText, quotedRuns(fileText, argument, open), format)
      if (quoted.length > 0) {
        // Several quoted runs in one argument are one message continued, which
        // is what `format("…" "…")` is. Only a single run can be edited as one
        // box; more than one is offered as the words it already holds, joined,
        // and replacing it collapses them — which is what the author asked for.
        messages.push(message(quoted, command, null, format))
        continue
      }
      const named = /^\s*([A-Za-z_]\w*)\s*$/u.exec(argument)
      const block = named === null ? undefined : texts.get(named[1])
      if (block === undefined) continue
      const blockText = fileText.slice(block.start, block.end)
      const inner = blockText.slice(blockText.indexOf('{') + 1, blockText.lastIndexOf('}'))
      const blockFormat = formatArguments(inner)
      const runs = textRuns(fileText, quotedRuns(fileText, blockText, block.start), blockFormat)
      if (runs.length === 0) continue
      messages.push(message(runs, command, named === null ? null : named[1], blockFormat))
    }
  }
  return messages
}

function message(
  runs: readonly { start: number; end: number; text: string }[],
  command: string,
  sharedAs: string | null,
  format: PoryFormatArguments | null
): PoryMessage {
  const joined = runs.map((run) => run.text).join('')
  const auto = format === null && runs.length === 1 && /[\r\n]/u.test(joined)
  return {
    start: runs[0].start,
    end: runs[runs.length - 1].end,
    text: auto ? autoStringValue(joined) : joined,
    command,
    sharedAs,
    form: format !== null ? 'format' : auto ? 'auto' : 'plain',
    format,
    pieces: runs.length
  }
}

/**
 * The runs that are the words. In `format("…" "…", "1_latin_frlg")` the font
 * is a quoted string too; the words are the runs before the first comma.
 */
function textRuns<T extends { start: number; end: number; text: string }>(
  fileText: string,
  runs: readonly T[],
  format: PoryFormatArguments | null
): readonly T[] {
  if (format === null || runs.length < 2) return runs
  // The words end at the first run a comma separates from the one before.
  const after = runs.findIndex(
    (run, index) => index > 0 && fileText.slice(runs[index - 1].end, run.start).includes(',')
  )
  return after === -1 ? runs : runs.slice(0, after)
}

/** Every `"…"` in `fragment`, with offsets relative to where the fragment starts. */
function quotedRuns(
  fileText: string,
  fragment: string,
  offset: number
): { start: number; end: number; text: string }[] {
  const at = fileText.indexOf(fragment, offset)
  const base = at === -1 ? offset : at
  return [...fragment.matchAll(/"((?:\\.|[^"\\])*)"/gu)].map((match) => ({
    // Inside the quotes: replacing them too would lose the quotes themselves.
    start: base + match.index + 1,
    end: base + match.index + 1 + match[1].length,
    text: match[1]
  }))
}

/** Backslash sequences other than the three `charmap.txt` defines. */
const BAD_ESCAPE = /\\(?![nlp])(.|$)/u
/** …and `\N`, which only `format()` understands: a break it spells for you. */
const BAD_FORMAT_ESCAPE = /\\(?![nlpN])(.|$)/u

/**
 * What must be true of a replacement before it is worth compiling.
 *
 * The same rules `project-text.ts` applies to a `.string`, for the same reason:
 * everything refused here either fails to build or corrupts the text at
 * runtime. Nothing about *style* is refused — a box that is too wide, or a `\n`
 * where `\l` would scroll better, are the author's to judge.
 */
export function messageProblem(
  text: string,
  options: { readonly form?: PoryMessageForm } = {}
): string | null {
  if (text.includes('"')) {
    return 'A double quote cannot appear in game text — charmap.txt maps no character to it'
  }
  const escape = (options.form === 'format' ? BAD_FORMAT_ESCAPE : BAD_ESCAPE).exec(text)
  if (escape !== null) {
    const shown = escape[1] === '' ? 'end of text' : `\\${escape[1]}`
    return `${shown} is not one of the escapes this project defines: \\n (new line), \\l (scroll), \\p (new box)`
  }
  if (/[\n\r]/u.test(text)) {
    return 'A message is one line of source; use \\n, \\l or \\p for line breaks'
  }
  // poryscript writes the terminator itself, so a `$` here would be shown.
  if (text.endsWith('$')) {
    return 'poryscript ends the string itself — a trailing $ would be drawn as a character'
  }
  return null
}

/**
 * The file with one message replaced, and nothing else retyped.
 *
 * Offsets rather than a re-render of the statement: this file was written by
 * hand or by the importer, and a `git diff` that says only what changed is what
 * makes the edit reviewable.
 */
export function replaceMessage(fileText: string, message: PoryMessage, text: string): string {
  return fileText.slice(0, message.start) + text + fileText.slice(message.end)
}

/** `Hi,\nfriend.\pBye.` as it reads on screen. One way: several escapes collapse. */
export function messagePreview(text: string): string {
  return text.replace(/\\p/gu, '\n\n').replace(/\\[nl]/gu, '\n')
}
