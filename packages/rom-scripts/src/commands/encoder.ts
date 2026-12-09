import type { ScriptCommand } from './decoder'
import { OPERAND_WIDTHS, type ScriptOperand } from './operands'

export class ScriptOperandRangeError extends RangeError {
  constructor(mnemonic: string, operand: ScriptOperand) {
    super(
      `${mnemonic}.${operand.key} cannot hold 0x${(operand.value >>> 0).toString(16)} in ${OPERAND_WIDTHS[operand.storage]} byte(s)`
    )
    this.name = 'ScriptOperandRangeError'
  }
}

export function encodedCommandLength(command: ScriptCommand): number {
  let total = 1
  for (const operand of command.operands) total += OPERAND_WIDTHS[operand.storage]
  return total
}

/**
 * Re-encodes a decoded command.
 *
 * Symmetry with the decoder is structural rather than a second implementation:
 * the command carries the operand definitions it was decoded with, so a
 * variable-shape command re-encodes with exactly the shape it was read with.
 * There is no second table for the two to disagree about.
 */
export function encodeCommand(command: ScriptCommand): Uint8Array {
  const out = new Uint8Array(encodedCommandLength(command))
  out[0] = command.opcode & 0xff

  let cursor = 1
  for (const operand of command.operands) {
    const width = OPERAND_WIDTHS[operand.storage]
    const value = operand.value >>> 0

    // Throw rather than truncate. A silently masked operand still round trips
    // in length, so the structural oracle would pass while the bytes changed.
    if (width < 4 && value >= 2 ** (width * 8)) {
      throw new ScriptOperandRangeError(command.mnemonic, operand)
    }

    for (let byte = 0; byte < width; byte += 1) {
      out[cursor + byte] = (value >>> (byte * 8)) & 0xff
    }

    cursor += width
  }

  return out
}

/** Re-encodes a run of commands into one contiguous buffer. */
export function encodeCommands(commands: readonly ScriptCommand[]): Uint8Array {
  let total = 0
  for (const command of commands) total += encodedCommandLength(command)

  const out = new Uint8Array(total)
  let cursor = 0

  for (const command of commands) {
    const encoded = encodeCommand(command)
    out.set(encoded, cursor)
    cursor += encoded.length
  }

  return out
}
