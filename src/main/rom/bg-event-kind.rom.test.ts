import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, mapKeyToString, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { BgEventKindError, planBgEventKind } from './bg-event-kind'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Turning a sign into a buried item, and back.
 *
 * The record is twelve bytes with a union in it, so the interesting cases are
 * the ones that cross between what the union means — and the ones that do not,
 * because a sign changing which way it must be read keeps its script.
 */
describe.skipIf(!romPath)('changing what a background event is', () => {
  let rom: RomImage

  /** A map with both a sign and a buried item, found rather than assumed. */
  let signAt: { key: { group: number; number: number }; index: number }
  let itemAt: { key: { group: number; number: number }; index: number }

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    for (const descriptor of readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps) {
      const events = readMapEvents(rom, descriptor.header)
      events.bgEvents.forEach((event, index) => {
        if (!signAt && event.type === 'script') signAt = { key: descriptor.key, index }
        if (!itemAt && event.type === 'hidden-item') itemAt = { key: descriptor.key, index }
      })
      if (signAt && itemAt) break
    }
    expect(signAt, 'no sign found in this ROM').toBeDefined()
    expect(itemAt, 'no hidden item found in this ROM').toBeDefined()
  })

  function bgEventAt(image: RomImage, at: typeof signAt) {
    const descriptor = readMapIndex(image, EMERALD_US_MAP_PROFILE).get(at.key)!
    return readMapEvents(image, descriptor.header).bgEvents[at.index]!
  }

  it('turns a sign into a hidden item, clearing what the old kind kept', () => {
    const before = bgEventAt(rom, signAt)
    expect(before.type).toBe('script')

    const planned = planBgEventKind(rom, EMERALD_US_MAP_PROFILE, {
      key: signAt.key,
      index: signAt.index,
      kind: 7
    })

    // The kind byte and the four union bytes. Nothing else.
    expect(planned.changeSet.changedByteCount).toBe(5)
    expect(planned.payloadCleared).toBe(true)
    // The loss is stated in the old kind's terms, because "0x8160000" is not a
    // sentence and "its script at 0x8160000" is.
    expect(planned.discarded).toMatch(/its script at 0x/u)

    const after = bgEventAt(applyChangeSet(rom, planned.changeSet), signAt)
    expect(after.type).toBe('hidden-item')
    expect(after.x).toBe(before.x)
    expect(after.y).toBe(before.y)
    expect(after.elevation).toBe(before.elevation)
    // Cleared rather than carried: a script pointer read as an item id is not
    // a smaller item id, it is nonsense.
    if (after.type === 'hidden-item') {
      expect(after.itemId).toBe(0)
      expect(after.hiddenItemId).toBe(0)
    }
  })

  it('keeps the script when a sign only changes which way it is read', () => {
    // Kinds 0 to 4 are all signs and share the same union member, so this must
    // be one byte and must not touch the pointer.
    const before = bgEventAt(rom, signAt)
    const to = before.kind === 1 ? 2 : 1

    const planned = planBgEventKind(rom, EMERALD_US_MAP_PROFILE, {
      key: signAt.key,
      index: signAt.index,
      kind: to
    })

    expect(planned.changeSet.changedByteCount).toBe(1)
    expect(planned.payloadCleared).toBe(false)
    expect(planned.discarded).toBe('')

    const after = bgEventAt(applyChangeSet(rom, planned.changeSet), signAt)
    expect(after.type).toBe('script')
    if (after.type === 'script' && before.type === 'script') {
      expect(after.script).toBe(before.script)
    }
  })

  it('turns a hidden item into a sign', () => {
    const planned = planBgEventKind(rom, EMERALD_US_MAP_PROFILE, {
      key: itemAt.key,
      index: itemAt.index,
      kind: 0
    })
    expect(planned.discarded).toMatch(/item \d+/u)

    const after = bgEventAt(applyChangeSet(rom, planned.changeSet), itemAt)
    expect(after.type).toBe('script')
    // A cleared union reads as "no script", which is a real and honest state:
    // the event does nothing until one is pointed at it.
    if (after.type === 'script') expect(after.script).toBe(0)
  })

  it('names what it was and what it became, for the sentence the panel shows', () => {
    const planned = planBgEventKind(rom, EMERALD_US_MAP_PROFILE, {
      key: signAt.key,
      index: signAt.index,
      kind: 7
    })
    expect(planned.toLabel).toBe('Hidden item')
    expect(planned.fromLabel).toMatch(/^Sign/u)
  })

  describe('what it refuses', () => {
    it('refuses a kind the game does not understand', () => {
      // 5 and 6 have no name in the reference build and no handler in the
      // game, so offering them would be offering a broken map.
      for (const kind of [5, 6, 9, 255]) {
        expect(() =>
          planBgEventKind(rom, EMERALD_US_MAP_PROFILE, {
            key: signAt.key,
            index: signAt.index,
            kind
          })
        ).toThrow(BgEventKindError)
      }
    })

    it('refuses a change that changes nothing', () => {
      const before = bgEventAt(rom, signAt)
      expect(() =>
        planBgEventKind(rom, EMERALD_US_MAP_PROFILE, {
          key: signAt.key,
          index: signAt.index,
          kind: before.kind
        })
      ).toThrow(/already what this event is/u)
    })

    it('refuses an event that is not there', () => {
      expect(() =>
        planBgEventKind(rom, EMERALD_US_MAP_PROFILE, { key: signAt.key, index: 99, kind: 7 })
      ).toThrow(BgEventKindError)
    })

    it('refuses a map that is not there', () => {
      expect(() =>
        planBgEventKind(rom, EMERALD_US_MAP_PROFILE, {
          key: { group: 99, number: 9 },
          index: 0,
          kind: 7
        })
      ).toThrow(new RegExp(mapKeyToString({ group: 99, number: 9 }), 'u'))
    })
  })
})
