import { GbaAddressSpace, RomImage, type GbaPointer } from '@gen3/rom-core'

/** A voicegroup entry. Cry tables are arrays of these. */
export const TONE_DATA_SIZE = 12

/**
 * `type` is a bit field rather than an enum.
 *
 * The low three bits pick a CGB channel when the voice is not a sample; the
 * upper bits modify a DirectSound voice. Emerald's cry table uses 0x20, and its
 * reversed twin uses 0x30 — the same voices with the reverse bit set.
 */
export const TONE_TYPE_CGB_MASK = 0x07
export const TONE_TYPE_FIXED_FREQUENCY = 0x08
export const TONE_TYPE_REVERSED = 0x10
export const TONE_TYPE_KEY_SPLIT = 0x40
export const TONE_TYPE_PERCUSSION = 0x80

export interface ToneData {
  readonly type: number
  readonly key: number
  readonly length: number
  readonly panSweep: number
  /**
   * A sample for a plain DirectSound voice, but a nested voicegroup when the
   * key-split or percussion bit is set. Callers must check `type` before
   * treating this as audio.
   */
  readonly wave: GbaPointer
  readonly attack: number
  readonly decay: number
  readonly sustain: number
  readonly release: number
}

export function readToneData(rom: RomImage, romOffset: number): ToneData {
  return {
    type: rom.readU8(romOffset),
    key: rom.readU8(romOffset + 1),
    length: rom.readU8(romOffset + 2),
    panSweep: rom.readU8(romOffset + 3),
    wave: rom.readU32LE(romOffset + 4),
    attack: rom.readU8(romOffset + 8),
    decay: rom.readU8(romOffset + 9),
    sustain: rom.readU8(romOffset + 10),
    release: rom.readU8(romOffset + 11)
  }
}

/** True when `wave` points at a sample rather than a nested voicegroup. */
export function isDirectSampleVoice(tone: ToneData): boolean {
  return (tone.type & (TONE_TYPE_KEY_SPLIT | TONE_TYPE_PERCUSSION)) === 0
}

/** Resolves a voice's sample to a ROM offset, or null when it does not lead to one. */
export function toneSampleOffset(tone: ToneData, addressSpace: GbaAddressSpace): number | null {
  if (!isDirectSampleVoice(tone)) return null
  return addressSpace.tryToOffset(tone.wave)
}
