import { describe, expect, it } from 'vitest'
import {
  applyPaletteTokens,
  captureComponentSet,
  CharacterValidationError,
  composeCharacterRecipe,
  createComponentSet,
  createIndexedFrameSet,
  createStandardHumanStarterComponents,
  decomposeCharacterFrames,
  STANDARD_HUMAN_BODY_ARCHETYPE,
  STANDARD_HUMAN_FRAME_ROLES,
  STANDARD_HUMAN_RIG,
  STANDARD_HUMAN_STARTER_REGIONS,
  validateCharacterRecipe,
  validateComponentSet,
  validatePaletteTokens,
  type CharacterRecipeV1,
  type ComponentMaskSet,
  type ComponentSet,
  type IndexedFrameSet
} from './overworld-character'

const PIXELS = STANDARD_HUMAN_RIG.width * STANDARD_HUMAN_RIG.height

function sourceFrames(fill?: (frame: number, x: number, y: number) => number): IndexedFrameSet {
  return createIndexedFrameSet(
    STANDARD_HUMAN_FRAME_ROLES.map((_, frame) => {
      const indices = new Uint8Array(PIXELS)
      for (let y = 0; y < STANDARD_HUMAN_RIG.height; y += 1) {
        for (let x = 0; x < STANDARD_HUMAN_RIG.width; x += 1) {
          indices[y * STANDARD_HUMAN_RIG.width + x] =
            fill?.(frame, x, y) ??
            (x >= 4 && x <= 11 && y >= 10 && y <= 30 ? 1 + ((frame + x + y) % 15) : 0)
        }
      }
      return indices
    })
  )
}

function maskSet(
  id: string,
  slot: string,
  offsets: readonly number[],
  options: {
    readonly layer?: number
    readonly bodyArchetypes?: readonly string[]
    readonly requires?: readonly string[]
    readonly incompatible?: readonly string[]
  } = {}
): ComponentMaskSet {
  return {
    id,
    label: id,
    rigId: STANDARD_HUMAN_RIG.id,
    layer: options.layer ?? 0,
    compatibility: {
      bodyArchetypes: options.bodyArchetypes ?? [STANDARD_HUMAN_BODY_ARCHETYPE],
      occupiesSlots: [slot],
      requiresComponentIds: options.requires ?? [],
      incompatibleComponentIds: options.incompatible ?? []
    },
    frames: STANDARD_HUMAN_FRAME_ROLES.map((role) => {
      const writeMask = new Uint8Array(PIXELS)
      for (const offset of offsets) writeMask[offset] = 1
      return { role, writeMask }
    })
  }
}

function componentWithValue(
  source: IndexedFrameSet,
  id: string,
  slot: string,
  offset: number,
  value: number,
  options: {
    readonly layer?: number
    readonly bodyArchetypes?: readonly string[]
    readonly requires?: readonly string[]
    readonly incompatible?: readonly string[]
  } = {}
): ComponentSet {
  const captured = captureComponentSet(source, maskSet(id, slot, [offset], options))
  return createComponentSet({
    ...captured,
    frames: captured.frames.map((frame) => {
      const indexPatch = Uint8Array.from(frame.indexPatch)
      indexPatch[offset] = value
      return { ...frame, indexPatch }
    })
  })
}

function expectFramesEqual(left: IndexedFrameSet, right: IndexedFrameSet): void {
  expect(left.rigId).toBe(right.rigId)
  expect(left.frames.map((frame) => frame.role)).toEqual(right.frames.map((frame) => frame.role))
  left.frames.forEach((frame, index) => {
    expect(frame.indices, frame.role).toEqual(right.frames[index].indices)
  })
}

describe('standard overworld human rig', () => {
  it('pins the canonical nine source poses and 16-colour indexed canvas', () => {
    expect(STANDARD_HUMAN_RIG).toMatchObject({
      id: 'standard-human-16x32',
      width: 16,
      height: 32,
      paletteSize: 16,
      transparentIndex: 0
    })
    expect(STANDARD_HUMAN_RIG.frames.map((frame) => frame.role)).toEqual(STANDARD_HUMAN_FRAME_ROLES)
    expect(STANDARD_HUMAN_RIG.frames.map((frame) => frame.index)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8
    ])
  })

  it('owns frame bytes and rejects the wrong pose count or palette range', () => {
    const input = STANDARD_HUMAN_FRAME_ROLES.map(() => new Uint8Array(PIXELS).fill(3))
    const frames = createIndexedFrameSet(input)
    input[0][0] = 9

    expect(frames.frames[0].indices[0]).toBe(3)
    expect(() => createIndexedFrameSet(input.slice(0, 8))).toThrow(CharacterValidationError)

    input[1][12] = 16
    expect(() => createIndexedFrameSet(input)).toThrow(/outside 0-15/u)
  })
})

describe('component capture and lossless recipes', () => {
  it('extracts approved masks into components and recomposes exact indexed frames', () => {
    const source = sourceFrames()
    const original = source.frames.map((frame) => Uint8Array.from(frame.indices))
    const offsets = [12 * 16 + 6, 12 * 16 + 7, 13 * 16 + 6, 13 * 16 + 7]
    const component = captureComponentSet(source, maskSet('part.approved', 'approved', offsets))
    const recipe = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE,
      components: [component]
    })

    expect(recipe.version).toBe(1)
    expect(recipe.base.kind).toBe('residual')
    for (const frame of recipe.base.frames.frames) {
      for (const offset of offsets) expect(frame.indices[offset]).toBe(0)
    }
    expectFramesEqual(composeCharacterRecipe(recipe), source)
    source.frames.forEach((frame, index) => expect(frame.indices).toEqual(original[index]))
  })

  it('preserves every pixel in residual when nothing has been classified', () => {
    const source = sourceFrames()
    const recipe = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE
    })

    expect(recipe.components).toEqual([])
    expectFramesEqual(recipe.base.frames, source)
    expectFramesEqual(composeCharacterRecipe(recipe), source)
  })

  it('rejects a component that cannot recreate the source under its mask', () => {
    const source = sourceFrames(() => 5)
    const component = componentWithValue(source, 'part.wrong', 'torso', 20, 7)

    expect(() =>
      decomposeCharacterFrames(source, {
        bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE,
        components: [component]
      })
    ).toThrow(/would change palette index 5 to 7/u)
  })

  it('copies component arrays so later caller mutation cannot change a recipe', () => {
    const source = sourceFrames(() => 4)
    const mask = maskSet('part.copy', 'copy', [10])
    const component = captureComponentSet(source, mask)
    const recipe = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE,
      components: [component]
    })

    component.frames[0].writeMask[10] = 0
    component.frames[0].indexPatch[10] = 9

    expectFramesEqual(composeCharacterRecipe(recipe), source)
  })
})

describe('palette tokens', () => {
  it('captures only explicitly named tokens and resolves them during composition', () => {
    const source = sourceFrames(() => 5)
    const tokenByIndex: Array<string | null> = Array.from({ length: 16 }, () => null)
    tokenByIndex[5] = 'garment-mid'
    const component = captureComponentSet(source, maskSet('part.token', 'torso', [40]), {
      tokenByPaletteIndex: tokenByIndex
    })
    const recipe = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE,
      components: [component],
      paletteTokens: { 'garment-mid': 5 }
    })

    expect(component.frames[0].tokenWrites).toEqual([{ offset: 40, token: 'garment-mid' }])
    expectFramesEqual(composeCharacterRecipe(recipe), source)

    const recolored: CharacterRecipeV1 = {
      ...recipe,
      paletteTokens: { 'garment-mid': 11 }
    }
    expect(
      composeCharacterRecipe(recolored).frames.every((frame) => frame.indices[40] === 11)
    ).toBe(true)

    const literal = applyPaletteTokens(component, { 'garment-mid': 11 })
    expect(literal.frames.every((frame) => frame.tokenWrites.length === 0)).toBe(true)
    expect(literal.frames.every((frame) => frame.indexPatch[40] === 11)).toBe(true)
  })

  it('rejects unresolved tokens and indices outside the 4bpp palette', () => {
    const source = sourceFrames(() => 5)
    const component = captureComponentSet(source, maskSet('part.token', 'torso', [40]), {
      tokenByPaletteIndex: [null, null, null, null, null, 'missing-token']
    })
    const recipe = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE,
      components: [],
      paletteTokens: {}
    })
    const invalid = { ...recipe, components: [component] }

    expect(validateCharacterRecipe(invalid).some((issue) => issue.code === 'palette-token')).toBe(
      true
    )
    expect(() => composeCharacterRecipe(invalid)).toThrow(/missing-token/u)
    expect(validatePaletteTokens({ accent: 16 })).toContainEqual(
      expect.objectContaining({ code: 'palette-index' })
    )

    const badLiteral = componentWithValue(source, 'part.bad-index', 'bad-index', 40, 5)
    badLiteral.frames[0].indexPatch[40] = 16
    expect(validateComponentSet(badLiteral)).toContainEqual(
      expect.objectContaining({ code: 'palette-index' })
    )
  })
})

describe('component compatibility', () => {
  it('reports body, slot, requirement and explicit incompatibility conflicts', () => {
    const source = sourceFrames(() => 4)
    const first = captureComponentSet(
      source,
      maskSet('part.first', 'torso', [10], {
        bodyArchetypes: ['different-body'],
        requires: ['part.required'],
        incompatible: ['part.second']
      })
    )
    const second = captureComponentSet(source, maskSet('part.second', 'torso', [11]))
    const base = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE
    })
    const issues = validateCharacterRecipe({ ...base, components: [first, second] })

    expect(new Set(issues.map((issue) => issue.code))).toEqual(
      expect.objectContaining(
        new Set([
          'body-incompatible',
          'occupied-slot',
          'missing-component',
          'incompatible-component'
        ])
      )
    )
  })

  it('rejects same-layer overlap but permits an explicit higher layer', () => {
    const source = sourceFrames(() => 3)
    const lower = componentWithValue(source, 'part.lower', 'base', 50, 3, { layer: 1 })
    const ambiguous = componentWithValue(source, 'part.ambiguous', 'overlay-a', 50, 3, {
      layer: 1
    })
    const upper = componentWithValue(source, 'part.upper', 'overlay-b', 50, 9, { layer: 2 })
    const base = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE
    })

    expect(
      validateCharacterRecipe({ ...base, components: [lower, ambiguous] }).some(
        (issue) => issue.code === 'ambiguous-layer'
      )
    ).toBe(true)

    const layered: CharacterRecipeV1 = { ...base, components: [upper, lower] }
    expect(validateCharacterRecipe(layered)).toEqual([])
    expect(composeCharacterRecipe(layered).frames.every((frame) => frame.indices[50] === 9)).toBe(
      true
    )
  })

  it('rejects malformed masks and unsupported recipe versions', () => {
    const source = sourceFrames(() => 2)
    const mask = maskSet('part.mask', 'mask', [10])
    mask.frames[0].writeMask[10] = 2
    expect(() => captureComponentSet(source, mask)).toThrow(/zero or one/u)

    const recipe = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE
    })
    const wrongVersion = { ...recipe, version: 2 } as unknown as CharacterRecipeV1
    expect(validateCharacterRecipe(wrongVersion)).toContainEqual(
      expect.objectContaining({ code: 'unsupported-version' })
    )
  })
})

describe('neutral starter component library', () => {
  it('partitions every visible source pixel without assigning automatic semantics', () => {
    const source = sourceFrames()
    const first = createStandardHumanStarterComponents(source)
    const second = createStandardHumanStarterComponents(source)

    expect(first.map((component) => component.id)).toEqual(
      STANDARD_HUMAN_STARTER_REGIONS.map((region) => region.id)
    )
    expect(first.map((component) => component.label)).toEqual([
      'Upper geometry region',
      'Middle geometry region',
      'Lower geometry region'
    ])
    first.forEach((component, componentIndex) => {
      component.frames.forEach((frame, frameIndex) => {
        expect(frame.writeMask).toEqual(second[componentIndex].frames[frameIndex].writeMask)
        expect(frame.indexPatch).toEqual(second[componentIndex].frames[frameIndex].indexPatch)
      })
    })

    for (let frameIndex = 0; frameIndex < source.frames.length; frameIndex += 1) {
      const claimed = new Uint8Array(PIXELS)
      for (const component of first) {
        const mask = component.frames[frameIndex].writeMask
        for (let offset = 0; offset < PIXELS; offset += 1) {
          expect(claimed[offset] + mask[offset]).toBeLessThanOrEqual(1)
          claimed[offset] |= mask[offset]
        }
      }
      for (let offset = 0; offset < PIXELS; offset += 1) {
        expect(claimed[offset]).toBe(source.frames[frameIndex].indices[offset] === 0 ? 0 : 1)
      }
    }

    const recipe = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE,
      components: first
    })
    expect(
      recipe.base.frames.frames.every((frame) => frame.indices.every((index) => index === 0))
    ).toBe(true)
    expectFramesEqual(composeCharacterRecipe(recipe), source)
  })

  it('swaps one geometric region across donors without resurrecting source pixels', () => {
    const source = sourceFrames((frame, x, y) =>
      x >= 4 && x <= 11 && y >= 10 && y <= 30 ? 2 + ((frame + y) % 3) : 0
    )
    const donor = sourceFrames((frame, x, y) =>
      x >= 5 && x <= 10 && y >= 10 && y <= 30 ? 9 + ((frame + y) % 3) : 0
    )
    const sourceComponents = createStandardHumanStarterComponents(source)
    const donorComponents = createStandardHumanStarterComponents(donor)
    const sourceMiddle = sourceComponents.find(
      (component) => component.id === 'starter.middle-region'
    )!
    const donorMiddle = donorComponents.find(
      (component) => component.id === 'starter.middle-region'
    )!
    const recipe = decomposeCharacterFrames(source, {
      bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE,
      components: sourceComponents
    })
    const swapped: CharacterRecipeV1 = {
      ...recipe,
      components: recipe.components.map((component) =>
        component.id === sourceMiddle.id ? donorMiddle : component
      )
    }

    expect(
      recipe.base.frames.frames.every((frame) => frame.indices.every((index) => index === 0))
    ).toBe(true)
    const composed = composeCharacterRecipe(swapped)
    for (let frameIndex = 0; frameIndex < composed.frames.length; frameIndex += 1) {
      const output = composed.frames[frameIndex].indices
      const original = source.frames[frameIndex].indices
      const replacement = donor.frames[frameIndex].indices
      for (let y = 0; y < STANDARD_HUMAN_RIG.height; y += 1) {
        for (let x = 0; x < STANDARD_HUMAN_RIG.width; x += 1) {
          const offset = y * STANDARD_HUMAN_RIG.width + x
          if (y >= 22 && y < 27) expect(output[offset]).toBe(replacement[offset])
          else expect(output[offset]).toBe(original[offset])
        }
      }
    }
  })
})
