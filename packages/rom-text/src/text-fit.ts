import { encodeGen3Text } from './gen3-text'
import { layoutGen3Text, MESSAGE_BOX_LINE_COUNT, MESSAGE_BOX_WIDTH_PX } from './text-layout'

/**
 * Automatic dialogue fitting — XSE's "Text Adjuster" idea, done with the
 * game's own glyph widths instead of a character count. Prose goes in;
 * text that fits the standard message box comes out, broken the way vanilla
 * scripts and poryscript's `format()` break it: `{FE}` (`\n`) after the
 * first line of a box, `{FA}` (`\l`, wait and scroll) after every later
 * line, so a long speech rolls up a line at a time rather than clearing.
 *
 * What's soft and what's hard: spaces, `{FE}` and `{FA}` are rewrap fodder —
 * fit writes both itself, so running it twice, or after an edit, re-flows
 * the same prose. `{FB}` (`\p`) is the author's own new box and is kept
 * exactly where it is, each side fitted independently. Runs of whitespace
 * collapse to one space, the same as any re-flow.
 *
 * This used to join a box's two lines with `{FA}` and every box with `{FB}`,
 * which reads as fitting in a preview and in game waits for A after every
 * single line.
 *
 * Measurement goes through `encodeGen3Text` + `layoutGen3Text` — the
 * escaped source is the input, so `{XX}` placeholders keep their
 * conservative widths and `[.]`/apostrophe shorthands measure as the
 * glyphs they become. A single word wider than the box is left on its own
 * line rather than broken mid-word; the layout preview still flags it.
 */

/** A `{XX}` escape is one atom — splitting inside it would corrupt it. */
const WORD_ATOM = /\{[0-9a-fA-F]{2}\}|\[\.\]|./gsu

const HARD_BREAK = /(\{FB\})/giu

function measurePixelWidth(sourceFragment: string): number {
  const pages = layoutGen3Text(encodeGen3Text(sourceFragment, { terminate: true }))
  return pages[0]?.lines[0]?.pixelWidth ?? 0
}

/** Splits on runs of spaces and soft `{FE}`/`{FA}` breaks, keeping escapes whole. */
function softWords(segment: string): readonly string[] {
  const spaced = segment.replace(/\{F[AE]\}/giu, ' ')
  const words: string[] = []
  let current = ''
  for (const atom of spaced.match(WORD_ATOM) ?? []) {
    if (atom === ' ' || atom === '\n' || atom === '\t') {
      if (current.length > 0) words.push(current)
      current = ''
      continue
    }
    current += atom
  }
  if (current.length > 0) words.push(current)
  return words
}

function wrapSegment(segment: string, maxWidth: number): readonly string[] {
  const words = softWords(segment)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`
    if (current.length > 0 && measurePixelWidth(candidate) > maxWidth) {
      lines.push(current)
      current = word
      continue
    }
    current = candidate
  }
  if (current.length > 0) lines.push(current)
  return lines
}

/** Lines → `{FE}` after a box's first line, `{FA}` after every later one. */
function joinAsBoxes(lines: readonly string[]): string {
  let joined = ''
  lines.forEach((line, index) => {
    if (index > 0) joined += index < MESSAGE_BOX_LINE_COUNT ? '{FE}' : '{FA}'
    joined += line
  })
  return joined
}

export function fitGen3TextToBox(text: string, maxWidth = MESSAGE_BOX_WIDTH_PX): string {
  const parts = text.split(HARD_BREAK)
  let result = ''
  for (const part of parts) {
    if (/^\{FB\}$/iu.test(part)) {
      // A captured separator — the author's own new box, kept verbatim.
      result += '{FB}'
      continue
    }
    result += joinAsBoxes(wrapSegment(part, maxWidth))
  }
  return result
}
