import type { RomImage, RomOffset } from '@gen3/rom-core'
import type { ControlFlowSemantics } from './control-flow'
import {
  findCommandDefinition,
  type CommandConfidence,
  type ScriptCommandDefinition
} from './definitions'
import { OPERAND_WIDTHS, type ScriptOperand, type SemanticOperandDefinition } from './operands'

/**
 * One decoded command.
 *
 * `operands` carries the resolved definitions rather than referring back to the
 * table, which is what makes re-encoding symmetric even for commands whose
 * payload shape depended on their own values.
 */
export interface ScriptCommand {
  readonly offset: RomOffset
  readonly length: number
  readonly opcode: number
  readonly mnemonic: string
  readonly operands: readonly ScriptOperand[]
  readonly controlFlow: ControlFlowSemantics
  readonly confidence: CommandConfidence
}

export type CommandDecodeFailure =
  /** No definition for this byte. Continuing would be a guess. */
  | 'unknown-opcode'
  /** A variable-shape command whose selector value is not recognised. */
  | 'unknown-variant'
  /** The payload would run past the end of the ROM. */
  | 'out-of-bounds'

export type CommandDecodeResult =
  | { readonly ok: true; readonly command: ScriptCommand }
  | { readonly ok: false; readonly failure: CommandDecodeFailure; readonly detail: string }

function readOperand(rom: RomImage, offset: RomOffset, storage: string): number {
  switch (storage) {
    case 'u8':
      return rom.readU8(offset)
    case 'u16':
      return rom.readU16LE(offset)
    default:
      return rom.readU32LE(offset)
  }
}

function fits(rom: RomImage, offset: RomOffset, length: number): boolean {
  return offset >= 0 && offset + length <= rom.size
}

function readOperands(
  rom: RomImage,
  start: RomOffset,
  definitions: readonly SemanticOperandDefinition[]
): { readonly operands: ScriptOperand[]; readonly end: RomOffset } | null {
  const operands: ScriptOperand[] = []
  let cursor = start

  for (const definition of definitions) {
    const width = OPERAND_WIDTHS[definition.storage]
    if (!fits(rom, cursor, width)) return null

    operands.push({
      key: definition.key,
      storage: definition.storage,
      domain: definition.domain,
      value: readOperand(rom, cursor, definition.storage)
    })
    cursor += width
  }

  return { operands, end: cursor }
}

function resolveVariant(
  rom: RomImage,
  payloadStart: RomOffset,
  definition: ScriptCommandDefinition
): readonly SemanticOperandDefinition[] | null | 'out-of-bounds' {
  const leading = readOperands(rom, payloadStart, definition.operands)
  if (leading === null) return 'out-of-bounds'

  const values: Record<string, number> = {}
  for (const operand of leading.operands) values[operand.key] = operand.value

  return definition.variantOperands!(values)
}

/**
 * Decodes the command at `offset`.
 *
 * Every failure mode returns rather than throws. A script has no length field,
 * so the decoder is always one wrong length away from reading whatever follows
 * the script as if it were more script; refusing to continue is the only safe
 * response to a shape the table does not know.
 */
export function decodeCommand(rom: RomImage, offset: RomOffset): CommandDecodeResult {
  if (!fits(rom, offset, 1)) {
    return {
      ok: false,
      failure: 'out-of-bounds',
      detail: `Offset 0x${offset.toString(16)} is outside the ROM`
    }
  }

  const opcode = rom.readU8(offset)
  const definition = findCommandDefinition(opcode)

  if (definition === undefined) {
    return {
      ok: false,
      failure: 'unknown-opcode',
      detail: `0x${opcode.toString(16).padStart(2, '0')} at 0x${offset.toString(16)} is not a known command`
    }
  }

  const payloadStart = offset + 1
  let operandDefinitions = definition.operands

  if (definition.variantOperands !== undefined) {
    const resolved = resolveVariant(rom, payloadStart, definition)

    if (resolved === 'out-of-bounds') {
      return {
        ok: false,
        failure: 'out-of-bounds',
        detail: `${definition.mnemonic} at 0x${offset.toString(16)} runs past the end of the ROM`
      }
    }

    if (resolved === null) {
      return {
        ok: false,
        failure: 'unknown-variant',
        detail: `${definition.mnemonic} at 0x${offset.toString(16)} uses a shape this profile does not define`
      }
    }

    operandDefinitions = resolved
  }

  const payload = readOperands(rom, payloadStart, operandDefinitions)
  if (payload === null) {
    return {
      ok: false,
      failure: 'out-of-bounds',
      detail: `${definition.mnemonic} at 0x${offset.toString(16)} runs past the end of the ROM`
    }
  }

  return {
    ok: true,
    command: {
      offset,
      length: payload.end - offset,
      opcode,
      mnemonic: definition.mnemonic,
      operands: payload.operands,
      controlFlow: definition.controlFlow,
      confidence: definition.confidence
    }
  }
}

/** Reads an operand by key, or null when this command does not carry it. */
export function operandValue(command: ScriptCommand, key: string): number | null {
  for (const operand of command.operands) {
    if (operand.key === key) return operand.value
  }
  return null
}

/**
 * The ROM offset of one operand's own bytes, for writing.
 *
 * `command.operands` is on-disk order — `encodeCommand` walks it the same
 * way to re-serialise — so an operand's offset is the opcode byte plus the
 * width of every operand before it. Null when this command does not carry
 * that key, the same "reader reports" convention as `operandValue`.
 */
export function operandOffset(command: ScriptCommand, key: string): RomOffset | null {
  let at = command.offset + 1
  for (const operand of command.operands) {
    if (operand.key === key) return at
    at += OPERAND_WIDTHS[operand.storage]
  }
  return null
}
