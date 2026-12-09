import { type RomImage } from '@gen3/rom-core'
import { readMapIndex, type MapIndexIssue } from './map-index'
import { totalMapCount, type MapProfileDefinition } from './map-profile'

export type RootProbeIssue = MapIndexIssue

export interface MapRootProbe {
  readonly ok: boolean
  readonly groupsResolved: number
  readonly mapHeadersResolved: number
  readonly expectedMapHeaders: number
  readonly issues: readonly RootProbeIssue[]
  /**
   * Differences that do not stop the ROM being read, such as an expanded size.
   * These belong in diagnostics, not in the pass or fail decision.
   */
  readonly warnings: readonly RootProbeIssue[]
}

/**
 * Structural check that a ROM really is laid out the way a profile claims.
 *
 * A matching header only proves the cartridge is labelled Emerald. This
 * summarises a full index read, so a profile is only trusted once every group,
 * header, and layout pointer it claims demonstrably resolves.
 */
export function probeMapRoots(rom: RomImage, profile: MapProfileDefinition): MapRootProbe {
  const index = readMapIndex(rom, profile)

  return {
    ok: index.issues.length === 0,
    groupsResolved: index.groupsResolved,
    mapHeadersResolved: index.size,
    expectedMapHeaders: totalMapCount(profile),
    issues: index.issues,
    warnings: index.warnings
  }
}
