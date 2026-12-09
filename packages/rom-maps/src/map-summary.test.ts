import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { formatMapGroupLabel, summarizeMaps } from './map-summary'
import { totalMapCount } from './map-profile'
import { buildSyntheticEmeraldRom, syntheticSectionName } from './synthetic-rom.fixture'

describe('formatMapGroupLabel', () => {
  it('turns a symbol into something a tree can show', () => {
    expect(formatMapGroupLabel('gMapGroup_TownsAndRoutes')).toBe('Towns And Routes')
    expect(formatMapGroupLabel('gMapGroup_IndoorLittleroot')).toBe('Indoor Littleroot')
    expect(formatMapGroupLabel('gMapGroup_IndoorRoute104Prototype')).toBe(
      'Indoor Route 104 Prototype'
    )
  })
})

describe('summarizeMaps', () => {
  it('summarises every map in one pass', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const summary = summarizeMaps(rom, EMERALD_US_MAP_PROFILE)

    expect(summary.issues).toEqual([])
    expect(summary.maps).toHaveLength(totalMapCount(EMERALD_US_MAP_PROFILE))
    expect(summary.groups).toHaveLength(34)
    expect(summary.groups[0]).toMatchObject({ label: 'Towns And Routes', mapCount: 57 })
  })

  it('joins layout dimensions and the displayed region name onto each map', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const summary = summarizeMaps(rom, EMERALD_US_MAP_PROFILE)
    const map = summary.maps.find((candidate) => candidate.key.group === 3)

    expect(map?.regionName).toBe(syntheticSectionName(3))
    expect(map?.width).toBeGreaterThan(0)
    expect(map?.height).toBeGreaterThan(0)
  })

  it('counts how many maps share a layout, so the editor can warn before painting', () => {
    const { rom, layoutCount } = buildSyntheticEmeraldRom()
    const summary = summarizeMaps(rom, EMERALD_US_MAP_PROFILE)

    // The fixture cycles layouts, so with more maps than layouts some are shared.
    const total = totalMapCount(EMERALD_US_MAP_PROFILE)
    const expectedMax = Math.ceil(total / layoutCount)
    const shared = summary.maps.filter((map) => map.layoutSharedBy > 1)

    expect(shared.length).toBeGreaterThan(0)
    for (const map of summary.maps) {
      expect(map.layoutSharedBy).toBeLessThanOrEqual(expectedMax)
    }
  })

  it('reports diagnostics rather than throwing on a ROM it cannot read', () => {
    const summary = summarizeMaps(RomImage.from(new Uint8Array(1024)), EMERALD_US_MAP_PROFILE)

    expect(summary.maps).toEqual([])
    expect(summary.issues.length).toBeGreaterThan(0)
  })
})
