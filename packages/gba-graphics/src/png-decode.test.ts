import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { decodeIndexedPng, PngDecodeError } from './png-decode'

/**
 * Synthetic coverage for the indexed PNG reader.
 *
 * The real checkout only ever produces 4bpp non-interlaced files with filter 0,
 * so a suite built solely from it would leave every predictor untested and pass
 * for the wrong reason. These build the awkward cases by hand.
 */

const SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

interface BuildOptions {
  readonly width: number
  readonly height: number
  readonly bitDepth: number
  /** One filter byte per row; the scanlines are pre-filtered to match. */
  readonly scanlines: readonly (readonly number[])[]
  readonly palette: readonly (readonly [number, number, number])[]
  readonly transparency?: readonly number[]
}

function buildPng(options: BuildOptions): Uint8Array {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, options.width, false)
  view.setUint32(4, options.height, false)
  header.set([options.bitDepth, 3, 0, 0, 0], 8)

  const plte = new Uint8Array(options.palette.length * 3)
  options.palette.forEach((colour, index) => plte.set(colour, index * 3))

  const raw = Uint8Array.from(options.scanlines.flatMap((row) => [...row]))

  const parts = [SIGNATURE, chunk('IHDR', header), chunk('PLTE', plte)]
  if (options.transparency) parts.push(chunk('tRNS', Uint8Array.from(options.transparency)))
  parts.push(chunk('IDAT', new Uint8Array(deflateSync(Buffer.from(raw)))))
  parts.push(chunk('IEND', new Uint8Array()))

  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const png = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    png.set(part, offset)
    offset += part.length
  }
  return png
}

describe('decodeIndexedPng', () => {
  it('reads 4bpp indices two to a byte, high nibble first', () => {
    const png = buildPng({
      width: 4,
      height: 2,
      bitDepth: 4,
      // Filter 0, then 0x12 0x34 packs indices 1,2,3,4.
      scanlines: [
        [0, 0x12, 0x34],
        [0, 0x50, 0x6f]
      ],
      palette: Array.from({ length: 16 }, (_, index) => [index * 16, 0, 0] as const)
    })

    const decoded = decodeIndexedPng(png)
    expect(decoded.width).toBe(4)
    expect(decoded.height).toBe(2)
    expect([...decoded.indices]).toEqual([1, 2, 3, 4, 5, 0, 6, 15])
  })

  it('keeps palette order rather than deduplicating equal colours', () => {
    // Slots 1 and 2 hold the same RGB. They are different pixels to the GBA and
    // the palette editor addresses them separately, so both must survive.
    const png = buildPng({
      width: 2,
      height: 1,
      bitDepth: 4,
      scanlines: [[0, 0x12]],
      palette: [
        [0, 0, 0],
        [200, 100, 50],
        [200, 100, 50],
        [1, 2, 3]
      ]
    })

    const decoded = decodeIndexedPng(png)
    expect(decoded.paletteSize).toBe(4)
    expect([...decoded.indices]).toEqual([1, 2])
    expect([...decoded.palette.subarray(4, 12)]).toEqual([200, 100, 50, 255, 200, 100, 50, 255])
  })

  it('takes alpha from tRNS and defaults the rest to opaque', () => {
    const png = buildPng({
      width: 2,
      height: 1,
      bitDepth: 4,
      scanlines: [[0, 0x01]],
      palette: [
        [10, 20, 30],
        [40, 50, 60],
        [70, 80, 90]
      ],
      transparency: [0, 128]
    })

    const decoded = decodeIndexedPng(png)
    expect(decoded.palette[3]).toBe(0)
    expect(decoded.palette[7]).toBe(128)
    expect(decoded.palette[11]).toBe(255)
  })

  it.each([
    { filter: 1, name: 'Sub', scanline: [1, 0x11, 0x11, 0x11] },
    { filter: 2, name: 'Up', scanline: [2, 0x05, 0x05, 0x05] },
    { filter: 3, name: 'Average', scanline: [3, 0x00, 0x00, 0x00] },
    { filter: 4, name: 'Paeth', scanline: [4, 0x00, 0x00, 0x00] }
  ])('reverses the $name predictor', ({ filter, scanline }) => {
    // Row 0 is unfiltered, row 1 uses the predictor under test. Whatever the
    // predictor computes, it must be the exact inverse of the encoder's, so the
    // test asserts the decoder agrees with a hand-run of the same formula.
    const first = [0x10, 0x20, 0x30]
    const png = buildPng({
      width: 6,
      height: 2,
      bitDepth: 4,
      scanlines: [[0, ...first], scanline],
      palette: Array.from({ length: 16 }, (_, index) => [index, index, index] as const)
    })

    const decoded = decodeIndexedPng(png)
    expect(decoded.indices).toHaveLength(12)

    const expected: number[] = []
    for (let x = 0; x < 3; x += 1) {
      const left = x >= 1 ? expected[x - 1] : 0
      const up = first[x]
      const upLeft = x >= 1 ? first[x - 1] : 0
      const value = scanline[x + 1]
      if (filter === 1) expected.push((value + left) & 0xff)
      else if (filter === 2) expected.push((value + up) & 0xff)
      else if (filter === 3) expected.push((value + ((left + up) >> 1)) & 0xff)
      else {
        const estimate = left + up - upLeft
        const dl = Math.abs(estimate - left)
        const du = Math.abs(estimate - up)
        const dul = Math.abs(estimate - upLeft)
        const predictor = dl <= du && dl <= dul ? left : du <= dul ? up : upLeft
        expected.push((value + predictor) & 0xff)
      }
    }

    const secondRow = expected.flatMap((byte) => [(byte >> 4) & 0xf, byte & 0xf])
    expect([...decoded.indices.subarray(6)]).toEqual(secondRow)
  })

  it('reads 8bpp indices one to a byte', () => {
    const png = buildPng({
      width: 3,
      height: 1,
      bitDepth: 8,
      scanlines: [[0, 7, 0, 200]],
      palette: Array.from({ length: 256 }, (_, index) => [index, 0, 0] as const)
    })

    expect([...decodeIndexedPng(png).indices]).toEqual([7, 0, 200])
  })

  it('refuses a truecolour PNG rather than guessing at its pixels', () => {
    const header = new Uint8Array(13)
    new DataView(header.buffer).setUint32(0, 1, false)
    new DataView(header.buffer).setUint32(4, 1, false)
    header.set([8, 6, 0, 0, 0], 8)
    const png = new Uint8Array([...SIGNATURE, ...chunk('IHDR', header)])

    expect(() => decodeIndexedPng(png)).toThrow(PngDecodeError)
    expect(() => decodeIndexedPng(png)).toThrow(/not indexed/)
  })

  it('refuses a file that is not a PNG', () => {
    expect(() => decodeIndexedPng(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow(
      /bad signature/
    )
  })

  it('refuses a truncated chunk instead of decoding part of it', () => {
    const header = new Uint8Array(13)
    new DataView(header.buffer).setUint32(0, 64, false)
    new DataView(header.buffer).setUint32(4, 64, false)
    header.set([4, 3, 0, 0, 0], 8)
    const good = chunk('IHDR', header)
    const png = new Uint8Array([...SIGNATURE, ...good, 0, 0, 0, 100, 73, 68, 65, 84, 1, 2])

    expect(() => decodeIndexedPng(png)).toThrow(/runs past end of file/)
  })
})
