import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  decodeMapHeader,
  mapKeyToString,
  MAP_CONNECTION_SIZE,
  isEdgeConnection,
  readMapConnections,
  readMapIndex,
  type MapConnection,
  type MapConnectionsResult,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import type { DeclaredReference } from '@gen3/rom-alloc'
import {
  planOwnedPayload,
  type Consumer,
  type MetadataPatch,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason,
  type SemanticImpact
} from './owned-payload'
import { mapsSharingConnections } from './map-connection-add'

/**
 * Unjoining two maps.
 *
 * The mirror of `map-connection-add.ts`, with one decision in it that is not
 * obvious and is not a matter of taste.
 *
 * **Removing the last connection leaves a zero-count list. It does not null the
 * map header's pointer.** Nulling would reproduce the shape 454 vanilla maps
 * have, which is why it looks like the right answer, but `InitBackupMapLayoutConnections`
 * in `src/fieldmap.c` reads:
 *
 * ```c
 * if (!mapHeader->connections)
 *     return;                                    // early out
 * count = mapHeader->connections->count;
 * connection = mapHeader->connections->connections;
 * sMapConnectionFlags = sDummyConnectionFlags;   // the reset is AFTER the guard
 * ```
 *
 * `sMapConnectionFlags` is EWRAM static and is cleared only *inside* the branch
 * a null pointer skips, so a map with null connections **keeps the previous
 * map's flags**. Arrive from a neighbour that set `east`, and `GetMapBorderIdAt`
 * reports `CONNECTION_EAST` at that edge, which calls `GetIncomingConnection` —
 * whose null check exists only under `#ifdef UBFIX` and is therefore **not in
 * the shipped ROM**. It dereferences null.
 *
 * Vanilla's 454 null maps escape this because they are interiors whose grid ends
 * undefined, so `GetMapGridBlockAt(x, y) == MAPGRID_UNDEFINED` returns
 * `CONNECTION_INVALID` first. A map that *used to* have a connection is exactly
 * the case without that protection, because the player walks in from the
 * neighbour that set the flag.
 *
 * A zero-count list runs the reset, loops zero times, and reports
 * `CONNECTION_INVALID` at every edge. Same visible result, none of the hazard.
 * The four bytes of list header are a cheap price for not relying on a null
 * check the cartridge does not contain.
 */

/** The `s32 count` sits at the top of the list header; the pointer follows it. */
const CONNECTIONS_COUNT_OFFSET = 0
const CONNECTIONS_RECORDS_POINTER_OFFSET = 4

export interface MapConnectionRemoveRequest {
  readonly key: MapKey
  readonly index: number
  readonly policy: SemanticImpact['policy']
}

function refuse(
  reason: PayloadRefusalReason,
  detail: string
): PayloadOutcome<MapConnectionsResult> {
  return { refusal: { reason, detail, consumers: [] } }
}

/**
 * The connection on the far map that points back here, if there is one.
 *
 * A connection is one-directional in the data even though it is two-directional
 * to a player: walking east into a map only works if that map also has a west
 * connection back. The add offers to make the pair; removal should offer to
 * break it, or the player walks east into a room they cannot leave.
 *
 * Reported rather than done, because "delete the connection I clicked" and
 * "delete both halves" are different intents and only one of them was expressed.
 */
export function reciprocalConnection(
  rom: RomImage,
  profile: MapProfileDefinition,
  from: MapKey,
  connection: MapConnection
): { readonly key: MapKey; readonly index: number } | null {
  const opposite = OPPOSITE_DIRECTION[connection.direction]
  if (opposite === undefined) return null

  const descriptor = readMapIndex(rom, profile).get(connection.destination)
  if (!descriptor) return null

  const far = readMapConnections(rom, descriptor.header)
  const candidates = far.connections
    .map((candidate, index) => ({ candidate, index }))
    .filter(
      ({ candidate }) =>
        candidate.direction === opposite &&
        candidate.destination.group === from.group &&
        candidate.destination.number === from.number
    )

  // Direction and destination alone do not identify one connection. A map may
  // join another twice along the same edge at different offsets — vanilla does
  // it twice, and lifting the editor's restriction on that made it easier to
  // create. So the offset has to agree too: an offset shifts the neighbour
  // along the shared edge, which makes the far half the negation of this one.
  const exact = candidates.filter(({ candidate }) =>
    isEdgeConnection(connection.direction)
      ? candidate.offset === -connection.offset
      : candidate.offset === 0
  )

  // Ambiguity is reported as "no partner" rather than resolved by guesswork,
  // because the caller's next act is to change or delete whatever comes back.
  // One of two identical-looking return connections is not a coin to flip.
  if (exact.length !== 1) return null

  return { key: connection.destination, index: exact[0].index }
}

/** Dive pairs with emerge, north with south, east with west. */
export const OPPOSITE_DIRECTION: Readonly<
  Partial<Record<ConnectionDirection, ConnectionDirection>>
> = {
  [ConnectionDirection.North]: ConnectionDirection.South,
  [ConnectionDirection.South]: ConnectionDirection.North,
  [ConnectionDirection.East]: ConnectionDirection.West,
  [ConnectionDirection.West]: ConnectionDirection.East,
  [ConnectionDirection.Dive]: ConnectionDirection.Emerge,
  [ConnectionDirection.Emerge]: ConnectionDirection.Dive
}

export function planMapConnectionRemove(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapConnectionRemoveRequest,
  options: OwnedPayloadOptions
): PayloadOutcome<MapConnectionsResult> {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const headerOffset = space.tryToOffset(descriptor.headerAddress)
  const listOffset = space.tryToOffset(descriptor.header.connections)
  if (headerOffset === null || listOffset === null || descriptor.header.connections === 0) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)} has no connection list, so it is joined to nothing.`
    )
  }

  const before = readMapConnections(rom, descriptor.header)
  if (!before.valid) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)}'s connections do not read: ` +
        before.issues.map((issue) => issue.detail).join('; ')
    )
  }

  const removing = before.connections[request.index]
  if (!removing) {
    return refuse(
      'out-of-bounds',
      `This map has ${before.connections.length} connections, so there is no ${request.index} to remove.`
    )
  }

  // The last one is a metadata-only change: the count goes to zero and the
  // records stay where they are, unread. See the note at the top of this file
  // for why the header pointer is deliberately left alone.
  if (before.connections.length === 1) {
    return emptyConnectionList(rom, headerOffset, listOffset, before, request.key)
  }

  const records = new Uint8Array((before.connections.length - 1) * MAP_CONNECTION_SIZE)
  let at = 0
  before.connections.forEach((connection, position) => {
    if (position === request.index) return
    records.set(rom.readBytes(connection.recordOffset, MAP_CONNECTION_SIZE), at)
    at += MAP_CONNECTION_SIZE
  })

  const requestedConsumer: Consumer = {
    id: mapKeyToString(request.key),
    describedBy: `map ${mapKeyToString(request.key)}`
  }
  const shared = mapsSharingConnections(index.maps, descriptor.header.connections)
  const consumers = shared.length > 0 ? shared : [requestedConsumer]

  // The list header stays put — its pointer is the owner and its count is
  // metadata, exactly as when the list grows.
  const owners: DeclaredReference[] = [
    {
      offset: listOffset + CONNECTIONS_RECORDS_POINTER_OFFSET,
      describedBy: `map ${mapKeyToString(request.key)} connection array pointer`
    }
  ]
  const metadata: MetadataPatch[] = [
    {
      offset: listOffset + CONNECTIONS_COUNT_OFFSET,
      bytes: new BinaryWriter(4).s32(before.connections.length - 1).toBytes(),
      describedBy: `map ${mapKeyToString(request.key)} connection count`
    }
  ]

  return planOwnedPayload<MapConnectionsResult>(
    rom,
    {
      source: {
        start: before.connections[0].recordOffset,
        length: before.connections.length * MAP_CONNECTION_SIZE
      },
      payload: records,
      owners,
      metadata,
      impact: { consumers, requestedConsumer, policy: request.policy },
      decode: (image) => readMapConnections(image, decodeMapHeader(image, headerOffset)),
      intended: before,
      differences: (intended, observed) => {
        const problems: string[] = []
        if (observed.connections.length !== intended.connections.length - 1) {
          problems.push(
            `the map reads back ${observed.connections.length} connections, not ` +
              `${intended.connections.length - 1}`
          )
        }
        // Every survivor must be byte-for-byte what it was. A connection whose
        // offset shifted is a map that joins its neighbour crooked.
        const survivors = intended.connections.filter((_, position) => position !== request.index)
        survivors.forEach((connection, position) => {
          const now = observed.connections[position]
          if (!now) return
          if (
            now.direction !== connection.direction ||
            now.offset !== connection.offset ||
            now.destination.group !== connection.destination.group ||
            now.destination.number !== connection.destination.number
          ) {
            problems.push(`connection ${position} changed`)
          }
        })
        for (const issue of observed.issues) problems.push(issue.detail)
        return problems
      },
      describedBy: `map ${mapKeyToString(request.key)} connections`
    },
    { ...options, alignment: options.alignment ?? 4 }
  )
}

/**
 * Taking a map's only connection off it.
 *
 * One four-byte write. Not a `planOwnedPayload` call for the same reason
 * creating a list is not one: nothing is being replaced. The records array is
 * left in place and simply stops being read, which is the ordinary fate of
 * released bytes everywhere else in this codebase.
 */
function emptyConnectionList(
  rom: RomImage,
  headerOffset: number,
  listOffset: number,
  before: MapConnectionsResult,
  key: MapKey
): PayloadOutcome<MapConnectionsResult> {
  const builder = new ChangeSetBuilder(rom, `Remove map ${mapKeyToString(key)}'s last connection`)
  builder.patch(
    listOffset + CONNECTIONS_COUNT_OFFSET,
    new BinaryWriter(4).s32(0).toBytes(),
    `Set map ${mapKeyToString(key)}'s connection count to zero`
  )

  let changeSet: ChangeSet
  let candidate: RomImage
  try {
    changeSet = builder.build()
    candidate = applyChangeSet(rom, changeSet)
  } catch (error) {
    return refuse('verification-failed', (error as Error).message)
  }

  const observed = readMapConnections(candidate, decodeMapHeader(candidate, headerOffset))
  if (observed.connections.length !== 0) {
    return refuse(
      'verification-failed',
      `The list reads back with ${observed.connections.length} connections, not zero.`
    )
  }
  if (observed.issues.length > 0) {
    return refuse('verification-failed', observed.issues.map((issue) => issue.detail).join('; '))
  }

  return {
    plan: {
      changeSet,
      authorization: { canApply: true, blockedReason: null },
      strategy: 'in-place',
      source: {
        start: before.connections[0].recordOffset,
        length: before.connections.length * MAP_CONNECTION_SIZE
      },
      destination: { start: listOffset, length: 4 },
      observed,
      impact: {
        consumers: [{ id: mapKeyToString(key), describedBy: `map ${mapKeyToString(key)}` }],
        requestedConsumer: { id: mapKeyToString(key), describedBy: `map ${mapKeyToString(key)}` },
        policy: 'exclusive'
      },
      references: { declared: [], undeclared: [], mismatched: [] },
      classification: { clear: true, undeclared: [] }
    } as unknown as PayloadOutcome<MapConnectionsResult> extends { plan: infer P } ? P : never
  }
}
