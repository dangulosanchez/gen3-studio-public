import type { CreatorDocument } from './creator-model'

export interface PalettePoseUsage {
  readonly frameIndex: number
  readonly count: number
}

export interface PaletteContributorUsage {
  readonly id: string
  readonly label: string
  /** Writes of this index owned by the layer, whether or not another layer covers them. */
  readonly ownedCount: number
  /** Pixels from this layer that survive into the composed result. */
  readonly visibleCount: number
  readonly enabled: boolean
}

export interface PaletteIndexUsage {
  readonly index: number
  readonly total: number
  readonly poses: readonly PalettePoseUsage[]
  readonly contributors: readonly PaletteContributorUsage[]
  readonly residualVisibleCount: number
}

/**
 * Explains an index without guessing what the colour means.
 *
 * Component ownership and final visibility are deliberately separate: a shirt
 * may still own red pixels underneath an enabled coat, but only the coat is in
 * the composed result the game will draw.
 */
export function analyzePaletteIndexUsage(
  document: CreatorDocument,
  frames: readonly (readonly number[])[],
  index: number
): PaletteIndexUsage {
  if (!Number.isInteger(index) || index < 0 || index > 15) {
    throw new RangeError(`Palette index ${index} is outside 0..15`)
  }

  const poses = frames.map((frame, frameIndex) => ({
    frameIndex,
    count: frame.reduce((total, value) => total + (value === index ? 1 : 0), 0)
  }))
  const ordered = [...document.components]
    .filter((component) => component.visible)
    .sort((left, right) => left.layer - right.layer)
  const visibleByComponent = new Map<string, number>()
  let residualVisibleCount = 0

  for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
    const finalFrame = frames[frameIndex] ?? []
    for (let offset = 0; offset < finalFrame.length; offset += 1) {
      if (finalFrame[offset] !== index) continue
      let owner: string | null = null
      for (const component of ordered) {
        if ((component.layers[frameIndex]?.[offset] ?? -1) !== -1) owner = component.id
      }
      if (owner === null) residualVisibleCount += 1
      else visibleByComponent.set(owner, (visibleByComponent.get(owner) ?? 0) + 1)
    }
  }

  const contributors = document.components
    .map((component) => ({
      id: component.id,
      label: component.label,
      enabled: component.visible,
      ownedCount: component.layers.reduce(
        (total, layer) =>
          total + layer.reduce((frameTotal, value) => frameTotal + (value === index ? 1 : 0), 0),
        0
      ),
      visibleCount: visibleByComponent.get(component.id) ?? 0
    }))
    .filter((component) => component.ownedCount > 0 || component.visibleCount > 0)
    .sort(
      (left, right) => right.visibleCount - left.visibleCount || right.ownedCount - left.ownedCount
    )

  return {
    index,
    total: poses.reduce((total, pose) => total + pose.count, 0),
    poses,
    contributors,
    residualVisibleCount
  }
}
