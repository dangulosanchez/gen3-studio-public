import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  DEFAULT_DIRECT_SOUND_VOICES,
  directSoundVoiceLimit,
  type SongDetailsDefinition
} from './songs'

const SOUND_MODE_OFFSET = 0x20

function details(soundModeOffset: number | null = SOUND_MODE_OFFSET): SongDetailsDefinition {
  return {
    tableOffset: 0,
    slotCount: 1,
    symbols: ['test'],
    ...(soundModeOffset === null ? {} : { soundModeOffset })
  }
}

function romWithMode(mode: number): RomImage {
  const bytes = new Uint8Array(0x40)
  new DataView(bytes.buffer).setUint32(SOUND_MODE_OFFSET, mode, true)
  return RomImage.from(bytes)
}

describe('the ROM-derived DirectSound voice limit', () => {
  it('reads retail and patched maxchn values from the m4aSoundMode word', () => {
    expect(directSoundVoiceLimit(romWithMode(0x0094_c500), details())).toBe(5)
    expect(directSoundVoiceLimit(romWithMode(0x0094_c800), details())).toBe(8)
    expect(directSoundVoiceLimit(romWithMode(0x0094_cc00), details())).toBe(12)
  })

  it('falls back for an unknown profile, an invalid value, or an out-of-range offset', () => {
    expect(directSoundVoiceLimit(romWithMode(0x0094_c800), details(null))).toBe(
      DEFAULT_DIRECT_SOUND_VOICES
    )
    expect(directSoundVoiceLimit(romWithMode(0x0094_c000), details())).toBe(
      DEFAULT_DIRECT_SOUND_VOICES
    )
    expect(directSoundVoiceLimit(romWithMode(0x0094_cd00), details())).toBe(
      DEFAULT_DIRECT_SOUND_VOICES
    )
    expect(directSoundVoiceLimit(romWithMode(0x0094_c800), details(0x3e))).toBe(
      DEFAULT_DIRECT_SOUND_VOICES
    )
  })
})
