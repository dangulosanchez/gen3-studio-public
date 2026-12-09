import { describe, expect, it } from 'vitest'
import { displayOffset, sourceOffset, toDisplay, toSource } from './dialogue-lines'

describe('dialogue lines', () => {
  it('puts a newline after each break so each line is one line of the box', () => {
    expect(toDisplay('Hi!\\nGood to see you.\\lReally.\\pBye.')).toBe(
      'Hi!\\n\nGood to see you.\\l\nReally.\\p\nBye.'
    )
  })

  it('round-trips any source exactly', () => {
    for (const source of [
      '',
      'Plain',
      'A\\nB\\lC\\pD',
      'Trailing break\\p',
      'An escaped backslash \\\\n is not a break',
      '{PLAYER}: Caf\\e!\\nOK'
    ]) {
      expect(toSource(toDisplay(source), '\\n')).toBe(source)
    }
  })

  it('never reads an escaped backslash as a break', () => {
    expect(toDisplay('a\\\\nb')).toBe('a\\\\nb')
  })

  it('turns a newline typed anywhere else into the bare break', () => {
    expect(toSource('One\nTwo', '\\n')).toBe('One\\nTwo')
    expect(toSource('One\nTwo', '\\p')).toBe('One\\pTwo')
  })

  it('knows \\N only inside format()', () => {
    expect(toDisplay('A\\NB')).toBe('A\\NB')
    expect(toDisplay('A\\NB', { format: true })).toBe('A\\N\nB')
    expect(toSource('A\\N\nB', '\\p', { format: true })).toBe('A\\NB')
  })

  it('maps a caret both ways', () => {
    const source = 'Hi!\\nThere'
    const display = toDisplay(source)
    // After the break, the caret is at the start of the next display line.
    expect(displayOffset(source, 5)).toBe(6)
    expect(sourceOffset(display, 6, '\\n')).toBe(5)
    expect(sourceOffset(display, display.length, '\\n')).toBe(source.length)
  })
})
