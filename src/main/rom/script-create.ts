import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  AllocationSession,
  isRefusal,
  type FreeSpaceReport,
  type RomPointerScan,
  type Span
} from '@gen3/rom-alloc'
import { decodeGen3Text } from '@gen3/rom-text'
import {
  buildCommandSequence,
  commandSequenceMatches,
  decodeMovementProgram,
  encodeCommands,
  readMartList,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptBlockRecord,
  type ScriptCommand,
  type ScriptCommandSpec as RomScriptCommandSpec
} from '@gen3/rom-scripts'
import type { ScriptBlockSpec } from '@gen3/contracts'
import { expandIdiomCommands, type IdiomExpansion } from './idiom-expand'
import { measureText } from './script-text-edit'

/**
 * Authoring a script from nothing — one block, or several joined by real
 * `goto`/`call`/`goto_if`/`call_if`.
 *
 * A single block needs no label — that's the shape every example and test
 * from before this file supported multiple blocks already used, and it
 * still works identically. The moment a script has more than one block, or
 * its only block happens to be labeled, every block must be — this is
 * checked up front rather than guessing which one is the entry.
 *
 * Two-pass address resolution, the same fact `cutscene-install.ts` already
 * leans on for its own one fixed bundle: a pointer operand's *encoded
 * width* never depends on its *value*, so a block's byte length can be
 * measured with a placeholder standing in for any label reference it
 * hasn't resolved yet. Pass one sizes and allocates every block in order
 * (allocating a labeled block is what resolves its own label into a real
 * address for anything referencing it); pass two rebuilds every block with
 * every label now resolved, and that's what actually gets written.
 * `expandIdiomCommands` (`idiom-expand.ts`) runs exactly once per block —
 * running it a second time per resolution pass would allocate `msgbox`
 * text it never uses the second time.
 *
 * Deliberately not part of this: the flag/compare branch idioms
 * (`goto_if_set`, `goto_if_eq`, ...) don't get label support here. Their
 * raw expansion — `checkflag`/`compare_var_to_*` then `goto_if`/`call_if`
 * — has no reverse synthesiser yet, unlike `msgbox`/`giveitem`/
 * `givedecoration`. The same logic is still expressible today as two raw
 * lines using a label directly on `goto_if`/`call_if`; the idiom sugar for
 * that pair is real, separate follow-up work.
 *
 * Wiring the result to an event is deliberately not this file's job. The
 * returned pointer addresses the *first* block and is an ordinary GBA
 * script pointer — `previewEventScriptEdit` (`event-script-edit.ts`)
 * already accepts any pointer that decodes as a script, which this one,
 * freshly verified, always will.
 */

export interface ScriptCreateRequest {
  readonly blocks: readonly ScriptBlockSpec[]
}

export interface ScriptCreateContext {
  readonly survey: FreeSpaceReport
  /**
   * XSE's own `#dynamic` convention: offer nothing from the survey before
   * this ROM offset. Every allocation this request makes — the script's
   * own bytes, and any idiom resource (`msgbox` text, an `applymovement`
   * list) — shares the one `AllocationSession` below, so one offset biases
   * all of them together, the same as typing `#dynamic` once at the top of
   * an XSE script biases every `#org` search after it.
   */
  readonly minOffset?: RomOffset
  /**
   * Rewriting an existing script rather than creating from nothing: the
   * stored pointer it lives at today, and a scan of the current image. The
   * new script still goes to fresh free space, but every offset holding the
   * old pointer word — an event's script field, a `goto` from elsewhere,
   * including the old script's own internal self-references — is patched to
   * the new address in the same ChangeSet. Zero referrers is not an error:
   * a script only ever reached by a hand-pasted address has nothing stored
   * to repoint. The old bytes are left in place, unreferenced.
   */
  readonly repoint?: {
    readonly from: GbaPointer
    readonly scan: RomPointerScan
  }
}

export interface ScriptCreatePlan {
  readonly changeSet: ChangeSet
  /** The stored GBA pointer a caller can point any event's script field at — the first block. */
  readonly pointer: GbaPointer
  /** Every block as re-decoded from the candidate, in request order, proving each write took. */
  readonly observed: readonly ScriptBlockRecord[]
  /** ROM offsets whose stored pointer this change rewrites to the new address. Empty for a plain create. */
  readonly repointedOffsets: readonly RomOffset[]
}

/**
 * Which positional operand a label reference resolves into, per mnemonic —
 * for `resolveLabels`, which only ever runs on already-expanded raw
 * commands (idiom expansion happens first, per block), so this table only
 * ever needs the four raw label-taking mnemonics, never the branch idioms
 * that expand into one of them.
 */
const LABEL_OPERAND_INDEX: Readonly<Record<string, number>> = {
  goto: 0,
  call: 0,
  goto_if: 1,
  call_if: 1
}

/**
 * Every mnemonic whose `labelRef` this file understands — a superset of
 * `LABEL_OPERAND_INDEX`'s keys, used only for the upfront request
 * validation below, which runs *before* idiom expansion and so still sees
 * `goto_if_set`/`goto_if_eq` and their siblings as typed, not yet reduced
 * to the raw branch they expand into.
 */
const LABEL_CAPABLE_MNEMONICS: ReadonlySet<string> = new Set([
  ...Object.keys(LABEL_OPERAND_INDEX),
  'goto_if_set',
  'goto_if_unset',
  'call_if_set',
  'call_if_unset',
  'goto_if_lt',
  'goto_if_eq',
  'goto_if_gt',
  'goto_if_le',
  'goto_if_ge',
  'goto_if_ne',
  'call_if_lt',
  'call_if_eq',
  'call_if_gt',
  'call_if_le',
  'call_if_ge',
  'call_if_ne'
])

/** Never a legitimate GBA pointer — always below `GBA_ROM_BASE` — so it's safe as a sizing stand-in. */
const PLACEHOLDER_POINTER = 0

interface ExpandedBlock {
  readonly label: string | undefined
  readonly expansion: IdiomExpansion
}

/** Replaces every `labelRef`-bearing spec's placeholder operand with its real value, once known. */
function resolveLabels(
  specs: readonly RomScriptCommandSpec[],
  resolved: ReadonlyMap<string, GbaPointer> | null
): readonly RomScriptCommandSpec[] {
  return specs.map((spec) => {
    if (spec.labelRef === undefined) return spec
    const index = LABEL_OPERAND_INDEX[spec.mnemonic]
    const value = resolved === null ? PLACEHOLDER_POINTER : (resolved.get(spec.labelRef) ?? null)
    if (value === null) {
      throw new Error(`Internal error: label "${spec.labelRef}" did not resolve.`)
    }
    const operands = [...spec.operands]
    operands[index] = value
    return { mnemonic: spec.mnemonic, operands }
  })
}

function describedBy(label: string | undefined, fallback: string): string {
  return label !== undefined ? `block '${label}'` : fallback
}

function checkBlockTerminates(built: readonly ScriptCommand[], label: string | undefined): void {
  const last = built[built.length - 1]
  if (last.controlFlow.continues) {
    throw new Error(
      `The last line of ${describedBy(label, 'the script')}, ${last.mnemonic}, continues to whatever comes after it — a block has nothing after it but free space (never guaranteed adjacent to another block). End with a command that stops, such as \`end\`, \`return\`, or \`goto\`.`
    )
  }
}

/** Validates, allocates, writes, and verifies a brand-new script in one `ChangeSet`. */
export function planScriptCreate(
  rom: RomImage,
  request: ScriptCreateRequest,
  context: ScriptCreateContext
): ScriptCreatePlan {
  if (request.blocks.length === 0) {
    throw new Error('A script needs at least one block.')
  }
  for (const [index, block] of request.blocks.entries()) {
    if (block.commands.length === 0) {
      throw new Error(`Block ${index + 1} needs at least one command — this would leave it empty.`)
    }
  }

  const requireLabels = request.blocks.length > 1 || request.blocks[0].label !== undefined
  if (requireLabels) {
    const unlabeled = request.blocks.findIndex((block) => block.label === undefined)
    if (unlabeled !== -1) {
      throw new Error(
        `Block ${unlabeled + 1} has no label — once a script has more than one block, or its only block is labeled, every block needs one.`
      )
    }
  }

  const labelNames = new Set<string>()
  for (const [index, block] of request.blocks.entries()) {
    if (block.label === undefined) continue
    if (labelNames.has(block.label)) {
      throw new Error(`Block ${index + 1}: duplicate block label "${block.label}".`)
    }
    labelNames.add(block.label)
  }

  for (const [blockIndex, block] of request.blocks.entries()) {
    for (const [line, spec] of block.commands.entries()) {
      if (spec.labelRef === undefined) continue
      if (!LABEL_CAPABLE_MNEMONICS.has(spec.mnemonic)) {
        throw new Error(
          `Block ${blockIndex + 1}, line ${line + 1}: a block label is only meaningful for goto, call, goto_if, call_if, or one of the goto_if_*/call_if_* idioms.`
        )
      }
      if (!labelNames.has(spec.labelRef)) {
        throw new Error(
          `Block ${blockIndex + 1}, line ${line + 1}: no block named "${spec.labelRef}".`
        )
      }
    }
  }

  const allocationSession = new AllocationSession(context.survey, { minOffset: context.minOffset })
  const space = new GbaAddressSpace(rom.size)

  // Idiom expansion runs exactly once per block — this is where `msgbox`
  // text gets allocated for real, from this same session.
  const expandedBlocks: readonly ExpandedBlock[] = request.blocks.map((block) => ({
    label: block.label,
    expansion: expandIdiomCommands(rom, block.commands, allocationSession)
  }))

  // Pass 1: size each block with a placeholder standing in for any
  // unresolved label, then allocate its real span — which is what resolves
  // the block's own label, if it has one, for pass 2.
  const resolvedLabels = new Map<string, GbaPointer>()
  const allocations: Span[] = []

  for (const { label, expansion } of expandedBlocks) {
    const placeholderSpecs = resolveLabels(expansion.commands, null)
    const sizing = buildCommandSequence(placeholderSpecs, {
      allowedPointerValues: new Set([...expansion.allowedPointerValues, PLACEHOLDER_POINTER])
    })
    if (!sizing.ok) throw new Error(sizing.detail)
    checkBlockTerminates(sizing.commands, label)

    const encodedLength = encodeCommands(sizing.commands).length
    const proposal = allocationSession.propose(encodedLength, 4, describedBy(label, 'New script'))
    if (isRefusal(proposal)) {
      throw new Error(
        `No verified free-space run can hold the ${encodedLength}-byte ${describedBy(label, 'block')}. Largest available is ${proposal.refusal.largestAvailable} bytes.`
      )
    }

    const span = proposal.allocation.span
    allocations.push(span)
    if (label !== undefined) resolvedLabels.set(label, space.toPointer(span.start))
  }

  // Pass 2: every label now resolves to a real address. Rebuild each
  // block for real and patch it in, alongside every text patch idiom
  // expansion collected along the way.
  const allowedPointerValues = new Set(resolvedLabels.values())
  for (const { expansion } of expandedBlocks) {
    for (const value of expansion.allowedPointerValues) allowedPointerValues.add(value)
  }

  const builder = new ChangeSetBuilder(
    rom,
    `Create new script (${request.blocks.length} block${request.blocks.length === 1 ? '' : 's'})`
  )
  for (const { expansion } of expandedBlocks) {
    for (const patch of expansion.resourcePatches) {
      builder.patch(patch.offset, patch.bytes, patch.describedBy)
    }
  }

  const built: { label: string | undefined; span: Span; commands: readonly ScriptCommand[] }[] = []
  expandedBlocks.forEach(({ label, expansion }, index) => {
    const span = allocations[index]
    const finalSpecs = resolveLabels(expansion.commands, resolvedLabels)
    const sequence = buildCommandSequence(finalSpecs, { allowedPointerValues })
    if (!sequence.ok) throw new Error(sequence.detail)

    const encoded = encodeCommands(sequence.commands)
    builder.patch(span.start, encoded, describedBy(label, 'script bytes'))
    built.push({ label, span, commands: sequence.commands })
  })

  // A rewrite also carries every stored reference over to the new address —
  // the whole point of editing in place rather than pasting a new pointer
  // into every event by hand.
  const newPointer = space.toPointer(built[0].span.start)
  const repointedOffsets: RomOffset[] = []
  if (context.repoint !== undefined) {
    const pointerBytes = Uint8Array.of(
      newPointer & 0xff,
      (newPointer >>> 8) & 0xff,
      (newPointer >>> 16) & 0xff,
      (newPointer >>> 24) & 0xff
    )
    for (const match of context.repoint.scan.referrersTo(context.repoint.from).matches) {
      builder.patch(
        match.offset,
        pointerBytes,
        `Repoint 0x${context.repoint.from.toString(16).toUpperCase()} referrer`
      )
      repointedOffsets.push(match.offset)
    }
  }

  const changeSet = builder.build()
  const candidate = applyChangeSet(rom, changeSet)
  const stdScripts = resolveStdScripts(candidate)

  const observed: ScriptBlockRecord[] = []
  for (const { label, span, commands } of built) {
    const pointer = space.toPointer(span.start)
    const graph = walkScriptGraph(candidate, [{ pointer, source: { kind: 'manual' } }], {
      stdScripts
    })
    const block = [...graph.blocks.values()].find((candidate_) => candidate_.offset === span.start)
    if (block === undefined || !commandSequenceMatches(block.commands, commands)) {
      throw new Error(
        `Candidate verification failed while rereading ${describedBy(label, 'the newly written script')}.`
      )
    }
    observed.push(block)
  }

  // Each idiom-authored resource (msgbox text, an applymovement list) is
  // verified independently too — the script bytes matching what was
  // intended proves the pointer round-tripped, not that the resource
  // behind it says what was typed.
  for (const { expansion } of expandedBlocks) {
    for (const patch of expansion.resourcePatches) {
      if (patch.kind === 'text') {
        const textSpan = measureText(candidate, patch.offset)
        if (textSpan === null) {
          throw new Error(`Candidate verification failed: ${patch.describedBy} does not terminate.`)
        }
        // Lossless — the true inverse of encodeGen3Text — so this
        // reproduces the exact {XX} escape text a control code was typed
        // as, unlike the display decoder, which collapses {FA}/{FB}/{FE}
        // into real newlines and would never match intendedText for any
        // line-broken dialogue.
        const decoded = decodeGen3Text(candidate.readBytes(textSpan.start, textSpan.length - 1))
        if (decoded !== patch.intendedText) {
          throw new Error(
            `Candidate verification failed: ${patch.describedBy} reads back as ${JSON.stringify(decoded)}.`
          )
        }
        continue
      }

      if (patch.kind === 'movement') {
        const program = decodeMovementProgram(candidate, patch.offset)
        const values = program.actions.map((action) => action.value)
        const matches =
          program.terminated &&
          values.length === patch.intendedActions.length &&
          values.every((value, index) => value === patch.intendedActions[index])
        if (!matches) {
          throw new Error(
            `Candidate verification failed: ${patch.describedBy} reads back differently than intended.`
          )
        }
        continue
      }

      // patch.kind === 'mart' here — the two `continue`s above narrow the
      // union down to it, so a fourth future kind would fail to compile
      // right here (no field of its own to read) rather than silently
      // falling into this decoder the way an untyped if/else-by-elimination
      // would.
      const list = readMartList(candidate, patch.offset)
      const marts =
        list.terminated &&
        list.items.length === patch.intendedItems.length &&
        list.items.every((value, index) => value === patch.intendedItems[index])
      if (!marts) {
        throw new Error(
          `Candidate verification failed: ${patch.describedBy} reads back differently than intended.`
        )
      }
    }
  }

  // Each repointed reference verified the same way everything else is: read
  // the candidate back and check the stored word is now the new address.
  for (const offset of repointedOffsets) {
    const stored = candidate.readBytes(offset, 4)
    const word =
      (stored[0] | (stored[1] << 8) | (stored[2] << 16) | (stored[3] << 24)) >>> 0
    if (word !== newPointer) {
      throw new Error(
        `Candidate verification failed: the repointed reference at 0x${offset.toString(16)} reads back as 0x${word.toString(16)}.`
      )
    }
  }

  return { changeSet, pointer: newPointer, observed, repointedOffsets }
}
