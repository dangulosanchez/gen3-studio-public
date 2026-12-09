import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  isDynamicWarp,
  readMapConnections,
  readMapEvents,
  readMapIndex,
  readMapScripts,
  readWildEncounters
} from '@gen3/rom-maps'
import { inspectMapProblems } from './map-problems'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('the map problems report', () => {
  let source: Uint8Array
  let rom: RomImage

  beforeAll(() => {
    source = new Uint8Array(readFileSync(romPath as string))
    rom = RomImage.from(source)
  })

  it('scans the live map index and gives every finding a stable identity', () => {
    const report = inspectMapProblems(rom, EMERALD_US_MAP_PROFILE)
    expect(report.status).toBe('ready')
    expect(report.scannedMaps).toBe(readMapIndex(rom, EMERALD_US_MAP_PROFILE).size)
    expect(new Set(report.problems.map((problem) => problem.id)).size).toBe(report.problems.length)
  })

  it('finds a reserved object local ID already present in the image', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps.find(
      (candidate) => readMapEvents(rom, candidate.header).objects.length > 0
    )!
    const object = readMapEvents(rom, descriptor.header).objects[0]!
    const changed = source.slice()
    changed[object.recordOffset] = 127

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'local-id-reserved' &&
          problem.map?.group === descriptor.key.group &&
          problem.map.number === descriptor.key.number &&
          problem.index === 0
      )
    ).toBe(true)
  })

  it('finds a warp index beyond its destination array', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps.find((candidate) =>
      readMapEvents(rom, candidate.header).warps.some((warp) => !isDynamicWarp(warp))
    )!
    const events = readMapEvents(rom, descriptor.header)
    const warpIndex = events.warps.findIndex((warp) => !isDynamicWarp(warp))
    const warp = events.warps[warpIndex]!
    const changed = source.slice()
    changed[warp.recordOffset + 5] = 0xff

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'warp-destination-invalid' &&
          problem.map?.group === descriptor.key.group &&
          problem.map.number === descriptor.key.number &&
          problem.index === warpIndex
      )
    ).toBe(true)
  })

  it('finds a connection direction the engine does not define', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps.find(
      (candidate) => readMapConnections(rom, candidate.header).connections.length > 0
    )!
    const connection = readMapConnections(rom, descriptor.header).connections[0]!
    const changed = source.slice()
    changed[connection.recordOffset] = 0

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'connection-invalid' &&
          problem.map?.group === descriptor.key.group &&
          problem.map.number === descriptor.key.number &&
          problem.index === 0
      )
    ).toBe(true)
  })

  it('distinguishes an absent connection list from a non-null pointer outside the ROM', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps[0]!
    const changed = source.slice()
    writeU32LE(changed, descriptor.headerOffset + 12, 0x07ffffff)

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    const onMap = report.problems.filter(
      (problem) =>
        problem.map?.group === descriptor.key.group && problem.map.number === descriptor.key.number
    )

    expect(
      onMap.filter((problem) => problem.code === 'connections-structure-invalid')
    ).toHaveLength(1)
    expect(
      onMap.find((problem) => problem.code === 'connections-structure-invalid')?.detail
    ).toMatch(/does not address this ROM/u)
  })

  it('reports a connection array overlapping its header as one structural cause', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps.find(
      (candidate) => readMapConnections(rom, candidate.header).connections.length > 0
    )!
    const listOffset = new GbaAddressSpace(rom.size).toOffset(descriptor.header.connections)
    const changed = source.slice()
    writeU32LE(changed, listOffset + 4, descriptor.header.connections)

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    const onMap = report.problems.filter(
      (problem) =>
        problem.map?.group === descriptor.key.group && problem.map.number === descriptor.key.number
    )

    expect(
      onMap.filter((problem) => problem.code === 'connections-structure-invalid')
    ).toHaveLength(1)
    expect(
      onMap.find((problem) => problem.code === 'connections-structure-invalid')?.detail
    ).toMatch(/overlaps its own list header/u)
    expect(
      onMap.some(
        (problem) =>
          problem.code === 'connection-invalid' ||
          problem.code === 'connection-reciprocal-ambiguous'
      )
    ).toBe(false)
  })

  it('does not turn an unreadable destination connection list into one-way warnings', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const sourceAndConnection = index.maps
      .flatMap((descriptor) =>
        readMapConnections(rom, descriptor.header).connections.map(
          (connection, connectionIndex) => ({
            descriptor,
            connection,
            connectionIndex
          })
        )
      )
      .find(({ connection }) => {
        const destination = index.get(connection.destination)
        return destination && readMapConnections(rom, destination.header).connections.length > 0
      })!
    const destination = index.get(sourceAndConnection.connection.destination)!
    const destinationListOffset = new GbaAddressSpace(rom.size).toOffset(
      destination.header.connections
    )
    const changed = source.slice()
    writeU32LE(changed, destinationListOffset + 4, 0xffffffff)

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'connections-structure-invalid' &&
          problem.map?.group === destination.key.group &&
          problem.map.number === destination.key.number
      )
    ).toBe(true)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'connection-one-way' &&
          problem.map?.group === sourceAndConnection.descriptor.key.group &&
          problem.map.number === sourceAndConnection.descriptor.key.number &&
          problem.index === sourceAndConnection.connectionIndex
      )
    ).toBe(false)
  })

  it('finds an encounter whose minimum level is above its maximum', () => {
    const set = readWildEncounters(rom, EMERALD_US_MAP_PROFILE).sets.find((candidate) =>
      [candidate.land, candidate.water, candidate.rockSmash, candidate.fishing].some(Boolean)
    )!
    const area = [set.land, set.water, set.rockSmash, set.fishing].find(Boolean)!
    const slot = area.slots[0]!
    const changed = source.slice()
    changed[slot.recordOffset] = 100
    changed[slot.recordOffset + 1] = 1

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'encounter-levels-reversed' &&
          problem.map?.group === set.map.group &&
          problem.map.number === set.map.number &&
          problem.index === slot.slot
      )
    ).toBe(true)
  })

  it('finds a header whose layout pointer disagrees with its layout ID', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps[0]!
    const changed = source.slice()
    changed[descriptor.headerOffset] ^= 4

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'layout-authorities-disagree' &&
          problem.map?.group === descriptor.key.group &&
          problem.map.number === descriptor.key.number
      )
    ).toBe(true)
  })

  it('distinguishes an absent event header from a non-null pointer outside the ROM', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps[0]!
    const changed = source.slice()
    changed.set([0xff, 0xff, 0xff, 0x07], descriptor.headerOffset + 4)

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'events-pointer-invalid' &&
          problem.map?.group === descriptor.key.group &&
          problem.map.number === descriptor.key.number
      )
    ).toBe(true)
  })

  it('reports an event array overlapping its header as one cause, not decoded child errors', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps.find((candidate) => {
      const events = readMapEvents(rom, candidate.header)
      return events.issues.length === 0 && events.objects.length > 0
    })!
    const eventOffset = new GbaAddressSpace(rom.size).toOffset(descriptor.header.events)
    const changed = source.slice()
    writeU32LE(changed, eventOffset + 4, descriptor.header.events)

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    const onMap = report.problems.filter(
      (problem) =>
        problem.map?.group === descriptor.key.group && problem.map.number === descriptor.key.number
    )
    expect(onMap.filter((problem) => problem.code === 'events-structure-invalid')).toHaveLength(1)
    expect(onMap.find((problem) => problem.code === 'events-structure-invalid')?.detail).toMatch(
      /overlaps its own event header/u
    )
    expect(
      onMap.some(
        (problem) =>
          problem.subject === 'object' &&
          (problem.code === 'local-id-reserved' ||
            problem.code === 'local-id-duplicate' ||
            problem.code === 'script-pointer-invalid')
      )
    ).toBe(false)
  })

  it('does not turn an unreadable destination warp array into errors on every incoming warp', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const sourceAndWarp = index.maps
      .flatMap((descriptor) =>
        readMapEvents(rom, descriptor.header).warps.map((warp, warpIndex) => ({
          descriptor,
          warp,
          warpIndex
        }))
      )
      .find(({ warp }) => {
        if (isDynamicWarp(warp)) return false
        const destination = index.get(warp.destination)
        if (!destination) return false
        const events = readMapEvents(rom, destination.header)
        return events.issues.length === 0 && events.warps.length > 0
      })!
    const destination = index.get(sourceAndWarp.warp.destination)!
    const destinationEventOffset = new GbaAddressSpace(rom.size).toOffset(destination.header.events)
    const changed = source.slice()
    writeU32LE(changed, destinationEventOffset + 8, 0xffffffff)

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'events-structure-invalid' &&
          problem.map?.group === destination.key.group &&
          problem.map.number === destination.key.number
      )
    ).toBe(true)
    expect(
      report.problems.some(
        (problem) =>
          problem.code === 'warp-destination-invalid' &&
          problem.map?.group === sourceAndWarp.descriptor.key.group &&
          problem.map.number === sourceAndWarp.descriptor.key.number &&
          problem.index === sourceAndWarp.warpIndex
      )
    ).toBe(false)
  })

  it('stops at an impossible script-table type instead of interpreting its child bytes', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps.find((candidate) => {
      const scripts = readMapScripts(rom, candidate.header)
      return scripts.issues.length === 0 && scripts.entries.length > 0
    })!
    const scriptOffset = new GbaAddressSpace(rom.size).toOffset(descriptor.header.scripts)
    const changed = source.slice()
    changed[scriptOffset] = 0xff

    const report = inspectMapProblems(RomImage.from(changed), EMERALD_US_MAP_PROFILE)
    const problem = report.problems.find(
      (candidate) =>
        candidate.code === 'script-table-malformed' &&
        candidate.map?.group === descriptor.key.group &&
        candidate.map.number === descriptor.key.number
    )
    expect(problem?.detail).toMatch(/unsupported entry type 255/u)
  })

  it('does not count an expanded image as a map problem', () => {
    const expanded = new Uint8Array(source.length + 1024)
    expanded.fill(0xff)
    expanded.set(source)
    const report = inspectMapProblems(RomImage.from(expanded), EMERALD_US_MAP_PROFILE)
    expect(report.problems.some((problem) => problem.code === 'map-different')).toBe(false)
  })
})

function writeU32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff
  bytes[offset + 1] = (value >>> 8) & 0xff
  bytes[offset + 2] = (value >>> 16) & 0xff
  bytes[offset + 3] = (value >>> 24) & 0xff
}
