import { lexPory, parsePory, type PoryFile, type PorySpan } from '@gen3/rom-scripts'

/**
 * What a map's `scripts.pory` declares, as the navigator lists it, and one
 * declaration cut out of the file to be edited on its own.
 *
 * Choosing one script means seeing only that script — its steps in Outline,
 * its lines in Source — while the file stays the one thing that is staged,
 * checked and written. So the piece is always a *window* on the draft: its
 * characters are the file's, found again by name on every read, and an edit
 * is spliced back between the text before and after it. Nothing about the
 * rest of the file is retyped.
 */

export type PoryTreeKind = 'mapscripts' | 'script' | 'text' | 'movement' | 'mart' | 'raw'

export interface PoryTreeItem {
  readonly kind: PoryTreeKind
  readonly name: string
  /** The name without the map's own prefix: `LittleBoy` for `Route102_EventScript_LittleBoy`. */
  readonly short: string
  readonly offset: number
}

const PREFIXES = ['EventScript_', 'Text_', 'Movement_', 'Mart_', 'MapScripts']

/** `Route102_EventScript_LittleBoy` → `LittleBoy`; a name from elsewhere is left whole. */
export function shortName(name: string, map: string): string {
  if (!name.startsWith(`${map}_`)) return name
  const rest = name.slice(map.length + 1)
  for (const prefix of PREFIXES) {
    if (rest === prefix) return rest
    if (rest.startsWith(prefix) && rest.length > prefix.length) return rest.slice(prefix.length)
  }
  return rest
}

/** Script labels a `raw` block declares — not its data labels, which scripts name. */
function rawLabels(source: string, span: PorySpan): { name: string; offset: number }[] {
  const body = source.slice(span.start, span.end)
  const found: { name: string; offset: number }[] = []
  for (const match of body.matchAll(/^([A-Za-z_]\w*)::?[ \t]*$/gmu)) {
    if (/_(?:Text|Movement|Mart|Items?)_/u.test(match[1])) continue
    found.push({ name: match[1], offset: span.start + (match.index ?? 0) })
  }
  return found
}

/** Everything the file declares that a person would open, in file order. */
export function poryTreeItems(
  source: string,
  map: string,
  file = parsePory(source)
): PoryTreeItem[] {
  const items: PoryTreeItem[] = []
  for (const statement of file.statements) {
    if (statement.kind === 'raw') {
      for (const label of rawLabels(source, statement.span))
        items.push({
          kind: 'raw',
          name: label.name,
          short: shortName(label.name, map),
          offset: label.offset
        })
      continue
    }
    if (statement.kind === 'const' || statement.kind === 'comment') continue
    items.push({
      kind: statement.kind,
      name: statement.name,
      short: shortName(statement.name, map),
      offset: statement.span.start
    })
  }
  return items
}

export interface PoryPiece {
  readonly kind: PoryTreeKind
  readonly name: string
  /** Where the declaration sits in the file; for a `raw` label, its whole block. */
  readonly span: PorySpan
  /** 1-based line of the file the piece starts on. */
  readonly firstLine: number
}

/** The declaration named `name`, found afresh in the current draft; null when it is gone. */
export function findPiece(
  source: string,
  name: string,
  file = parsePory(source)
): PoryPiece | null {
  for (const statement of file.statements) {
    if (statement.kind === 'raw') {
      if (!rawLabels(source, statement.span).some((label) => label.name === name)) continue
    } else if (
      statement.kind === 'const' ||
      statement.kind === 'comment' ||
      statement.name !== name
    ) {
      continue
    }
    return {
      kind: statement.kind,
      name,
      span: statement.span,
      firstLine: source.slice(0, statement.span.start).split('\n').length
    }
  }
  return null
}

/**
 * The file with the piece's characters replaced by `next`, and the name the
 * piece now goes by — renaming a script in its own Source keeps it chosen.
 */
export function replacePiece(
  source: string,
  piece: PoryPiece,
  next: string
): { readonly source: string; readonly name: string } {
  const written = source.slice(0, piece.span.start) + next + source.slice(piece.span.end)
  if (piece.kind === 'raw') return { source: written, name: piece.name }
  const renamed = parsePory(next).statements.find(
    (statement) =>
      statement.kind !== 'raw' && statement.kind !== 'const' && statement.kind !== 'comment'
  )
  return {
    source: written,
    name: renamed !== undefined && 'name' in renamed ? renamed.name : piece.name
  }
}

/** A script name the file and project do not have yet: `<Map>_EventScript_New`, then `New2`… */
export function freshScriptName(map: string, taken: ReadonlySet<string>): string {
  for (let count = 1; ; count += 1) {
    const name = `${map}_EventScript_New${count === 1 ? '' : count}`
    if (!taken.has(name)) return name
  }
}

/**
 * The file with a new, empty script at its end — one that compiles, so the
 * check under the editor stays quiet until something is written in it.
 */
export function appendScript(
  source: string,
  name: string,
  steps: readonly string[] = ['lock', 'faceplayer', 'release', 'end']
): string {
  const body = `script ${name} {\n${steps.map((step) => `    ${step}\n`).join('')}}\n`
  const trimmed = source.replace(/\s+$/u, '')
  return trimmed === '' ? body : `${trimmed}\n\n${body}`
}

/** Whole-word occurrences of `from` in assembly text, outside its quoted strings. */
function renameInAssembly(text: string, from: string, to: string): string {
  const word = new RegExp(`\\b${from}\\b`, 'gu')
  return text
    .split('\n')
    .map((line) =>
      line
        .split('"')
        .map((segment, index) => (index % 2 === 0 ? segment.replace(word, to) : segment))
        .join('"')
    )
    .join('\n')
}

/**
 * The file with a label renamed wherever it is a name: its declaration, every
 * `goto`, `call`, `msgbox` or `applymovement` that names it, and the labels of
 * `raw` assembly. Never inside a string — "Go to Route102_Sign" in dialogue
 * is words, not a reference.
 */
export function renameLabel(source: string, from: string, to: string): string {
  if (from === to) return source
  let written = ''
  let at = 0
  for (const token of lexPory(source)) {
    const replaced =
      token.type === 'ident' && token.text === from
        ? to
        : token.type === 'raw' && token.text.includes(from)
          ? renameInAssembly(token.text, from, to)
          : null
    if (replaced === null) continue
    written += source.slice(at, token.start) + replaced
    at = token.end
  }
  return written + source.slice(at)
}

export type { PoryFile }
