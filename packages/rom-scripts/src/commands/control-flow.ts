/**
 * Control-flow classification for script commands.
 *
 * This is a declared property of each command, never inferred from its
 * mnemonic. The walker needs exactly two facts to build a correct graph, and
 * both are recorded explicitly:
 *
 * 1. `continues` — is the next command in memory reached?
 * 2. `targetOperand` — does this command produce an edge, and which operand
 *    carries the destination?
 *
 * A script has no length field. `continues` is the only thing that tells the
 * decoder where a block ends, so getting it wrong on one command silently
 * absorbs whatever data follows the script.
 */

export type ControlFlowKind =
  /** Ordinary command; execution proceeds to the next one. */
  | 'fallthrough'
  /** Unconditional branch. The block ends here. */
  | 'jump'
  /** Conditional branch. Both the target and the next command are reachable. */
  | 'conditional-jump'
  /** Subroutine call by pointer. Returns to the next command. */
  | 'call'
  /** Unconditional branch to a standard script, selected by index. */
  | 'std-jump'
  /** Conditional or unconditional standard-script call. Returns. */
  | 'std-call'
  /** Ends the script. */
  | 'terminator'
  /** Calls a native function. A dependency edge, not an understood subgraph. */
  | 'external'
  /** Machine code or RAM execution. Refused for recompilation. */
  | 'opaque'
  /**
   * Returns to the script a preceding `trainerbattle` registered.
   *
   * The destination is not in this command's bytes — the battle machinery
   * stores it — but it is not unknowable either. It is the continuation
   * pointer of the `trainerbattle` that reaches here, which the walker
   * resolves. Classifying it as plainly dynamic would report a script the
   * decoder fully understands as one it does not.
   */
  | 'trainer-return'
  /** Target computed at runtime from a base address; not statically resolvable. */
  | 'dynamic'

export interface ControlFlowSemantics {
  readonly kind: ControlFlowKind
  /** Whether the following command in memory is reached. */
  readonly continues: boolean
  /** Operand key carrying a statically resolvable script target, if any. */
  readonly targetOperand?: string
  /** Operand key carrying a standard-script or special index, if any. */
  readonly indexOperand?: string
}

export const FALLTHROUGH: ControlFlowSemantics = { kind: 'fallthrough', continues: true }
export const TERMINATOR: ControlFlowSemantics = { kind: 'terminator', continues: false }

export function jump(targetOperand: string): ControlFlowSemantics {
  return { kind: 'jump', continues: false, targetOperand }
}

export function conditionalJump(targetOperand: string): ControlFlowSemantics {
  return { kind: 'conditional-jump', continues: true, targetOperand }
}

export function call(targetOperand: string): ControlFlowSemantics {
  return { kind: 'call', continues: true, targetOperand }
}

export function stdJump(indexOperand: string, continues: boolean): ControlFlowSemantics {
  return { kind: 'std-jump', continues, indexOperand }
}

export function stdCall(indexOperand: string): ControlFlowSemantics {
  return { kind: 'std-call', continues: true, indexOperand }
}

export function external(indexOperand: string): ControlFlowSemantics {
  return { kind: 'external', continues: true, indexOperand }
}

export function opaque(continues: boolean): ControlFlowSemantics {
  return { kind: 'opaque', continues }
}

export function dynamic(continues: boolean): ControlFlowSemantics {
  return { kind: 'dynamic', continues }
}

export function trainerReturn(): ControlFlowSemantics {
  return { kind: 'trainer-return', continues: false }
}

/** Whether this command's target, if any, can be followed to a script block. */
export function producesStaticEdge(flow: ControlFlowSemantics): boolean {
  return (
    flow.targetOperand !== undefined &&
    (flow.kind === 'jump' || flow.kind === 'conditional-jump' || flow.kind === 'call')
  )
}
