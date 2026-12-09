import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { readRegionMapSections, sectionNameForMap } from './region-map'
import { buildSyntheticEmeraldRom, syntheticSectionName } from './synthetic-rom.fixture'

describe('readRegionMapSections', () => {
  it('decodes every section the profile declares', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const table = readRegionMapSections(rom, EMERALD_US_MAP_PROFILE)

    expect(table.issues).toEqual([])
    expect(table.sections).toHaveLength(213)
    expect(table.sections[0]).toMatchObject({
      id: 0,
      width: 1,
      height: 1,
      name: syntheticSectionName(0)
    })
  })

  it('records the stored byte length a rename would have to fit', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const table = readRegionMapSections(rom, EMERALD_US_MAP_PROFILE)

    // "SECTION 0" is nine characters plus a terminator.
    expect(table.sections[0]?.nameByteLength).toBe(10)
  })

  it('resolves the name a map displays through its section id', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const table = readRegionMapSections(rom, EMERALD_US_MAP_PROFILE)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const descriptor = index.get({ group: 3, number: 2 })

    expect(sectionNameForMap(table, descriptor!.header)).toBe(syntheticSectionName(3))
  })

  it('reports rather than throws when the table is outside the ROM', () => {
    const table = readRegionMapSections(RomImage.from(new Uint8Array(1024)), EMERALD_US_MAP_PROFILE)

    expect(table.sections).toEqual([])
    expect(table.issues.every((issue) => issue.root === 'gRegionMapEntries')).toBe(true)
    expect(
      table.issues.some((issue) => /No reference site could be read/u.test(issue.detail))
    ).toBe(true)
  })
})
