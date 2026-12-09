import { GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import { AllocationSession, isRefusal } from '@gen3/rom-alloc'
import {
  decodeGen3Text,
  encodeGen3Text,
  Gen3TextError,
  layoutGen3Text,
  MESSAGE_BOX_LINE_COUNT,
  MESSAGE_BOX_WIDTH_PX
} from '@gen3/rom-text'
import {
  encodeMartList,
  encodeMovementProgram,
  isMsgboxStdScript,
  movementActionName,
  resolveMovementActionToken,
  stdScriptName,
  STD_SCRIPT_COUNT,
  synthesiseCompareBranchCommands,
  synthesiseFlagBranchCommands,
  synthesiseGiveDecorationCommands,
  synthesiseGiveItemCommands,
  synthesiseMsgboxCommands,
  trainerBattleOperands,
  TRAINER_BATTLE_LEADING,
  TrainerBattleType,
  type CompareBranchMnemonic,
  type FlagBranchMnemonic,
  type ScriptCommandSpec as RomScriptCommandSpec
} from '@gen3/rom-scripts'
import type { ScriptCommandSpec } from '@gen3/contracts'
import { TEXT_ALIGNMENT } from './script-text-edit'

/** Movement programs are byte-aligned too — every action is exactly one
 *  byte with no operands (`movement-program.ts`). Same value as
 *  `TEXT_ALIGNMENT`, kept separate: the two alignments are only
 *  coincidentally equal, not the same concept. */
const MOVEMENT_ALIGNMENT = 1

/** A mart list is a flat run of little-endian `u16` item ids (`mart-list.ts`). */
const MART_ALIGNMENT = 2

/**
 * The reverse of `recogniseIdioms` — a friendly idiom, typed as arguments,
 * becomes the exact raw commands it expands to, allocating whatever new
 * resource it needs along the way (`msgbox`'s text, `applymovement`'s
 * movement list).
 *
 * `giveitem`/`finditem`/`givedecoration` are pure data transforms — no ROM
 * access, no allocation, `synthesiseGiveItemCommands`/
 * `synthesiseGiveDecorationCommands` already do the whole job
 * (`@gen3/rom-scripts`). `msgbox` and `applymovement` are the cases that
 * need this file to exist at all: each one's pointer has to come from
 * somewhere, so this allocates it here, from the *same* `AllocationSession`
 * the caller will also use for the script's own bytes — one session, so
 * multiple proposals in one planning call can't collide.
 *
 * What this does not do: validate that a hand-typed pointer is legitimate.
 * `buildCommand` (`packages/rom-scripts`) still refuses every pointer-domain
 * operand it sees unless the exact value is on its `allowedPointerValues`
 * allowlist — this function's whole job is producing that allowlist by
 * construction (a pointer *this session just allocated*), never by trusting
 * anything the caller typed.
 */

interface IdiomResourcePatchBase {
  readonly offset: RomOffset
  readonly bytes: Uint8Array
  readonly describedBy: string
}

/** A resource this expansion had to create: new dialogue text, or a new movement list. */
export interface IdiomTextPatch extends IdiomResourcePatchBase {
  readonly kind: 'text'
  /** What the caller should read back at `offset`, for independent verification. */
  readonly intendedText: string
}

export interface IdiomMovementPatch extends IdiomResourcePatchBase {
  readonly kind: 'movement'
  /** Resolved action values, terminator excluded — the idiom always synthesizes it. */
  readonly intendedActions: readonly number[]
}

export interface IdiomMartPatch extends IdiomResourcePatchBase {
  readonly kind: 'mart'
  /** Item ids in order, terminator excluded — the idiom always synthesizes it. */
  readonly intendedItems: readonly number[]
}

export type IdiomResourcePatch = IdiomTextPatch | IdiomMovementPatch | IdiomMartPatch

export interface IdiomExpansion {
  /** Fully expanded: raw mnemonics only, ready for `buildCommandSequence`. */
  readonly commands: readonly RomScriptCommandSpec[]
  /** Pointer values this expansion allocated and vouches for. */
  readonly allowedPointerValues: ReadonlySet<number>
  readonly resourcePatches: readonly IdiomResourcePatch[]
}

function msgboxTypeNames(): string {
  const names: string[] = []
  for (let index = 0; index < STD_SCRIPT_COUNT; index += 1) {
    if (isMsgboxStdScript(index)) names.push(`${index} (${stdScriptName(index)})`)
  }
  return names.join(', ')
}

const FLAG_BRANCH_MNEMONICS: ReadonlySet<string> = new Set([
  'goto_if_set',
  'goto_if_unset',
  'call_if_set',
  'call_if_unset'
])
const COMPARE_BRANCH_RE = /^(?:goto|call)_if_(?:lt|eq|gt|le|ge|ne)$/u

/**
 * The five common battle shapes this app can author, mirroring the real
 * pret convenience macros (`trainerbattle_single`, `trainerbattle_double`,
 * ...) rather than exposing all 13 raw battle-type values numerically. The
 * four `_CONTINUE_SCRIPT*` types (need both multiple text *and* a
 * `labelRef`-style script continuation) and the Battle-Frontier-flavor
 * types (Pyramid/SetTrainerA/SetTrainerB/Hill) are deliberately not here —
 * real, separate follow-up work, not an oversight. The raw `trainerbattle`
 * mnemonic itself still works for those, once `buildCommand` has an
 * already-vouched-for pointer for every trailing operand.
 */
const TRAINER_BATTLE_IDIOM_TYPES: ReadonlyMap<string, TrainerBattleType> = new Map([
  ['trainerbattle_single', TrainerBattleType.Single],
  ['trainerbattle_no_intro', TrainerBattleType.SingleNoIntroText],
  ['trainerbattle_double', TrainerBattleType.Double],
  ['trainerbattle_rematch', TrainerBattleType.Rematch],
  ['trainerbattle_rematch_double', TrainerBattleType.RematchDouble]
])

/**
 * `message`/`braillemessage`/`messageautoscroll`/`loadhelp`/
 * `messageinstant`/`pokenavcall` — every one of them is exactly a single
 * `ptr('text', 'text')` operand and nothing else, the simplest idiom shape
 * in this file. `bufferstring` (a leading `stringVarId` operand before its
 * text pointer) is deliberately not here — a real, separate follow-up.
 */
const TEXT_PTR_IDIOM_MNEMONICS: ReadonlySet<string> = new Set([
  'message',
  'braillemessage',
  'messageautoscroll',
  'loadhelp',
  'messageinstant',
  'pokenavcall'
])

/** `pokemart`/`pokemartdecoration`/`pokemartdecoration2` — each just a `ptr('products', 'mart')` operand. */
const SHOP_MART_MNEMONICS: ReadonlySet<string> = new Set([
  'pokemart',
  'pokemartdecoration',
  'pokemartdecoration2'
])

/**
 * Allocates real free space for `text`, writes it, and returns both the
 * pointer this expansion vouches for and the patch that verifies it later —
 * the allocate/encode/decode-back logic `msgbox`'s own branch below also
 * has inline (kept inline there rather than refactored onto this helper, to
 * avoid touching tested, working code for no user-facing benefit — the two
 * are mirrors of each other and should stay in sync if either changes).
 */
function allocateAndPatchText(
  allocationSession: AllocationSession,
  space: GbaAddressSpace,
  text: string,
  describedBy: string
): { readonly pointer: number; readonly patch: IdiomTextPatch } {
  let encoded: Uint8Array
  try {
    encoded = encodeGen3Text(text, { terminate: true })
  } catch (error) {
    const detail = error instanceof Gen3TextError ? error.message : String(error)
    throw new Error(`${describedBy}: ${detail}`)
  }

  const proposal = allocationSession.propose(encoded.length, TEXT_ALIGNMENT, describedBy)
  if (isRefusal(proposal)) {
    throw new Error(
      `${describedBy}: no verified free-space run can hold this ${encoded.length}-byte text. Largest available is ${proposal.refusal.largestAvailable} bytes.`
    )
  }
  const allocation = proposal.allocation.span
  const pointer = space.toPointer(allocation.start)

  return {
    pointer,
    patch: {
      kind: 'text',
      offset: allocation.start,
      bytes: encoded,
      // Mirrors msgbox's own branch below — keep the two in sync.
      intendedText: decodeGen3Text(encoded.subarray(0, encoded.length - 1)),
      describedBy
    }
  }
}

/**
 * Every one of the five real pret convenience macros hardcodes this for its
 * `localId` operand (`asm/macros/event.inc`) — none of them take a local id
 * as an argument at all, letting the trainer-battle system's own sight-based
 * detection find the trainer instead of naming a specific map object. This
 * app's idioms mirror that: no `localId` argument either, this constant
 * filled in for them.
 */
const LOCALID_NONE = 0

/**
 * Why a message will not render correctly, or null if it will.
 *
 * Two independent failures, both invisible until the game draws the box:
 * a line wider than the window is clipped mid-word, and a page with more
 * lines than the window holds draws them off the bottom. The second is the
 * easier one to author by accident, because `{FE}` reads like "new line"
 * and there are only ever two.
 */
function describeMessageBoxOverflow(encoded: Uint8Array): string | null {
  const pages = layoutGen3Text(encoded)
  for (const [pageIndex, page] of pages.entries()) {
    const where = pages.length > 1 ? ` on page ${pageIndex + 1}` : ''
    for (const [lineIndex, line] of page.lines.entries()) {
      if (!line.overflowsBox) continue
      return (
        `line ${lineIndex + 1}${where} is ${line.pixelWidth}px wide and the message box is ` +
        `${MESSAGE_BOX_WIDTH_PX}px — ${line.pixelWidth - MESSAGE_BOX_WIDTH_PX}px over. ` +
        `Shorten it or break it earlier: "${line.text}"`
      )
    }
    if (page.tooManyLines) {
      return (
        `page ${pageIndex + 1} has ${page.lines.length} lines and the message box shows ` +
        `${MESSAGE_BOX_LINE_COUNT}. {FE} starts a new line; the third line onward needs {FA}, ` +
        `which scrolls, or {FB}, which clears the box first.`
      )
    }
  }
  return null
}

export function expandIdiomCommands(
  rom: RomImage,
  specs: readonly ScriptCommandSpec[],
  allocationSession: AllocationSession
): IdiomExpansion {
  const space = new GbaAddressSpace(rom.size)
  const commands: RomScriptCommandSpec[] = []
  const allowedPointerValues = new Set<number>()
  const resourcePatches: IdiomResourcePatch[] = []

  specs.forEach((spec, index) => {
    // `sourceLine` is the physical line the author actually sees in their
    // textarea (set by `parseCommandLines`/`parseScriptBlocks`, blank/comment
    // lines and `#dynamic` included); `index` is only this spec's position in
    // the already-filtered list this function receives. Falling back to the
    // index keeps a hand-built spec (an example, a test fixture) working
    // without one, but every real authored script gets the number that
    // actually matches what's on screen.
    const line = spec.sourceLine ?? index + 1

    if (spec.mnemonic === 'msgbox') {
      if (spec.text === undefined) {
        throw new Error(`Line ${line}: msgbox needs dialogue text.`)
      }
      if (spec.operands.length !== 1) {
        throw new Error(
          `Line ${line}: msgbox takes one operand, its type — got ${spec.operands.length}.`
        )
      }
      const type = spec.operands[0]
      if (!isMsgboxStdScript(type)) {
        throw new Error(
          `Line ${line}: ${type} is not a message-box type. Valid types: ${msgboxTypeNames()}.`
        )
      }

      let encoded: Uint8Array
      try {
        encoded = encodeGen3Text(spec.text, { terminate: true })
      } catch (error) {
        const detail = error instanceof Gen3TextError ? error.message : String(error)
        throw new Error(`Line ${line}: ${detail}`)
      }

      // Will it fit in the window it is about to be drawn in?
      //
      // Encoding proves the characters exist; it says nothing about the box.
      // The Gen III font is variable-width, so "how many characters fit" has no
      // answer -- twenty-six `i`s and twenty-six `W`s are not the same line. The
      // only honest check is to lay the encoded bytes out with the real widths,
      // which `layoutGen3Text` already does for the dialogue preview.
      //
      // Refused rather than wrapped. Where a line breaks is an authoring
      // decision -- a name, a beat, a joke's timing -- and silently moving a
      // word changes the writing. The refusal names the line and how far over
      // it is, so the fix is one edit.
      const overflow = describeMessageBoxOverflow(encoded)
      if (overflow !== null) throw new Error(`Line ${line}: ${overflow}`)

      const proposal = allocationSession.propose(
        encoded.length,
        TEXT_ALIGNMENT,
        `msgbox text (line ${line})`
      )
      if (isRefusal(proposal)) {
        throw new Error(
          `Line ${line}: no verified free-space run can hold this ${encoded.length}-byte text. Largest available is ${proposal.refusal.largestAvailable} bytes.`
        )
      }
      const allocation = proposal.allocation.span
      const pointer = space.toPointer(allocation.start)

      allowedPointerValues.add(pointer)
      resourcePatches.push({
        kind: 'text',
        offset: allocation.start,
        bytes: encoded,
        // Decoded back from the bytes just encoded, not `spec.text` itself:
        // a shorthand like `[.]` types as three plain characters but encodes
        // to the same byte the real `…` character does, so what a later
        // decode reads back is `…`, never `[.]` — comparing against the raw
        // typed string here would fail verification for every message that
        // uses the shorthand.
        intendedText: decodeGen3Text(encoded.subarray(0, encoded.length - 1)),
        describedBy: `msgbox text (line ${line})`
      })
      commands.push(...synthesiseMsgboxCommands(pointer, type))
      return
    }

    if (spec.mnemonic === 'applymovement') {
      if (spec.movements === undefined) {
        throw new Error(`Line ${line}: applymovement needs a movement list.`)
      }
      if (spec.operands.length !== 1) {
        throw new Error(
          `Line ${line}: applymovement takes one operand, the object — got ${spec.operands.length}.`
        )
      }
      if (spec.movements.length === 0) {
        throw new Error(`Line ${line}: applymovement needs at least one movement action.`)
      }

      const actions: number[] = []
      for (const token of spec.movements) {
        if (token === 'step_end') {
          throw new Error(
            `Line ${line}: step_end is implicit — applymovement always ends the list for you, so don't type it.`
          )
        }
        const value = resolveMovementActionToken(token)
        if (value === null) {
          throw new Error(`Line ${line}: "${token}" is not a recognized movement action.`)
        }
        actions.push(value)
      }

      const encodedMovements = encodeMovementProgram({
        offset: 0,
        length: actions.length + 1,
        actions: actions.map((value) => ({ value, name: movementActionName(value) })),
        terminated: true
      })

      const movementProposal = allocationSession.propose(
        encodedMovements.length,
        MOVEMENT_ALIGNMENT,
        `applymovement list (line ${line})`
      )
      if (isRefusal(movementProposal)) {
        throw new Error(
          `Line ${line}: no verified free-space run can hold this ${encodedMovements.length}-byte movement list. Largest available is ${movementProposal.refusal.largestAvailable} bytes.`
        )
      }
      const movementAllocation = movementProposal.allocation.span
      const movementPointer = space.toPointer(movementAllocation.start)

      allowedPointerValues.add(movementPointer)
      resourcePatches.push({
        kind: 'movement',
        offset: movementAllocation.start,
        bytes: encodedMovements,
        intendedActions: actions,
        describedBy: `applymovement list (line ${line})`
      })
      commands.push({
        mnemonic: 'applymovement',
        operands: [spec.operands[0], movementPointer]
      })
      return
    }

    if (spec.movements !== undefined) {
      throw new Error(`Line ${line}: movements is only meaningful for applymovement.`)
    }

    if (TEXT_PTR_IDIOM_MNEMONICS.has(spec.mnemonic)) {
      if (spec.text === undefined) {
        throw new Error(`Line ${line}: ${spec.mnemonic} needs text.`)
      }
      if (spec.operands.length !== 0) {
        throw new Error(
          `Line ${line}: ${spec.mnemonic} takes no operands besides its text — got ${spec.operands.length}.`
        )
      }
      const { pointer, patch } = allocateAndPatchText(
        allocationSession,
        space,
        spec.text,
        `${spec.mnemonic} text (line ${line})`
      )
      allowedPointerValues.add(pointer)
      resourcePatches.push(patch)
      commands.push({ mnemonic: spec.mnemonic, operands: [pointer] })
      return
    }
    if (spec.text !== undefined) {
      throw new Error(
        `Line ${line}: text is only meaningful for msgbox or a text-pointer idiom (message/braillemessage/messageautoscroll/loadhelp/messageinstant/pokenavcall).`
      )
    }

    if (SHOP_MART_MNEMONICS.has(spec.mnemonic)) {
      if (spec.martItems === undefined) {
        throw new Error(`Line ${line}: ${spec.mnemonic} needs a bracketed list of item ids.`)
      }
      if (spec.operands.length !== 0) {
        throw new Error(
          `Line ${line}: ${spec.mnemonic} takes no operands besides its item list — got ${spec.operands.length}.`
        )
      }
      if (spec.martItems.length === 0) {
        throw new Error(`Line ${line}: ${spec.mnemonic} needs at least one item.`)
      }

      const encoded = encodeMartList({
        offset: 0,
        length: 0,
        items: spec.martItems,
        terminated: true
      })
      const describedBy = `${spec.mnemonic} list (line ${line})`
      const proposal = allocationSession.propose(encoded.length, MART_ALIGNMENT, describedBy)
      if (isRefusal(proposal)) {
        throw new Error(
          `Line ${line}: no verified free-space run can hold this ${encoded.length}-byte item list. Largest available is ${proposal.refusal.largestAvailable} bytes.`
        )
      }
      const allocation = proposal.allocation.span
      const pointer = space.toPointer(allocation.start)

      allowedPointerValues.add(pointer)
      resourcePatches.push({
        kind: 'mart',
        offset: allocation.start,
        bytes: encoded,
        intendedItems: spec.martItems,
        describedBy
      })
      commands.push({ mnemonic: spec.mnemonic, operands: [pointer] })
      return
    }
    if (spec.martItems !== undefined) {
      throw new Error(
        `Line ${line}: martItems is only meaningful for pokemart/pokemartdecoration/pokemartdecoration2.`
      )
    }

    const trainerBattleType = TRAINER_BATTLE_IDIOM_TYPES.get(spec.mnemonic)
    if (trainerBattleType !== undefined) {
      if (spec.operands.length !== 1) {
        throw new Error(
          `Line ${line}: ${spec.mnemonic} takes one operand, the trainer — got ${spec.operands.length}.`
        )
      }
      // Safe non-null: every value in TRAINER_BATTLE_IDIOM_TYPES is a real,
      // hardcoded TrainerBattleType member, so this can never resolve to an
      // unrecognized shape the way a hand-typed raw type value could.
      const trailing = trainerBattleOperands({ type: trainerBattleType, trainer: 0, localId: 0 })!
      const textDefinitions = trailing.slice(TRAINER_BATTLE_LEADING.length)
      if (spec.texts === undefined || spec.texts.length !== textDefinitions.length) {
        throw new Error(
          `Line ${line}: ${spec.mnemonic} needs ${textDefinitions.length} line(s) of dialogue text — got ${spec.texts?.length ?? 0}.`
        )
      }

      const pointers: number[] = []
      textDefinitions.forEach((definition, textIndex) => {
        let encoded: Uint8Array
        try {
          encoded = encodeGen3Text(spec.texts![textIndex], { terminate: true })
        } catch (error) {
          const detail = error instanceof Gen3TextError ? error.message : String(error)
          throw new Error(`Line ${line}, ${definition.key}: ${detail}`)
        }

        const proposal = allocationSession.propose(
          encoded.length,
          TEXT_ALIGNMENT,
          `${spec.mnemonic} ${definition.key} (line ${line})`
        )
        if (isRefusal(proposal)) {
          throw new Error(
            `Line ${line}, ${definition.key}: no verified free-space run can hold this ${encoded.length}-byte text. Largest available is ${proposal.refusal.largestAvailable} bytes.`
          )
        }
        const allocation = proposal.allocation.span
        const pointer = space.toPointer(allocation.start)

        allowedPointerValues.add(pointer)
        resourcePatches.push({
          kind: 'text',
          offset: allocation.start,
          bytes: encoded,
          intendedText: decodeGen3Text(encoded.subarray(0, encoded.length - 1)),
          describedBy: `${spec.mnemonic} ${definition.key} (line ${line})`
        })
        pointers.push(pointer)
      })

      commands.push({
        mnemonic: 'trainerbattle',
        operands: [trainerBattleType, spec.operands[0], LOCALID_NONE, ...pointers]
      })
      return
    }
    if (spec.texts !== undefined) {
      throw new Error(`Line ${line}: texts is only meaningful for a trainerbattle idiom.`)
    }

    if (spec.mnemonic === 'giveitem' || spec.mnemonic === 'finditem') {
      if (spec.operands.length !== 2) {
        throw new Error(
          `Line ${line}: ${spec.mnemonic} takes two operands, item and amount — got ${spec.operands.length}.`
        )
      }
      commands.push(
        ...synthesiseGiveItemCommands(spec.mnemonic, spec.operands[0], spec.operands[1])
      )
      return
    }

    if (spec.mnemonic === 'givedecoration') {
      if (spec.operands.length !== 1) {
        throw new Error(
          `Line ${line}: givedecoration takes one operand, the decoration — got ${spec.operands.length}.`
        )
      }
      commands.push(...synthesiseGiveDecorationCommands(spec.operands[0]))
      return
    }

    if (FLAG_BRANCH_MNEMONICS.has(spec.mnemonic)) {
      if (spec.labelRef === undefined) {
        throw new Error(`Line ${line}: ${spec.mnemonic} needs a destination label.`)
      }
      // `spec.operands` always carries one more slot than the idiom's real
      // arguments: a trailing placeholder at the label position, the same
      // convention `goto`/`call`/`goto_if`/`call_if` already use, produced
      // by `command-rows.ts`'s single generic label parser rather than
      // anything specific to this idiom.
      if (spec.operands.length !== 2) {
        throw new Error(
          `Line ${line}: ${spec.mnemonic} takes one operand, the flag — got ${spec.operands.length - 1}.`
        )
      }
      const synthesised = synthesiseFlagBranchCommands(
        spec.mnemonic as FlagBranchMnemonic,
        spec.operands[0],
        0
      )
      const branch = synthesised[synthesised.length - 1]
      commands.push(synthesised[0], { ...branch, labelRef: spec.labelRef })
      return
    }

    if (COMPARE_BRANCH_RE.test(spec.mnemonic)) {
      if (spec.labelRef === undefined) {
        throw new Error(`Line ${line}: ${spec.mnemonic} needs a destination label.`)
      }
      // Same trailing-placeholder convention as the flag branch above.
      if (spec.operands.length !== 3) {
        throw new Error(
          `Line ${line}: ${spec.mnemonic} takes two operands, the variable and the comparison value — got ${spec.operands.length - 1}.`
        )
      }
      const synthesised = synthesiseCompareBranchCommands(
        spec.mnemonic as CompareBranchMnemonic,
        spec.operands[0],
        spec.operands[1],
        0
      )
      const branch = synthesised[synthesised.length - 1]
      commands.push(synthesised[0], { ...branch, labelRef: spec.labelRef })
      return
    }

    // `labelRef` is opaque here — this file never resolves a block label,
    // only carries it through for whichever caller does (script-create.ts,
    // once every block in the request has a real address).
    commands.push({ mnemonic: spec.mnemonic, operands: spec.operands, labelRef: spec.labelRef })
  })

  return { commands, allowedPointerValues, resourcePatches }
}
