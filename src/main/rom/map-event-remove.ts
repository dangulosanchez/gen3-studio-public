import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  eventArrayShape,
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  removeEventRecord,
  type EventArrayKind,
  type MapEvents,
  type MapKey,
  type MapProfileDefinition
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
 * Taking a person, sign, or trigger off a map.
 *
 * The exact mirror of `map-event-add.ts` — a shorter payload, one repointed
 * word, one lowered count byte — and the reason it is safe is a fact about how
 * the game addresses these three kinds:
 *
 * - **People** are found by `localId`, a field inside the record. Every script
 *   command that reaches one (`applymovement`, `removeobject`, `showobject` and
 *   their `…at` variants) names that id, so closing the gap in the array
 *   renumbers nothing anyone refers to.
 * - **Triggers and signs** are found by the player standing on them. Nothing
 *   anywhere names their position in the array.
 *
 * **Warps are the exception and are refused here.** A warp is addressed from
 * other maps by its array index, so removing one silently redirects every warp
 * in the game that pointed past it. `warp-references.ts` can already say exactly
 * which, but what to *do* about them is a policy decision, and it belongs to its
 * own operation rather than being smuggled in with the safe three.
 *
 * **Orphans do not block.** A removed person may leave behind a script nothing
 * calls and a visibility flag stuck set; a removed trigger leaves its variable.
 * None of that breaks the ROM — it is space and state, not correctness — so it
 * is reported and the removal proceeds.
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

/** The kinds whose position in the array is not an address. */
export const REMOVABLE_EVENT_KINDS: readonly EventArrayKind[] = ['object', 'coord', 'background']

export interface MapEventRemoveRequest {
  readonly key: MapKey
  readonly kind: EventArrayKind
  readonly index: number
  /** Which background-event shape the record has, when removing one. */
  readonly bgKind?: number
  readonly policy: SemanticImpact['policy']
}

/** Something the removal leaves behind. Informational — never a refusal. */
export interface EventOrphan {
  readonly kind: 'script' | 'flag' | 'variable'
  readonly detail: string
}

function refuse(reason: PayloadRefusalReason, detail: string): PayloadOutcome<MapEvents> {
  return { refusal: { reason, detail, consumers: [] } }
}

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

/**
 * What removing this record abandons.
 *
 * Deliberately narrow: it names only what the record itself holds. Whether the
 * script is called from anywhere else, or the flag read by anything, is a
 * question for a cross-ROM sweep — and answering it wrongly here would turn a
 * note into a false alarm.
 */
export function describeEventOrphans(
  events: MapEvents,
  kind: EventArrayKind,
  index: number
): EventOrphan[] {
  const orphans: EventOrphan[] = []
  const hex = (value: number): string => `0x${value.toString(16).padStart(8, '0')}`

  if (kind === 'object') {
    const object = events.objects[index]
    if (!object) return orphans
    if (object.script !== 0) {
      orphans.push({
        kind: 'script',
        detail: `its script at ${hex(object.script)} loses its caller`
      })
    }
    if (object.flagId !== 0) {
      // A set visibility flag with nothing left to hide is harmless but it is
      // also permanent — nothing will ever clear it — so it is worth saying.
      orphans.push({
        kind: 'flag',
        detail: `visibility flag 0x${object.flagId.toString(16)} is no longer read by this map`
      })
    }
  }

  if (kind === 'coord') {
    const trigger = events.coordEvents[index]
    if (!trigger) return orphans
    if (trigger.script !== 0) {
      orphans.push({
        kind: 'script',
        detail: `its script at ${hex(trigger.script)} loses its caller`
      })
    }
    if (trigger.triggerVariable !== 0) {
      orphans.push({
        kind: 'variable',
        detail: `variable 0x${trigger.triggerVariable.toString(16)} is no longer tested here`
      })
    }
  }

  if (kind === 'background') {
    const sign = events.bgEvents[index]
    if (sign?.type === 'script' && sign.script !== 0) {
      orphans.push({ kind: 'script', detail: `its script at ${hex(sign.script)} loses its caller` })
    }
  }

  return orphans
}

export function planMapEventRemove(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapEventRemoveRequest,
  options: OwnedPayloadOptions
): PayloadOutcome<MapEvents> {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  if (request.kind === 'warp') {
    return refuse(
      'out-of-bounds',
      'Warps are addressed by their position in this array from every map that leads here, so ' +
        'removing one would silently send those doors somewhere else. Removing a warp is a ' +
        'separate operation that first reports which maps point past it.'
    )
  }

  const headerOffset = space.tryToOffset(descriptor.header.events)
  if (headerOffset === null || headerOffset + EVENT_HEADER_SIZE > rom.size) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)} has no readable event header.`
    )
  }

  const slot = ARRAY_SLOTS[request.kind]
  const shape = eventArrayShape(request.kind, request.bgKind)
  const existingCount = rom.readU8(headerOffset + slot.count)
  const arrayOffset = space.tryToOffset(rom.readU32LE(headerOffset + slot.pointer))

  if (existingCount === 0 || arrayOffset === null) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)} has no ${shape.label.toLowerCase()} events to remove.`
    )
  }

  const before = readMapEvents(rom, descriptor.header)

  let shrunk: ReturnType<typeof removeEventRecord>
  try {
    shrunk = removeEventRecord(
      rom.readBytes(arrayOffset, existingCount * shape.stride),
      request.kind,
      request.index,
      request.bgKind
    )
  } catch (error) {
    return refuse('out-of-bounds', (error as Error).message)
  }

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
      bytes: Uint8Array.from([shrunk.count]),
      describedBy: `map ${mapKeyToString(request.key)} ${shape.label.toLowerCase()} count`
    }
  ]

  // The array is rewritten in place when it can be — the shorter payload still
  // fits its old span — so what the allocator sees is a relocation of a span
  // that happens to shrink. The freed tail is released like any other.
  return planOwnedPayload<MapEvents>(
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
        const wanted = countOf(intended, request.kind) - 1
        const got = countOf(observed, request.kind)
        if (got !== wanted) {
          problems.push(
            `the map reads back ${got} ${shape.label.toLowerCase()} events, not ${wanted}`
          )
        }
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
