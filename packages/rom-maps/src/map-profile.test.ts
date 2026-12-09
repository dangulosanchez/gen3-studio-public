import { describe, expect, it } from 'vitest'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { totalMapCount } from './map-profile'
import { formatMapGroupLabel } from './map-summary'

/**
 * The shape a map profile must have.
 *
 * A profile is data, so nothing here tests behaviour — it tests that the data
 * is internally consistent. Every one of these would otherwise fail far from
 * its cause: a wrong stride reads garbage several layers down, and a capacity
 * that disagrees with the id space silently truncates a tileset.
 */
describe('the Emerald map profile', () => {
  const profile = EMERALD_US_MAP_PROFILE

  it('counts its maps as the sum of its groups', () => {
    expect(totalMapCount(profile)).toBe(
      profile.mapGroups.reduce((total, group) => total + group.mapCount, 0)
    )
    expect(totalMapCount(profile)).toBe(518)
  })

  it('numbers its groups from zero without a gap', () => {
    // Group index is how a map key addresses the table, so a gap would make
    // some maps unreachable.
    profile.mapGroups.forEach((group, index) => expect(group.index).toBe(index))
  })

  it('names every group, and derives a readable label from that name', () => {
    // The label is not stored: it is formatted from the decomp symbol, so an
    // unformattable symbol would surface as a blank row in the map tree.
    for (const group of profile.mapGroups) {
      expect(group.symbol.length).toBeGreaterThan(0)
      expect(formatMapGroupLabel(group.symbol).length).toBeGreaterThan(0)
    }
  })

  it('gives every group at least one map', () => {
    for (const group of profile.mapGroups) {
      expect(group.mapCount, group.symbol).toBeGreaterThan(0)
    }
  })

  it('anchors every root through literal-pool sites', () => {
    // The project's whole approach to hacks: a table is found where the ROM
    // says it is, not where the reference build put it.
    for (const [name, root] of Object.entries(profile.roots)) {
      expect(root.referenceSites.length, name).toBeGreaterThan(0)
      expect(root.baselineAddress, name).toBeGreaterThan(0x08000000)
      expect(root.symbol.length, name).toBeGreaterThan(0)
      expect(root.description.length, name).toBeGreaterThan(0)
    }
  })

  it('keeps every reference site inside the ROM it describes', () => {
    for (const [name, root] of Object.entries(profile.roots)) {
      for (const site of root.referenceSites) {
        expect(site, `${name} site`).toBeGreaterThanOrEqual(0)
        expect(site, `${name} site`).toBeLessThan(profile.identity.expectedRomSize as number)
      }
    }
  })

  it('gives each root a stride its span divides by', () => {
    for (const [name, root] of Object.entries(profile.roots)) {
      if (root.entryStride === null || root.entryCount === null) continue
      expect(root.entryStride * root.entryCount, name).toBeLessThanOrEqual(root.byteLength)
    }
  })

  it('splits tiles and metatiles inside the ten bits an entry has', () => {
    // Both ids are stored in ten bits, so a capacity above 1024 would describe
    // blocks nothing could reference.
    const { tileset } = profile

    expect(tileset.tilesInPrimary).toBeLessThan(tileset.tilesTotal)
    expect(tileset.metatilesInPrimary).toBeLessThan(tileset.metatilesTotal)
    expect(tileset.tilesTotal).toBeLessThanOrEqual(1024)
    expect(tileset.metatilesTotal).toBeLessThanOrEqual(1024)
  })

  it('splits palettes inside the sixteen banks the hardware has', () => {
    const { tileset } = profile

    expect(tileset.palettesInPrimary).toBeLessThan(tileset.palettesTotal)
    expect(tileset.palettesTotal).toBeLessThanOrEqual(16)
  })

  it('describes a border with a usable size', () => {
    expect(profile.border.width).toBeGreaterThan(0)
    expect(profile.border.height).toBeGreaterThan(0)
  })

  it('gives every ungrouped encounter area weights that sum to a hundred', () => {
    // They are percentages compiled into the game's code; anything else would
    // mean the profile transcribed them wrong.
    for (const [kind, area] of Object.entries(profile.encounters)) {
      if (area.groups) continue
      expect(
        area.weights.reduce((total, weight) => total + weight, 0),
        kind
      ).toBe(100)
    }
  })

  it('gives each fishing rod its own hundred percent', () => {
    // Fishing's ten slots span three rods and only one rod is in play at a
    // time, so the whole area sums to 300 rather than 100. Asserting one
    // hundred across all ten would be asserting the wrong model of the data.
    const { weights, groups } = profile.encounters.fishing
    const perRod = new Map<string, number>()

    weights.forEach((weight, slot) => {
      const rod = groups?.[slot]
      if (!rod) return
      perRod.set(rod, (perRod.get(rod) ?? 0) + weight)
    })

    expect(perRod.size).toBe(3)
    for (const [rod, total] of perRod) expect(total, rod).toBe(100)
  })

  it('labels each fishing slot with a rod, and only fishing', () => {
    expect(profile.encounters.fishing.groups).toHaveLength(
      profile.encounters.fishing.weights.length
    )
    expect(profile.encounters.land.groups).toBeUndefined()
    expect(profile.encounters.water.groups).toBeUndefined()
  })

  it('holds its identity by reference rather than restating it', () => {
    // The invariant `profile-consistency.test.ts` enforces across packages.
    expect(profile.identity.id.length).toBeGreaterThan(0)
    expect(profile.identity.expectedRomSize).toBeGreaterThan(0)
  })
})
