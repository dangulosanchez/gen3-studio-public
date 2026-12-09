import { inflateSync } from 'node:zlib'

/**
 * Reading the indexed PNGs a decomp project stores its graphics in.
 *
 * The binary backend never needed this: a ROM holds 4bpp tile data directly, so
 * `decodeTiled4bppIndices` was the whole story. A source project stores the
 * same pixels as PNG files that `gbagfx` converts at build time, so opening one
 * means reading them back.
 *
 * **Indices, not colour.** Every consumer here wants the palette slot a pixel
 * was authored with, not its current RGB. Two slots holding the same colour are
 * different pixels to the GBA — slot 0 is transparent, and the palette editor
 * addresses slots by number. So the decoder returns indices plus the palette in
 * its original order, and never flattens one into the other.
 *
 * Scope is deliberately the files pokeemerald-expansion actually contains:
 * colour type 3 (indexed), bit depths 1/2/4/8, no interlacing. Measured across
 * the checkout, every tileset sheet and object-event sheet is 4bpp indexed and
 * non-interlaced. Anything else throws rather than guessing, because a silent
 * wrong answer here corrupts art.
 */

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

/** Colour type 3 — every pixel is an index into PLTE. */
const COLOR_TYPE_INDEXED = 3

export class PngDecodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PngDecodeError'
  }
}

export interface DecodedIndexedPng {
  readonly width: number
  readonly height: number
  /** One palette index per pixel, row-major. */
  readonly indices: Uint8Array
  /**
   * The palette in file order, four bytes per entry.
   *
   * Alpha comes from tRNS where the file has one and is 255 otherwise. Entry
   * count is whatever PLTE declared — not padded to 16, because a sheet that
   * declares 13 colours is telling us something and rounding it up would throw
   * that away.
   */
  readonly palette: Uint8Array
  /** Palette entries, i.e. `palette.length / 4`. */
  readonly paletteSize: number
}

interface Chunk {
  readonly type: string
  readonly data: Uint8Array
}

export function decodeIndexedPng(bytes: Uint8Array): DecodedIndexedPng {
  if (bytes.length < PNG_SIGNATURE.length) throw new PngDecodeError('Not a PNG: file is too short')
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index]) throw new PngDecodeError('Not a PNG: bad signature')
  }

  const chunks = readChunks(bytes)
  const header = chunks.find((chunk) => chunk.type === 'IHDR')
  if (!header || header.data.length < 13) throw new PngDecodeError('PNG has no usable IHDR')

  const view = new DataView(header.data.buffer, header.data.byteOffset, header.data.byteLength)
  const width = view.getUint32(0, false)
  const height = view.getUint32(4, false)
  const bitDepth = header.data[8]
  const colorType = header.data[9]
  const interlace = header.data[12]

  if (width === 0 || height === 0) throw new PngDecodeError('PNG has a zero dimension')
  if (colorType !== COLOR_TYPE_INDEXED) {
    throw new PngDecodeError(
      `PNG colour type ${colorType} is not indexed; this reader only handles palette images`
    )
  }
  if (![1, 2, 4, 8].includes(bitDepth)) {
    throw new PngDecodeError(`PNG bit depth ${bitDepth} is not valid for an indexed image`)
  }
  if (interlace !== 0) throw new PngDecodeError('Interlaced PNGs are not supported')

  const plte = chunks.find((chunk) => chunk.type === 'PLTE')
  if (!plte) throw new PngDecodeError('Indexed PNG has no PLTE chunk')
  if (plte.data.length % 3 !== 0) throw new PngDecodeError('PLTE length is not a multiple of three')

  const paletteSize = plte.data.length / 3
  const trns = chunks.find((chunk) => chunk.type === 'tRNS')
  const palette = new Uint8Array(paletteSize * 4)
  for (let entry = 0; entry < paletteSize; entry += 1) {
    palette[entry * 4] = plte.data[entry * 3]
    palette[entry * 4 + 1] = plte.data[entry * 3 + 1]
    palette[entry * 4 + 2] = plte.data[entry * 3 + 2]
    // tRNS for an indexed image is a list of alphas; entries past its end are opaque.
    palette[entry * 4 + 3] = trns && entry < trns.data.length ? trns.data[entry] : 255
  }

  const idat = chunks.filter((chunk) => chunk.type === 'IDAT')
  if (idat.length === 0) throw new PngDecodeError('PNG has no IDAT chunk')

  const raw = inflate(concatenate(idat.map((chunk) => chunk.data)))
  const indices = unfilterIndexed(raw, width, height, bitDepth)

  return { width, height, indices, palette, paletteSize }
}

function readChunks(bytes: Uint8Array): Chunk[] {
  const chunks: Chunk[] = []
  let offset = PNG_SIGNATURE.length

  while (offset + 8 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8)
    const length = view.getUint32(0, false)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const start = offset + 8
    const end = start + length

    // A truncated chunk means a truncated file; refuse rather than decode part of it.
    if (end + 4 > bytes.length) throw new PngDecodeError(`PNG chunk ${type} runs past end of file`)

    chunks.push({ type, data: bytes.subarray(start, end) })
    offset = end + 4
    if (type === 'IEND') break
  }

  return chunks
}

function inflate(data: Uint8Array): Uint8Array {
  try {
    return new Uint8Array(inflateSync(Buffer.from(data.buffer, data.byteOffset, data.byteLength)))
  } catch (cause) {
    throw new PngDecodeError(`PNG image data could not be inflated: ${(cause as Error).message}`)
  }
}

/**
 * Reverses PNG's per-scanline filters and expands sub-byte depths to one index
 * per byte.
 *
 * For indexed images the filter unit is one byte regardless of bit depth, so
 * `bpp` is 1 and the Paeth/Sub predictors look one byte back rather than one
 * pixel back. Getting that wrong produces an image that looks almost right,
 * which is the worst kind of wrong, so it is stated here rather than inferred.
 */
function unfilterIndexed(
  raw: Uint8Array,
  width: number,
  height: number,
  bitDepth: number
): Uint8Array {
  const rowBytes = Math.ceil((width * bitDepth) / 8)
  const expected = height * (rowBytes + 1)
  if (raw.length < expected) {
    throw new PngDecodeError(
      `PNG image data is ${raw.length} bytes, expected at least ${expected}`
    )
  }

  const scanline = new Uint8Array(rowBytes)
  const previous = new Uint8Array(rowBytes)
  const indices = new Uint8Array(width * height)
  const pixelsPerByte = 8 / bitDepth
  const mask = (1 << bitDepth) - 1

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (rowBytes + 1)]
    const source = raw.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1))
    scanline.set(source)

    for (let x = 0; x < rowBytes; x += 1) {
      const left = x >= 1 ? scanline[x - 1] : 0
      const up = previous[x]
      const upLeft = x >= 1 ? previous[x - 1] : 0

      switch (filter) {
        case 0:
          break
        case 1:
          scanline[x] = (scanline[x] + left) & 0xff
          break
        case 2:
          scanline[x] = (scanline[x] + up) & 0xff
          break
        case 3:
          scanline[x] = (scanline[x] + ((left + up) >> 1)) & 0xff
          break
        case 4:
          scanline[x] = (scanline[x] + paeth(left, up, upLeft)) & 0xff
          break
        default:
          throw new PngDecodeError(`PNG scanline ${y} uses unknown filter ${filter}`)
      }
    }

    if (bitDepth === 8) {
      indices.set(scanline.subarray(0, width), y * width)
    } else {
      for (let x = 0; x < width; x += 1) {
        const byte = scanline[Math.floor(x / pixelsPerByte)]
        const shift = 8 - bitDepth * ((x % pixelsPerByte) + 1)
        indices[y * width + x] = (byte >> shift) & mask
      }
    }

    previous.set(scanline)
  }

  return indices
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft
  const distanceLeft = Math.abs(estimate - left)
  const distanceUp = Math.abs(estimate - up)
  const distanceUpLeft = Math.abs(estimate - upLeft)
  if (distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft) return left
  if (distanceUp <= distanceUpLeft) return up
  return upLeft
}

function concatenate(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}
