import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  appendEventRecord,
  eventArrayShape,
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  type EventArrayKind,
  type MapEvents,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import type { DeclaredReference } from '@gen3/rom-alloc'
import { FIRST_LOCAL_ID, LAST_LOCAL_ID, localIdProblem, nextFreeLocalId } from './object-local-ids'
import { warpDestinationProblem } from './warp-destination'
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
 * Adding a person, warp, sign, or trigger to a map.
 *
 * The second thing in the map domain to change a structure's size, and much the
 * smaller of the two. A map points at a 20-byte header holding four counts and
 * four pointers:
 *
 * ```
 * +0 object count   +4  → objects
 * +1 warp count     +8  → warps
 * +2 coord count    +12 → coords
 * +3 bg count       +16 → backgrounds
 * ```
 *
 * Each array is reached by its own pointer, so growing one is a payload, one
 * repointed word, and one changed byte. The other three arrays are not touched
 * and do not move — which is why this is a far cheaper operation than its place
 * on the roadmap suggested.
 *
 * **Ownership.** Measured across vanilla: 507 distinct event bundles for 518
 * maps, and only 12 maps share one. So the exclusive case is the overwhelming
 * norm and detach is almost never needed here — unlike layouts. Sharing is still
 * reported through `SemanticImpact` rather than assumed away, because a hack may
 * have arranged things differently.
 *
 * **Appending, not inserting.** New records go on the end. Warps are addressed
 * by array index from other maps, so a record placed anywhere else would
 * silently redirect every warp in the game that pointed past it. See
 * `docs/architecture/deletion-register.md`.
 */

const EVENT_HEADER_SIZE = 20

/** Where each array's count and pointer sit inside the 20-byte header. */
const ARRAY_SLOTS: Readonly<
  Record<EventArrayKind, { readonly count: number; readonly pointer: number }>
> = {
  object: { count: 0, pointer: 4 },
  warp: { count: 1, pointer: 8 },
  coord: { count: 2, pointer: 12 },
  background: { count: 3, pointer: 16 }
}

export interface MapEventAddRequest {
  readonly key: MapKey
  readonly kind: EventArrayKind
  /** Field values for the new record, by the same keys the field editor uses. */
  readonly values: Readonly<Record<string, number>>
  /** Which background-event shape to write, when adding one. */
  readonly bgKind?: number
  /** Start from a copy of this record in the same array; `values` then override it. */
  readonly copyOf?: number
  readonly policy: SemanticImpact['policy']
}

export interface AddedEvent {
  readonly events: MapEvents
  /** Where the new record landed in its array. */
  readonly index: number
}

function refuse(reason: PayloadRefusalReason, detail: string): PayloadOutcome<MapEvents> {
  return { refusal: { reason, detail, consumers: [] } }
}

/** Maps whose header points at the same event bundle. */
export function mapsSharingEvents(
  maps: readonly { readonly key: MapKey; readonly header: { readonly events: number } }[],
  eventsPointer: number
): Consumer[] {
  return maps
    .filter((descriptor) => descriptor.header.events === eventsPointer)
    .map((descriptor) => ({
      id: mapKeyToString(descriptor.key),
      describedBy: `map ${mapKeyToString(descriptor.key)}`
    }))
}

/**
 * How many records of a kind a decoded bundle holds.
 *
 * Read from the decode rather than the count byte, so the verification compares
 * what the ordinary reader sees against what was intended — which is the whole
 * point of re-reading through it.
 */
function countOf(events: MapEvents, kind: EventArrayKind): number {
  switch (kind) {
    case 'object':
      return events.objects.length
    case 'warp':
      return events.warps.length
    case 'coord':
      return events.coordEvents.length
    case 'background':
      return events.bgEvents.length
  }
}

export function planMapEventAdd(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapEventAddRequest,
  options: OwnedPayloadOptions
): PayloadOutcome<MapEvents> {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const headerOffset = space.tryToOffset(descriptor.header.events)
  if (headerOffset === null || headerOffset + EVENT_HEADER_SIZE > rom.size) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)} has no readable event header, so there is no array ` +
        'to add to. Creating one from nothing is a different operation.'
    )
  }

  const slot = ARRAY_SLOTS[request.kind]
  const shape = eventArrayShape(request.kind, request.bgKind)
  const existingCount = rom.readU8(headerOffset + slot.count)
  const arrayPointer = rom.readU32LE(headerOffset + slot.pointer)
  const arrayOffset = existingCount === 0 ? null : space.tryToOffset(arrayPointer)

  if (existingCount > 0 && arrayOffset === null) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)}'s ${shape.label.toLowerCase()} array does not address ` +
        'this ROM.'
    )
  }

  const existingBytes =
    arrayOffset === null
      ? new Uint8Array(0)
      : rom.readBytes(arrayOffset, existingCount * shape.stride)

  // The intended bundle is read before the write so the local id can be chosen
  // against what the ROM actually holds.
  const before = readMapEvents(rom, descriptor.header)

  // A duplicate starts from the original's bytes, so its script pointer — no
  // field carries one — and a sign's kind byte come with it.
  let template: Uint8Array | undefined
  if (request.copyOf !== undefined) {
    if (request.copyOf >= existingCount) {
      return refuse(
        'out-of-bounds',
        `Map ${mapKeyToString(request.key)} has no ${shape.label.toLowerCase()} ` +
          `${request.copyOf} to copy.`
      )
    }
    template = existingBytes.slice(
      request.copyOf * shape.stride,
      (request.copyOf + 1) * shape.stride
    )
  }

  // A person's local id is its identity to every script on the map, so the
  // domain picks it rather than the renderer, which only knows how many rows it
  // drew. Counting is not identity: deleting object 2 from [1, 2, 3] leaves a
  // count of 2 and an id 3 that is still taken.
  const values = { ...request.values }
  if (request.kind === 'object') {
    if (values['localId'] === undefined) {
      const free = nextFreeLocalId(before)
      if (free === null) {
        return refuse(
          'out-of-bounds',
          `Map ${mapKeyToString(request.key)} already uses every local ID from ` +
            `${FIRST_LOCAL_ID} to ${LAST_LOCAL_ID}, so a new person has no number scripts ` +
            'could address it by.'
        )
      }
      values['localId'] = free
    } else {
      const problem = localIdProblem(before, values['localId'])
      if (problem) return refuse('out-of-bounds', problem)
    }
  }

  // A new warp is placed with everything zeroed, which names map 0.0 warp 0.
  // That is a real destination in a stock Emerald and in every hack that has
  // not emptied it — but it is a claim about the ROM in front of us, so it is
  // checked rather than assumed.
  // A copied warp is checked against the destination it copied.
  if (request.kind === 'warp') {
    const copied = request.copyOf === undefined ? undefined : before.warps[request.copyOf]
    const problem = warpDestinationProblem(
      rom,
      profile,
      {
        group: values['destinationGroup'] ?? copied?.destination.group ?? 0,
        number: values['destinationNumber'] ?? copied?.destination.number ?? 0
      },
      values['destinationWarpId'] ?? copied?.destinationWarpId ?? 0
    )
    if (problem) return refuse('out-of-bounds', problem.detail)
  }

  let grown: ReturnType<typeof appendEventRecord>
  try {
    grown = appendEventRecord(existingBytes, request.kind, values, request.bgKind, template)
  } catch (error) {
    return refuse('out-of-bounds', (error as Error).message)
  }

  // An empty array has a null pointer and no span. Allocating for it is still a
  // relocation — there is simply nothing to move — so the source is a zero-length
  // span at the header, which owns no bytes and overlaps nothing.
  const source =
    arrayOffset === null
      ? { start: headerOffset + EVENT_HEADER_SIZE, length: 0 }
      : { start: arrayOffset, length: existingBytes.length }

  const consumers = mapsSharingEvents(index.maps, descriptor.header.events)
  const requestedConsumer = consumers.find(
    (consumer) => consumer.id === mapKeyToString(request.key)
  ) ?? { id: mapKeyToString(request.key), describedBy: `map ${mapKeyToString(request.key)}` }

  const owners: DeclaredReference[] = [
    {
      offset: headerOffset + slot.pointer,
      describedBy: `map ${mapKeyToString(request.key)} ${shape.label.toLowerCase()} array pointer`
    }
  ]
  const metadata: MetadataPatch[] = [
    {
      offset: headerOffset + slot.count,
      bytes: Uint8Array.from([grown.count]),
      describedBy: `map ${mapKeyToString(request.key)} ${shape.label.toLowerCase()} count`
    }
  ]

  return planOwnedPayload<MapEvents>(
    rom,
    {
      source,
      payload: grown.bytes,
      owners,
      metadata,
      impact: { consumers, requestedConsumer, policy: request.policy },
      // `readMapEvents` follows the header, which the candidate image has
      // already had repointed, so the resolved address is not used directly.
      decode: (image) => readMapEvents(image, descriptor.header),
      intended: before,
      differences: (intended, observed) => {
        const problems: string[] = []
        const wanted = countOf(intended, request.kind) + 1
        const got = countOf(observed, request.kind)
        if (got !== wanted) {
          problems.push(
            `the map reads back ${got} ${shape.label.toLowerCase()} events, not ${wanted}`
          )
        }
        // Every other array must be exactly as it was: this operation moves one
        // array and nothing else, and that is the claim worth checking.
        for (const other of ['object', 'warp', 'coord', 'background'] as const) {
          if (other === request.kind) continue
          if (countOf(observed, other) !== countOf(intended, other)) {
            problems.push(
              `${other} events changed from ${countOf(intended, other)} to ${countOf(observed, other)}`
            )
          }
        }
        for (const issue of observed.issues) problems.push(issue.detail)
        return problems
      },
      describedBy: `map ${mapKeyToString(request.key)} ${shape.label.toLowerCase()} events`
    },
    { ...options, alignment: options.alignment ?? 4 }
  )
}
