/**
 * Gen III Western text codec.
 *
 * Game text is not ASCII. Every string is a run of game-specific character
 * codes terminated by 0xFF, and it can contain bytes that are not characters at
 * all: accented letters, symbols, and runtime placeholders the game substitutes
 * when it draws the string.
 *
 * The codec is lossless. A byte with no printable meaning decodes to a `{XX}`
 * escape rather than a replacement character, so `encode(decode(x)) === x` for
 * every possible input. Replacing an unknown byte with U+FFFD would destroy it,
 * and an editor that saves a decoded string would silently corrupt the ROM.
 *
 * Encoding accepts two shorthands alongside the real characters: `[.]` for the
 * single-character ellipsis glyph (`…`, byte `0xb0`) — the same convenience
 * XSE scripts use, since nobody types a real Unicode ellipsis by hand — and a
 * plain ASCII apostrophe (`'`), silently substituted for the font's actual
 * apostrophe (the right single quotation mark `’`, byte `0xb4`), since a
 * contraction typed on an ordinary keyboard always produces the straight
 * quote and the font has no character at all for it. Decoding is unaffected
 * either way: those bytes always decode back to `…`/`’`, never `[.]`/`'`.
 */

export const GEN3_TEXT_TERMINATOR = 0xff

const DIGIT_BASE = 0xa1
const UPPERCASE_BASE = 0xbb
const LOWERCASE_BASE = 0xd5

const SINGLE_BYTE_CHARACTERS = new Map<number, string>([
  [0x00, ' '],
  [0x01, 'À'],
  [0x02, 'Á'],
  [0x03, 'Â'],
  [0x04, 'Ç'],
  [0x05, 'È'],
  [0x06, 'É'],
  [0x07, 'Ê'],
  [0x08, 'Ë'],
  [0x09, 'Ì'],
  [0x0b, 'Î'],
  [0x0c, 'Ï'],
  [0x0d, 'Ò'],
  [0x0e, 'Ó'],
  [0x0f, 'Ô'],
  [0x10, 'Œ'],
  [0x11, 'Ù'],
  [0x12, 'Ú'],
  [0x13, 'Û'],
  [0x14, 'Ñ'],
  [0x15, 'ß'],
  [0x16, 'à'],
  [0x17, 'á'],
  [0x19, 'ç'],
  [0x1a, 'è'],
  [0x1b, 'é'],
  [0x1c, 'ê'],
  [0x1d, 'ë'],
  [0x1e, 'ì'],
  [0x20, 'î'],
  [0x21, 'ï'],
  [0x22, 'ò'],
  [0x23, 'ó'],
  [0x24, 'ô'],
  [0x25, 'œ'],
  [0x26, 'ù'],
  [0x27, 'ú'],
  [0x28, 'û'],
  [0x29, 'ñ'],
  [0x2a, 'º'],
  [0x2b, 'ª'],
  [0x2d, '&'],
  [0x2e, '+'],
  [0x35, '='],
  [0x36, ';'],
  [0x51, '¿'],
  [0x52, '¡'],
  [0x5a, 'Í'],
  [0x5b, '%'],
  [0x5c, '('],
  [0x5d, ')'],
  [0x68, 'â'],
  [0x6f, 'í'],
  [0x85, '<'],
  [0x86, '>'],
  [0xab, '!'],
  [0xac, '?'],
  [0xad, '.'],
  [0xae, '-'],
  [0xaf, '·'],
  [0xb0, '…'],
  [0xb1, '“'],
  [0xb2, '”'],
  [0xb3, '‘'],
  [0xb4, '’'],
  [0xb5, '♂'],
  [0xb6, '♀'],
  [0xb7, '¥'],
  [0xb8, ','],
  [0xb9, '×'],
  [0xba, '/'],
  [0xef, '▶'],
  [0xf0, ':'],
  [0xf1, 'Ä'],
  [0xf2, 'Ö'],
  [0xf3, 'Ü'],
  [0xf4, 'ä'],
  [0xf5, 'ö'],
  [0xf6, 'ü']
])

function buildCharacterToByte(): ReadonlyMap<string, number> {
  const reverse = new Map<string, number>()

  for (const [byte, character] of SINGLE_BYTE_CHARACTERS) {
    if (reverse.has(character)) {
      throw new Error(`Gen III character table maps ${character} to two byte values`)
    }
    reverse.set(character, byte)
  }
  for (let index = 0; index < 10; index += 1) reverse.set(String(index), DIGIT_BASE + index)
  for (let index = 0; index < 26; index += 1) {
    reverse.set(String.fromCharCode(0x41 + index), UPPERCASE_BASE + index)
    reverse.set(String.fromCharCode(0x61 + index), LOWERCASE_BASE + index)
  }

  return reverse
}

const CHARACTER_TO_BYTE = buildCharacterToByte()

export class Gen3TextError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Gen3TextError'
  }
}

export function byteToGen3Character(byte: number): string | undefined {
  if (byte >= DIGIT_BASE && byte <= DIGIT_BASE + 9) {
    return String.fromCharCode(0x30 + byte - DIGIT_BASE)
  }
  if (byte >= UPPERCASE_BASE && byte <= UPPERCASE_BASE + 25) {
    return String.fromCharCode(0x41 + byte - UPPERCASE_BASE)
  }
  if (byte >= LOWERCASE_BASE && byte <= LOWERCASE_BASE + 25) {
    return String.fromCharCode(0x61 + byte - LOWERCASE_BASE)
  }
  return SINGLE_BYTE_CHARACTERS.get(byte)
}

function escapeByte(byte: number): string {
  return `{${byte.toString(16).toUpperCase().padStart(2, '0')}}`
}

/**
 * Marks a runtime placeholder (the player's name, a buffered string
 * variable, ...) — always followed by exactly one operand byte naming
 * which one. That operand is never a character, even when its value
 * happens to coincide with a mapped one: the game's own renderer skips
 * over it the same way (`RenderText` just steps past the id byte without
 * substituting anything at render time — substitution already happened
 * earlier, via `StringExpandPlaceholders`). Decoding it as a character
 * would make `encode(decode(x)) !== x` for any placeholder whose operand
 * byte is also a mapped letter — most of them are, since operand ids are
 * small numbers (1, 2, 3, ...) and the low byte range is dense with
 * accented-letter mappings.
 */
export const GEN3_TEXT_PLACEHOLDER_BEGIN = 0xfd

/**
 * Decodes up to the first terminator.
 *
 * Bytes with no printable meaning become `{XX}` escapes. Braces never occur as
 * decoded characters, so an escape is unambiguous.
 */
export function decodeGen3Text(bytes: Uint8Array): string {
  let result = ''

  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]
    if (byte === GEN3_TEXT_TERMINATOR) break
    if (byte === GEN3_TEXT_PLACEHOLDER_BEGIN) {
      result += escapeByte(byte)
      const operand = bytes[index + 1]
      if (operand !== undefined) {
        result += escapeByte(operand)
        index += 1
      }
      continue
    }
    result += byteToGen3Character(byte) ?? escapeByte(byte)
  }

  return result
}

/** Line and paragraph controls, as used by Pokédex and dialogue text. */
export const GEN3_TEXT_NEWLINE = 0xfe
export const GEN3_TEXT_LINE = 0xfa
export const GEN3_TEXT_PARAGRAPH = 0xfb

/**
 * Decodes for reading, rendering line controls as actual line breaks.
 *
 * Deliberately **not** reversible: 0xFA and 0xFE both become a newline, and a
 * paragraph break is indistinguishable from two newlines. Use this to display
 * text; use {@link decodeGen3Text} for anything that will be written back.
 */
export function decodeGen3TextForDisplay(bytes: Uint8Array): string {
  let result = ''

  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]
    if (byte === GEN3_TEXT_TERMINATOR) break
    if (byte === GEN3_TEXT_LINE || byte === GEN3_TEXT_NEWLINE) {
      result += '\n'
      continue
    }
    if (byte === GEN3_TEXT_PARAGRAPH) {
      result += '\n\n'
      continue
    }
    if (byte === GEN3_TEXT_PLACEHOLDER_BEGIN) {
      result += escapeByte(byte)
      const operand = bytes[index + 1]
      if (operand !== undefined) {
        result += escapeByte(operand)
        index += 1
      }
      continue
    }
    result += byteToGen3Character(byte) ?? escapeByte(byte)
  }

  return result
}

export interface Gen3TextEncodeOptions {
  /** Append the 0xFF terminator. Defaults to true. */
  readonly terminate?: boolean
  /**
   * Pad to a fixed field width with 0xFF, as fixed-stride name tables use.
   * Encoding throws if the text does not fit.
   */
  readonly fixedLength?: number
}

export function encodeGen3Text(text: string, options: Gen3TextEncodeOptions = {}): Uint8Array {
  const { terminate = true, fixedLength } = options
  const bytes: number[] = []

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]

    if (character === '{') {
      const close = text.indexOf('}', index)
      const body = close === -1 ? '' : text.slice(index + 1, close)
      if (!/^[0-9a-fA-F]{2}$/u.test(body)) {
        throw new Gen3TextError(`Malformed byte escape at position ${index}; expected {XX}`)
      }
      bytes.push(Number.parseInt(body, 16))
      index = close
      continue
    }

    // XSE-style shorthand: renders as the single-character ellipsis glyph,
    // the same byte the real character `…` already encodes to below. Not a
    // second meaning for `[` in general — only this exact three-character
    // sequence is recognized, so a literal `[` typed for any other reason
    // still falls through to the ordinary "no character code" refusal.
    if (character === '[' && text.slice(index, index + 3) === '[.]') {
      bytes.push(0xb0)
      index += 2
      continue
    }

    // A straight ASCII apostrophe isn't a real Gen III character — the font
    // only has the curly one (`’`, byte 0xb4). Every keyboard produces the
    // straight quote for a contraction, so it's substituted here rather than
    // refused, the same shorthand spirit as `[.]` above.
    if (character === "'") {
      bytes.push(0xb4)
      continue
    }

    if (character === '\n') {
      // Three different control bytes render as a line break, and which one is
      // correct depends on script context we have not verified. Guessing would
      // change how text scrolls in game, so the escape has to be explicit.
      throw new Gen3TextError(
        'A newline is ambiguous: write {FA} for a line break, {FB} for a paragraph, or {FE} for a scroll'
      )
    }

    const byte = CHARACTER_TO_BYTE.get(character)
    if (byte === undefined) {
      throw new Gen3TextError(`No Gen III character code for ${JSON.stringify(character)}`)
    }
    bytes.push(byte)
  }

  if (fixedLength !== undefined) {
    const required = bytes.length + (terminate ? 1 : 0)
    if (required > fixedLength) {
      throw new Gen3TextError(`Text needs ${required} bytes but the field holds ${fixedLength}`)
    }
    // Fixed-width name tables pad with the terminator, not with spaces.
    while (bytes.length < fixedLength) bytes.push(GEN3_TEXT_TERMINATOR)
    return Uint8Array.from(bytes)
  }

  if (terminate) bytes.push(GEN3_TEXT_TERMINATOR)
  return Uint8Array.from(bytes)
}

/** Byte length the text occupies, excluding any terminator. */
export function gen3TextByteLength(text: string): number {
  return encodeGen3Text(text, { terminate: false }).byteLength
}

/**
 * Name used by existing table field codecs.
 *
 * Aliases the display decoder, matching the behaviour those codecs already
 * rely on for Pokédex text.
 */
export const decodeGen3WesternText = decodeGen3TextForDisplay
