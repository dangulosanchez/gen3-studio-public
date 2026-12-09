import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, type RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  isEdgeConnection,
  mapKeyToString,
  readMapConnections,
  readMapIndex,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import { reciprocalConnection } from './map-connection-remove'

/**
 * Sliding a neighbour along the edge it joins at — from both sides.
 *
 * Dragging a neighbour on the canvas already worked and wrote one number: this
 * map's connection offset. The far map has its own connection back, with its
 * own offset, and nothing was updating it — so the seam lined up while you were
 * looking at it and was crooked from the other side.
 *
 * **The relationship is exact, not conventional.** Across a stock Emerald there
 * are 134 reciprocal connection pairs, no one-sided ones, and in **every** pair
 * the far offset is the negation of the near one:
 *
 * ```
 * A --North, offset +7--> B          B --South, offset -7--> A
 * ```
 *
 * Which follows from what an offset means. It shifts the *neighbour* along the
 * shared edge, so shifting B seven tiles right of A is the same statement as
 * shifting A seven tiles left of B. One drag, two records, or the map is
 * inconsistent with itself.
 *
 * ## What is deliberately not done
 *
 * A one-sided connection is left one-sided. Vanilla has none, but a hack may
 * have made one on purpose — a corridor you can walk into and not back out of
 * is a real design — and inventing the return connection would be inventing
 * geometry the author did not ask for. It is reported instead.
 */

export class ConnectionOffsetError extends Error {}

/** Where the signed offset sits in a 12-byte connection record. */
const CONNECTION_OFFSET_FIELD = 4

export interface ConnectionOffsetRequest {
  readonly key: MapKey
  /** Index into this map's connection list, not its position among neighbours. */
  readonly index: number
  readonly offset: number
}

export interface PlannedConnectionOffset {
  readonly changeSet: ChangeSet
  readonly offset: number
  /** The far map whose connection back was moved with it, when there is one. */
  readonly reciprocal: { readonly key: MapKey; readonly offset: number } | null
  /**
   * Set when the far map has no connection back to this one.
   *
   * Not an error. A one-way join is a thing somebody may have meant, and this
   * says so rather than inventing the other half.
   */
  readonly oneSided: string
}

export function planConnectionOffset(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: ConnectionOffsetRequest
): PlannedConnectionOffset {
  if (!Number.isInteger(request.offset)) {
    throw new ConnectionOffsetError('An offset is a whole number of metatiles.')
  }

  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    throw new ConnectionOffsetError(`Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const connections = readMapConnections(rom, descriptor.header)
  if (!connections.valid) {
    throw new ConnectionOffsetError(
      `Map ${mapKeyToString(request.key)}'s connections cannot be read: ` +
        connections.issues.map((issue) => issue.detail).join('; ')
    )
  }
  const connection = connections.connections[request.index]
  if (!connection) {
    throw new ConnectionOffsetError(
      `Map ${mapKeyToString(request.key)} has no connection ${request.index}.`
    )
  }

  // Dive and emerge join two maps at the same place rather than along an edge,
  // so there is no direction to slide in and the number means nothing.
  if (!isEdgeConnection(connection.direction)) {
    throw new ConnectionOffsetError(
      `A ${ConnectionDirection[connection.direction] ?? 'dive or emerge'} connection joins two ` +
        'maps in the same place rather than along an edge, so it has no offset to set.'
    )
  }

  const builder = new ChangeSetBuilder(
    rom,
    `Slide ${mapKeyToString(connection.destination)} to offset ${request.offset}`
  )
  builder.patch(
    connection.recordOffset + CONNECTION_OFFSET_FIELD,
    new BinaryWriter(4).s32(request.offset).toBytes(),
    `Offset ${request.offset}`
  )

  // The far map's own connection back, moved by the same amount in the other
  // direction. Measured across a stock Emerald: 134 pairs, every one negated.
  const farDescriptor = index.get(connection.destination)
  const farConnections = farDescriptor ? readMapConnections(rom, farDescriptor.header) : null
  if (farConnections && !farConnections.valid) {
    throw new ConnectionOffsetError(
      `${mapKeyToString(connection.destination)}'s connections cannot be read, so the editor ` +
        'cannot determine whether a matching way back must move with this one.'
    )
  }
  const partner = reciprocalConnection(rom, profile, request.key, connection)
  let reciprocal: PlannedConnectionOffset['reciprocal'] = null
  if (partner) {
    const partnerDescriptor = index.get(partner.key)
    const far = partnerDescriptor
      ? readMapConnections(rom, partnerDescriptor.header).connections[partner.index]
      : undefined
    if (far) {
      builder.patch(
        far.recordOffset + CONNECTION_OFFSET_FIELD,
        new BinaryWriter(4).s32(-request.offset).toBytes(),
        `Offset ${-request.offset} on ${mapKeyToString(partner.key)}`
      )
      reciprocal = { key: partner.key, offset: -request.offset }
    }
  }

  const changeSet = builder.build()

  // Read both sides back through the ordinary decoder. Checking only the near
  // one would pass on exactly the bug this operation exists to fix.
  const applied = applyChangeSet(rom, changeSet)
  const nearAfter = readMapConnections(applied, descriptor.header).connections[request.index]
  if (!nearAfter || nearAfter.offset !== request.offset) {
    throw new ConnectionOffsetError('Verification failed: the offset did not take.')
  }
  if (nearAfter.destination.group !== connection.destination.group) {
    throw new ConnectionOffsetError('Verification failed: the connection now leads elsewhere.')
  }
  if (reciprocal) {
    const reciprocalDescriptor = readMapIndex(applied, profile).get(reciprocal.key)!
    const farAfter = readMapConnections(applied, reciprocalDescriptor.header).connections[
      partner!.index
    ]
    if (!farAfter || farAfter.offset !== -request.offset) {
      throw new ConnectionOffsetError(
        `Verification failed: ${mapKeyToString(reciprocal.key)} did not move with it.`
      )
    }
  }

  return {
    changeSet,
    offset: request.offset,
    reciprocal,
    oneSided: partner
      ? ''
      : `${mapKeyToString(connection.destination)} has no connection back to ` +
        `${mapKeyToString(request.key)}, so only this side moved. That is a one-way join, which ` +
        'may be deliberate — the other half is not invented here.'
  }
}
