/**
 * The bounded-delta codec Game Freak used for compressed DirectSound samples,
 * which is every Pokemon cry in Gen III.
 *
 * A block covers 64 samples in 33 bytes: one literal base sample, one delta in
 * the low nibble of the next byte, then 31 bytes carrying two deltas each, high
 * nibble first. That asymmetric second byte is not a guess — it is what
 * `delta_decompress` in pret's aif2pcm does, and the layout is the only one that
 * makes 1 + 1 + 62 samples land in 1 + 1 + 31 bytes.
 */
export const BDPCM_DELTA_TABLE: readonly number[] = [
  0, 1, 4, 9, 16, 25, 36, 49, -64, -49, -36, -25, -16, -9, -4, -1
]

export const BDPCM_BLOCK_SAMPLES = 64
export const BDPCM_BLOCK_BYTES = 33

/** Sign-extends to 8 bits, matching the `int8_t` accumulator in the reference decoder. */
function toInt8(value: number): number {
  return (value << 24) >> 24
}

/**
 * Bytes a compressed stream of `sampleCount` samples occupies.
 *
 * The encoder emits only the bytes a partial final block needs rather than
 * padding it to 33, so the exact length matters when reading a sample whose
 * neighbour begins immediately after it.
 *
 * A byte holding two deltas only counts once both nibbles are filled: aif2pcm
 * writes the high nibble, then breaks out on exhausted input *before* advancing
 * its output cursor. So a stream whose final block has an odd number of samples
 * left over silently loses that last sample, and asking for one more byte than
 * this would read into whatever is stored next.
 */
export function bdpcmByteLength(sampleCount: number): number {
  if (sampleCount <= 0) return 0
  const fullBlocks = Math.floor(sampleCount / BDPCM_BLOCK_SAMPLES)
  const remainder = sampleCount % BDPCM_BLOCK_SAMPLES
  let bytes = fullBlocks * BDPCM_BLOCK_BYTES
  if (remainder === 1) bytes += 1
  else if (remainder >= 2) bytes += 2 + Math.floor((remainder - 2) / 2)
  return bytes
}

/**
 * Samples a stream of `sampleCount` actually yields.
 *
 * One fewer than asked for when the final partial block ends on an odd sample,
 * for the encoder reason above.
 */
export function bdpcmDecodedSampleCount(sampleCount: number): number {
  if (sampleCount <= 0) return 0
  const remainder = sampleCount % BDPCM_BLOCK_SAMPLES
  return remainder >= 2 && (remainder - 2) % 2 === 1 ? sampleCount - 1 : sampleCount
}

/**
 * Decodes a compressed stream to signed 8-bit PCM.
 *
 * Stops at whichever runs out first, the input or `sampleCount`, and returns
 * only the samples actually produced. The accumulator wraps at 8 bits rather
 * than saturating, because the reference decoder's `int8_t` does; clamping
 * instead would quietly change any sample that overflows.
 */
export function decodeBdpcm(source: Uint8Array, sampleCount: number): Int8Array {
  const output = new Int8Array(Math.max(0, sampleCount))
  let read = 0
  let written = 0

  outer: while (read < source.length && written < output.length) {
    let base = toInt8(source[read])
    read += 1
    output[written] = base
    written += 1
    if (read >= source.length || written >= output.length) break

    base = toInt8(base + BDPCM_DELTA_TABLE[source[read] & 0x0f])
    output[written] = base
    written += 1
    read += 1
    if (read >= source.length || written >= output.length) break

    for (let pair = 0; pair < BDPCM_BLOCK_BYTES - 2; pair += 1) {
      const packed = source[read]

      base = toInt8(base + BDPCM_DELTA_TABLE[(packed >> 4) & 0x0f])
      output[written] = base
      written += 1
      if (written >= output.length) break outer

      base = toInt8(base + BDPCM_DELTA_TABLE[packed & 0x0f])
      output[written] = base
      written += 1
      read += 1
      if (read >= source.length || written >= output.length) break outer
    }
  }

  return written === output.length ? output : output.subarray(0, written)
}
