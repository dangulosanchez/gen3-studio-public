import { describe, expect, it } from 'vitest'
import { decodeCharmapText, encodeCharmapText, parseCharmap, parseCharmapEncoder } from './charmap'

/** The shapes a real `charmap.txt` has, in its own spelling. */
const CHARMAP = [
  "' '         = 00",
  "'H'         = C2",
  "'i'         = DD",
  "'!'         = AB",
  "'’'         = B4",
  "'\\''       = B4",
  "'\\l' = FA @ scroll up window text",
  "'\\p' = FB @ new paragraph",
  "'\\n' = FE @ new line",
  'PLAYER         = FD 01',
  'COLOR = FC 01 @ use a color listed below right after',
  'PAUSE = FC 08',
  'FONT_SMALL = FC 06 00',
  'RED = 04'
].join('\n')

const encoder = parseCharmapEncoder(CHARMAP)
const encode = (text: string): ReturnType<typeof encodeCharmapText> =>
  encodeCharmapText(encoder, text)

describe('encoding source text through a charmap', () => {
  it('reads a break escape as one byte, not a backslash', () => {
    expect(encode('Hi\\nHi\\lHi\\p').bytes).toEqual([
      0xc2, 0xdd, 0xfe, 0xc2, 0xdd, 0xfa, 0xc2, 0xdd, 0xfb, 0xff
    ])
  })

  it('spells braces word by word, as preproc does', () => {
    expect(encode('{PLAYER}!').bytes).toEqual([0xfd, 0x01, 0xab, 0xff])
    expect(encode('{COLOR RED}{PAUSE 15}{FONT_SMALL}').bytes).toEqual([
      0xfc, 0x01, 0x04, 0xfc, 0x08, 0x0f, 0xfc, 0x06, 0x00, 0xff
    ])
  })

  it('keeps every spelling of a byte, which the decoding table does not', () => {
    expect(encode("'").bytes).toEqual(encode('’').bytes)
  })

  it('names what the charmap cannot spell instead of guessing', () => {
    expect(encode('{RIVAL}').problem).toContain('{RIVAL}')
    expect(encode('Hi?').problem).toContain('"?"')
    expect(encode('{PLAYER').problem).toContain('never closed')
  })

  it('is the inverse of the decoder', () => {
    const source = "Hi {PLAYER}!\\nHi'\\p{COLOR RED}Hi"
    const decoded = decodeCharmapText(parseCharmap(CHARMAP), Uint8Array.from(encode(source).bytes))
    expect(decoded.text).toBe(source)
  })
})
