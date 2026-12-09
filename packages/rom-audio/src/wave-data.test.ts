import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { WAVE_DATA_HEADER_SIZE, isPlausibleWaveData, readWaveData } from './wave-data'
import { encodeWavFromInt8 } from './wav'

function header(flags: number, pitch: number, loopStart: number, storedSize: number): RomImage {
  const bytes = new Uint8Array(WAVE_DATA_HEADER_SIZE + 8)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, flags, true)
  view.setUint32(4, pitch, true)
  view.setUint32(8, loopStart, true)
  view.setUint32(12, storedSize, true)
  return RomImage.from(bytes)
}

describe('WaveData', () => {
  it('treats the stored size as a last index, not a count', () => {
    // aif2pcm writes num_samples - 1 and adds one back when reading, so a cry
    // recorded with 8184 samples stores 8183.
    expect(readWaveData(header(1, 10_764_288, 0, 8183), 0).sampleCount).toBe(8184)
  })

  it('scales the pitch field to hertz and splits the flag word', () => {
    const wave = readWaveData(header(0x4000_0001, 10_764_288, 12, 99), 0)

    expect(wave.sampleRate).toBe(10_512)
    expect(wave.compressed).toBe(true)
    expect(wave.looped).toBe(true)
    expect(wave.loopStart).toBe(12)
    expect(wave.dataOffset).toBe(WAVE_DATA_HEADER_SIZE)
  })

  it('rejects erased space, which reads as a header of all ones', () => {
    const erased = readWaveData(header(0xffff_ffff, 0xffff_ffff, 0xffff_ffff, 0xffff_ffff), 0)

    expect(isPlausibleWaveData(erased, 0x100_0000)).toBe(false)
  })

  it('rejects a loop starting past the end of its own sample', () => {
    const wave = readWaveData(header(0x4000_0001, 10_764_288, 500, 99), 0)

    expect(isPlausibleWaveData(wave, 0x100_0000)).toBe(false)
  })

  it('accepts a real cry header', () => {
    expect(isPlausibleWaveData(readWaveData(header(1, 10_764_288, 0, 8183), 0), 0x100_0000)).toBe(
      true
    )
  })
})

describe('WAV encoding', () => {
  it('writes a 44-byte RIFF header and promotes samples to signed 16-bit', () => {
    const wav = encodeWavFromInt8(Int8Array.of(0, 127, -128), { sampleRate: 10_512 })
    const view = new DataView(wav.buffer)

    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF')
    expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe('WAVE')
    expect(view.getUint32(24, true)).toBe(10_512)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(6)
    expect(view.getInt16(44, true)).toBe(0)
    expect(view.getInt16(46, true)).toBe(127 * 256)
    expect(view.getInt16(48, true)).toBe(-32_768)
  })

  it('refuses a rate that cannot describe audio', () => {
    expect(() => encodeWavFromInt8(Int8Array.of(1), { sampleRate: 0 })).toThrow(
      /not a usable rate/u
    )
  })
})
