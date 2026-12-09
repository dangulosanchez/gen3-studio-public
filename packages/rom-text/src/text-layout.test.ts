import { describe, expect, it } from 'vitest'
import { encodeGen3Text } from './gen3-text'
import { layoutGen3Text, MESSAGE_BOX_LINE_COUNT, MESSAGE_BOX_WIDTH_PX } from './text-layout'

/** Builds already-encoded bytes the way `encodeGen3Text` output is normally
 *  handed to `layoutGen3Text` — via the same `{XX}`-escape source syntax
 *  the rest of the app already types dialogue in. */
function encode(text: string): Uint8Array {
  return encodeGen3Text(text, { terminate: true })
}

describe('layoutGen3Text', () => {
  it('measures a short plain string — all uppercase letters are 6px, space is 3px', () => {
    // fonts.c:149-181, gFontNormalLatinGlyphWidths, verified directly against
    // the source: every uppercase Latin letter is 6px, space is 3px.
    const [page] = layoutGen3Text(encode('AB CD'))
    // A(6) B(6) space(3) C(6) D(6) = 27
    expect(page.lines[0].pixelWidth).toBe(27)
    expect(page.lines[0].text).toBe('AB CD')
    expect(page.lines[0].boundary).toBe('end')
  })

  it('splits on a free line break ({FE}) within the same page', () => {
    const [page] = layoutGen3Text(encode('AB{FE}CD'))
    expect(page.lines).toHaveLength(2)
    expect(page.lines[0]).toMatchObject({ text: 'AB', pixelWidth: 12, boundary: 'newline' })
    expect(page.lines[1]).toMatchObject({ text: 'CD', pixelWidth: 12, boundary: 'end' })
  })

  it('starts a new screen on a scroll break ({FA}) without leaving the row', () => {
    const pages = layoutGen3Text(encode('AB{FE}CD{FA}EF'))
    expect(pages).toHaveLength(2)
    expect(pages[0].lines[1]).toMatchObject({ text: 'CD', boundary: 'scroll', row: 1 })
    // The game scrolls the box up and keeps printing on the bottom row, so
    // the line that was there is now the top one and still on screen.
    expect(pages[1].carried).toMatchObject({ text: 'CD' })
    expect(pages[1].lines[0]).toMatchObject({ text: 'EF', boundary: 'end', row: 1 })
    expect(pages[1].tooManyLines).toBe(false)
  })

  it('sees a new line after a scroll print below the box', () => {
    // After {FA} only the bottom row is free; this was measured as fitting
    // while it treated a scroll as a fresh box.
    const pages = layoutGen3Text(encode('A{FE}B{FA}C{FE}D'))
    expect(pages[1].lines.map((line) => line.row)).toEqual([1, 2])
    expect(pages[1].tooManyLines).toBe(true)
  })

  it('carries nothing when the scrolled line was the top one', () => {
    const pages = layoutGen3Text(encode('A{FA}B'))
    expect(pages[1].carried).toBeNull()
    expect(pages[1].lines[0].row).toBe(0)
  })

  it('starts a new page on a clear break ({FB})', () => {
    const pages = layoutGen3Text(encode('AB{FB}CD'))
    expect(pages).toHaveLength(2)
    expect(pages[0].lines[0]).toMatchObject({ text: 'AB', boundary: 'clear' })
    expect(pages[1].lines[0]).toMatchObject({ text: 'CD', boundary: 'end', row: 0 })
    expect(pages[1].carried).toBeNull()
  })

  it('flags a line whose width exceeds the message box', () => {
    const wide = 'W'.repeat(40) // 40 * 6px = 240px, over the 216px budget
    const [page] = layoutGen3Text(encode(wide))
    expect(page.lines[0].pixelWidth).toBeGreaterThan(MESSAGE_BOX_WIDTH_PX)
    expect(page.lines[0].overflowsBox).toBe(true)
  })

  it('does not flag a line right at the budget', () => {
    const [page] = layoutGen3Text(encode('A'.repeat(36))) // 36 * 6px = 216px exactly
    expect(page.lines[0].pixelWidth).toBe(MESSAGE_BOX_WIDTH_PX)
    expect(page.lines[0].overflowsBox).toBe(false)
  })

  it('flags a page with more lines than the box shows at once', () => {
    expect(MESSAGE_BOX_LINE_COUNT).toBe(2)
    const [twoLines] = layoutGen3Text(encode('A{FE}B'))
    expect(twoLines.tooManyLines).toBe(false)

    const [threeLines] = layoutGen3Text(encode('A{FE}B{FE}C'))
    expect(threeLines.lines).toHaveLength(3)
    expect(threeLines.tooManyLines).toBe(true)
  })

  it('gives a player-name placeholder a real, non-zero conservative width', () => {
    const withoutPlaceholder = layoutGen3Text(encode('Hi, !'))[0].lines[0].pixelWidth
    const withPlaceholder = layoutGen3Text(encode('Hi, {FD}{01}!'))[0].lines[0].pixelWidth
    expect(withPlaceholder).toBeGreaterThan(withoutPlaceholder)
  })

  it('gives a string-variable placeholder a real, non-zero conservative width', () => {
    const withoutPlaceholder = layoutGen3Text(encode('Got: !'))[0].lines[0].pixelWidth
    const withPlaceholder = layoutGen3Text(encode('Got: {FD}{02}!'))[0].lines[0].pixelWidth
    expect(withPlaceholder).toBeGreaterThan(withoutPlaceholder)
  })

  it('treats an empty string as one empty line', () => {
    const pages = layoutGen3Text(encode(''))
    expect(pages).toHaveLength(1)
    expect(pages[0].lines).toEqual([
      { text: '', pixelWidth: 0, overflowsBox: false, boundary: 'end', row: 0 }
    ])
  })

  it('skips a manually-typed EXT_CTRL_CODE without misreading its operand as a glyph', () => {
    // {FC}{01}{02} is EXT_CTRL_CODE_COLOR with a one-byte operand — the
    // operand (0x02) must not be counted as a character's width.
    const withCode = layoutGen3Text(encode('A{FC}{01}{02}B'))[0].lines[0].pixelWidth
    const withoutCode = layoutGen3Text(encode('AB'))[0].lines[0].pixelWidth
    expect(withCode).toBe(withoutCode)
  })
})
