import {
  composeCreatorFrames,
  CREATOR_FRAME_COUNT,
  CREATOR_FRAME_HEIGHT,
  CREATOR_FRAME_WIDTH,
  CREATOR_PIXEL_COUNT,
  CREATOR_ZONES,
  type CreatorComponent,
  type CreatorDocument
} from './creator-model'

const MAX_HISTORY_CAPACITY = 1_000
const PALETTE_COLOR_COUNT = 16

export interface CreatorAuthoringSnapshot {
  readonly document: CreatorDocument
  readonly paletteTag: number
  readonly paletteColors: readonly number[]
}

interface CreatorHistoryEntry {
  readonly revision: number
  readonly snapshot: CreatorAuthoringSnapshot
}

interface CreatorHistoryTransaction {
  readonly key: string
  readonly baseline: CreatorHistoryEntry
  readonly future: readonly CreatorHistoryEntry[]
}

/**
 * Renderer-local creator history. A transaction is useful for pointer-drag
 * painting: every intermediate snapshot is visible, but commit creates one
 * undo step rather than one step per pixel event.
 */
export interface CreatorHistory {
  readonly capacity: number
  readonly past: readonly CreatorHistoryEntry[]
  readonly present: CreatorHistoryEntry
  readonly future: readonly CreatorHistoryEntry[]
  readonly checkpoint: CreatorAuthoringSnapshot
  readonly nextRevision: number
  readonly transaction: CreatorHistoryTransaction | null
}

export interface CreatorRectangle {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface CreatorMaskOverlay {
  /** One where the component owns the pixel, including explicit index zero. */
  readonly owned: Uint8Array
  /** One only for a mask-owned, explicitly transparent index-zero write. */
  readonly explicitTransparency: Uint8Array
  /** Safe preview indices; unowned and explicitly transparent pixels are zero. */
  readonly indices: Uint8Array
  readonly ownedOffsets: readonly number[]
}

export const CREATOR_COMPARE_SAME = 0
export const CREATOR_COMPARE_REFERENCE_ONLY = 1
export const CREATOR_COMPARE_CURRENT_ONLY = 2
export const CREATOR_COMPARE_DIFFERENT_INDEX = 3

export interface CreatorFrameComparison {
  readonly current: Uint8Array
  /** The complete reference frame, suitable for an onion-skin pass. */
  readonly onionReference: Uint8Array
  /** One of the CREATOR_COMPARE_* values for every pixel. */
  readonly kinds: Uint8Array
  readonly changedOffsets: readonly number[]
}

export type CreatorDiagnosticCode =
  | 'zone-seam'
  | 'transparent-hole'
  | 'anchor-drift'
  | 'component-pose-coverage'
  | 'linked-frame-divergence'

export interface CreatorDiagnostic {
  readonly code: CreatorDiagnosticCode
  readonly severity: 'error' | 'warning' | 'info'
  readonly message: string
  readonly frameIndices: readonly number[]
  readonly offsets: readonly number[]
  readonly componentId?: string
}

export function createCreatorHistory(
  initial: CreatorAuthoringSnapshot,
  capacity = 64
): CreatorHistory {
  assertHistoryCapacity(capacity)
  const snapshot = cloneSnapshot(initial)
  return {
    capacity,
    past: [],
    present: { revision: 0, snapshot },
    future: [],
    checkpoint: cloneSnapshot(snapshot),
    nextRevision: 1,
    transaction: null
  }
}

/** Records one normal edit, or updates the current coalesced transaction. */
export function recordCreatorHistory(
  history: CreatorHistory,
  next: CreatorAuthoringSnapshot
): CreatorHistory {
  assertCreatorHistory(history)
  const snapshot = cloneSnapshot(next)
  if (snapshotsEqual(history.present.snapshot, snapshot)) return history
  if (history.transaction) return updateCreatorHistoryTransaction(history, snapshot)

  return {
    ...history,
    past: trimHistory([...history.past, cloneEntry(history.present)], history.capacity),
    present: { revision: history.nextRevision, snapshot },
    future: [],
    nextRevision: history.nextRevision + 1
  }
}

export function beginCreatorHistoryTransaction(
  history: CreatorHistory,
  key: string
): CreatorHistory {
  assertCreatorHistory(history)
  const cleanKey = key.trim()
  if (!cleanKey) throw new Error('A creator history transaction needs a key')
  if (history.transaction?.key === cleanKey) return history

  const settled = history.transaction ? commitCreatorHistoryTransaction(history) : history
  return {
    ...settled,
    transaction: {
      key: cleanKey,
      baseline: cloneEntry(settled.present),
      future: settled.future.map(cloneEntry)
    }
  }
}

/** Updates the visible transaction snapshot without adding another undo step. */
export function updateCreatorHistoryTransaction(
  history: CreatorHistory,
  next: CreatorAuthoringSnapshot
): CreatorHistory {
  assertCreatorHistory(history)
  if (!history.transaction) throw new Error('No creator history transaction is active')
  const snapshot = cloneSnapshot(next)
  if (snapshotsEqual(history.present.snapshot, snapshot)) return history

  const baseline = history.transaction.baseline
  if (snapshotsEqual(baseline.snapshot, snapshot)) {
    return {
      ...history,
      present: cloneEntry(baseline),
      future: history.transaction.future.map(cloneEntry)
    }
  }
  const alreadyChanged = history.present.revision !== baseline.revision
  return {
    ...history,
    present: {
      revision: alreadyChanged ? history.present.revision : history.nextRevision,
      snapshot
    },
    future: [],
    nextRevision: alreadyChanged ? history.nextRevision : history.nextRevision + 1
  }
}

export function commitCreatorHistoryTransaction(history: CreatorHistory): CreatorHistory {
  assertCreatorHistory(history)
  if (!history.transaction) return history
  const { baseline } = history.transaction
  if (snapshotsEqual(baseline.snapshot, history.present.snapshot)) {
    return {
      ...history,
      present: cloneEntry(baseline),
      future: history.transaction.future.map(cloneEntry),
      transaction: null
    }
  }
  return {
    ...history,
    past: trimHistory([...history.past, cloneEntry(baseline)], history.capacity),
    transaction: null
  }
}

export function cancelCreatorHistoryTransaction(history: CreatorHistory): CreatorHistory {
  assertCreatorHistory(history)
  if (!history.transaction) return history
  return {
    ...history,
    present: cloneEntry(history.transaction.baseline),
    future: history.transaction.future.map(cloneEntry),
    transaction: null
  }
}

export function undoCreatorHistory(history: CreatorHistory): CreatorHistory {
  assertCreatorHistory(history)
  const settled = history.transaction ? commitCreatorHistoryTransaction(history) : history
  const previous = settled.past.at(-1)
  if (!previous) return settled
  return {
    ...settled,
    past: settled.past.slice(0, -1).map(cloneEntry),
    present: cloneEntry(previous),
    future: [cloneEntry(settled.present), ...settled.future.map(cloneEntry)]
  }
}

export function redoCreatorHistory(history: CreatorHistory): CreatorHistory {
  assertCreatorHistory(history)
  const settled = history.transaction ? commitCreatorHistoryTransaction(history) : history
  const [next, ...future] = settled.future
  if (!next) return settled
  return {
    ...settled,
    past: trimHistory([...settled.past, cloneEntry(settled.present)], settled.capacity),
    present: cloneEntry(next),
    future: future.map(cloneEntry)
  }
}

export function markCreatorHistorySaved(history: CreatorHistory): CreatorHistory {
  assertCreatorHistory(history)
  const settled = history.transaction ? commitCreatorHistoryTransaction(history) : history
  return { ...settled, checkpoint: cloneSnapshot(settled.present.snapshot) }
}

export function creatorHistoryIsDirty(history: CreatorHistory): boolean {
  assertCreatorHistory(history)
  return !snapshotsEqual(history.present.snapshot, history.checkpoint)
}

export function creatorHistoryCanUndo(history: CreatorHistory): boolean {
  assertCreatorHistory(history)
  return (
    history.past.length > 0 ||
    (history.transaction !== null &&
      !snapshotsEqual(history.present.snapshot, history.transaction.baseline.snapshot))
  )
}

export function creatorHistoryCanRedo(history: CreatorHistory): boolean {
  assertCreatorHistory(history)
  return history.future.length > 0
}

/** Four-connected fill over literal layer values (-1 through 15). */
export function fillCreatorLayer(
  layer: readonly number[],
  startOffset: number,
  replacement: number,
  width = CREATOR_FRAME_WIDTH,
  height = CREATOR_FRAME_HEIGHT
): number[] {
  assertLayer(layer, width, height, true)
  assertOffset(startOffset, width, height)
  assertLayerValue(replacement)
  const source = layer[startOffset]
  const result = [...layer]
  if (source === replacement) return result

  const queued = new Uint8Array(layer.length)
  const queue = [startOffset]
  queued[startOffset] = 1
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const offset = queue[cursor]
    if (layer[offset] !== source) continue
    result[offset] = replacement
    const x = offset % width
    const y = Math.floor(offset / width)
    const neighbors = [
      x > 0 ? offset - 1 : -1,
      x + 1 < width ? offset + 1 : -1,
      y > 0 ? offset - width : -1,
      y + 1 < height ? offset + width : -1
    ]
    for (const neighbor of neighbors) {
      if (neighbor < 0 || queued[neighbor] === 1 || layer[neighbor] !== source) continue
      queued[neighbor] = 1
      queue.push(neighbor)
    }
  }
  return result
}

export function applyCreatorRectangle(
  layer: readonly number[],
  rectangle: CreatorRectangle,
  value: number,
  frameWidth = CREATOR_FRAME_WIDTH,
  frameHeight = CREATOR_FRAME_HEIGHT
): number[] {
  assertLayer(layer, frameWidth, frameHeight, true)
  assertLayerValue(value)
  assertRectangle(rectangle, frameWidth, frameHeight)
  const result = [...layer]
  for (let y = rectangle.y; y < rectangle.y + rectangle.height; y += 1) {
    for (let x = rectangle.x; x < rectangle.x + rectangle.width; x += 1) {
      result[y * frameWidth + x] = value
    }
  }
  return result
}

export function mirrorCreatorLayer(
  layer: readonly number[],
  width = CREATOR_FRAME_WIDTH,
  height = CREATOR_FRAME_HEIGHT
): number[] {
  assertLayer(layer, width, height, true)
  const result = new Array<number>(layer.length)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      result[y * width + (width - 1 - x)] = layer[y * width + x]
    }
  }
  return result
}

/** Copies residual and every component layer, retaining exact -1/0 semantics. */
export function copyCreatorPose(
  document: CreatorDocument,
  sourceFrameIndex: number,
  targetFrameIndices: readonly number[],
  mirror = false
): CreatorDocument {
  // Composition invokes the creator model's complete document validation.
  composeCreatorFrames(document)
  assertFrameIndex(sourceFrameIndex)
  const targets = normalizedFrameIndices(targetFrameIndices)
  const residualFrames = document.residualFrames.map((frame) => [...frame])
  const residualSource = mirror
    ? mirrorCreatorLayer(residualFrames[sourceFrameIndex])
    : [...residualFrames[sourceFrameIndex]]
  for (const target of targets) residualFrames[target] = [...residualSource]

  const components = document.components.map((component) => {
    const layers = component.layers.map((frame) => [...frame])
    const source = mirror
      ? mirrorCreatorLayer(layers[sourceFrameIndex])
      : [...layers[sourceFrameIndex]]
    for (const target of targets) layers[target] = [...source]
    return cloneComponent(component, layers)
  })
  return { ...document, residualFrames, components }
}

export function deriveCreatorMaskOverlay(layer: readonly number[]): CreatorMaskOverlay {
  assertLayer(layer, CREATOR_FRAME_WIDTH, CREATOR_FRAME_HEIGHT, true)
  const owned = new Uint8Array(layer.length)
  const explicitTransparency = new Uint8Array(layer.length)
  const indices = new Uint8Array(layer.length)
  const ownedOffsets: number[] = []
  for (let offset = 0; offset < layer.length; offset += 1) {
    const value = layer[offset]
    if (value === -1) continue
    owned[offset] = 1
    indices[offset] = value
    if (value === 0) explicitTransparency[offset] = 1
    ownedOffsets.push(offset)
  }
  return { owned, explicitTransparency, indices, ownedOffsets }
}

export function compareCreatorFrames(
  current: readonly number[],
  reference: readonly number[]
): CreatorFrameComparison {
  assertLayer(current, CREATOR_FRAME_WIDTH, CREATOR_FRAME_HEIGHT, false)
  assertLayer(reference, CREATOR_FRAME_WIDTH, CREATOR_FRAME_HEIGHT, false)
  const currentCopy = Uint8Array.from(current)
  const onionReference = Uint8Array.from(reference)
  const kinds = new Uint8Array(current.length)
  const changedOffsets: number[] = []
  for (let offset = 0; offset < current.length; offset += 1) {
    const left = current[offset]
    const right = reference[offset]
    if (left === right) continue
    kinds[offset] =
      left === 0
        ? CREATOR_COMPARE_REFERENCE_ONLY
        : right === 0
          ? CREATOR_COMPARE_CURRENT_ONLY
          : CREATOR_COMPARE_DIFFERENT_INDEX
    changedOffsets.push(offset)
  }
  return { current: currentCopy, onionReference, kinds, changedOffsets }
}

/**
 * Heuristics for problems worth inspecting before staging. They do not claim
 * semantic knowledge: zone seams and missing custom poses are warnings/info,
 * while a linked-frame divergence is an actual ROM-writer conflict.
 */
export function diagnoseCreatorDocument(
  document: CreatorDocument,
  linkedGroups: readonly (readonly number[])[] = []
): CreatorDiagnostic[] {
  const frames = composeCreatorFrames(document)
  const diagnostics: CreatorDiagnostic[] = []
  diagnostics.push(...diagnoseZoneSeams(frames))
  diagnostics.push(...diagnoseTransparentHoles(frames))
  diagnostics.push(...diagnoseAnchorDrift(frames))
  diagnostics.push(...diagnosePoseCoverage(document.components))
  diagnostics.push(...diagnoseLinkedDivergence(frames, linkedGroups))
  return diagnostics
}

function diagnoseZoneSeams(frames: readonly (readonly number[])[]): CreatorDiagnostic[] {
  const diagnostics: CreatorDiagnostic[] = []
  for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
    const frame = frames[frameIndex]
    for (let zoneIndex = 0; zoneIndex + 1 < CREATOR_ZONES.length; zoneIndex += 1) {
      const upper = CREATOR_ZONES[zoneIndex]
      const lower = CREATOR_ZONES[zoneIndex + 1]
      const upperY = upper.toY - 1
      const lowerY = lower.fromY
      const upperBounds = opaqueRowBounds(frame, upperY)
      const lowerBounds = opaqueRowBounds(frame, lowerY)
      const abrupt =
        (upperBounds === null) !== (lowerBounds === null) ||
        (upperBounds !== null &&
          lowerBounds !== null &&
          (upperBounds.right < lowerBounds.left ||
            lowerBounds.right < upperBounds.left ||
            Math.abs(upperBounds.left - lowerBounds.left) > 3 ||
            Math.abs(upperBounds.right - lowerBounds.right) > 3))
      if (!abrupt) continue
      const offsets: number[] = []
      for (let x = 0; x < CREATOR_FRAME_WIDTH; x += 1) {
        const upperOffset = upperY * CREATOR_FRAME_WIDTH + x
        const lowerOffset = lowerY * CREATOR_FRAME_WIDTH + x
        if ((frame[upperOffset] === 0) !== (frame[lowerOffset] === 0)) {
          offsets.push(upperOffset, lowerOffset)
        }
      }
      diagnostics.push({
        code: 'zone-seam',
        severity: 'warning',
        message: `${upper.label} and ${lower.label} have an abrupt silhouette change at their geometric cut. Inspect this donor seam; it is not a semantic assertion.`,
        frameIndices: [frameIndex],
        offsets
      })
    }
  }
  return diagnostics
}

function diagnoseTransparentHoles(frames: readonly (readonly number[])[]): CreatorDiagnostic[] {
  const diagnostics: CreatorDiagnostic[] = []
  for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
    const frame = frames[frameIndex]
    const exterior = new Uint8Array(CREATOR_PIXEL_COUNT)
    const queue: number[] = []
    const addExterior = (offset: number): void => {
      if (frame[offset] !== 0 || exterior[offset] === 1) return
      exterior[offset] = 1
      queue.push(offset)
    }
    for (let x = 0; x < CREATOR_FRAME_WIDTH; x += 1) {
      addExterior(x)
      addExterior((CREATOR_FRAME_HEIGHT - 1) * CREATOR_FRAME_WIDTH + x)
    }
    for (let y = 0; y < CREATOR_FRAME_HEIGHT; y += 1) {
      addExterior(y * CREATOR_FRAME_WIDTH)
      addExterior(y * CREATOR_FRAME_WIDTH + CREATOR_FRAME_WIDTH - 1)
    }
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const offset = queue[cursor]
      const x = offset % CREATOR_FRAME_WIDTH
      const y = Math.floor(offset / CREATOR_FRAME_WIDTH)
      const neighbors = [
        x > 0 ? offset - 1 : -1,
        x + 1 < CREATOR_FRAME_WIDTH ? offset + 1 : -1,
        y > 0 ? offset - CREATOR_FRAME_WIDTH : -1,
        y + 1 < CREATOR_FRAME_HEIGHT ? offset + CREATOR_FRAME_WIDTH : -1
      ]
      for (const neighbor of neighbors) if (neighbor >= 0) addExterior(neighbor)
    }
    const holes: number[] = []
    for (let offset = 0; offset < frame.length; offset += 1) {
      if (frame[offset] === 0 && exterior[offset] === 0) holes.push(offset)
    }
    if (holes.length > 0) {
      diagnostics.push({
        code: 'transparent-hole',
        severity: 'info',
        message: `${holes.length} transparent pixel${holes.length === 1 ? '' : 's'} are enclosed by the silhouette; confirm they are intentional.`,
        frameIndices: [frameIndex],
        offsets: holes
      })
    }
  }
  return diagnostics
}

function diagnoseAnchorDrift(frames: readonly (readonly number[])[]): CreatorDiagnostic[] {
  const references = [0, 1, 2, 0, 0, 1, 1, 2, 2] as const
  const diagnostics: CreatorDiagnostic[] = []
  for (let frameIndex = 3; frameIndex < frames.length; frameIndex += 1) {
    const referenceIndex = references[frameIndex]
    const current = footAnchor(frames[frameIndex])
    const reference = footAnchor(frames[referenceIndex])
    const drifted =
      current === null ||
      reference === null ||
      Math.abs(current.y - reference.y) > 1 ||
      Math.abs(current.centerX - reference.centerX) > 2
    if (!drifted) continue
    diagnostics.push({
      code: 'anchor-drift',
      severity: 'warning',
      message: `Pose ${frameIndex} moves its lowest silhouette anchor away from facing pose ${referenceIndex}; check for walk-cycle popping.`,
      frameIndices: [referenceIndex, frameIndex],
      offsets: current?.offsets ?? []
    })
  }
  return diagnostics
}

function diagnosePoseCoverage(components: readonly CreatorComponent[]): CreatorDiagnostic[] {
  const diagnostics: CreatorDiagnostic[] = []
  for (const component of components) {
    if (!component.visible) continue
    const missing = component.layers
      .map((layer, frameIndex) => (layer.some((value) => value !== -1) ? -1 : frameIndex))
      .filter((frameIndex) => frameIndex >= 0)
    if (missing.length === 0) continue
    diagnostics.push({
      code: 'component-pose-coverage',
      severity: 'info',
      message: `${component.label} has no authored writes in pose${missing.length === 1 ? '' : 's'} ${missing.join(', ')}. Explicit index 0 counts as authored coverage.`,
      frameIndices: missing,
      offsets: [],
      componentId: component.id
    })
  }
  return diagnostics
}

function diagnoseLinkedDivergence(
  frames: readonly (readonly number[])[],
  linkedGroups: readonly (readonly number[])[]
): CreatorDiagnostic[] {
  const diagnostics: CreatorDiagnostic[] = []
  for (const rawGroup of linkedGroups) {
    const group = normalizedFrameIndices(rawGroup)
    if (group.length < 2) continue
    const representative = group[0]
    const offsets: number[] = []
    for (const frameIndex of group.slice(1)) {
      for (let offset = 0; offset < CREATOR_PIXEL_COUNT; offset += 1) {
        if (frames[representative][offset] !== frames[frameIndex][offset]) offsets.push(offset)
      }
    }
    const uniqueOffsets = [...new Set(offsets)].sort((left, right) => left - right)
    if (uniqueOffsets.length === 0) continue
    diagnostics.push({
      code: 'linked-frame-divergence',
      severity: 'error',
      message: `Linked poses ${group.join(', ')} disagree at ${uniqueOffsets.length} pixel${uniqueOffsets.length === 1 ? '' : 's'} and must be projected to one representative before ROM staging.`,
      frameIndices: group,
      offsets: uniqueOffsets
    })
  }
  return diagnostics
}

function footAnchor(frame: readonly number[]): {
  readonly y: number
  readonly centerX: number
  readonly offsets: readonly number[]
} | null {
  for (let y = CREATOR_FRAME_HEIGHT - 1; y >= 0; y -= 1) {
    const offsets: number[] = []
    let xTotal = 0
    for (let x = 0; x < CREATOR_FRAME_WIDTH; x += 1) {
      const offset = y * CREATOR_FRAME_WIDTH + x
      if (frame[offset] === 0) continue
      offsets.push(offset)
      xTotal += x
    }
    if (offsets.length > 0) return { y, centerX: xTotal / offsets.length, offsets }
  }
  return null
}

function opaqueRowBounds(
  frame: readonly number[],
  y: number
): { readonly left: number; readonly right: number } | null {
  let left = -1
  let right = -1
  for (let x = 0; x < CREATOR_FRAME_WIDTH; x += 1) {
    if (frame[y * CREATOR_FRAME_WIDTH + x] === 0) continue
    if (left < 0) left = x
    right = x
  }
  return left < 0 ? null : { left, right }
}

function cloneSnapshot(snapshot: CreatorAuthoringSnapshot): CreatorAuthoringSnapshot {
  assertPalette(snapshot.paletteTag, snapshot.paletteColors)
  // Validation also catches malformed component layer values before history
  // owns the snapshot.
  composeCreatorFrames(snapshot.document)
  return {
    document: cloneDocument(snapshot.document),
    paletteTag: snapshot.paletteTag,
    paletteColors: [...snapshot.paletteColors]
  }
}

function cloneDocument(document: CreatorDocument): CreatorDocument {
  return {
    ...document,
    residualFrames: document.residualFrames.map((frame) => [...frame]),
    components: document.components.map((component) => cloneComponent(component))
  }
}

function cloneComponent(
  component: CreatorComponent,
  layers = component.layers.map((frame) => [...frame])
): CreatorComponent {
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
    layers
  }
}

function cloneEntry(entry: CreatorHistoryEntry): CreatorHistoryEntry {
  return { revision: entry.revision, snapshot: cloneSnapshot(entry.snapshot) }
}

function snapshotsEqual(left: CreatorAuthoringSnapshot, right: CreatorAuthoringSnapshot): boolean {
  return (
    left.paletteTag === right.paletteTag &&
    arraysEqual(left.paletteColors, right.paletteColors) &&
    documentsEqual(left.document, right.document)
  )
}

function documentsEqual(left: CreatorDocument, right: CreatorDocument): boolean {
  if (
    left.version !== right.version ||
    left.sourceGraphicsId !== right.sourceGraphicsId ||
    !frameBundlesEqual(left.residualFrames, right.residualFrames) ||
    left.components.length !== right.components.length
  ) {
    return false
  }
  return left.components.every((component, index) => {
    const other = right.components[index]
    return (
      other !== undefined &&
      component.id === other.id &&
      component.label === other.label &&
      component.slot === other.slot &&
      component.layer === other.layer &&
      component.visible === other.visible &&
      component.provenance.kind === other.provenance.kind &&
      component.provenance.sourceGraphicsId === other.provenance.sourceGraphicsId &&
      component.provenance.sourceComponentId === other.provenance.sourceComponentId &&
      component.provenance.note === other.provenance.note &&
      componentPaletteEqual(component, other) &&
      frameBundlesEqual(component.layers, other.layers)
    )
  })
}

function componentPaletteEqual(left: CreatorComponent, right: CreatorComponent): boolean {
  if (!left.palette || !right.palette) return left.palette === right.palette
  return (
    left.palette.paletteMode === right.palette.paletteMode &&
    left.palette.sourcePaletteTag === right.palette.sourcePaletteTag &&
    left.palette.grammarId === right.palette.grammarId &&
    left.palette.mappingSource === right.palette.mappingSource &&
    left.palette.paletteRoles.length === right.palette.paletteRoles.length &&
    left.palette.paletteRoles.every((role, index) => role === right.palette?.paletteRoles[index]) &&
    ((left.palette.sourcePaletteColors === null && right.palette.sourcePaletteColors === null) ||
      (left.palette.sourcePaletteColors !== null &&
        right.palette.sourcePaletteColors !== null &&
        arraysEqual(left.palette.sourcePaletteColors, right.palette.sourcePaletteColors)))
  )
}

function frameBundlesEqual(
  left: readonly (readonly number[])[],
  right: readonly (readonly number[])[]
): boolean {
  return (
    left.length === right.length && left.every((frame, index) => arraysEqual(frame, right[index]))
  )
}

function arraysEqual(left: readonly number[], right: readonly number[] | undefined): boolean {
  return (
    right !== undefined &&
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  )
}

function trimHistory(
  entries: readonly CreatorHistoryEntry[],
  capacity: number
): CreatorHistoryEntry[] {
  return entries.slice(Math.max(0, entries.length - capacity)).map(cloneEntry)
}

function normalizedFrameIndices(indices: readonly number[]): number[] {
  const result = [...new Set(indices)].sort((left, right) => left - right)
  for (const frameIndex of result) assertFrameIndex(frameIndex)
  return result
}

function assertCreatorHistory(history: CreatorHistory): void {
  assertHistoryCapacity(history.capacity)
  if (!Number.isSafeInteger(history.nextRevision) || history.nextRevision < 1) {
    throw new RangeError('Creator history nextRevision must be a positive safe integer')
  }
  if (history.past.length > history.capacity) {
    throw new RangeError('Creator history exceeds its configured capacity')
  }
  assertPalette(history.present.snapshot.paletteTag, history.present.snapshot.paletteColors)
  composeCreatorFrames(history.present.snapshot.document)
}

function assertHistoryCapacity(capacity: number): void {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_HISTORY_CAPACITY) {
    throw new RangeError(`Creator history capacity must be between 1 and ${MAX_HISTORY_CAPACITY}`)
  }
}

function assertPalette(tag: number, colors: readonly number[]): void {
  if (!Number.isInteger(tag) || tag < 0 || tag > 0xffff) {
    throw new RangeError(`Palette tag ${tag} is outside 0-65535`)
  }
  if (colors.length !== PALETTE_COLOR_COUNT) {
    throw new RangeError(`A creator palette needs ${PALETTE_COLOR_COUNT} colors`)
  }
  for (let index = 0; index < colors.length; index += 1) {
    const color = colors[index]
    if (!Number.isInteger(color) || color < 0 || color > 0x7fff) {
      throw new RangeError(`Palette color ${index} is outside BGR555 range`)
    }
  }
}

function assertLayer(
  layer: readonly number[],
  width: number,
  height: number,
  allowUnowned: boolean
): void {
  assertDimensions(width, height)
  if (layer.length !== width * height) {
    throw new RangeError(`Layer needs exactly ${width * height} pixels`)
  }
  for (let offset = 0; offset < layer.length; offset += 1) {
    const value = layer[offset]
    if (!Number.isInteger(value) || value < (allowUnowned ? -1 : 0) || value > 15) {
      throw new RangeError(`Layer pixel ${offset} has invalid index ${value}`)
    }
  }
}

function assertLayerValue(value: number): void {
  if (!Number.isInteger(value) || value < -1 || value > 15) {
    throw new RangeError(`Creator layer value ${value} is outside -1 through 15`)
  }
}

function assertDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError('Creator dimensions must be positive integers')
  }
}

function assertOffset(offset: number, width: number, height: number): void {
  if (!Number.isInteger(offset) || offset < 0 || offset >= width * height) {
    throw new RangeError(`Creator offset ${offset} is outside the frame`)
  }
}

function assertFrameIndex(frameIndex: number): void {
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= CREATOR_FRAME_COUNT) {
    throw new RangeError(`Creator frame ${frameIndex} is outside 0-${CREATOR_FRAME_COUNT - 1}`)
  }
}

function assertRectangle(rectangle: CreatorRectangle, width: number, height: number): void {
  if (
    !Number.isInteger(rectangle.x) ||
    !Number.isInteger(rectangle.y) ||
    !Number.isInteger(rectangle.width) ||
    !Number.isInteger(rectangle.height) ||
    rectangle.x < 0 ||
    rectangle.y < 0 ||
    rectangle.width < 1 ||
    rectangle.height < 1 ||
    rectangle.x + rectangle.width > width ||
    rectangle.y + rectangle.height > height
  ) {
    throw new RangeError('Creator rectangle is empty or outside the frame')
  }
}
