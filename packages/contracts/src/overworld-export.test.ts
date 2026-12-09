import { describe, expect, it } from 'vitest'
import {
  OVERWORLD_STANDARD_FRAME_ROLES,
  overworldCharacterExportFileSchema,
  overworldCharacterExportRequestSchema,
  overworldCharacterRecipeOpenSchema,
  overworldCharacterRecipeSchema
} from './index'

const SESSION_ID = '123e4567-e89b-42d3-a456-426614174000'

function validRequest(): Record<string, unknown> {
  return {
    sessionId: SESSION_ID,
    graphicsId: 7,
    paletteTag: 0x1103,
    paletteSlot: 2,
    frames: Array.from({ length: 9 }, () => new Array(16 * 32).fill(0)),
    paletteColors: new Array(16).fill(0)
  }
}

function validRecipe(): Record<string, unknown> {
  const request = validRequest()
  return {
    schema: 'gen3-studio.overworld-character',
    version: 1,
    source: {
      profileId: 'pokemon-emerald-us-v0',
      graphicsId: request.graphicsId,
      graphicLabel: 'Boy 1',
      digest: { algorithm: 'sha256', scope: 'rom-image', value: 'a'.repeat(64) }
    },
    rig: 'standard-human-16x32',
    dimensions: { width: 16, height: 32 },
    palette: {
      tag: request.paletteTag,
      slot: request.paletteSlot,
      sourceTableIndex: 3,
      encoding: 'bgr555',
      colors: request.paletteColors
    },
    frames: (request.frames as number[][]).map((pixels, index) => ({
      index,
      role: OVERWORLD_STANDARD_FRAME_ROLES[index],
      encoding: 'row-major-4bpp-indices',
      pixels
    }))
  }
}

describe('overworld character interchange contracts', () => {
  it('bounds the renderer draft to the fixed nine-frame 4bpp shape', () => {
    expect(overworldCharacterExportRequestSchema.parse(validRequest())).toMatchObject({
      graphicsId: 7,
      paletteSlot: 2
    })

    const tooMany = validRequest()
    tooMany.frames = [...(tooMany.frames as number[][]), new Array(16 * 32).fill(0)]
    expect(() => overworldCharacterExportRequestSchema.parse(tooMany)).toThrow()

    const badPixel = validRequest()
    ;(badPixel.frames as number[][])[0]![0] = 16
    expect(() => overworldCharacterExportRequestSchema.parse(badPixel)).toThrow()
  })

  it('strictly accepts only ordered v1 frames', () => {
    expect(overworldCharacterRecipeSchema.parse(validRecipe())).toMatchObject({
      version: 1,
      rig: 'standard-human-16x32'
    })

    const wrongRole = validRecipe()
    ;(wrongRole.frames as Array<Record<string, unknown>>)[0]!.role = 'face-north'
    expect(() => overworldCharacterRecipeSchema.parse(wrongRole)).toThrow(/face-south/u)

    const futureVersion = validRecipe()
    futureVersion.version = 2
    expect(() => overworldCharacterRecipeSchema.parse(futureVersion)).toThrow()

    const unknownField = { ...validRecipe(), surprise: true }
    expect(() => overworldCharacterRecipeSchema.parse(unknownField)).toThrow()
  })

  it('round-trips bounded optional component layers and provenance', () => {
    const recipe = validRecipe()
    recipe.residualFrames = Array.from({ length: 9 }, () => new Array(16 * 32).fill(0))
    recipe.components = [
      {
        slot: 'hair',
        componentId: 'short-01',
        label: 'Short hair',
        layer: 9,
        visible: false,
        provenance: {
          kind: 'rom',
          sourceGraphicsId: 7,
          sourceComponentId: 'hair-mask-v1'
        },
        palette: {
          paletteMode: 'semantic',
          paletteRoles: [
            'transparent',
            'skin-highlight',
            'skin-light',
            'skin-mid',
            'skin-shadow',
            'material-a-light',
            'material-a-mid',
            'material-a-shadow',
            'material-b-light',
            'material-b-mid',
            'material-b-shadow',
            'material-c-light',
            'material-c-mid',
            'material-c-shadow',
            'neutral-light',
            'outline'
          ],
          sourcePaletteTag: 0x1103,
          sourcePaletteColors: new Array(16).fill(0),
          grammarId: 'emerald-stock-overworld-v1',
          mappingSource: 'stock-opt-in'
        },
        layers: [{ frameIndex: 0, pixels: new Array(16 * 32).fill(-1) }]
      }
    ]

    const parsed = overworldCharacterRecipeSchema.parse(recipe)
    expect(parsed.components?.[0]).toMatchObject({
      slot: 'hair',
      componentId: 'short-01',
      layer: 9,
      visible: false,
      provenance: { kind: 'rom', sourceGraphicsId: 7 }
    })
    expect(parsed.components?.[0]?.palette).toMatchObject({
      paletteMode: 'semantic',
      grammarId: 'emerald-stock-overworld-v1',
      mappingSource: 'stock-opt-in'
    })
    expect(parsed.residualFrames).toHaveLength(9)

    const explicitClear = parsed.components?.[0]?.layers?.[0]?.pixels ?? []
    explicitClear[0] = 0
    expect(
      overworldCharacterRecipeSchema
        .parse({
          ...recipe,
          components: [
            {
              ...(recipe.components as Array<Record<string, unknown>>)[0],
              layers: [{ frameIndex: 0, pixels: explicitClear }]
            }
          ]
        })
        .components?.[0]?.layers?.[0]?.pixels.slice(0, 2)
    ).toEqual([0, -1])

    const duplicateLayer = structuredClone(recipe)
    const component = (duplicateLayer.components as Array<Record<string, unknown>>)[0]!
    component.layers = [
      { frameIndex: 0, pixels: new Array(16 * 32).fill(-1) },
      { frameIndex: 0, pixels: new Array(16 * 32).fill(-1) }
    ]
    expect(() => overworldCharacterRecipeSchema.parse(duplicateLayer)).toThrow(
      /one layer per frame/u
    )
  })

  it('uses discriminated outcomes for save and open boundaries', () => {
    expect(
      overworldCharacterExportFileSchema.parse({
        status: 'cancelled',
        reason: '',
        filePath: '',
        format: 'png',
        width: 16,
        height: 32,
        frameCount: 9
      })
    ).toMatchObject({ status: 'cancelled', format: 'png' })

    expect(
      overworldCharacterExportFileSchema.parse({
        status: 'saved',
        reason: '',
        filePath: '/chosen/replacement.zip',
        format: 'decomp-bundle',
        width: 16,
        height: 32,
        frameCount: 9
      })
    ).toMatchObject({ status: 'saved', format: 'decomp-bundle' })

    expect(
      overworldCharacterRecipeOpenSchema.parse({
        status: 'ready',
        reason: '',
        filePath: '/chosen/character.overworld.json',
        recipe: validRecipe()
      })
    ).toMatchObject({ status: 'ready', recipe: { version: 1 } })

    expect(() =>
      overworldCharacterRecipeOpenSchema.parse({
        status: 'ready',
        reason: '',
        filePath: '/chosen/character.overworld.json',
        recipe: null
      })
    ).toThrow()
  })
})
