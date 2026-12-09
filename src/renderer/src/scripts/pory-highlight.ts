/**
 * Syntax colouring for poryscript, one line at a time.
 *
 * The same shape as `script-highlight.ts` for the ROM editor's source, so the
 * overlay editor can draw either. A line scanner, not a parser: it knows the
 * language's keywords, that `#` and `//` start a comment outside a string,
 * that a string runs to its closing quote with `\"` inside, and that a word
 * followed by `(` or standing alone at the start of a line is a command.
 * Constants are recognised by shape — `UPPER_CASE` — which is how every
 * constant the project declares is spelt, so the colourer needs no list.
 */

export type PoryHighlightKind =
  'plain' | 'keyword' | 'command' | 'label' | 'string' | 'constant' | 'number' | 'comment' | 'brace'

export interface PoryHighlightSpan {
  readonly text: string
  readonly kind: PoryHighlightKind
}

const KEYWORDS: ReadonlySet<string> = new Set([
  'script',
  'text',
  'movement',
  'mart',
  'mapscripts',
  'raw',
  'const',
  'global',
  'local',
  'if',
  'elif',
  'else',
  'while',
  'do',
  'switch',
  'case',
  'default',
  'break',
  'continue',
  'goto',
  'end',
  'return',
  'flag',
  'var',
  'defeated',
  'value',
  'format',
  'moves',
  'poryswitch'
])

const DECLARATIONS: ReadonlySet<string> = new Set([
  'script',
  'text',
  'movement',
  'mart',
  'mapscripts'
])
const CONSTANT_SHAPE = /^[A-Z][A-Z0-9_]*$/u
const NUMBER_SHAPE = /^(0x[0-9a-fA-F]+|\d+)$/u
const WORD = /[A-Za-z_][A-Za-z0-9_]*/uy

function push(spans: PoryHighlightSpan[], text: string, kind: PoryHighlightKind): void {
  if (text.length === 0) return
  const last = spans[spans.length - 1]
  if (last !== undefined && last.kind === kind) {
    spans[spans.length - 1] = { text: last.text + text, kind }
    return
  }
  spans.push({ text, kind })
}

export function highlightPoryLine(line: string): readonly PoryHighlightSpan[] {
  const spans: PoryHighlightSpan[] = []
  let index = 0
  let firstWord = true
  // The word after `script`/`text`/`movement`/`mart`/`mapscripts` is a label
  // whatever its case — `MyTown_EventScript_Npc1` is mixed by convention.
  let declaring = false

  while (index < line.length) {
    const char = line[index]

    if (char === '#' || (char === '/' && line[index + 1] === '/')) {
      push(spans, line.slice(index), 'comment')
      break
    }

    if (char === '"') {
      let scan = index + 1
      while (scan < line.length) {
        if (line[scan] === '\\') {
          scan += 2
          continue
        }
        if (line[scan] === '"') {
          scan += 1
          break
        }
        scan += 1
      }
      push(spans, line.slice(index, Math.min(scan, line.length)), 'string')
      index = Math.min(scan, line.length)
      firstWord = false
      continue
    }

    if (
      char === '{' ||
      char === '}' ||
      char === '(' ||
      char === ')' ||
      char === '[' ||
      char === ']'
    ) {
      push(spans, char, 'brace')
      index += 1
      continue
    }

    WORD.lastIndex = index
    const word = WORD.exec(line)
    if (word !== null && word.index === index) {
      const text = word[0]
      const after = line.slice(index + text.length)
      if (KEYWORDS.has(text)) {
        push(spans, text, 'keyword')
        declaring = DECLARATIONS.has(text)
        index += text.length
        firstWord = false
        continue
      }
      if (declaring && text !== 'global' && text !== 'local') {
        push(spans, text, 'label')
        declaring = false
      } else if (/^\s*(\((global|local)\))?:/u.test(after) && firstWord) push(spans, text, 'label')
      else if (CONSTANT_SHAPE.test(text)) push(spans, text, 'constant')
      else if (NUMBER_SHAPE.test(text)) push(spans, text, 'number')
      else if (after.startsWith('(') || (firstWord && /^\s*$/u.test(after)))
        push(spans, text, 'command')
      else push(spans, text, 'plain')
      index += text.length
      firstWord = false
      continue
    }

    if (/[0-9]/u.test(char)) {
      let scan = index
      while (scan < line.length && /[0-9a-fA-Fx]/u.test(line[scan])) scan += 1
      push(spans, line.slice(index, scan), 'number')
      index = scan
      firstWord = false
      continue
    }

    push(spans, char, 'plain')
    index += 1
    if (!/\s/u.test(char)) firstWord = false
  }

  return spans
}

/** The word the caret is in or just after, for completion. */
export function wordBeforeCaret(
  source: string,
  caret: number
): { readonly text: string; readonly start: number } {
  let start = caret
  while (start > 0 && /[A-Za-z0-9_]/u.test(source[start - 1])) start -= 1
  return { text: source.slice(start, caret), start }
}

/** True when the caret's word is the first thing on its line — a command. */
export function isCommandPosition(source: string, wordStart: number): boolean {
  const lineStart = source.lastIndexOf('\n', wordStart - 1) + 1
  return /^\s*$/u.test(source.slice(lineStart, wordStart))
}

/** The innermost unclosed call the caret sits in: `special`, `moves`, `applymovement`… */
export function enclosingCall(source: string, caret: number): string | null {
  const lineStart = source.lastIndexOf('\n', caret - 1) + 1
  const line = source.slice(lineStart, caret)
  let depth = 0
  for (let i = line.length - 1; i >= 0; i -= 1) {
    if (line[i] === ')') depth += 1
    else if (line[i] === '(') {
      if (depth === 0) {
        const name = /([A-Za-z_][A-Za-z0-9_]*)\s*$/u.exec(line.slice(0, i))
        return name === null ? null : name[1]
      }
      depth -= 1
    }
  }
  return null
}
