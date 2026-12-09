import { describe, expect, it } from 'vitest'
import { encodeGen3Text } from './gen3-text'
import { fitGen3TextToBox } from './text-fit'
import { layoutGen3Text, MESSAGE_BOX_LINE_COUNT, MESSAGE_BOX_WIDTH_PX } from './text-layout'

/** The property fit exists to guarantee: nothing overflows, no page over-fills. */
function expectFits(fitted: string): void {
  const pages = layoutGen3Text(encodeGen3Text(fitted, { terminate: true }))
  for (const page of pages) {
    expect(page.tooManyLines).toBe(false)
    for (const line of page.lines) {
      expect(line.overflowsBox).toBe(false)
    }
  }
}

describe('fitGen3TextToBox', () => {
  it('wraps long prose so every line fits, breaking the way vanilla does', () => {
    const fitted = fitGen3TextToBox(
      "One of Professor Thorn's boxes. Seems to be filled with parts."
    )
    expectFits(fitted)
    // Two lines: a free new line between them, nothing that waits.
    expect(fitted).toContain('{FE}')
    expect(fitted).not.toContain('{FA}')
    expect(fitted).not.toContain('{FB}')
  })

  it('rolls a long speech up a line at a time: {FE} once, then {FA}', () => {
    const fitted = fitGen3TextToBox(
      'I have been standing on this bridge for a very long time, watching the river ' +
        'carry leaves and sticks and the occasional Magikarp down towards the sea.'
    )
    expectFits(fitted)
    const breaks = fitted.match(/\{F[ABE]\}/gu) ?? []
    expect(breaks.length).toBeGreaterThanOrEqual(2)
    expect(breaks[0]).toBe('{FE}')
    expect(breaks.slice(1).every((code) => code === '{FA}')).toBe(true)
  })

  it('re-flows its own output to the same result — fit is idempotent', () => {
    const once = fitGen3TextToBox(
      'The quick brown fox jumps over the lazy dog, again and again and again, until night falls.'
    )
    expect(fitGen3TextToBox(once)).toBe(once)
  })

  it('treats existing {FA} breaks as soft and re-flows through them', () => {
    const fitted = fitGen3TextToBox('Hi{FA}there.')
    expect(fitted).toBe('Hi there.')
  })

  it('keeps the author’s {FB} boundary and fits each side independently', () => {
    const fitted = fitGen3TextToBox('First thought.{FB}Second thought.')
    expect(fitted).toBe('First thought.{FB}Second thought.')
  })

  it('treats {FE} as soft too — fit writes it, so fit must be able to undo it', () => {
    expect(fitGen3TextToBox('Wait for it.{FE}Here it comes!')).toBe('Wait for it. Here it comes!')
  })

  it('never splits inside a {XX} escape and measures placeholders conservatively', () => {
    const fitted = fitGen3TextToBox(
      '{FD}{01} looked at the machine for a long moment before speaking again slowly.'
    )
    expectFits(fitted)
    expect(fitted).toContain('{FD}{01}')
  })

  it('collapses runs of whitespace like any re-flow', () => {
    expect(fitGen3TextToBox('Too   many    spaces.')).toBe('Too many spaces.')
  })

  it('leaves an unbreakable over-wide word alone rather than splitting mid-word', () => {
    const word = 'W'.repeat(60)
    const fitted = fitGen3TextToBox(`${word} ok`)
    expect(fitted.startsWith(word)).toBe(true)
  })

  it('short text passes through untouched', () => {
    expect(fitGen3TextToBox('Hello!')).toBe('Hello!')
  })

  it('the sanity bound the module is named for', () => {
    // Nothing in this suite means anything if these drift.
    expect(MESSAGE_BOX_WIDTH_PX).toBe(216)
    expect(MESSAGE_BOX_LINE_COUNT).toBe(2)
  })
})
