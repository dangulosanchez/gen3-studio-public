import { inflateSync } from 'node:zlib'
import type { OverworldCharacterExportRequest } from '@gen3/contracts'
import { describe, expect, it } from 'vitest'
import { emeraldOverworldSourceAsset } from './emerald-overworld-source'
import {
  buildOverworldDecompBundle,
  renderJascPalette,
  renderPokeemeraldHorizontalSheet
} from './overworld-decomp-export'
import { createOverworldCharacterRecipe } from './overworld-export'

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

describe('pokeemerald overworld replacement bundle', () => {
  it('emits a 144x32 indexed source sheet with nine horizontal frames', () => {
    const png = renderPokeemeraldHorizontalSheet(request())
    const chunks = pngChunks(png)

    expect([...chunks.get('IHDR')!]).toEqual([0, 0, 0, 144, 0, 0, 0, 32, 4, 3, 0, 0, 0])
    const scanlines = inflateSync(chunks.get('IDAT')!)
    expect(scanlines[0]).toBe(0)
    const firstRow = scanlines.subarray(1, 1 + 72)
    for (let frameIndex = 0; frameIndex < 9; frameIndex += 1) {
      const packed = (frameIndex + 1) | ((frameIndex + 1) << 4)
      expect([...firstRow.subarray(frameIndex * 8, frameIndex * 8 + 8)]).toEqual(
        new Array<number>(8).fill(packed)
      )
    }
  })

  it('packages the exact existing source path, quarantined palette, recipe and audit manifest', () => {
    const draft = request()
    const recipe = createOverworldCharacterRecipe(draft, {
      profileId: 'emerald-us-bpee-0',
      graphicLabel: 'Twin',
      romSha256: 'a'.repeat(64),
      paletteTableIndex: 2
    })
    const artifact = {
      baseName: 'overworld-6-twin',
      recipe,
      recipeJson: `${JSON.stringify(recipe, null, 2)}\n`,
      png: new Uint8Array(),
      sheetWidth: 48,
      sheetHeight: 96
    }
    const source = emeraldOverworldSourceAsset(6)
    expect(source).not.toBeNull()

    const first = buildOverworldDecompBundle({
      artifact,
      request: draft,
      source: source!,
      imageSharedByGraphicsIds: [6, 99],
      paletteSharedByGraphicsIds: [6, 7, 8],
      paletteChangedFromRom: true,
      sourcePalette: {
        tag: 0x1104,
        slot: 3,
        tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_2',
        slotConstant: 'PALSLOT_NPC_2'
      }
    })
    const second = buildOverworldDecompBundle({
      artifact,
      request: draft,
      source: source!,
      imageSharedByGraphicsIds: [6, 99],
      paletteSharedByGraphicsIds: [6, 7, 8],
      paletteChangedFromRom: true,
      sourcePalette: {
        tag: 0x1104,
        slot: 3,
        tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_2',
        slotConstant: 'PALSLOT_NPC_2'
      }
    })
    const entries = storedZipEntries(first.zip)

    expect(first.zip).toEqual(second.zip)
    expect(first.baseName).toBe('overworld-6-twin-pokeemerald-replacement')
    expect([...entries.keys()].sort()).toEqual(
      [
        'README.md',
        'gen3-studio/character.overworld.json',
        'manifest.json',
        'optional-shared-palette/graphics/object_events/palettes/npc_2.pal',
        'replacement/graphics/object_events/pics/people/twin.png'
      ].sort()
    )

    const manifest = JSON.parse(text(entries.get('manifest.json')!)) as Record<string, unknown>
    expect(manifest).toMatchObject({
      scope: 'existing-graphics-id-replacement',
      target: {
        graphicsId: 6,
        constant: 'OBJ_EVENT_GFX_TWIN',
        imagePath: 'graphics/object_events/pics/people/twin.png',
        imageSharedByGraphicsIds: [6, 99]
      },
      palette: { changedFromRom: true, sharedByGraphicsIds: [6, 7, 8] },
      safety: {
        createsGraphicsId: false,
        allocatesPalette: false,
        editsExistingDescriptor: false,
        mutatesRom: false,
        replacementOnly: true
      }
    })
    expect(text(entries.get('README.md')!)).toContain('It does not create a graphics ID')
    expect(text(entries.get('gen3-studio/character.overworld.json')!)).toContain(
      'gen3-studio.overworld-character'
    )
    expect(entries.get('replacement/graphics/object_events/pics/people/twin.png')).toEqual(
      first.indexedPng
    )
  })

  it('keeps a selected stock palette faithful with a scoped existing-descriptor patch', () => {
    const draft = { ...request(), paletteTag: 0x1103, paletteSlot: 2 }
    const recipe = createOverworldCharacterRecipe(draft, {
      profileId: 'emerald-us-bpee-0',
      graphicLabel: 'Twin',
      romSha256: 'a'.repeat(64),
      paletteTableIndex: 1
    })
    const result = buildOverworldDecompBundle({
      artifact: {
        baseName: 'overworld-6-twin',
        recipe,
        recipeJson: `${JSON.stringify(recipe, null, 2)}\n`,
        png: new Uint8Array(),
        sheetWidth: 48,
        sheetHeight: 96
      },
      request: draft,
      source: emeraldOverworldSourceAsset(6)!,
      imageSharedByGraphicsIds: [6],
      paletteSharedByGraphicsIds: [5, 6, 9],
      paletteChangedFromRom: false,
      sourcePalette: {
        tag: 0x1104,
        slot: 3,
        tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_2',
        slotConstant: 'PALSLOT_NPC_2'
      }
    })
    const entries = storedZipEntries(result.zip)
    const patch = text(entries.get('existing-id-adjustment/object-event-graphics-info.patch')!)

    expect(result.manifest.descriptor.paletteAssignmentChanged).toBe(true)
    expect(result.manifest.safety.editsExistingDescriptor).toBe(true)
    expect(patch).toContain('const struct ObjectEventGraphicsInfo gObjectEventGraphicsInfo_Twin')
    expect(patch).toContain('-    .paletteTag = OBJ_EVENT_PAL_TAG_NPC_2,')
    expect(patch).toContain('+    .paletteTag = OBJ_EVENT_PAL_TAG_NPC_1,')
    expect(patch).toContain('-    .paletteSlot = PALSLOT_NPC_2,')
    expect(patch).toContain('+    .paletteSlot = PALSLOT_NPC_1,')
    expect(text(entries.get('README.md')!)).toContain(
      'patch -p1 < "existing-id-adjustment/object-event-graphics-info.patch"'
    )
  })

  it('writes the same JASC-PAL shape used by pokeemerald', () => {
    const palette = new Array<number>(16).fill(0)
    palette[1] = 0x7fff
    const lines = renderJascPalette(palette).trimEnd().split('\n')
    expect(lines.slice(0, 4)).toEqual(['JASC-PAL', '0100', '16', '0 0 0'])
    expect(lines[4]).toBe('255 255 255')
    expect(lines).toHaveLength(19)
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
