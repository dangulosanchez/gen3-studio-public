import type { RomImage } from '@gen3/rom-core'
import { resolveVoice } from '@gen3/rom-audio'

/** Resolve the actual kit, never a General MIDI note-name assumption. */
export function drumMap(
  rom: RomImage,
  bank: number,
  voice: number,
  nameOf: (bank: number, key: number) => string | null
): { key: number; label: string }[] {
  const rows: { key: number; label: string }[] = []
  for (let key = 0; key < 128; key++) {
    const resolved = resolveVoice(rom, bank, voice, key)
    if (!resolved || resolved.indirection !== 'percussion' || resolved.kind === 'unsupported')
      continue
    if (resolved.kind === 'directSound' && resolved.sampleOffset === null) continue
    const nestedBank = (0x08000000 + resolved.toneOffset - key * 12) >>> 0
    rows.push({ key, label: nameOf(nestedBank, key) ?? `Key ${key} · ${resolved.kind}` })
  }
  return rows
}
