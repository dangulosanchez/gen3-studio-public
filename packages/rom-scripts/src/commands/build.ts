import type { ScriptCommand } from './decoder'
import { allCommandDefinitions, type ScriptCommandDefinition } from './definitions'
import { isPointerDomain, OPERAND_WIDTHS } from './operands'

/**
 * The other direction from `decodeCommand`: a person's typed input becomes a
 * real `ScriptCommand`, ready for `encodeCommand`/`encodeCommands`.
 *
 * Positional, not named — `operands` are given in `definition.operands`'
 * declaration order, the same order `formatScript` already prints them in, so
 * what a person reads and what they type back are the same shape. There is no
 * mnemonic-based lookup anywhere else in this package; this is where it lives.
 *
 * Deliberately narrower than every command this ROM contains. A pointer-domain
 * operand (`text`, `script`, `movement`, `mart`, `native`, a raw or RAM
 * pointer) is a GBA address with no picker here yet — the same boundary
 * `script-operand-edit.ts` already refuses at, for the same reason: a
 * hand-typed pointer is a guess, not an edit. Real, separate follow-up work.
 *
 * A `variantOperands` command's shape depends on its own values
 * (`trainerbattle`'s battle-type byte selects how many pointers follow) —
 * handled by resolving the real shape first, the mirror of what
 * `resolveVariant` already does on decode: read only `definition.operands`
 * (the leading, always-present fields) from `spec.operands`, call
 * `definition.variantOperands` with those values, and use the *resolved*
 * operand list for everything after, rather than duplicating any shape logic
 * here.
 */

export interface ScriptCommandSpec {
  readonly mnemonic: string
  /** Positional, in `definition.operands`' declaration order. */
  readonly operands: readonly number[]
  /**
   * A block label this command's destination refers to, for
   * `goto`/`call`/`goto_if`/`call_if` authored across multiple blocks in
   * one script — inert here. `buildCommand` never reads it; label
   * resolution happens entirely upstream, in whichever caller knows every
   * block's real address, before a spec with a real operand value ever
   * reaches this function. Present only so the type can travel through
   * `expandIdiomCommands` unresolved and come back out the other side.
   */
  readonly labelRef?: string
}

export type CommandBuildFailure =
  'unknown-mnemonic' | 'unknown-variant' | 'pointer-operand-unsupported' | 'wrong-operand-count'

export type CommandBuildResult =
  | { readonly ok: true; readonly command: ScriptCommand }
  | { readonly ok: false; readonly failure: CommandBuildFailure; readonly detail: string }

/**
 * A narrow, value-level escape from the pointer refusal below — not a
 * blanket toggle. A caller that has *itself* just allocated a pointer (the
 * idiom layer, authoring a `msgbox`'s text) can vouch for that exact value;
 * a hand-typed pointer anywhere else is still refused even when this option
 * is present, because only listed values are trusted, not the operand's
 * domain in general.
 */
export interface CommandBuildOptions {
  readonly allowedPointerValues?: ReadonlySet<number>
}

let byMnemonic: ReadonlyMap<string, ScriptCommandDefinition> | null = null

function definitionFor(mnemonic: string): ScriptCommandDefinition | undefined {
  byMnemonic ??= new Map(
    allCommandDefinitions().map((definition) => [definition.mnemonic, definition])
  )
  return byMnemonic.get(mnemonic)
}

export function buildCommand(
  spec: ScriptCommandSpec,
  options: CommandBuildOptions = {}
): CommandBuildResult {
  const definition = definitionFor(spec.mnemonic)
  if (definition === undefined) {
    return {
      ok: false,
      failure: 'unknown-mnemonic',
      detail: `"${spec.mnemonic}" is not a known script command.`
    }
  }

  let operandDefinitions = definition.operands

  if (definition.variantOperands !== undefined) {
    if (spec.operands.length < definition.operands.length) {
      return {
        ok: false,
        failure: 'wrong-operand-count',
        detail: `${spec.mnemonic}'s shape depends on its own operand values — needs at least ${definition.operands.length} operand(s) to tell, got ${spec.operands.length}.`
      }
    }
    const leading: Record<string, number> = {}
    definition.operands.forEach((operand, index) => {
      leading[operand.key] = spec.operands[index]
    })
    const resolved = definition.variantOperands(leading)
    if (resolved === null) {
      return {
        ok: false,
        failure: 'unknown-variant',
        detail: `${spec.mnemonic} uses a shape this profile does not define.`
      }
    }
    operandDefinitions = resolved
  }

  const pointerOperand = operandDefinitions.find(
    (operand, index) =>
      isPointerDomain(operand.domain) && !options.allowedPointerValues?.has(spec.operands[index])
  )
  if (pointerOperand !== undefined) {
    return {
      ok: false,
      failure: 'pointer-operand-unsupported',
      detail: `${spec.mnemonic}.${pointerOperand.key} is a pointer — not supported here yet.`
    }
  }

  if (spec.operands.length !== operandDefinitions.length) {
    return {
      ok: false,
      failure: 'wrong-operand-count',
      detail: `${spec.mnemonic} takes ${operandDefinitions.length} operand(s), got ${spec.operands.length}.`
    }
  }

  const operands = operandDefinitions.map((operand, index) => ({
    key: operand.key,
    storage: operand.storage,
    domain: operand.domain,
    value: spec.operands[index]
  }))

  return {
    ok: true,
    command: {
      offset: 0,
      length: 1 + operands.reduce((total, operand) => total + OPERAND_WIDTHS[operand.storage], 0),
      opcode: definition.opcode,
      mnemonic: definition.mnemonic,
      operands,
      controlFlow: definition.controlFlow,
      confidence: definition.confidence
    }
  }
}

export type CommandSequenceResult =
  | { readonly ok: true; readonly commands: readonly ScriptCommand[] }
  | { readonly ok: false; readonly detail: string }

/**
 * Builds a whole ordered list, with the one rule that only makes sense
 * across a list rather than one command: a command whose
 * `controlFlow.continues` is `false` can only be the *last* line.
 *
 * Found against the real corpus, not reasoned out in advance — it's the
 * exact condition `cfg/walker.ts`'s `buildBlocks()` uses to stop decoding a
 * block. A `return`/`end`/`gotostd` anywhere earlier doesn't just reorder
 * text, it moves where the walker stops, orphaning whatever comes after.
 * Shared by every caller that rewrites or writes a whole command sequence,
 * so this invariant is enforced in exactly one place.
 */
export function buildCommandSequence(
  specs: readonly ScriptCommandSpec[],
  options: CommandBuildOptions = {}
): CommandSequenceResult {
  const commands: ScriptCommand[] = []
  for (const [index, spec] of specs.entries()) {
    const result = buildCommand(spec, options)
    if (!result.ok) return { ok: false, detail: `Line ${index + 1}: ${result.detail}` }
    commands.push(result.command)
  }

  const earlyStop = commands.findIndex(
    (command, index) => index < commands.length - 1 && !command.controlFlow.continues
  )
  if (earlyStop !== -1) {
    const command = commands[earlyStop]
    return {
      ok: false,
      detail: `Line ${earlyStop + 1}: ${command.mnemonic} does not continue to the next command — it can only be the last line, or the block would end there and orphan the rest.`
    }
  }

  return { ok: true, commands }
}

/**
 * Whether a re-decoded command sequence matches what was intended — mnemonic
 * and every operand value, in order. Shared by every write that verifies its
 * candidate by re-walking and comparing, rather than trusting the encode.
 */
export function commandSequenceMatches(
  observed: readonly ScriptCommand[],
  intended: readonly ScriptCommand[]
): boolean {
  return (
    observed.length === intended.length &&
    observed.every(
      (command, index) =>
        command.mnemonic === intended[index].mnemonic &&
        command.operands.every(
          (operand, opIndex) => operand.value === intended[index].operands[opIndex].value
        )
    )
  )
}
