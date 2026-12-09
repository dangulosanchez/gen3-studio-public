import type { MapEdit } from './map-write'

/**
 * Joining two maps at an edge, in a source project.
 *
 * A connection is the one map record that is **half a fact**. The data says
 * "my north edge is Oldale Town"; it does not say Oldale's south edge is here,
 * and the engine does not infer it. A player walking north and being unable to
 * walk back reads as an engine bug rather than as two lines of JSON disagreeing,
 * so both halves are written together unless somebody asks for a one-way join.
 *
 * These are `MapEdit`s rather than whole plans, so they go through
 * `planMapWrite` like every other edit and inherit its precondition check and
 * its canonical-formatting warning. A caller wanting both halves plans two
 * edits against two maps and applies them together.
 */

/** The project's own words, which are not the ROM's numbers. */
export type ConnectionDirectionName = 'up' | 'down' | 'left' | 'right' | 'dive' | 'emerge'

/**
 * ROM direction byte to the project's word.
 *
 * Worth reading twice, because it is not the obvious mapping: the ROM's
 * `South = 1` is the project's `down` and `North = 2` is `up`. A transposition
 * here joins two maps along the wrong edges — which draws correctly in an
 * editor and walks wrongly in game, so nothing catches it but playing.
 */
const NAME_BY_NUMBER: Readonly<Record<number, ConnectionDirectionName>> = {
  1: 'down',
  2: 'up',
  3: 'left',
  4: 'right',
  5: 'dive',
  6: 'emerge'
}

const NUMBER_BY_NAME: Readonly<Record<ConnectionDirectionName, number>> = {
  down: 1,
  up: 2,
  left: 3,
  right: 4,
  dive: 5,
  emerge: 6
}

export function connectionDirectionName(direction: number): ConnectionDirectionName | null {
  return NAME_BY_NUMBER[direction] ?? null
}

export function connectionDirectionNumber(name: ConnectionDirectionName): number {
  return NUMBER_BY_NAME[name]
}

/**
 * A direction read from a `map.json`, checked rather than cast.
 *
 * The readers type it as a plain string because that is what the file holds.
 * Casting would let a typo — `"north"`, say, which is not one of the six words
 * the project uses — travel silently into a write that reorders the list by an
 * undefined number and joins the map along an edge nobody chose.
 */
export function asConnectionDirection(value: string): ConnectionDirectionName {
  if (value in NUMBER_BY_NAME) return value as ConnectionDirectionName
  throw new Error(
    `"${value}" is not a connection direction; expected one of ${Object.keys(NUMBER_BY_NAME).join(', ')}`
  )
}

/**
 * The direction that faces a given one.
 *
 * A table rather than a negation because `dive` and `emerge` are each other's
 * opposite without being a compass axis; treating them arithmetically would
 * quietly produce nonsense for underwater maps.
 */
export function oppositeDirection(direction: ConnectionDirectionName): ConnectionDirectionName {
  const opposites: Readonly<Record<ConnectionDirectionName, ConnectionDirectionName>> = {
    up: 'down',
    down: 'up',
    left: 'right',
    right: 'left',
    dive: 'emerge',
    emerge: 'dive'
  }
  return opposites[direction]
}

/**
 * The offset the far map needs so the two edges line up.
 *
 * Negated for the compass directions: an offset is a shift along the shared
 * edge, and each map measures it from its own side. Dive and emerge stack
 * vertically and have no shared edge to shift along, so theirs is zero rather
 * than a meaningless `-0`.
 */
export function mirroredOffset(direction: ConnectionDirectionName, offset: number): number {
  return direction === 'dive' || direction === 'emerge' ? 0 : -offset
}

export interface ProjectConnection {
  /** `MAP_OLDALE_TOWN`. */
  readonly map: string
  readonly offset: number
  readonly direction: ConnectionDirectionName
}

export function readConnections(document: Record<string, unknown>): ProjectConnection[] {
  const raw = document.connections
  return Array.isArray(raw) ? (raw as ProjectConnection[]) : []
}

/**
 * Ordered, so the same set of connections always serialises to the same bytes.
 *
 * Without this a relink that changes nothing still shows as touching the file,
 * and `git diff` stops being a usable review of what the tool did.
 */
function write(document: Record<string, unknown>, connections: readonly ProjectConnection[]): void {
  document.connections = [...connections].sort(
    (a, b) =>
      NUMBER_BY_NAME[a.direction] - NUMBER_BY_NAME[b.direction] || a.map.localeCompare(b.map)
  )
}

/**
 * Adds a connection, replacing whatever the map had in that direction.
 *
 * Replacing rather than appending, because a map has one northern neighbour.
 * Two `up` entries is not a richer map — it is a map whose second entry the
 * engine never reads, shown by an editor as a join that does not work.
 */
export function addConnection(connection: ProjectConnection): MapEdit {
  return {
    reason: `Connect ${connection.direction} to ${connection.map}`,
    apply: (document) => {
      const kept = readConnections(document).filter(
        (entry) => entry.direction !== connection.direction
      )
      write(document, [...kept, connection])
    }
  }
}

/**
 * Removes the connection in a direction, optionally only when it leads somewhere
 * particular.
 *
 * `towards` guards the case that matters during a relink: another edit may have
 * replaced the join since this removal was planned, and removing by direction
 * alone would then take out a connection nobody asked about.
 */
export function removeConnection(
  direction: ConnectionDirectionName,
  towards: string | null = null
): MapEdit {
  return {
    reason: towards ? `Disconnect ${direction} from ${towards}` : `Disconnect ${direction}`,
    apply: (document) => {
      write(
        document,
        readConnections(document).filter(
          (entry) => entry.direction !== direction || (towards !== null && entry.map !== towards)
        )
      )
    }
  }
}

/** Moves an existing connection along its shared edge. */
export function offsetConnection(direction: ConnectionDirectionName, offset: number): MapEdit {
  return {
    reason: `Shift the ${direction} connection to ${offset}`,
    apply: (document) => {
      write(
        document,
        readConnections(document).map((entry) =>
          entry.direction === direction ? { ...entry, offset } : entry
        )
      )
    }
  }
}
