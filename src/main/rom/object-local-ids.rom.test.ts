import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { planMapEventAdd } from './map-event-add'
import { planMapEventRemove } from './map-event-remove'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import { LAST_LOCAL_ID, localIdProblem, localIdsInUse, nextFreeLocalId } from './object-local-ids'
import { romIsCleanEmerald, whyNotClean } from './vanilla-fixture'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Which number a new person answers to.
 *
 * A local ID is identity: every `applymovement`, `hideobjectat` and
 * `turnobject` names an object by it. Two objects sharing one is invisible to
 * every reader and sends half those commands to the wrong person.
 */
describe.skipIf(!romPath)('choosing an object local ID', () => {
  let rom: RomImage
  let options: OwnedPayloadOptions

  /** Littleroot Town, which has people already. */
  const LITTLEROOT = { group: 0, number: 9 }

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

  function eventsOf(image: RomImage): ReturnType<typeof readMapEvents> {
    return readMapEvents(image, readMapIndex(image, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header)
  }

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    options = optionsFor(rom)
  })

  it('fills the gap left by a removal instead of colliding with what is there', () => {
    // The exact reported case. The renderer used to send `count + 1`: remove
    // the middle of [1, 2, 3] and the next person was offered 3, which person 3
    // already holds. Counting is not identity, and the count moves when
    // something is removed while the ids do not.
    const before = eventsOf(rom).objects.map((object) => object.localId)
    expect(before.length).toBeGreaterThan(2)

    // Remove the second person, whatever its id happens to be.
    const removal = planMapEventRemove(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, kind: 'object', index: 1, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(removal)) throw new Error(removal.refusal.detail)
    const afterRemoval = applyChangeSet(rom, removal.plan.changeSet)

    const remaining = eventsOf(afterRemoval).objects.map((object) => object.localId)
    const gap = before.find((id) => !remaining.includes(id))!

    const added = planMapEventAdd(
      afterRemoval,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, kind: 'object', values: { x: 4, y: 4 }, policy: 'exclusive' },
      optionsFor(afterRemoval)
    )
    if (isPayloadRefusal(added)) throw new Error(added.refusal.detail)

    const objects = eventsOf(applyChangeSet(afterRemoval, added.plan.changeSet)).objects
    const chosen = objects[objects.length - 1]!.localId

    // It took the freed number, and nothing on the map holds it twice.
    expect(chosen).toBe(gap)
    expect(new Set(objects.map((o) => o.localId)).size).toBe(objects.length)
  })

  it('never hands out an ID something already holds', () => {
    // The property, independent of which map or which gap.
    const added = planMapEventAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, kind: 'object', values: { x: 3, y: 3 }, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(added)) throw new Error(added.refusal.detail)

    const objects = eventsOf(applyChangeSet(rom, added.plan.changeSet)).objects
    expect(new Set(objects.map((o) => o.localId)).size).toBe(objects.length)
  })

  it('refuses an ID the caller asked for that is already taken', () => {
    // Chosen deliberately rather than silently corrected: an author who types a
    // number is owed a reason, not a different number.
    const taken = eventsOf(rom).objects[0]!.localId
    const outcome = planMapEventAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, kind: 'object', values: { localId: taken }, policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.detail).toMatch(/already belongs to person/u)
    expect(outcome.refusal.detail).toMatch(/scripts address an object by its local id/iu)
  })

  describe('the arithmetic on its own', () => {
    it('takes the smallest free number, not one past the largest', () => {
      // Smallest, so a removal's gap is reused and the same map always offers
      // the same next id rather than drifting toward the 255 ceiling.
      const events = { objects: [{ localId: 1 }, { localId: 3 }] } as never
      expect(nextFreeLocalId(events)).toBe(2)
    })

    it('starts at one, because zero is not a local ID', () => {
      expect(nextFreeLocalId({ objects: [] } as never)).toBe(1)
    })

    it('gives up rather than wrapping when every usable id is spoken for', () => {
      const objects = Array.from({ length: LAST_LOCAL_ID }, (_, at) => ({ localId: at + 1 }))
      expect(nextFreeLocalId({ objects } as never)).toBeNull()
    })

    it('stops below the ids the engine keeps for itself', () => {
      // `event_object_movement.c` refuses to compile if a map's templates could
      // reach LOCALID_CAMERA (127), because an object using one of the special
      // ids "can behave unexpectedly". 127 upward is the camera, the Berry
      // Blender players (236–240) and the player (255).
      expect(LAST_LOCAL_ID).toBe(126)

      const objects = Array.from({ length: LAST_LOCAL_ID - 1 }, (_, at) => ({ localId: at + 1 }))
      expect(nextFreeLocalId({ objects } as never)).toBe(LAST_LOCAL_ID)
    })

    it('names the engine object when a reserved id is asked for', () => {
      const empty = { objects: [] } as never
      expect(localIdProblem(empty, 127)).toMatch(/the camera object/u)
      expect(localIdProblem(empty, 255)).toMatch(/the player/u)
      expect(localIdProblem(empty, 238)).toMatch(/Berry Blender/u)
      expect(localIdProblem(empty, 200)).toMatch(/whole number from 1 to 126/u)
    })

    it('lets an object keep its own ID while it is being edited', () => {
      // Otherwise every edit that touched the field would refuse itself.
      const events = { objects: [{ localId: 1 }, { localId: 2 }] } as never
      expect(localIdProblem(events, 2, 1)).toBeNull()
      expect(localIdProblem(events, 1, 1)).toMatch(/already belongs/u)
    })

    it('reports what is in use, ignoring the object being edited', () => {
      const events = { objects: [{ localId: 4 }, { localId: 7 }] } as never
      expect([...localIdsInUse(events)]).toEqual([4, 7])
      expect([...localIdsInUse(events, 0)]).toEqual([7])
    })

    it('refuses a number outside the range a map’s objects may use', () => {
      const events = { objects: [] } as never
      expect(localIdProblem(events, 0)).toMatch(/whole number from 1 to 126/u)
      expect(localIdProblem(events, 256)).toMatch(/whole number from 1 to 126/u)
    })
  })
})

/**
 * The ceiling, against the ROM rather than against the header that declares it.
 */
describe.skipIf(!romPath)('how high local IDs actually go', () => {
  it.skipIf(!romIsCleanEmerald())(
    'is nowhere near the engine’s reserved range in a stock Emerald',
    () => {
      const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
      let mostObjects = 0
      let highest = 0
      for (const descriptor of readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps) {
        const objects = readMapEvents(rom, descriptor.header).objects
        mostObjects = Math.max(mostObjects, objects.length)
        for (const object of objects) highest = Math.max(highest, object.localId)
      }

      // 46 objects on the busiest map, and its ids run 1..46. The ceiling is a
      // guard against a typed number, not against the allocator ever reaching it.
      expect(mostObjects, whyNotClean()).toBe(46)
      expect(highest, whyNotClean()).toBe(46)
      expect(highest).toBeLessThan(LAST_LOCAL_ID)
    }
  )
})
