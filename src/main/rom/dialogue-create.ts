import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { GbaAddressSpace, type GbaPointer, type RomImage } from '@gen3/rom-core'
import { AllocationSession, isRefusal, type FreeSpaceReport } from '@gen3/rom-alloc'
import {
  decodeGen3Text,
  decodeGen3TextForDisplay,
  encodeGen3Text,
  Gen3TextError
} from '@gen3/rom-text'
import { measureText, TEXT_ALIGNMENT } from './script-text-edit'

/**
 * Authoring dialogue text from nothing — the text analogue of
 * `script-create.ts`'s `planScriptCreate`.
 *
 * Text *editing* (`script-text-edit.ts`) always starts from an existing
 * owner — a command's operand already names a span to replace or relocate.
 * Authoring starts from nothing: no existing span, no existing owner,
 * nothing to retarget. Same allocate → write → verify shape, reused as-is
 * (`AllocationSession`, `ChangeSetBuilder`), just for one text blob instead
 * of a command list, at the alignment text has always used —
 * `TEXT_ALIGNMENT` (1), not the 4 a script or struct needs.
 *
 * Deliberately not wired to anything: `buildCommand` refuses every
 * pointer-domain operand by design, so a hand-typed text pointer cannot be
 * used inside Script Creator or block resize/recompile today. Relaxing
 * that safely means validating the pointer first, the same way
 * `previewEventScriptEdit` already accepts a hand-typed script address only
 * because `decodesAsScript` proves it. `decodesAsText` (`script-text-edit.ts`)
 * is this file's equivalent proof, exported for whichever future write —
 * almost certainly the idiom-macro expander that will need to compute a
 * validated pointer and hand it to `loadword` — ends up consuming it.
 */

export interface DialogueCreateRequest {
  readonly text: string
}

export interface DialogueCreateContext {
  readonly survey: FreeSpaceReport
}

export interface DialogueCreatePlan {
  readonly changeSet: ChangeSet
  /** The stored GBA pointer this text now lives at, once applied. */
  readonly pointer: GbaPointer
  /** The text as re-decoded from the candidate, proving the write took. */
  readonly decoded: string
}

/** Validates, allocates, writes, and verifies a brand-new text block in one `ChangeSet`. */
export function planDialogueCreate(
  rom: RomImage,
  request: DialogueCreateRequest,
  context: DialogueCreateContext
): DialogueCreatePlan {
  let encoded: Uint8Array
  try {
    encoded = encodeGen3Text(request.text, { terminate: true })
  } catch (error) {
    const detail = error instanceof Gen3TextError ? error.message : String(error)
    throw new Error(detail)
  }

  const proposal = new AllocationSession(context.survey).propose(
    encoded.length,
    TEXT_ALIGNMENT,
    'New dialogue text'
  )
  if (isRefusal(proposal)) {
    throw new Error(
      `No verified free-space run can hold this ${encoded.length}-byte text. Largest available is ${proposal.refusal.largestAvailable} bytes.`
    )
  }
  const allocation = proposal.allocation.span

  const space = new GbaAddressSpace(rom.size)
  const pointer = space.toPointer(allocation.start)

  const builder = new ChangeSetBuilder(rom, 'Create new dialogue text')
  builder.patch(allocation.start, encoded, 'text bytes')
  const changeSet = builder.build()
  const candidate = applyChangeSet(rom, changeSet)

  const span = measureText(candidate, allocation.start)
  if (span === null) {
    throw new Error('Candidate verification failed: the newly written text does not terminate.')
  }
  const writtenBytes = candidate.readBytes(span.start, span.length - 1)
  // Lossless — the true inverse of encodeGen3Text — so this reproduces the
  // exact {XX} escape text a control code was typed as, unlike the display
  // decoder below, which collapses {FA}/{FB}/{FE} into real newlines and
  // would never match request.text for any line-broken dialogue. Compared
  // against `encoded` decoded back, not `request.text` itself: a shorthand
  // like `[.]` types as three plain characters but encodes to the same byte
  // the real `…` character does, so decoding it back yields `…`, never
  // `[.]` — comparing against the raw typed string would fail verification
  // for every message that uses the shorthand.
  const verifyDecoded = decodeGen3Text(writtenBytes)
  const intendedText = decodeGen3Text(encoded.subarray(0, encoded.length - 1))
  if (verifyDecoded !== intendedText) {
    throw new Error(
      `Candidate verification failed: the text reads back as ${JSON.stringify(verifyDecoded)}.`
    )
  }
  const decoded = decodeGen3TextForDisplay(writtenBytes)

  return { changeSet, pointer, decoded }
}
