import { RomImage } from '@gen3/rom-core'

/** Bytes of header preceding a DirectSound sample's payload. */
export const WAVE_DATA_HEADER_SIZE = 0x10

/**
 * The header's first word is `u16 type` followed by `u16 status` in the decomp,
 * but the tool that produces these samples writes and reads it as one 32-bit
 * flag word. Reading it as a word keeps both descriptions true.
 */
export const WAVE_FLAG_COMPRESSED = 0x0000_0001
export const WAVE_FLAG_LOOPED = 0x4000_0000

/** How the engine encodes a sample rate: hertz scaled by 1024. */
export const WAVE_PITCH_SCALE = 1024

export interface WaveData {
  readonly flags: number
  readonly compressed: boolean
  readonly looped: boolean
  /** Raw `freq` field. Divide by `WAVE_PITCH_SCALE` for hertz. */
  readonly pitchAdjust: number
  readonly sampleRate: number
  /** First sample of the loop, in samples. Meaningless unless `looped`. */
  readonly loopStart: number
  /**
   * Number of samples in the payload.
   *
   * The stored field is the last sample's index, not a count: aif2pcm writes
   * `num_samples - 1` and adds one back when reading. Treating the stored value
   * as a count drops the final sample of every cry in the game.
   */
  readonly sampleCount: number
  /** ROM offset of the first payload byte. */
  readonly dataOffset: number
}

export function readWaveData(rom: RomImage, romOffset: number): WaveData {
  const flags = rom.readU32LE(romOffset)
  const pitchAdjust = rom.readU32LE(romOffset + 4)
  const loopStart = rom.readU32LE(romOffset + 8)
  const storedSize = rom.readU32LE(romOffset + 12)

  return {
    flags,
    compressed: (flags & WAVE_FLAG_COMPRESSED) !== 0,
    looped: (flags & WAVE_FLAG_LOOPED) !== 0,
    pitchAdjust,
    sampleRate: pitchAdjust / WAVE_PITCH_SCALE,
    loopStart,
    sampleCount: storedSize + 1,
    dataOffset: romOffset + WAVE_DATA_HEADER_SIZE
  }
}

/**
 * Whether a header could plausibly describe real audio.
 *
 * Used to decide whether a pointer leads to a sample at all. A hack that has
 * repointed a table without populating it leaves entries aimed at erased space,
 * where every field reads as 0xFFFFFFFF.
 */
export function isPlausibleWaveData(wave: WaveData, romSize: number): boolean {
  // The ceiling is generous on purpose. `freq` is the rate the sample plays at
  // its own base key, not an output rate, so instruments meant to be pitched
  // down are stored well above any playback rate — 53 kHz is common in Emerald's
  // music banks. What it still rejects is erased space, which reads as 4.2 MHz.
  if (wave.sampleRate < 1000 || wave.sampleRate > 262_144) return false
  if (wave.sampleCount < 2 || wave.sampleCount > 0x40_000) return false
  if (wave.looped && wave.loopStart >= wave.sampleCount) return false
  return wave.dataOffset < romSize
}
