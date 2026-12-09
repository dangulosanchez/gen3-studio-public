/**
 * Pure indexed-pixel composition for the canonical Emerald overworld human.
 *
 * This module deliberately knows no character semantics. A mask means only
 * "this component owns these pixels"; it never guesses that an index is hair,
 * skin, clothing, or anything else. Semantic labels enter through curated
 * ComponentSets and explicit palette-token maps.
 */

export const STANDARD_HUMAN_FRAME_ROLES = [
  'face-south',
  'face-north',
  'face-west',
  'walk-south-a',
  'walk-south-b',
  'walk-north-a',
  'walk-north-b',
  'walk-west-a',
  'walk-west-b'
] as const

export type StandardHumanFrameRole = (typeof STANDARD_HUMAN_FRAME_ROLES)[number]
export type RigFrameRole = string

export interface RigFrameDefinition {
  readonly index: number
  readonly role: RigFrameRole
}

/** The structural contract shared by every component in one character. */
export interface RigDefinition {
  readonly id: string
  readonly width: number
  readonly height: number
  readonly paletteSize: number
  readonly transparentIndex: number
  readonly frames: readonly RigFrameDefinition[]
}

export const STANDARD_HUMAN_RIG: RigDefinition = Object.freeze({
  id: 'standard-human-16x32',
  width: 16,
  height: 32,
  paletteSize: 16,
  transparentIndex: 0,
  frames: Object.freeze(
    STANDARD_HUMAN_FRAME_ROLES.map((role, index) => Object.freeze({ index, role }))
  )
})

/** A row-major frame of palette indices, not packed GBA tile bytes. */
export interface IndexedCharacterFrame {
  readonly role: RigFrameRole
  readonly indices: Uint8Array
}

export interface IndexedFrameSet {
  readonly rigId: string
  readonly frames: readonly IndexedCharacterFrame[]
}

export interface PaletteTokenWrite {
  readonly offset: number
  readonly token: string
}

/**
 * One component's writes for one pose.
 *
 * `writeMask` and `indexPatch` both have one byte per row-major pixel. A mask
 * byte of one selects the corresponding index. A token write at that offset
 * replaces the literal index at composition time. Bytes under a zero mask are
 * ignored, but still validated so malformed component assets fail early.
 */
export interface ComponentFramePatch {
  readonly role: RigFrameRole
  readonly writeMask: Uint8Array
  readonly indexPatch: Uint8Array
  readonly tokenWrites: readonly PaletteTokenWrite[]
}

export interface ComponentCompatibility {
  /** A recipe must explicitly name one of these archetypes. */
  readonly bodyArchetypes: readonly string[]
  /** Overlapping occupied slots are mutually exclusive (e.g. a dress can own two). */
  readonly occupiesSlots: readonly string[]
  readonly requiresComponentIds: readonly string[]
  readonly incompatibleComponentIds: readonly string[]
}

/** One concrete, all-pose visual part. Higher layers paint over lower layers. */
export interface ComponentSet {
  readonly id: string
  readonly label: string
  readonly rigId: string
  readonly layer: number
  readonly compatibility: ComponentCompatibility
  readonly frames: readonly ComponentFramePatch[]
}

/** A reusable mask whose exact index writes can be captured from source frames. */
export interface ComponentMaskFrame {
  readonly role: RigFrameRole
  readonly writeMask: Uint8Array
}

export interface ComponentMaskSet {
  readonly id: string
  readonly label: string
  readonly rigId: string
  readonly layer: number
  readonly compatibility: ComponentCompatibility
  readonly frames: readonly ComponentMaskFrame[]
}

export type PaletteTokenMap = Readonly<Record<string, number>>

export interface CharacterBaseLayer {
  readonly kind: 'residual'
  readonly frames: IndexedFrameSet
}

/** Versioned recipe. All unclassified source pixels live in `base`. */
export interface CharacterRecipeV1 {
  readonly version: 1
  readonly rigId: string
  readonly bodyArchetype: string
  readonly paletteTokens: PaletteTokenMap
  readonly base: CharacterBaseLayer
  readonly components: readonly ComponentSet[]
}

export type CharacterValidationCode =
  | 'invalid-rig'
  | 'unsupported-version'
  | 'rig-mismatch'
  | 'frame-count'
  | 'frame-role'
  | 'frame-length'
  | 'palette-index'
  | 'palette-token'
  | 'mask-value'
  | 'duplicate-component'
  | 'invalid-component'
  | 'body-incompatible'
  | 'occupied-slot'
  | 'missing-component'
  | 'incompatible-component'
  | 'ambiguous-layer'
  | 'lossless-mismatch'

export interface CharacterValidationIssue {
  readonly code: CharacterValidationCode
  readonly path: string
  readonly message: string
}

export class CharacterValidationError extends Error {
  constructor(readonly issues: readonly CharacterValidationIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join('\n'))
    this.name = 'CharacterValidationError'
  }
}

export interface CaptureComponentOptions {
  /**
   * Optional explicit token name for each palette index. Null leaves an index
   * literal. No token is inferred from colour or location.
   */
  readonly tokenByPaletteIndex?: readonly (string | null | undefined)[]
}

export interface DecomposeCharacterOptions {
  readonly bodyArchetype: string
  readonly components?: readonly ComponentSet[]
  readonly paletteTokens?: PaletteTokenMap
}

/** Makes an owned copy and assigns the rig's canonical roles by frame index. */
export function createIndexedFrameSet(
  frames: readonly Uint8Array[],
  rig: RigDefinition = STANDARD_HUMAN_RIG
): IndexedFrameSet {
  const rigIssues = validateRigDefinition(rig)
  if (rigIssues.length > 0) throw new CharacterValidationError(rigIssues)
  const result: IndexedFrameSet = {
    rigId: rig.id,
    frames: frames.map((indices, index) => ({
      role: rig.frames[index]?.role ?? `frame-${index}`,
      indices: Uint8Array.from(indices)
    }))
  }
  const issues = validateIndexedFrameSet(result, rig, 'frames')
  if (issues.length > 0) throw new CharacterValidationError(issues)
  return result
}

/** Validates and clones a component so callers cannot mutate its input arrays later. */
export function createComponentSet(
  component: ComponentSet,
  rig: RigDefinition = STANDARD_HUMAN_RIG
): ComponentSet {
  const issues = validateComponentSet(component, rig)
  if (issues.length > 0) throw new CharacterValidationError(issues)
  return cloneComponent(component)
}

/**
 * Captures exact source indices under a human-approved mask.
 *
 * This is the lossless extraction primitive used by Part Lab. Supplying token
 * names is optional and explicit; source palette indices are otherwise kept as
 * literal writes.
 */
export function captureComponentSet(
  source: IndexedFrameSet,
  mask: ComponentMaskSet,
  options: CaptureComponentOptions = {},
  rig: RigDefinition = STANDARD_HUMAN_RIG
): ComponentSet {
  const issues = [
    ...validateIndexedFrameSet(source, rig, 'source'),
    ...validateComponentMaskSet(mask, rig, 'mask')
  ]
  const tokenNames = options.tokenByPaletteIndex ?? []
  for (let index = 0; index < tokenNames.length; index += 1) {
    const token = tokenNames[index]
    if (token !== null && token !== undefined && token.trim().length === 0) {
      issues.push({
        code: 'palette-token',
        path: `options.tokenByPaletteIndex[${index}]`,
        message: 'Palette token names must not be empty'
      })
    }
  }
  if (issues.length > 0) throw new CharacterValidationError(issues)

  const sourceByRole = framesByRole(source.frames)
  return createComponentSet(
    {
      id: mask.id,
      label: mask.label,
      rigId: mask.rigId,
      layer: mask.layer,
      compatibility: cloneCompatibility(mask.compatibility),
      frames: rig.frames.map(({ role }) => {
        const sourceFrame = sourceByRole.get(role)!
        const maskFrame = mask.frames.find((frame) => frame.role === role)!
        const indexPatch = new Uint8Array(rig.width * rig.height)
        const tokenWrites: PaletteTokenWrite[] = []

        for (let offset = 0; offset < indexPatch.length; offset += 1) {
          if (maskFrame.writeMask[offset] !== 1) continue
          const index = sourceFrame.indices[offset]
          indexPatch[offset] = index
          const token = tokenNames[index]
          if (token !== null && token !== undefined) tokenWrites.push({ offset, token })
        }

        return {
          role,
          writeMask: Uint8Array.from(maskFrame.writeMask),
          indexPatch,
          tokenWrites
        }
      })
    },
    rig
  )
}

/** Resolves every explicit token to a literal index and returns a token-free copy. */
export function applyPaletteTokens(
  component: ComponentSet,
  paletteTokens: PaletteTokenMap,
  rig: RigDefinition = STANDARD_HUMAN_RIG
): ComponentSet {
  const issues = [
    ...validatePaletteTokens(paletteTokens, rig, 'paletteTokens'),
    ...validateComponentSet(component, rig, paletteTokens)
  ]
  if (issues.length > 0) throw new CharacterValidationError(issues)

  return createComponentSet(
    {
      ...component,
      compatibility: cloneCompatibility(component.compatibility),
      frames: component.frames.map((frame) => {
        const indexPatch = Uint8Array.from(frame.indexPatch)
        for (const write of frame.tokenWrites) indexPatch[write.offset] = paletteTokens[write.token]
        return {
          role: frame.role,
          writeMask: Uint8Array.from(frame.writeMask),
          indexPatch,
          tokenWrites: []
        }
      })
    },
    rig
  )
}

/** Composes a validated recipe into owned, row-major indexed frames. */
export function composeCharacterRecipe(
  recipe: CharacterRecipeV1,
  rig: RigDefinition = STANDARD_HUMAN_RIG
): IndexedFrameSet {
  const issues = validateCharacterRecipe(recipe, rig)
  if (issues.length > 0) throw new CharacterValidationError(issues)

  const baseByRole = framesByRole(recipe.base.frames.frames)
  const output: IndexedFrameSet = {
    rigId: rig.id,
    frames: rig.frames.map(({ role }) => ({
      role,
      indices: Uint8Array.from(baseByRole.get(role)!.indices)
    }))
  }
  const outputByRole = framesByRole(output.frames)
  const ordered = [...recipe.components].sort((left, right) => left.layer - right.layer)

  for (const component of ordered) {
    for (const patch of component.frames) {
      const destination = outputByRole.get(patch.role)!.indices
      const tokenByOffset = new Map(patch.tokenWrites.map((write) => [write.offset, write.token]))
      for (let offset = 0; offset < destination.length; offset += 1) {
        if (patch.writeMask[offset] !== 1) continue
        const token = tokenByOffset.get(offset)
        destination[offset] =
          token === undefined ? patch.indexPatch[offset] : recipe.paletteTokens[token]
      }
    }
  }

  return output
}

/**
 * Produces a residual-plus-components recipe and proves it recomposes exactly.
 *
 * All pixels claimed by any component are cleared to the rig's transparent
 * index in the residual layer. The selected components must therefore recreate
 * every claimed source pixel; a mismatching curated part is rejected instead
 * of silently damaging the imported character.
 */
export function decomposeCharacterFrames(
  source: IndexedFrameSet,
  options: DecomposeCharacterOptions,
  rig: RigDefinition = STANDARD_HUMAN_RIG
): CharacterRecipeV1 {
  const sourceIssues = validateIndexedFrameSet(source, rig, 'source')
  if (sourceIssues.length > 0) throw new CharacterValidationError(sourceIssues)

  const selected = options.components ?? []
  const componentIssues = selected.flatMap((component, index) =>
    validateComponentSet(component, rig, options.paletteTokens, `components[${index}]`)
  )
  if (componentIssues.length > 0) throw new CharacterValidationError(componentIssues)
  const components = selected.map(cloneComponent)
  const residual: IndexedFrameSet = cloneFrameSet(source)
  const residualByRole = framesByRole(residual.frames)
  for (const component of components) {
    for (const patch of component.frames) {
      const frame = residualByRole.get(patch.role)
      if (!frame) continue
      for (let offset = 0; offset < frame.indices.length; offset += 1) {
        if (patch.writeMask[offset] === 1) frame.indices[offset] = rig.transparentIndex
      }
    }
  }

  const recipe: CharacterRecipeV1 = {
    version: 1,
    rigId: rig.id,
    bodyArchetype: options.bodyArchetype,
    paletteTokens: { ...(options.paletteTokens ?? {}) },
    base: { kind: 'residual', frames: residual },
    components
  }
  const issues = validateCharacterRecipe(recipe, rig)
  if (issues.length > 0) throw new CharacterValidationError(issues)

  const recomposed = composeCharacterRecipe(recipe, rig)
  const mismatch = firstFrameMismatch(source, recomposed, rig)
  if (mismatch) {
    throw new CharacterValidationError([
      {
        code: 'lossless-mismatch',
        path: `frames.${mismatch.role}.indices[${mismatch.offset}]`,
        message: `Decomposition would change palette index ${mismatch.expected} to ${mismatch.actual}`
      }
    ])
  }

  return recipe
}

/** Full recipe validation; returns every structural and compatibility issue found. */
export function validateCharacterRecipe(
  recipe: CharacterRecipeV1,
  rig: RigDefinition = STANDARD_HUMAN_RIG
): CharacterValidationIssue[] {
  const issues = validateRigDefinition(rig)
  const runtimeRecipe = recipe as CharacterRecipeV1 & { readonly version?: unknown }
  if (runtimeRecipe.version !== 1) {
    issues.push({
      code: 'unsupported-version',
      path: 'version',
      message: `Character recipe version ${String(runtimeRecipe.version)} is not supported`
    })
  }
  if (recipe.rigId !== rig.id) {
    issues.push({
      code: 'rig-mismatch',
      path: 'rigId',
      message: `Recipe uses ${recipe.rigId}; expected ${rig.id}`
    })
  }
  if (typeof recipe.bodyArchetype !== 'string' || recipe.bodyArchetype.trim().length === 0) {
    issues.push({
      code: 'invalid-component',
      path: 'bodyArchetype',
      message: 'A recipe needs an explicit body archetype'
    })
  }
  issues.push(...validatePaletteTokens(recipe.paletteTokens, rig, 'paletteTokens'))
  if (recipe.base?.kind !== 'residual') {
    issues.push({
      code: 'invalid-component',
      path: 'base.kind',
      message: 'Recipe base must be an unclassified residual layer'
    })
  } else {
    issues.push(...validateIndexedFrameSet(recipe.base.frames, rig, 'base.frames'))
  }

  const ids = new Map<string, number>()
  for (let index = 0; index < recipe.components.length; index += 1) {
    const component = recipe.components[index]
    const path = `components[${index}]`
    issues.push(...validateComponentSet(component, rig, recipe.paletteTokens, path))
    const first = ids.get(component.id)
    if (first !== undefined) {
      issues.push({
        code: 'duplicate-component',
        path: `${path}.id`,
        message: `Component id ${component.id} is already selected at components[${first}]`
      })
    } else {
      ids.set(component.id, index)
    }
    if (!component.compatibility.bodyArchetypes.includes(recipe.bodyArchetype)) {
      issues.push({
        code: 'body-incompatible',
        path: `${path}.compatibility.bodyArchetypes`,
        message: `${component.id} does not support body archetype ${recipe.bodyArchetype}`
      })
    }
  }

  const selectedIds = new Set(recipe.components.map((component) => component.id))
  const slotOwners = new Map<string, string>()
  for (let index = 0; index < recipe.components.length; index += 1) {
    const component = recipe.components[index]
    for (const slot of component.compatibility.occupiesSlots) {
      const owner = slotOwners.get(slot)
      if (owner !== undefined && owner !== component.id) {
        issues.push({
          code: 'occupied-slot',
          path: `components[${index}].compatibility.occupiesSlots`,
          message: `${component.id} and ${owner} both occupy ${slot}`
        })
      } else {
        slotOwners.set(slot, component.id)
      }
    }
    for (const required of component.compatibility.requiresComponentIds) {
      if (!selectedIds.has(required)) {
        issues.push({
          code: 'missing-component',
          path: `components[${index}].compatibility.requiresComponentIds`,
          message: `${component.id} requires ${required}`
        })
      }
    }
    for (const incompatible of component.compatibility.incompatibleComponentIds) {
      if (selectedIds.has(incompatible)) {
        issues.push({
          code: 'incompatible-component',
          path: `components[${index}].compatibility.incompatibleComponentIds`,
          message: `${component.id} cannot be combined with ${incompatible}`
        })
      }
    }
  }

  for (let left = 0; left < recipe.components.length; left += 1) {
    for (let right = left + 1; right < recipe.components.length; right += 1) {
      const first = recipe.components[left]
      const second = recipe.components[right]
      if (first.layer !== second.layer) continue
      const overlap = firstPatchOverlap(first, second, rig)
      if (!overlap) continue
      issues.push({
        code: 'ambiguous-layer',
        path: `components[${right}].frames`,
        message: `${first.id} and ${second.id} both write ${overlap.role} pixel ${overlap.offset} on layer ${first.layer}`
      })
    }
  }

  return issues
}

export function validateComponentSet(
  component: ComponentSet,
  rig: RigDefinition = STANDARD_HUMAN_RIG,
  paletteTokens?: PaletteTokenMap,
  path = 'component'
): CharacterValidationIssue[] {
  const issues: CharacterValidationIssue[] = []
  if (typeof component.id !== 'string' || component.id.trim().length === 0) {
    issues.push({ code: 'invalid-component', path: `${path}.id`, message: 'Component id is empty' })
  }
  if (typeof component.label !== 'string' || component.label.trim().length === 0) {
    issues.push({
      code: 'invalid-component',
      path: `${path}.label`,
      message: 'Component label is empty'
    })
  }
  if (component.rigId !== rig.id) {
    issues.push({
      code: 'rig-mismatch',
      path: `${path}.rigId`,
      message: `Component uses ${component.rigId}; expected ${rig.id}`
    })
  }
  if (!Number.isSafeInteger(component.layer)) {
    issues.push({
      code: 'invalid-component',
      path: `${path}.layer`,
      message: 'Component layer must be an integer'
    })
  }
  issues.push(...validateCompatibility(component.compatibility, `${path}.compatibility`))
  issues.push(...validateComponentFrames(component.frames, rig, paletteTokens, `${path}.frames`))
  return issues
}

export function validatePaletteTokens(
  paletteTokens: PaletteTokenMap,
  rig: RigDefinition = STANDARD_HUMAN_RIG,
  path = 'paletteTokens'
): CharacterValidationIssue[] {
  const issues: CharacterValidationIssue[] = []
  if (!paletteTokens || typeof paletteTokens !== 'object' || Array.isArray(paletteTokens)) {
    return [{ code: 'palette-token', path, message: 'Palette tokens must be an object map' }]
  }
  for (const [token, index] of Object.entries(paletteTokens)) {
    if (token.trim().length === 0) {
      issues.push({ code: 'palette-token', path, message: 'Palette token names must not be empty' })
    }
    if (!Number.isInteger(index) || index < 0 || index >= rig.paletteSize) {
      issues.push({
        code: 'palette-index',
        path: `${path}.${token}`,
        message: `Palette index ${index} is outside 0-${rig.paletteSize - 1}`
      })
    }
  }
  return issues
}

export function validateRigDefinition(rig: RigDefinition): CharacterValidationIssue[] {
  const issues: CharacterValidationIssue[] = []
  if (typeof rig.id !== 'string' || rig.id.trim().length === 0) {
    issues.push({ code: 'invalid-rig', path: 'rig.id', message: 'Rig id is empty' })
  }
  if (!Number.isInteger(rig.width) || rig.width <= 0) {
    issues.push({ code: 'invalid-rig', path: 'rig.width', message: 'Rig width must be positive' })
  }
  if (!Number.isInteger(rig.height) || rig.height <= 0) {
    issues.push({ code: 'invalid-rig', path: 'rig.height', message: 'Rig height must be positive' })
  }
  if (!Number.isInteger(rig.paletteSize) || rig.paletteSize <= 0 || rig.paletteSize > 256) {
    issues.push({
      code: 'invalid-rig',
      path: 'rig.paletteSize',
      message: 'Rig palette size must be between 1 and 256'
    })
  }
  if (
    !Number.isInteger(rig.transparentIndex) ||
    rig.transparentIndex < 0 ||
    rig.transparentIndex >= rig.paletteSize
  ) {
    issues.push({
      code: 'invalid-rig',
      path: 'rig.transparentIndex',
      message: 'Transparent index is outside the rig palette'
    })
  }
  if (!Array.isArray(rig.frames) || rig.frames.length === 0) {
    issues.push({
      code: 'invalid-rig',
      path: 'rig.frames',
      message: 'Rig needs at least one frame'
    })
    return issues
  }
  const roles = new Set<string>()
  for (let index = 0; index < rig.frames.length; index += 1) {
    const frame = rig.frames[index]
    if (frame.index !== index) {
      issues.push({
        code: 'invalid-rig',
        path: `rig.frames[${index}].index`,
        message: `Rig frame indices must be contiguous; expected ${index}`
      })
    }
    if (typeof frame.role !== 'string' || frame.role.trim().length === 0 || roles.has(frame.role)) {
      issues.push({
        code: 'invalid-rig',
        path: `rig.frames[${index}].role`,
        message: `Rig frame role ${String(frame.role)} is empty or duplicated`
      })
    }
    roles.add(frame.role)
  }
  return issues
}

/**
 * Neutral, code-owned starter regions for manual Part Lab classification.
 *
 * These are geometry bands, not claims about hair, shirts, or pants. Masks are
 * intersected with non-transparent source pixels when instantiated.
 */
export const STANDARD_HUMAN_BODY_ARCHETYPE = 'standard-16x32'

export interface StandardHumanStarterRegion {
  readonly id: string
  readonly label: string
  readonly fromY: number
  readonly toY: number
  readonly slot: string
}

export const STANDARD_HUMAN_STARTER_REGIONS: readonly StandardHumanStarterRegion[] = Object.freeze([
  Object.freeze({
    id: 'starter.upper-region',
    label: 'Upper geometry region',
    fromY: 0,
    toY: 22,
    slot: 'starter-upper-region'
  }),
  Object.freeze({
    id: 'starter.middle-region',
    label: 'Middle geometry region',
    fromY: 22,
    toY: 27,
    slot: 'starter-middle-region'
  }),
  Object.freeze({
    id: 'starter.lower-region',
    label: 'Lower geometry region',
    fromY: 27,
    toY: 32,
    slot: 'starter-lower-region'
  })
])

/** Builds three deterministic, exact components from the neutral starter regions. */
export function createStandardHumanStarterComponents(
  source: IndexedFrameSet,
  bodyArchetype = STANDARD_HUMAN_BODY_ARCHETYPE
): readonly ComponentSet[] {
  const issues = validateIndexedFrameSet(source, STANDARD_HUMAN_RIG, 'source')
  if (issues.length > 0) throw new CharacterValidationError(issues)
  const sourceByRole = framesByRole(source.frames)

  return STANDARD_HUMAN_STARTER_REGIONS.map((region) => {
    const mask: ComponentMaskSet = {
      id: region.id,
      label: region.label,
      rigId: STANDARD_HUMAN_RIG.id,
      layer: 0,
      compatibility: {
        bodyArchetypes: [bodyArchetype],
        occupiesSlots: [region.slot],
        requiresComponentIds: [],
        incompatibleComponentIds: []
      },
      frames: STANDARD_HUMAN_RIG.frames.map(({ role }) => {
        const writeMask = new Uint8Array(STANDARD_HUMAN_RIG.width * STANDARD_HUMAN_RIG.height)
        const frame = sourceByRole.get(role)!
        for (let y = region.fromY; y < region.toY; y += 1) {
          for (let x = 0; x < STANDARD_HUMAN_RIG.width; x += 1) {
            const offset = y * STANDARD_HUMAN_RIG.width + x
            if (frame.indices[offset] !== STANDARD_HUMAN_RIG.transparentIndex) {
              writeMask[offset] = 1
            }
          }
        }
        return { role, writeMask }
      })
    }
    return captureComponentSet(source, mask, {}, STANDARD_HUMAN_RIG)
  })
}

function validateIndexedFrameSet(
  frameSet: IndexedFrameSet,
  rig: RigDefinition,
  path: string
): CharacterValidationIssue[] {
  const issues: CharacterValidationIssue[] = []
  if (!frameSet || frameSet.rigId !== rig.id) {
    issues.push({
      code: 'rig-mismatch',
      path: `${path}.rigId`,
      message: `Frame set uses ${String(frameSet?.rigId)}; expected ${rig.id}`
    })
  }
  const frames = frameSet?.frames
  if (!Array.isArray(frames) || frames.length !== rig.frames.length) {
    issues.push({
      code: 'frame-count',
      path: `${path}.frames`,
      message: `Rig ${rig.id} requires ${rig.frames.length} frames`
    })
    if (!Array.isArray(frames)) return issues
  }
  const expectedRoles = new Set(rig.frames.map((frame) => frame.role))
  const seen = new Set<string>()
  const pixelCount = rig.width * rig.height
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index]
    if (!expectedRoles.has(frame.role) || seen.has(frame.role)) {
      issues.push({
        code: 'frame-role',
        path: `${path}.frames[${index}].role`,
        message: `Frame role ${frame.role} is unknown or duplicated`
      })
    }
    seen.add(frame.role)
    if (!(frame.indices instanceof Uint8Array) || frame.indices.length !== pixelCount) {
      issues.push({
        code: 'frame-length',
        path: `${path}.frames[${index}].indices`,
        message: `Frame needs exactly ${pixelCount} row-major indices`
      })
      continue
    }
    const invalid = frame.indices.findIndex((value) => value >= rig.paletteSize)
    if (invalid >= 0) {
      issues.push({
        code: 'palette-index',
        path: `${path}.frames[${index}].indices[${invalid}]`,
        message: `Palette index ${frame.indices[invalid]} is outside 0-${rig.paletteSize - 1}`
      })
    }
  }
  return issues
}

function validateComponentMaskSet(
  mask: ComponentMaskSet,
  rig: RigDefinition,
  path: string
): CharacterValidationIssue[] {
  const issues: CharacterValidationIssue[] = []
  if (mask.rigId !== rig.id) {
    issues.push({
      code: 'rig-mismatch',
      path: `${path}.rigId`,
      message: `Mask uses ${mask.rigId}; expected ${rig.id}`
    })
  }
  if (typeof mask.id !== 'string' || mask.id.trim().length === 0) {
    issues.push({ code: 'invalid-component', path: `${path}.id`, message: 'Mask id is empty' })
  }
  if (typeof mask.label !== 'string' || mask.label.trim().length === 0) {
    issues.push({
      code: 'invalid-component',
      path: `${path}.label`,
      message: 'Mask label is empty'
    })
  }
  if (!Number.isSafeInteger(mask.layer)) {
    issues.push({
      code: 'invalid-component',
      path: `${path}.layer`,
      message: 'Mask layer must be an integer'
    })
  }
  issues.push(...validateCompatibility(mask.compatibility, `${path}.compatibility`))
  issues.push(...validateMaskFrames(mask.frames, rig, `${path}.frames`))
  return issues
}

function validateCompatibility(
  compatibility: ComponentCompatibility,
  path: string
): CharacterValidationIssue[] {
  const issues: CharacterValidationIssue[] = []
  if (!compatibility || !Array.isArray(compatibility.bodyArchetypes)) {
    return [
      {
        code: 'invalid-component',
        path,
        message: 'Component compatibility metadata is missing'
      }
    ]
  }
  for (const [field, values] of Object.entries(compatibility) as Array<
    [keyof ComponentCompatibility, readonly string[]]
  >) {
    if (!Array.isArray(values)) {
      issues.push({
        code: 'invalid-component',
        path: `${path}.${field}`,
        message: 'Compatibility lists must be arrays'
      })
      continue
    }
    const seen = new Set<string>()
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index]
      if (typeof value !== 'string' || value.trim().length === 0 || seen.has(value)) {
        issues.push({
          code: 'invalid-component',
          path: `${path}.${field}[${index}]`,
          message: 'Compatibility ids must be non-empty and unique'
        })
      }
      seen.add(value)
    }
  }
  if (compatibility.bodyArchetypes.length === 0) {
    issues.push({
      code: 'invalid-component',
      path: `${path}.bodyArchetypes`,
      message: 'Component must explicitly support at least one body archetype'
    })
  }
  if (compatibility.occupiesSlots.length === 0) {
    issues.push({
      code: 'invalid-component',
      path: `${path}.occupiesSlots`,
      message: 'Component must explicitly occupy at least one slot'
    })
  }
  return issues
}

function validateMaskFrames(
  frames: readonly ComponentMaskFrame[],
  rig: RigDefinition,
  path: string
): CharacterValidationIssue[] {
  const issues: CharacterValidationIssue[] = []
  if (!Array.isArray(frames) || frames.length !== rig.frames.length) {
    issues.push({
      code: 'frame-count',
      path,
      message: `Component mask needs ${rig.frames.length} pose masks`
    })
    if (!Array.isArray(frames)) return issues
  }
  const expectedRoles = new Set(rig.frames.map((frame) => frame.role))
  const seen = new Set<string>()
  const pixelCount = rig.width * rig.height
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index]
    if (!expectedRoles.has(frame.role) || seen.has(frame.role)) {
      issues.push({
        code: 'frame-role',
        path: `${path}[${index}].role`,
        message: `Mask role ${frame.role} is unknown or duplicated`
      })
    }
    seen.add(frame.role)
    issues.push(...validateWriteMask(frame.writeMask, pixelCount, `${path}[${index}].writeMask`))
  }
  return issues
}

function validateComponentFrames(
  frames: readonly ComponentFramePatch[],
  rig: RigDefinition,
  paletteTokens: PaletteTokenMap | undefined,
  path: string
): CharacterValidationIssue[] {
  const issues: CharacterValidationIssue[] = []
  if (!Array.isArray(frames) || frames.length !== rig.frames.length) {
    issues.push({
      code: 'frame-count',
      path,
      message: `Component needs ${rig.frames.length} pose patches`
    })
    if (!Array.isArray(frames)) return issues
  }
  const expectedRoles = new Set(rig.frames.map((frame) => frame.role))
  const seen = new Set<string>()
  const pixelCount = rig.width * rig.height
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index]
    const framePath = `${path}[${index}]`
    if (!expectedRoles.has(frame.role) || seen.has(frame.role)) {
      issues.push({
        code: 'frame-role',
        path: `${framePath}.role`,
        message: `Component role ${frame.role} is unknown or duplicated`
      })
    }
    seen.add(frame.role)
    issues.push(...validateWriteMask(frame.writeMask, pixelCount, `${framePath}.writeMask`))
    if (!(frame.indexPatch instanceof Uint8Array) || frame.indexPatch.length !== pixelCount) {
      issues.push({
        code: 'frame-length',
        path: `${framePath}.indexPatch`,
        message: `Index patch needs exactly ${pixelCount} bytes`
      })
    } else {
      const invalid = frame.indexPatch.findIndex((value) => value >= rig.paletteSize)
      if (invalid >= 0) {
        issues.push({
          code: 'palette-index',
          path: `${framePath}.indexPatch[${invalid}]`,
          message: `Palette index ${frame.indexPatch[invalid]} is outside 0-${rig.paletteSize - 1}`
        })
      }
    }
    if (!Array.isArray(frame.tokenWrites)) {
      issues.push({
        code: 'palette-token',
        path: `${framePath}.tokenWrites`,
        message: 'Token writes must be an array'
      })
      continue
    }
    const tokenOffsets = new Set<number>()
    for (let tokenIndex = 0; tokenIndex < frame.tokenWrites.length; tokenIndex += 1) {
      const write = frame.tokenWrites[tokenIndex]
      const writePath = `${framePath}.tokenWrites[${tokenIndex}]`
      if (
        !Number.isSafeInteger(write.offset) ||
        write.offset < 0 ||
        write.offset >= pixelCount ||
        tokenOffsets.has(write.offset)
      ) {
        issues.push({
          code: 'palette-token',
          path: `${writePath}.offset`,
          message: `Token offset ${write.offset} is out of range or duplicated`
        })
      } else if (frame.writeMask instanceof Uint8Array && frame.writeMask[write.offset] !== 1) {
        issues.push({
          code: 'palette-token',
          path: `${writePath}.offset`,
          message: 'Token writes must target a masked pixel'
        })
      }
      tokenOffsets.add(write.offset)
      if (typeof write.token !== 'string' || write.token.trim().length === 0) {
        issues.push({
          code: 'palette-token',
          path: `${writePath}.token`,
          message: 'Palette token name is empty'
        })
      } else if (paletteTokens !== undefined && !hasOwn(paletteTokens, write.token)) {
        issues.push({
          code: 'palette-token',
          path: `${writePath}.token`,
          message: `Palette token ${write.token} is not defined by the recipe`
        })
      }
    }
  }
  return issues
}

function validateWriteMask(
  mask: Uint8Array,
  pixelCount: number,
  path: string
): CharacterValidationIssue[] {
  if (!(mask instanceof Uint8Array) || mask.length !== pixelCount) {
    return [
      {
        code: 'frame-length',
        path,
        message: `Write mask needs exactly ${pixelCount} bytes`
      }
    ]
  }
  const invalid = mask.findIndex((value) => value !== 0 && value !== 1)
  return invalid < 0
    ? []
    : [
        {
          code: 'mask-value',
          path: `${path}[${invalid}]`,
          message: `Write mask values must be zero or one; found ${mask[invalid]}`
        }
      ]
}

function firstPatchOverlap(
  left: ComponentSet,
  right: ComponentSet,
  rig: RigDefinition
): { role: string; offset: number } | null {
  for (const { role } of rig.frames) {
    const leftFrame = left.frames.find((frame) => frame.role === role)
    const rightFrame = right.frames.find((frame) => frame.role === role)
    if (!leftFrame || !rightFrame) continue
    const length = Math.min(leftFrame.writeMask.length, rightFrame.writeMask.length)
    for (let offset = 0; offset < length; offset += 1) {
      if (leftFrame.writeMask[offset] === 1 && rightFrame.writeMask[offset] === 1) {
        return { role, offset }
      }
    }
  }
  return null
}

function firstFrameMismatch(
  expected: IndexedFrameSet,
  actual: IndexedFrameSet,
  rig: RigDefinition
): { role: string; offset: number; expected: number; actual: number } | null {
  const expectedByRole = framesByRole(expected.frames)
  const actualByRole = framesByRole(actual.frames)
  for (const { role } of rig.frames) {
    const left = expectedByRole.get(role)!.indices
    const right = actualByRole.get(role)!.indices
    for (let offset = 0; offset < left.length; offset += 1) {
      if (left[offset] !== right[offset]) {
        return { role, offset, expected: left[offset], actual: right[offset] }
      }
    }
  }
  return null
}

function cloneFrameSet(frameSet: IndexedFrameSet): IndexedFrameSet {
  return {
    rigId: frameSet.rigId,
    frames: frameSet.frames.map((frame) => ({
      role: frame.role,
      indices: Uint8Array.from(frame.indices)
    }))
  }
}

function cloneComponent(component: ComponentSet): ComponentSet {
  return {
    id: component.id,
    label: component.label,
    rigId: component.rigId,
    layer: component.layer,
    compatibility: cloneCompatibility(component.compatibility),
    frames: component.frames.map((frame) => ({
      role: frame.role,
      writeMask: Uint8Array.from(frame.writeMask),
      indexPatch: Uint8Array.from(frame.indexPatch),
      tokenWrites: frame.tokenWrites.map((write) => ({ ...write }))
    }))
  }
}

function cloneCompatibility(compatibility: ComponentCompatibility): ComponentCompatibility {
  return {
    bodyArchetypes: [...compatibility.bodyArchetypes],
    occupiesSlots: [...compatibility.occupiesSlots],
    requiresComponentIds: [...compatibility.requiresComponentIds],
    incompatibleComponentIds: [...compatibility.incompatibleComponentIds]
  }
}

function framesByRole<T extends { readonly role: string }>(frames: readonly T[]): Map<string, T> {
  return new Map(frames.map((frame) => [frame.role, frame]))
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}
