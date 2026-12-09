import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  EMERALD_US_MAP_PROFILE,
  readMapConnections,
  readMapEvents,
  readMapIndex,
  warpRemovalImpact,
  warpsInto,
  type MapConnectionsResult,
  type MapKey,
  type WarpEvent
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { planMapConnectionAdd } from './map-connection-add'
import { planMapConnectionRemove, reciprocalConnection } from './map-connection-remove'
import { planMapWarpRemove } from './map-warp-remove'
import { collectClaimedSpans } from './claimed-spans'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Removing connections and warps, against a real ROM.
 *
 * These are the two removals where the *strategy* is the thing under test, not
 * the byte write. A connection removal that nulls the header pointer and a warp
 * removal that closes a gap both produce a ROM that reads back perfectly and a
 * game that is subtly broken, so the assertions here are mostly about what did
 * **not** change.
 */
describe.skipIf(!romPath)('removing connections and warps', () => {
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

  describe('connections', () => {
    /** A map with more than one connection, so shrinking has survivors to check. */
    function mapWithSeveral(): MapKey {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const found = index.maps.find(
        (descriptor) => readMapConnections(rom, descriptor.header).connections.length >= 2
      )
      expect(found, 'no map has two connections').toBeDefined()
      return found!.key
    }

    /** A map with exactly one, which is the interesting case. */
    function mapWithOne(): MapKey {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const found = index.maps.find(
        (descriptor) => readMapConnections(rom, descriptor.header).connections.length === 1
      )
      expect(found, 'no map has exactly one connection').toBeDefined()
      return found!.key
    }

    function connectionsOf(image: RomImage, key: MapKey): MapConnectionsResult {
      return readMapConnections(image, readMapIndex(image, EMERALD_US_MAP_PROFILE).get(key)!.header)
    }

    it('shrinks the list and leaves every survivor pointing where it did', () => {
      const key = mapWithSeveral()
      const before = connectionsOf(rom, key)

      const outcome = planMapConnectionRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key, index: 0, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

      const after = connectionsOf(applyChangeSet(rom, outcome.plan.changeSet), key)
      expect(after.connections.length).toBe(before.connections.length - 1)

      const survivors = before.connections.slice(1)
      survivors.forEach((connection, at) => {
        expect(after.connections[at].direction).toBe(connection.direction)
        expect(after.connections[at].offset).toBe(connection.offset)
        expect(after.connections[at].destination).toEqual(connection.destination)
      })
      expect(after.issues).toEqual([])
    })

    it('keeps the header pointer when the last connection goes, and empties the count', () => {
      // The decision this whole operation turns on. Nulling the pointer would
      // leave InitBackupMapLayoutConnections taking its early return, which
      // skips the sMapConnectionFlags reset and lets the previous map's flags
      // survive into this one — reaching a null dereference the shipped ROM
      // does not guard.
      const key = mapWithOne()
      const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(key)!

      const outcome = planMapConnectionRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key, index: 0, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

      const applied = applyChangeSet(rom, outcome.plan.changeSet)
      const after = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(key)!

      expect(after.header.connections).toBe(descriptor.header.connections)
      expect(after.header.connections).not.toBe(0)
      expect(connectionsOf(applied, key).connections.length).toBe(0)
    })

    it('emptying a list is four bytes and nothing else', () => {
      const key = mapWithOne()
      const outcome = planMapConnectionRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key, index: 0, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

      expect(outcome.plan.changeSet.changedByteCount).toBe(4)
    })

    it('round-trips: add a connection, remove it, and the list is as it was', () => {
      const key = mapWithSeveral()
      const before = readMapConnections(
        rom,
        readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(key)!.header
      )
      const destination = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps.find(
        (candidate) => candidate.key.group !== key.group || candidate.key.number !== key.number
      )!.key

      const added = planMapConnectionAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key,
          direction: ConnectionDirection.Dive,
          offset: 0,
          destination,
          policy: 'exclusive'
        },
        optionsFor(rom)
      )
      if (isPayloadRefusal(added)) throw new Error(added.refusal.detail)
      const grown = applyChangeSet(rom, added.plan.changeSet)

      const removed = planMapConnectionRemove(
        grown,
        EMERALD_US_MAP_PROFILE,
        { key, index: before.connections.length, policy: 'exclusive' },
        optionsFor(grown)
      )
      if (isPayloadRefusal(removed)) throw new Error(removed.refusal.detail)

      const after = connectionsOf(applyChangeSet(grown, removed.plan.changeSet), key)
      expect(after.connections.length).toBe(before.connections.length)
      before.connections.forEach((connection, at) => {
        expect(after.connections[at].direction).toBe(connection.direction)
        expect(after.connections[at].offset).toBe(connection.offset)
        expect(after.connections[at].destination).toEqual(connection.destination)
      })
    })

    it('finds the connection on the far map that points back', () => {
      // Vanilla's routes are joined in both directions, so this should find a
      // partner for an ordinary edge connection.
      const key = mapWithSeveral()
      const connections = connectionsOf(rom, key).connections
      const edge = connections.find(
        (connection) =>
          connection.direction !== ConnectionDirection.Dive &&
          connection.direction !== ConnectionDirection.Emerge
      )
      expect(edge).toBeDefined()

      const partner = reciprocalConnection(rom, EMERALD_US_MAP_PROFILE, key, edge!)
      expect(partner).not.toBeNull()
      expect(partner!.key).toEqual(edge!.destination)

      const far = connectionsOf(rom, partner!.key).connections[partner!.index]
      expect(far.destination).toEqual(key)
    })

    it('refuses a map that is joined to nothing', () => {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const none = index.maps.find((descriptor) => descriptor.header.connections === 0)
      expect(none).toBeDefined()

      const outcome = planMapConnectionRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: none!.key, index: 0, policy: 'exclusive' },
        optionsFor(rom)
      )
      expect(isPayloadRefusal(outcome)).toBe(true)
    })
  })

  describe('warps', () => {
    /** A warp nothing arrives at or past — the case that may be shrunk. */
    function safeWarp(): { readonly key: MapKey; readonly index: number } {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      for (const descriptor of index.maps) {
        const warps = readMapEvents(rom, descriptor.header).warps
        if (warps.length < 2) continue
        const last = warps.length - 1
        const impact = warpRemovalImpact(rom, EMERALD_US_MAP_PROFILE, descriptor.key, last)
        if (impact.broken.length === 0 && impact.renumbered.length === 0) {
          return { key: descriptor.key, index: last }
        }
      }
      throw new Error('no warp in the ROM is safe to shrink')
    }

    /** A warp that something arrives *past* — the case that must be blanked. */
    function renumberingWarp(): { readonly key: MapKey; readonly index: number } {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      for (const descriptor of index.maps) {
        const warps = readMapEvents(rom, descriptor.header).warps
        if (warps.length < 2) continue
        const impact = warpRemovalImpact(rom, EMERALD_US_MAP_PROFILE, descriptor.key, 0)
        if (impact.renumbered.length > 0) return { key: descriptor.key, index: 0 }
      }
      throw new Error('no warp in the ROM would renumber another')
    }

    function warpsOf(image: RomImage, key: MapKey): readonly WarpEvent[] {
      return readMapEvents(image, readMapIndex(image, EMERALD_US_MAP_PROFILE).get(key)!.header)
        .warps
    }

    it('shrinks when nothing arrives at or past the warp', () => {
      const { key, index } = safeWarp()
      const before = warpsOf(rom, key)

      const planned = planMapWarpRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key, index, policy: 'exclusive' },
        optionsFor(rom)
      )
      expect(planned.strategy).toBe('shrunk')
      if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

      const after = warpsOf(applyChangeSet(rom, planned.outcome.plan.changeSet), key)
      expect(after.length).toBe(before.length - 1)
    })

    it('blanks in place when something arrives past it, so no index moves', () => {
      // The whole reason this operation exists. Shrinking here would redirect
      // doors in maps the user is not looking at, and nothing would error.
      const { key, index } = renumberingWarp()
      const before = warpsOf(rom, key)

      const planned = planMapWarpRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key, index, policy: 'exclusive' },
        optionsFor(rom)
      )
      expect(planned.strategy).toBe('blanked')
      expect(planned.impact.renumbered.length).toBeGreaterThan(0)
      if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

      const applied = applyChangeSet(rom, planned.outcome.plan.changeSet)
      const after = warpsOf(applied, key)

      expect(after.length).toBe(before.length)
      expect(after[index].x).toBe(-1)
      expect(after[index].y).toBe(-1)

      // Every other warp is untouched, at its old index.
      before.forEach((warp, at) => {
        if (at === index) return
        expect(after[at].x).toBe(warp.x)
        expect(after[at].y).toBe(warp.y)
        expect(after[at].destination).toEqual(warp.destination)
        expect(after[at].destinationWarpId).toBe(warp.destinationWarpId)
      })
    })

    it('blanking is eight bytes at most and changes no count', () => {
      const { key, index } = renumberingWarp()
      const planned = planMapWarpRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key, index, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

      expect(planned.outcome.plan.changeSet.changedByteCount).toBeLessThanOrEqual(8)
    })

    it('every warp that arrived here still arrives at the same map after blanking', () => {
      // The claim in one assertion: an inbound sweep taken before and after must
      // agree exactly, because no index moved.
      const { key, index } = renumberingWarp()
      const before = warpsInto(rom, EMERALD_US_MAP_PROFILE, key)

      const planned = planMapWarpRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key, index, policy: 'exclusive' },
        optionsFor(rom)
      )
      if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

      const after = warpsInto(
        applyChangeSet(rom, planned.outcome.plan.changeSet),
        EMERALD_US_MAP_PROFILE,
        key
      )
      expect(after).toEqual(before)
    })

    it('reports the doors that led to the removed warp without refusing', () => {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      let found: { readonly key: MapKey; readonly index: number } | null = null
      for (const descriptor of index.maps) {
        const warps = readMapEvents(rom, descriptor.header).warps
        if (warps.length === 0) continue
        const impact = warpRemovalImpact(rom, EMERALD_US_MAP_PROFILE, descriptor.key, 0)
        if (impact.broken.length > 0) {
          found = { key: descriptor.key, index: 0 }
          break
        }
      }
      expect(found, 'no warp in the ROM is arrived at').not.toBeNull()

      const planned = planMapWarpRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: found!.key, index: found!.index, policy: 'exclusive' },
        optionsFor(rom)
      )

      expect(planned.impact.broken.length).toBeGreaterThan(0)
      // Sealing a door is a normal thing to want, so it is said and not refused.
      expect(isPayloadRefusal(planned.outcome)).toBe(false)
    })

    it('refuses a warp the map does not have', () => {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const any = index.maps.find(
        (descriptor) => readMapEvents(rom, descriptor.header).warps.length > 0
      )!
      const planned = planMapWarpRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: any.key, index: 99, policy: 'exclusive' },
        optionsFor(rom)
      )
      expect(isPayloadRefusal(planned.outcome)).toBe(true)
    })
  })
})
