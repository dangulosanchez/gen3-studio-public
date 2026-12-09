import type { OverworldComponentSelection, OverworldCharacterRecipe } from '@gen3/contracts'
import { parseComponentPaletteMetadata, type ComponentPaletteMetadata } from './palette-grammar'

export const CREATOR_FRAME_COUNT = 9
export const CREATOR_FRAME_WIDTH = 16
export const CREATOR_FRAME_HEIGHT = 32
export const CREATOR_PIXEL_COUNT = CREATOR_FRAME_WIDTH * CREATOR_FRAME_HEIGHT

export type CreatorZoneId = 'upper' | 'middle' | 'lower'
export type CreatorEditMode = 'capture' | 'paint' | 'clear' | 'release'

export interface CreatorZoneDefinition {
  readonly id: CreatorZoneId
  readonly label: string
  readonly detail: string
  readonly fromY: number
  readonly toY: number
  readonly layer: number
}

/**
 * Geometry-first starter cuts. These names deliberately stop short of claiming
 * that every pixel in the upper band is hair or every lower pixel is trousers.
 */
export const CREATOR_ZONES: readonly CreatorZoneDefinition[] = [
  {
    id: 'upper',
    label: 'Head & upper silhouette',
    detail: 'Rows 0–21 · usually hair, hats, face and shoulders',
    fromY: 0,
    toY: 22,
    layer: 10
  },
  {
    id: 'middle',
    label: 'Torso & waist',
    detail: 'Rows 22–26 · usually shirt, coat and waist details',
    fromY: 22,
    toY: 27,
    layer: 20
  },
  {
    id: 'lower',
    label: 'Legs & feet',
    detail: 'Rows 27–31 · usually trousers, skirt hems and shoes',
    fromY: 27,
    toY: 32,
    layer: 30
  }
] as const

export interface CreatorComponentProvenance {
  readonly kind: 'rom' | 'built-in' | 'recipe' | 'custom'
  readonly sourceGraphicsId?: number
  readonly sourceComponentId?: string
  readonly note?: string
}

export interface CreatorComponent {
  readonly id: string
  readonly label: string
  readonly slot: string
  readonly layer: number
  readonly visible: boolean
  readonly provenance: CreatorComponentProvenance
  readonly palette?: ComponentPaletteMetadata
  /** Nine row-major layers. -1 owns nothing; 0 is an explicit transparent write. */
  readonly layers: readonly (readonly number[])[]
}

export interface CreatorDocument {
  readonly version: 1
  readonly sourceGraphicsId: number
  readonly residualFrames: readonly (readonly number[])[]
  readonly components: readonly CreatorComponent[]
}

export interface ImportedCreatorDocument {
  readonly document: CreatorDocument
  readonly restoredComponents: boolean
  readonly warning: string
}

export interface CreatorExportState {
  readonly residualFrames: number[][]
  readonly components: OverworldComponentSelection[]
}

export function createCreatorDocument(
  sourceGraphicsId: number,
  frames: readonly (readonly number[])[]
): CreatorDocument {
  assertFrameBundle(frames, false)
  return {
    version: 1,
    sourceGraphicsId,
    residualFrames: blankFrames(0),
    components: CREATOR_ZONES.map((zone) =>
      zoneComponent(zone, sourceGraphicsId, `Graphic #${sourceGraphicsId}`, frames)
    )
  }
}

export function replaceZoneDonor(
  document: CreatorDocument,
  zoneId: CreatorZoneId,
  donorGraphicsId: number,
  donorLabel: string,
  donorFrames: readonly (readonly number[])[],
  linkedGroups: readonly (readonly number[])[] = []
): CreatorDocument {
  assertCreatorDocument(document)
  assertFrameBundle(donorFrames, false)
  const zone = zoneById(zoneId)
  const replacement = zoneComponent(zone, donorGraphicsId, donorLabel, donorFrames)
  const components = document.components.map((component) =>
    component.id === zoneComponentId(zoneId) ? replacement : cloneComponent(component)
  )
  if (!components.some((component) => component.id === replacement.id)) components.push(replacement)
  return projectCreatorLinkedFrames(
    { ...document, residualFrames: cloneFrames(document.residualFrames), components },
    linkedGroups
  )
}

export function addCustomComponent(
  document: CreatorDocument,
  label: string,
  slot = 'accessory'
): CreatorDocument {
  assertCreatorDocument(document)
  const cleanLabel = label.trim() || 'Untitled part'
  const cleanSlot = slot.trim() || 'accessory'
  const stem = slugOf(cleanLabel) || 'part'
  const used = new Set(document.components.map((component) => component.id))
  let suffix = 1
  let id = `custom.${stem}`
  while (used.has(id)) {
    suffix += 1
    id = `custom.${stem}-${suffix}`
  }
  const highestLayer = document.components.reduce(
    (maximum, component) => Math.max(maximum, component.layer),
    99
  )
  return {
    ...document,
    residualFrames: cloneFrames(document.residualFrames),
    components: [
      ...document.components.map(cloneComponent),
      {
        id,
        label: cleanLabel,
        slot: cleanSlot,
        layer: Math.min(127, highestLayer + 1),
        visible: true,
        provenance: { kind: 'custom' },
        layers: blankFrames(-1)
      }
    ]
  }
}

export function renameCreatorComponent(
  document: CreatorDocument,
  componentId: string,
  label: string
): CreatorDocument {
  return mapComponent(document, componentId, (component) => ({
    ...component,
    label: label.trim() || component.label
  }))
}

export function editCreatorPixel(
  document: CreatorDocument,
  componentId: string,
  frameIndices: readonly number[],
  offset: number,
  mode: CreatorEditMode,
  paletteIndex: number,
  composedFrames: readonly (readonly number[])[]
): CreatorDocument {
  assertCreatorDocument(document)
  assertFrameBundle(composedFrames, false)
  if (!Number.isInteger(offset) || offset < 0 || offset >= CREATOR_PIXEL_COUNT) {
    throw new RangeError(`Creator pixel offset ${offset} is outside the 16x32 frame`)
  }
  assertPaletteIndex(paletteIndex)
  const targets = normalizedFrameIndices(frameIndices)
  return mapComponent(document, componentId, (component) => {
    const layers = cloneFrames(component.layers)
    for (const frameIndex of targets) {
      if (frameIndex < 0 || frameIndex >= CREATOR_FRAME_COUNT) {
        throw new RangeError(`Creator frame ${frameIndex} is outside 0-8`)
      }
      layers[frameIndex][offset] =
        mode === 'release'
          ? -1
          : mode === 'clear'
            ? 0
            : mode === 'capture'
              ? composedFrames[frameIndex][offset]
              : paletteIndex
    }
    return { ...component, layers }
  })
}

export function toggleCreatorComponent(
  document: CreatorDocument,
  componentId: string,
  visible?: boolean
): CreatorDocument {
  return mapComponent(document, componentId, (component) => ({
    ...component,
    visible: visible ?? !component.visible
  }))
}

export function removeCreatorComponent(
  document: CreatorDocument,
  componentId: string
): CreatorDocument {
  assertCreatorDocument(document)
  if (componentId.startsWith('zone.')) {
    throw new Error('Starter geometry regions cannot be removed; choose another donor instead.')
  }
  if (!document.components.some((component) => component.id === componentId)) {
    throw new Error(`Creator component ${componentId} does not exist`)
  }
  return {
    ...document,
    residualFrames: cloneFrames(document.residualFrames),
    components: document.components
      .filter((component) => component.id !== componentId)
      .map(cloneComponent)
  }
}

export function composeCreatorFrames(
  document: CreatorDocument,
  linkedGroups: readonly (readonly number[])[] = []
): number[][] {
  assertCreatorDocument(document)
  const frames = cloneFrames(document.residualFrames)
  const ordered = [...document.components]
    .filter((component) => component.visible)
    .sort((left, right) => left.layer - right.layer)
  for (const component of ordered) {
    for (let frameIndex = 0; frameIndex < CREATOR_FRAME_COUNT; frameIndex += 1) {
      const layer = component.layers[frameIndex]
      for (let offset = 0; offset < CREATOR_PIXEL_COUNT; offset += 1) {
        const value = layer[offset]
        if (value !== -1) frames[frameIndex][offset] = value
      }
    }
  }
  projectFramesInPlace(frames, linkedGroups)
  return frames
}

/**
 * Simultaneously reroutes palette indices throughout the editable document.
 * Palette colors and component ownership are untouched; -1 remains unowned.
 */
export function remapCreatorIndices(
  document: CreatorDocument,
  indexMap: readonly number[]
): CreatorDocument {
  assertCreatorDocument(document)
  if (indexMap.length !== 16) throw new RangeError('Creator index routing needs 16 entries')
  for (const [source, target] of indexMap.entries()) {
    assertPaletteIndex(target)
    if (source === 0 && target !== 0) {
      throw new Error('Palette index 0 must remain transparent')
    }
  }
  const remapFrames = (frames: readonly (readonly number[])[]): number[][] =>
    frames.map((frame) => frame.map((value) => (value === -1 ? -1 : indexMap[value])))
  const result: CreatorDocument = {
    ...document,
    residualFrames: remapFrames(document.residualFrames),
    components: document.components.map((component) => ({
      ...cloneComponent(component),
      layers: remapFrames(component.layers)
    }))
  }
  assertCreatorDocument(result)
  return result
}

/** Copies the representative pose through every target ROM pointer-alias group. */
export function projectCreatorLinkedFrames(
  document: CreatorDocument,
  linkedGroups: readonly (readonly number[])[]
): CreatorDocument {
  assertCreatorDocument(document)
  const residualFrames = cloneFrames(document.residualFrames)
  projectFramesInPlace(residualFrames, linkedGroups)
  const components = document.components.map((component) => {
    const layers = cloneFrames(component.layers)
    projectFramesInPlace(layers, linkedGroups)
    return { ...cloneComponent(component), layers }
  })
  return { ...document, residualFrames, components }
}

export function creatorToExportState(
  document: CreatorDocument,
  linkedGroups: readonly (readonly number[])[] = []
): CreatorExportState {
  const projected = projectCreatorLinkedFrames(document, linkedGroups)
  return {
    residualFrames: cloneFrames(projected.residualFrames),
    components: projected.components.map((component) => ({
      slot: component.slot,
      componentId: component.id,
      label: component.label,
      layer: component.layer,
      visible: component.visible,
      provenance: { ...component.provenance },
      ...(component.palette
        ? {
            palette: {
              ...component.palette,
              paletteRoles: [...component.palette.paletteRoles],
              sourcePaletteColors: component.palette.sourcePaletteColors
                ? [...component.palette.sourcePaletteColors]
                : null
            }
          }
        : {}),
      layers: component.layers.map((pixels, frameIndex) => ({
        frameIndex,
        pixels: [...pixels]
      }))
    }))
  }
}

/**
 * Restores editable state only when it reproduces the flattened authoritative
 * frames exactly. Older or inconsistent metadata falls back to fresh starter
 * cuts without risking a visual change.
 */
export function creatorFromRecipeState(
  authoritativeFrames: readonly (readonly number[])[],
  residualFrames: OverworldCharacterRecipe['residualFrames'] | undefined,
  components: OverworldCharacterRecipe['components'] | undefined,
  sourceGraphicsId: number,
  linkedGroups: readonly (readonly number[])[] = []
): ImportedCreatorDocument {
  assertFrameBundle(authoritativeFrames, false)
  const authoritative = cloneFrames(authoritativeFrames)
  projectFramesInPlace(authoritative, linkedGroups)
  if (!residualFrames || !components || components.length === 0) {
    return {
      document: projectCreatorLinkedFrames(
        createCreatorDocument(sourceGraphicsId, authoritative),
        linkedGroups
      ),
      restoredComponents: false,
      warning:
        'This recipe has no editable residual/component state; starter cuts were rebuilt from its exact frames.'
    }
  }

  try {
    const restored: CreatorDocument = projectCreatorLinkedFrames(
      {
        version: 1,
        sourceGraphicsId,
        residualFrames: cloneFrames(residualFrames),
        components: components.map((component, index) => componentFromWire(component, index))
      },
      linkedGroups
    )
    if (!framesEqual(composeCreatorFrames(restored), authoritative)) {
      throw new Error('component layers do not recompose to the stored frames')
    }
    return { document: restored, restoredComponents: true, warning: '' }
  } catch (cause) {
    return {
      document: projectCreatorLinkedFrames(
        createCreatorDocument(sourceGraphicsId, authoritative),
        linkedGroups
      ),
      restoredComponents: false,
      warning: `The flattened recipe frames were loaded exactly, but its Part Lab metadata was rebuilt because ${messageOf(cause)}.`
    }
  }
}

export function componentOwnedPixelCount(component: CreatorComponent): number {
  return component.layers.reduce(
    (total, frame) => total + frame.reduce((count, value) => count + (value === -1 ? 0 : 1), 0),
    0
  )
}

export function componentPreviewPixels(component: CreatorComponent, frameIndex: number): number[] {
  const frame = component.layers[frameIndex] ?? []
  return frame.map((value) => (value === -1 ? 0 : value))
}

export function zoneComponentId(zoneId: CreatorZoneId): string {
  return `zone.${zoneId}`
}

function zoneComponent(
  zone: CreatorZoneDefinition,
  donorGraphicsId: number,
  donorLabel: string,
  donorFrames: readonly (readonly number[])[]
): CreatorComponent {
  return {
    id: zoneComponentId(zone.id),
    label: `${zone.label} · ${donorLabel}`,
    slot: zone.id,
    layer: zone.layer,
    visible: true,
    provenance: {
      kind: 'rom',
      sourceGraphicsId: donorGraphicsId,
      sourceComponentId: zoneComponentId(zone.id),
      note: `Geometric rows ${zone.fromY}-${zone.toY - 1}; refine the mask in Part Lab.`
    },
    layers: donorFrames.map((frame) => {
      const layer = new Array<number>(CREATOR_PIXEL_COUNT).fill(-1)
      for (let y = zone.fromY; y < zone.toY; y += 1) {
        const start = y * CREATOR_FRAME_WIDTH
        for (let x = 0; x < CREATOR_FRAME_WIDTH; x += 1) {
          // Zero is intentionally retained: donor-transparent pixels must clear
          // the source silhouette rather than leaking the old character through.
          layer[start + x] = frame[start + x]
        }
      }
      return layer
    })
  }
}

function componentFromWire(
  component: OverworldComponentSelection,
  index: number
): CreatorComponent {
  const layers = blankFrames(-1)
  for (const layer of component.layers ?? []) layers[layer.frameIndex] = [...layer.pixels]
  return {
    id: component.componentId,
    label: component.label ?? component.componentId,
    slot: component.slot,
    layer: component.layer ?? index,
    visible: component.visible ?? true,
    provenance: component.provenance ? { ...component.provenance } : { kind: 'recipe' },
    ...(component.palette
      ? {
          palette: {
            ...component.palette,
            paletteRoles: [...component.palette.paletteRoles],
            sourcePaletteColors: component.palette.sourcePaletteColors
              ? [...component.palette.sourcePaletteColors]
              : null
          }
        }
      : {}),
    layers
  }
}

function mapComponent(
  document: CreatorDocument,
  componentId: string,
  update: (component: CreatorComponent) => CreatorComponent
): CreatorDocument {
  assertCreatorDocument(document)
  let found = false
  const components = document.components.map((component) => {
    if (component.id !== componentId) return cloneComponent(component)
    found = true
    return cloneComponent(update(cloneComponent(component)))
  })
  if (!found) throw new Error(`Creator component ${componentId} does not exist`)
  const result = {
    ...document,
    residualFrames: cloneFrames(document.residualFrames),
    components
  }
  assertCreatorDocument(result)
  return result
}

function projectFramesInPlace(
  frames: number[][],
  linkedGroups: readonly (readonly number[])[]
): void {
  for (const rawGroup of linkedGroups) {
    const group = normalizedFrameIndices(rawGroup)
    if (group.length < 2) continue
    const representative = group[0]
    if (representative < 0 || representative >= CREATOR_FRAME_COUNT) {
      throw new RangeError(`Linked frame ${representative} is outside 0-8`)
    }
    for (const frameIndex of group.slice(1)) {
      if (frameIndex < 0 || frameIndex >= CREATOR_FRAME_COUNT) {
        throw new RangeError(`Linked frame ${frameIndex} is outside 0-8`)
      }
      frames[frameIndex] = [...frames[representative]]
    }
  }
}

function assertCreatorDocument(document: CreatorDocument): void {
  if (document.version !== 1) throw new Error(`Unsupported creator version ${document.version}`)
  assertFrameBundle(document.residualFrames, false)
  const ids = new Set<string>()
  for (const component of document.components) {
    if (!component.id.trim() || ids.has(component.id)) {
      throw new Error(`Creator component ID ${component.id || '(empty)'} is empty or duplicated`)
    }
    ids.add(component.id)
    if (!component.label.trim() || !component.slot.trim()) {
      throw new Error(`Creator component ${component.id} needs a label and slot`)
    }
    if (!Number.isInteger(component.layer) || component.layer < -128 || component.layer > 127) {
      throw new Error(`Creator component ${component.id} has an invalid layer`)
    }
    if (component.palette) parseComponentPaletteMetadata(component.palette)
    assertFrameBundle(component.layers, true)
  }
}

function assertFrameBundle(frames: readonly (readonly number[])[], allowUnowned: boolean): void {
  if (frames.length !== CREATOR_FRAME_COUNT) {
    throw new RangeError(`A standard human needs ${CREATOR_FRAME_COUNT} frames`)
  }
  for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
    const frame = frames[frameIndex]
    if (frame.length !== CREATOR_PIXEL_COUNT) {
      throw new RangeError(`Frame ${frameIndex} needs ${CREATOR_PIXEL_COUNT} pixels`)
    }
    for (let offset = 0; offset < frame.length; offset += 1) {
      const value = frame[offset]
      if (!Number.isInteger(value) || value < (allowUnowned ? -1 : 0) || value > 15) {
        throw new RangeError(`Frame ${frameIndex} pixel ${offset} has invalid index ${value}`)
      }
    }
  }
}

function zoneById(zoneId: CreatorZoneId): CreatorZoneDefinition {
  const zone = CREATOR_ZONES.find((candidate) => candidate.id === zoneId)
  if (!zone) throw new Error(`Unknown creator zone ${zoneId}`)
  return zone
}

function blankFrames(value: number): number[][] {
  return Array.from({ length: CREATOR_FRAME_COUNT }, () =>
    new Array<number>(CREATOR_PIXEL_COUNT).fill(value)
  )
}

function cloneFrames(frames: readonly (readonly number[])[]): number[][] {
  return frames.map((frame) => [...frame])
}

function cloneComponent(component: CreatorComponent): CreatorComponent {
  return {
    ...component,
    provenance: { ...component.provenance },
    ...(component.palette
      ? {
          palette: {
            ...component.palette,
            paletteRoles: [...component.palette.paletteRoles],
            sourcePaletteColors: component.palette.sourcePaletteColors
              ? [...component.palette.sourcePaletteColors]
              : null
          }
        }
      : {}),
    layers: cloneFrames(component.layers)
  }
}

function normalizedFrameIndices(indices: readonly number[]): number[] {
  return [...new Set(indices)].sort((left, right) => left - right)
}

function assertPaletteIndex(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 15) {
    throw new RangeError(`Palette index ${value} is outside 0-15`)
  }
}

function framesEqual(
  left: readonly (readonly number[])[],
  right: readonly (readonly number[])[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (frame, frameIndex) =>
        frame.length === right[frameIndex]?.length &&
        frame.every((value, offset) => value === right[frameIndex]?.[offset])
    )
  )
}

function slugOf(value: string): string {
  return value
    .normalize('NFKD')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
