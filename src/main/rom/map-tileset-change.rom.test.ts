import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  decodeMapCell,
  EMERALD_US_MAP_PROFILE,
  layoutForMap,
  listTilesets,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  type MapLayout
} from '@gen3/rom-maps'
import { MapTilesetChangeError, planMapTilesetChange } from './map-tileset-change'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Re-tiling a map, against a real ROM.
 *
 * The pure arithmetic lives in `packages/rom-maps/src/tileset-swap.test.ts`.
 * What only a ROM can show is that the catalog finds real tilesets, that the
 * eight bytes land in the right places in a real layout record, and that the
 * refusals fire on real shared layouts rather than on constructed ones.
 */
describe.skipIf(!romPath)('changing which tilesets a map draws with', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  /** Littleroot Town, whose layout it does not share with anything. */
  const LITTLEROOT = { group: 0, number: 9 }

  function layoutOf(image: RomImage, key: { group: number; number: number }): MapLayout {
    const descriptor = readMapIndex(image, EMERALD_US_MAP_PROFILE).get(key)!
    return layoutForMap(readMapLayoutTable(image, EMERALD_US_MAP_PROFILE), descriptor.header)!
  }

  describe('the catalog', () => {
    it('finds the tilesets the maps actually load', () => {
      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)

      // Emerald runs its whole world on three primary tilesets. That is the
      // fact that makes a picker worth having for secondaries and nearly
      // pointless for primaries, so it is pinned.
      expect(catalog.primary).toHaveLength(3)
      expect(catalog.secondary.length).toBeGreaterThan(50)
      expect(catalog.issues).toEqual([])
    })

    it('reports each tileset with the slot it declares and a map to recognise it by', () => {
      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)

      for (const entry of catalog.primary) {
        expect(entry.isSecondary).toBe(false)
        expect(entry.metatileCount).toBeGreaterThan(0)
      }
      for (const entry of catalog.secondary) {
        expect(entry.isSecondary).toBe(true)
      }
      // Nothing in the ROM names a tileset, so the handle is a map that uses
      // it. Every listed tileset must have one or the picker shows a bare
      // address and the mapper is guessing.
      expect(catalog.secondary.every((entry) => entry.usedByLabel !== '')).toBe(true)
    })

    /**
     * The measurement the whole feature rests on.
     *
     * `readTilesetGraphics` infers a tileset's length from the gap between its
     * metatile and attribute pointers, which is a heuristic — and the warning
     * this operation exists to give ("these cells would have no art") is only
     * as good as that number. Two of Emerald's three primaries report 8 and 2
     * metatiles, which looks broken until it is checked against what the maps
     * actually paint: the interior primary really does hold 8 blocks, because
     * indoor maps take nearly everything from their secondary.
     *
     * So the assertion is not "the number looks sensible" but "no map paints
     * past it", which is the only property the feature needs.
     */
    it('never reports fewer metatiles than some map actually paints', () => {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
      const split = EMERALD_US_MAP_PROFILE.tileset.metatilesInPrimary
      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)
      const counts = new Map(
        [...catalog.primary, ...catalog.secondary].map((entry) => [entry.address, entry])
      )

      const highest = new Map<number, number>()
      for (const descriptor of index.maps) {
        const layout = layoutForMap(table, descriptor.header)
        if (!layout) continue
        const grid = readMapGrid(rom, layout).grid
        if (!grid) continue
        for (const raw of grid.cells) {
          const id = decodeMapCell(raw).metatileId
          const [address, local] =
            id < split ? [layout.primaryTileset, id] : [layout.secondaryTileset, id - split]
          highest.set(address, Math.max(highest.get(address) ?? -1, local))
        }
      }

      expect(highest.size).toBeGreaterThan(0)
      for (const [address, local] of highest) {
        const entry = counts.get(address)
        if (!entry) continue
        expect(
          entry.metatileCount,
          `0x${address.toString(16)} reports ${entry.metatileCount} metatiles but some map paints local index ${local}`
        ).toBeGreaterThan(local)
      }
    })

    it('agrees with what the layouts say they load', () => {
      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)
      const layout = layoutOf(rom, LITTLEROOT)

      expect(catalog.primary.some((entry) => entry.address === layout.primaryTileset)).toBe(true)
      expect(catalog.secondary.some((entry) => entry.address === layout.secondaryTileset)).toBe(
        true
      )
    })
  })

  describe('the write', () => {
    it('changes the secondary tileset and nothing else in the record', () => {
      const before = layoutOf(rom, LITTLEROOT)
      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)
      const target = catalog.secondary.find((entry) => entry.address !== before.secondaryTileset)!

      const plan = planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        secondary: target.address
      })

      // Eight bytes at most, and four when only one pointer moves.
      expect(plan.changeSet.changedByteCount).toBe(4)

      const after = layoutOf(applyChangeSet(rom, plan.changeSet), LITTLEROOT)
      expect(after.secondaryTileset).toBe(target.address)
      expect(after.primaryTileset).toBe(before.primaryTileset)
      // The grid and the dimensions share the record with the two pointers.
      expect(after.width).toBe(before.width)
      expect(after.height).toBe(before.height)
      expect(after.map).toBe(before.map)
      expect(after.border).toBe(before.border)
    })

    it('measures the map against the pair it would end up with', () => {
      const before = layoutOf(rom, LITTLEROOT)
      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)
      const target = catalog.secondary.find((entry) => entry.address !== before.secondaryTileset)!

      const plan = planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        secondary: target.address
      })

      expect(plan.analysis.cells).toBe(before.width * before.height)
      expect(plan.analysis.primaryCells + plan.analysis.secondaryCells).toBe(plan.analysis.cells)
      expect(plan.borderAnalysis).not.toBeNull()
      // Whether this particular pair breaks anything is the ROM's business, not
      // the test's — what is asserted is that the question was answered.
      expect(plan.analysis.unavailableCells).toBeGreaterThanOrEqual(0)
    })

    it('lists exactly the maps that would be re-tiled', () => {
      const plan = planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        secondary: listTilesets(rom, EMERALD_US_MAP_PROFILE).secondary.find(
          (entry) => entry.address !== layoutOf(rom, LITTLEROOT).secondaryTileset
        )!.address
      })

      expect(plan.affectedMaps).toEqual([LITTLEROOT])
    })
  })

  describe('what it refuses', () => {
    it('refuses a secondary tileset in the primary slot, by name', () => {
      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)
      const aSecondary = catalog.secondary[0]!

      // The game does not check this, so nothing downstream would complain —
      // the map would simply draw with the wrong half of everything.
      expect(() =>
        planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
          key: LITTLEROOT,
          primary: aSecondary.address
        })
      ).toThrow(/declares itself a secondary tileset/u)
    })

    it('refuses a primary tileset in the secondary slot', () => {
      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)
      const aPrimary = catalog.primary[0]!

      expect(() =>
        planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
          key: LITTLEROOT,
          secondary: aPrimary.address
        })
      ).toThrow(/declares itself a primary tileset/u)
    })

    it('refuses an address that is not a tileset', () => {
      expect(() =>
        planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
          key: LITTLEROOT,
          secondary: 0x0900_0000
        })
      ).toThrow(MapTilesetChangeError)
    })

    it('refuses a shared layout until re-tiling every map on it is acknowledged', () => {
      // Found rather than assumed: which layouts are shared is a fact about the
      // ROM, and a hardcoded map key would rot the moment one is edited.
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const byLayout = new Map<number, { group: number; number: number }[]>()
      for (const descriptor of index.maps) {
        byLayout.set(descriptor.header.layout, [
          ...(byLayout.get(descriptor.header.layout) ?? []),
          descriptor.key
        ])
      }
      const shared = [...byLayout.values()].find((keys) => keys.length > 1)!
      const key = shared[0]!

      const catalog = listTilesets(rom, EMERALD_US_MAP_PROFILE)
      const target = catalog.secondary.find(
        (entry) => entry.address !== layoutOf(rom, key).secondaryTileset
      )!

      expect(() =>
        planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, { key, secondary: target.address })
      ).toThrow(/shared with/u)

      // And goes through once it is said out loud, re-tiling all of them.
      const plan = planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
        key,
        secondary: target.address,
        acceptShared: true
      })
      expect(plan.affectedMaps.length).toBe(shared.length)
    })

    it('refuses a change that changes nothing', () => {
      const layout = layoutOf(rom, LITTLEROOT)
      expect(() =>
        planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
          key: LITTLEROOT,
          primary: layout.primaryTileset,
          secondary: layout.secondaryTileset
        })
      ).toThrow(/already draws with those tilesets/u)
    })

    it('refuses a map that is not in the ROM', () => {
      expect(() =>
        planMapTilesetChange(rom, EMERALD_US_MAP_PROFILE, {
          key: { group: 99, number: 99 },
          secondary: 0x0834_0000
        })
      ).toThrow(MapTilesetChangeError)
    })
  })
})
