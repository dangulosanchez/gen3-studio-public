import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  directionLabel,
  isEdgeConnection,
  mapKeyToString,
  readMapConnections,
  readMapIndex,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import { planMapConnectionAdd } from './map-connection-add'
import {
  OPPOSITE_DIRECTION,
  planMapConnectionRemove,
  reciprocalConnection
} from './map-connection-remove'
import {
  isPayloadRefusal,
  type OwnedPayloadOptions,
  type PayloadRefusal,
  type PayloadRefusalReason,
  type SemanticImpact
} from './owned-payload'

/**
 * Joining and unjoining two maps, both halves at once.
 *
 * A connection is one-directional in the data and two-directional to a player:
 * walking east into a map only works if that map has a west connection back.
 * The editor used to write the two halves as two operations — apply the near
 * side, then try the far one — which has two failure modes it could not avoid.
 * If the second write failed, the ROM was left half-joined and the panel could
 * only apologise; and even when both succeeded, undo took back one half and
 * left the map connected to a neighbour that no longer knew about it.
 *
 * `planConnectionOffset` already solved the same problem for sliding a
 * neighbour along its edge: plan both sides, verify both, and hand back a
 * single change set. This is that shape, for the join and the break.
 *
 * ## Why the far side is planned against the near side's result
 *
 * Both halves may need to allocate — 454 of 518 maps have no connection list at
 * all, so joining two of them creates two. Planning both against the *same*
 * image would let the allocator choose one free run twice and write two
 * structures over each other. So the near plan is applied to a candidate image
 * and the far side is planned against that, which is why the caller supplies a
 * function that builds fresh options rather than options themselves: the free
 * space, the claims and the pointer scan all move when the first half lands.
 *
 * ## What is deliberately not done
 *
 * `mirror: false` writes one side and says so. A corridor you can walk into and
 * not back out of is a real design, and vanilla's 134 pairs being symmetric is
 * a fact about vanilla rather than a rule about hacks.
 */

export interface ConnectionPairOptions {
  /**
   * Fresh payload options for an image. Called again for the far side, because
   * the near side's allocation changes what is free.
   */
  readonly optionsFor: (image: RomImage) => OwnedPayloadOptions
}

export interface ConnectionPairAddRequest {
  readonly key: MapKey
  readonly direction: ConnectionDirection
  readonly offset: number
  readonly destination: MapKey
  readonly policy: SemanticImpact['policy']
  /** False writes only the near half, deliberately. */
  readonly mirror: boolean
}

export interface ConnectionPairRemoveRequest {
  readonly key: MapKey
  readonly index: number
  readonly policy: SemanticImpact['policy']
  /** False breaks only the near half, leaving a one-way join behind. */
  readonly mirror: boolean
}

export interface PlannedConnectionPair {
  readonly changeSet: ChangeSet
  /** The far map, when its half was written too. */
  readonly reciprocal: MapKey | null
  /**
   * Why only one side was touched, when only one was. Never an error: a
   * one-way join may be exactly what somebody meant.
   */
  readonly oneSided: string
}

export type ConnectionPairOutcome =
  { readonly plan: PlannedConnectionPair } | { readonly refusal: PayloadRefusal }

function refuse(
  detail: string,
  reason: PayloadRefusalReason
): { readonly refusal: PayloadRefusal } {
  return { refusal: { reason, detail, consumers: [] } }
}

/** The same shape `isPayloadRefusal` reports, for the pair's own outcome. */
export function isPairRefusal(
  outcome: ConnectionPairOutcome
): outcome is { readonly refusal: PayloadRefusal } {
  return 'refusal' in outcome
}

/**
 * Both halves of a join, in one change set.
 *
 * The mirrored offset is negated, which is not a convention but arithmetic: an
 * offset shifts the *neighbour* along the shared edge, so B three tiles right
 * of A is the same statement as A three tiles left of B. Measured across a
 * stock Emerald, all 134 reciprocal pairs agree.
 */
export function planConnectionPairAdd(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: ConnectionPairAddRequest,
  options: ConnectionPairOptions
): ConnectionPairOutcome {
  const near = planMapConnectionAdd(
    rom,
    profile,
    {
      key: request.key,
      direction: request.direction,
      offset: request.offset,
      destination: request.destination,
      policy: request.policy
    },
    options.optionsFor(rom)
  )
  if (isPayloadRefusal(near)) return near

  const opposite = OPPOSITE_DIRECTION[request.direction]
  if (!request.mirror || opposite === undefined) {
    return {
      plan: {
        changeSet: near.plan.changeSet,
        reciprocal: null,
        oneSided: request.mirror
          ? `A ${directionLabel(request.direction)} connection has no opposite, so only ` +
            `${mapKeyToString(request.key)} was given one.`
          : `Only ${mapKeyToString(request.key)} was joined. ` +
            `${mapKeyToString(request.destination)} has no way back, which makes this a one-way ` +
            'join — walkable into, not out of.'
      }
    }
  }

  // The far side is planned against the near side's result, or both halves
  // would be offered the same free run.
  const candidate = applyChangeSet(rom, near.plan.changeSet)
  const far = planMapConnectionAdd(
    candidate,
    profile,
    {
      key: request.destination,
      direction: opposite,
      offset: isEdgeConnection(request.direction) ? -request.offset : 0,
      destination: request.key,
      policy: request.policy
    },
    options.optionsFor(candidate)
  )
  if (isPayloadRefusal(far)) {
    // Nothing has been applied: the near half is a plan, not a write. Saying
    // which side failed matters, but "half of it happened" no longer does.
    return refuse(
      `${mapKeyToString(request.destination)} cannot be given a way back, so neither side was ` +
        `joined: ${far.refusal.detail}`,
      far.refusal.reason
    )
  }

  const merged = merge(
    rom,
    `Join ${mapKeyToString(request.key)} and ${mapKeyToString(request.destination)}`,
    [near.plan.changeSet, far.plan.changeSet]
  )
  if (typeof merged === 'string') return refuse(merged, 'verification-failed')

  const problem = verify(applyChangeSet(rom, merged), profile, [
    {
      from: request.key,
      to: request.destination,
      direction: request.direction,
      expected: countJoins(rom, profile, request.key, request.destination, request.direction) + 1
    },
    {
      from: request.destination,
      to: request.key,
      direction: opposite,
      expected: countJoins(rom, profile, request.destination, request.key, opposite) + 1
    }
  ])
  if (problem) return refuse(problem, 'verification-failed')

  return { plan: { changeSet: merged, reciprocal: request.destination, oneSided: '' } }
}

/** Both halves of a break, in one change set. */
export function planConnectionPairRemove(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: ConnectionPairRemoveRequest,
  options: ConnectionPairOptions
): ConnectionPairOutcome {
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return refuse(`Map ${mapKeyToString(request.key)} is not in this ROM.`, 'out-of-bounds')
  }
  const connections = readMapConnections(rom, descriptor.header)
  if (!connections.valid) {
    return refuse(
      `Map ${mapKeyToString(request.key)}'s connections cannot be read: ` +
        connections.issues.map((issue) => issue.detail).join('; '),
      'out-of-bounds'
    )
  }
  const target = connections.connections[request.index]
  if (!target) {
    return refuse(
      `Map ${mapKeyToString(request.key)} has no connection ${request.index}.`,
      'out-of-bounds'
    )
  }

  if (request.mirror) {
    const farDescriptor = index.get(target.destination)
    const farConnections = farDescriptor ? readMapConnections(rom, farDescriptor.header) : null
    if (farConnections && !farConnections.valid) {
      return refuse(
        `${mapKeyToString(target.destination)}'s connections cannot be read, so the editor ` +
          'cannot determine which matching half to remove.',
        'out-of-bounds'
      )
    }
  }

  // Looked up before anything is planned, while the connection still exists to
  // be looked up from.
  const partner = reciprocalConnection(rom, profile, request.key, target)

  const near = planMapConnectionRemove(
    rom,
    profile,
    { key: request.key, index: request.index, policy: request.policy },
    options.optionsFor(rom)
  )
  if (isPayloadRefusal(near)) return near

  if (!request.mirror || !partner) {
    return {
      plan: {
        changeSet: near.plan.changeSet,
        reciprocal: null,
        oneSided: partner
          ? `${mapKeyToString(target.destination)} still connects back to ` +
            `${mapKeyToString(request.key)}, so the way in remains one-way.`
          : `${mapKeyToString(target.destination)} had no connection back, so there was only one ` +
            'half to break.'
      }
    }
  }

  const candidate = applyChangeSet(rom, near.plan.changeSet)
  const far = planMapConnectionRemove(
    candidate,
    profile,
    { key: partner.key, index: partner.index, policy: request.policy },
    options.optionsFor(candidate)
  )
  if (isPayloadRefusal(far)) {
    return refuse(
      `${mapKeyToString(partner.key)}'s half cannot be removed, so neither side was: ` +
        far.refusal.detail,
      far.refusal.reason
    )
  }

  const back = OPPOSITE_DIRECTION[target.direction] as ConnectionDirection
  const merged = merge(
    rom,
    `Separate ${mapKeyToString(request.key)} and ${mapKeyToString(partner.key)}`,
    [near.plan.changeSet, far.plan.changeSet]
  )
  if (typeof merged === 'string') return refuse(merged, 'verification-failed')

  const problem = verify(applyChangeSet(rom, merged), profile, [
    {
      from: request.key,
      to: target.destination,
      direction: target.direction,
      expected: countJoins(rom, profile, request.key, target.destination, target.direction) - 1
    },
    {
      from: partner.key,
      to: request.key,
      direction: back,
      expected: countJoins(rom, profile, partner.key, request.key, back) - 1
    }
  ])
  if (problem) return refuse(problem, 'verification-failed')

  return { plan: { changeSet: merged, reciprocal: partner.key, oneSided: '' } }
}

/**
 * Two plans as one change set, or a sentence saying why they cannot be.
 *
 * Each patch is re-read from the original image, so the merged set's
 * preconditions describe the ROM the author is actually holding rather than the
 * intermediate one the far side was planned against. The builder refuses
 * overlapping patches, which is the case worth catching: two halves writing the
 * same bytes means one of them is about to be silently discarded.
 */
function merge(rom: RomImage, title: string, sets: readonly ChangeSet[]): ChangeSet | string {
  const builder = new ChangeSetBuilder(rom, title)
  for (const set of sets) {
    for (const patch of set.patches) builder.patch(patch.offset, patch.after, patch.reason)
  }
  try {
    return builder.build()
  } catch (error) {
    return `The two halves of this join write the same bytes, so they cannot be applied together: ${
      (error as Error).message
    }`
  }
}

/** What each map must say about the other once the change lands. */
interface Expectation {
  readonly from: MapKey
  readonly to: MapKey
  readonly direction: ConnectionDirection
  /**
   * How many such connections there should be afterwards.
   *
   * A count rather than a yes-or-no. Two maps may join twice along the same
   * edge at different offsets, so "0.9 no longer connects north to 0.3" is the
   * wrong question after removing one of a pair of them — the right one is
   * whether exactly one fewer remains.
   */
  readonly expected: number
}

/** How many of this map's connections run that way to that map. */
function countJoins(
  image: RomImage,
  profile: MapProfileDefinition,
  from: MapKey,
  to: MapKey,
  direction: ConnectionDirection
): number {
  const descriptor = readMapIndex(image, profile).get(from)
  if (!descriptor) return 0
  return readMapConnections(image, descriptor.header).connections.filter(
    (connection) =>
      connection.direction === direction &&
      connection.destination.group === to.group &&
      connection.destination.number === to.number
  ).length
}

/**
 * Both sides, read back through the ordinary decoder.
 *
 * Checking only the near map would pass on exactly the bug this operation
 * exists to prevent — which is not hypothetical: `capture-connection-drag.cjs`
 * passed for weeks while writing a crooked join, because it only ever read the
 * map it was standing on.
 */
function verify(
  applied: RomImage,
  profile: MapProfileDefinition,
  expectations: readonly Expectation[]
): string | null {
  const index = readMapIndex(applied, profile)
  for (const expectation of expectations) {
    const descriptor = index.get(expectation.from)
    if (!descriptor) return `Verification failed: ${mapKeyToString(expectation.from)} disappeared.`

    const result = readMapConnections(applied, descriptor.header)
    if (result.issues.length > 0) {
      return (
        `Verification failed: ${mapKeyToString(expectation.from)}'s connections no longer ` +
        `read — ${result.issues.map((issue) => issue.detail).join('; ')}`
      )
    }

    const found = result.connections.filter(
      (connection) =>
        connection.direction === expectation.direction &&
        connection.destination.group === expectation.to.group &&
        connection.destination.number === expectation.to.number
    ).length
    if (found !== expectation.expected) {
      return (
        `Verification failed: ${mapKeyToString(expectation.from)} has ${found} ` +
        `${directionLabel(expectation.direction).toLowerCase()} connection` +
        `${found === 1 ? '' : 's'} to ${mapKeyToString(expectation.to)}, not ` +
        `${expectation.expected}.`
      )
    }
  }
  return null
}
