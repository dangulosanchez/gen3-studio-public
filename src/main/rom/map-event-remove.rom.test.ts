import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  MapScriptType,
  encountersForMap,
  readMapEvents,
  readMapIndex,
  readMapScripts,
  readWildEncounters,
  type MapEvents,
  type MapKey,
  type MapScriptTable
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { planMapEventAdd } from './map-event-add'
import { describeEventOrphans, planMapEventRemove } from './map-event-remove'
import { planMapScriptAdd } from './map-script-add'
import { planMapScriptRemove } from './map-script-remove'
import { planEncounterAreaAdd } from './map-encounter-area-add'
import { planEncounterAreaRemove } from './map-encounter-area-remove'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The first three removals, against a real ROM.
 *
 * The claim each one makes is the same: *the thing is gone and nothing else
 * moved*. The way to test that is not to inspect the bytes this code wrote but
 * to add something, remove it, and ask the ordinary reader whether the map is
 * back where it started — a round trip catches an off-by-one in either
 * direction, which reading back a single removal does not.
 */
describe.skipIf(!romPath)('removing things from a map', () => {
  let rom: RomImage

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
  })

  const LITTLEROOT: MapKey = { group: 0, number: 9 }

  function eventsOf(image: RomImage, key: MapKey = LITTLEROOT): MapEvents {
    return readMapEvents(image, readMapIndex(image, EMERALD_US_MAP_PROFILE).get(key)!.header)
  }

  function scriptsOf(image: RomImage, key: MapKey = LITTLEROOT): MapScriptTable {
    return readMapScripts(image, readMapIndex(image, EMERALD_US_MAP_PROFILE).get(key)!.header)
  }

  describe('people, triggers and signs', () => {
    it('removes a person and leaves the map one shorter', () => {
      const before = eventsOf(rom)
      expect(before.objects.length).toBeGreaterThan(1)

      const outcome = planMapEventRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, kind: 'object', index: 0, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

      const after = eventsOf(applyChangeSet(rom, outcome.plan.changeSet))
      expect(after.objects.length).toBe(before.objects.length - 1)
      expect(after.issues).toEqual([])
      // The survivors close the gap, so what was second is now first.
      expect(after.objects[0].localId).toBe(before.objects[1].localId)
    })

    it('leaves the other three arrays exactly as they were', () => {
      const before = eventsOf(rom)

      const outcome = planMapEventRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, kind: 'object', index: 0, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

      const after = eventsOf(applyChangeSet(rom, outcome.plan.changeSet))
      expect(after.warps.length).toBe(before.warps.length)
      expect(after.coordEvents.length).toBe(before.coordEvents.length)
      expect(after.bgEvents.length).toBe(before.bgEvents.length)
      after.warps.forEach((warp, at) => {
        expect(warp.destinationWarpId).toBe(before.warps[at].destinationWarpId)
      })
    })

    it('round-trips: add a person, remove it, and the map reads as it did', () => {
      const before = eventsOf(rom)

      const added = planMapEventAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          kind: 'object',
          values: { localId: before.objects.length + 1, graphicsId: 1, x: 5, y: 5 },
          policy: 'exclusive'
        },
        optionsFor(rom)
      )
      if (isPayloadRefusal(added)) throw new Error(added.refusal.detail)
      const grown = applyChangeSet(rom, added.plan.changeSet)
      expect(eventsOf(grown).objects.length).toBe(before.objects.length + 1)

      const removed = planMapEventRemove(
        grown,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          kind: 'object',
          index: before.objects.length,
          policy: 'exclusive'
        },
        optionsFor(grown)
      )
      if (isPayloadRefusal(removed)) throw new Error(removed.refusal.detail)

      const after = eventsOf(applyChangeSet(grown, removed.plan.changeSet))
      expect(after.objects.length).toBe(before.objects.length)
      before.objects.forEach((object, at) => {
        expect(after.objects[at].localId).toBe(object.localId)
        expect(after.objects[at].graphicsId).toBe(object.graphicsId)
        expect(after.objects[at].script).toBe(object.script)
        expect(after.objects[at].x).toBe(object.x)
        expect(after.objects[at].y).toBe(object.y)
      })
    })

    it('removes a trigger and a sign as readily as a person', () => {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

      for (const kind of ['coord', 'background'] as const) {
        const target = index.maps.find((descriptor) => {
          const events = readMapEvents(rom, descriptor.header)
          return kind === 'coord' ? events.coordEvents.length > 0 : events.bgEvents.length > 0
        })
        expect(target, `no map has a ${kind} event`).toBeDefined()

        const before = eventsOf(rom, target!.key)
        const outcome = planMapEventRemove(
          rom,
          EMERALD_US_MAP_PROFILE,
          { key: target!.key, kind, index: 0, policy: 'exclusive' },
          optionsFor(rom)
        )
        if (isPayloadRefusal(outcome)) throw new Error(`${kind}: ${outcome.refusal.detail}`)

        const after = eventsOf(applyChangeSet(rom, outcome.plan.changeSet), target!.key)
        const count = (events: MapEvents): number =>
          kind === 'coord' ? events.coordEvents.length : events.bgEvents.length
        expect(count(after)).toBe(count(before) - 1)
        expect(after.issues).toEqual([])
      }
    })

    it('refuses to remove a warp, because other maps address one by its position', () => {
      const outcome = planMapEventRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, kind: 'warp', index: 0, policy: 'exclusive' },
        optionsFor(rom)
      )

      expect(isPayloadRefusal(outcome)).toBe(true)
      if (!isPayloadRefusal(outcome)) return
      expect(outcome.refusal.detail).toMatch(/position in this array/u)
    })

    it('refuses an index the array does not have', () => {
      const outcome = planMapEventRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, kind: 'object', index: 99, policy: 'exclusive' },
        optionsFor(rom)
      )

      expect(isPayloadRefusal(outcome)).toBe(true)
    })

    it('names what a removed person abandons, without refusing over it', () => {
      const before = eventsOf(rom)
      const at = before.objects.findIndex((object) => object.script !== 0)
      expect(at).toBeGreaterThanOrEqual(0)

      const orphans = describeEventOrphans(before, 'object', at)
      expect(orphans.some((orphan) => orphan.kind === 'script')).toBe(true)

      const outcome = planMapEventRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, kind: 'object', index: at, policy: 'exclusive' },
        optionsFor(rom)
      )
      expect(isPayloadRefusal(outcome)).toBe(false)
    })
  })

  describe('level scripts', () => {
    it('round-trips: add an entry, remove it, and the table reads as it did', () => {
      const before = scriptsOf(rom)
      const pointer = eventsOf(rom).objects[0].script

      const added = planMapScriptAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, type: MapScriptType.OnResume, pointer, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(added)) throw new Error(added.refusal.detail)
      const grown = applyChangeSet(rom, added.plan.changeSet)

      const removed = planMapScriptRemove(
        grown,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, index: before.entries.length, policy: 'exclusive' },
        optionsFor(grown)
      )
      if (isPayloadRefusal(removed)) throw new Error(removed.refusal.detail)

      const after = scriptsOf(applyChangeSet(grown, removed.plan.changeSet))
      expect(after.entries.length).toBe(before.entries.length)
      before.entries.forEach((entry, at) => {
        expect(after.entries[at].type).toBe(entry.type)
        expect(after.entries[at].script).toBe(entry.script)
      })
      expect(after.issues).toEqual([])
    })

    it('removes from the middle and keeps the survivors in execution order', () => {
      // Order is execution order, so a removal that reshuffles the rest is a
      // map whose cutscenes fire in the wrong sequence.
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const target = index.maps.find(
        (descriptor) => readMapScripts(rom, descriptor.header).entries.length >= 3
      )
      expect(target, 'no map has three level scripts').toBeDefined()

      const before = scriptsOf(rom, target!.key)
      const outcome = planMapScriptRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: target!.key, index: 1, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

      const after = scriptsOf(applyChangeSet(rom, outcome.plan.changeSet), target!.key)
      const survivors = before.entries.filter((_, at) => at !== 1)
      expect(after.entries.length).toBe(survivors.length)
      survivors.forEach((entry, at) => {
        expect(after.entries[at].type).toBe(entry.type)
        expect(after.entries[at].script).toBe(entry.script)
      })
    })

    it('leaves the map otherwise untouched', (context) => {
      const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!
      // A precondition, not an assertion. This map has level scripts in a stock
      // Emerald; a hack may have taken them off, and that is not a failure of
      // the removal being tested here.
      if (scriptsOf(rom).entries.length === 0) {
        context.skip('This ROM has no level script on the fixture map')
        return
      }

      const outcome = planMapScriptRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, index: 0, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

      const after = readMapIndex(
        applyChangeSet(rom, outcome.plan.changeSet),
        EMERALD_US_MAP_PROFILE
      ).get(LITTLEROOT)!
      expect(after.header.layout).toBe(descriptor.header.layout)
      expect(after.header.events).toBe(descriptor.header.events)
      expect(after.header.connections).toBe(descriptor.header.connections)
    })

    it('refuses an entry the table does not have', () => {
      const outcome = planMapScriptRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, index: 99, policy: 'exclusive' },
        optionsFor(rom)
      )

      expect(isPayloadRefusal(outcome)).toBe(true)
    })
  })

  describe('encounter areas', () => {
    /** A map that has the named area, so there is something to remove. */
    function mapWith(kind: 'land' | 'water' | 'rockSmash' | 'fishing'): MapKey {
      const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
      const set = table.sets.find((candidate) => candidate[kind] !== null)
      expect(set, `no map has ${kind} encounters`).toBeDefined()
      return set!.map
    }

    it('nulls one pointer and nothing else', () => {
      const key = mapWith('land')
      const before = encountersForMap(readWildEncounters(rom, EMERALD_US_MAP_PROFILE), key)!

      const planned = planEncounterAreaRemove(rom, EMERALD_US_MAP_PROFILE, { key, kind: 'land' })

      // Four bytes. This is the whole write.
      expect(planned.changeSet.changedByteCount).toBe(4)
      expect(planned.changeSet.patches.length).toBe(1)

      const after = encountersForMap(
        readWildEncounters(applyChangeSet(rom, planned.changeSet), EMERALD_US_MAP_PROFILE),
        key
      )!
      expect(after.land).toBeNull()
      expect(after.water === null).toBe(before.water === null)
      expect(after.rockSmash === null).toBe(before.rockSmash === null)
      expect(after.fishing === null).toBe(before.fishing === null)
    })

    it('leaves every other map in the table alone', () => {
      // The table is one shared structure; a mistake here shows up as some
      // unrelated route quietly losing its Pokemon.
      const key = mapWith('water')
      const before = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)

      const planned = planEncounterAreaRemove(rom, EMERALD_US_MAP_PROFILE, { key, kind: 'water' })
      const after = readWildEncounters(
        applyChangeSet(rom, planned.changeSet),
        EMERALD_US_MAP_PROFILE
      )

      expect(after.sets.length).toBe(before.sets.length)
      before.sets.forEach((set, at) => {
        expect(after.sets[at].map).toEqual(set.map)
        if (set.map.group === key.group && set.map.number === key.number) return
        for (const kind of ['land', 'water', 'rockSmash', 'fishing'] as const) {
          expect(after.sets[at][kind] === null).toBe(set[kind] === null)
        }
      })
      expect(after.issues).toEqual([])
    })

    it('round-trips: add an area, remove it, and the row is as it was', () => {
      const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
      const set = table.sets.find((candidate) => candidate.rockSmash === null)
      expect(set).toBeDefined()

      const added = planEncounterAreaAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: set!.map, kind: 'rockSmash', encounterRate: 20 },
        optionsFor(rom)
      )
      const grown = applyChangeSet(rom, added.changeSet)
      expect(
        encountersForMap(readWildEncounters(grown, EMERALD_US_MAP_PROFILE), set!.map)!.rockSmash
      ).not.toBeNull()

      const removed = planEncounterAreaRemove(grown, EMERALD_US_MAP_PROFILE, {
        key: set!.map,
        kind: 'rockSmash'
      })
      const after = encountersForMap(
        readWildEncounters(applyChangeSet(grown, removed.changeSet), EMERALD_US_MAP_PROFILE),
        set!.map
      )!

      expect(after.rockSmash).toBeNull()
      for (const kind of ['land', 'water', 'fishing'] as const) {
        expect(after[kind] === null).toBe(set![kind] === null)
      }
    })

    it('says when the row is left with no encounters at all', () => {
      // A valid end state — it is what a freshly added row looks like — but the
      // person doing it should be told, not surprised later.
      const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
      const single = table.sets.find(
        (set) =>
          (['land', 'water', 'rockSmash', 'fishing'] as const).filter((kind) => set[kind] !== null)
            .length === 1
      )
      expect(single).toBeDefined()

      const only = (['land', 'water', 'rockSmash', 'fishing'] as const).find(
        (kind) => single![kind] !== null
      )!
      const planned = planEncounterAreaRemove(rom, EMERALD_US_MAP_PROFILE, {
        key: single!.map,
        kind: only
      })

      expect(planned.leavesRowEmpty).toBe(true)
    })

    it('refuses an area the map does not have', () => {
      const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
      const set = table.sets.find((candidate) => candidate.rockSmash === null)!

      expect(() =>
        planEncounterAreaRemove(rom, EMERALD_US_MAP_PROFILE, { key: set.map, kind: 'rockSmash' })
      ).toThrow(/already has no rockSmash/u)
    })
  })
})
