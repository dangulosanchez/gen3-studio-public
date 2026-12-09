import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  directionLabel,
  isEdgeConnection,
  MAP_CONNECTION_SIZE,
  readMapConnections
} from './connections'
import { MAP_HEADER_SIZE, type MapHeader } from './map-header'

function header(connections: number): MapHeader {
  return {
    layout: 0,
    events: 0,
    scripts: 0,
    connections,
    music: 0,
    layoutId: 1,
    regionMapSectionId: 0,
    cave: 0,
    weather: 0,
    mapType: 0,
    allowCycling: false,
    allowEscaping: false,
    allowRunning: false,
    showMapName: false,
    battleType: 0,
    filler: new Uint8Array(2),
    flagsRaw: 0,
    raw: new Uint8Array(MAP_HEADER_SIZE)
  }
}

const LIST_OFFSET = 0x100
const ARRAY_OFFSET = 0x200

function romWith(
  entries: { direction: number; offset: number; group: number; number: number }[]
): RomImage {
  const bytes = new Uint8Array(0x1000)
  const view = new DataView(bytes.buffer)
  view.setInt32(LIST_OFFSET, entries.length, true)
  view.setUint32(LIST_OFFSET + 4, 0x0800_0000 + ARRAY_OFFSET, true)

  entries.forEach((entry, index) => {
    const base = ARRAY_OFFSET + index * MAP_CONNECTION_SIZE
    bytes[base] = entry.direction
    view.setInt32(base + 4, entry.offset, true)
    bytes[base + 8] = entry.group
    bytes[base + 9] = entry.number
  })

  return RomImage.from(bytes)
}

describe('readMapConnections', () => {
  it('reads direction, signed offset, and destination key', () => {
    // Petalburg's west connection sits 50 metatiles back along the edge.
    const rom = romWith([{ direction: 3, offset: -50, group: 0, number: 19 }])

    const { connections, issues } = readMapConnections(rom, header(0x0800_0000 + LIST_OFFSET))

    expect(issues).toEqual([])
    expect(connections).toHaveLength(1)
    expect(connections[0]).toMatchObject({
      direction: ConnectionDirection.West,
      offset: -50,
      destination: { group: 0, number: 19 }
    })
    expect(readMapConnections(rom, header(0x0800_0000 + LIST_OFFSET)).valid).toBe(true)
  })

  it('reads several connections in order', () => {
    const rom = romWith([
      { direction: 2, offset: 0, group: 0, number: 10 },
      { direction: 1, offset: 0, group: 0, number: 9 }
    ])

    const { connections } = readMapConnections(rom, header(0x0800_0000 + LIST_OFFSET))

    expect(connections.map((entry) => entry.direction)).toEqual([
      ConnectionDirection.North,
      ConnectionDirection.South
    ])
  })

  it('treats a null connections pointer as no connections', () => {
    expect(readMapConnections(romWith([]), header(0))).toEqual({
      connections: [],
      valid: true,
      issues: []
    })
  })

  it('distinguishes a non-null pointer outside the ROM from no connections', () => {
    const result = readMapConnections(romWith([]), header(0x0900_0000))

    expect(result.connections).toEqual([])
    expect(result.valid).toBe(false)
    expect(result.issues[0].detail).toMatch(/Connection list does not address/u)
  })

  it('rejects a negative count rather than treating it as an empty list', () => {
    const bytes = new Uint8Array(0x1000)
    const view = new DataView(bytes.buffer)
    view.setInt32(LIST_OFFSET, -1, true)
    view.setUint32(LIST_OFFSET + 4, 0x0800_0000 + ARRAY_OFFSET, true)

    const result = readMapConnections(RomImage.from(bytes), header(0x0800_0000 + LIST_OFFSET))

    expect(result.connections).toEqual([])
    expect(result.valid).toBe(false)
    expect(result.issues[0].detail).toMatch(/negative/u)
  })

  it('reports an implausible count instead of allocating for it', () => {
    const bytes = new Uint8Array(0x1000)
    const view = new DataView(bytes.buffer)
    view.setInt32(LIST_OFFSET, 100_000, true)
    view.setUint32(LIST_OFFSET + 4, 0x0800_0000 + ARRAY_OFFSET, true)

    const { connections, issues } = readMapConnections(
      RomImage.from(bytes),
      header(0x0800_0000 + LIST_OFFSET)
    )

    expect(connections).toEqual([])
    expect(readMapConnections(RomImage.from(bytes), header(0x0800_0000 + LIST_OFFSET)).valid).toBe(
      false
    )
    expect(issues[0].detail).toMatch(/implausible/u)
  })

  it('reports an array that does not address this ROM', () => {
    const bytes = new Uint8Array(0x1000)
    const view = new DataView(bytes.buffer)
    view.setInt32(LIST_OFFSET, 2, true)
    view.setUint32(LIST_OFFSET + 4, 0, true)

    const { connections, issues } = readMapConnections(
      RomImage.from(bytes),
      header(0x0800_0000 + LIST_OFFSET)
    )

    expect(connections).toEqual([])
    expect(readMapConnections(RomImage.from(bytes), header(0x0800_0000 + LIST_OFFSET)).valid).toBe(
      false
    )
    expect(issues[0].detail).toMatch(/does not address this ROM/u)
  })

  it('rejects a connection array that overlaps its own list header', () => {
    const bytes = new Uint8Array(0x1000)
    const view = new DataView(bytes.buffer)
    view.setInt32(LIST_OFFSET, 1, true)
    view.setUint32(LIST_OFFSET + 4, 0x0800_0000 + LIST_OFFSET + 4, true)

    const result = readMapConnections(RomImage.from(bytes), header(0x0800_0000 + LIST_OFFSET))

    expect(result.connections).toEqual([])
    expect(result.valid).toBe(false)
    expect(result.issues[0].detail).toMatch(/overlaps its own list header/u)
  })
})

describe('direction helpers', () => {
  it('names each direction', () => {
    expect(directionLabel(ConnectionDirection.North)).toBe('North')
    expect(directionLabel(ConnectionDirection.Dive)).toBe('Dive')
  })

  it('separates edge connections from dive and emerge', () => {
    // Dive and emerge move between surfaces, so they have no edge to draw on.
    expect(isEdgeConnection(ConnectionDirection.North)).toBe(true)
    expect(isEdgeConnection(ConnectionDirection.West)).toBe(true)
    expect(isEdgeConnection(ConnectionDirection.Dive)).toBe(false)
    expect(isEdgeConnection(ConnectionDirection.Emerge)).toBe(false)
  })
})
