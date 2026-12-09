import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { decodeGen3Text } from '@gen3/rom-text'
import {
  isPointerDomain,
  operandOffset,
  operandValue,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptCommand,
  type ScriptGraph
} from '@gen3/rom-scripts'
import { decodesAsScript } from './event-script-edit'
import { decodesAsText, measureText } from './script-text-edit'

/**
 * Pointing an existing `msgbox`/text command, or an existing `goto`/`call`,
 * at a *different* address that already exists — never the content at
 * either end, only which address one operand names.
 *
 * `docs/architecture/script-model.md`'s write-policy table names both cases
 * — "Data retarget" and "Control-flow retarget" — and marks both
 * "Allocates: No": a plain in-place overwrite of the 4 pointer bytes
 * already there, not an allocate-and-relocate. `planScriptOperandEdit`
 * deliberately refuses every pointer-domain operand ("retargeting is a
 * different kind of edit, not a scalar one"), so this is its own planner,
 * not an extension of that one — though it mirrors that planner's exact
 * find/patch/verify skeleton.
 *
 * No `RomPointerScan`/ownership check, unlike `script-text-edit.ts`'s
 * shared-content refusal: retargeting never rewrites either the old or the
 * new target's bytes, so the hazard that gates editing shared *content* in
 * place does not apply to changing which address one operand names.
 *
 * `targetKind` travels explicitly in the request rather than being derived
 * from the operand's own decoded domain, because those disagree for the
 * most common case: `msgbox` compiles to `loadword`, whose operand is
 * decoded with domain `'raw-pointer'` — only the idiom-projection layer
 * (`idioms.ts`'s `matchMsgbox`) relabels it `'text'` for display, the same
 * gap `script-text-edit.ts`'s `declaredReferrers` already documents and
 * works around. The caller (the argument the user clicked) already knows
 * which kind it meant; this only re-checks that the operand is at least
 * pointer-shaped, not any specific domain string.
 */

export interface ScriptPointerRetargetRequest {
  /** The script's entry pointer, the same stored GBA pointer the viewer shows. */
  readonly scriptPointer: GbaPointer
  /** The ROM offset of the command's opcode byte. */
  readonly commandOffset: RomOffset
  readonly operandKey: string
  readonly targetKind: 'text' | 'script'
  readonly newTarget: number
}

export type ScriptPointerRetargetTarget =
  | { readonly kind: 'text'; readonly decoded: string }
  | {
      readonly kind: 'script'
      /**
       * Block offsets reachable from `scriptPointer` before this edit that
       * are no longer reachable after it. Informational, never a refusal —
       * "no longer reachable from this root" is not "unused globally."
       */
      readonly unreachable: readonly RomOffset[]
    }

export interface ScriptPointerRetargetPlan {
  readonly changeSet: ChangeSet
  readonly target: ScriptPointerRetargetTarget
}

function findCommand(graph: ScriptGraph, commandOffset: RomOffset): ScriptCommand | null {
  for (const block of graph.blocks.values()) {
    for (const command of block.commands) {
      if (command.offset === commandOffset) return command
    }
  }
  return null
}

function pointerBytes(value: number): Uint8Array {
  const v = value >>> 0
  return Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff)
}

function blockOffsets(graph: ScriptGraph): Set<RomOffset> {
  return new Set([...graph.blocks.values()].map((block) => block.offset))
}

/** Validates, writes, and verifies one pointer operand in one `ChangeSet`. */
export function planScriptPointerRetarget(
  rom: RomImage,
  request: ScriptPointerRetargetRequest
): ScriptPointerRetargetPlan {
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

  // A safety net, not the routing decision — `targetKind` is what decides
  // text-vs-script validation below. This only confirms the operand is
  // pointer-shaped at all, accepting `'raw-pointer'` alongside `'text'`/
  // `'script'` so a msgbox's `loadword.value` (decoded with the generic
  // domain until the idiom layer relabels it) is not rejected here.
  if (operand.storage !== 'pointer' || !isPointerDomain(operand.domain)) {
    throw new Error(
      `${command.mnemonic}.${operand.key} is not a pointer operand — nothing to retarget.`
    )
  }

  const newTarget = request.newTarget >>> 0
  if (operand.value >>> 0 === newTarget) {
    throw new Error(
      `${command.mnemonic}.${operand.key} already points at 0x${newTarget.toString(16).toUpperCase()}.`
    )
  }

  const offset = operandOffset(command, request.operandKey)
  if (offset === null) {
    // Unreachable given the operand was just found on this same command, but
    // a reader reports rather than asserts.
    throw new Error(`Could not compute a byte offset for ${command.mnemonic}.${operand.key}.`)
  }

  if (request.targetKind === 'text') {
    if (!decodesAsText(rom, newTarget)) {
      throw new Error(
        `0x${newTarget.toString(16).toUpperCase()} does not decode as text — pointing here would ` +
          'show garbage or crash.'
      )
    }
  } else {
    if (!decodesAsScript(rom, newTarget)) {
      throw new Error(
        `0x${newTarget.toString(16).toUpperCase()} does not decode as a script — pointing here ` +
          'would crash the game.'
      )
    }
  }

  const builder = new ChangeSetBuilder(
    rom,
    `Point ${command.mnemonic}.${operand.key} at 0x${newTarget.toString(16).toUpperCase()} ` +
      `(was 0x${(operand.value >>> 0).toString(16).toUpperCase()})`
  )
  builder.patch(
    offset,
    pointerBytes(newTarget),
    `${command.mnemonic}.${operand.key} -> 0x${newTarget.toString(16).toUpperCase()}`
  )
  const changeSet = builder.build()
  const candidate = applyChangeSet(rom, changeSet)

  const candidateGraph = walkScriptGraph(
    candidate,
    [{ pointer: request.scriptPointer, source: { kind: 'manual' } }],
    { stdScripts: resolveStdScripts(candidate) }
  )
  const observed = findCommand(candidateGraph, request.commandOffset)
  if (!observed || (operandValue(observed, request.operandKey) ?? -1) >>> 0 !== newTarget) {
    throw new Error(
      `Candidate verification failed while rereading ${command.mnemonic}.${operand.key}.`
    )
  }

  if (request.targetKind === 'text') {
    const space = new GbaAddressSpace(candidate.size)
    const targetOffset = space.tryToOffset(newTarget)
    if (targetOffset === null) {
      throw new Error(
        `Candidate verification failed: 0x${newTarget.toString(16).toUpperCase()} does not address this ROM.`
      )
    }
    const span = measureText(candidate, targetOffset)
    if (span === null) {
      throw new Error(`Candidate verification failed: the new text target does not terminate.`)
    }
    const decoded = decodeGen3Text(candidate.readBytes(targetOffset, span.length - 1))
    return { changeSet, target: { kind: 'text', decoded } }
  }

  // Control-flow retarget: recompute reachability before the preview is
  // shown (script-model.md). `graph` and `candidateGraph` were already
  // walked from the same root for the find/verify steps above — no third
  // walk needed. Compared by block *offset*, not ScriptBlockId, because
  // each walkScriptGraph call mints fresh ids.
  const before = blockOffsets(graph)
  const after = blockOffsets(candidateGraph)
  const unreachable = [...before]
    .filter((blockOffset) => !after.has(blockOffset))
    .sort((a, b) => a - b)

  return { changeSet, target: { kind: 'script', unreachable } }
}
