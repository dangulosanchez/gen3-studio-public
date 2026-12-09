import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { encodeIndexed4bppPngDataUrl } from './png'

describe('indexed 4bpp PNG encoding', () => {
  it('retains literal palette indices, indexed color type and transparent slot zero', () => {
    const indices = [0, 1, 1, 0, 5, 6, 15, 5, 2, 3, 4, 7, 8, 9, 10, 11]
    // Duplicate colors are deliberate: the encoded pixels must remain distinct indices.
    const palette = Array.from({ length: 16 }, (_, index) => (index < 2 ? 0x1234 : index * 31))
    const dataUrl = encodeIndexed4bppPngDataUrl(8, 2, indices, palette)
    const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
    const chunks = readChunks(png)

    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(chunks.get('IHDR')).toMatchObject({ data: expect.any(Uint8Array) })
    expect([...chunks.get('IHDR')!.data]).toEqual([0, 0, 0, 8, 0, 0, 0, 2, 4, 3, 0, 0, 0])
    expect(chunks.get('PLTE')!.data).toHaveLength(48)
    expect([...chunks.get('tRNS')!.data]).toEqual([0, ...new Array<number>(15).fill(255)])

    const scanlines = inflateSync(chunks.get('IDAT')!.data)
    expect([...scanlines]).toEqual([0, 0x01, 0x10, 0x56, 0xf5, 0, 0x23, 0x47, 0x89, 0xab])
  })

  it('rejects non-4bpp pixels and malformed dimensions', () => {
    const palette = new Array<number>(16).fill(0)
    expect(() => encodeIndexed4bppPngDataUrl(1, 1, [16], palette)).toThrow(/outside 0-15/u)
    expect(() => encodeIndexed4bppPngDataUrl(0, 1, [], palette)).toThrow(/dimensions/u)
  })
})

function readChunks(png: Uint8Array): Map<string, { readonly data: Uint8Array }> {
  const chunks = new Map<string, { readonly data: Uint8Array }>()
  let offset = 8
  while (offset + 12 <= png.length) {
    const length = readU32BE(png, offset)
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8))
    chunks.set(type, { data: png.slice(offset + 8, offset + 8 + length) })
    offset += 12 + length
  }
  return chunks
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] * 0x1000000 +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  )
}
