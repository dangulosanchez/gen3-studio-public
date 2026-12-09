import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  layoutForMap,
  readGridAtOffset,
  readMapIndex,
  readMapLayoutTable,
  type MapKey
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { mapsSharingLayout, planMapLayoutDetach } from './map-layout-detach'
import { collectClaimedSpans } from './claimed-spans'

const romPath = process.env['GEN3_EMERALD_ROM']

/** `u16 mapLayoutId`, which is what the running game actually resolves. */
const HEADER_LAYOUT_ID_OFFSET = 0x12

/**
 * Giving one map its own copy of a shared layout.
 *
 * The failure this operation exists to avoid is not a crash. It is a detach
 * that looks perfect in the editor and changes nothing in the game, because
 * `LoadCurrentMapData` throws away the header's layout *pointer* and resolves
 * `gMapLayouts[mapLayoutId - 1]` instead. So the assertions here are mostly
 * about the two fields agreeing.
 */
describe.skipIf(!romPath)('detaching a shared layout', () => {
  let rom: RomImage

  function optionsFor(image: RomImage): OwnedPayloadOptions {
    const claimed = collectClaimedSpans(image, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(image)
    return {
      claimed,
      pointerScan,
      survey: surveyFreeSpace(image, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  }

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  /** A map in the largest sharing group, so detaching leaves many behind. */
  function sharedMap(): { readonly key: MapKey; readonly groupSize: number } {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    let best: { key: MapKey; groupSize: number } | null = null
    for (const descriptor of index.maps) {
      const size = mapsSharingLayout(index.maps, descriptor.header.layout).length
      if (size > 1 && (!best || size > best.groupSize)) {
        best = { key: descriptor.key, groupSize: size }
      }
    }
    expect(best, 'no map shares a layout').not.toBeNull()
    return best!
  }

  it('vanilla never disagrees about a map layout, which is the invariant to keep', () => {
    // Both fields are live: the id is what the map the player stands on
    // resolves, and the pointer is what a *neighbouring* map reads through
    // GetMapHeaderFromConnection for its geometry.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const space = new GbaAddressSpace(rom.size)
    const disagreements: string[] = []

    for (const descriptor of index.maps) {
      const at = space.tryToOffset(descriptor.headerAddress)
      if (at === null) continue
      const id = rom.readU16LE(at + HEADER_LAYOUT_ID_OFFSET)
      const viaId = id > 0 ? layouts.layouts[id - 1] : null
      const viaPointer = layoutForMap(layouts, descriptor.header)
      if (viaId && viaPointer && viaId.map !== viaPointer.map) {
        disagreements.push(`${descriptor.key.group}.${descriptor.key.number}`)
      }
    }

    expect(disagreements).toEqual([])
  })

  it('gives the map its own layout at a new id, and moves both header fields', () => {
    const { key } = sharedMap()
    const before = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(key)!
    const space = new GbaAddressSpace(rom.size)
    const beforeId = rom.readU16LE(
      space.tryToOffset(before.headerAddress)! + HEADER_LAYOUT_ID_OFFSET
    )

    const planned = planMapLayoutDetach(rom, EMERALD_US_MAP_PROFILE, { key }, optionsFor(rom))
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)
    expect(planned.detached).not.toBeNull()

    const applied = applyChangeSet(rom, planned.detached!.changeSet)
    const after = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(key)!
    const afterId = applied.readU16LE(
      space.tryToOffset(after.headerAddress)! + HEADER_LAYOUT_ID_OFFSET
    )

    expect(after.header.layout).not.toBe(before.header.layout)
    expect(afterId).not.toBe(beforeId)
    expect(afterId).toBe(planned.detached!.layoutId)
  })

  it('leaves the id and the pointer resolving to the same layout', () => {
    // The whole point. A detach that moved only the pointer would pass every
    // other assertion here and do nothing in game.
    const { key } = sharedMap()
    const planned = planMapLayoutDetach(rom, EMERALD_US_MAP_PROFILE, { key }, optionsFor(rom))
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

    const applied = applyChangeSet(rom, planned.detached!.changeSet)
    const descriptor = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(key)!
    const layouts = readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE)
    const space = new GbaAddressSpace(applied.size)
    const id = applied.readU16LE(
      space.tryToOffset(descriptor.headerAddress)! + HEADER_LAYOUT_ID_OFFSET
    )

    const viaId = layouts.layouts[id - 1]
    const viaPointer = layoutForMap(layouts, descriptor.header)
    expect(viaId).toBeTruthy()
    expect(viaPointer).toBeTruthy()
    expect(viaId!.map).toBe(viaPointer!.map)
    // The only note left should be the table reporting where it moved to.
    expect(layouts.issues.filter((issue) => !issue.detail.startsWith('Relocated to '))).toEqual([])
  })

  it('copies the grid rather than aliasing it, cell for cell', () => {
    const { key } = sharedMap()
    const layoutsBefore = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const original = layoutForMap(
      layoutsBefore,
      readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(key)!.header
    )!

    const planned = planMapLayoutDetach(rom, EMERALD_US_MAP_PROFILE, { key }, optionsFor(rom))
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

    const applied = applyChangeSet(rom, planned.detached!.changeSet)
    const detached = layoutForMap(
      readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE),
      readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(key)!.header
    )!

    expect(detached.map).not.toBe(original.map)
    expect(detached.width).toBe(original.width)
    expect(detached.height).toBe(original.height)
    expect(detached.primaryTileset).toBe(original.primaryTileset)
    expect(detached.secondaryTileset).toBe(original.secondaryTileset)
    // The border is shared on purpose: read-only art with no per-map state.
    expect(detached.border).toBe(original.border)

    const space = new GbaAddressSpace(applied.size)
    const was = readGridAtOffset(
      applied,
      space.tryToOffset(original.map)!,
      original.width,
      original.height,
      'original'
    )
    const now = readGridAtOffset(
      applied,
      space.tryToOffset(detached.map)!,
      detached.width,
      detached.height,
      'detached'
    )
    expect(was.grid).toBeTruthy()
    expect(now.grid).toBeTruthy()
    expect([...now.grid!.toBytes()]).toEqual([...was.grid!.toBytes()])
  })

  it('leaves every map it used to share with exactly where it was', () => {
    const { key, groupSize } = sharedMap()
    expect(groupSize).toBeGreaterThan(1)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const before = index.get(key)!
    const others = mapsSharingLayout(index.maps, before.header.layout).filter(
      (candidate) => candidate.group !== key.group || candidate.number !== key.number
    )

    const planned = planMapLayoutDetach(rom, EMERALD_US_MAP_PROFILE, { key }, optionsFor(rom))
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)
    expect(planned.detached!.stillSharing.length).toBe(others.length)

    const applied = applyChangeSet(rom, planned.detached!.changeSet)
    const space = new GbaAddressSpace(applied.size)
    for (const other of others) {
      const stayed = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(other)!
      expect(stayed.header.layout).toBe(before.header.layout)
      expect(
        applied.readU16LE(space.tryToOffset(stayed.headerAddress)! + HEADER_LAYOUT_ID_OFFSET)
      ).toBe(rom.readU16LE(space.tryToOffset(stayed.headerAddress)! + HEADER_LAYOUT_ID_OFFSET))
    }
  })

  it('leaves every other layout in the table resolving to what it did', () => {
    // An id is an index. A table that shifted would renumber the world.
    const { key } = sharedMap()
    const before = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)

    const planned = planMapLayoutDetach(rom, EMERALD_US_MAP_PROFILE, { key }, optionsFor(rom))
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

    const after = readMapLayoutTable(
      applyChangeSet(rom, planned.detached!.changeSet),
      EMERALD_US_MAP_PROFILE
    )
    expect(after.layouts.length).toBe(before.layouts.length + 1)
    before.layouts.forEach((entry, at) => {
      if (!entry) return
      expect(after.layouts[at]!.map).toBe(entry.map)
      expect(after.layouts[at]!.width).toBe(entry.width)
    })
  })

  it('detaches twice without the second overwriting the first', () => {
    // The bug the measured extent exists to prevent. With the table length taken
    // from the profile, both detaches compute the same new id and the second map
    // silently steals the first one's layout.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const first = sharedMap().key
    const group = mapsSharingLayout(index.maps, index.get(first)!.header.layout)
    const second = group.find((key) => key.group !== first.group || key.number !== first.number)!

    const one = planMapLayoutDetach(rom, EMERALD_US_MAP_PROFILE, { key: first }, optionsFor(rom))
    if (isPayloadRefusal(one.outcome)) throw new Error(one.outcome.refusal.detail)
    const afterOne = applyChangeSet(rom, one.detached!.changeSet)

    const two = planMapLayoutDetach(
      afterOne,
      EMERALD_US_MAP_PROFILE,
      { key: second },
      optionsFor(afterOne)
    )
    if (isPayloadRefusal(two.outcome)) throw new Error(two.outcome.refusal.detail)
    expect(two.detached!.layoutId).toBe(one.detached!.layoutId + 1)

    const afterTwo = applyChangeSet(afterOne, two.detached!.changeSet)
    const layouts = readMapLayoutTable(afterTwo, EMERALD_US_MAP_PROFILE)
    const space = new GbaAddressSpace(afterTwo.size)
    const finalIndex = readMapIndex(afterTwo, EMERALD_US_MAP_PROFILE)

    const layoutOf = (key: MapKey): number => {
      const descriptor = finalIndex.get(key)!
      const id = afterTwo.readU16LE(
        space.tryToOffset(descriptor.headerAddress)! + HEADER_LAYOUT_ID_OFFSET
      )
      return layouts.layouts[id - 1]!.map
    }

    // Three distinct grids: the two detached maps and the group they left.
    const stillShared = group.find(
      (key) =>
        (key.group !== first.group || key.number !== first.number) &&
        (key.group !== second.group || key.number !== second.number)
    )
    expect(layoutOf(first)).not.toBe(layoutOf(second))
    if (stillShared) {
      expect(layoutOf(stillShared)).not.toBe(layoutOf(first))
      expect(layoutOf(stillShared)).not.toBe(layoutOf(second))
    }
  })

  it('refuses a map that already has its layout to itself', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const sole = index.maps.find(
      (descriptor) => mapsSharingLayout(index.maps, descriptor.header.layout).length === 1
    )
    expect(sole).toBeDefined()

    const planned = planMapLayoutDetach(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: sole!.key },
      optionsFor(rom)
    )
    expect(isPayloadRefusal(planned.outcome)).toBe(true)
    if (!isPayloadRefusal(planned.outcome)) return
    expect(planned.outcome.refusal.detail).toMatch(/already has its layout to itself/u)
  })
})
