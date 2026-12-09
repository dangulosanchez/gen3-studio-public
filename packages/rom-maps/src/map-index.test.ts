import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { mapKeyToString, readMapIndex } from './map-index'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { totalMapCount } from './map-profile'
import {
  buildSyntheticEmeraldRom,
  syntheticHeight,
  syntheticMusic,
  syntheticWidth
} from './synthetic-rom.fixture'

describe('readMapIndex', () => {
  it('enumerates every map the profile declares', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

    expect(index.issues).toEqual([])
    expect(index.size).toBe(totalMapCount(EMERALD_US_MAP_PROFILE))
    expect(index.groupsResolved).toBe(34)
  })

  it('keys maps by group and number, never by name', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

    const descriptor = index.get({ group: 0, number: 9 })

    expect(descriptor?.key).toEqual({ group: 0, number: 9 })
    expect(descriptor?.groupSymbol).toBe('gMapGroup_TownsAndRoutes')
    expect(descriptor?.header.music).toBe(syntheticMusic(9))
    expect(index.get({ group: 99, number: 0 })).toBeUndefined()
  })

  it('groups maps so a tree can be built without rescanning', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

    expect(index.forGroup(0)).toHaveLength(57)
    expect(index.forGroup(1)).toHaveLength(5)
    expect(index.forGroup(1).map((map) => map.key.number)).toEqual([0, 1, 2, 3, 4])
  })

  it('resolves each map to its layout through the one-based index', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)

    for (const descriptor of index.maps) {
      const layout = layoutForMap(table, descriptor.header)
      const layoutIndex = descriptor.header.layoutId - 1

      expect(layout, mapKeyToString(descriptor.key)).not.toBeNull()
      expect(layout?.width).toBe(syntheticWidth(layoutIndex))
      expect(layout?.height).toBe(syntheticHeight(layoutIndex))
    }
  })

  it('follows a relocated table by reading the ROM instead of the profile', () => {
    // Simulates what a repointing tool does: move the group table and rewrite
    // every literal-pool site that referenced it. Nothing in the profile
    // changes, and the reader still finds all 518 maps.
    const { bytes, space, groupsOffset } = buildSyntheticEmeraldRom()
    const view = new DataView(bytes.buffer)
    const root = EMERALD_US_MAP_PROFILE.roots.mapGroups
    const moved = 0x00f0_0000

    bytes.copyWithin(moved, groupsOffset, groupsOffset + root.byteLength)
    bytes.fill(0, groupsOffset, groupsOffset + root.byteLength)
    for (const site of root.referenceSites) view.setUint32(site, space.toPointer(moved), true)

    const index = readMapIndex(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(index.issues).toEqual([])
    expect(index.size).toBe(totalMapCount(EMERALD_US_MAP_PROFILE))
    expect(index.warnings.some((warning) => /Relocated to 0x8f00000/u.test(warning.detail))).toBe(
      true
    )
  })

  it('reports a broken group pointer and keeps enumerating the rest', () => {
    const { bytes, groupsOffset } = buildSyntheticEmeraldRom()
    new DataView(bytes.buffer).setUint32(groupsOffset + 4, 0xdeadbeef, true)

    const index = readMapIndex(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(index.groupsResolved).toBe(33)
    expect(index.size).toBe(totalMapCount(EMERALD_US_MAP_PROFILE) - 5)
    expect(index.issues).toEqual([
      {
        root: 'gMapGroup_IndoorLittleroot',
        detail: 'Group 1 does not hold a pointer into this ROM'
      }
    ])
  })

  it('drops a map whose layout pointer does not resolve', () => {
    const { bytes, space, groupsOffset } = buildSyntheticEmeraldRom()
    const view = new DataView(bytes.buffer)
    const arrayOffset = space.toOffset(view.getUint32(groupsOffset, true))
    const headerOffset = space.toOffset(view.getUint32(arrayOffset, true))
    view.setUint32(headerOffset, 0, true)

    const index = readMapIndex(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(index.get({ group: 0, number: 0 })).toBeUndefined()
    expect(index.size).toBe(totalMapCount(EMERALD_US_MAP_PROFILE) - 1)
    expect(index.issues).toEqual([
      { root: 'gMapGroup_TownsAndRoutes', detail: 'Map 0.0 has no resolvable layout pointer' }
    ])
  })

  it('diagnoses a ROM too small to hold the roots rather than throwing', () => {
    const index = readMapIndex(RomImage.from(new Uint8Array(1024)), EMERALD_US_MAP_PROFILE)

    expect(index.size).toBe(0)
    // Every literal-pool site sits past the end of this ROM, so the root
    // cannot be located at all.
    expect(index.issues).toEqual([
      { root: 'gMapGroups', detail: 'No reference site could be read' }
    ])
    expect(index.warnings[0].root).toBe('rom')
  })
})
