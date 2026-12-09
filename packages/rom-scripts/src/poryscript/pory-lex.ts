/**
 * Poryscript's tokens, with where each one is in the file.
 *
 * A port of the token rules in poryscript's `lexer/lexer.go` (3.6.1), kept to
 * what a structured editor needs: every token carries its offsets, so any
 * statement the parser builds can be spliced back into the file it came from
 * without retyping anything around it. Comments are tokens too — the lexer
 * drops them, but an outline that lost a person's comments would be a worse
 * editor than the text it sits beside.
 */

export type PoryTokenType =
  | 'ident'
  | 'keyword'
  | 'int'
  | 'string'
  | 'stringtype'
  | 'raw'
  | 'comment'
  | 'punct'
  | 'illegal'
  | 'eof'

export interface PoryToken {
  readonly type: PoryTokenType
  /** The source text of the token: for a string, including its quotes. */
  readonly text: string
  readonly start: number
  readonly end: number
}

/** `token.go`'s keyword table. `TRUE`/`FALSE` are values rather than words here. */
export const PORY_KEYWORDS: ReadonlySet<string> = new Set([
  'script',
  'raw',
  'text',
  'movement',
  'mart',
  'mapscripts',
  'format',
  'var',
  'flag',
  'defeated',
  'if',
  'else',
  'elif',
  'do',
  'while',
  'break',
  'continue',
  'switch',
  'case',
  'default',
  'global',
  'local',
  'poryswitch',
  'const',
  'value',
  'moves'
])

const TWO_CHARACTER = new Set(['==', '!=', '<=', '>=', '&&', '||'])
const ONE_CHARACTER = new Set(['=', '<', '>', '!', '*', ',', ':', '(', ')', '{', '}', '[', ']'])

const isLetter = (character: string): boolean => /\p{L}|_/u.test(character)
const isDigit = (character: string): boolean => character >= '0' && character <= '9'

export function lexPory(source: string): PoryToken[] {
  const tokens: PoryToken[] = []
  let index = 0
  const push = (type: PoryTokenType, start: number, end: number): void => {
    tokens.push({ type, text: source.slice(start, end), start, end })
  }

  while (index < source.length) {
    const character = source[index]
    if (character === ' ' || character === '\t' || character === '\n' || character === '\r') {
      index += 1
      continue
    }
    if (character === '#' || (character === '/' && source[index + 1] === '/')) {
      const newline = source.indexOf('\n', index)
      const end = newline === -1 ? source.length : newline
      push('comment', index, end)
      index = end
      continue
    }
    if (character === '"') {
      index = readString(source, index)
      continue
    }
    if (character === '`') {
      const close = source.indexOf('`', index + 1)
      const end = close === -1 ? source.length : close + 1
      push('raw', index, end)
      index = end
      continue
    }
    const pair = source.slice(index, index + 2)
    if (TWO_CHARACTER.has(pair)) {
      push('punct', index, index + 2)
      index += 2
      continue
    }
    if (ONE_CHARACTER.has(character)) {
      push('punct', index, index + 1)
      index += 1
      continue
    }
    if (isLetter(character)) {
      const start = index
      index += 1
      while (index < source.length && (isLetter(source[index]) || isDigit(source[index])))
        index += 1
      const word = source.slice(start, index)
      // An identifier right against a quote is the string's type: `braille"…"`.
      if (source[index] === '"') {
        push('stringtype', start, index)
        continue
      }
      push(PORY_KEYWORDS.has(word) ? 'keyword' : 'ident', start, index)
      continue
    }
    if (isDigit(character) || (character === '-' && isDigit(source[index + 1] ?? ''))) {
      const start = index
      index += 1
      if (character === '0' && (source[index] === 'x' || source[index] === 'X')) index += 1
      while (index < source.length && /[0-9a-fA-F]/u.test(source[index])) index += 1
      push('int', start, index)
      continue
    }
    push('illegal', index, index + 1)
    index += 1
  }
  push('eof', source.length, source.length)
  return tokens

  /**
   * A string runs quote to quote across lines; quoted pieces separated by
   * only whitespace and comments are one string continued (`readString`), and
   * come out as one token spanning all of them.
   */
  function readString(text: string, from: number): number {
    let at = from
    let end = from
    while (text[at] === '"') {
      let scan = at + 1
      while (scan < text.length && text[scan] !== '"') scan += text[scan] === '\\' ? 2 : 1
      end = Math.min(scan + 1, text.length)
      at = end
      // Whitespace and comments between continued pieces belong to the string.
      for (;;) {
        while (at < text.length && /\s/u.test(text[at])) at += 1
        if (text[at] === '#' || (text[at] === '/' && text[at + 1] === '/')) {
          const newline = text.indexOf('\n', at)
          at = newline === -1 ? text.length : newline
          continue
        }
        break
      }
    }
    push('string', from, end)
    return end
  }
}

/** The quoted pieces of a string token, as offsets of what is between each pair of quotes. */
export function stringPieces(
  source: string,
  token: PoryToken
): readonly { readonly start: number; readonly end: number }[] {
  const pieces: { start: number; end: number }[] = []
  let at = token.start
  while (at < token.end) {
    if (source[at] === '"') {
      let scan = at + 1
      while (scan < token.end && source[scan] !== '"') scan += source[scan] === '\\' ? 2 : 1
      pieces.push({ start: at + 1, end: Math.min(scan, token.end) })
      at = scan + 1
      continue
    }
    if (source[at] === '#' || (source[at] === '/' && source[at + 1] === '/')) {
      const newline = source.indexOf('\n', at)
      at = newline === -1 ? token.end : newline
      continue
    }
    at += 1
  }
  return pieces
}
