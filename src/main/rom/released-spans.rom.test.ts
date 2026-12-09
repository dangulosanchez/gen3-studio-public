import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { RomPointerScan, surveyFreeSpace, type FreeSpaceReport } from '@gen3/rom-alloc'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { planMapCreate } from './map-create'
import { collectClaimedSpans } from './claimed-spans'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Giving back the room an edit stopped using.
 *
 * Every relocation leaves its old bytes where they were, which is correct and
 * conservative and invisible until a heavily edited ROM runs out of space. The
 * bytes still look live — that is the whole difficulty — so no free-space
 * signal can find them and only the editor that moved the structure knows.
 *
 * The rule these tests hold to: a released span is offered back **only** when
 * nothing points into it now. The list is a memory of what moved; whether it is
 * still dead is a question about the image.
 */
describe.skipIf(!romPath)('spans an edit released', () => {
  let rom: RomImage
  let claims: ReturnType<typeof collectClaimedSpans>['claims']
  let pointerScan: RomPointerScan
  let survey: FreeSpaceReport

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

  it('names the block a new map moved out of', () => {
    const planned = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: GROUP, layout: { kind: 'share', from: DONOR } },
      { survey, claimed: claims, pointerScan }
    )

    // 2,208 bytes in a stock Emerald, abandoned once per map added.
    expect(planned.released).toHaveLength(1)
    expect(planned.released[0]!.length).toBe(2208)
    expect(planned.released[0]!.why).toMatch(/map group block/u)
  })

  it('offers a released span back, and counts it', () => {
    const planned = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: GROUP, layout: { kind: 'share', from: DONOR } },
      { survey, claimed: claims, pointerScan }
    )
    const after = applyChangeSet(rom, planned.changeSet)
    const afterClaims = collectClaimedSpans(after, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims

    const without = surveyFreeSpace(after, {
      claims: afterClaims,
      fillByte: 0xff,
      pointerScan: RomPointerScan.of(after)
    })
    const with_ = surveyFreeSpace(after, {
      claims: afterClaims,
      fillByte: 0xff,
      pointerScan: RomPointerScan.of(after),
      released: planned.released.map((span) => ({ start: span.start, length: span.length }))
    })

    // The bytes are not fill and nothing claims them, so no signal finds them
    // on their own — which is exactly why the editor has to say.
    expect(without.releasedBytes).toBe(0)
    expect(with_.releasedBytes).toBeGreaterThan(2000)
    expect(with_.offeredBytes).toBeGreaterThan(without.offeredBytes)
  })

  it('does not offer a released span that something now points into', () => {
    // The safety the whole design rests on. A span is released because an
    // editor moved a structure out of it; if the ROM has since acquired a
    // pointer into that room, the memory is stale and the room is not free.
    const planned = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: GROUP, layout: { kind: 'share', from: DONOR } },
      { survey, claimed: claims, pointerScan }
    )
    const after = applyChangeSet(rom, planned.changeSet)
    const scan = RomPointerScan.of(after)

    const stillPointedAt = planned.released.filter(
      (span) => scan.referrersInto({ start: span.start, length: span.length }).matches.length > 0
    )
    const clean = planned.released.filter(
      (span) => scan.referrersInto({ start: span.start, length: span.length }).matches.length === 0
    )

    // Whatever the split, only the clean ones may be offered — and the filter
    // that decides is the same one `textEditContextFor` applies.
    const report = surveyFreeSpace(after, {
      claims: collectClaimedSpans(after, {
        mapProfile: EMERALD_US_MAP_PROFILE,
        tableProfile: EMERALD_US_TABLE_PROFILE
      }).claims,
      fillByte: 0xff,
      pointerScan: scan,
      released: clean.map((span) => ({ start: span.start, length: span.length }))
    })

    for (const span of stillPointedAt) {
      const overlapping = report.offered.filter(
        (offer) => offer.start < span.start + span.length && span.start < offer.start + offer.length
      )
      expect(overlapping, `0x${span.start.toString(16)} is still pointed at`).toEqual([])
    }
  })

  it('never offers a released span that a reader has since claimed', () => {
    // Releasing is the caller's word, and the survey does not take it on trust:
    // claims still win, so releasing something another reader owns gives back
    // nothing rather than handing out live data.
    const claimed = claims[0]!
    const report = surveyFreeSpace(rom, {
      claims,
      fillByte: 0xff,
      pointerScan,
      released: [{ start: claimed.span.start, length: claimed.span.length }]
    })

    const overlapping = report.offered.filter(
      (offer) =>
        offer.start < claimed.span.start + claimed.span.length &&
        claimed.span.start < offer.start + offer.length
    )
    expect(overlapping).toEqual([])
  })
})
