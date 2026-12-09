import { describe, expect, it } from 'vitest'
import {
  decodeGen3Text,
  decodeGen3TextForDisplay,
  encodeGen3Text,
  GEN3_TEXT_TERMINATOR,
  gen3TextByteLength,
  Gen3TextError
} from './gen3-text'

describe('Gen III text codec', () => {
  it('decodes letters, digits, and punctuation', () => {
    const bytes = Uint8Array.from([0xc2, 0xdd, 0x00, 0xa5, 0xa3, 0xab, 0xff, 0xbb])

    expect(decodeGen3Text(bytes)).toBe('Hi 42!')
  })

  it('decodes punctuation and gender glyphs used by species names', () => {
    expect(
      decodeGen3Text(Uint8Array.from([0xc8, 0xc3, 0xbe, 0xc9, 0xcc, 0xbb, 0xc8, 0xb6, 0xff]))
    ).toBe('NIDORAN♀')
    expect(decodeGen3Text(Uint8Array.from([0xc2, 0xc9, 0xae, 0xc9, 0xc2, 0xff]))).toBe('HO-OH')
  })

  it('stops at the terminator and ignores fixed-width padding', () => {
    const bytes = Uint8Array.from([0xbb, 0xbc, 0xff, 0xff, 0xff])

    expect(decodeGen3Text(bytes)).toBe('AB')
  })

  it('decodes accented characters that a plain letter table would miss', () => {
    // 0x1B is the accented e in POKéMON; 0xB4 is a typographic apostrophe.
    expect(decodeGen3Text(Uint8Array.from([0xca, 0xc9, 0xc5, 0x1b, 0xc7, 0xc9, 0xc8]))).toBe(
      'POKéMON'
    )
    expect(decodeGen3Text(Uint8Array.from([0xbe, 0xb4, 0xe7]))).toBe('D’s')
  })

  it('escapes a runtime placeholder and its operand, never inventing a character for either', () => {
    // Emerald's hideout section begins FD 08, a placeholder the game fills in.
    // 0xFD has no character, so it escapes. Its operand, 0x08, happens to
    // *also* be a valid character code (Ë) — but it is never a character
    // here: the game's own renderer skips over an operand byte without
    // treating it as text (substitution already happened earlier, via
    // StringExpandPlaceholders), so decoding it as 'Ë' would silently
    // invent a character the placeholder never meant, and re-encoding
    // that text would not reproduce the original bytes.
    const bytes = Uint8Array.from([0xfd, 0x08, 0x00, 0xc2, 0xc3])

    expect(decodeGen3Text(bytes)).toBe('{FD}{08} HI')
    expect([...encodeGen3Text('{FD}{08} HI', { terminate: false })]).toEqual([...bytes])
  })

  it('treats a placeholder operand as opaque even in display decoding', () => {
    const bytes = Uint8Array.from([0xfd, 0x01, 0xff])
    expect(decodeGen3TextForDisplay(bytes)).toBe('{FD}{01}')
  })

  it('escapes a lone placeholder marker with no operand left to consume', () => {
    expect(decodeGen3Text(Uint8Array.from([0xfd]))).toBe('{FD}')
  })

  it('round-trips every byte value, so nothing is lost by decoding', () => {
    for (let byte = 0; byte < 0x100; byte += 1) {
      if (byte === GEN3_TEXT_TERMINATOR) continue
      const source = Uint8Array.from([byte])

      expect(
        [...encodeGen3Text(decodeGen3Text(source), { terminate: false })],
        `byte ${byte}`
      ).toEqual([byte])
    }
  })

  it('round-trips a whole string containing unmapped bytes', () => {
    const source = Uint8Array.from([0xfd, 0x08, 0x00, 0xc2, 0xc3, 0xbc, 0xc5, 0xcf, 0xcf, 0xd9])

    expect([...encodeGen3Text(decodeGen3Text(source), { terminate: false })]).toEqual([...source])
  })

  it('terminates by default and can be told not to', () => {
    expect([...encodeGen3Text('AB')]).toEqual([0xbb, 0xbc, GEN3_TEXT_TERMINATOR])
    expect([...encodeGen3Text('AB', { terminate: false })]).toEqual([0xbb, 0xbc])
  })

  it('pads a fixed-width field with the terminator, as name tables do', () => {
    expect([...encodeGen3Text('AB', { fixedLength: 5 })]).toEqual([0xbb, 0xbc, 0xff, 0xff, 0xff])
  })

  it('refuses text that does not fit its fixed field rather than truncating', () => {
    expect(() => encodeGen3Text('ABCDE', { fixedLength: 5 })).toThrow(Gen3TextError)
  })

  it('refuses a character the game cannot represent', () => {
    expect(() => encodeGen3Text('日本')).toThrow(Gen3TextError)
  })

  it('rejects a malformed escape rather than guessing', () => {
    expect(() => encodeGen3Text('{ZZ}')).toThrow(Gen3TextError)
    expect(() => encodeGen3Text('{FD')).toThrow(Gen3TextError)
  })

  it('accepts [.] as XSE-style shorthand for the ellipsis character', () => {
    expect([...encodeGen3Text('[.]', { terminate: false })]).toEqual([0xb0])
    expect(encodeGen3Text('Wait[.]', { terminate: false })).toEqual(
      encodeGen3Text('Wait…', { terminate: false })
    )
  })

  it('still decodes 0xb0 back to the canonical ellipsis character, never [.]', () => {
    expect(decodeGen3Text(Uint8Array.from([0xb0]))).toBe('…')
  })

  it('accepts a straight apostrophe as shorthand for the curly one', () => {
    expect([...encodeGen3Text("'", { terminate: false })]).toEqual([0xb4])
    expect(encodeGen3Text("I'm", { terminate: false })).toEqual(
      encodeGen3Text('I’m', { terminate: false })
    )
  })

  it('still decodes 0xb4 back to the canonical curly apostrophe, never straight', () => {
    expect(decodeGen3Text(Uint8Array.from([0xb4]))).toBe('’')
  })

  it('measures the byte length an editor needs for a relocation decision', () => {
    expect(gen3TextByteLength('LITTLEROOT TOWN')).toBe(15)
    expect(gen3TextByteLength('{FD}{08} HIDEOUT')).toBe(10)
  })
})

describe('display decoding', () => {
  it('renders the line, paragraph, and scroll controls used by Pokedex text', () => {
    const bytes = Uint8Array.from([0xbb, 0xfa, 0xbc, 0xfb, 0xbd, 0xfe, 0xbe, 0xff])

    expect(decodeGen3TextForDisplay(bytes)).toBe('A\nB\n\nC\nD')
  })

  it('is lossy where the lossless decoder is not', () => {
    // 0xFA and 0xFE both render as one newline, so display output cannot be
    // encoded back. The lossless decoder keeps them distinct.
    const line = Uint8Array.from([0xfa])
    const scroll = Uint8Array.from([0xfe])

    expect(decodeGen3TextForDisplay(line)).toBe(decodeGen3TextForDisplay(scroll))
    expect(decodeGen3Text(line)).toBe('{FA}')
    expect(decodeGen3Text(scroll)).toBe('{FE}')
  })

  it('refuses to guess which control byte a typed newline means', () => {
    expect(() => encodeGen3Text('A\nB')).toThrow(Gen3TextError)
    expect([...encodeGen3Text('A{FA}B', { terminate: false })]).toEqual([0xbb, 0xfa, 0xbc])
  })
})
