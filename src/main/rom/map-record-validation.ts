import type { MapRecordTarget } from '@gen3/contracts'

export interface MapRecordValidationContext {
  /** True only when the destination resolves through this ROM's live map index. */
  readonly mapExists: (group: number, number: number) => boolean
  /** Number of entries in this ROM's live region-section table. */
  readonly regionSectionCount: number
}

/**
 * Validates meanings that a byte-perfect write cannot prove.
 *
 * Record editing still verifies every encoded field by reading it back from a
 * candidate ROM. These checks answer the separate question: would the game be
 * able to interpret the values that successfully round-tripped?
 */
export function mapRecordSemanticProblem(
  target: MapRecordTarget,
  values: Readonly<Record<string, number>>,
  context: MapRecordValidationContext
): string | null {
  if (target.record === 'header') {
    const section = values.regionMapSectionId
    if (!Number.isInteger(section) || section < 0 || section >= context.regionSectionCount) {
      return `Region section ${section} is outside this ROM's ${context.regionSectionCount}-entry table.`
    }
    return null
  }

  if (target.record === 'connection') {
    const direction = values.direction
    if (!Number.isInteger(direction) || direction < 1 || direction > 6) {
      return `Connection direction ${direction} is invalid; expected north, south, west, east, dive, or emerge.`
    }

    const group = values.group
    const number = values.number
    if (!context.mapExists(group, number)) {
      return `Connection destination ${group}.${number} does not exist in this ROM.`
    }
    return null
  }

  if (target.record === 'encounter-slot') {
    const minimum = values.minLevel
    const maximum = values.maxLevel
    if (minimum > maximum) {
      return `Encounter minimum level ${minimum} cannot be above maximum level ${maximum}.`
    }
  }

  return null
}
