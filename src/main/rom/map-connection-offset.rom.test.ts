import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  EMERALD_US_MAP_PROFILE,
  isEdgeConnection,
  readMapConnections,
  readMapIndex,
  type MapKey
} from '@gen3/rom-maps'
import { ConnectionOffsetError, planConnectionOffset } from './map-connection-offset'
import { reciprocalConnection } from './map-connection-remove'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Sliding a neighbour, from both sides.
 *
 * The bug this fixes is invisible from the map being edited — the seam lines up
 * while you are looking at it and is crooked from the other map — so the
 * assertions are mostly about the far side.
 */
describe.skipIf(!romPath)('setting a connection offset', () => {
  let rom: RomImage
  let paired: { key: MapKey; index: number }

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    for (const descriptor of readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps) {
      const connections = readMapConnections(rom, descriptor.header)
      const index = connections.connections.findIndex(
        (connection) =>
          isEdgeConnection(connection.direction) &&
          reciprocalConnection(rom, EMERALD_US_MAP_PROFILE, descriptor.key, connection) !== null
      )
      if (index !== -1) {
        paired = { key: descriptor.key, index }
        break
      }
    }
    expect(paired, 'no reciprocal connection pair in this ROM').toBeDefined()
  })

  it('holds the invariant it relies on across the whole ROM', () => {
    // The reason the far side is written at all: an offset shifts the
    // *neighbour* along a shared edge, so the two records are negations. If
    // this ever stops being true of a real ROM, the operation is wrong.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    let pairs = 0
    for (const descriptor of index.maps) {
      for (const connection of readMapConnections(rom, descriptor.header).connections) {
        if (!isEdgeConnection(connection.direction)) continue
        const partner = reciprocalConnection(
          rom,
          EMERALD_US_MAP_PROFILE,
          descriptor.key,
          connection
        )
        if (!partner) continue
        const far = readMapConnections(rom, index.get(partner.key)!.header).connections[
          partner.index
        ]!
        pairs += 1
        // Stated as "they cancel" rather than "one is the negation of the
        // other": negating an offset of zero gives -0, which Object.is holds
        // distinct from 0 while the ROM cannot tell them apart at all.
        expect(
          far.offset + connection.offset,
          `${descriptor.key.group}.${descriptor.key.number}`
        ).toBe(0)
      }
    }
    expect(pairs).toBeGreaterThan(100)
  })

  it('moves the far map’s connection back by the same amount', () => {
    const before = readMapConnections(
      rom,
      readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(paired.key)!.header
    ).connections[paired.index]!
    const partner = reciprocalConnection(rom, EMERALD_US_MAP_PROFILE, paired.key, before)!

    const planned = planConnectionOffset(rom, EMERALD_US_MAP_PROFILE, {
      key: paired.key,
      index: paired.index,
      offset: before.offset + 5
    })

    // Two records, four bytes each.
    expect(planned.changeSet.changedByteCount).toBe(8)
    expect(planned.reciprocal?.key).toEqual(partner.key)
    expect(planned.oneSided).toBe('')

    const applied = applyChangeSet(rom, planned.changeSet)
    const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)
    const near = readMapConnections(applied, index.get(paired.key)!.header).connections[
      paired.index
    ]!
    const far = readMapConnections(applied, index.get(partner.key)!.header).connections[
      partner.index
    ]!

    expect(near.offset).toBe(before.offset + 5)
    // The assertion that would have failed before this operation existed.
    expect(far.offset + near.offset).toBe(0)
  })

  it('leaves the join consistent, which is the whole point', () => {
    const before = readMapConnections(
      rom,
      readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(paired.key)!.header
    ).connections[paired.index]!

    const applied = applyChangeSet(
      rom,
      planConnectionOffset(rom, EMERALD_US_MAP_PROFILE, {
        key: paired.key,
        index: paired.index,
        offset: -12
      }).changeSet
    )

    const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)
    const near = readMapConnections(applied, index.get(paired.key)!.header).connections[
      paired.index
    ]!
    const partner = reciprocalConnection(applied, EMERALD_US_MAP_PROFILE, paired.key, near)!
    const far = readMapConnections(applied, index.get(partner.key)!.header).connections[
      partner.index
    ]!

    expect(near.offset + far.offset).toBe(0)
    // And nothing else about either connection moved.
    expect(near.destination).toEqual(before.destination)
    expect(near.direction).toBe(before.direction)
  })

  it('takes a negative offset, because sliding the other way is ordinary', () => {
    const planned = planConnectionOffset(rom, EMERALD_US_MAP_PROFILE, {
      key: paired.key,
      index: paired.index,
      offset: -40
    })
    expect(planned.offset).toBe(-40)
    expect(planned.reciprocal?.offset).toBe(40)
  })

  describe('what it refuses', () => {
    it('refuses a dive or emerge connection, which joins no edge', () => {
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      let diving: { key: MapKey; index: number } | null = null
      for (const descriptor of index.maps) {
        const at = readMapConnections(rom, descriptor.header).connections.findIndex(
          (connection) =>
            connection.direction === ConnectionDirection.Dive ||
            connection.direction === ConnectionDirection.Emerge
        )
        if (at !== -1) {
          diving = { key: descriptor.key, index: at }
          break
        }
      }
      expect(diving, 'no dive connection in this ROM').not.toBeNull()

      expect(() =>
        planConnectionOffset(rom, EMERALD_US_MAP_PROFILE, {
          key: diving!.key,
          index: diving!.index,
          offset: 3
        })
      ).toThrow(/no offset to set/u)
    })

    it('refuses a connection that is not there', () => {
      expect(() =>
        planConnectionOffset(rom, EMERALD_US_MAP_PROFILE, { key: paired.key, index: 99, offset: 1 })
      ).toThrow(ConnectionOffsetError)
    })

    it('refuses an offset that is not a whole number of metatiles', () => {
      expect(() =>
        planConnectionOffset(rom, EMERALD_US_MAP_PROFILE, {
          key: paired.key,
          index: paired.index,
          offset: 2.5
        })
      ).toThrow(/whole number/u)
    })

    it('refuses to edit records withheld by the connection reader', () => {
      const changed = rom.exportBytes()
      const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(paired.key)!
      const listOffset = new GbaAddressSpace(rom.size).toOffset(descriptor.header.connections)
      new DataView(changed.buffer).setUint32(listOffset + 4, descriptor.header.connections, true)

      expect(() =>
        planConnectionOffset(RomImage.from(changed), EMERALD_US_MAP_PROFILE, {
          key: paired.key,
          index: paired.index,
          offset: 1
        })
      ).toThrow(/connections cannot be read/u)
    })
  })
})
