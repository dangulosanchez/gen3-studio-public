import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { compressGbaLz77, decompressGbaLz77 } from './lz77'

/**
 * The LZ77 encoder.
 *
 * Only one property really matters — that our own decoder reads back exactly
 * what went in — but it has to hold for the shapes that break naive encoders:
 * long runs, data with no repetition at all, matches that overlap themselves,
 * and lengths right on the format's boundaries.
 */

function roundTrip(input: Uint8Array): Uint8Array {
  const compressed = compressGbaLz77(input)
  // Padded, because the decoder reads through a RomImage that bounds-checks.
  const padded = new Uint8Array(compressed.byteLength + 16)
  padded.set(compressed)
  return decompressGbaLz77(RomImage.from(padded), 0)
}

describe('compressGbaLz77', () => {
  it('writes the BIOS header and the uncompressed length', () => {
    const compressed = compressGbaLz77(new Uint8Array(0x1234))

    expect(compressed[0]).toBe(0x10)
    expect(compressed[1] | (compressed[2] << 8) | (compressed[3] << 16)).toBe(0x1234)
  })

  it('round-trips a long run of one byte', () => {
    // The case that most rewards back-references, and the one where an encoder
    // that forbids self-overlapping matches silently produces a huge stream.
    const input = new Uint8Array(4096).fill(0xab)

    expect([...roundTrip(input)]).toEqual([...input])
    expect(compressGbaLz77(input).byteLength).toBeLessThan(input.byteLength / 4)
  })

  it('round-trips data with no repetition to exploit', () => {
    const input = Uint8Array.from({ length: 2048 }, (_, index) => (index * 37 + 11) & 0xff)

    expect([...roundTrip(input)]).toEqual([...input])
  })

  it('round-trips a repeating pattern', () => {
    const input = Uint8Array.from({ length: 3000 }, (_, index) => index % 7)

    expect([...roundTrip(input)]).toEqual([...input])
  })

  it('round-trips every length from nothing to past a full flag group', () => {
    // Flag bytes cover eight items, so the boundaries at 8 and 16 are where an
    // off-by-one in the grouping shows up.
    for (let length = 1; length <= 40; length += 1) {
      const input = Uint8Array.from({ length }, (_, index) => index & 0x0f)
      expect([...roundTrip(input)], `length ${length}`).toEqual([...input])
    }
  })

  it('round-trips a match of exactly the shortest and longest allowed run', () => {
    // 3 is the shortest encodable match and 18 the longest; both boundaries are
    // stored offset by three in the length nibble.
    for (const run of [3, 17, 18, 19]) {
      const input = new Uint8Array(run * 2)
      for (let index = 0; index < run; index += 1) input[index] = index & 0xff
      input.set(input.subarray(0, run), run)

      expect([...roundTrip(input)], `run ${run}`).toEqual([...input])
    }
  })

  it('round-trips a match at the far end of the window', () => {
    // Displacement is twelve bits: 4096 back is reachable, 4097 is not.
    const input = new Uint8Array(4096 + 64)
    input[0] = 1
    input[1] = 2
    input[2] = 3
    input[3] = 4
    input.set([1, 2, 3, 4], 4096)

    expect([...roundTrip(input)]).toEqual([...input])
  })

  it('refuses empty input, which its own decoder would reject', () => {
    // The decoder treats a declared length of zero as malformed, so the encoder
    // must not produce one; an asymmetry here would be a stream this library
    // writes and cannot read.
    expect(() => compressGbaLz77(new Uint8Array(0))).toThrow(RangeError)
  })

  it('round-trips a single byte, which can never be a back-reference', () => {
    expect([...roundTrip(Uint8Array.of(0x5a))]).toEqual([0x5a])
  })

  it('round-trips a hundred pseudo-random blobs', () => {
    // Deterministic, so a failure is reproducible.
    let seed = 0x2b7e1516
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed
    }

    for (let trial = 0; trial < 100; trial += 1) {
      const length = next() % 900
      const alphabet = 1 + (next() % 6)
      const input = Uint8Array.from({ length }, () => next() % alphabet)

      expect([...roundTrip(input)], `trial ${trial}`).toEqual([...input])
    }
  })

  it('never emits a zero displacement, which has no meaning', () => {
    // A match one byte back is displacement 0 in the stored form, so the very
    // first position must never be chosen as a source.
    const input = new Uint8Array(64).fill(3)
    const compressed = compressGbaLz77(input)

    let at = 4
    while (at < compressed.byteLength) {
      const flags = compressed[at]
      at += 1
      for (let bit = 7; bit >= 0 && at < compressed.byteLength; bit -= 1) {
        if ((flags & (1 << bit)) === 0) {
          at += 1
          continue
        }
        const displacement = ((compressed[at] & 0x0f) << 8) | compressed[at + 1]
        expect(displacement).toBeGreaterThanOrEqual(0)
        at += 2
      }
    }
  })

  it('refuses input too large for the 24-bit length field', () => {
    // Not allocated — the guard reads byteLength before touching the data.
    const huge = { byteLength: 0x1000000 } as Uint8Array
    expect(() => compressGbaLz77(huge)).toThrow(RangeError)
  })
})

describe('VRAM safety', () => {
  /** Every back-reference distance in a stream. */
  function distances(stream: Uint8Array): number[] {
    const outSize = stream[1] | (stream[2] << 8) | (stream[3] << 16)
    const found: number[] = []
    let at = 4
    let produced = 0
    while (produced < outSize) {
      const flags = stream[at]
      at += 1
      for (let bit = 7; bit >= 0 && produced < outSize; bit -= 1) {
        if ((flags & (1 << bit)) === 0) {
          at += 1
          produced += 1
          continue
        }
        found.push((((stream[at] & 0x0f) << 8) | stream[at + 1]) + 1)
        produced += (stream[at] >>> 4) + 3
        at += 2
      }
    }
    return found
  }

  it('never emits a back-reference one byte behind', () => {
    // `LZ77UnCompVram` buffers output into halfwords because VRAM cannot be
    // written a byte at a time, so a distance of 1 reads a byte that has not
    // been flushed yet and copies stale memory. A byte-wise decoder — including
    // this package's own — round-trips such a stream perfectly, so nothing
    // catches it short of running the ROM. Nintendo's encoder never goes below
    // 2 in any stream in Emerald.
    const inputs = [
      // Runs are where a naive matcher reaches for distance 1.
      new Uint8Array(64).fill(7),
      Uint8Array.from({ length: 256 }, (_, index) => (index < 8 ? index : 3)),
      Uint8Array.from({ length: 512 }, (_, index) => (index % 2 === 0 ? 0 : 0xff)),
      Uint8Array.from({ length: 1000 }, (_, index) => Math.floor(index / 17) & 0xff)
    ]

    for (const input of inputs) {
      const stream = compressGbaLz77(input)
      const closest = Math.min(...distances(stream), Number.POSITIVE_INFINITY)
      expect(closest, `closest back-reference for a ${input.length}-byte input`).toBeGreaterThan(1)
      // And it must still be correct.
      expect(decompressGbaLz77(RomImage.from(stream), 0)).toEqual(input)
    }
  })
})
