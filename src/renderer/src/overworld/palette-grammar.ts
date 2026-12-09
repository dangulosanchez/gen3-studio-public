import { unpackBgr555 } from '@gen3/gba-graphics/color'

/**
 * The opt-in palette grammar used by ordinary Emerald overworld humans.
 *
 * These are semantic tokens, not universal claims about palette indices. A
 * component remains in raw mode until a human or a curated asset explicitly
 * selects this grammar (or supplies another complete role map).
 */
export const OVERWORLD_PALETTE_ROLES = [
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
] as const

export type OverworldPaletteRole = (typeof OVERWORLD_PALETTE_ROLES)[number]
export type ComponentPaletteMode = 'raw' | 'semantic'
export type PaletteMappingSource = 'none' | 'explicit' | 'stock-opt-in'

export const OVERWORLD_PALETTE_SIZE = 16
export const OVERWORLD_COMPONENT_FRAME_COUNT = 9
export const OVERWORLD_COMPONENT_PIXEL_COUNT = 16 * 32

export interface OverworldPaletteGrammar {
  readonly id: string
  readonly label: string
  /** False is deliberate: special NPCs and bespoke assets may use any layout. */
  readonly universal: false
  readonly paletteRoles: readonly OverworldPaletteRole[]
}

export const STOCK_OVERWORLD_PALETTE_GRAMMAR: OverworldPaletteGrammar = Object.freeze({
  id: 'emerald-stock-overworld-v1',
  label: 'Emerald ordinary-human palette grammar',
  universal: false,
  paletteRoles: Object.freeze([...OVERWORLD_PALETTE_ROLES])
})

/**
 * JSON-safe metadata intended to live beside one persisted component.
 * `sourcePaletteColors` is a BGR555 snapshot, not a live palette reference.
 */
export interface ComponentPaletteMetadata {
  readonly paletteMode: ComponentPaletteMode
  readonly paletteRoles: readonly (OverworldPaletteRole | null)[]
  readonly sourcePaletteTag: number | null
  readonly sourcePaletteColors: readonly number[] | null
  readonly grammarId: string | null
  readonly mappingSource: PaletteMappingSource
}

export interface PaletteMetadataSourceOptions {
  readonly sourcePaletteTag?: number | null
  readonly sourcePaletteColors?: readonly number[] | null
}

export interface SemanticPaletteMetadataOptions extends PaletteMetadataSourceOptions {
  readonly paletteRoles: readonly (OverworldPaletteRole | null)[]
  readonly grammarId?: string | null
  readonly mappingSource?: Exclude<PaletteMappingSource, 'none'>
}

export interface PaletteFrameUsage {
  readonly frameIndex: number
  /** Includes zero when this component explicitly owns transparent pixels. */
  readonly usedIndices: readonly number[]
  readonly opaqueIndices: readonly number[]
  readonly explicitTransparentWriteCount: number
  readonly unownedPixelCount: number
}

export interface PaletteIndexUsage {
  /** Union across all nine frames, sorted numerically. */
  readonly usedIndices: readonly number[]
  readonly opaqueIndices: readonly number[]
  readonly explicitTransparentWriteCount: number
  readonly unownedPixelCount: number
  readonly frames: readonly PaletteFrameUsage[]
  readonly pixelCountsByIndex: readonly number[]
}

export type PaletteRemapDiagnosticCode =
  | 'raw-mode'
  | 'invalid-metadata'
  | 'missing-role'
  | 'merged-roles'
  | 'role-conflict'
  | 'transparency'
  | 'opaque-swatches'
  | 'ramp-order'
  | 'low-contrast'
  | 'unclassified-index'

export interface PaletteRemapDiagnostic {
  readonly code: PaletteRemapDiagnosticCode
  readonly severity: 'error' | 'warning' | 'info'
  readonly message: string
  readonly side?: 'source' | 'target'
  readonly role?: OverworldPaletteRole
  readonly sourceIndices?: readonly number[]
  readonly targetIndices?: readonly number[]
  readonly frameIndices?: readonly number[]
}

export interface PaletteIndexRemap {
  readonly sourceIndex: number
  readonly targetIndex: number
  readonly role: OverworldPaletteRole | null
  readonly pixelCount: number
  readonly frameIndices: readonly number[]
}

export interface PaletteRemapPlan {
  readonly source: ComponentPaletteMetadata
  readonly target: ComponentPaletteMetadata
  readonly usage: PaletteIndexUsage
  /** A complete deterministic lookup table. Unused and raw indices remain identity mapped. */
  readonly indexMap: readonly number[]
  readonly remaps: readonly PaletteIndexRemap[]
  readonly diagnostics: readonly PaletteRemapDiagnostic[]
  readonly semantic: boolean
  readonly canApply: boolean
  /** True when every index actually used by the component stays at the same slot. */
  readonly noOp: boolean
  readonly changedPixelCount: number
}

export interface BuildPaletteRemapRequest {
  readonly layers: readonly (readonly number[])[]
  readonly source: ComponentPaletteMetadata
  readonly target: ComponentPaletteMetadata
}

export function createRawPaletteMetadata(
  options: PaletteMetadataSourceOptions = {}
): ComponentPaletteMetadata {
  return parseComponentPaletteMetadata({
    paletteMode: 'raw',
    paletteRoles: new Array<null>(OVERWORLD_PALETTE_SIZE).fill(null),
    sourcePaletteTag: options.sourcePaletteTag ?? null,
    sourcePaletteColors: options.sourcePaletteColors ?? null,
    grammarId: null,
    mappingSource: 'none'
  })
}

/** Creates a semantic map from human-curated role assignments. */
export function createSemanticPaletteMetadata(
  options: SemanticPaletteMetadataOptions
): ComponentPaletteMetadata {
  return parseComponentPaletteMetadata({
    paletteMode: 'semantic',
    paletteRoles: options.paletteRoles,
    sourcePaletteTag: options.sourcePaletteTag ?? null,
    sourcePaletteColors: options.sourcePaletteColors ?? null,
    grammarId: options.grammarId ?? null,
    mappingSource: options.mappingSource ?? 'explicit'
  })
}

/** Explicitly opts one palette snapshot into the common stock grammar. */
export function createStockSemanticPaletteMetadata(
  options: PaletteMetadataSourceOptions = {}
): ComponentPaletteMetadata {
  return createSemanticPaletteMetadata({
    ...options,
    paletteRoles: STOCK_OVERWORLD_PALETTE_GRAMMAR.paletteRoles,
    grammarId: STOCK_OVERWORLD_PALETTE_GRAMMAR.id,
    mappingSource: 'stock-opt-in'
  })
}

/**
 * Runtime boundary for recipe JSON. It returns a deep, plain-data copy and
 * rejects malformed metadata before it can silently relabel component pixels.
 */
export function parseComponentPaletteMetadata(value: unknown): ComponentPaletteMetadata {
  if (!isRecord(value)) throw new TypeError('Component palette metadata must be an object')

  const paletteMode = value.paletteMode
  const paletteRoles = value.paletteRoles
  const sourcePaletteTag = value.sourcePaletteTag
  const sourcePaletteColors = value.sourcePaletteColors
  const grammarId = value.grammarId
  const mappingSource = value.mappingSource

  if (paletteMode !== 'raw' && paletteMode !== 'semantic') {
    throw new TypeError('Component paletteMode must be raw or semantic')
  }
  if (!Array.isArray(paletteRoles) || paletteRoles.length !== OVERWORLD_PALETTE_SIZE) {
    throw new RangeError(
      `Component paletteRoles must contain exactly ${OVERWORLD_PALETTE_SIZE} slots`
    )
  }
  const roles = paletteRoles.map((role, index) => {
    if (role === null) return null
    if (!isOverworldPaletteRole(role)) {
      throw new TypeError(`Component paletteRoles[${index}] is not a known semantic role`)
    }
    return role
  })
  if (sourcePaletteTag !== null && !isPaletteTag(sourcePaletteTag)) {
    throw new RangeError('Component sourcePaletteTag must be null or an unsigned 16-bit tag')
  }
  const colors = parsePaletteColors(sourcePaletteColors)
  if (grammarId !== null && (typeof grammarId !== 'string' || grammarId.trim().length === 0)) {
    throw new TypeError('Component grammarId must be null or a non-empty string')
  }
  if (
    mappingSource !== 'none' &&
    mappingSource !== 'explicit' &&
    mappingSource !== 'stock-opt-in'
  ) {
    throw new TypeError('Component mappingSource is invalid')
  }

  if (paletteMode === 'raw') {
    if (roles.some((role) => role !== null)) {
      throw new Error('Raw palette metadata cannot claim semantic roles')
    }
    if (grammarId !== null || mappingSource !== 'none') {
      throw new Error('Raw palette metadata cannot claim a grammar or mapping source')
    }
  } else {
    if (mappingSource === 'none') {
      throw new Error('Semantic palette metadata needs an explicit mapping source')
    }
    if (roles[0] !== 'transparent') {
      throw new Error('Semantic palette index 0 must be the transparent role')
    }
    if (roles.slice(1).includes('transparent')) {
      throw new Error('The transparent role cannot be assigned to an opaque palette index')
    }
    if (mappingSource === 'stock-opt-in' && grammarId === null) {
      throw new Error('Stock opt-in metadata needs a grammarId')
    }
    const duplicate = firstDuplicateRole(roles)
    if (duplicate) throw new Error(`Semantic role ${duplicate.role} is assigned more than once`)
  }

  return {
    paletteMode,
    paletteRoles: roles,
    sourcePaletteTag,
    sourcePaletteColors: colors,
    grammarId,
    mappingSource
  }
}

/** Counts literal writes without collapsing explicit zero into unowned -1. */
export function analyzeComponentPaletteUsage(
  layers: readonly (readonly number[])[]
): PaletteIndexUsage {
  assertComponentLayers(layers)
  const all = new Set<number>()
  const pixelCountsByIndex = new Array<number>(OVERWORLD_PALETTE_SIZE).fill(0)
  let explicitTransparentWriteCount = 0
  let unownedPixelCount = 0

  const frames = layers.map((layer, frameIndex): PaletteFrameUsage => {
    const used = new Set<number>()
    let frameTransparentWrites = 0
    let frameUnowned = 0
    for (const value of layer) {
      if (value === -1) {
        frameUnowned += 1
        unownedPixelCount += 1
        continue
      }
      used.add(value)
      all.add(value)
      pixelCountsByIndex[value] += 1
      if (value === 0) {
        frameTransparentWrites += 1
        explicitTransparentWriteCount += 1
      }
    }
    const usedIndices = [...used].sort(numeric)
    return {
      frameIndex,
      usedIndices,
      opaqueIndices: usedIndices.filter((index) => index !== 0),
      explicitTransparentWriteCount: frameTransparentWrites,
      unownedPixelCount: frameUnowned
    }
  })

  const usedIndices = [...all].sort(numeric)
  return {
    usedIndices,
    opaqueIndices: usedIndices.filter((index) => index !== 0),
    explicitTransparentWriteCount,
    unownedPixelCount,
    frames,
    pixelCountsByIndex
  }
}

/** Builds a reviewable mapping; it never mutates or remaps the supplied layers. */
export function buildPaletteRemapPlan(request: BuildPaletteRemapRequest): PaletteRemapPlan {
  const usage = analyzeComponentPaletteUsage(request.layers)
  const source = cloneMetadataForPlan(request.source)
  const target = cloneMetadataForPlan(request.target)
  const diagnostics: PaletteRemapDiagnostic[] = [
    ...metadataDiagnostics(source, 'source'),
    ...metadataDiagnostics(target, 'target')
  ]
  const indexMap = Array.from({ length: OVERWORLD_PALETTE_SIZE }, (_, index) => index)
  const semantic = source.paletteMode === 'semantic' && target.paletteMode === 'semantic'

  if (source.paletteMode === 'raw') {
    diagnostics.push({
      code: 'raw-mode',
      severity: target.paletteMode === 'semantic' ? 'warning' : 'info',
      side: 'source',
      message:
        target.paletteMode === 'semantic'
          ? 'The donor is in raw mode; no semantic role is inferred from its pixel indices.'
          : 'Both palettes are raw, so donor indices are retained exactly.'
    })
    if (target.paletteMode === 'semantic') {
      for (const sourceIndex of usage.opaqueIndices) {
        diagnostics.push({
          code: 'unclassified-index',
          severity: 'error',
          side: 'source',
          sourceIndices: [sourceIndex],
          frameIndices: framesUsingIndex(usage, sourceIndex),
          message: `Used donor index ${sourceIndex} has no explicit semantic role; choose raw mode or classify it.`
        })
      }
    }
  } else if (target.paletteMode === 'raw') {
    diagnostics.push({
      code: 'raw-mode',
      severity: 'info',
      side: 'target',
      message: 'The target is in raw mode, so donor indices are intentionally retained exactly.'
    })
  } else {
    resolveSemanticIndexMap(usage, source, target, indexMap, diagnostics)
  }

  const remaps = usage.usedIndices.map((sourceIndex): PaletteIndexRemap => ({
    sourceIndex,
    targetIndex: indexMap[sourceIndex],
    role: source.paletteMode === 'semantic' ? source.paletteRoles[sourceIndex] : null,
    pixelCount: usage.pixelCountsByIndex[sourceIndex],
    frameIndices: framesUsingIndex(usage, sourceIndex)
  }))
  const changedPixelCount = remaps.reduce(
    (total, remap) => total + (remap.sourceIndex === remap.targetIndex ? 0 : remap.pixelCount),
    0
  )
  return {
    source,
    target,
    usage,
    indexMap,
    remaps,
    diagnostics,
    semantic,
    canApply: diagnostics.every((diagnostic) => diagnostic.severity !== 'error'),
    noOp: changedPixelCount === 0,
    changedPixelCount
  }
}

/** Applies one reviewed plan to an owned copy, preserving every -1 sentinel. */
export function applyPaletteRemapPlan(
  layers: readonly (readonly number[])[],
  plan: PaletteRemapPlan
): number[][] {
  assertComponentLayers(layers)
  if (!plan.canApply) {
    throw new Error('Palette remap has blocking diagnostics and cannot be applied')
  }
  assertIndexMap(plan.indexMap)
  return layers.map((layer) => layer.map((value) => (value === -1 ? -1 : plan.indexMap[value])))
}

/** Compact text suitable for a confirmation panel or exported audit note. */
export function formatPaletteRemapReport(plan: PaletteRemapPlan): string {
  const status = !plan.canApply
    ? 'Blocked'
    : plan.noOp
      ? 'No index changes'
      : `${plan.changedPixelCount} pixel writes remapped`
  const mode = plan.semantic ? 'semantic roles' : 'raw indices'
  const lines = [`${status} using ${mode}.`]
  for (const remap of plan.remaps) {
    if (remap.sourceIndex === remap.targetIndex) continue
    lines.push(
      `Index ${remap.sourceIndex} (${remap.role ?? 'raw'}) -> ${remap.targetIndex}: ${remap.pixelCount} writes in poses ${remap.frameIndices.join(', ')}.`
    )
  }
  for (const diagnostic of plan.diagnostics) {
    lines.push(`${diagnostic.severity.toUpperCase()}: ${diagnostic.message}`)
  }
  return lines.join('\n')
}

function resolveSemanticIndexMap(
  usage: PaletteIndexUsage,
  source: ComponentPaletteMetadata,
  target: ComponentPaletteMetadata,
  indexMap: number[],
  diagnostics: PaletteRemapDiagnostic[]
): void {
  const targetIndicesByRole = indicesByRole(target.paletteRoles)
  const resolvedTargetSources = new Map<number, number[]>()

  for (const sourceIndex of usage.usedIndices) {
    if (sourceIndex === 0) {
      indexMap[sourceIndex] = 0
      continue
    }
    const role = source.paletteRoles[sourceIndex]
    if (role === null) {
      diagnostics.push({
        code: 'unclassified-index',
        severity: 'error',
        side: 'source',
        sourceIndices: [sourceIndex],
        frameIndices: framesUsingIndex(usage, sourceIndex),
        message: `Used donor index ${sourceIndex} has no semantic role.`
      })
      continue
    }
    const targets = targetIndicesByRole.get(role) ?? []
    if (targets.length === 0) {
      diagnostics.push({
        code: 'missing-role',
        severity: 'error',
        side: 'target',
        role,
        sourceIndices: [sourceIndex],
        frameIndices: framesUsingIndex(usage, sourceIndex),
        message: `Target palette does not define the used donor role ${role}.`
      })
      continue
    }
    if (targets.length > 1) {
      diagnostics.push({
        code: 'role-conflict',
        severity: 'error',
        side: 'target',
        role,
        sourceIndices: [sourceIndex],
        targetIndices: targets,
        message: `Target role ${role} is ambiguous at indices ${targets.join(', ')}.`
      })
    }
    const targetIndex = targets[0]
    indexMap[sourceIndex] = targetIndex
    const sources = resolvedTargetSources.get(targetIndex) ?? []
    sources.push(sourceIndex)
    resolvedTargetSources.set(targetIndex, sources)
  }

  for (const [targetIndex, sourceIndices] of resolvedTargetSources) {
    if (sourceIndices.length < 2) continue
    diagnostics.push({
      code: 'merged-roles',
      severity: 'warning',
      role: source.paletteRoles[sourceIndices[0]] ?? undefined,
      sourceIndices,
      targetIndices: [targetIndex],
      message: `Donor indices ${sourceIndices.join(', ')} merge into target index ${targetIndex}; review lost shade distinctions.`
    })
  }
}

function metadataDiagnostics(
  metadata: ComponentPaletteMetadata,
  side: 'source' | 'target'
): PaletteRemapDiagnostic[] {
  const diagnostics: PaletteRemapDiagnostic[] = []
  const roles = metadata.paletteRoles
  if (roles.length !== OVERWORLD_PALETTE_SIZE) {
    diagnostics.push({
      code: 'invalid-metadata',
      severity: 'error',
      side,
      message: `${capitalize(side)} palette has ${roles.length} role slots; exactly 16 are required.`
    })
  }
  const opaqueAssignments = roles.filter((role) => role !== null && role !== 'transparent').length
  if (opaqueAssignments > OVERWORLD_PALETTE_SIZE - 1) {
    diagnostics.push({
      code: 'opaque-swatches',
      severity: 'error',
      side,
      message: `${capitalize(side)} metadata requests ${opaqueAssignments} opaque logical swatches; 4bpp permits at most 15.`
    })
  }

  if (metadata.paletteMode === 'raw') {
    if (roles.some((role) => role !== null)) {
      diagnostics.push({
        code: 'invalid-metadata',
        severity: 'error',
        side,
        message: `${capitalize(side)} raw metadata cannot claim semantic roles.`
      })
    }
    return diagnostics
  }

  if (roles[0] !== 'transparent') {
    diagnostics.push({
      code: 'transparency',
      severity: 'error',
      side,
      sourceIndices: side === 'source' ? [0] : undefined,
      targetIndices: side === 'target' ? [0] : undefined,
      message: `${capitalize(side)} semantic index 0 must be transparent on GBA OBJ graphics.`
    })
  }
  const misplacedTransparency = roles
    .map((role, index) => ({ role, index }))
    .filter(({ role, index }) => role === 'transparent' && index !== 0)
    .map(({ index }) => index)
  if (misplacedTransparency.length > 0) {
    diagnostics.push({
      code: 'transparency',
      severity: 'error',
      side,
      sourceIndices: side === 'source' ? misplacedTransparency : undefined,
      targetIndices: side === 'target' ? misplacedTransparency : undefined,
      message: `${capitalize(side)} assigns transparency to opaque index ${misplacedTransparency.join(', ')}.`
    })
  }

  for (const conflict of duplicateRoles(roles)) {
    diagnostics.push({
      code: 'role-conflict',
      severity: 'error',
      side,
      role: conflict.role,
      sourceIndices: side === 'source' ? conflict.indices : undefined,
      targetIndices: side === 'target' ? conflict.indices : undefined,
      message: `${capitalize(side)} role ${conflict.role} is assigned to indices ${conflict.indices.join(', ')}.`
    })
  }
  if (metadata.sourcePaletteColors) {
    diagnostics.push(...rampDiagnostics(metadata, side))
  }
  return diagnostics
}

const RAMP_ROLES: readonly (readonly OverworldPaletteRole[])[] = [
  ['skin-highlight', 'skin-light', 'skin-mid', 'skin-shadow'],
  ['material-a-light', 'material-a-mid', 'material-a-shadow'],
  ['material-b-light', 'material-b-mid', 'material-b-shadow'],
  ['material-c-light', 'material-c-mid', 'material-c-shadow']
]

function rampDiagnostics(
  metadata: ComponentPaletteMetadata,
  side: 'source' | 'target'
): PaletteRemapDiagnostic[] {
  const colors = metadata.sourcePaletteColors
  if (!colors || colors.length !== OVERWORLD_PALETTE_SIZE) return []
  const indices = indicesByRole(metadata.paletteRoles)
  const diagnostics: PaletteRemapDiagnostic[] = []

  for (const ramp of RAMP_ROLES) {
    for (let index = 0; index < ramp.length - 1; index += 1) {
      const lighterRole = ramp[index]
      const darkerRole = ramp[index + 1]
      const lighterIndex = indices.get(lighterRole)?.[0]
      const darkerIndex = indices.get(darkerRole)?.[0]
      if (lighterIndex === undefined || darkerIndex === undefined) continue
      const lighter = luminance(colors[lighterIndex])
      const darker = luminance(colors[darkerIndex])
      if (lighter <= darker) {
        diagnostics.push({
          code: 'ramp-order',
          severity: 'warning',
          side,
          role: lighterRole,
          targetIndices: side === 'target' ? [lighterIndex, darkerIndex] : undefined,
          sourceIndices: side === 'source' ? [lighterIndex, darkerIndex] : undefined,
          message: `${capitalize(side)} ${lighterRole} is not lighter than ${darkerRole}; inspect the ramp.`
        })
      }
      if (Math.abs(lighter - darker) < 1_000) {
        diagnostics.push({
          code: 'low-contrast',
          severity: 'warning',
          side,
          role: lighterRole,
          targetIndices: side === 'target' ? [lighterIndex, darkerIndex] : undefined,
          sourceIndices: side === 'source' ? [lighterIndex, darkerIndex] : undefined,
          message: `${capitalize(side)} ${lighterRole} and ${darkerRole} have less than one 5-bit luminance step of contrast.`
        })
      }
    }
  }
  return diagnostics
}

function cloneMetadataForPlan(metadata: ComponentPaletteMetadata): ComponentPaletteMetadata {
  return {
    paletteMode: metadata.paletteMode,
    paletteRoles: [...metadata.paletteRoles],
    sourcePaletteTag: metadata.sourcePaletteTag,
    sourcePaletteColors: metadata.sourcePaletteColors ? [...metadata.sourcePaletteColors] : null,
    grammarId: metadata.grammarId,
    mappingSource: metadata.mappingSource
  }
}

function parsePaletteColors(value: unknown): number[] | null {
  if (value === null) return null
  if (!Array.isArray(value) || value.length !== OVERWORLD_PALETTE_SIZE) {
    throw new RangeError(`Component sourcePaletteColors must be null or exactly 16 BGR555 values`)
  }
  return value.map((color, index) => {
    if (!Number.isInteger(color) || color < 0 || color > 0x7fff) {
      throw new RangeError(`Component sourcePaletteColors[${index}] is not BGR555`)
    }
    return color
  })
}

function assertComponentLayers(layers: readonly (readonly number[])[]): void {
  if (layers.length !== OVERWORLD_COMPONENT_FRAME_COUNT) {
    throw new RangeError(`A standard overworld component needs exactly 9 frames`)
  }
  for (let frameIndex = 0; frameIndex < layers.length; frameIndex += 1) {
    const layer = layers[frameIndex]
    if (layer.length !== OVERWORLD_COMPONENT_PIXEL_COUNT) {
      throw new RangeError(`Component frame ${frameIndex} needs exactly 512 pixels`)
    }
    for (let offset = 0; offset < layer.length; offset += 1) {
      const value = layer[offset]
      if (!Number.isInteger(value) || value < -1 || value >= OVERWORLD_PALETTE_SIZE) {
        throw new RangeError(
          `Component frame ${frameIndex} pixel ${offset} has invalid index ${value}`
        )
      }
    }
  }
}

function assertIndexMap(indexMap: readonly number[]): void {
  if (
    indexMap.length !== OVERWORLD_PALETTE_SIZE ||
    indexMap.some(
      (index) => !Number.isInteger(index) || index < 0 || index >= OVERWORLD_PALETTE_SIZE
    )
  ) {
    throw new RangeError('Palette remap indexMap must contain exactly 16 valid indices')
  }
}

function framesUsingIndex(usage: PaletteIndexUsage, index: number): number[] {
  return usage.frames
    .filter((frame) => frame.usedIndices.includes(index))
    .map((frame) => frame.frameIndex)
}

function indicesByRole(
  roles: readonly (OverworldPaletteRole | null)[]
): Map<OverworldPaletteRole, number[]> {
  const result = new Map<OverworldPaletteRole, number[]>()
  for (let index = 0; index < roles.length; index += 1) {
    const role = roles[index]
    if (role === null || !isOverworldPaletteRole(role)) continue
    const indices = result.get(role) ?? []
    indices.push(index)
    result.set(role, indices)
  }
  return result
}

function duplicateRoles(roles: readonly (OverworldPaletteRole | null)[]): Array<{
  role: OverworldPaletteRole
  indices: number[]
}> {
  return [...indicesByRole(roles)]
    .filter(([, indices]) => indices.length > 1)
    .map(([role, indices]) => ({ role, indices }))
}

function firstDuplicateRole(
  roles: readonly (OverworldPaletteRole | null)[]
): { role: OverworldPaletteRole; indices: number[] } | null {
  return duplicateRoles(roles)[0] ?? null
}

function luminance(color: number): number {
  const { red, green, blue } = unpackBgr555(color)
  return red * 299 + green * 587 + blue * 114
}

function isOverworldPaletteRole(value: unknown): value is OverworldPaletteRole {
  return typeof value === 'string' && (OVERWORLD_PALETTE_ROLES as readonly string[]).includes(value)
}

function isPaletteTag(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 0xffff
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numeric(left: number, right: number): number {
  return left - right
}

function capitalize(value: string): string {
  return value[0].toUpperCase() + value.slice(1)
}
