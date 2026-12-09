import { inflateSync } from 'node:zlib'
import type { OverworldCharacterExportRequest } from '@gen3/contracts'
import { describe, expect, it } from 'vitest'
import { createOverworldCharacterRecipe } from './overworld-export'
import {
  buildOverworldPortableBundle,
  renderIndexedFramePng,
  type PreparedOverworldPortableBundle
} from './overworld-portable-bundle'

function request(): OverworldCharacterExportRequest {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
    graphicsId: 6,
    paletteTag: 0x1104,
    paletteSlot: 3,
    frames: Array.from({ length: 9 }, (_, frameIndex) =>
      new Array<number>(16 * 32).fill(frameIndex + 1)
    ),
    paletteColors: Array.from({ length: 16 }, (_, index) => index * 0x421),
    acceptSharedGraphics: false,
    acceptSharedPalette: false
  } as OverworldCharacterExportRequest
}

function bundle(): PreparedOverworldPortableBundle {
  const draft = request()
  const recipe = createOverworldCharacterRecipe(draft, {
    profileId: 'emerald-us-bpee-0',
    graphicLabel: 'Twin',
    romSha256: 'a'.repeat(64),
    paletteTableIndex: 2
  })
  return buildOverworldPortableBundle(
    {
      baseName: 'overworld-6-twin',
      recipe,
      recipeJson: `${JSON.stringify(recipe, null, 2)}\n`,
      png: new Uint8Array(),
      sheetWidth: 48,
      sheetHeight: 96
    },
    draft
  )
}

describe('portable overworld character bundle', () => {
  it('packages the sheet, nine role-named frame PNGs, the palette and the recipe', () => {
    const first = bundle()
    const second = bundle()
    const entries = storedZipEntries(first.zip)

    expect(first.zip).toEqual(second.zip)
    expect(first.baseName).toBe('overworld-6-twin-bundle')
    expect([...entries.keys()].sort()).toEqual(
      [
        'README.md',
        'manifest.json',
        'sheet.png',
        'frames/00-face-south.png',
        'frames/01-face-north.png',
        'frames/02-face-west.png',
        'frames/03-walk-south-a.png',
        'frames/04-walk-south-b.png',
        'frames/05-walk-north-a.png',
        'frames/06-walk-north-b.png',
        'frames/07-walk-west-a.png',
        'frames/08-walk-west-b.png',
        'palette.pal',
        'character.overworld.json'
      ].sort()
    )

    const manifest = JSON.parse(text(entries.get('manifest.json')!)) as Record<string, unknown>
    expect(manifest).toMatchObject({
      schema: 'gen3-studio.overworld-character-bundle',
      version: 1,
      character: { graphicsId: 6, label: 'Twin', romSha256: 'a'.repeat(64) },
      frame: { width: 16, height: 32, count: 9, transparentPaletteIndex: 0 },
      palette: { tag: 0x1104, slot: 3, fileFormat: 'JASC-PAL' }
    })
    expect(text(entries.get('palette.pal')!).split('\n').slice(0, 3)).toEqual([
      'JASC-PAL',
      '0100',
      '16'
    ])
    expect(text(entries.get('character.overworld.json')!)).toContain(
      'gen3-studio.overworld-character'
    )
    expect(text(entries.get('README.md')!)).toContain('Open recipe')
    expect(text(entries.get('README.md')!)).toContain('mirrors the west frames')
  })

  it('writes each frame as a 16x32 indexed PNG holding that frame alone', () => {
    const draft = request()
    for (let frameIndex = 0; frameIndex < 9; frameIndex += 1) {
      const chunks = pngChunks(renderIndexedFramePng(draft, frameIndex))
      expect([...chunks.get('IHDR')!]).toEqual([0, 0, 0, 16, 0, 0, 0, 32, 4, 3, 0, 0, 0])
      const scanlines = inflateSync(chunks.get('IDAT')!)
      const packed = (frameIndex + 1) | ((frameIndex + 1) << 4)
      // 32 scanlines, each one filter byte then 8 packed bytes of the fill value.
      expect(scanlines).toHaveLength(32 * 9)
      expect(scanlines[0]).toBe(0)
      expect([...scanlines.subarray(1, 9)]).toEqual(new Array<number>(8).fill(packed))
    }
  })

  it('refuses an out-of-range frame index', () => {
    expect(() => renderIndexedFramePng(request(), 9)).toThrow(RangeError)
  })
})

function storedZipEntries(zip: Uint8Array): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>()
  let offset = 0
  while (readU32LE(zip, offset) === 0x04034b50) {
    const compressedSize = readU32LE(zip, offset + 18)
    const nameLength = readU16LE(zip, offset + 26)
    const extraLength = readU16LE(zip, offset + 28)
    const nameStart = offset + 30
    const dataStart = nameStart + nameLength + extraLength
    const name = text(zip.subarray(nameStart, nameStart + nameLength))
    entries.set(name, zip.slice(dataStart, dataStart + compressedSize))
    offset = dataStart + compressedSize
  }
  expect(readU32LE(zip, offset)).toBe(0x02014b50)
  return entries
}

function pngChunks(png: Uint8Array): Map<string, Uint8Array> {
  const chunks = new Map<string, Uint8Array>()
  let offset = 8
  while (offset + 12 <= png.length) {
    const length = readU32BE(png, offset)
    const type = text(png.subarray(offset + 4, offset + 8))
    chunks.set(type, png.slice(offset + 8, offset + 8 + length))
    offset += 12 + length
  }
  return chunks
}

function text(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('utf8')
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  )
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] * 0x1000000 +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  )
}
