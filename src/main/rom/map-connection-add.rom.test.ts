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
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { planMapConnectionAdd } from './map-connection-add'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Joining maps, against a real ROM.
 *
 * The case that matters is **creating** a list. 454 of 518 maps hold a null
 * connections pointer, so the common act is not growing an array but building
 * a two-part structure whose first half names the second — the only thing in
 * the map domain that needs the payload to know its own address.
 */
describe.skipIf(!romPath)('joining one map to another', () => {
  let rom: RomImage
  let options: OwnedPayloadOptions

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

  function connectionsOf(
    image: RomImage,
    key: { group: number; number: number }
  ): MapConnectionsResult {
    return readMapConnections(
      image,
      readMapIndex(image, EMERALD_US_MAP_PROFILE).get(key)!.header
    ) as MapConnectionsResult
  }

  /** A map that already has connections, and one that has none at all. */
  function pickMaps(): {
    withList: { group: number; number: number }
    without: { group: number; number: number }
  } {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const withList = index.maps.find(
      (descriptor) => readMapConnections(rom, descriptor.header).connections.length > 0
    )!
    const without = index.maps.find((descriptor) => descriptor.header.connections === 0)!
    return { withList: withList.key, without: without.key }
  }

  it('creates a list for a map that had none', () => {
    // The common case: 454 maps hold a null pointer. This is the payload that
    // has to name an address inside itself.
    const { without, withList } = pickMaps()
    expect(connectionsOf(rom, without).connections.length).toBe(0)

    const outcome = planMapConnectionAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: without,
        direction: ConnectionDirection.North,
        offset: 3,
        destination: withList,
        policy: 'exclusive'
      },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    const after = connectionsOf(applyChangeSet(rom, outcome.plan.changeSet), without)
    expect(after.issues).toEqual([])
    expect(after.connections.length).toBe(1)
    expect(after.connections[0].direction).toBe(ConnectionDirection.North)
    expect(after.connections[0].offset).toBe(3)
  })

  it('grows a list that already existed, keeping what was there', () => {
    const { withList, without } = pickMaps()
    const before = connectionsOf(rom, withList)

    const outcome = planMapConnectionAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: withList,
        direction: ConnectionDirection.South,
        offset: -2,
        destination: without,
        policy: 'exclusive'
      },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const after = connectionsOf(applyChangeSet(rom, outcome.plan.changeSet), withList)
    expect(after.connections.length).toBe(before.connections.length + 1)
    before.connections.forEach((connection, at) => {
      expect(after.connections[at].direction).toBe(connection.direction)
      expect(after.connections[at].offset).toBe(connection.offset)
    })
    expect(after.connections[after.connections.length - 1].offset).toBe(-2)
  })

  it('writes dive and emerge with no offset, whatever was passed', () => {
    // They carry only a destination. Storing a stray offset would be data the
    // game never reads and a future editor would show as meaningful.
    const { without, withList } = pickMaps()

    const outcome = planMapConnectionAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: without,
        direction: ConnectionDirection.Dive,
        offset: 99,
        destination: withList,
        policy: 'exclusive'
      },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const after = connectionsOf(applyChangeSet(rom, outcome.plan.changeSet), without)
    expect(after.connections[0].direction).toBe(ConnectionDirection.Dive)
    expect(after.connections[0].offset).toBe(0)
  })

  it('leaves the rest of the map header alone', () => {
    const { without, withList } = pickMaps()
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(without)!

    const outcome = planMapConnectionAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: without,
        direction: ConnectionDirection.East,
        offset: 0,
        destination: withList,
        policy: 'exclusive'
      },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const applied = applyChangeSet(rom, outcome.plan.changeSet)
    const after = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(without)!

    expect(after.header.layout).toBe(descriptor.header.layout)
    expect(after.header.events).toBe(descriptor.header.events)
    expect(after.header.scripts).toBe(descriptor.header.scripts)
    expect(after.header.connections).not.toBe(descriptor.header.connections)
  })

  it('refuses a destination that is not in the ROM, and a map joining itself', () => {
    const { without } = pickMaps()

    expect(
      isPayloadRefusal(
        planMapConnectionAdd(
          rom,
          EMERALD_US_MAP_PROFILE,
          {
            key: without,
            direction: ConnectionDirection.North,
            offset: 0,
            destination: { group: 99, number: 99 },
            policy: 'exclusive'
          },
          options
        )
      )
    ).toBe(true)

    expect(
      isPayloadRefusal(
        planMapConnectionAdd(
          rom,
          EMERALD_US_MAP_PROFILE,
          {
            key: without,
            direction: ConnectionDirection.North,
            offset: 0,
            destination: without,
            policy: 'exclusive'
          },
          options
        )
      )
    ).toBe(true)
  })

  it('adds twice, the second seeing the list the first created', () => {
    const { without, withList } = pickMaps()
    let image = rom

    for (const direction of [ConnectionDirection.North, ConnectionDirection.South]) {
      const outcome = planMapConnectionAdd(
        image,
        EMERALD_US_MAP_PROFILE,
        { key: without, direction, offset: 1, destination: withList, policy: 'exclusive' },
        optionsFor(image)
      )
      if (isPayloadRefusal(outcome)) throw new Error(`${direction}: ${outcome.refusal.detail}`)
      image = applyChangeSet(image, outcome.plan.changeSet)
    }

    const after = connectionsOf(image, without)
    expect(after.connections.length).toBe(2)
    expect(after.issues).toEqual([])
  })
})
