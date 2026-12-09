import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex, type MapEvents } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { isPayloadRefusal, planOwnedPayload, type OwnedPayloadOptions } from './owned-payload'
import { planMapEventAdd } from './map-event-add'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Adding an event, against a real ROM.
 *
 * The pure array arithmetic is tested in `packages/rom-maps`. What only a ROM
 * can show is that the whole operation composes: allocation lands somewhere
 * real, the pointer and the count agree afterwards, the ordinary reader sees the
 * new record, and the other three arrays are untouched.
 */
describe.skipIf(!romPath)('adding an event to a real map', () => {
  let rom: RomImage
  let options: OwnedPayloadOptions

  /** The allocator's view of one image, which every plan needs. */
  function optionsFor(image: RomImage): OwnedPayloadOptions {
    const claimed = collectClaimedSpans(image, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(image)

    return {
      claimed,
      scriptOperandOffsets: collectScriptOperandOffsets(image, {
        mapProfile: EMERALD_US_MAP_PROFILE
      }).offsets,
      pointerScan,
      survey: surveyFreeSpace(image, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  }

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    options = optionsFor(rom)
  })

  /** Littleroot Town, which has people, warps, and signs already. */
  const LITTLEROOT = { group: 0, number: 9 }

  it('adds a person and the ordinary reader sees it', () => {
    const before = readMapEvents(
      rom,
      readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header
    )

    const outcome = planMapEventAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: LITTLEROOT,
        kind: 'object',
        // No local id: the domain picks a free one. Naming `count + 1` here was
        // the same mistake the renderer used to make, and on a map whose ids
        // have gaps it asks for one somebody already has.
        values: { graphicsId: 7, x: 5, y: 6, elevation: 3 },
        policy: 'exclusive'
      },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    const after = readMapEvents(
      applyChangeSet(rom, outcome.plan.changeSet),
      readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header
    )

    expect(after.objects.length).toBe(before.objects.length + 1)
    const added = after.objects[after.objects.length - 1]
    expect(added.x).toBe(5)
    expect(added.y).toBe(6)
    expect(added.graphicsId).toBe(7)
    expect(added.elevation).toBe(3)
  })

  it('leaves every other array exactly as it was', () => {
    // The claim this operation makes is that it moves one array. Four arrays
    // share a header, and a wrong offset would quietly repoint a neighbour.
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!
    const before = readMapEvents(rom, descriptor.header)

    const outcome = planMapEventAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, kind: 'warp', values: { x: 1, y: 2 }, policy: 'exclusive' },
      options
    )
    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    const after = readMapEvents(applyChangeSet(rom, outcome.plan.changeSet), descriptor.header)

    expect(after.warps.length).toBe(before.warps.length + 1)
    expect(after.objects.length).toBe(before.objects.length)
    expect(after.coordEvents.length).toBe(before.coordEvents.length)
    expect(after.bgEvents.length).toBe(before.bgEvents.length)
    expect(after.objects.map((o) => o.recordOffset)).toEqual(
      before.objects.map((o) => o.recordOffset)
    )
  })

  it('appends rather than inserting, so existing warps keep their numbers', () => {
    // Every warp elsewhere in the game addresses this map's warps by index.
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!
    const before = readMapEvents(rom, descriptor.header)

    const outcome = planMapEventAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, kind: 'warp', values: { x: 9, y: 9 }, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const after = readMapEvents(applyChangeSet(rom, outcome.plan.changeSet), descriptor.header)

    before.warps.forEach((warp, index) => {
      expect(after.warps[index].x).toBe(warp.x)
      expect(after.warps[index].y).toBe(warp.y)
      expect(after.warps[index].destinationWarpId).toBe(warp.destinationWarpId)
    })
  })

  it('leaves the old array where it was', () => {
    // The mover releases rather than blanks: a reference this tool failed to
    // find still reads what it always read.
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!
    const before = readMapEvents(rom, descriptor.header)
    const firstObjectAt = before.objects[0].recordOffset
    const original = rom.readBytes(firstObjectAt, 24)

    const outcome = planMapEventAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, kind: 'object', values: {}, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const applied = applyChangeSet(rom, outcome.plan.changeSet)
    expect([...applied.readBytes(firstObjectAt, 24)]).toEqual([...original])
  })

  it('refuses a field the record does not have', () => {
    const outcome = planMapEventAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, kind: 'warp', values: { graphicsId: 3 }, policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.detail).toMatch(/no graphicsId field/u)
  })

  it('refuses a map that is not in the ROM', () => {
    const outcome = planMapEventAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: { group: 99, number: 99 }, kind: 'object', values: {}, policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
  })

  // Four adds, and each one re-surveys the whole ROM so it sees the previous
  // one's allocation — four claimed-span collections, four pointer scans, four
  // free-space surveys. That is the point of the test and it is genuinely slow,
  // so it gets a timeout that reflects the work rather than the default.
  it('adds to all four arrays of one map without them interfering', { timeout: 30_000 }, () => {
    // Applied in sequence against the growing image, which is what a session
    // does. Each add has to see the previous one's pointer and count.
    let image = rom
    for (const kind of ['object', 'warp', 'coord', 'background'] as const) {
      const outcome = planMapEventAdd(
        image,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, kind, values: { x: 3, y: 4 }, policy: 'exclusive' },
        optionsFor(image)
      )
      if (isPayloadRefusal(outcome)) throw new Error(`${kind}: ${outcome.refusal.detail}`)
      image = applyChangeSet(image, outcome.plan.changeSet)
    }

    const descriptor = readMapIndex(image, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!
    const before = readMapEvents(rom, descriptor.header)
    const after = readMapEvents(image, descriptor.header)

    expect(after.objects.length).toBe(before.objects.length + 1)
    expect(after.warps.length).toBe(before.warps.length + 1)
    expect(after.coordEvents.length).toBe(before.coordEvents.length + 1)
    expect(after.bgEvents.length).toBe(before.bgEvents.length + 1)
    expect(after.issues).toEqual([])
  })

  /**
   * The first record of a kind, where there is no array yet.
   *
   * Every test above adds to an array that already exists, and Littleroot has
   * all four — so the whole empty case went uncovered until somebody copied a
   * route into map 27.0, which is one of the seven maps Emerald ships with no
   * events at all, and found they could not put a single person on it.
   *
   * It was not a refusal. `planOwnedPayload` handed the zero-length source to
   * `referencesTo`, which rejects an empty span, and the RangeError came out of
   * the operation. 996 of the 2072 (map, kind) pairs in this ROM were in that
   * state — including all 381 maps with no signs.
   */
  describe('the first record of its kind', () => {
    /** One of the seven maps with no events of any kind in vanilla Emerald. */
    const BLANK = { group: 24, number: 50 }

    it.each(['object', 'warp', 'coord', 'background'] as const)(
      'creates the %s array from nothing',
      (kind) => {
        const before = readMapEvents(
          rom,
          readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(BLANK)!.header
        )
        expect(countOf(before, kind)).toBe(0)

        const outcome = planMapEventAdd(
          rom,
          EMERALD_US_MAP_PROFILE,
          { key: BLANK, kind, values: { x: 3, y: 4 }, policy: 'exclusive' },
          options
        )

        if (isPayloadRefusal(outcome)) throw new Error(`${kind}: ${outcome.refusal.detail}`)

        // Creation is always a relocation: there is no span to write into.
        expect(outcome.plan.strategy).toBe('relocated')

        const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(BLANK)!
        const after = readMapEvents(applyChangeSet(rom, outcome.plan.changeSet), descriptor.header)

        expect(countOf(after, kind)).toBe(1)
        expect(after.issues).toEqual([])
        // The other three arrays were null before and must still be empty —
        // one null pointer written to the wrong slot would be invisible here
        // in any other form.
        for (const other of ['object', 'warp', 'coord', 'background'] as const) {
          if (other !== kind) expect(countOf(after, other)).toBe(0)
        }
      }
    )

    it('refuses when no pointer was declared to own the new array', () => {
      // Not reachable through `planMapEventAdd`, which always declares one, so
      // it is asserted where the rule lives. A payload nothing points at is
      // bytes nobody reads.
      const outcome = planOwnedPayload<number>(
        rom,
        {
          source: { start: 0x53ddc0, length: 0 },
          payload: Uint8Array.from([1, 2, 3, 4]),
          owners: [],
          impact: {
            consumers: [{ id: 'x', describedBy: 'the only reader' }],
            requestedConsumer: { id: 'x', describedBy: 'the only reader' },
            policy: 'exclusive'
          },
          decode: () => 0,
          intended: 0,
          differences: () => [],
          describedBy: 'an unowned payload'
        },
        options
      )

      expect(isPayloadRefusal(outcome)).toBe(true)
      if (!isPayloadRefusal(outcome)) return
      expect(outcome.refusal.reason).toBe('no-known-referrer')
      expect(outcome.refusal.detail).toMatch(/no pointer was declared to own it/u)
    })
  })
})

/** How many records of a kind a decoded bundle holds. */
function countOf(events: MapEvents, kind: 'object' | 'warp' | 'coord' | 'background'): number {
  switch (kind) {
    case 'object':
      return events.objects.length
    case 'warp':
      return events.warps.length
    case 'coord':
      return events.coordEvents.length
    case 'background':
      return events.bgEvents.length
  }
}
