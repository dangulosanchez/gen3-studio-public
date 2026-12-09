import { deflateSync } from 'node:zlib'
import { decodeBgr555 } from './tiles'

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

export function encodeRgbaPngDataUrl(width: number, height: number, rgba: Uint8Array): string {
  if (rgba.length !== width * height * 4) throw new RangeError('RGBA data has the wrong size')

  const scanlines = new Uint8Array(height * (1 + width * 4))
  for (let y = 0; y < height; y += 1) {
    const destination = y * (1 + width * 4)
    scanlines[destination] = 0
    scanlines.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), destination + 1)
  }

  const header = new Uint8Array(13)
  writeU32BE(header, 0, width)
  writeU32BE(header, 4, height)
  header.set([8, 6, 0, 0, 0], 8)

  const png = concatenate([
    PNG_SIGNATURE,
    createChunk('IHDR', header),
    createChunk('IDAT', deflateSync(scanlines)),
    createChunk('IEND', new Uint8Array())
  ])
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`
}

/**
 * Encodes authoritative 0-15 indices as a 4-bit colour-mapped PNG.
 *
 * Unlike an RGBA preview this preserves the palette slot chosen by every
 * pixel, even when two slots currently contain the same RGB value. That is the
 * representation pokeemerald's `gbagfx` input expects for overworld sheets.
 */
export function encodeIndexed4bppPngDataUrl(
  width: number,
  height: number,
  indices: readonly number[],
  palette: readonly number[],
  transparentPaletteIndex = 0
): string {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('Indexed PNG dimensions must be positive integers')
  }
  if (indices.length !== width * height) throw new RangeError('Indexed PNG data has the wrong size')
  if (palette.length !== 16) throw new RangeError('A 4bpp indexed PNG needs exactly 16 colors')
  if (
    !Number.isInteger(transparentPaletteIndex) ||
    transparentPaletteIndex < 0 ||
    transparentPaletteIndex > 15
  ) {
    throw new RangeError('Transparent palette index must be in the range 0-15')
  }

  const rowBytes = Math.ceil(width / 2)
  const scanlines = new Uint8Array(height * (1 + rowBytes))
  for (let y = 0; y < height; y += 1) {
    const destination = y * (1 + rowBytes)
    scanlines[destination] = 0
    for (let x = 0; x < width; x += 1) {
      const index = indices[y * width + x]
      if (!Number.isInteger(index) || index < 0 || index > 15) {
        throw new RangeError(`Indexed PNG pixel ${y * width + x} is outside 0-15`)
      }
      const packedOffset = destination + 1 + Math.floor(x / 2)
      if (x % 2 === 0) scanlines[packedOffset] = index << 4
      else scanlines[packedOffset] |= index
    }
  }

  const header = new Uint8Array(13)
  writeU32BE(header, 0, width)
  writeU32BE(header, 4, height)
  // Four bits per pixel, colour type 3 (indexed), standard compression/filter/interlace.
  header.set([4, 3, 0, 0, 0], 8)

  const plte = new Uint8Array(16 * 3)
  for (let index = 0; index < 16; index += 1) {
    const color = palette[index]
    if (!Number.isInteger(color) || color < 0 || color > 0x7fff) {
      throw new RangeError(`Indexed PNG palette color ${index} is not BGR555`)
    }
    const { r, g, b } = decodeBgr555(color)
    plte.set([r, g, b], index * 3)
  }
  const transparency = new Uint8Array(16).fill(0xff)
  transparency[transparentPaletteIndex] = 0

  const png = concatenate([
    PNG_SIGNATURE,
    createChunk('IHDR', header),
    createChunk('PLTE', plte),
    createChunk('tRNS', transparency),
    createChunk('IDAT', deflateSync(scanlines)),
    createChunk('IEND', new Uint8Array())
  ])
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`
}

function createChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = Uint8Array.from(type, (character) => character.charCodeAt(0))
  const chunk = new Uint8Array(12 + data.length)
  writeU32BE(chunk, 0, data.length)
  chunk.set(typeBytes, 4)
  chunk.set(data, 8)
  writeU32BE(chunk, 8 + data.length, crc32(concatenate([typeBytes, data])))
  return chunk
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function writeU32BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value >>> 24
  bytes[offset + 1] = value >>> 16
  bytes[offset + 2] = value >>> 8
  bytes[offset + 3] = value
}

function concatenate(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}
