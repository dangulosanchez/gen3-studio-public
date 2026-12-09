import { lexPory, type PorySpan, type PoryToken } from '@gen3/rom-scripts'

/**
 * A map's own scripts table — what runs when the map loads, on each frame,
 * on a warp in — read from a `mapscripts` block, and edited in place.
 *
 * ```
 * mapscripts Town_MapScripts {
 *     MAP_SCRIPT_ON_TRANSITION: Town_OnTransition
 *     MAP_SCRIPT_ON_RESUME { setflag(FLAG_TEMP_1) }
 *     MAP_SCRIPT_ON_FRAME_TABLE [
 *         VAR_STORY, 2: Town_EventScript_Cutscene
 *     ]
 * }
 * ```
 *
 * The parser keeps the block whole, so this reads its tokens: each entry, the
 * label it names or the steps written in place, and each row of a table.
 * Every edit is a splice of the piece it changes; steps written in place are
 * left to Source.
 */

export type MapScriptTarget =
  | { readonly kind: 'label'; readonly name: string; readonly span: PorySpan }
  | { readonly kind: 'inline'; readonly span: PorySpan }

export interface MapScriptRow {
  readonly variable: string
  readonly variableSpan: PorySpan
  readonly value: string
  readonly valueSpan: PorySpan
  readonly target: MapScriptTarget
  readonly span: PorySpan
}

export interface MapScriptEntry {
  readonly type: string
  readonly typeSpan: PorySpan
  /** A label or steps for a plain entry; null for a table. */
  readonly target: MapScriptTarget | null
  /** The rows of a table entry (`…_TABLE [ … ]`); null otherwise. */
  readonly rows: readonly MapScriptRow[] | null
  /** Where a table's `]` is, for adding a row before it. */
  readonly tableClose: number | null
  readonly span: PorySpan
}

export interface MapScriptsBlock {
  readonly name: string
  readonly entries: readonly MapScriptEntry[]
  /** Offsets of the block's own `{` and `}`. */
  readonly open: number
  readonly close: number
}

/** The table types, whose entries are rows of variable, value and script. */
export const TABLE_TYPES = new Set([
  'MAP_SCRIPT_ON_FRAME_TABLE',
  'MAP_SCRIPT_ON_WARP_INTO_MAP_TABLE'
])

/** Each type in words, as a person would say when it runs. */
export const MAP_SCRIPT_WORDS: Readonly<Record<string, string>> = {
  MAP_SCRIPT_ON_LOAD: 'When the map loads',
  MAP_SCRIPT_ON_TRANSITION: 'When the player enters, before it fades in',
  MAP_SCRIPT_ON_RESUME: 'When the map comes back (after a menu or battle)',
  MAP_SCRIPT_ON_RETURN_TO_FIELD: 'When returning to the field',
  MAP_SCRIPT_ON_DIVE_WARP: 'On diving or surfacing here',
  MAP_SCRIPT_ON_FRAME_TABLE: 'Every frame, while a variable is…',
  MAP_SCRIPT_ON_WARP_INTO_MAP_TABLE: 'On warping in, when a variable is…'
}

/** Skips a balanced `{…}` or `[…]` from the opener at `index`; returns the closer's index. */
function skipBalanced(tokens: readonly PoryToken[], index: number): number {
  const open = tokens[index].text
  const close = open === '{' ? '}' : ']'
  let depth = 0
  for (let at = index; at < tokens.length; at += 1) {
    if (tokens[at].text === open) depth += 1
    else if (tokens[at].text === close) {
      depth -= 1
      if (depth === 0) return at
    }
  }
  return tokens.length - 1
}

/** A plain entry's or a row's target: `: Label` or `{ steps }`, from `index`. */
function readTarget(
  tokens: readonly PoryToken[],
  index: number
): { target: MapScriptTarget; next: number } | null {
  const token = tokens[index]
  if (token?.text === ':' && tokens[index + 1]?.type === 'ident') {
    const label = tokens[index + 1]
    return {
      target: { kind: 'label', name: label.text, span: { start: label.start, end: label.end } },
      next: index + 2
    }
  }
  if (token?.text === '{') {
    const closer = skipBalanced(tokens, index)
    return {
      target: { kind: 'inline', span: { start: token.start, end: tokens[closer].end } },
      next: closer + 1
    }
  }
  return null
}

export function readMapScripts(source: string, span: PorySpan): MapScriptsBlock | null {
  const tokens = lexPory(source.slice(span.start, span.end))
    .filter((token) => token.type !== 'comment')
    .map((token) => ({ ...token, start: token.start + span.start, end: token.end + span.start }))
  const nameToken = tokens[1]
  const openAt = tokens.findIndex((token) => token.text === '{')
  if (nameToken === undefined || openAt === -1) return null
  const closeAt = skipBalanced(tokens, openAt)
  const entries: MapScriptEntry[] = []
  let at = openAt + 1
  while (at < closeAt) {
    const type = tokens[at]
    if (type.type !== 'ident') {
      at += 1
      continue
    }
    const typeSpan = { start: type.start, end: type.end }
    if (tokens[at + 1]?.text === '[') {
      const tableCloseAt = skipBalanced(tokens, at + 1)
      const rows: MapScriptRow[] = []
      let row = at + 2
      while (row < tableCloseAt) {
        const variable = tokens[row]
        const comma = tokens[row + 1]
        const value = tokens[row + 2]
        if (variable?.type !== 'ident' || comma?.text !== ',' || value === undefined) {
          row += 1
          continue
        }
        const read = readTarget(tokens, row + 3)
        if (read === null) {
          row += 3
          continue
        }
        rows.push({
          variable: variable.text,
          variableSpan: { start: variable.start, end: variable.end },
          value: value.text,
          valueSpan: { start: value.start, end: value.end },
          target: read.target,
          span: { start: variable.start, end: read.target.span.end }
        })
        row = read.next
      }
      entries.push({
        type: type.text,
        typeSpan,
        target: null,
        rows,
        tableClose: tokens[tableCloseAt].start,
        span: { start: type.start, end: tokens[tableCloseAt].end }
      })
      at = tableCloseAt + 1
      continue
    }
    const read = readTarget(tokens, at + 1)
    if (read === null) {
      at += 1
      continue
    }
    entries.push({
      type: type.text,
      typeSpan,
      target: read.target,
      rows: null,
      tableClose: null,
      span: { start: type.start, end: read.target.span.end }
    })
    at = read.next
  }
  return { name: nameToken.text, entries, open: tokens[openAt].start, close: tokens[closeAt].start }
}

export function replaceSpan(source: string, span: PorySpan, text: string): string {
  return source.slice(0, span.start) + text + source.slice(span.end)
}

/** The whole lines a span sits on, so taking it out leaves no blank line behind. */
function lineSpan(source: string, span: PorySpan): PorySpan {
  const start = source.lastIndexOf('\n', span.start - 1) + 1
  const newline = source.indexOf('\n', span.end)
  const onlyThis =
    source.slice(start, span.start).trim() === '' &&
    source.slice(span.end, newline === -1 ? source.length : newline).trim() === ''
  return onlyThis ? { start, end: newline === -1 ? source.length : newline + 1 } : span
}

export function removeEntry(source: string, entry: MapScriptEntry | MapScriptRow): string {
  return replaceSpan(source, lineSpan(source, entry.span), '')
}

/** A new entry at the end of the block; `mapscripts X {}` opens up to hold it. */
export function addEntry(source: string, block: MapScriptsBlock, text: string): string {
  const inside = source.slice(block.open + 1, block.close)
  if (inside.trim() === '')
    return replaceSpan(source, { start: block.open, end: block.close + 1 }, `{\n    ${text}\n}`)
  const lineStart = source.lastIndexOf('\n', block.close - 1) + 1
  const beforeClose = source.slice(lineStart, block.close)
  // `}` on a line of its own: the entry goes on the line above it.
  if (beforeClose.trim() === '')
    return source.slice(0, lineStart) + `    ${text}\n` + source.slice(lineStart)
  return source.slice(0, block.close) + `\n    ${text}\n` + source.slice(block.close)
}

/** A new row at the end of a table. */
export function addRow(source: string, entry: MapScriptEntry, text: string): string {
  if (entry.tableClose === null) return source
  const close = entry.tableClose
  const lineStart = source.lastIndexOf('\n', close - 1) + 1
  if (source.slice(lineStart, close).trim() === '')
    return source.slice(0, lineStart) + `        ${text}\n` + source.slice(lineStart)
  return source.slice(0, close) + `\n        ${text}\n    ` + source.slice(close)
}

export function entryText(type: string, label: string): string {
  return TABLE_TYPES.has(type)
    ? `${type} [\n        VAR_TEMP_0, 0: ${label}\n    ]`
    : `${type}: ${label}`
}
