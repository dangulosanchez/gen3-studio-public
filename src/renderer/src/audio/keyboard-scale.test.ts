import { expect, it } from 'vitest'
import { keyboardScale, KEYBOARD_MODES, pianoKeyPosition } from './keyboard-scale'
it('spells major, minor and modes diatonically', () => {
  expect(keyboardScale(5, 'major').map((n) => n.name)).toEqual(['F', 'G', 'A', 'B♭', 'C', 'D', 'E'])
  expect(keyboardScale(0, 'minor').map((n) => n.name)).toEqual([
    'C',
    'D',
    'E♭',
    'F',
    'G',
    'A♭',
    'B♭'
  ])
  expect(keyboardScale(2, 'dorian').map((n) => n.name)).toEqual(['D', 'E', 'F', 'G', 'A', 'B', 'C'])
  expect(keyboardScale(6, 'lydian').map((n) => n.name)).toEqual([
    'F♯',
    'G♯',
    'A♯',
    'B♯',
    'C♯',
    'D♯',
    'E♯'
  ])
})
it('provides seven distinct degrees with the selected root in every mode and key', () => {
  for (let root = 0; root < 12; root++)
    for (const mode of Object.keys(KEYBOARD_MODES) as (keyof typeof KEYBOARD_MODES)[]) {
      const scale = keyboardScale(root, mode)
      expect(new Set(scale.map((n) => n.pitch)).size).toBe(7)
      expect(scale[0]).toMatchObject({ pitch: root, degree: 1 })
    }
})
it('positions black keys above adjacent whites using actual pitch, even at a shifted base', () => {
  const c = pianoKeyPosition(60),
    sharp = pianoKeyPosition(61),
    d = pianoKeyPosition(62)
  expect(sharp.black).toBe(true)
  expect(sharp.x).toBeGreaterThan(c.x)
  expect(sharp.x).toBeLessThan(d.x)
  expect(sharp.x + sharp.width).toBeGreaterThan(d.x)
  expect(pianoKeyPosition(64).black).toBe(false)
})
