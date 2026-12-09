import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import {
  classifyUndeclared,
  formatClassification,
  formatSpan,
  referencesTo,
  RomPointerScan,
  spansIntersect,
  surveyFreeSpace,
  AllocationSession,
  isRefusal,
  type ClaimedSpan,
  type DeclaredReference,
  type FreeSpaceReport,
  type ReferenceReport,
  type Span,
  type UndeclaredClassification
} from '@gen3/rom-alloc'
import { GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import type { ChangeSetAuthorization, RomDocumentSession } from './document-sessions'

/**
 * Replacing a variable-length payload behind an owner, with its metadata.
 *
 * The general form of what `script-text-edit.ts` does for one string. A
 * learnset grows and the terminator moves; a grid resizes and its width and
 * height change with it; an event array gains a record and a count byte in a
 * different structure has to agree. All of those are one payload, one pointer,
 * and some number of same-size fields that must change in the same breath.
 *
 * Three properties it insists on, each learned from something that went wrong:
 *
 * - **One atomic `ChangeSet`.** Splitting the payload write from the pointer
 *   rewrite is not dangerous — the intermediate state usually still reads — but
 *   neither half can prove the *result* is what was asked for, and that proof
 *   is the point (allocator spec, Q11).
 * - **Verified by following the owner.** Reading the payload back at the
 *   address the writer chose only shows the writer agrees with itself. The
 *   pointer is read out of the candidate, resolved, and decoded through.
 * - **Semantic impact, not referrer count.** A grid has exactly one pointer
 *   naming it — from a layout record that four hundred maps share. Counting
 *   direct references answers "what points here", never "who reads this", and
 *   an edit is about the second.
 */

/** Something that reads the payload, in whatever terms the domain uses. */
export interface Consumer {
  /** Stable within its domain: a species id, a map key, a trainer id. */
  readonly id: string
  readonly describedBy: string
}

export type ImpactPolicy =
  /** This owner is the only consumer. The edit affects nothing else. */
  | 'exclusive'
  /** Several consumers, and the caller has said changing all of them is meant. */
  | 'accepted-shared'
  /**
   * Several consumers, and only the requested one should change.
   *
   * Requires the payload to be copied rather than edited, so the others keep
   * reading exactly what they read before. Not implemented here.
   */
  | 'detached'

/**
 * What the domain knows about who reads this payload.
 *
 * Supplied, never inferred. This module can count pointers; only the domain can
 * say that a grid behind a shared layout is read by four hundred maps, because
 * that fact lives two levels above the pointer.
 */
export interface SemanticImpact {
  readonly consumers: readonly Consumer[]
  readonly requestedConsumer: Consumer
  readonly policy: ImpactPolicy
}

/** A same-size field that must change with the payload. */
export interface MetadataPatch {
  readonly offset: RomOffset
  readonly bytes: Uint8Array
  readonly describedBy: string
}

export type PayloadRefusalReason =
  | 'no-known-referrer'
  | 'declared-mismatch'
  | 'undeclared-referrer'
  | 'overlapping-claim'
  | 'unacknowledged-consumers'
  | 'detach-not-implemented'
  | 'requested-consumer-missing'
  | 'no-space'
  | 'out-of-bounds'
  | 'verification-failed'

export interface PayloadRefusal {
  readonly reason: PayloadRefusalReason
  readonly detail: string
  /** Every consumer the edit would have touched, when that was the problem. */
  readonly consumers: readonly Consumer[]
}

export type PayloadStrategy = 'in-place' | 'relocated'

export interface PlannedPayload<T> {
  readonly changeSet: ChangeSet
  readonly authorization: ChangeSetAuthorization
  readonly strategy: PayloadStrategy
  readonly source: Span
  readonly destination: Span
  /** What the ordinary reader saw, following the owner, in the candidate. */
  readonly observed: T
  readonly impact: SemanticImpact
  readonly references: ReferenceReport
  readonly classification: UndeclaredClassification
}

export type PayloadOutcome<T> =
  { readonly plan: PlannedPayload<T> } | { readonly refusal: PayloadRefusal }

/**
 * What to do about pointers nothing declared, in the words of the fix.
 *
 * The diagnostic above says precisely which addresses are unaccounted for,
 * which is everything needed to act — and then said nothing about acting. A
 * reader who has not read the allocator spec is told their edit is blocked and
 * left to infer that a hack's own patches can be declared, where, and how.
 *
 * These are the two real answers. Either the address belongs to something this
 * ROM added, in which case declaring it makes it travel with the structure like
 * any other pointer; or it does not, in which case the structure genuinely has
 * a reader nobody has modelled and moving it would break that reader.
 */
export function remedyFor(
  symbol: string | undefined,
  classification: UndeclaredClassification
): string {
  const offsets = [...classification.scriptOperands, ...classification.unexplained].map(
    (entry) => entry.match.offset
  )
  if (offsets.length === 0) return ''

  const named = symbol ?? 'the structure'
  const one = offsets.length === 1
  const inHex = offsets.map((offset) => `0x${offset.toString(16).toUpperCase()}`).join(', ')
  // No comments in the snippet: the sidecar is parsed as JSON, so a `//` note
  // pasted with the line would cost the project its whole file. The hex is
  // above, where it can be read but not pasted.
  const declarations = offsets
    .map((offset) => `    { "symbol": "${named}", "offset": ${offset}, "why": "..." }`)
    .join(',\n')

  return (
    `\n\n${one ? 'That address' : 'Those addresses'} — ${inHex} — ` +
    `${one ? 'is' : 'are'} unaccounted for. If ${one ? 'it belongs' : 'they belong'} to code this ` +
    `ROM added, a patch keeping its own copy of the ${named} address, declare ` +
    `${one ? 'it' : 'them'} in this project's sidecar under "extraReferences" and the move will ` +
    `rewrite ${one ? 'it' : 'them'} with the rest:\n${declarations}\n` +
    `Declare nothing you have not read: a wrong declaration rewrites a word that was never a ` +
    `pointer to ${named}. If ${one ? 'it is' : 'they are'} not ${one ? 'a pointer' : 'pointers'} ` +
    `at all, this structure has a reader nobody has modelled, and moving it would break that ` +
    `reader.`
  )
}

export function isPayloadRefusal<T>(
  outcome: PayloadOutcome<T>
): outcome is { readonly refusal: PayloadRefusal } {
  return 'refusal' in outcome
}

export interface OwnedPayloadRequest<T> {
  /** Where the payload is now. */
  readonly source: Span
  /** The bytes that will replace it, already encoded by the domain. */
  readonly payload: Uint8Array
  /**
   * A last chance to fix up the bytes once their address is known.
   *
   * Some structures hold a pointer into themselves — a connection list is a
   * count and a pointer, and the pointer names the records that follow it in
   * the same allocation. The payload's *length* is known up front; its contents
   * are not, because they depend on where it lands.
   *
   * Must return the same length it was given, and is called for the in-place
   * strategy too: staying put is still an address the payload may need to name.
   */
  readonly locate?: (payload: Uint8Array, at: RomOffset) => Uint8Array
  /**
   * Every place the pointer to it is stored.
   *
   * One entry under `exclusive`. Under `accepted-shared` it must be all of
   * them: a relocation that repoints only one leaves every other consumer
   * reading the old bytes, which is the opposite of what accepting a shared
   * edit means.
   */
  readonly owners: readonly DeclaredReference[]
  /** Same-size fields that must change with the payload: counts, dimensions. */
  readonly metadata?: readonly MetadataPatch[]
  readonly impact: SemanticImpact
  /**
   * The ordinary reader, given the image and the resolved payload address.
   *
   * Deliberately not a byte comparison. What has to be true is that the domain
   * reads back what the domain intended, and only the domain's own decoder can
   * say so.
   */
  readonly decode: (rom: RomImage, at: RomOffset) => T
  readonly intended: T
  /** How two decodes differ, or empty when they agree. */
  readonly differences: (intended: T, observed: T) => readonly string[]
  readonly describedBy: string
  /**
   * The profile root this payload is, when it is one — `gWildMonHeaders`.
   *
   * Only used to write a usable remedy when an undeclared pointer blocks the
   * move: a project declares extra references by symbol, so the refusal can
   * only name the declaration to write if it knows which symbol to name.
   */
  readonly symbol?: string
}

export interface OwnedPayloadOptions {
  readonly claimed: readonly ClaimedSpan[]
  readonly scriptOperandOffsets?: ReadonlySet<RomOffset>
  /**
   * Profile-proven byte patterns that only resemble pointers.
   *
   * These must name exact storage offsets backed by source/symbol evidence
   * (for example four sprite-pixel bytes that decode to a ROM address), never
   * a range or a heuristic. Aligned matches normally block every replacement,
   * including an in-place edit: an unknown reader would observe changed bytes.
   */
  readonly knownNonReferenceOffsets?: ReadonlySet<RomOffset>
  readonly fillByte?: number
  readonly alignment?: number
  readonly pointerScan?: RomPointerScan
  readonly survey?: FreeSpaceReport
  /**
   * Offer nothing below this ROM offset.
   *
   * XSE's `#dynamic`, kept as a project setting rather than typed per edit. A
   * hacker who has reserved the low half of an expanded ROM for the game as
   * shipped needs every operation to honour that, not only the ones they
   * remember to tell.
   */
  readonly minOffset?: RomOffset
}

const DEFAULT_ALIGNMENT = 4

function refuse<T>(
  reason: PayloadRefusalReason,
  detail: string,
  consumers: readonly Consumer[] = []
): PayloadOutcome<T> {
  return { refusal: { reason, detail, consumers } }
}

function pointerBytes(pointer: number): Uint8Array {
  const value = pointer >>> 0
  return Uint8Array.of(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff
  )
}

/**
 * Checks the impact the domain declared before anything is built.
 *
 * The refusal that matters is `unacknowledged-consumers`: several things read
 * this payload and the caller did not say so. It names every one of them,
 * because "this is shared" is not actionable and "these four species share it"
 * is.
 */
function checkImpact<T>(impact: SemanticImpact, describedBy: string): PayloadOutcome<T> | null {
  const named = impact.consumers.some((entry) => entry.id === impact.requestedConsumer.id)
  if (!named) {
    return refuse(
      'requested-consumer-missing',
      `${describedBy}: the consumer being edited is not in the list of consumers, so the domain ` +
        'and this operation disagree about what is being changed.',
      impact.consumers
    )
  }

  if (impact.policy === 'detached') {
    return refuse(
      'detach-not-implemented',
      `${describedBy}: giving one consumer its own copy is the safe answer for a shared payload ` +
        'and is not implemented yet.',
      impact.consumers
    )
  }

  if (impact.policy === 'exclusive' && impact.consumers.length > 1) {
    const names = impact.consumers.map((entry) => entry.describedBy)
    return refuse(
      'unacknowledged-consumers',
      `${describedBy}: ${names.length} things read this — ${names.join(', ')} — but the edit was ` +
        'planned as exclusive. Changing it changes all of them.',
      impact.consumers
    )
  }

  return null
}

export function planOwnedPayload<T>(
  rom: RomImage,
  request: OwnedPayloadRequest<T>,
  options: OwnedPayloadOptions
): PayloadOutcome<T> {
  const space = new GbaAddressSpace(rom.size)
  const { source, payload } = request

  /**
   * The payload as it should read at a given address.
   *
   * A `locate` that changed the length would move every byte after it, so the
   * length is checked rather than trusted — a self-referential structure is
   * exactly the kind that would be miscounted.
   */
  const located = (bytes: Uint8Array, at: RomOffset): Uint8Array => {
    if (!request.locate) return bytes
    const fixed = request.locate(bytes, at)
    if (fixed.length !== bytes.length) {
      throw new Error(
        `${request.describedBy}: locating the payload changed its length from ${bytes.length} ` +
          `to ${fixed.length}, which would move everything after it.`
      )
    }
    return fixed
  }

  if (source.start < 0 || source.start + source.length > rom.size) {
    return refuse(
      'out-of-bounds',
      `${request.describedBy}: ${formatSpan(source)} is not in this ROM.`
    )
  }

  const impactProblem = checkImpact<T>(request.impact, request.describedBy)
  if (impactProblem !== null) return impactProblem

  /**
   * Creating, rather than replacing.
   *
   * A source with no bytes is the first record of its kind: the array does not
   * exist yet and its pointer is null. Every question this module asks about a
   * source is unanswerable in that state, and not because anything is wrong —
   * **nothing can point into a span that has no bytes**, so there is no referrer
   * to find, nothing to classify, and no owner discoverable by reading the ROM.
   * The declared owners are taken at face value here, because they are not
   * pointers being confirmed; they are the pointers this plan will write.
   *
   * Measured before this existed: 996 of the 2072 (map, event kind) pairs in
   * Emerald — 48% — could never receive their first record, including all 385
   * maps with no signs. `referencesTo` rejects an empty span outright, so it
   * did not even refuse; it threw a RangeError out of the operation.
   */
  const creating = source.length === 0
  if (creating && payload.length === 0) {
    return refuse(
      'out-of-bounds',
      `${request.describedBy}: there is nothing to create and nothing to replace.`,
      request.impact.consumers
    )
  }

  const references: ReferenceReport = creating
    ? {
        span: source,
        declared: [],
        mismatched: [],
        undeclared: [],
        scan: { positionsExamined: 0, pointerShapedWords: 0, stride: 0, elapsedMs: 0 },
        explained: true
      }
    : referencesTo(rom, source, request.owners, {
        pointerScan: options.pointerScan ?? RomPointerScan.of(rom)
      })

  if (references.mismatched.length > 0) {
    const first = references.mismatched[0]
    return refuse(
      'declared-mismatch',
      `${request.describedBy}: ${first?.describedBy} was declared to point at ` +
        `${formatSpan(source)} and does not. A profile is wrong.`,
      request.impact.consumers
    )
  }

  const classifiableReferences = references.undeclared.filter(
    (entry) => !options.knownNonReferenceOffsets?.has(entry.offset)
  )
  const classification: UndeclaredClassification = creating
    ? { all: [], scriptOperands: [], dismissed: [], unexplained: [], clear: true }
    : classifyUndeclared(source, classifiableReferences, {
        scriptOperandOffsets: options.scriptOperandOffsets
      })

  const owners = creating
    ? [...new Map(request.owners.map((entry) => [entry.offset, entry])).values()]
    : [...new Map(references.declared.map((entry) => [entry.offset, entry])).values()]
  if (owners.length === 0) {
    return refuse(
      'no-known-referrer',
      creating
        ? `${request.describedBy}: no pointer was declared to own it, so the new payload would ` +
            'be bytes nothing reads.'
        : `${request.describedBy}: nothing points at ${formatSpan(source)}, so replacing it ` +
            'would change something nothing reads.',
      request.impact.consumers
    )
  }
  if (creating) {
    // Declared owners are trusted about *intent*, never about the image. An
    // offset outside the ROM would otherwise be written blind.
    const stray = owners.find((entry) => entry.offset < 0 || entry.offset + 4 > rom.size)
    if (stray) {
      return refuse(
        'out-of-bounds',
        `${request.describedBy}: ${stray.describedBy} is at 0x${stray.offset.toString(16)}, ` +
          'which is not a pointer in this ROM.',
        request.impact.consumers
      )
    }
  }

  /**
   * How many pointers get rewritten follows from the policy, and the two have
   * to agree or the edit means something nobody asked for.
   *
   * `exclusive` is one pointer by definition. `accepted-shared` must be *all*
   * of them: if the payload relocates and only one owner is repointed, every
   * other consumer keeps reading the old bytes, which are untouched — so
   * "everyone gets the new version" would quietly deliver the opposite. This
   * only surfaced because a real shared learnset was in the fixtures.
   */
  if (request.impact.policy === 'exclusive' && owners.length > 1) {
    const holders = owners.map((entry) => entry.describedBy)
    return refuse(
      'unacknowledged-consumers',
      `${request.describedBy}: ${holders.length} pointers name ${formatSpan(source)} ` +
        `(${holders.join(', ')}), but the edit was planned as exclusive.`,
      request.impact.consumers
    )
  }

  // An in-place write changes what every referrer reads just as surely as a
  // relocation does. Unknown aligned/script references therefore block both
  // strategies; only source-proven coincidences filtered above are dismissed.
  if (!classification.clear) {
    return refuse(
      'undeclared-referrer',
      `${request.describedBy}: something points at ${formatSpan(source)} that nothing ` +
        `declared.\n${formatClassification(source, classification)}` +
        remedyFor(request.symbol, classification),
      request.impact.consumers
    )
  }

  const builder = new ChangeSetBuilder(rom, `Replace ${request.describedBy}`)
  let strategy: PayloadStrategy
  let destination: Span

  if (payload.length <= source.length) {
    const overlappingClaim = options.claimed.find(
      (claim) =>
        spansIntersect(claim.span, source) &&
        (claim.span.start !== source.start || claim.span.length !== source.length)
    )
    if (overlappingClaim) {
      return refuse(
        'overlapping-claim',
        `${request.describedBy}: ${formatSpan(source)} overlaps the separately claimed ` +
          `${formatSpan(overlappingClaim.span)} owned by ${overlappingClaim.owner}. ` +
          'An in-place write cannot prove that foreign owner remains valid.',
        request.impact.consumers
      )
    }
    strategy = 'in-place'
    destination = { start: source.start, length: payload.length }
    builder.patch(source.start, located(payload, source.start), `New ${request.describedBy}`)
  } else {
    const survey =
      options.survey ??
      surveyFreeSpace(rom, {
        claims: options.claimed,
        fillByte: options.fillByte ?? 0xff,
        pointerScan: options.pointerScan
      })
    const alignment = options.alignment ?? DEFAULT_ALIGNMENT
    const proposal = new AllocationSession(survey, { minOffset: options.minOffset }).propose(
      payload.length,
      alignment,
      `Larger ${request.describedBy}`
    )
    if (isRefusal(proposal)) {
      return refuse(
        'no-space',
        `${request.describedBy}: ${proposal.refusal.detail}. Largest free run is ` +
          `${proposal.refusal.largestAvailable} B.`,
        request.impact.consumers
      )
    }

    strategy = 'relocated'
    destination = { start: proposal.allocation.span.start, length: payload.length }
    if (spansIntersect(destination, source)) {
      return refuse(
        'no-space',
        `${request.describedBy}: the proposed span overlaps what it replaces.`,
        request.impact.consumers
      )
    }

    builder.patch(
      destination.start,
      located(payload, destination.start),
      `New ${request.describedBy}`
    )
    for (const entry of owners) {
      builder.patch(
        entry.offset,
        pointerBytes(space.toPointer(destination.start)),
        `Repoint ${entry.describedBy}`
      )
    }
  }

  for (const patch of request.metadata ?? []) {
    builder.patch(patch.offset, patch.bytes, patch.describedBy)
  }

  let changeSet: ChangeSet
  let candidate: RomImage
  try {
    changeSet = builder.build()
    candidate = applyChangeSet(rom, changeSet)
  } catch (error) {
    return refuse(
      'verification-failed',
      `${request.describedBy}: ${(error as Error).message}`,
      request.impact.consumers
    )
  }

  // --- Follow the owner, exactly as the game would.
  const problems: string[] = []
  const candidateSpace = new GbaAddressSpace(candidate.size)
  let target: RomOffset | null = null

  for (const entry of owners) {
    const stored = candidate.readU32LE(entry.offset)
    const resolved = candidateSpace.tryToOffset(stored)

    if (resolved === null) {
      problems.push(
        `${entry.describedBy} holds 0x${(stored >>> 0).toString(16).toUpperCase()}, which does ` +
          'not address this ROM'
      )
    } else if (resolved !== destination.start) {
      problems.push(
        `${entry.describedBy} points at 0x${resolved.toString(16).toUpperCase()}, not ` +
          `0x${destination.start.toString(16).toUpperCase()}`
      )
    } else {
      target = resolved
    }
  }

  let observed: T | null = null
  if (target !== null) {
    try {
      observed = request.decode(candidate, target)
      problems.push(...request.differences(request.intended, observed).slice(0, 8))
    } catch (error) {
      problems.push(`the ordinary reader could not decode the result: ${(error as Error).message}`)
    }
  }

  if (strategy === 'relocated') {
    // §4.5: released, never blanked.
    const before = rom.readBytes(source.start, source.length)
    const after = candidate.readBytes(source.start, source.length)
    if (!before.every((byte, index) => byte === after[index])) {
      problems.push(`${formatSpan(source)} was modified, and a relocation must leave it alone`)
    }
  }

  const metadataBytes = (request.metadata ?? []).reduce((sum, patch) => sum + patch.bytes.length, 0)
  const expected =
    payload.length + (strategy === 'relocated' ? owners.length * 4 : 0) + metadataBytes
  if (changeSet.changedByteCount !== expected) {
    problems.push(
      `the change writes ${changeSet.changedByteCount} B where this edit is ${expected} B`
    )
  }

  if (problems.length > 0 || observed === null) {
    return refuse(
      'verification-failed',
      `${request.describedBy}: ${problems.join('; ') || 'the result could not be read back'}.`,
      request.impact.consumers
    )
  }

  return {
    plan: {
      changeSet,
      authorization: { canApply: true, blockedReason: null },
      strategy,
      source,
      destination,
      observed,
      impact: request.impact,
      references,
      classification
    }
  }
}

/** Hands a verified payload replacement to the session that owns the ROM. */
export function stageOwnedPayload<T>(
  session: RomDocumentSession,
  plan: PlannedPayload<T>
): ChangeSet {
  session.stageChangeSet(plan.changeSet, plan.authorization)
  return plan.changeSet
}
