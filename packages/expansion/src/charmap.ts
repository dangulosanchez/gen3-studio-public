import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Gen 3 text bytes → the string the project's own `charmap.txt` would encode.
 *
 * A ROM stores dialogue as one byte per glyph plus a few multi-byte controls;
 * a project stores it as `.string "Hi, {PLAYER}!\n"`, and `tools/preproc`
 * encodes that through `charmap.txt`. Emitting text into a `.pory` therefore
 * means running that table backwards — and running *this project's* table,
 * read from disk, rather than a copy of vanilla's, because a hack is free to
 * add glyphs and the file is the only authority on what it added.
 *
 * Three shapes in the table, all handled:
 *
 * - `'A' = 41` — one glyph, one byte. Inverted directly.
 * - `PLAYER = FD 01`, `EMOJI_PIPE = F9 D1`, `FONT_SMALL = FC 06 00` — a named
 *   multi-byte sequence, written back as `{PLAYER}`. Longest match wins, so
 *   `FONT_SMALL` beats `FONT` + `0x00`.
 * - `COLOR = FC 01` with a following operand — a control code whose operand
 *   count the table does not say. That comes from `src/text.c`'s
 *   `EXT_CTRL_CODE_*` switch (reference build, lines 1256-1285), copied below,
 *   and the operand is written as a colour name when the code takes a colour
 *   (`{COLOR RED}`) and as a hex literal otherwise (`{PAUSE 0x3C}`), which is
 *   the form `string_parser.cpp` accepts for a brace token.
 *
 * `\n`, `\l`, `\p` are glyphs in the table (FE, FA, FB) and are emitted as
 * those escapes; FF ends the string and is never written, since both `.string`
 * and poryscript add the `$` themselves.
 */

export interface CharmapEntry {
  readonly name: string
  readonly bytes: readonly number[]
}

export interface Charmap {
  /** Single-byte glyphs. */
  readonly glyphs: ReadonlyMap<number, string>
  /** Named sequences of two or more bytes, longest first. */
  readonly sequences: readonly CharmapEntry[]
  /** The bare colour constants (`RED = 04`), for control-code operands. */
  readonly colours: ReadonlyMap<number, string>
  /** `MUS_*`/`SE_*` by little-endian value, for `PLAY_BGM`/`PLAY_SE`. */
  readonly sounds: ReadonlyMap<number, string>
  /** `FC xx` control names by their second byte. */
  readonly controls: ReadonlyMap<number, string>
}

export const CHARMAP_PATH = 'charmap.txt'
export const TEXT_TERMINATOR = 0xff
const EXT_CTRL_CODE_BEGIN = 0xfc

/**
 * Operand bytes each `FC xx` control takes. From the reference build's
 * `text.c`; a code absent here takes none.
 */
const CONTROL_OPERANDS: Readonly<Record<number, number>> = {
  0x01: 1, // COLOR
  0x02: 1, // HIGHLIGHT
  0x03: 1, // SHADOW
  0x04: 3, // COLOR_HIGHLIGHT_SHADOW
  0x05: 1, // PALETTE
  0x06: 1, // FONT
  0x08: 1, // PAUSE
  0x0b: 2, // PLAY_BGM
  0x0c: 1, // ESCAPE
  0x0d: 1, // SHIFT_RIGHT
  0x0e: 1, // SHIFT_DOWN
  0x10: 2, // PLAY_SE
  0x11: 1, // CLEAR
  0x12: 1, // SKIP
  0x13: 1, // CLEAR_TO
  0x14: 1 // MIN_LETTER_SPACING
}

/** `PLAY_BGM` and `PLAY_SE`, whose two operand bytes are one sound id. */
const SOUND_CONTROLS: ReadonlySet<number> = new Set([0x0b, 0x10])

/** Controls whose operands are colours, so the operand gets a colour's name. */
const COLOUR_CONTROLS: ReadonlySet<number> = new Set([0x01, 0x02, 0x03, 0x04, 0x1a, 0x1b, 0x1c])

const ENTRY =
  /^\s*(?:'((?:\\.|[^'\\])+)'|([A-Za-z_][A-Za-z0-9_]*))\s*=\s*((?:[0-9A-Fa-f]{2}\s*)+)(?:@.*)?$/u

/** Names in the colour section of the table, which is not otherwise marked. */
const COLOUR_NAMES: ReadonlySet<string> = new Set([
  'TRANSPARENT',
  'WHITE',
  'DARK_GRAY',
  'LIGHT_GRAY',
  'RED',
  'LIGHT_RED',
  'GREEN',
  'LIGHT_GREEN',
  'BLUE',
  'LIGHT_BLUE',
  'DYNAMIC_COLOR1',
  'DYNAMIC_COLOR2',
  'DYNAMIC_COLOR3',
  'DYNAMIC_COLOR4',
  'DYNAMIC_COLOR5',
  'DYNAMIC_COLOR6'
])

export function parseCharmap(source: string): Charmap {
  const glyphs = new Map<number, string>()
  const sequences: CharmapEntry[] = []
  const colours = new Map<number, string>()
  const sounds = new Map<number, string>()
  const controls = new Map<number, string>()

  for (const line of source.split('\n')) {
    const match = ENTRY.exec(line)
    if (match === null) continue
    const bytes = match[3]
      .trim()
      .split(/\s+/u)
      .map((hex) => parseInt(hex, 16))

    if (match[1] !== undefined) {
      // A quoted glyph. `'\n'` in the file means the two characters backslash
      // and n, which is exactly what `.string` wants back.
      if (bytes.length !== 1) continue
      // `'` and `’` both encode to B4, and the project's sources write the
      // ASCII one; so when spellings collide, the ASCII spelling is kept.
      // `'\''` is the file's way of quoting an apostrophe; `'\n'` is not an
      // escape but the two characters `.string` wants back.
      const glyph = match[1].replace(/\\(['\\])/gu, '$1')
      const held = glyphs.get(bytes[0])
      const ascii = (text: string): boolean => [...text].every((char) => char.charCodeAt(0) < 128)
      if (held === undefined || (!ascii(held) && ascii(glyph))) glyphs.set(bytes[0], glyph)
      continue
    }

    const name = match[2]
    if (bytes.length === 1) {
      if (COLOUR_NAMES.has(name) && !colours.has(bytes[0])) colours.set(bytes[0], name)
      // A single-byte named entry (`DYNAMIC = F7`, `NAME_PLAYER = 02`) is
      // either a glyph alias or an operand constant; neither is a sequence.
      if (!glyphs.has(bytes[0]) && bytes[0] >= 0xf7) glyphs.set(bytes[0], `{${name}}`)
      continue
    }
    // `MUS_ROUTE101 = 1E 01` and the `SE_*` rows are operands for `PLAY_BGM`
    // and `PLAY_SE`, not sequences that occur in text: `MUS_DUMMY = 00 00` is
    // two spaces if read as one. A bare control (`PAUSE = FC 08`) is not a
    // sequence either — its operand follows it and is decoded below — but a
    // control with its operand spelt out (`FONT_SMALL = FC 06 00`) is.
    if (bytes.length === 2 && (name.startsWith('MUS_') || name.startsWith('SE_'))) {
      const value = bytes[0] | (bytes[1] << 8)
      if (!sounds.has(value)) sounds.set(value, name)
    } else if (bytes[0] === EXT_CTRL_CODE_BEGIN && bytes.length === 2) {
      controls.set(bytes[1], name)
    } else {
      sequences.push({ name, bytes })
    }
  }

  sequences.sort((a, b) => b.bytes.length - a.bytes.length)
  return { glyphs, sequences, colours, sounds, controls }
}

export function readCharmap(rootPath: string): Charmap {
  return parseCharmap(readFileSync(join(rootPath, CHARMAP_PATH), 'utf8'))
}

export interface DecodedText {
  /** Source form, without the terminator: `Hi, {PLAYER}!\n`. */
  readonly text: string
  /** Bytes consumed, terminator included when one was found. */
  readonly length: number
  /** True when the bytes ran out before a terminator. */
  readonly unterminated: boolean
  /** Bytes with no entry in the table, written as `{0xNN}`. */
  readonly unknownBytes: readonly number[]
}

const hex = (value: number): string => `0x${value.toString(16).toUpperCase().padStart(2, '0')}`

/**
 * Decodes one string from `bytes` starting at `offset`.
 *
 * Bounded by `limit` bytes so a pointer into something that is not text
 * cannot read to the end of the ROM.
 */
export function decodeCharmapText(
  charmap: Charmap,
  bytes: Uint8Array,
  offset = 0,
  limit = 4096
): DecodedText {
  const out: string[] = []
  const unknown: number[] = []
  let cursor = offset
  const end = Math.min(bytes.length, offset + limit)

  while (cursor < end) {
    const byte = bytes[cursor]
    if (byte === TEXT_TERMINATOR) {
      return {
        text: out.join(''),
        length: cursor + 1 - offset,
        unterminated: false,
        unknownBytes: unknown
      }
    }

    const sequence = charmap.sequences.find(
      (entry) =>
        cursor + entry.bytes.length <= end &&
        entry.bytes.every((expected, index) => bytes[cursor + index] === expected)
    )
    if (sequence !== undefined) {
      out.push(`{${sequence.name}}`)
      cursor += sequence.bytes.length
      continue
    }

    if (byte === EXT_CTRL_CODE_BEGIN && cursor + 1 < end) {
      const code = bytes[cursor + 1]
      const control = charmap.controls.get(code)
      const operands = CONTROL_OPERANDS[code] ?? 0
      const args: string[] = []
      if (SOUND_CONTROLS.has(code) && cursor + 3 < end) {
        const value = bytes[cursor + 2] | (bytes[cursor + 3] << 8)
        args.push(charmap.sounds.get(value) ?? String(value))
      } else {
        // Decimal, which is how the project's own sources spell `{PAUSE 15}`.
        for (let index = 0; index < operands && cursor + 2 + index < end; index += 1) {
          const operand = bytes[cursor + 2 + index]
          args.push(
            COLOUR_CONTROLS.has(code)
              ? (charmap.colours.get(operand) ?? String(operand))
              : String(operand)
          )
        }
      }
      out.push(`{${control ?? hex(code)}${args.length === 0 ? '' : ' ' + args.join(' ')}}`)
      cursor += 2 + operands
      continue
    }

    const glyph = charmap.glyphs.get(byte)
    if (glyph === undefined) {
      unknown.push(byte)
      out.push(`{${hex(byte)}}`)
    } else {
      out.push(glyph)
    }
    cursor += 1
  }

  return { text: out.join(''), length: cursor - offset, unterminated: true, unknownBytes: unknown }
}

/**
 * Splits decoded text into the lines a `.string` block would hold.
 *
 * Each `\n`, `\l` and `\p` ends a line and stays on it, which is how the
 * decomp writes every multi-line string and how poryscript's "manual strings"
 * expect them.
 */
export function splitTextLines(text: string): string[] {
  const lines: string[] = []
  let start = 0
  for (let index = 0; index < text.length - 1; index += 1) {
    if (
      text[index] === '\\' &&
      (text[index + 1] === 'n' || text[index + 1] === 'l' || text[index + 1] === 'p')
    ) {
      lines.push(text.slice(start, index + 2))
      start = index + 2
      index += 1
    }
  }
  if (start < text.length || lines.length === 0) lines.push(text.slice(start))
  return lines
}

/**
 * `charmap.txt` read the other way: every spelling to its bytes.
 *
 * Its own parse, not `Charmap` inverted. That table keeps one spelling per
 * byte because decoding needs exactly one, so `'` and `’` — both B4 — are one
 * entry there, and encoding needs both.
 */
export interface CharmapEncoder {
  /** Quoted glyphs, `\n` included: it is two characters in the source. */
  readonly glyphs: ReadonlyMap<string, readonly number[]>
  /** Every named entry, which is anything a `{…}` may spell. */
  readonly names: ReadonlyMap<string, readonly number[]>
  readonly longestGlyph: number
}

export function parseCharmapEncoder(source: string): CharmapEncoder {
  const glyphs = new Map<string, number[]>()
  const names = new Map<string, number[]>()
  for (const line of source.split('\n')) {
    const match = ENTRY.exec(line)
    if (match === null) continue
    const bytes = match[3]
      .trim()
      .split(/\s+/u)
      .map((hex) => parseInt(hex, 16))
    if (match[1] !== undefined) {
      const glyph = match[1].replace(/\\(['\\])/gu, '$1')
      if (!glyphs.has(glyph)) glyphs.set(glyph, bytes)
    } else if (!names.has(match[2])) {
      names.set(match[2], bytes)
    }
  }
  const longestGlyph = Math.max(1, ...[...glyphs.keys()].map((glyph) => glyph.length))
  return { glyphs, names, longestGlyph }
}

/**
 * Source text to the bytes `preproc` would emit, terminator included.
 *
 * Outside braces the longest glyph spelling wins, so `\n` is one byte and not
 * a backslash. Inside, each space-separated word is a charmap name or a number,
 * which is how `{COLOR RED}`, `{PAUSE 15}` and `{PLAYER}` all encode. The first
 * thing the charmap cannot spell is reported instead of guessed, because a
 * measurement of text the build would reject is not a measurement.
 */
export function encodeCharmapText(
  encoder: CharmapEncoder,
  text: string
): { readonly bytes: readonly number[]; readonly problem: string | null } {
  const bytes: number[] = []
  let index = 0
  while (index < text.length) {
    if (text[index] === '{') {
      const close = text.indexOf('}', index)
      if (close === -1) return { bytes, problem: `A "{" at position ${index} is never closed.` }
      for (const word of text
        .slice(index + 1, close)
        .trim()
        .split(/\s+/u)) {
        const named = encoder.names.get(word)
        const number = /^(?:0x[0-9a-f]+|\d+)$/iu.test(word) ? Number(word) : NaN
        if (named !== undefined) bytes.push(...named)
        else if (number >= 0 && number <= 0xff) bytes.push(number)
        else return { bytes, problem: `{${word}} is not in this project's charmap.txt.` }
      }
      index = close + 1
      continue
    }
    let length = Math.min(encoder.longestGlyph, text.length - index)
    while (length > 0 && !encoder.glyphs.has(text.slice(index, index + length))) length -= 1
    if (length === 0) {
      return {
        bytes,
        problem: `${JSON.stringify(text[index])} is not in this project's charmap.txt.`
      }
    }
    bytes.push(...(encoder.glyphs.get(text.slice(index, index + length)) as readonly number[]))
    index += length
  }
  bytes.push(TEXT_TERMINATOR)
  return { bytes, problem: null }
}
