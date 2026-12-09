import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { RomPointerScan, surveyFreeSpace, type FreeSpaceReport } from '@gen3/rom-alloc'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { planMapCreate } from './map-create'
import { collectClaimedSpans } from './claimed-spans'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Keeping new bytes above a line the hacker drew.
 *
 * XSE's `#dynamic`, which every Gen 3 hacker already thinks in: reserve the
 * game as shipped and put everything you add above some offset. The allocator
 * has supported a floor since it was written and nothing ever passed one, so
 * every operation quietly allocated into the largest run it could find — which
 * on an expanded ROM is frequently a gap somebody was saving.
 *
 * Asserted through a whole operation rather than the allocator alone, because
 * the allocator was never the part that was broken.
 */
describe.skipIf(!romPath)('allocating above a floor', () => {
  let rom: RomImage
  let survey: FreeSpaceReport
  let claims: ReturnType<typeof collectClaimedSpans>['claims']
  let pointerScan: RomPointerScan

  const DONOR = { group: 1, number: 0 }
  const GROUP = 27

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    pointerScan = RomPointerScan.of(rom)
    survey = surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
  })

  /** Where a map's bytes land when nothing constrains them. */
  function placeWithout(): number {
    return planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: GROUP, layout: { kind: 'share', from: DONOR } },
      { survey, claimed: claims, pointerScan }
    ).blockMovedTo
  }

  /**
   * A floor four bytes above wherever the allocation would land by itself.
   *
   * Deliberately minimal, after three attempts to pick something bigger each
   * proved nothing. Emerald's free tail is thousands of small windows, so a
   * round number sat below the natural placement; `natural + 0x20000` left the
   * largest run above it too small to hold the layout table; and the largest
   * run turned out to *be* the natural placement, since best-fit picks it when
   * nothing smaller will do. Four bytes past the answer is the one floor that
   * is guaranteed both to move the result and to leave room for it.
   */
  function justAboveNatural(): number {
    return placeWithout() + 4
  }

  it('puts every byte it writes above the floor', () => {
    const floor = justAboveNatural()
    const planned = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: GROUP, layout: { kind: 'share', from: DONOR } },
      { survey, claimed: claims, pointerScan, minOffset: floor }
    )

    // Everything except the writes that repoint structures already in place —
    // the gMapGroups reference, which is by definition where it already was.
    const repointed = new Set([
      ...EMERALD_US_MAP_PROFILE.roots.mapLayouts.referenceSites,
      ...EMERALD_US_MAP_PROFILE.roots.mapGroups.referenceSites
    ])
    const allocated = planned.changeSet.patches.filter((patch) => !repointed.has(patch.offset))

    expect(allocated.length).toBeGreaterThan(0)
    for (const patch of allocated) {
      expect(patch.offset, `a patch at 0x${patch.offset.toString(16)}`).toBeGreaterThanOrEqual(
        floor
      )
    }
  })

  it('moves the allocation, rather than the floor happening to sit below it', () => {
    // The control the assertion above needs, or it would pass on any ROM whose
    // free space starts above the floor anyway.
    const floor = justAboveNatural()
    const floored = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: GROUP, layout: { kind: 'share', from: DONOR } },
      { survey, claimed: claims, pointerScan, minOffset: floor }
    ).blockMovedTo

    expect(placeWithout()).not.toBe(floored)
    expect(floored).toBeGreaterThanOrEqual(floor)
  })

  it('refuses, naming the size it could not place, when the floor leaves no room', () => {
    // A floor past the end of the ROM is the clearest form of "you have asked
    // for somewhere that does not exist".
    expect(() =>
      planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        { group: GROUP, layout: { kind: 'share', from: DONOR } },
        { survey, claimed: claims, pointerScan, minOffset: rom.size - 8 }
      )
    ).toThrow(/No room for/u)
  })
})
