export const DRUM_PAD_CODES = [
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyF',
  'KeyG',
  'KeyH',
  'KeyJ',
  'KeyK',
  'KeyQ',
  'KeyW',
  'KeyE',
  'KeyR',
  'KeyT',
  'KeyY',
  'KeyU',
  'KeyI'
]
export function drumPadBank(
  drums: readonly { key: number; label: string }[],
  bank: number
): { code: string; key: number; label: string }[] {
  const preferred = [36, 38, 42, 46, 49, 45, 41, 51, 39, 37, 44, 56]
  const sorted = [...drums].sort((a, b) => {
    const rank = (drum: { key: number; label: string }): number =>
      /^Key \d|filler slot/i.test(drum.label)
        ? 256 + drum.key
        : preferred.includes(drum.key)
          ? preferred.indexOf(drum.key)
          : 128 + drum.key
    return rank(a) - rank(b)
  })
  const page = Math.max(0, Math.min(Math.ceil(sorted.length / 16) - 1, bank))
  return sorted
    .slice(page * 16, page * 16 + 16)
    .map((drum, index) => ({ ...drum, code: DRUM_PAD_CODES[index] }))
}
