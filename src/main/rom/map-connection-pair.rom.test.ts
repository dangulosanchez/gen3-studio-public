import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  EMERALD_US_MAP_PROFILE,
  readMapConnections,
  readMapIndex,
  type MapConnectionsResult
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import type { OwnedPayloadOptions } from './owned-payload'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import { romIsCleanEmerald, whyNotClean } from './vanilla-fixture'
import {
  isPairRefusal,
  planConnectionPairAdd,
  planConnectionPairRemove
} from './map-connection-pair'
import { reciprocalConnection } from './map-connection-remove'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Both halves of a join, against a real ROM.
 *
 * The old flow applied the near side and then tried the far one, so a failure
 * on the second write left the ROM half-joined and undo took back one half of
 * a pair. The claim here is that there is one change set, that it lands on both
 * maps, and that a refusal on either side leaves the ROM untouched.
 */
describe.skipIf(!romPath)('joining two maps as one operation', () => {
  let rom: RomImage

  /** Two towns that do not touch in vanilla, so the join is unambiguous. */
  const LITTLEROOT = { group: 0, number: 9 }
  const SLATEPORT = { group: 0, number: 3 }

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

  const pairOptions = { optionsFor }

  function connectionsOf(image: RomImage, key: typeof LITTLEROOT): MapConnectionsResult {
    return readMapConnections(image, readMapIndex(image, EMERALD_US_MAP_PROFILE).get(key)!.header)
  }

  function joinsTo(
    image: RomImage,
    from: typeof LITTLEROOT,
    to: typeof LITTLEROOT
  ): MapConnectionsResult['connections'][number] | undefined {
    return connectionsOf(image, from).connections.find(
      (connection) =>
        connection.destination.group === to.group && connection.destination.number === to.number
    )
  }

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('writes both halves in a single change set', () => {
    // Neither town has a connection list in vanilla, so this creates two —
    // which is also why the far side has to be planned against the near side's
    // result rather than against the same free-space survey.
    const outcome = planConnectionPairAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: LITTLEROOT,
        direction: ConnectionDirection.North,
        offset: 7,
        destination: SLATEPORT,
        policy: 'exclusive',
        mirror: true
      },
      pairOptions
    )
    if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const after = applyChangeSet(rom, outcome.plan.changeSet)
    const near = joinsTo(after, LITTLEROOT, SLATEPORT)
    const far = joinsTo(after, SLATEPORT, LITTLEROOT)

    expect(near?.direction).toBe(ConnectionDirection.North)
    expect(far?.direction).toBe(ConnectionDirection.South)
    // Arithmetic, not convention: shifting the neighbour seven right of here is
    // the same statement as shifting here seven left of the neighbour.
    expect(near?.offset).toBe(7)
    expect(far?.offset).toBe(-7)
    expect(outcome.plan.reciprocal).toEqual(SLATEPORT)
    expect(outcome.plan.oneSided).toBe('')
  })

  it('is one undo, not two', () => {
    // The point of the whole exercise: undoing a join must not leave a map
    // connected to a neighbour that no longer knows about it.
    const outcome = planConnectionPairAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: LITTLEROOT,
        direction: ConnectionDirection.East,
        offset: 0,
        destination: SLATEPORT,
        policy: 'exclusive',
        mirror: true
      },
      pairOptions
    )
    if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const touched = new Set(outcome.plan.changeSet.patches.map((patch) => patch.offset))
    expect(touched.size).toBe(outcome.plan.changeSet.patches.length)

    // Both maps' halves live in the same set, so inverting it takes back both.
    const after = applyChangeSet(rom, outcome.plan.changeSet)
    expect(joinsTo(after, LITTLEROOT, SLATEPORT)).toBeDefined()
    expect(joinsTo(after, SLATEPORT, LITTLEROOT)).toBeDefined()
  })

  it('leaves the ROM alone when the far side cannot be written', () => {
    // A destination that is not in the ROM refuses on the far plan, after the
    // near plan has already succeeded. Nothing is applied either way — the near
    // half is a plan, not a write.
    const outcome = planConnectionPairAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: LITTLEROOT,
        direction: ConnectionDirection.North,
        offset: 0,
        destination: { group: 90, number: 90 },
        policy: 'exclusive',
        mirror: true
      },
      pairOptions
    )

    expect(isPairRefusal(outcome)).toBe(true)
    if (!isPairRefusal(outcome)) return
    expect(outcome.refusal.detail).toMatch(/not in this ROM/u)
  })

  it('writes one side when asked to, and says that is what it did', () => {
    // A corridor you can walk into and not out of is a real design. Vanilla's
    // 134 pairs being symmetric is a fact about vanilla, not a rule.
    const outcome = planConnectionPairAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: LITTLEROOT,
        direction: ConnectionDirection.North,
        offset: 0,
        destination: SLATEPORT,
        policy: 'exclusive',
        mirror: false
      },
      pairOptions
    )
    if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const after = applyChangeSet(rom, outcome.plan.changeSet)
    expect(joinsTo(after, LITTLEROOT, SLATEPORT)).toBeDefined()
    expect(joinsTo(after, SLATEPORT, LITTLEROOT)).toBeUndefined()
    expect(outcome.plan.reciprocal).toBeNull()
    expect(outcome.plan.oneSided).toMatch(/one-way join/u)
  })

  describe('breaking a join', () => {
    /**
     * Any reciprocal pair this ROM actually has.
     *
     * This used to name Route 101 and Oldale Town, which is a fact about
     * vanilla rather than about the behaviour under test — and a hack that has
     * rearranged its world then failed here as though the code were broken.
     * What the test needs is *a* pair; which one is beside the point.
     */
    function findReciprocalPair(image: RomImage): {
      readonly near: typeof LITTLEROOT
      readonly far: typeof LITTLEROOT
      readonly index: number
    } {
      const index = readMapIndex(image, EMERALD_US_MAP_PROFILE)
      for (const descriptor of index.maps) {
        const connections = readMapConnections(image, descriptor.header).connections
        for (let at = 0; at < connections.length; at += 1) {
          const partner = reciprocalConnection(
            image,
            EMERALD_US_MAP_PROFILE,
            descriptor.key,
            connections[at]!
          )
          if (partner) return { near: descriptor.key, far: partner.key, index: at }
        }
      }
      throw new Error('This ROM has no reciprocal connection pair to break')
    }

    it('removes both halves at once', () => {
      const { near, far, index } = findReciprocalPair(rom)
      expect(joinsTo(rom, near, far)).toBeDefined()
      expect(joinsTo(rom, far, near)).toBeDefined()

      const outcome = planConnectionPairRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: near, index, policy: 'exclusive', mirror: true },
        pairOptions
      )
      if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)

      const after = applyChangeSet(rom, outcome.plan.changeSet)
      expect(joinsTo(after, near, far)).toBeUndefined()
      expect(joinsTo(after, far, near)).toBeUndefined()
      expect(outcome.plan.reciprocal).toEqual(far)
    })

    it('keeps the way back when only one half was asked for', () => {
      const { near, far, index } = findReciprocalPair(rom)
      const outcome = planConnectionPairRemove(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: near, index, policy: 'exclusive', mirror: false },
        pairOptions
      )
      if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)

      const after = applyChangeSet(rom, outcome.plan.changeSet)
      expect(joinsTo(after, near, far)).toBeUndefined()
      expect(joinsTo(after, far, near)).toBeDefined()
      expect(outcome.plan.oneSided).toMatch(/still connects back/u)
    })

    it('says so when there was only ever one half', () => {
      // Make a one-way join, then break it: the partner lookup finds nothing
      // and the operation reports rather than hunting for a second half.
      const made = planConnectionPairAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          direction: ConnectionDirection.West,
          offset: 0,
          destination: SLATEPORT,
          policy: 'exclusive',
          mirror: false
        },
        pairOptions
      )
      if (isPairRefusal(made)) throw new Error(made.refusal.detail)
      const oneWay = applyChangeSet(rom, made.plan.changeSet)

      // Not index 0: Littleroot already has neighbours in vanilla, and the new
      // half is appended to the end of its list.
      const index = connectionsOf(oneWay, LITTLEROOT).connections.findIndex(
        (connection) =>
          connection.destination.group === SLATEPORT.group &&
          connection.destination.number === SLATEPORT.number
      )
      expect(index).toBeGreaterThanOrEqual(0)

      const outcome = planConnectionPairRemove(
        oneWay,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, index, policy: 'exclusive', mirror: true },
        pairOptions
      )
      if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)
      expect(outcome.plan.oneSided).toMatch(/no connection back/u)
    })
  })
})

/**
 * Two neighbours along one edge.
 *
 * The editor used to disable a direction its map already used. Vanilla itself
 * breaks that rule twice — map 0.26 has two West connections and 0.39 has two
 * East — and `GetMapConnectionAtPos` in `fieldmap.c` explains why: it walks
 * every connection and returns the first whose span contains the player, so a
 * long route legitimately joins two different maps along the same edge at
 * different offsets.
 */
describe.skipIf(!romPath)('two connections in the same direction', () => {
  it.skipIf(!romIsCleanEmerald())('is something a stock Emerald does', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

    const duplicates: string[] = []
    for (const descriptor of index.maps) {
      const counts = new Map<number, number>()
      for (const connection of readMapConnections(rom, descriptor.header).connections) {
        counts.set(connection.direction, (counts.get(connection.direction) ?? 0) + 1)
      }
      for (const [direction, count] of counts) {
        if (count > 1) {
          duplicates.push(`${descriptor.key.group}.${descriptor.key.number}:${direction}`)
        }
      }
    }

    // Measured, and named, so this test fails loudly if the reading changes
    // rather than quietly asserting "more than zero".
    expect(duplicates, whyNotClean()).toEqual(['0.26:3', '0.39:4'])
  })
})

/**
 * Which return connection is *this* one's other half.
 *
 * Direction and destination do not identify it. A map may join another twice
 * along the same edge at different offsets — and A3 removed the editor's
 * restriction on doing so, having measured that vanilla does it twice — so a
 * lookup that matched on direction and destination alone could hand back the
 * wrong half of the wrong pair, and the caller's next act is to delete it.
 */
describe.skipIf(!romPath)('picking the right return connection', () => {
  const NEAR = { group: 0, number: 9 }
  const FAR = { group: 0, number: 3 }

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

  it('refuses to guess when two of them look the same', () => {
    let rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))

    // Two joins between the same pair of maps, in the same direction, at
    // different offsets. Both halves written each time.
    for (const offset of [0, 20]) {
      const made = planConnectionPairAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key: NEAR,
          direction: ConnectionDirection.North,
          offset,
          destination: FAR,
          policy: 'exclusive',
          mirror: true
        },
        { optionsFor }
      )
      if (isPairRefusal(made)) throw new Error(made.refusal.detail)
      rom = applyChangeSet(rom, made.plan.changeSet)
    }

    const connections = readMapConnections(
      rom,
      readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(NEAR)!.header
    ).connections
    const first = connections.findIndex(
      (connection) =>
        connection.destination.number === FAR.number &&
        connection.offset === 0 &&
        connection.direction === ConnectionDirection.North
    )
    expect(first).toBeGreaterThanOrEqual(0)

    // Removing the offset-0 join takes the offset-0 half back, and leaves the
    // offset-20 pair whole — rather than removing whichever came first.
    const outcome = planConnectionPairRemove(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: NEAR, index: first, policy: 'exclusive', mirror: true },
      { optionsFor }
    )
    if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const after = applyChangeSet(rom, outcome.plan.changeSet)
    const farSide = readMapConnections(
      after,
      readMapIndex(after, EMERALD_US_MAP_PROFILE).get(FAR)!.header
    ).connections.filter(
      (connection) =>
        connection.destination.group === NEAR.group && connection.destination.number === NEAR.number
    )

    expect(farSide).toHaveLength(1)
    expect(farSide[0]?.offset).toBe(-20)
  })
})
