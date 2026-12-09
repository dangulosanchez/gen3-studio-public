import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { totalMapCount } from './map-profile'
import { probeMapRoots } from './map-roots'
import { buildSyntheticEmeraldRom } from './synthetic-rom.fixture'

/**
 * The probe summarises `readMapIndex`, so traversal edge cases are covered in
 * map-index.test.ts. These only pin the summary it reports.
 */
describe('probeMapRoots', () => {
  it('passes when every group, header, and layout pointer resolves', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const probe = probeMapRoots(rom, EMERALD_US_MAP_PROFILE)

    expect(probe.issues).toEqual([])
    expect(probe.ok).toBe(true)
    expect(probe.groupsResolved).toBe(34)
    expect(probe.mapHeadersResolved).toBe(totalMapCount(EMERALD_US_MAP_PROFILE))
    expect(probe.expectedMapHeaders).toBe(probe.mapHeadersResolved)
  })

  it('fails and reports what is missing when a group pointer breaks', () => {
    const { bytes, groupsOffset } = buildSyntheticEmeraldRom()
    new DataView(bytes.buffer).setUint32(groupsOffset + 4, 0xdeadbeef, true)

    const probe = probeMapRoots(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(probe.ok).toBe(false)
    expect(probe.groupsResolved).toBe(33)
    expect(probe.mapHeadersResolved).toBeLessThan(probe.expectedMapHeaders)
    expect(probe.issues).toHaveLength(1)
  })

  it('diagnoses a ROM too small to hold the roots rather than throwing', () => {
    const probe = probeMapRoots(RomImage.from(new Uint8Array(1024)), EMERALD_US_MAP_PROFILE)

    expect(probe.ok).toBe(false)
    expect(probe.groupsResolved).toBe(0)
    // Every literal-pool site sits past the end of this ROM, so the root
    // cannot be located at all.
    expect(probe.issues).toEqual([
      { root: 'gMapGroups', detail: 'No reference site could be read' }
    ])
    expect(probe.warnings[0].root).toBe('rom')
  })
})
