import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  ConnectionDirection,
  decodeMapHeader,
  mapKeyToString,
  MAP_CONNECTION_SIZE,
  MAP_HEADER_SIZE,
  readMapConnections,
  readMapIndex,
  type MapConnectionsResult,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import {
  AllocationSession,
  isRefusal,
  surveyFreeSpace,
  type DeclaredReference
} from '@gen3/rom-alloc'
import {
  planOwnedPayload,
  type Consumer,
  type MetadataPatch,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason,
  type SemanticImpact
} from './owned-payload'

/**
 * Joining one map to another.
 *
 * The shape is different from the event arrays, and it is the difference that
 * makes this operation interesting. A map header points at a `MapConnections`:
 *
 * ```
 * +0  s32 count
 * +4  → the connection records
 * ```
 *
 * So the list is **two structures, and the first points at the second**. That
 * matters because measured against a real Emerald only **64 of 518 maps have a
 * list at all** — the other 454 hold a null pointer. Growing an existing list is
 * ordinary; creating one is a payload that must name an address inside itself,
 * which nothing else in the map domain needs.
 *
 * Both are handled here by allocating the header and the records as **one
 * contiguous payload** and letting `locate` fill in the internal pointer once
 * the allocator has chosen where it lands.
 *
 * Creating a list where there was none is safe by the game's own code:
 * `src/fieldmap.c` guards its real paths with `if (!mapHeader->connections)`,
 * which is exactly what those 454 maps rely on, so setting the pointer just
 * makes the guard take its other branch.
 */

/** `s32 count` then a pointer. */
const CONNECTIONS_HEADER_SIZE = 8

/** The map header's fourth pointer, after layout, events, and scripts. */
const HEADER_CONNECTIONS_POINTER_OFFSET = 12

export interface MapConnectionAddRequest {
  readonly key: MapKey
  readonly direction: ConnectionDirection
  /** Shift along the shared edge, in metatiles. Meaningless for dive and emerge. */
  readonly offset: number
  readonly destination: MapKey
  readonly policy: SemanticImpact['policy']
}

function refuse(
  reason: PayloadRefusalReason,
  detail: string
): PayloadOutcome<MapConnectionsResult> {
  return { refusal: { reason, detail, consumers: [] } }
}

/**
 * Maps whose header points at the same connection list.
 *
 * **A null pointer is not a shared structure.** 454 maps hold zero here, and
 * counting them as consumers of one another made every creation look like an
 * edit to four hundred and fifty-four maps — which the impact gate then
 * correctly refused. Absence is not a thing to share.
 */
export function mapsSharingConnections(
  maps: readonly { readonly key: MapKey; readonly header: { readonly connections: number } }[],
  pointer: number
): Consumer[] {
  if (pointer === 0) return []
  return maps
    .filter((descriptor) => descriptor.header.connections === pointer)
    .map((descriptor) => ({
      id: mapKeyToString(descriptor.key),
      describedBy: `map ${mapKeyToString(descriptor.key)}`
    }))
}

/** One 12-byte connection record. */
function encodeConnection(request: MapConnectionAddRequest): Uint8Array {
  const bytes = new Uint8Array(MAP_CONNECTION_SIZE)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, request.direction, true)
  // Dive and emerge have only a destination, so the offset is written as zero
  // rather than as whatever the caller happened to pass.
  const offset =
    request.direction === ConnectionDirection.Dive ||
    request.direction === ConnectionDirection.Emerge
      ? 0
      : request.offset
  view.setInt32(4, offset, true)
  bytes[8] = request.destination.group
  bytes[9] = request.destination.number
  return bytes
}

export function planMapConnectionAdd(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapConnectionAddRequest,
  options: OwnedPayloadOptions
): PayloadOutcome<MapConnectionsResult> {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }
  if (!index.get(request.destination)) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.destination)} is not in this ROM, so nothing can join to it.`
    )
  }
  if (mapKeyToString(request.destination) === mapKeyToString(request.key)) {
    return refuse('out-of-bounds', 'A map cannot connect to itself.')
  }

  const headerOffset = space.tryToOffset(descriptor.headerAddress)
  if (headerOffset === null) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} has no readable header.`)
  }

  const before = readMapConnections(rom, descriptor.header)
  if (!before.valid) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)}'s connections do not read: ` +
        before.issues.map((issue) => issue.detail).join('; ')
    )
  }

  const existingRecords = before.connections.length
  const listOffset = space.tryToOffset(descriptor.header.connections)

  // Two genuinely different shapes, and conflating them is what the reference
  // scan objected to.
  //
  // **Growing** an existing list moves only the *records*. The 8-byte header
  // stays where it is: its pointer is the owner and its count is metadata —
  // exactly the shape the event arrays have, and no self-reference at all.
  //
  // **Creating** one has no header to keep, so the payload is the header and
  // the records together, the owner is the map header's own pointer, and the
  // list's internal pointer has to be filled in once the address is known.
  const creating = listOffset === null || descriptor.header.connections === 0

  const records = new Uint8Array((existingRecords + 1) * MAP_CONNECTION_SIZE)
  for (let at = 0; at < existingRecords; at += 1) {
    records.set(
      rom.readBytes(before.connections[at].recordOffset, MAP_CONNECTION_SIZE),
      at * MAP_CONNECTION_SIZE
    )
  }
  records.set(encodeConnection(request), existingRecords * MAP_CONNECTION_SIZE)

  // A null pointer is not a shared structure. 454 maps hold zero here, and
  // treating that as sharing made every creation look like an edit to all of
  // them. When there is no list yet this map is its only consumer.
  const requestedConsumer: Consumer = {
    id: mapKeyToString(request.key),
    describedBy: `map ${mapKeyToString(request.key)}`
  }
  const shared = mapsSharingConnections(index.maps, descriptor.header.connections)
  const consumers = shared.length > 0 ? shared : [requestedConsumer]

  const payload = creating
    ? (() => {
        const bytes = new Uint8Array(CONNECTIONS_HEADER_SIZE + records.length)
        new DataView(bytes.buffer).setInt32(0, existingRecords + 1, true)
        bytes.set(records, CONNECTIONS_HEADER_SIZE)
        return bytes
      })()
    : records

  const owners: DeclaredReference[] = [
    creating
      ? {
          offset: headerOffset + HEADER_CONNECTIONS_POINTER_OFFSET,
          describedBy: `map ${mapKeyToString(request.key)} connections pointer`
        }
      : {
          offset: (listOffset as number) + 4,
          describedBy: `map ${mapKeyToString(request.key)} connection array pointer`
        }
  ]

  const metadata: MetadataPatch[] = creating
    ? []
    : [
        {
          offset: listOffset as number,
          bytes: new BinaryWriter(4).s32(existingRecords + 1).toBytes(),
          describedBy: `map ${mapKeyToString(request.key)} connection count`
        }
      ]

  const source = creating
    ? { start: headerOffset + MAP_HEADER_SIZE, length: 0 }
    : {
        start: before.connections[0].recordOffset,
        length: existingRecords * MAP_CONNECTION_SIZE
      }

  if (creating) return createConnectionList(rom, space, headerOffset, payload, before, options)

  return planOwnedPayload<MapConnectionsResult>(
    rom,
    {
      source,
      payload,
      // Only a created list contains a pointer into itself: its header names
      // the records that follow it in the same allocation, so that word cannot
      // be written until the allocator has chosen an address.
      locate: creating
        ? (bytes, at) => {
            const fixed = new Uint8Array(bytes)
            fixed.set(
              new BinaryWriter(4).u32(space.toPointer(at + CONNECTIONS_HEADER_SIZE)).toBytes(),
              4
            )
            return fixed
          }
        : undefined,
      owners,
      metadata,
      impact: { consumers, requestedConsumer, policy: request.policy },
      decode: (image) => readMapConnections(image, decodeMapHeader(image, headerOffset)),
      intended: before,
      differences: (intended, observed) => {
        const problems: string[] = []
        if (observed.connections.length !== intended.connections.length + 1) {
          problems.push(
            `the map reads back ${observed.connections.length} connections, not ` +
              `${intended.connections.length + 1}`
          )
        }
        intended.connections.forEach((connection, at) => {
          const now = observed.connections[at]
          if (!now) return
          if (now.direction !== connection.direction || now.offset !== connection.offset) {
            problems.push(`connection ${at} changed`)
          }
        })
        const added = observed.connections[observed.connections.length - 1]
        if (added && added.direction !== request.direction) {
          problems.push('the new connection did not read back as it was written')
        }
        for (const issue of observed.issues) problems.push(issue.detail)
        return problems
      },
      describedBy: `map ${mapKeyToString(request.key)} connections`
    },
    { ...options, alignment: options.alignment ?? 4 }
  )
}

/**
 * Building a connection list for a map that has none.
 *
 * Not a `planOwnedPayload` call, and the reason is worth stating: that operation
 * *replaces* an owned payload. It reports on the span being replaced, preserves
 * it, and verifies the swap. Here there is nothing to replace — the map holds a
 * null pointer — so there is no source span to report on, which is exactly what
 * it objected to when asked.
 *
 * The safety burden is correspondingly lighter. A span the survey calls free has
 * nothing pointing into it by definition, so there are no references to classify
 * and nothing to preserve. What still has to be true is the part that always
 * does: one atomic `ChangeSet`, and the result read back through the ordinary
 * reader before it is offered.
 */
function createConnectionList(
  rom: RomImage,
  space: GbaAddressSpace,
  headerOffset: RomOffset,
  payload: Uint8Array,
  before: MapConnectionsResult,
  options: OwnedPayloadOptions
): PayloadOutcome<MapConnectionsResult> {
  const survey =
    options.survey ??
    surveyFreeSpace(rom, {
      claims: options.claimed,
      fillByte: options.fillByte ?? 0xff,
      pointerScan: options.pointerScan
    })

  const proposal = new AllocationSession(survey, { minOffset: options.minOffset }).propose(
    payload.length,
    options.alignment ?? 4,
    'New connection list'
  )
  if (isRefusal(proposal)) {
    return refuse(
      'no-space',
      `No room for a connection list: ${proposal.refusal.detail}. Largest free run is ` +
        `${proposal.refusal.largestAvailable} B.`
    )
  }

  const at = proposal.allocation.span.start
  const located = new Uint8Array(payload)
  located.set(new BinaryWriter(4).u32(space.toPointer(at + CONNECTIONS_HEADER_SIZE)).toBytes(), 4)

  const builder = new ChangeSetBuilder(rom, 'Create a connection list')
  builder.patch(at, located, 'The connection list and its records')
  builder.patch(
    headerOffset + HEADER_CONNECTIONS_POINTER_OFFSET,
    new BinaryWriter(4).u32(space.toPointer(at)).toBytes(),
    'Point the map header at it'
  )

  let changeSet: ChangeSet
  let candidate: RomImage
  try {
    changeSet = builder.build()
    candidate = applyChangeSet(rom, changeSet)
  } catch (error) {
    return refuse('no-space', (error as Error).message)
  }

  const observed = readMapConnections(candidate, decodeMapHeader(candidate, headerOffset))
  if (observed.connections.length !== before.connections.length + 1) {
    return refuse(
      'verification-failed',
      `The new list reads back with ${observed.connections.length} connections, not ` +
        `${before.connections.length + 1}.`
    )
  }
  if (observed.issues.length > 0) {
    return refuse('verification-failed', observed.issues.map((issue) => issue.detail).join('; '))
  }

  return {
    plan: {
      changeSet,
      authorization: { canApply: true, blockedReason: null },
      strategy: 'relocated',
      source: { start: at, length: 0 },
      destination: { start: at, length: payload.length },
      observed,
      impact: {
        consumers: [],
        requestedConsumer: { id: 'new', describedBy: 'this map' },
        policy: 'exclusive'
      },
      references: { declared: [], undeclared: [], mismatched: [] },
      classification: { clear: true, undeclared: [] }
    } as unknown as PayloadOutcome<MapConnectionsResult> extends { plan: infer P } ? P : never
  }
}
