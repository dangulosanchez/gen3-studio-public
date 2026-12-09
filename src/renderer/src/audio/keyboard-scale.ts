export const KEYBOARD_MODES = {
  major: { label: 'Major (Ionian)', steps: [0, 2, 4, 5, 7, 9, 11] },
  minor: { label: 'Natural minor (Aeolian)', steps: [0, 2, 3, 5, 7, 8, 10] },
  dorian: { label: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  phrygian: { label: 'Phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  lydian: { label: 'Lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  mixolydian: { label: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  locrian: { label: 'Locrian', steps: [0, 1, 3, 5, 6, 8, 10] }
} as const
export type KeyboardMode = keyof typeof KEYBOARD_MODES
export const KEYBOARD_ROOTS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']

/** Spell diatonic modes with one of each letter, including E-sharp/B-sharp where needed. */
export function keyboardScale(
  root: number,
  mode: KeyboardMode
): { pitch: number; name: string; degree: number }[] {
  const letters = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
  const naturals = [0, 2, 4, 5, 7, 9, 11]
  const first = letters.indexOf(KEYBOARD_ROOTS[root][0])
  return KEYBOARD_MODES[mode].steps.map((step, index) => {
    const pitch = (root + step) % 12
    const letter = (first + index) % 7
    const delta = ((pitch - naturals[letter] + 18) % 12) - 6
    return {
      pitch,
      degree: index + 1,
      name: letters[letter] + (delta < 0 ? '♭'.repeat(-delta) : '♯'.repeat(delta))
    }
  })
}

/** Piano positions in white-key widths, preserving the actual black-key pattern at any base. */
export function pianoKeyPosition(pitch: number): { x: number; width: number; black: boolean } {
  const positions = [0, 0.65, 1, 1.65, 2, 3, 3.65, 4, 4.65, 5, 5.65, 6]
  const black = [1, 3, 6, 8, 10].includes(pitch % 12)
  return { x: Math.floor(pitch / 12) * 7 + positions[pitch % 12], width: black ? 0.7 : 1, black }
}
