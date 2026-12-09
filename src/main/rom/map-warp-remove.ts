import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  eventArrayShape,
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  removeEventRecord,
  warpRemovalImpact,
  type MapEvents,
  type MapKey,
  type MapProfileDefinition,
  type WarpRemovalImpact
} from '@gen3/rom-maps'
import type { DeclaredReference } from '@gen3/rom-alloc'
import {
  planOwnedPayload,
  type MetadataPatch,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason,
  type SemanticImpact
} from './owned-payload'
import { mapsSharingEvents } from './map-event-add'

/**
 * Taking a warp off a map.
 *
 * The one removal that could not be built alongside the other three, because a
 * warp is the only map structure whose **position in its array is its address**.
 * Every warp elsewhere in the game names its destination as a map plus an index
 * into that map's warp array, so closing a gap renumbers doors in maps nobody
 * was looking at.
 *
 * `warp-references.ts` measures exactly who that is. This picks a strategy from
 * what it finds, and the choice is not a preference:
 *
 * - **Nothing arrives past the removed warp** — shrink the array. Ordinary, and
 *   the same write as removing a person.
 * - **Something arrives past it** — keep the array its current length and
 *   **blank the warp where it stands**. Every later index holds still, so no
 *   door anywhere is redirected. It costs eight bytes.
 *
 * **Renumbering the inbound warps is deliberately not offered.** It is the
 * obvious third option and it cannot be done correctly from here: `warp`,
 * `warpsilent`, `warpdoor`, `warphole`, `warpteleport`, `warpspinenter`,
 * `warpmossdeepgym`, and `warpwhitefade` all carry a warp id as a script
 * operand, and this sweep reads map headers only. A renumber that fixed the
 * headers and missed the scripts would be wrong in precisely the places nobody
 * thinks to check.
 *
 * Warps that arrive at *this exact warp* are reported and do not block. Once it
 * is gone they lead nowhere under either strategy, and that may well be the
 * point — a door being sealed is a normal thing to want.
 */

const EVENT_HEADER_SIZE = 20

/** The warp array's count byte and pointer inside the 20-byte event header. */
const WARP_COUNT_OFFSET = 1
const WARP_POINTER_OFFSET = 8

/**
 * The coordinate a blanked warp is moved to.
 *
 * `-1` is off every map in both axes, so `GetWarpEventAtPosition` can never
 * match it — the player cannot stand on a tile that does not exist. The rest of
 * the record is left alone on purpose: the editor can still show what the warp
 * used to lead to, which is the difference between a disabled door and eight
 * bytes of mystery.
 */
const BLANKED_COORDINATE = -1

export interface MapWarpRemoveRequest {
  readonly key: MapKey
  readonly index: number
  readonly policy: SemanticImpact['policy']
}

export type WarpRemovalStrategy = 'shrunk' | 'blanked'

export interface PlannedWarpRemoval {
  readonly outcome: PayloadOutcome<MapEvents>
  /** Which of the two writes was chosen, and therefore what to tell the user. */
  readonly strategy: WarpRemovalStrategy
  /** Who arrives here, so the caller can say what this costs. */
  readonly impact: WarpRemovalImpact
}

function refuse(reason: PayloadRefusalReason, detail: string): PayloadOutcome<MapEvents> {
  return { refusal: { reason, detail, consumers: [] } }
}

/** A refusal shaped as a full plan, so callers have one thing to unwrap. */
function refusePlan(
  detail: string,
  impact: WarpRemovalImpact = { broken: [], renumbered: [] }
): PlannedWarpRemoval {
  return { outcome: refuse('out-of-bounds', detail), strategy: 'shrunk', impact }
}

export function planMapWarpRemove(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapWarpRemoveRequest,
  options: OwnedPayloadOptions
): PlannedWarpRemoval {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return refusePlan(`Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const headerOffset = space.tryToOffset(descriptor.header.events)
  if (headerOffset === null || headerOffset + EVENT_HEADER_SIZE > rom.size) {
    return refusePlan(`Map ${mapKeyToString(request.key)} has no readable event header.`)
  }

  const shape = eventArrayShape('warp')
  const existingCount = rom.readU8(headerOffset + WARP_COUNT_OFFSET)
  const arrayOffset = space.tryToOffset(rom.readU32LE(headerOffset + WARP_POINTER_OFFSET))
  if (existingCount === 0 || arrayOffset === null) {
    return refusePlan(`Map ${mapKeyToString(request.key)} has no warps to remove.`)
  }

  const before = readMapEvents(rom, descriptor.header)
  if (!before.warps[request.index]) {
    return refusePlan(
      `This map has ${before.warps.length} warps, so there is no ${request.index} to remove.`
    )
  }

  // One sweep of all 518 maps. It decides the strategy, so it happens before
  // anything is written rather than as a warning afterwards.
  const impact = warpRemovalImpact(rom, profile, request.key, request.index)

  if (impact.renumbered.length > 0) {
    return {
      outcome: blankWarpInPlace(rom, descriptor.header, arrayOffset, request, before, shape.stride),
      strategy: 'blanked',
      impact
    }
  }

  let shrunk: ReturnType<typeof removeEventRecord>
  try {
    shrunk = removeEventRecord(
      rom.readBytes(arrayOffset, existingCount * shape.stride),
      'warp',
      request.index
    )
  } catch (error) {
    return refusePlan((error as Error).message, impact)
  }

  const consumers = mapsSharingEvents(index.maps, descriptor.header.events)
  const requestedConsumer = consumers.find(
    (consumer) => consumer.id === mapKeyToString(request.key)
  ) ?? { id: mapKeyToString(request.key), describedBy: `map ${mapKeyToString(request.key)}` }

  const owners: DeclaredReference[] = [
    {
      offset: headerOffset + WARP_POINTER_OFFSET,
      describedBy: `map ${mapKeyToString(request.key)} warp array pointer`
    }
  ]
  const metadata: MetadataPatch[] = [
    {
      offset: headerOffset + WARP_COUNT_OFFSET,
      bytes: Uint8Array.from([shrunk.count]),
      describedBy: `map ${mapKeyToString(request.key)} warp count`
    }
  ]

  const outcome = planOwnedPayload<MapEvents>(
    rom,
    {
      source: { start: arrayOffset, length: existingCount * shape.stride },
      payload: shrunk.bytes,
      owners,
      metadata,
      impact: { consumers, requestedConsumer, policy: request.policy },
      decode: (image) => readMapEvents(image, descriptor.header),
      intended: before,
      differences: (intended, observed) => {
        const problems: string[] = []
        if (observed.warps.length !== intended.warps.length - 1) {
          problems.push(
            `the map reads back ${observed.warps.length} warps, not ${intended.warps.length - 1}`
          )
        }
        // Every surviving warp must lead exactly where it did. This is the
        // failure the whole operation exists to prevent.
        const survivors = intended.warps.filter((_, at) => at !== request.index)
        survivors.forEach((warp, at) => {
          const now = observed.warps[at]
          if (!now) return
          if (
            now.destination.group !== warp.destination.group ||
            now.destination.number !== warp.destination.number ||
            now.destinationWarpId !== warp.destinationWarpId ||
            now.x !== warp.x ||
            now.y !== warp.y
          ) {
            problems.push(`warp ${at} no longer leads where it did`)
          }
        })
        for (const other of ['object', 'coord', 'background'] as const) {
          const count = (events: MapEvents): number =>
            other === 'object'
              ? events.objects.length
              : other === 'coord'
                ? events.coordEvents.length
                : events.bgEvents.length
          if (count(observed) !== count(intended)) {
            problems.push(`${other} events changed from ${count(intended)} to ${count(observed)}`)
          }
        }
        for (const issue of observed.issues) problems.push(issue.detail)
        return problems
      },
      describedBy: `map ${mapKeyToString(request.key)} warps`
    },
    { ...options, alignment: options.alignment ?? 4 }
  )

  return { outcome, strategy: 'shrunk', impact }
}

/**
 * Disabling a warp without moving anything.
 *
 * Eight bytes written where the record already sits. No allocation, no
 * relocation, no count change — which is the entire point, because the count is
 * what every other map's warp indices are measured against.
 */
function blankWarpInPlace(
  rom: RomImage,
  header: Parameters<typeof readMapEvents>[1],
  arrayOffset: number,
  request: MapWarpRemoveRequest,
  before: MapEvents,
  stride: number
): PayloadOutcome<MapEvents> {
  const at = arrayOffset + request.index * stride
  const builder = new ChangeSetBuilder(
    rom,
    `Disable map ${mapKeyToString(request.key)} warp ${request.index}`
  )
  builder.patch(
    at,
    new BinaryWriter(4).s16(BLANKED_COORDINATE).s16(BLANKED_COORDINATE).toBytes(),
    'Move the warp off the map so nothing can step on it'
  )

  let changeSet: ChangeSet
  let candidate: RomImage
  try {
    changeSet = builder.build()
    candidate = applyChangeSet(rom, changeSet)
  } catch (error) {
    return refuse('verification-failed', (error as Error).message)
  }

  const observed = readMapEvents(candidate, header)
  // The count is unchanged on purpose, so this asserts the opposite of what the
  // shrinking path does: the array is the same length and only one record moved.
  if (observed.warps.length !== before.warps.length) {
    return refuse(
      'verification-failed',
      `Disabling the warp changed the warp count to ${observed.warps.length}.`
    )
  }
  const blanked = observed.warps[request.index]
  if (!blanked || blanked.x !== BLANKED_COORDINATE || blanked.y !== BLANKED_COORDINATE) {
    return refuse('verification-failed', 'The warp did not read back as disabled.')
  }
  // Every other warp must be exactly where it was, at exactly its old index.
  // A `forEach` cannot refuse on behalf of this function, so this is a loop.
  for (let position = 0; position < before.warps.length; position += 1) {
    if (position === request.index) continue
    const was = before.warps[position]
    const now = observed.warps[position]
    if (!now || now.x !== was.x || now.y !== was.y) {
      return refuse('verification-failed', `Warp ${position} moved when it should not have.`)
    }
    if (
      now.destination.group !== was.destination.group ||
      now.destination.number !== was.destination.number ||
      now.destinationWarpId !== was.destinationWarpId
    ) {
      return refuse('verification-failed', `Warp ${position} no longer leads where it did.`)
    }
  }
  if (observed.issues.length > 0) {
    return refuse('verification-failed', observed.issues.map((issue) => issue.detail).join('; '))
  }

  return {
    plan: {
      changeSet,
      authorization: { canApply: true, blockedReason: null },
      strategy: 'in-place',
      source: { start: at, length: stride },
      destination: { start: at, length: 4 },
      observed,
      impact: {
        consumers: [
          { id: mapKeyToString(request.key), describedBy: `map ${mapKeyToString(request.key)}` }
        ],
        requestedConsumer: {
          id: mapKeyToString(request.key),
          describedBy: `map ${mapKeyToString(request.key)}`
        },
        policy: 'exclusive'
      },
      references: { declared: [], undeclared: [], mismatched: [] },
      classification: { clear: true, undeclared: [] }
    } as unknown as PayloadOutcome<MapEvents> extends { plan: infer P } ? P : never
  }
}
