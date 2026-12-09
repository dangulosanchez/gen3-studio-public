import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { GbaPointer, RomImage, RomOffset } from '@gen3/rom-core'
import {
  findCommandDefinition,
  isPointerDomain,
  operandOffset,
  operandValue,
  OPERAND_WIDTHS,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptCommand,
  type ScriptGraph
} from '@gen3/rom-scripts'

/**
 * Changing one scalar operand inside a decoded script command — a species, a
 * level, a flag id, a variable's value — in place.
 *
 * The first script write after text editing, and the smallest shape that
 * counts as one: same-size, fixed-width, in storage that already exists.
 * `docs/architecture/script-model.md`'s own write-policy table names this
 * exact case — "Scalar edit | `givepokemon` species, level, flag id |
 * Allocates: No" — and declares only `'same-size-codec'`.
 *
 * Scope: raw decoded commands only. An idiom-projected statement (`msgbox`,
 * a flag/compare branch) does not carry a machine-checkable path back to
 * which underlying command and operand a projected argument came from — each
 * idiom matcher's reverse mapping lives only in that matcher's own source.
 * Editing through the idiom layer is real, separate follow-up work; this
 * operates directly on `ScriptCommand`s, which is unambiguous for any
 * command whether or not the projection layer later recognises it as part
 * of an idiom.
 *
 * Validation is bounded to the operand's storage width — the same principle
 * as `record-write.ts`'s externally-supplied `minimum`/`maximum`. Deeper
 * domain-specific bounds (is this actually a valid species id?) would mean
 * this package depending on `rom-tables`, which is exactly the
 * sibling-package composition `script-labels.ts` already does one layer up,
 * in `src/main/rom`, not inside `rom-scripts` itself.
 */

export interface ScriptOperandEditRequest {
  /** The script's entry pointer, the same stored GBA pointer the viewer shows. */
  readonly scriptPointer: GbaPointer
  /** The ROM offset of the command's opcode byte. */
  readonly commandOffset: RomOffset
  readonly operandKey: string
  readonly value: number
}

export interface ScriptOperandEditPlan {
  readonly changeSet: ChangeSet
  /** The command as re-decoded from the candidate, proving the write took. */
  readonly observed: ScriptCommand
}

function findCommand(graph: ScriptGraph, commandOffset: RomOffset): ScriptCommand | null {
  for (const block of graph.blocks.values()) {
    for (const command of block.commands) {
      if (command.offset === commandOffset) return command
    }
  }
  return null
}

function encodeValue(value: number, width: number): Uint8Array {
  const bytes = new Uint8Array(width)
  for (let index = 0; index < width; index += 1) bytes[index] = (value >>> (index * 8)) & 0xff
  return bytes
}

/** Validates, writes, and verifies one operand in one `ChangeSet`. */
export function planScriptOperandEdit(
  rom: RomImage,
  request: ScriptOperandEditRequest
): ScriptOperandEditPlan {
  const stdScripts = resolveStdScripts(rom)
  const graph = walkScriptGraph(
    rom,
    [{ pointer: request.scriptPointer, source: { kind: 'manual' } }],
    { stdScripts }
  )

  const command = findCommand(graph, request.commandOffset)
  if (!command) {
    throw new Error(
      `No command at 0x${request.commandOffset.toString(16).toUpperCase()} in this script.`
    )
  }

  const operand = command.operands.find((entry) => entry.key === request.operandKey)
  if (!operand) {
    throw new Error(`${command.mnemonic} has no operand named "${request.operandKey}".`)
  }
  if (operand.storage === 'pointer' || isPointerDomain(operand.domain)) {
    throw new Error(
      `${command.mnemonic}.${operand.key} is a pointer — retargeting is a different kind of edit, not a scalar one.`
    )
  }

  // A variantOperands command (trainerbattle's battle-type byte, for one)
  // has some operand whose own value selects the command's byte length —
  // editing it in place without resizing anything would silently corrupt
  // every command after it. Checked exactly, not with a blanket ban on the
  // whole leading operand set: trainer/localId edits stay unaffected, and a
  // type change that happens to resolve to the same shape (e.g. Single →
  // Rematch, both two pointers) is a genuinely safe, ordinary edit.
  const definition = findCommandDefinition(command.opcode)
  if (definition?.variantOperands !== undefined) {
    const isLeadingOperand = definition.operands.some((entry) => entry.key === operand.key)
    if (isLeadingOperand) {
      const currentLeading: Record<string, number> = {}
      for (const entry of definition.operands) {
        const value = operandValue(command, entry.key)
        if (value === null) {
          throw new Error(`Could not read ${command.mnemonic}.${entry.key} to check its shape.`)
        }
        currentLeading[entry.key] = value
      }
      const candidateLeading = { ...currentLeading, [operand.key]: request.value }

      const currentShape = definition.variantOperands(currentLeading)
      const candidateShape = definition.variantOperands(candidateLeading)
      const sameShape =
        currentShape !== null &&
        candidateShape !== null &&
        currentShape.length === candidateShape.length &&
        currentShape.every(
          (entry, i) =>
            entry.key === candidateShape[i].key && entry.storage === candidateShape[i].storage
        )

      if (!sameShape) {
        throw new Error(
          `${command.mnemonic}.${operand.key} selects ${command.mnemonic}'s own shape — changing it here would change its byte length and corrupt everything after it. This needs real resize support, not a scalar edit.`
        )
      }
    }
  }

  const width = OPERAND_WIDTHS[operand.storage]
  const maximum = 2 ** (width * 8) - 1
  if (!Number.isInteger(request.value) || request.value < 0 || request.value > maximum) {
    throw new Error(`${command.mnemonic}.${operand.key} must be between 0 and ${maximum}.`)
  }

  const offset = operandOffset(command, request.operandKey)
  if (offset === null) {
    // Unreachable given the operand was just found on this same command, but
    // a reader reports rather than asserts.
    throw new Error(`Could not compute a byte offset for ${command.mnemonic}.${operand.key}.`)
  }

  if (operand.value === request.value) {
    throw new Error(`${command.mnemonic}.${operand.key} already reads ${request.value}.`)
  }

  const builder = new ChangeSetBuilder(
    rom,
    `Set ${command.mnemonic}.${operand.key} to ${request.value} at 0x${command.offset.toString(16).toUpperCase()}`
  )
  builder.patch(offset, encodeValue(request.value, width), `${command.mnemonic}.${operand.key}`)
  const changeSet = builder.build()
  const candidate = applyChangeSet(rom, changeSet)

  const candidateGraph = walkScriptGraph(
    candidate,
    [{ pointer: request.scriptPointer, source: { kind: 'manual' } }],
    { stdScripts: resolveStdScripts(candidate) }
  )
  const observed = findCommand(candidateGraph, request.commandOffset)
  if (!observed || operandValue(observed, request.operandKey) !== request.value) {
    throw new Error(
      `Candidate verification failed while rereading ${command.mnemonic}.${operand.key}.`
    )
  }

  return { changeSet, observed }
}
