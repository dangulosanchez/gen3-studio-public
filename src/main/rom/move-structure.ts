import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { GbaAddressSpace, RomImage, type GbaPointer, type RomOffset } from '@gen3/rom-core'
import {
  classifyUndeclared,
  formatClassification,
  formatSpan,
  referencesTo,
  spanEnd,
  spansIntersect,
  type Allocation,
  type DeclaredReference,
  type ReferenceReport,
  type RomPointerScan,
  type Span,
  type UndeclaredClassification
} from '@gen3/rom-alloc'
import type { ChangeSetAuthorization, RomDocumentSession } from './document-sessions'

/**
 * The mover: §4.6 of the allocator spec, and the first thing in this project
 * that puts allocated bytes anywhere.
 *
 * ```
 * propose → build ChangeSet (copy bytes to new span, rewrite declared pointers)
 *         → validate
 *         → apply to a candidate image
 *         → re-read the moved structure through the ordinary decode path
 *         → compare against what was intended
 *         → stage
 * ```
 *
 * It lives in main rather than in `packages/rom-alloc` for the reason the whole
 * package is arranged the way it is. `rom-alloc` depends on `rom-core` alone
 * and constructs no `ChangeSet`; the writer needs `@gen3/operations`, and the
 * decode path it verifies through belongs to whichever capability package owns
 * the structure. Both joins are composition, and composition happens here.
 *
 * **What it will not do, in this version.**
 *
 * - **Anything shared.** Exactly one known referrer, or it refuses. §4.4's
 *   copy-instead-of-grow is a different operation with different semantics —
 *   the other sharers must end up byte-identical, which means deciding *which*
 *   referrer the user meant — and guessing at it here would be the one mistake
 *   that silently changes hundreds of maps (§2.3: 454 of them behind a single
 *   pointer).
 * - **Reclaim the old span.** §4.5. The bytes stay exactly where they were, so
 *   a reference this tool failed to find still reads what it always read. That
 *   also makes undo trivially exact: the change only ever adds bytes to unused
 *   space and rewrites one word.
 * - **Touch code, or a table's length.** §8 and Q7. It rewrites data pointers
 *   that a caller declared, and nothing else.
 *
 * Refusals are values, not exceptions. Every one of them is an ordinary
 * outcome a user should be shown — "this structure is shared", "something
 * undeclared points at it" — and the house rule is that a reader reports.
 */

/** Why a move did not happen. Each one is a sentence a user could read. */
export type MoveRefusalReason =
  /** The allocation is smaller than the structure. */
  | 'destination-too-small'
  /** Source and destination overlap, so the copy would eat its own input. */
  | 'destination-overlaps-source'
  /** A span, or a reference site, falls outside the image. */
  | 'out-of-bounds'
  /** The allocation does not sit on the boundary it was proposed for. */
  | 'misaligned'
  /**
   * Nothing declared points at the structure.
   *
   * Moving it would leave the copy unreachable and the original in place: a
   * write with no effect, which is worse than a refusal because it looks like
   * one that worked.
   */
  | 'no-known-referrer'
  /** More than one known referrer. §4.4, and out of scope here. */
  | 'shared'
  /** A declared reference does not hold what the declaration says (§4.2). */
  | 'declared-mismatch'
  /** The scan found a referrer the classifier could not dismiss (§6, Q3). */
  | 'undeclared-referrer'
  /** Two patches would write the same byte. */
  | 'patch-conflict'
  /** The ROM no longer holds the bytes the ChangeSet was built against. */
  | 'precondition-failed'
  /** The candidate image did not read back as intended. */
  | 'verification-failed'

export interface MoveRefusal {
  readonly reason: MoveRefusalReason
  readonly detail: string
  /** The reference report, whenever the refusal came from looking at one. */
  readonly references: ReferenceReport | null
  readonly classification: UndeclaredClassification | null
}

/** One pointer the move rewrote, with both values, for the Changes panel. */
export interface RewrittenReference extends DeclaredReference {
  readonly from: GbaPointer
  readonly to: GbaPointer
  /**
   * How far into the structure the pointer addressed.
   *
   * Almost always zero. A reference into an interior field is still a
   * reference, and it keeps its offset rather than being snapped to the start —
   * snapping it would silently repoint it at a different field.
   */
  readonly intoSpan: number
}

export interface PlannedMove {
  readonly changeSet: ChangeSet
  readonly authorization: ChangeSetAuthorization
  readonly source: Span
  readonly destination: Span
  readonly rewritten: readonly RewrittenReference[]
  /**
   * The image the ChangeSet was proved against.
   *
   * Kept so a caller can render a preview from the same bytes the verification
   * ran on rather than building a second candidate that might differ.
   */
  readonly candidate: RomImage
  readonly references: ReferenceReport
  readonly classification: UndeclaredClassification
}

export type MoveOutcome = { readonly move: PlannedMove } | { readonly refusal: MoveRefusal }

export function isMoveRefusal(outcome: MoveOutcome): outcome is { readonly refusal: MoveRefusal } {
  return 'refusal' in outcome
}

export interface MoveRequest {
  /** Where the structure is now. */
  readonly source: Span
  /** Where it is going. Comes from `AllocationSession.propose()`. */
  readonly allocation: Allocation
  /**
   * Every reference the mover will rewrite.
   *
   * §4.2's rule, unchanged: declared references are what a mover acts on, and
   * the scan is the check that the declaration was complete. Exactly one of
   * these may survive confirmation in this version.
   */
  readonly declared: readonly DeclaredReference[]
  /**
   * Other references the caller knows about and means to leave exactly where
   * they point — a structure shared by more than one owner, moved on behalf
   * of just one of them.
   *
   * Without this, a sharer's own pointer is indistinguishable from a mystery
   * referrer the scan cannot explain, and the move refuses on the very thing
   * it is meant to leave alone. Naming it here is what makes that refusal go
   * away without disabling the check for anything genuinely unexplained.
   */
  readonly acknowledged?: readonly DeclaredReference[]
  /** Names the structure in the ChangeSet title and in every refusal. */
  readonly describedBy: string
}

/**
 * The re-read half of §4.6, supplied by whoever owns the structure.
 *
 * The mover cannot know how to decode a `MapEvents` or a map grid, and it must
 * not learn: the point of re-reading is that the *ordinary* reader agrees, and
 * a private copy of the decode would only prove the mover agrees with itself.
 */
export interface MoveVerification<T> {
  /** The ordinary decode path, pointed at whichever image and span it is given. */
  readonly decode: (image: RomImage, at: Span) => T
  /**
   * How two decodes differ, or empty when they agree.
   *
   * Defaults to a structural comparison. A structure that legitimately carries
   * its own address — anything with a `recordOffset` inside the moved span —
   * needs its own comparison, because for those a difference is the correct
   * outcome and only the caller knows which fields are allowed to move.
   */
  readonly differences?: (intended: T, observed: T) => readonly string[]
}

export interface MoveOptions {
  /** An existing scan, so a batch of moves pays for one read of the image. */
  readonly pointerScan?: RomPointerScan
  /**
   * Where decoded scripts store pointers, from `collectScriptOperandOffsets`.
   *
   * Omitting it is not neutral. Without it every unaligned word is dismissed as
   * a coincidence, including a real script operand, so the classifier's one
   * genuinely dangerous verdict can never fire.
   */
  readonly scriptOperandOffsets?: ReadonlySet<RomOffset>
}

/** How many differences a verification failure lists before giving up. */
const MAX_REPORTED_DIFFERENCES = 8

function refuse(
  reason: MoveRefusalReason,
  detail: string,
  references: ReferenceReport | null = null,
  classification: UndeclaredClassification | null = null
): MoveOutcome {
  return { refusal: { reason, detail, references, classification } }
}

/**
 * Turns a proposal into a preconditioned `ChangeSet`, or explains why not.
 *
 * Nothing is written. The returned `ChangeSet` has been applied to a candidate
 * copy and the result verified, but the session's image is untouched until
 * someone stages and applies it — which is what `stageMove` and the existing
 * `applyChangeSet` IPC path are for.
 */
export function planStructureMove<T>(
  rom: RomImage,
  request: MoveRequest,
  verification: MoveVerification<T>,
  options: MoveOptions = {}
): MoveOutcome {
  const source = request.source
  const destination = request.allocation.span

  const geometry = checkGeometry(rom, source, destination, request.allocation.alignment)
  if (geometry) return geometry

  // §4.2, both directions. The declared set is what gets rewritten; the scan is
  // the check on whether that set was complete, and it is unaligned because
  // three quarters of the ROM's pointers are (§3.5).
  const references = referencesTo(rom, source, request.declared, {
    pointerScan: options.pointerScan
  })

  if (references.mismatched.length > 0) {
    const first = references.mismatched[0]
    return refuse(
      'declared-mismatch',
      `${request.describedBy}: ${first?.describedBy} was declared to point at ` +
        `${formatSpan(source)} but ${first?.detail}. A profile is wrong, and moving on a wrong ` +
        'declaration is how a pointer is left dangling.',
      references
    )
  }

  const acknowledged = new Set((request.acknowledged ?? []).map((reference) => reference.offset))
  const unexplained = references.undeclared.filter((match) => !acknowledged.has(match.offset))
  const classification = classifyUndeclared(source, unexplained, {
    scriptOperandOffsets: options.scriptOperandOffsets
  })
  if (!classification.clear) {
    return refuse(
      'undeclared-referrer',
      `${request.describedBy}: something points at ${formatSpan(source)} that nothing declared.\n` +
        formatClassification(source, classification),
      references,
      classification
    )
  }

  // Distinct storage offsets, because a caller may legitimately describe the
  // same field twice and two descriptions of one word are not two referrers.
  const rewritable = new Map(references.declared.map((reference) => [reference.offset, reference]))
  if (rewritable.size === 0) {
    return refuse(
      'no-known-referrer',
      `${request.describedBy}: nothing declared points at ${formatSpan(source)}, so moving it ` +
        'would leave the copy unreachable and the original in place.',
      references,
      classification
    )
  }
  if (rewritable.size > 1) {
    // §4.4. The right answer is to give this referrer its own copy and leave
    // the others alone, which is a different operation with a different cost,
    // and it is deliberately not built yet.
    const holders = [...rewritable.values()].map((reference) => reference.describedBy)
    return refuse(
      'shared',
      `${request.describedBy}: ${holders.length} references point at ${formatSpan(source)} ` +
        `(${holders.join(', ')}). Moving it would change all of them. Giving this one its own ` +
        'copy is the safe answer and is not implemented yet.',
      references,
      classification
    )
  }

  const space = new GbaAddressSpace(rom.size)
  const reference = [...rewritable.values()][0]!
  const intoSpan = reference.targetOffset - source.start
  const rewritten: RewrittenReference[] = [
    {
      offset: reference.offset,
      describedBy: reference.describedBy,
      from: reference.pointer,
      to: space.toPointer(destination.start + intoSpan),
      intoSpan
    }
  ]

  const bytes = rom.readBytes(source.start, source.length)
  const builder = new ChangeSetBuilder(rom, `Move ${request.describedBy}`)
  builder.patch(
    destination.start,
    bytes,
    `Copy ${request.describedBy} to ${formatSpan(destination)} (${request.allocation.reason})`
  )
  for (const entry of rewritten) {
    builder.patch(
      entry.offset,
      pointerBytes(entry.to),
      `Repoint ${entry.describedBy} at 0x${entry.to.toString(16)}`
    )
  }

  let changeSet: ChangeSet
  try {
    changeSet = builder.build()
  } catch (error) {
    // The one way this happens is a reference stored inside the destination,
    // which would mean the survey offered a span something already writes to.
    return refuse(
      'patch-conflict',
      `${request.describedBy}: ${(error as Error).message}. A reference site falls inside ` +
        `${formatSpan(destination)}, so the allocation and the repoint would fight.`,
      references,
      classification
    )
  }

  let candidate: RomImage
  try {
    candidate = applyChangeSet(rom, changeSet)
  } catch (error) {
    return refuse(
      'precondition-failed',
      `${request.describedBy}: ${(error as Error).message}`,
      references,
      classification
    )
  }

  const proof = verifyCandidate(
    rom,
    candidate,
    changeSet,
    request,
    destination,
    rewritten,
    verification
  )
  if (proof.length > 0) {
    return refuse(
      'verification-failed',
      `${request.describedBy}: the moved structure does not read back as intended.\n` +
        proof.map((line) => `  ${line}`).join('\n'),
      references,
      classification
    )
  }

  return {
    move: {
      changeSet,
      authorization: { canApply: true, blockedReason: null },
      source,
      destination: { start: destination.start, length: source.length },
      rewritten,
      candidate,
      references,
      classification
    }
  }
}

/**
 * Hands a verified move to the session that owns the ROM.
 *
 * Staging is all this does. Applying it goes through `applyChangeSet` on the
 * session, and taking it back goes through that session's undo stack — which
 * already inverts a `ChangeSet` exactly and re-checks its preconditions on the
 * way, so there is no move-shaped undo to invent here.
 */
export function stageMove(session: RomDocumentSession, move: PlannedMove): ChangeSet {
  session.stageChangeSet(move.changeSet, move.authorization)
  return move.changeSet
}

function checkGeometry(
  rom: RomImage,
  source: Span,
  destination: Span,
  alignment: number
): MoveOutcome | null {
  if (source.length <= 0) {
    return refuse('out-of-bounds', `A move needs a non-empty structure, got ${formatSpan(source)}`)
  }
  if (source.start < 0 || spanEnd(source) > rom.size) {
    return refuse('out-of-bounds', `${formatSpan(source)} is not inside a ${rom.size}-byte ROM`)
  }
  if (destination.start < 0 || spanEnd(destination) > rom.size) {
    return refuse(
      'out-of-bounds',
      `${formatSpan(destination)} is not inside a ${rom.size}-byte ROM`
    )
  }
  if (destination.length < source.length) {
    return refuse(
      'destination-too-small',
      `${formatSpan(destination)} holds ${destination.length} B and the structure needs ${source.length} B`
    )
  }
  if (spansIntersect(source, destination)) {
    return refuse(
      'destination-overlaps-source',
      `${formatSpan(destination)} overlaps ${formatSpan(source)}; a move must copy forward into ` +
        'space nothing else owns'
    )
  }
  if (alignment > 0 && destination.start % alignment !== 0) {
    return refuse(
      'misaligned',
      `${formatSpan(destination)} does not start on a ${alignment}-byte boundary, which is what ` +
        'it was proposed for'
    )
  }
  return null
}

/**
 * Everything the candidate image has to be able to show before it is offered.
 *
 * The byte checks are cheap and catch a mis-built patch; the re-read is the one
 * that matters, because it is the only step that asks a reader — rather than
 * this file — whether the structure is where it now says it is.
 */
function verifyCandidate<T>(
  rom: RomImage,
  candidate: RomImage,
  changeSet: ChangeSet,
  request: MoveRequest,
  destination: Span,
  rewritten: readonly RewrittenReference[],
  verification: MoveVerification<T>
): string[] {
  const problems: string[] = []
  const source = request.source
  const moved: Span = { start: destination.start, length: source.length }

  const original = rom.readBytes(source.start, source.length)
  const copied = candidate.readBytes(moved.start, moved.length)
  if (!sameBytes(original, copied)) {
    problems.push(`the bytes at ${formatSpan(moved)} are not the bytes that were copied`)
  }

  // §4.5: the old span is released, never blanked. If these ever differ, the
  // mover has started reclaiming and a reference it missed now reads garbage.
  if (!sameBytes(original, candidate.readBytes(source.start, source.length))) {
    problems.push(`${formatSpan(source)} was modified, and a move must leave it alone`)
  }

  for (const entry of rewritten) {
    const stored = candidate.readU32LE(entry.offset)
    if (stored !== entry.to) {
      problems.push(
        `${entry.describedBy} at 0x${entry.offset.toString(16)} reads ` +
          `0x${stored.toString(16)}, expected 0x${entry.to.toString(16)}`
      )
    }
  }

  // A guard against a future edit adding a patch nobody accounted for. The
  // whole safety claim of this operation is that it writes unused space and one
  // word, so the size of the write is worth asserting rather than assuming.
  const expected = source.length + rewritten.length * 4
  if (changeSet.changedByteCount !== expected) {
    problems.push(
      `the change writes ${changeSet.changedByteCount} B across ${changeSet.patches.length} ` +
        `patches, and a move of this structure is ${expected} B`
    )
  }

  const intended = verification.decode(rom, source)
  const observed = verification.decode(candidate, moved)
  const differ = verification.differences
    ? verification.differences(intended, observed)
    : describeDifferences(intended, observed)
  problems.push(...differ.slice(0, MAX_REPORTED_DIFFERENCES))

  return problems
}

function pointerBytes(pointer: GbaPointer): Uint8Array {
  const value = pointer >>> 0
  return new Uint8Array([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff
  ])
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index])
}

/**
 * A structural comparison that names where two decodes disagree.
 *
 * Paths rather than a boolean, because "the structure did not read back" is not
 * a diagnosable message and `objects[3].script` is. It walks arrays, typed
 * arrays, and plain objects; anything else is compared with `Object.is`, which
 * is the honest answer for a value this function does not understand.
 */
export function describeDifferences(intended: unknown, observed: unknown, path = ''): string[] {
  const at = path === '' ? 'the structure' : path

  if (intended instanceof Uint8Array || observed instanceof Uint8Array) {
    if (!(intended instanceof Uint8Array) || !(observed instanceof Uint8Array)) {
      return [`${at}: one side is raw bytes and the other is not`]
    }
    if (intended.length !== observed.length) {
      return [`${at}: ${intended.length} bytes became ${observed.length}`]
    }
    for (let index = 0; index < intended.length; index += 1) {
      if (intended[index] !== observed[index]) {
        return [
          `${at}[${index}]: 0x${intended[index]!.toString(16)} became 0x${observed[index]!.toString(16)}`
        ]
      }
    }
    return []
  }

  if (Array.isArray(intended) || Array.isArray(observed)) {
    if (!Array.isArray(intended) || !Array.isArray(observed)) {
      return [`${at}: one side is a list and the other is not`]
    }
    if (intended.length !== observed.length) {
      return [`${at}: ${intended.length} entries became ${observed.length}`]
    }
    return intended.flatMap((entry, index) =>
      describeDifferences(entry, observed[index], `${at}[${index}]`)
    )
  }

  if (isPlainObject(intended) && isPlainObject(observed)) {
    const keys = new Set([...Object.keys(intended), ...Object.keys(observed)])
    return [...keys].flatMap((key) =>
      describeDifferences(intended[key], observed[key], path === '' ? key : `${path}.${key}`)
    )
  }

  if (!Object.is(intended, observed)) {
    return [`${at}: ${String(intended)} became ${String(observed)}`]
  }
  return []
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !ArrayBuffer.isView(value)
}
