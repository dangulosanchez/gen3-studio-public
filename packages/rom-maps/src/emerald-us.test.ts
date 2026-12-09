import { describe, expect, it } from 'vitest'
import { GbaAddressSpace } from '@gen3/rom-core'
import { EMERALD_US_IDENTITY } from '@gen3/rom-profiles'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { totalMapCount } from './map-profile'

describe('Emerald US map profile', () => {
  it('enumerates the 34 map groups and 518 map headers recorded in the symbol file', () => {
    expect(EMERALD_US_MAP_PROFILE.mapGroups).toHaveLength(34)
    expect(totalMapCount(EMERALD_US_MAP_PROFILE)).toBe(518)
  })

  it('agrees with the span of the gMapGroups table', () => {
    const { mapGroups } = EMERALD_US_MAP_PROFILE.roots

    // The symbol after gMapGroups begins 136 bytes later, so the table holds
    // exactly 136 / 4 pointers. That has to match the group list.
    expect(mapGroups.byteLength / 4).toBe(EMERALD_US_MAP_PROFILE.mapGroups.length)
  })

  it('derives every entry count from its table span, catching transcription slips', () => {
    for (const [name, root] of Object.entries(EMERALD_US_MAP_PROFILE.roots)) {
      if (root.entryStride === null) {
        expect(root.entryCount, `${name} claims a count without a stride`).toBeNull()
        continue
      }

      expect(root.byteLength % root.entryStride, `${name} span is not a whole entry count`).toBe(0)
      expect(root.byteLength / root.entryStride, `${name} count disagrees with its span`).toBe(
        root.entryCount
      )
    }
  })

  it('places every root inside the ROM its identity describes', () => {
    const romSize = EMERALD_US_MAP_PROFILE.identity.expectedRomSize
    expect(romSize).not.toBeNull()
    const space = new GbaAddressSpace(romSize as number)

    for (const [name, root] of Object.entries(EMERALD_US_MAP_PROFILE.roots)) {
      expect(space.isValidPointer(root.baselineAddress), `${name} is outside the ROM`).toBe(true)
      expect(space.toOffset(root.baselineAddress) + root.byteLength).toBeLessThanOrEqual(
        romSize as number
      )

      // The sites are what actually get read, so they must be reachable too.
      expect(root.referenceSites.length, `${name} has no reference sites`).toBeGreaterThan(0)
      for (const site of root.referenceSites) {
        expect(site + 4, `${name} site 0x${site.toString(16)}`).toBeLessThanOrEqual(
          romSize as number
        )
      }
    }
  })

  it('takes its identity from the shared registry rather than restating one', () => {
    // Reference equality, not field comparison. A copied identity would drift.
    expect(EMERALD_US_MAP_PROFILE.identity).toBe(EMERALD_US_IDENTITY)
  })
})
