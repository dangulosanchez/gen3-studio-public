import { describe, expect, it } from 'vitest'
import {
  COMPUTER_LAYOUTS,
  boundKeyboardBase,
  mappedComputerPitch,
  keyboardSpan,
  isComputerNoteCode
} from './computer-keyboard'

describe('computer performance layouts', () => {
  it('preserves learned A-row pitches and extends above K', () => {
    expect(mappedComputerPitch('KeyA', 60, 'classic')).toBe(60)
    expect(mappedComputerPitch('KeyK', 60, 'classic')).toBe(72)
    expect(mappedComputerPitch('Quote', 60, 'classic')).toBe(77)
    expect(mappedComputerPitch('KeyZ', 60, 'classic')).toBeNull()
  })
  it('provides 29 distinct consecutive notes across both hands', () => {
    expect(Object.values(COMPUTER_LAYOUTS.wide)).toEqual(Array.from({ length: 29 }, (_, i) => i))
    expect(mappedComputerPitch('KeyZ', 36, 'wide')).toBe(36)
    expect(mappedComputerPitch('KeyQ', 36, 'wide')).toBe(48)
    expect(mappedComputerPitch('KeyP', 36, 'wide')).toBe(64)
    expect(isComputerNoteCode('Digit2')).toBe(true)
  })
  it('reaches the entire MIDI range without folding multiple keys onto one pitch', () => {
    for (const layout of ['classic', 'wide'] as const) {
      const max = boundKeyboardBase(127, layout)
      expect(max + keyboardSpan(layout)).toBe(127)
      expect(boundKeyboardBase(-40, layout)).toBe(0)
      const pitches = Object.keys(COMPUTER_LAYOUTS[layout]).map((code) =>
        mappedComputerPitch(code, max, layout)
      )
      expect(new Set(pitches).size).toBe(pitches.length)
      expect(mappedComputerPitch('Space', 60, layout)).toBeNull()
    }
  })
})
