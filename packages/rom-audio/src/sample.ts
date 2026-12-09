import { RomImage } from '@gen3/rom-core'
import { bdpcmByteLength, decodeBdpcm } from './bdpcm'
import { isPlausibleWaveData, readWaveData, type WaveData } from './wave-data'

export interface DecodedSample {
  readonly header: WaveData
  /** Signed 8-bit PCM, the engine's native sample format. */
  readonly samples: Int8Array
  readonly sampleRate: number
  readonly durationSeconds: number
}

export class SampleDecodeError extends Error {
  constructor(romOffset: number, detail: string) {
    super(`No usable sample at ROM offset 0x${romOffset.toString(16)}: ${detail}`)
    this.name = 'SampleDecodeError'
  }
}

/**
 * Reads one DirectSound sample, compressed or not.
 *
 * Uncompressed payloads are already signed 8-bit PCM and are copied as-is;
 * compressed ones are exactly as long as their sample count implies, because
 * the next sample in the ROM usually begins immediately afterwards.
 */
export function readSample(rom: RomImage, romOffset: number): DecodedSample {
  const header = readWaveData(rom, romOffset)
  if (!isPlausibleWaveData(header, rom.size)) {
    throw new SampleDecodeError(
      romOffset,
      `header is not plausible (rate ${header.sampleRate}, ${header.sampleCount} samples)`
    )
  }

  const available = rom.size - header.dataOffset
  const wanted = header.compressed ? bdpcmByteLength(header.sampleCount) : header.sampleCount
  if (wanted > available) {
    throw new SampleDecodeError(
      romOffset,
      `payload of ${wanted} bytes runs past the end of the ROM`
    )
  }

  const payload = rom.readBytes(header.dataOffset, wanted)
  const samples = header.compressed
    ? decodeBdpcm(payload, header.sampleCount)
    : new Int8Array(Int8Array.from(payload, (byte) => (byte << 24) >> 24))

  return {
    header,
    samples,
    sampleRate: header.sampleRate,
    durationSeconds: samples.length / header.sampleRate
  }
}

/** Reads a sample, or returns null when the pointer does not lead to one. */
export function tryReadSample(rom: RomImage, romOffset: number): DecodedSample | null {
  try {
    return readSample(rom, romOffset)
  } catch {
    return null
  }
}
