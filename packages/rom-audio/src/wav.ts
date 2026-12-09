/**
 * Minimal RIFF/WAVE encoding for decoded ROM samples.
 *
 * Samples leave the ROM as signed 8-bit, but WAV's 8-bit format is unsigned, so
 * every value would need a bias. Promoting to signed 16-bit sidesteps that
 * mismatch entirely and costs only the doubled size of an already tiny cry.
 */

const RIFF_HEADER_SIZE = 44
const PCM_FORMAT = 1
const BITS_PER_SAMPLE = 16

export interface WavOptions {
  readonly sampleRate: number
  readonly channels?: number
}

export function encodeWavFromInt8(samples: Int8Array, options: WavOptions): Uint8Array {
  const channels = options.channels ?? 1
  const sampleRate = Math.round(options.sampleRate)
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`Sample rate ${options.sampleRate} is not a usable rate`)
  }

  const byteRate = sampleRate * channels * (BITS_PER_SAMPLE / 8)
  const blockAlign = channels * (BITS_PER_SAMPLE / 8)
  const dataSize = samples.length * 2
  const buffer = new Uint8Array(RIFF_HEADER_SIZE + dataSize)
  const view = new DataView(buffer.buffer)

  writeAscii(buffer, 0, 'RIFF')
  view.setUint32(4, RIFF_HEADER_SIZE - 8 + dataSize, true)
  writeAscii(buffer, 8, 'WAVE')

  writeAscii(buffer, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, PCM_FORMAT, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, BITS_PER_SAMPLE, true)

  writeAscii(buffer, 36, 'data')
  view.setUint32(40, dataSize, true)

  for (let index = 0; index < samples.length; index += 1) {
    view.setInt16(RIFF_HEADER_SIZE + index * 2, samples[index] * 256, true)
  }

  return buffer
}

/** Encodes already-16-bit samples, interleaved when there is more than one channel. */
export function encodeWavFromInt16(samples: Int16Array, options: WavOptions): Uint8Array {
  const channels = options.channels ?? 1
  const sampleRate = Math.round(options.sampleRate)
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`Sample rate ${options.sampleRate} is not a usable rate`)
  }

  const frames = Math.floor(samples.length / channels)
  const dataSize = frames * channels * 2
  const buffer = new Uint8Array(RIFF_HEADER_SIZE + dataSize)
  const view = new DataView(buffer.buffer)

  writeAscii(buffer, 0, 'RIFF')
  view.setUint32(4, RIFF_HEADER_SIZE - 8 + dataSize, true)
  writeAscii(buffer, 8, 'WAVE')
  writeAscii(buffer, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, PCM_FORMAT, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, BITS_PER_SAMPLE, true)
  writeAscii(buffer, 36, 'data')
  view.setUint32(40, dataSize, true)

  for (let index = 0; index < frames * channels; index += 1) {
    view.setInt16(RIFF_HEADER_SIZE + index * 2, samples[index], true)
  }
  return buffer
}

/** A `data:` URL the renderer can hand straight to an `<audio>` element. */
export function encodeWavDataUrl(samples: Int8Array, options: WavOptions): string {
  const wav = encodeWavFromInt8(samples, options)
  let binary = ''
  for (let index = 0; index < wav.length; index += 1) binary += String.fromCharCode(wav[index])
  return `data:audio/wav;base64,${btoa(binary)}`
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    target[offset + index] = text.charCodeAt(index)
  }
}
