import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { RomPointerScan, surveyFreeSpace, type FreeSpaceReport } from '@gen3/rom-alloc'
import {
  decodeMapCell,
  EMERALD_US_MAP_PROFILE,
  layoutForMap,
  measureGroupExtents,
  readMapEvents,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  readTilesetPair,
  renderMapRgba
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { MapCreateError, planMapCreate, type MapCreateOptions } from './map-create'
import { collectClaimedSpans } from './claimed-spans'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Adding a map, against a real ROM.
 *
 * The write is small; what it moves is not. Every map in the game is found
 * through the block this relocates, so the assertions are mostly about the 518
 * maps that were already there rather than the one being added — a map creator
 * that loses a town is worse than no map creator.
 */
describe.skipIf(!romPath)('adding a map', () => {
  let rom: RomImage
  let options: MapCreateOptions

  /** Brendan's house 1F: small, indoors, its own layout. */
  const DONOR = { group: 1, number: 0 }
  const LITTLEROOT = { group: 0, number: 9 }
  const PROTOTYPE_GROUP = 27

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    const survey: FreeSpaceReport = surveyFreeSpace(rom, {
      claims,
      fillByte: 0xff,
      pointerScan
    })
    options = { survey, claimed: claims, pointerScan }
  })

  it('adds a map on the end of its group and keeps every other map exactly where it was', () => {
    const before = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const planned = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: PROTOTYPE_GROUP, layout: { kind: 'share', from: DONOR } },
      options
    )

    // Its number is its index, so it lands after what was already there.
    expect(planned.key).toEqual({ group: PROTOTYPE_GROUP, number: 2 })

    const after = readMapIndex(applyChangeSet(rom, planned.changeSet), EMERALD_US_MAP_PROFILE)
    expect(after.maps).toHaveLength(before.maps.length + 1)
    expect(after.issues).toEqual([])

    // The block that moved is how every map is found. Nothing else may shift.
    for (const original of before.maps) {
      expect(
        after.get(original.key)?.headerAddress,
        `map ${original.key.group}.${original.key.number}`
      ).toBe(original.headerAddress)
    }
  })

  it('leaves the group arrays packed, so the next map can be added too', () => {
    // The property the whole feature rests on: relocating the block must not
    // cost the measurement that made relocating it possible.
    const first = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: PROTOTYPE_GROUP, layout: { kind: 'share', from: DONOR } },
      options
    )
    const once = applyChangeSet(rom, first.changeSet)

    const measured = measureGroupExtents(once, EMERALD_US_MAP_PROFILE)
    expect(measured.packedBlock).not.toBeNull()
    expect(measured.groups.find((group) => group.index === PROTOTYPE_GROUP)?.count).toBe(3)
    expect(readMapIndex(once, EMERALD_US_MAP_PROFILE).maps).toHaveLength(519)

    // And again, on the ROM the first one produced.
    const claims = collectClaimedSpans(once, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(once)
    const second = planMapCreate(
      once,
      EMERALD_US_MAP_PROFILE,
      { group: PROTOTYPE_GROUP, layout: { kind: 'share', from: DONOR } },
      {
        survey: surveyFreeSpace(once, { claims, fillByte: 0xff, pointerScan }),
        claimed: claims,
        pointerScan
      }
    )
    expect(second.key).toEqual({ group: PROTOTYPE_GROUP, number: 3 })

    const twice = applyChangeSet(once, second.changeSet)
    expect(readMapIndex(twice, EMERALD_US_MAP_PROFILE).maps).toHaveLength(520)
    expect(measureGroupExtents(twice, EMERALD_US_MAP_PROFILE).packedBlock).not.toBeNull()
  })

  it('renders, because a map that cannot be drawn is not a map', () => {
    const planned = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: PROTOTYPE_GROUP, layout: { kind: 'share', from: DONOR } },
      options
    )
    const applied = applyChangeSet(rom, planned.changeSet)
    const made = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(planned.key)!
    const layout = layoutForMap(readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE), made.header)!
    const grid = readMapGrid(applied, layout).grid!
    const image = renderMapRgba(
      applied,
      grid,
      readTilesetPair(applied, layout, EMERALD_US_MAP_PROFILE),
      EMERALD_US_MAP_PROFILE
    )

    expect(image.width).toBeGreaterThan(0)
    expect(image.missingMetatiles).toEqual([])
  })

  describe('its layout', () => {
    it('shares the donor’s when asked to, id and pointer together', () => {
      const donor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(DONOR)!
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        { group: PROTOTYPE_GROUP, layout: { kind: 'share', from: DONOR } },
        options
      )
      const made = readMapIndex(applyChangeSet(rom, planned.changeSet), EMERALD_US_MAP_PROFILE).get(
        planned.key
      )!

      expect(planned.layoutIsPrivate).toBe(false)
      expect(made.header.layoutId).toBe(donor.header.layoutId)
      expect(made.header.layout).toBe(donor.header.layout)
    })

    it('takes a private copy when asked to, without disturbing the donor', () => {
      const donor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(DONOR)!
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        { group: PROTOTYPE_GROUP, layout: { kind: 'copy', from: DONOR } },
        options
      )
      const applied = applyChangeSet(rom, planned.changeSet)
      const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)
      const made = index.get(planned.key)!

      expect(planned.layoutIsPrivate).toBe(true)
      expect(made.header.layoutId).not.toBe(donor.header.layoutId)
      expect(made.header.layout).not.toBe(donor.header.layout)
      // The donor keeps what it had, which is the whole point of a copy.
      expect(index.get(DONOR)!.header.layout).toBe(donor.header.layout)
      expect(index.get(DONOR)!.header.layoutId).toBe(donor.header.layoutId)

      // And the copy resolves through the grown table, not merely by pointer.
      const layouts = readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE)
      expect(layoutForMap(layouts, made.header)).not.toBeNull()
      expect(layoutForMap(layouts, made.header)!.map).not.toBe(
        layoutForMap(layouts, donor.header)!.map
      )
    })
  })

  describe('a blank map', () => {
    it('is the size that was asked for, in the donor’s tilesets', () => {
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          group: PROTOTYPE_GROUP,
          layout: { kind: 'blank', from: DONOR, width: 24, height: 18 }
        },
        options
      )
      const applied = applyChangeSet(rom, planned.changeSet)
      const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)
      const layouts = readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE)
      const made = layoutForMap(layouts, index.get(planned.key)!.header)!
      const donorLayout = layoutForMap(layouts, index.get(DONOR)!.header)!

      expect([made.width, made.height]).toEqual([24, 18])
      expect(planned.width).toBe(24)
      expect(planned.layoutIsPrivate).toBe(true)
      // A layout cannot exist without tilesets, and choosing art is a separate
      // act from choosing a size — so they come from the donor.
      expect(made.primaryTileset).toBe(donorLayout.primaryTileset)
      expect(made.secondaryTileset).toBe(donorLayout.secondaryTileset)
      // The donor keeps its own size, which a shared grid would not allow.
      expect(donorLayout.width).not.toBe(24)
    })

    it('is filled with what the donor is mostly made of, not with void', () => {
      // Metatile 0 is the obvious fill and the wrong one: in Emerald's primary
      // tilesets slot 0 is void, so a "blank" map would be a black rectangle
      // the player cannot stand on. The donor's commonest cell is ground.
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const donorLayout = layoutForMap(
        readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE),
        index.get(DONOR)!.header
      )!
      const donorGrid = readMapGrid(rom, donorLayout).grid!
      const counts = new Map<number, number>()
      for (const raw of donorGrid.cells) counts.set(raw, (counts.get(raw) ?? 0) + 1)
      const commonest = [...counts.entries()].sort((left, right) => right[1] - left[1])[0]![0]

      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        { group: PROTOTYPE_GROUP, layout: { kind: 'blank', from: DONOR, width: 8, height: 6 } },
        options
      )
      const applied = applyChangeSet(rom, planned.changeSet)
      const made = layoutForMap(
        readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE),
        readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(planned.key)!.header
      )!
      const grid = readMapGrid(applied, made).grid!

      expect(grid.cells).toHaveLength(48)
      for (const raw of grid.cells) expect(raw).toBe(commonest)
      // Ground, not a wall: the point of choosing the commonest cell.
      expect(decodeMapCell(commonest).collision).toBe(0)
    })

    it('takes an explicit fill when given one', () => {
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          group: PROTOTYPE_GROUP,
          layout: { kind: 'blank', from: DONOR, width: 4, height: 4, fillMetatileId: 1 }
        },
        options
      )
      const applied = applyChangeSet(rom, planned.changeSet)
      const made = layoutForMap(
        readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE),
        readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(planned.key)!.header
      )!
      const grid = readMapGrid(applied, made).grid!
      for (const raw of grid.cells) expect(decodeMapCell(raw).metatileId).toBe(1)
    })

    it('renders, and asks its tilesets for nothing they do not have', () => {
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        { group: PROTOTYPE_GROUP, layout: { kind: 'blank', from: DONOR, width: 20, height: 20 } },
        options
      )
      const applied = applyChangeSet(rom, planned.changeSet)
      const made = layoutForMap(
        readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE),
        readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(planned.key)!.header
      )!
      const image = renderMapRgba(
        applied,
        readMapGrid(applied, made).grid!,
        readTilesetPair(applied, made, EMERALD_US_MAP_PROFILE),
        EMERALD_US_MAP_PROFILE
      )
      expect(image.width).toBe(20 * 16)
      expect(image.missingMetatiles).toEqual([])
    })

    it('keeps the arrival inside a map smaller than the donor', () => {
      // The donor's doorway can sit outside a grid the author asked to be
      // smaller. Clamped rather than refused: the size asked for matters more
      // than the tile the donor happened to use.
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          group: PROTOTYPE_GROUP,
          layout: { kind: 'blank', from: DONOR, width: 4, height: 4 },
          reachableFrom: { key: LITTLEROOT, warpIndex: 0 }
        },
        options
      )
      expect(planned.arrivesAt).not.toBeNull()
      expect(planned.arrivesAt!.x).toBeLessThan(4)
      expect(planned.arrivesAt!.y).toBeLessThan(4)
    })

    it('refuses a size that is not one', () => {
      for (const size of [0, -4, 4096]) {
        expect(() =>
          planMapCreate(
            rom,
            EMERALD_US_MAP_PROFILE,
            {
              group: PROTOTYPE_GROUP,
              layout: { kind: 'blank', from: DONOR, width: size, height: 8 }
            },
            options
          )
        ).toThrow(/Width must be/u)
      }
    })
  })

  describe('reaching it', () => {
    it('redirects a warp and gives the map one back', () => {
      const before = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          group: PROTOTYPE_GROUP,
          layout: { kind: 'share', from: DONOR },
          reachableFrom: { key: LITTLEROOT, warpIndex: 0 }
        },
        options
      )
      const applied = applyChangeSet(rom, planned.changeSet)
      const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)

      // In: the chosen warp now leads to the new map.
      const littleroot = readMapEvents(applied, index.get(LITTLEROOT)!.header)
      expect(littleroot.warps[0]!.destination).toEqual(planned.key)

      // Out: the new map has a warp back to where it came from.
      const made = readMapEvents(applied, index.get(planned.key)!.header)
      expect(made.warps).toHaveLength(1)
      expect(made.warps[0]!.destination).toEqual(LITTLEROOT)
      expect(made.issues).toEqual([])
      expect(planned.reachableFrom).toContain('0.9')

      // Nothing else about Littleroot changed.
      const wasLittleroot = readMapEvents(rom, before.get(LITTLEROOT)!.header)
      expect(littleroot.objects).toHaveLength(wasLittleroot.objects.length)
      expect(littleroot.warps).toHaveLength(wasLittleroot.warps.length)
    })

    it('puts the way out on a tile the new map actually has', () => {
      // The bug this exists for: the exit warp was placed at the *source*
      // warp's coordinates, which are a position in the map being left, not in
      // the map being made. Redirecting Littleroot's warp 0 at (14, 8) into a
      // room copied from an 11x9 house put the player's arrival tile off the
      // edge of it — and the original test missed it by using one map as both
      // the donor and the warp source, where the two spaces happen to agree.
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          group: PROTOTYPE_GROUP,
          layout: { kind: 'copy', from: DONOR },
          reachableFrom: { key: LITTLEROOT, warpIndex: 0 }
        },
        options
      )
      const applied = applyChangeSet(rom, planned.changeSet)
      const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)
      const made = index.get(planned.key)!
      const layout = layoutForMap(readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE), made.header)!
      const exit = readMapEvents(applied, made.header).warps[0]!

      const source = readMapEvents(rom, index.get(LITTLEROOT)!.header).warps[0]!
      expect(source.x).toBeGreaterThanOrEqual(layout.width) // the trap, still set

      expect(exit.x).toBeLessThan(layout.width)
      expect(exit.y).toBeLessThan(layout.height)
      expect(planned.arrivesAt).toEqual({ x: exit.x, y: exit.y })

      // And it is the donor's own doorway, not an arbitrary tile inside.
      const donorDoor = readMapEvents(rom, index.get(DONOR)!.header).warps[0]!
      expect(exit.x).toBe(donorDoor.x)
      expect(exit.y).toBe(donorDoor.y)
    })

    it('leaves the map unreachable when not asked, rather than inventing a door', () => {
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        { group: PROTOTYPE_GROUP, layout: { kind: 'share', from: DONOR } },
        options
      )
      const applied = applyChangeSet(rom, planned.changeSet)
      const made = readMapEvents(
        applied,
        readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(planned.key)!.header
      )

      expect(planned.reachableFrom).toBeNull()
      expect(made.warps).toHaveLength(0)
      expect(made.objects).toHaveLength(0)
    })
  })

  describe('what it refuses', () => {
    it('refuses a group this ROM does not have', () => {
      expect(() =>
        planMapCreate(
          rom,
          EMERALD_US_MAP_PROFILE,
          { group: 99, layout: { kind: 'share', from: DONOR } },
          options
        )
      ).toThrow(MapCreateError)
    })

    it('refuses a donor map that is not in the ROM', () => {
      expect(() =>
        planMapCreate(
          rom,
          EMERALD_US_MAP_PROFILE,
          { group: PROTOTYPE_GROUP, layout: { kind: 'share', from: { group: 99, number: 9 } } },
          options
        )
      ).toThrow(MapCreateError)
    })

    it('refuses a warp index that does not exist', () => {
      expect(() =>
        planMapCreate(
          rom,
          EMERALD_US_MAP_PROFILE,
          {
            group: PROTOTYPE_GROUP,
            layout: { kind: 'share', from: DONOR },
            reachableFrom: { key: LITTLEROOT, warpIndex: 99 }
          },
          options
        )
      ).toThrow(/has no warp 99/u)
    })
  })
})
