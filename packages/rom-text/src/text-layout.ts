import {
  decodeGen3Text,
  GEN3_TEXT_LINE,
  GEN3_TEXT_NEWLINE,
  GEN3_TEXT_PARAGRAPH,
  GEN3_TEXT_PLACEHOLDER_BEGIN,
  GEN3_TEXT_TERMINATOR
} from './gen3-text'

/**
 * Pixel-accurate layout for `FONT_NORMAL` dialogue text — a faithful port
 * of the reference build's own `GetStringWidth`
 * (`pokeemerald-reference/src/text.c:1328-1498`) and its glyph-width table,
 * `gFontNormalLatinGlyphWidths` (`pokeemerald-reference/src/fonts.c:148-181`).
 * `FONT_NORMAL` is the only font ordinary `msgbox` dialogue ever uses
 * (`AddTextPrinterForMessage`, `pokeemerald-reference/src/menu.c:191-196`
 * hardcodes it), so it's the only font table this module needs.
 *
 * Operates on already-encoded bytes — the same boundary the real
 * `GetStringWidth` operates at — rather than re-parsing the `{XX}`-escape
 * source text `encodeGen3Text` already parses; pass its output straight in.
 */

/**
 * `gFontNormalLatinGlyphWidths`, `pokeemerald-reference/src/fonts.c:148-181`
 * — mechanically extracted from that array (a line-validated regex parse,
 * not hand-transcribed) rather than approximated, since a transcription
 * error in 512 entries would be easy to make and hard to notice. Spot-
 * checked in this module's own tests against values read directly from the
 * source.
 *
 * Index `0x00`-`0xFF`: per-byte width for ordinary charmap characters.
 * Index `0x100`-`0x1FF`: width for the "extra symbol" glyph range (selected
 * via `CHAR_EXTRA_SYMBOL`/`EXT_CTRL_CODE_ESCAPE`, `text.c:1033-1036` /
 * `1110-1113`) — outside this module's scope (ordinary dialogue text never
 * reaches it; a raw byte is always 0-255), kept only because the source
 * table isn't split in two, and slicing it here would risk its own seam.
 */
export const GEN3_FONT_NORMAL_WIDTHS: readonly number[] = [
  3, 6, 6, 6, 6, 6, 6, 6, 6, 6, 3, 6, 6, 6, 6, 6, 8, 6, 6, 6, 6, 6, 6, 6, 3, 6, 6, 6, 6, 6, 6, 3, 6,
  6, 6, 6, 6, 8, 6, 6, 6, 6, 6, 6, 9, 7, 6, 3, 3, 3, 3, 3, 10, 8, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 6, 6, 4, 8, 8, 8, 7, 8, 8, 4, 6, 6, 4, 4, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 6, 3, 3, 3, 3, 3, 3, 6, 3, 3, 3, 3, 3, 3, 3, 6, 3, 7, 7, 7, 7, 1, 2, 3, 4, 5, 6,
  7, 6, 6, 6, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 8, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 4, 6, 3, 6, 3, 6, 6, 6, 3, 3, 6, 6, 6, 3, 7, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 4, 5, 6, 4, 6, 6, 6, 6, 6,
  5, 6, 6, 6, 6, 6, 6, 6, 6, 8, 3, 6, 6, 6, 6, 6, 6, 3, 3, 3, 3, 3, 3, 3, 3, 3, 10, 10, 10, 10, 8,
  10, 10, 8, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
  8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 3
]

/** The standard dialogue window, `menu.c:84-96` (27x4 tiles, 8px each). */
export const MESSAGE_BOX_WIDTH_PX = 216
export const MESSAGE_BOX_LINE_COUNT = 2

const WIDEST_GLYPH_WIDTH_PX = Math.max(...GEN3_FONT_NORMAL_WIDTHS.slice(0, 256))

/**
 * Neither the game nor a static tool can really know what's here: `PLAYER`
 * because the real `GetStringWidth` itself can't measure it (falls through
 * to `return 0`, `text.c:1364-1378` — a genuine engine gap, not something
 * to imitate in a tool meant to catch overflow before it happens in-game);
 * `STR_VAR_1-3` because their runtime content depends on whatever a script
 * buffered in beforehand, which a static editor has no way to know. Sized
 * conservatively (the widest ordinary glyph times a generous sample
 * length) so a line that measures as fitting always actually does.
 * `PLAYER_NAME_LENGTH` is confirmed 7,
 * `pokeemerald-reference/include/constants/global.h:97`.
 */
const PLACEHOLDER_WIDTH_PX: Readonly<Record<'player' | 'variable', number>> = {
  player: 7 * WIDEST_GLYPH_WIDTH_PX,
  variable: 12 * WIDEST_GLYPH_WIDTH_PX
}

/** `PLACEHOLDER_ID_PLAYER`, `characters.h:252`. */
const PLACEHOLDER_ID_PLAYER = 1

/**
 * Operand byte-lengths for `EXT_CTRL_CODE_*` (`0xFC`-prefixed codes:
 * color/highlight/shadow/font/pause/shift/clear), from
 * `pokeemerald-reference/src/text.c:975-1100`. Not modeled for width or
 * visual effect — out of scope, no UI inserts them today — only skipped
 * correctly so a manually-typed one (still possible via the raw `{XX}`
 * escape syntax) doesn't misread its operand bytes as glyphs.
 */
const EXT_CTRL_CODE_OPERAND_LENGTH: Readonly<Record<number, number>> = {
  0x01: 1, // COLOR
  0x02: 1, // HIGHLIGHT
  0x03: 1, // SHADOW
  0x04: 3, // COLOR_HIGHLIGHT_SHADOW
  0x06: 1, // FONT
  0x08: 1, // PAUSE
  0x09: 0, // PAUSE_UNTIL_PRESS
  0x0d: 1, // SHIFT_RIGHT
  0x0e: 1, // SHIFT_DOWN
  0x11: 1 // CLEAR
}
const EXT_CTRL_CODE_BEGIN = 0xfc

export interface LineLayout {
  readonly text: string
  readonly pixelWidth: number
  readonly overflowsBox: boolean
  /** What follows this line: a free newline, a blocking scroll/clear, or the string's end. */
  readonly boundary: 'newline' | 'scroll' | 'clear' | 'end'
  /** The row of the box it prints on, 0 at the top. At or past
   *  `MESSAGE_BOX_LINE_COUNT` it prints below the box, where nobody sees it. */
  readonly row: number
}

/**
 * One screen: what the box shows between one wait for A and the next.
 *
 * A scroll (`\l`, FA) is not a new box. The game waits, moves everything up
 * one row and carries on printing on the *same* row (`RENDER_STATE_SCROLL`
 * leaves `currentY` alone, `text.c`), so the line that was at the bottom is
 * now at the top and only one row is free. `carried` is that line; `lines`
 * are the ones this screen adds. A clear (`\p`, FB) empties the box and
 * returns to the top row, and carries nothing.
 */
export interface PageLayout {
  readonly lines: readonly LineLayout[]
  /** The line a scroll moved up to the top row, still on screen. */
  readonly carried: LineLayout | null
  /** A line of this screen prints below the box. */
  readonly tooManyLines: boolean
}

function glyphWidth(byte: number): number {
  return GEN3_FONT_NORMAL_WIDTHS[byte] ?? 0
}

/**
 * Splits already-encoded dialogue bytes into screens at every wait (`\l`,
 * `\p`) and the string's end, each screen into lines at every `\n`,
 * measuring each line's pixel width against `FONT_NORMAL` and tracking the
 * row it prints on the way `RenderText` does: `\n` moves down a row, `\l`
 * scrolls and stays on the row it was on, `\p` clears to the top.
 */
export function layoutGen3Text(bytes: Uint8Array): readonly PageLayout[] {
  const pages: PageLayout[] = []
  let currentPageLines: LineLayout[] = []
  let carried: LineLayout | null = null
  let row = 0
  let lineByteStart = 0
  let width = 0
  let index = 0

  const flushLine = (boundary: LineLayout['boundary'], lineByteEnd: number): LineLayout => {
    const text = decodeGen3Text(bytes.slice(lineByteStart, lineByteEnd))
    const line: LineLayout = {
      text,
      pixelWidth: width,
      overflowsBox: width > MESSAGE_BOX_WIDTH_PX,
      boundary,
      row
    }
    currentPageLines.push(line)
    width = 0
    return line
  }

  const flushPage = (): void => {
    pages.push({
      lines: currentPageLines,
      carried,
      tooManyLines: currentPageLines.some((line) => line.row >= MESSAGE_BOX_LINE_COUNT)
    })
    currentPageLines = []
    carried = null
  }

  while (index < bytes.length) {
    const byte = bytes[index]

    if (byte === GEN3_TEXT_TERMINATOR) {
      flushLine('end', index)
      flushPage()
      return pages
    }

    if (byte === GEN3_TEXT_NEWLINE) {
      flushLine('newline', index)
      row += 1
      index += 1
      lineByteStart = index
      continue
    }

    if (byte === GEN3_TEXT_LINE) {
      const scrolled = flushLine('scroll', index)
      index += 1
      lineByteStart = index
      flushPage()
      // Everything moves up one row and printing resumes on the same row, so
      // the line just finished is now the top one — unless it was already
      // the top one, in which case it scrolled out of sight.
      carried = row >= 1 ? scrolled : null
      continue
    }

    if (byte === GEN3_TEXT_PARAGRAPH) {
      flushLine('clear', index)
      index += 1
      lineByteStart = index
      flushPage()
      row = 0
      continue
    }

    if (byte === GEN3_TEXT_PLACEHOLDER_BEGIN) {
      const operand = bytes[index + 1]
      width +=
        operand === PLACEHOLDER_ID_PLAYER
          ? PLACEHOLDER_WIDTH_PX.player
          : PLACEHOLDER_WIDTH_PX.variable
      index += operand === undefined ? 1 : 2
      continue
    }

    if (byte === EXT_CTRL_CODE_BEGIN) {
      const code = bytes[index + 1]
      const operandLength = code === undefined ? 0 : (EXT_CTRL_CODE_OPERAND_LENGTH[code] ?? 0)
      index += 2 + operandLength
      continue
    }

    width += glyphWidth(byte)
    index += 1
  }

  // Ran off the end without a terminator byte — still report what's there.
  flushLine('end', index)
  flushPage()
  return pages
}
