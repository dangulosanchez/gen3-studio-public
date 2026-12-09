import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  asQuotedPieces,
  decidePoryBreak,
  fitPoryText,
  formatPoryText,
  layoutPoryText,
  measurePoryLine,
  parsePoryFontConfig,
  poryTextFitProblem,
  VANILLA_PORY_FONT_CONFIG,
  type PoryFormatOptions
} from './pory-text'

/**
 * Every expectation in `cases` was produced by poryscript 3.6.1 itself: each
 * text compiled as `text T { format(…) }` with the font config stored beside
 * it (poryscript's own shipped `font_config.json`, MIT), and the `.string`
 * lines it emitted recorded as they came out. This port is right exactly when
 * it agrees with them.
 */
interface Fixture {
  readonly poryscript: string
  readonly fontConfig: unknown
  readonly cases: readonly {
    readonly text: string
    readonly options: {
      readonly fontId: string
      readonly maxLineLength: number | null
      readonly numLines: number | null
      readonly cursorOverlapWidth: number | null
    } | null
    readonly strings: readonly string[]
  }[]
}

const fixture = JSON.parse(
  readFileSync(new URL('./pory-text.fixture.json', import.meta.url), 'utf8')
) as Fixture
const config = parsePoryFontConfig(fixture.fontConfig)

const optionsOf = (options: Fixture['cases'][number]['options']): PoryFormatOptions =>
  options === null
    ? {}
    : {
        fontId: options.fontId,
        maxLineLength: options.maxLineLength ?? undefined,
        numLines: options.numLines ?? undefined,
        cursorOverlapWidth: options.cursorOverlapWidth ?? undefined
      }

describe('formatPoryText agrees with poryscript', () => {
  it(`was recorded against ${fixture.poryscript}`, () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(15)
  })

  for (const entry of fixture.cases) {
    it(`format(${JSON.stringify(entry.text.slice(0, 48))}${entry.options ? ', …' : ''})`, () => {
      const formatted = formatPoryText(config, entry.text, optionsOf(entry.options))
      // The compiler emits one `.string` per line of FormatText's output and
      // terminates the last one.
      const emitted = formatted.split('\n')
      emitted[emitted.length - 1] += '$'
      expect(emitted).toEqual(entry.strings)
    })
  }
})

describe('fitPoryText', () => {
  it('is format() without the format()', () => {
    const text =
      'I have been standing on this bridge for a very long time, watching the river carry leaves.'
    expect(fitPoryText(config, text)).toBe(formatPoryText(config, text).replace(/\n/gu, ''))
  })

  it('re-flows its own output to the same text', () => {
    const once = fitPoryText(
      config,
      'The station opens at sunrise. Bring a lantern if you plan to explore the trail after dark.'
    )
    expect(fitPoryText(config, once)).toBe(once)
  })

  it('re-flows through \\n and \\l, keeps \\p and \\N', () => {
    expect(fitPoryText(config, 'Hi\\nthere.\\pBye\\Nnow.')).toBe('Hi there.\\pBye\\nnow.')
  })

  it('leaves an escaped backslash alone', () => {
    expect(fitPoryText(config, 'a\\\\nb')).toBe('a\\\\nb')
  })
})

describe('layoutPoryText', () => {
  it('measures with the project font, codes as one entry', () => {
    // poryscript's table: {PLAYER} is 42, a space 3.
    const [screen] = layoutPoryText(config, 'Hi {PLAYER}')
    expect(screen.lines[0].pixelWidth).toBe(measurePoryLine(config, 'Hi') + 3 + 42)
  })

  it('applies replacements before measuring', () => {
    const [plain] = layoutPoryText(config, 'Café')
    const [short] = layoutPoryText(config, 'Caf\\e')
    expect(short.lines[0].pixelWidth).toBe(plain.lines[0].pixelWidth)
  })

  it('follows the engine: \\l scrolls and stays on the bottom row', () => {
    const screens = layoutPoryText(config, 'One\\nTwo\\lThree\\nFour')
    expect(screens).toHaveLength(2)
    expect(screens[1].carried?.text).toBe('Two')
    expect(screens[1].lines.map((line) => [line.text, line.row])).toEqual([
      ['Three', 1],
      ['Four', 2]
    ])
    expect(screens[1].tooManyLines).toBe(true)
  })

  it('reports offsets into the source, so a line can be marked where it is written', () => {
    const source = 'Hello\\nWorld'
    const [screen] = layoutPoryText(config, source)
    expect(source.slice(screen.lines[1].start, screen.lines[1].end)).toBe('World')
  })

  it('says where an overflowing line is cut', () => {
    const text = 'W'.repeat(40) // poryscript's W is 6px: 34 fit in 208, the 35th does not
    const [screen] = layoutPoryText(config, text)
    expect(screen.lines[0].overflows).toBe(true)
    expect(screen.lines[0].cutAt).toBe(34)
    const [fits] = layoutPoryText(config, 'Short')
    expect(fits.lines[0].cutAt).toBeNull()
  })

  it('cuts before a code, not inside it', () => {
    const text = `${'W'.repeat(30)}{PLAYER}`
    const [screen] = layoutPoryText(config, text)
    expect(screen.lines[0].cutAt).toBe(30)
  })

  it('allows for the arrow on a line that waits', () => {
    const frlg = { ...config, defaultFontId: '1_latin_frlg' }
    const [screen] = layoutPoryText(frlg, 'A\\pB')
    expect(screen.lines[0].limit).toBe(208 - 10)
    const [last] = layoutPoryText(frlg, 'A')
    expect(last.lines[0].limit).toBe(208)
  })

  it('reads a format() result as fitting — the two rulers are one', () => {
    const text =
      'The station opens at sunrise. Bring a lantern if you plan to explore the trail after dark.'
    expect(poryTextFitProblem(config, fitPoryText(config, text))).toBeNull()
    expect(poryTextFitProblem(config, text)).not.toBeNull()
  })
})

describe('decidePoryBreak', () => {
  it('types a new line with a row free, a new box on the bottom row', () => {
    expect(decidePoryBreak(config, 'Hello')).toBe('\\n')
    expect(decidePoryBreak(config, 'Hello\\nthere')).toBe('\\p')
    expect(decidePoryBreak(config, 'Hello\\nthere\\pAgain')).toBe('\\n')
  })

  it('knows a scroll leaves the caret on the bottom row', () => {
    expect(decidePoryBreak(config, 'One\\nTwo\\lThree')).toBe('\\p')
  })
})

describe('VANILLA_PORY_FONT_CONFIG', () => {
  it('measures ordinary text as poryscript’s shipped table does', () => {
    const sentence = "The quick brown fox, 123 jumps! Isn't it? A-OK. {PLAYER} {STR_VAR_1}"
    expect(measurePoryLine(VANILLA_PORY_FONT_CONFIG, sentence)).toBe(
      measurePoryLine(config, sentence)
    )
  })

  it('keeps the game’s width for a colon, where poryscript’s table says 5', () => {
    // fonts.c: gFontNormalLatinGlyphWidths[0xF0] is 3.
    expect(measurePoryLine(VANILLA_PORY_FONT_CONFIG, ':')).toBe(3)
    expect(measurePoryLine(config, ':')).toBe(5)
  })
})

describe('asQuotedPieces', () => {
  it('puts each line of the box in its own piece', () => {
    expect(asQuotedPieces('One\\nTwo\\lThree\\pFour', '    ')).toBe(
      '"One\\n"\n    "Two\\l"\n    "Three\\p"\n    "Four"'
    )
  })

  it('never splits after an escaped backslash', () => {
    expect(asQuotedPieces('a\\\\nb', '')).toBe('"a\\\\nb"')
  })
})
