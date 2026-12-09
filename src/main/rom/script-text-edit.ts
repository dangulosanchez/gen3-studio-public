import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import {
  classifyUndeclared,
  formatClassification,
  formatSpan,
  referencesTo,
  RomPointerScan,
  spanEnd,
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
import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  decodeGen3Text,
  describePacingChange,
  encodeGen3Text,
  GEN3_TEXT_TERMINATOR,
  Gen3TextError,
  type PacingChange
} from '@gen3/rom-text'
import {
  isPointerDomain,
  OPERAND_WIDTHS,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptGraph
} from '@gen3/rom-scripts'
import type { ChangeSetAuthorization, RomDocumentSession } from './document-sessions'

/**
 * Rewriting a line of dialogue.
 *
 * The first operation in this project that can make data grow, and it was
 * chosen because it is the smallest shape that needs to: one blob, one pointer,
 * no count byte, no record layout, no array. Everything harder — events,
 * parties, tables — is this with more consumers.
 *
 * Two outcomes, decided by arithmetic rather than by policy:
 *
 * - **The new text fits.** Write it over the old and change nothing else. No
 *   allocation, no repointing, and no reference question to answer, because
 *   nothing moves. This is the common case: most edits shorten or barely grow.
 * - **It does not fit.** Allocate, write it somewhere the survey proved free,
 *   and retarget the one reference that named the old block. The old bytes stay
 *   exactly where they were (§4.5), so anything this tool failed to find still
 *   reads what it always read.
 *
 * Shared text is refused, not forked. Two NPCs behind one line is the same
 * problem as §2.3's 454 maps behind one connections structure, and guessing
 * which one the user meant is how a tool changes something nobody asked it to.
 */

export type TextEditStrategy = 'in-place' | 'relocated'

export type TextEditRefusalReason =
  /** The text uses characters the Gen III set has no encoding for. */
  | 'unencodable'
  /** Nothing declared points at this text, so a rewrite would be invisible. */
  | 'no-known-referrer'
  /** More than one reference names it; editing would change all of them. */
  | 'shared'
  /** A referrer the scan found and the classifier could not dismiss. */
  | 'undeclared-referrer'
  /** No surveyed span is big enough. */
  | 'no-space'
  /** A declared reference does not hold what it was declared to hold. */
  | 'declared-mismatch'
  /** The candidate image did not read back as intended. */
  | 'verification-failed'
  /** The text block, or a reference to it, falls outside the image. */
  | 'out-of-bounds'

export interface TextEditRefusal {
  readonly reason: TextEditRefusalReason
  readonly detail: string
}

export interface PlannedTextEdit {
  readonly changeSet: ChangeSet
  readonly authorization: ChangeSetAuthorization
  readonly strategy: TextEditStrategy
  readonly source: Span
  readonly destination: Span
  /** What the text decodes back to, read from the candidate image. */
  readonly decoded: string
  /**
   * Set when the replacement hands over to the next message differently.
   *
   * A trailing `{FB}`/`{FA}` is what makes a caller wait for a button before
   * printing the next line, and it renders as nothing — so dropping one looks
   * like removing trailing whitespace and reads, in game, as two messages
   * colliding in an uncleared box. Reported rather than refused: changing the
   * hand-off is sometimes the point, and only the author knows.
   */
  readonly pacing: PacingChange | null
  readonly references: ReferenceReport
  readonly classification: UndeclaredClassification
}

export type TextEditOutcome =
  { readonly plan: PlannedTextEdit } | { readonly refusal: TextEditRefusal }

export function isTextEditRefusal(
  outcome: TextEditOutcome
): outcome is { readonly refusal: TextEditRefusal } {
  return 'refusal' in outcome
}

export interface OwnedTextRequest {
  /** The text being rewritten, as the pointer its owner stores. */
  readonly textPointer: GbaPointer
  /**
   * Every place that stores that pointer and would be retargeted.
   *
   * Supplied by whoever knows the shape: a script graph for a message, a table
   * row for a Pokédex description. §4.2's declared set — the scan still runs
   * afterwards as the check on whether this list was complete.
   */
  readonly owners: readonly DeclaredReference[]
  readonly text: string
  readonly describedBy: string
}

export interface TextEditRequest {
  /** The script whose graph names this text, so its owners can be found. */
  readonly scriptPointer: GbaPointer
  readonly textPointer: GbaPointer
  readonly text: string
  readonly describedBy: string
}

export interface TextEditOptions {
  /** Spans no allocation may touch. Composed by the caller from every reader. */
  readonly claimed: readonly ClaimedSpan[]
  /** Where decoded scripts store pointers, for the classifier (§6, Q3). */
  readonly scriptOperandOffsets?: ReadonlySet<RomOffset>
  readonly fillByte?: number
  /** Offer nothing below this ROM offset. XSE's `#dynamic`, as a setting. */
  readonly minOffset?: RomOffset
  /**
   * A scan and a survey to reuse.
   *
   * Both are whole-image work — sixteen million positions and a full sweep for
   * runs of fill — and neither changes until the image does. Rebuilding them
   * per call is what a preview-as-you-type would do, and it exhausts the heap
   * long before it becomes merely slow. The caller holds them for the lifetime
   * of an unmodified image; omitting them is correct but only suits one edit.
   */
  readonly pointerScan?: RomPointerScan
  readonly survey?: FreeSpaceReport
}

/** Text blocks are byte-aligned; nothing loads them a word at a time. */
export const TEXT_ALIGNMENT = 1
/** A string longer than this is a decode that ran away, not dialogue. */
const MAX_TEXT_BYTES = 1024

function refuse(reason: TextEditRefusalReason, detail: string): TextEditOutcome {
  return { refusal: { reason, detail } }
}

/** The encoded span of the text at an offset, terminator included. */
export function measureText(rom: RomImage, offset: RomOffset): Span | null {
  let cursor = offset
  while (cursor < rom.size && cursor - offset < MAX_TEXT_BYTES) {
    if (rom.readU8(cursor) === GEN3_TEXT_TERMINATOR) {
      return { start: offset, length: cursor - offset + 1 }
    }
    cursor += 1
  }
  return null
}

/**
 * Validates a raw pointer by actually decoding what it points to — the text
 * analogue of `decodesAsScript` (`event-script-edit.ts`). Bounds-checking a
 * pointer only proves it addresses the ROM; this proves there is a real,
 * terminated string there.
 */
export function decodesAsText(rom: RomImage, pointer: number): boolean {
  const space = new GbaAddressSpace(rom.size)
  const offset = space.tryToOffset(pointer)
  if (offset === null) return false
  return measureText(rom, offset) !== null
}

/**
 * Every place in the script that stores this exact pointer.
 *
 * Taken from decoded operands rather than from a value scan, because these are
 * the references the edit will *rewrite* — §4.2's declared set. The scan still
 * runs afterwards, as the check on whether this list was complete.
 *
 * Any pointer-shaped operand counts, not just ones typed `text`. `msgbox`
 * compiles to `loadword`, whose operand is typed `raw-pointer` until the idiom
 * layer re-reads it, and missing that would leave the most common way to name
 * a string undeclared.
 */
function declaredReferrers(graph: ScriptGraph, pointer: GbaPointer): DeclaredReference[] {
  const found: DeclaredReference[] = []

  for (const block of graph.blocks.values()) {
    for (const command of block.commands) {
      let at = command.offset + 1
      for (const operand of command.operands) {
        const width = OPERAND_WIDTHS[operand.storage]
        if (
          width === 4 &&
          isPointerDomain(operand.domain) &&
          operand.value >>> 0 === pointer >>> 0
        ) {
          found.push({
            offset: at,
            describedBy: `${command.mnemonic}.${operand.key} at 0x${command.offset.toString(16).toUpperCase()}`
          })
        }
        at += width
      }
    }
  }

  return found
}

function pointerBytes(pointer: GbaPointer): Uint8Array {
  const value = pointer >>> 0
  return Uint8Array.of(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff
  )
}

/**
 * Rewriting text behind any owner, script or table.
 *
 * The owner is supplied rather than discovered: a Pokédex description lives at
 * `+16` of a 32-byte table row and a message lives inside a script command, and
 * neither this operation nor the other should have to know which. What both
 * have in common is the only thing it uses — a place where the pointer is
 * stored.
 */
export function planTextReplacement(
  rom: RomImage,
  request: OwnedTextRequest,
  options: TextEditOptions
): TextEditOutcome {
  const space = new GbaAddressSpace(rom.size)

  const textOffset = space.tryToOffset(request.textPointer)
  if (textOffset === null) {
    return refuse(
      'out-of-bounds',
      `0x${(request.textPointer >>> 0).toString(16).toUpperCase()} does not address this ROM.`
    )
  }

  const source = measureText(rom, textOffset)
  if (source === null) {
    return refuse(
      'out-of-bounds',
      `The text at ${formatSpan({ start: textOffset, length: 1 })} does not terminate.`
    )
  }

  let encoded: Uint8Array
  try {
    encoded = encodeGen3Text(request.text, { terminate: true })
  } catch (error) {
    const detail = error instanceof Gen3TextError ? error.message : String(error)
    return refuse('unencodable', detail)
  }

  const declared = request.owners

  const references = referencesTo(rom, source, declared, {
    pointerScan: options.pointerScan ?? RomPointerScan.of(rom)
  })

  if (references.mismatched.length > 0) {
    return refuse(
      'declared-mismatch',
      `${request.describedBy}: a reference this edit would rewrite does not hold the address it was declared to hold.`
    )
  }

  const classification = classifyUndeclared(source, references.undeclared, {
    scriptOperandOffsets: options.scriptOperandOffsets
  })

  // Sharing is decided before the branch, because the hazard is the *content*
  // changing, not the block moving. Writing a shorter line in place is the
  // cheapest possible edit and it still rewrites what every other consumer
  // reads. Checking it only on the relocating path — which is what this did
  // first — meant the safe-looking case was the unguarded one.
  const owners = new Map(references.declared.map((entry) => [entry.offset, entry]))
  if (owners.size === 0) {
    return refuse(
      'no-known-referrer',
      `${request.describedBy}: nothing points at this text, so rewriting it would change ` +
        'something nothing reads.'
    )
  }
  if (owners.size > 1) {
    const holders = [...owners.values()].map((entry) => entry.describedBy)
    return refuse(
      'shared',
      `${request.describedBy}: ${holders.length} places show this text ` +
        `(${holders.join(', ')}). Changing it changes all of them. Giving this one its own copy ` +
        'is the safe answer and is not implemented yet.'
    )
  }
  const owner = [...owners.values()][0]!

  // --- The text fits. Nothing moves, so nothing is repointed.
  if (encoded.length <= source.length) {
    const builder = new ChangeSetBuilder(rom, `Rewrite ${request.describedBy}`)
    builder.patch(source.start, encoded, `New text at ${formatSpan(source)}`)
    return finish(
      rom,
      builder,
      'in-place',
      source,
      { start: source.start, length: encoded.length },
      owner,
      request,
      references,
      classification,
      encoded
    )
  }

  // --- It does not. From here the reference picture has to be answerable.
  if (!classification.clear) {
    return refuse(
      'undeclared-referrer',
      `${request.describedBy}: something points at this text that nothing declared, so moving it ` +
        `could leave that reference dangling.\n${formatClassification(source, classification)}`
    )
  }

  const survey =
    options.survey ??
    surveyFreeSpace(rom, {
      claims: options.claimed,
      fillByte: options.fillByte ?? 0xff,
      pointerScan: options.pointerScan
    })
  const proposal = new AllocationSession(survey, { minOffset: options.minOffset }).propose(
    encoded.length,
    TEXT_ALIGNMENT,
    `Longer text for ${request.describedBy}`
  )
  if (isRefusal(proposal)) {
    return refuse(
      'no-space',
      `${request.describedBy}: ${proposal.refusal.detail}. The longest free run is ` +
        `${proposal.refusal.largestAvailable} B.`
    )
  }

  const destination: Span = { start: proposal.allocation.span.start, length: encoded.length }
  if (spansIntersect(destination, source)) {
    return refuse(
      'no-space',
      `${request.describedBy}: the proposed span overlaps the text it replaces.`
    )
  }

  const builder = new ChangeSetBuilder(rom, `Rewrite ${request.describedBy}`)
  builder.patch(destination.start, encoded, `New text at ${formatSpan(destination)}`)
  builder.patch(
    owner.offset,
    pointerBytes(space.toPointer(destination.start)),
    `Repoint ${owner.describedBy}`
  )

  return finish(
    rom,
    builder,
    'relocated',
    source,
    destination,
    owner,
    request,
    references,
    classification,
    encoded
  )
}

function finish(
  rom: RomImage,
  builder: ChangeSetBuilder,
  strategy: TextEditStrategy,
  source: Span,
  destination: Span,
  owner: DeclaredReference,
  request: OwnedTextRequest,
  references: ReferenceReport,
  classification: UndeclaredClassification,
  encoded: Uint8Array
): TextEditOutcome {
  let changeSet: ChangeSet
  let candidate: RomImage
  try {
    changeSet = builder.build()
    candidate = applyChangeSet(rom, changeSet)
  } catch (error) {
    return refuse('verification-failed', `${request.describedBy}: ${(error as Error).message}`)
  }

  /**
   * The proof follows the chain the game follows.
   *
   * Reading the new string back at the address the writer chose only shows the
   * writer agrees with itself. What has to be true is that *the owner* now
   * names the text and the text at the end of that pointer is what was asked
   * for — one fact, not two hopeful ones. So the pointer is read out of the
   * candidate, resolved through the address space, and decoded there.
   */
  const problems: string[] = []
  const space = new GbaAddressSpace(candidate.size)
  const stored = candidate.readU32LE(owner.offset)
  const target = space.tryToOffset(stored)

  if (target === null) {
    problems.push(
      `${owner.describedBy} holds 0x${(stored >>> 0).toString(16).toUpperCase()}, ` +
        'which does not address this ROM'
    )
  } else if (target !== destination.start) {
    problems.push(
      `${owner.describedBy} points at 0x${target.toString(16).toUpperCase()}, ` +
        `not 0x${destination.start.toString(16).toUpperCase()}`
    )
  }

  const readBack = target === null ? null : measureText(candidate, target)
  // Lossless — the true inverse of encodeGen3Text — so this reproduces the
  // exact {XX} escape text a control code was typed as, unlike the display
  // decoder, which collapses {FA}/{FB}/{FE} into real newlines and would
  // never match request.text for any line-broken text. Compared against
  // `encoded` decoded back, not `request.text` itself: a shorthand like
  // `[.]` types as three plain characters but encodes to the same byte the
  // real `…` character does, so decoding it back yields `…`, never `[.]` —
  // comparing against the raw typed string would fail verification for
  // every message that uses the shorthand.
  const decoded =
    readBack === null || target === null
      ? ''
      : decodeGen3Text(candidate.readBytes(target, readBack.length - 1))
  const intendedText = decodeGen3Text(encoded.subarray(0, encoded.length - 1))

  if (readBack === null) {
    problems.push('the text the owner points at does not terminate')
  } else if (readBack.length !== encoded.length) {
    problems.push(`it reads back as ${readBack.length} B, not ${encoded.length} B`)
  } else if (decoded !== intendedText) {
    problems.push(`it reads back as ${JSON.stringify(decoded)}`)
  }

  if (strategy === 'relocated') {
    // §4.5: a released span is never blanked, so a reference this tool failed
    // to find still reads what it always read.
    const before = rom.readBytes(source.start, source.length)
    const after = candidate.readBytes(source.start, source.length)
    if (!before.every((byte, index) => byte === after[index])) {
      problems.push(`${formatSpan(source)} was modified, and a relocation must leave it alone`)
    }
  }

  // The whole safety claim is that this writes one payload and at most one
  // pointer, so the size of the write is asserted rather than assumed.
  const expected = strategy === 'relocated' ? encoded.length + 4 : encoded.length
  if (changeSet.changedByteCount !== expected) {
    problems.push(
      `the change writes ${changeSet.changedByteCount} B where this edit is ${expected} B`
    )
  }

  if (problems.length > 0) {
    return refuse('verification-failed', `${request.describedBy}: ${problems.join('; ')}.`)
  }

  // Compared against the bytes actually being replaced, not against the source
  // text a caller typed: the trailing byte is a property of the encoding.
  const pacing = describePacingChange(rom.readBytes(source.start, source.length), encoded)

  return {
    plan: {
      changeSet,
      authorization: { canApply: true, blockedReason: null },
      strategy,
      source,
      destination,
      decoded,
      pacing,
      references,
      classification
    }
  }
}

/** Hands a verified edit to the session that owns the ROM. */
export function stageTextEdit(session: RomDocumentSession, plan: PlannedTextEdit): ChangeSet {
  session.stageChangeSet(plan.changeSet, plan.authorization)
  return plan.changeSet
}

export { spanEnd }

/**
 * The script flavour: find the owners in the graph, then defer.
 *
 * Kept as a wrapper rather than a second implementation, so a message and a
 * Pokédex entry cannot drift apart in how they are verified.
 */
export function planScriptTextEdit(
  rom: RomImage,
  request: TextEditRequest,
  options: TextEditOptions
): TextEditOutcome {
  const graph = walkScriptGraph(
    rom,
    [{ pointer: request.scriptPointer, source: { kind: 'manual' } }],
    {
      stdScripts: resolveStdScripts(rom)
    }
  )

  return planTextReplacement(
    rom,
    {
      textPointer: request.textPointer,
      owners: declaredReferrers(graph, request.textPointer),
      text: request.text,
      describedBy: request.describedBy
    },
    options
  )
}
