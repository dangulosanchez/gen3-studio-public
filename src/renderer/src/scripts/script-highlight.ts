/**
 * Syntax tokens for the script text editor — the coloring layer drawn
 * behind the (transparent-text) textarea in `CommandTextEditor.tsx`.
 *
 * Deliberately a *lexer*, not a parser: it never decides whether a line is
 * valid (the parser and the bad-line marker own that), only what each run
 * of characters reads as. It must therefore never throw, and every
 * character of the input line must come back out exactly once, in order —
 * the layer underneath has to align with the textarea glyph-for-glyph, so
 * dropping or reordering even one space would shear the whole display.
 *
 * The token taxonomy mirrors what XSE and HexManiacAdvance both color:
 * commands, constants, quoted dialogue, numbers, comments — plus this
 * app's own label/`#dynamic` line shapes.
 */

export type HighlightKind =
  'plain' | 'mnemonic' | 'label' | 'directive' | 'text' | 'name' | 'number' | 'comment'

export interface HighlightSpan {
  readonly text: string
  readonly kind: HighlightKind
}

const LABEL_SHAPE = /^[A-Za-z_]\w*:$/u
const ORG_SHAPE = /^#org\s+@[A-Za-z_]\w*$/u
const NUMBER_SHAPE = /^(0x[0-9a-fA-F]+|\d+)$/u

/**
 * Index of the first live (non-quoted) `'` on the line, or -1 — the same
 * quote-aware scan `stripComment` does in `command-rows.ts`, kept separate
 * because this one needs the position, not the truncated string.
 */
function commentStart(line: string): number {
  let inQuotes = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (inQuotes) {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === '"') inQuotes = false
      continue
    }
    if (char === '"') {
      inQuotes = true
      continue
    }
    if (char === "'") return index
  }
  return -1
}

function pushSpan(spans: HighlightSpan[], text: string, kind: HighlightKind): void {
  if (text.length === 0) return
  const last = spans[spans.length - 1]
  if (last !== undefined && last.kind === kind) {
    spans[spans.length - 1] = { text: last.text + text, kind }
    return
  }
  spans.push({ text, kind })
}

/** Everything after the mnemonic: quoted text, numbers, names, punctuation. */
function scanOperands(spans: HighlightSpan[], rest: string): void {
  let index = 0
  while (index < rest.length) {
    const char = rest[index]

    if (char === '"') {
      // The whole quoted span, escapes and closing quote included — or to
      // the end of the line when unterminated, which is still dialogue
      // being typed, not an error for a colorer to decide.
      let scan = index + 1
      while (scan < rest.length) {
        if (rest[scan] === '\\') {
          scan += 2
          continue
        }
        if (rest[scan] === '"') {
          scan += 1
          break
        }
        scan += 1
      }
      pushSpan(spans, rest.slice(index, scan), 'text')
      index = scan
      continue
    }

    if (/[@A-Za-z0-9_]/u.test(char)) {
      let scan = index
      while (scan < rest.length && /[@A-Za-z0-9_]/u.test(rest[scan])) scan += 1
      const token = rest.slice(index, scan)
      const bare = token.startsWith('@') ? token.slice(1) : token
      pushSpan(spans, token, NUMBER_SHAPE.test(bare) ? 'number' : 'name')
      index = scan
      continue
    }

    pushSpan(spans, char, 'plain')
    index += 1
  }
}

/** One line as an ordered, complete list of colored spans. */
export function highlightScriptLine(line: string): readonly HighlightSpan[] {
  const spans: HighlightSpan[] = []

  const comment = commentStart(line)
  const code = comment === -1 ? line : line.slice(0, comment)
  const trimmed = code.trim()

  if (trimmed.length > 0) {
    const leading = code.slice(0, code.indexOf(trimmed[0]))
    const trailing = code.slice(leading.length + trimmed.length)
    pushSpan(spans, leading, 'plain')

    if (LABEL_SHAPE.test(trimmed) || ORG_SHAPE.test(trimmed)) {
      pushSpan(spans, trimmed, 'label')
    } else if (trimmed.startsWith('#')) {
      pushSpan(spans, trimmed, 'directive')
    } else {
      const whitespace = /\s/u.exec(trimmed)
      if (whitespace === null) {
        pushSpan(spans, trimmed, 'mnemonic')
      } else {
        pushSpan(spans, trimmed.slice(0, whitespace.index), 'mnemonic')
        scanOperands(spans, trimmed.slice(whitespace.index))
      }
    }
    pushSpan(spans, trailing, 'plain')
  } else {
    pushSpan(spans, code, 'plain')
  }

  if (comment !== -1) pushSpan(spans, line.slice(comment), 'comment')
  return spans
}
