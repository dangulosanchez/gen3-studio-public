import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  overworldCharacterExportRequestSchema,
  type OverworldCharacterExportRequest
} from '@gen3/contracts'
import {
  createOverworldCharacterRecipe,
  MAX_OVERWORLD_RECIPE_BYTES,
  OVERWORLD_EXPORT_FRAME_ROLES,
  parseOverworldCharacterRecipeText,
  renderOverworldCharacterSheet
} from './overworld-export'

function validRequest(): OverworldCharacterExportRequest {
  return overworldCharacterExportRequestSchema.parse({
    sessionId: '123e4567-e89b-42d3-a456-426614174000',
    graphicsId: 7,
    paletteTag: 0x1103,
    paletteSlot: 2,
    frames: Array.from({ length: 9 }, () => new Array(16 * 32).fill(0)),
    paletteColors: [0, 0x001f, 0x7c00, ...new Array(13).fill(0)],
    residualFrames: Array.from({ length: 9 }, () => new Array(16 * 32).fill(0)),
    components: [
      {
        slot: 'hair',
        componentId: 'short-01',
        layer: 7,
        visible: true,
        provenance: { kind: 'rom', sourceGraphicsId: 7 },
        layers: [{ frameIndex: 0, pixels: new Array(16 * 32).fill(-1) }]
      }
    ]
  })
}

const provenance = {
  profileId: 'pokemon-emerald-us-v0',
  graphicLabel: 'Boy 1',
  romSha256: 'a'.repeat(64),
  paletteTableIndex: 3
}

describe('overworld character export artifacts', () => {
  it('builds a versioned, lossless, role-labelled recipe', () => {
    const request = validRequest()
    request.frames[3]![27] = 12
    const recipe = createOverworldCharacterRecipe(request, provenance)

    expect(recipe).toMatchObject({
      schema: 'gen3-studio.overworld-character',
      version: 1,
      source: {
        profileId: provenance.profileId,
        graphicsId: 7,
        digest: { algorithm: 'sha256', scope: 'rom-image', value: provenance.romSha256 }
      },
      rig: 'standard-human-16x32',
      dimensions: { width: 16, height: 32 },
      palette: {
        tag: 0x1103,
        slot: 2,
        sourceTableIndex: 3,
        encoding: 'bgr555'
      }
    })
    expect(recipe.frames.map((frame) => frame.role)).toEqual(OVERWORLD_EXPORT_FRAME_ROLES)
    expect(recipe.frames[3]?.pixels[27]).toBe(12)
    expect(recipe.components?.[0]).toMatchObject({
      slot: 'hair',
      componentId: 'short-01',
      layer: 7,
      visible: true,
      provenance: { kind: 'rom', sourceGraphicsId: 7 }
    })
    expect(recipe.residualFrames).toEqual(request.residualFrames)

    // The artifact owns its arrays. A later paint stroke cannot alter the file
    // contents while a save dialog is open.
    request.frames[3]![27] = 4
    request.residualFrames![0]![0] = 12
    request.paletteColors[1] = 0
    request.components![0]!.layers![0]!.pixels[0] = 5
    expect(recipe.frames[3]?.pixels[27]).toBe(12)
    expect(recipe.residualFrames?.[0]?.[0]).toBe(0)
    expect(recipe.palette.colors[1]).toBe(0x001f)
    expect(recipe.components?.[0]?.layers?.[0]?.pixels[0]).toBe(-1)
  })

  it('strictly reopens its own JSON and rejects malformed, future, and oversized files', () => {
    const recipe = createOverworldCharacterRecipe(validRequest(), provenance)
    expect(parseOverworldCharacterRecipeText(JSON.stringify(recipe))).toEqual(recipe)

    expect(() => parseOverworldCharacterRecipeText('{nope')).toThrow(/valid JSON/u)
    expect(() =>
      parseOverworldCharacterRecipeText(JSON.stringify({ ...recipe, version: 2 }))
    ).toThrow(/valid v1 recipe/u)
    expect(() =>
      parseOverworldCharacterRecipeText(JSON.stringify({ ...recipe, extra: true }))
    ).toThrow(/valid v1 recipe/u)
    expect(() =>
      parseOverworldCharacterRecipeText(' '.repeat(MAX_OVERWORLD_RECIPE_BYTES + 1))
    ).toThrow(/may not exceed/u)
  })

  it('renders a deterministic unscaled 3x3 RGBA sheet with index zero transparent', () => {
    const request = validRequest()
    request.frames[0]![0] = 1
    request.frames[4]![0] = 2

    const first = renderOverworldCharacterSheet(request)
    const second = renderOverworldCharacterSheet(request)
    expect(Buffer.compare(Buffer.from(first), Buffer.from(second))).toBe(0)

    const decoded = decodeUnfilteredRgbaPng(first)
    expect(decoded.width).toBe(48)
    expect(decoded.height).toBe(96)
    expect(pixelAt(decoded, 0, 0)).toEqual([255, 0, 0, 255])
    expect(pixelAt(decoded, 1, 0)).toEqual([0, 0, 0, 0])
    // Frame four is the centre cell in row-major 3x3 order.
    expect(pixelAt(decoded, 16, 32)).toEqual([0, 0, 255, 255])
  })
})

interface DecodedPng {
  readonly width: number
  readonly height: number
  readonly scanlines: Uint8Array
}

function decodeUnfilteredRgbaPng(png: Uint8Array): DecodedPng {
  const bytes = Buffer.from(png)
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])

  let width = 0
  let height = 0
  const idat: Buffer[] = []
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      expect([...data.subarray(8)]).toEqual([8, 6, 0, 0, 0])
    }
    if (type === 'IDAT') idat.push(data)
    offset += length + 12
  }

  const scanlines = Uint8Array.from(inflateSync(Buffer.concat(idat)))
  for (let y = 0; y < height; y += 1) {
    expect(scanlines[y * (1 + width * 4)]).toBe(0)
  }
  return { width, height, scanlines }
}

function pixelAt(png: DecodedPng, x: number, y: number): number[] {
  const offset = y * (1 + png.width * 4) + 1 + x * 4
  return [...png.scanlines.subarray(offset, offset + 4)]
}
