import { describe, expect, it } from 'vitest'
import {
  BDPCM_BLOCK_BYTES,
  BDPCM_BLOCK_SAMPLES,
  BDPCM_DELTA_TABLE,
  bdpcmByteLength,
  bdpcmDecodedSampleCount,
  decodeBdpcm
} from './bdpcm'

/** Builds one block: a base sample, a lone low-nibble delta, then packed pairs. */
function block(
  base: number,
  lone: number,
  pairs: readonly (readonly [number, number])[]
): number[] {
  const bytes = [base & 0xff, lone & 0x0f]
  for (const [hi, lo] of pairs) bytes.push(((hi & 0x0f) << 4) | (lo & 0x0f))
  return bytes
}

describe('BDPCM', () => {
  it('reads the base sample, then the lone low nibble, then high-nibble-first pairs', () => {
    // Deltas chosen by index: 1 -> +1, 2 -> +4, 3 -> +9, 15 -> -1.
    const source = Uint8Array.from(
      block(10, 1, [
        [2, 3],
        [15, 15]
      ])
    )

    expect([...decodeBdpcm(source, 6)]).toEqual([10, 11, 15, 24, 23, 22])
  })

  it('ignores the high nibble of the byte carrying the lone delta', () => {
    const withNoise = Uint8Array.from(block(0, 1, [[0, 0]]))
    withNoise[1] |= 0x70

    expect([...decodeBdpcm(withNoise, 2)]).toEqual([0, 1])
  })

  it('wraps the accumulator at eight bits rather than saturating', () => {
    // 120 + 49 = 169, which is -87 once truncated to int8.
    expect([...decodeBdpcm(Uint8Array.from(block(120, 7, [])), 2)]).toEqual([120, -87])
  })

  it('starts a new block after 64 samples', () => {
    const pairs = Array.from({ length: 31 }, () => [0, 0] as const)
    const source = Uint8Array.from([...block(5, 0, pairs), ...block(-70, 0, pairs)])

    const decoded = decodeBdpcm(source, BDPCM_BLOCK_SAMPLES + 1)

    expect(source.length).toBe(2 * BDPCM_BLOCK_BYTES)
    expect(decoded[0]).toBe(5)
    expect(decoded[BDPCM_BLOCK_SAMPLES - 1]).toBe(5)
    expect(decoded[BDPCM_BLOCK_SAMPLES]).toBe(-70)
  })

  it('stops at the requested sample count and at the end of the input', () => {
    const source = Uint8Array.from(
      block(1, 0, [
        [0, 0],
        [0, 0]
      ])
    )

    expect(decodeBdpcm(source, 3)).toHaveLength(3)
    expect(decodeBdpcm(source, 500)).toHaveLength(6)
    expect(decodeBdpcm(new Uint8Array(0), 10)).toHaveLength(0)
  })

  it('sizes a stream from its sample count, padding no partial final block', () => {
    expect(bdpcmByteLength(0)).toBe(0)
    expect(bdpcmByteLength(BDPCM_BLOCK_SAMPLES)).toBe(BDPCM_BLOCK_BYTES)
    // The measured length of Emerald's first cry: 8184 samples in 4220 bytes,
    // which is exactly the gap to the sample stored after it.
    expect(bdpcmByteLength(8184)).toBe(4220)
    expect(bdpcmByteLength(BDPCM_BLOCK_SAMPLES + 1)).toBe(BDPCM_BLOCK_BYTES + 1)
    // Emerald's eighth cry: 8533 samples leave 21 in the final block, and the
    // encoder drops the odd one rather than emitting a half-filled byte.
    expect(bdpcmByteLength(8533)).toBe(4400)
  })

  it('reports the sample a partial final block loses', () => {
    expect(bdpcmDecodedSampleCount(8533)).toBe(8532)
    expect(bdpcmDecodedSampleCount(8184)).toBe(8184)
    expect(bdpcmDecodedSampleCount(BDPCM_BLOCK_SAMPLES)).toBe(BDPCM_BLOCK_SAMPLES)
  })

  it('encodes the delta table as signed squares', () => {
    expect(BDPCM_DELTA_TABLE.slice(0, 8)).toEqual([0, 1, 4, 9, 16, 25, 36, 49])
    expect(BDPCM_DELTA_TABLE.slice(8)).toEqual([-64, -49, -36, -25, -16, -9, -4, -1])
  })
})
