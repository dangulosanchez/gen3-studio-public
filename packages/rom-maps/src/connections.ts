import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import type { MapHeader } from './map-header'
import type { MapIndexIssue, MapKey } from './map-index'

export const MAP_CONNECTIONS_SIZE = 8
export const MAP_CONNECTION_SIZE = 12

/**
 * Connection directions.
 *
 * Verified against a clean ROM: Littleroot connects to Route 101 as 2, and
 * Route 101 connects back as 1, so 2 is north and 1 south. Petalburg's west
 * connection is 3 and its east 4.
 */
export enum ConnectionDirection {
  None = 0,
  South = 1,
  North = 2,
  West = 3,
  East = 4,
  Dive = 5,
  Emerge = 6
}

export interface MapConnection {
  /** Where this record starts in the ROM, so it can be written in place. */
  readonly recordOffset: RomOffset
  readonly direction: ConnectionDirection
  /**
   * Signed shift along the shared edge, in metatiles.
   *
   * Positive moves the neighbour right for north and south connections, or
   * down for east and west.
   */
  readonly offset: number
  readonly destination: MapKey
  readonly raw: Uint8Array
}

export interface MapConnectionsResult {
  readonly connections: readonly MapConnection[]
  /** False when bytes were withheld because the list structure is not trustworthy. */
  readonly valid: boolean
  readonly issues: readonly MapIndexIssue[]
}

/** The four names an edge connection can carry, which a canvas places by. */
export type EdgeDirectionLabel = 'North' | 'South' | 'West' | 'East'

export function directionLabel(direction: ConnectionDirection): string {
  return ConnectionDirection[direction] ?? `Unknown ${direction}`
}

/**
 * The same label, narrowed, for the edge directions a neighbour can have.
 *
 * Callers drawing a neighbour have already filtered to an edge connection, and
 * what they need back is one of four names rather than a string — so that
 * sending some other vocabulary is a type error where it is written instead of
 * an empty canvas somewhere else. Dive and emerge have no edge and are refused.
 */
export function edgeDirectionLabel(direction: ConnectionDirection): EdgeDirectionLabel {
  switch (direction) {
    case ConnectionDirection.North:
      return 'North'
    case ConnectionDirection.South:
      return 'South'
    case ConnectionDirection.West:
      return 'West'
    case ConnectionDirection.East:
      return 'East'
    default:
      throw new Error(`${directionLabel(direction)} is not an edge connection`)
  }
}

/** Dive and emerge connect vertically between surfaces, not along an edge. */
export function isEdgeConnection(direction: ConnectionDirection): boolean {
  return (
    direction === ConnectionDirection.North ||
    direction === ConnectionDirection.South ||
    direction === ConnectionDirection.East ||
    direction === ConnectionDirection.West
  )
}

/**
 * Reads a map's connections.
 *
 * `MapConnections` holds a count and a pointer; each entry is 12 bytes with
 * padding after the direction byte so the signed offset stays aligned.
 */
export function readMapConnections(
  rom: RomImage,
  header: MapHeader,
  maximumCount = 64
): MapConnectionsResult {
  const issues: MapIndexIssue[] = []
  const space = new GbaAddressSpace(rom.size)

  const listOffset = space.tryToOffset(header.connections)
  if (listOffset === null) {
    if (header.connections === 0) return { connections: [], valid: true, issues }
    issues.push({ root: 'connections', detail: 'Connection list does not address this ROM' })
    return { connections: [], valid: false, issues }
  }

  if (listOffset + MAP_CONNECTIONS_SIZE > rom.size) {
    issues.push({ root: 'connections', detail: 'Connection list runs past the end of the ROM' })
    return { connections: [], valid: false, issues }
  }

  const count = rom.readS32LE(listOffset)
  const arrayPointer: GbaPointer = rom.readU32LE(listOffset + 4)

  if (count === 0) return { connections: [], valid: true, issues }
  if (count < 0) {
    issues.push({ root: 'connections', detail: `Connection count ${count} is negative` })
    return { connections: [], valid: false, issues }
  }
  if (count > maximumCount) {
    issues.push({ root: 'connections', detail: `Connection count ${count} is implausible` })
    return { connections: [], valid: false, issues }
  }

  const arrayOffset = space.tryToOffset(arrayPointer)
  if (arrayOffset === null || arrayOffset + count * MAP_CONNECTION_SIZE > rom.size) {
    issues.push({ root: 'connections', detail: 'Connection array does not address this ROM' })
    return { connections: [], valid: false, issues }
  }

  const arrayEnd = arrayOffset + count * MAP_CONNECTION_SIZE
  const listEnd = listOffset + MAP_CONNECTIONS_SIZE
  if (arrayOffset < listEnd && listOffset < arrayEnd) {
    issues.push({ root: 'connections', detail: 'Connection array overlaps its own list header' })
    return { connections: [], valid: false, issues }
  }

  const connections: MapConnection[] = []
  for (let index = 0; index < count; index += 1) {
    const entry = arrayOffset + index * MAP_CONNECTION_SIZE
    connections.push({
      recordOffset: entry,
      direction: rom.readU8(entry) as ConnectionDirection,
      offset: rom.readS32LE(entry + 4),
      destination: { group: rom.readU8(entry + 8), number: rom.readU8(entry + 9) },
      raw: rom.readBytes(entry, MAP_CONNECTION_SIZE)
    })
  }

  return { connections, valid: true, issues }
}
