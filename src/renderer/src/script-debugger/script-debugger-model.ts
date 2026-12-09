import type { ScriptBlockView, ScriptStatement, ScriptView } from '@gen3/contracts'

export interface DebuggerState {
  readonly flags: Readonly<Record<number, boolean>>
  readonly variables: Readonly<Record<number, number>>
}

export type BranchCertainty = 'taken' | 'possible' | 'unreached'

export interface DebuggerEdge {
  readonly from: string
  readonly to: string | null
  readonly kind: 'branch' | 'fallthrough' | 'goto' | 'call'
  readonly certainty: BranchCertainty
  readonly explanation: string
}

export interface DebuggerBlock {
  readonly label: string
  readonly certainty: BranchCertainty
  readonly explanation: string
  readonly stateAfter: DebuggerState
}

export interface ScriptDebugResult {
  readonly blocks: readonly DebuggerBlock[]
  readonly edges: readonly DebuggerEdge[]
  readonly trace: readonly string[]
  readonly missingFacts: readonly string[]
}

export interface ScriptStateReference {
  readonly id: number
  readonly label: string
}

type Decision =
  | { readonly kind: 'goto'; readonly target: string | null; readonly explanation: string }
  | {
      readonly kind: 'conditional'
      readonly behavior: 'goto' | 'call'
      readonly target: string | null
      readonly result: boolean | null
      readonly explanation: string
    }
  | { readonly kind: 'terminal'; readonly explanation: string }
  | { readonly kind: 'continue' }

const COMPARISONS: Readonly<Record<string, (left: number, right: number) => boolean>> = {
  eq: (left, right) => left === right,
  ne: (left, right) => left !== right,
  lt: (left, right) => left < right,
  le: (left, right) => left <= right,
  gt: (left, right) => left > right,
  ge: (left, right) => left >= right
}

function cloneState(state: DebuggerState): DebuggerState {
  return { flags: { ...state.flags }, variables: { ...state.variables } }
}

function mergeValues<T>(
  left: Readonly<Record<number, T>>,
  right: Readonly<Record<number, T>>
): Record<number, T> {
  return Object.fromEntries(
    Object.entries(left).filter(([key, value]) => right[Number(key)] === value)
  ) as Record<number, T>
}

function mergeState(left: DebuggerState, right: DebuggerState): DebuggerState {
  return {
    flags: mergeValues(left.flags, right.flags),
    variables: mergeValues(left.variables, right.variables)
  }
}

function sameState(left: DebuggerState, right: DebuggerState): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function argument(statement: ScriptStatement, key: string): ScriptStatement['args'][number] | null {
  return statement.args.find((entry) => entry.key === key) ?? null
}

function mutateState(statement: ScriptStatement, state: DebuggerState): DebuggerState {
  const next = cloneState(state)
  const flags = next.flags as Record<number, boolean>
  const variables = next.variables as Record<number, number>

  if (statement.mnemonic === 'setflag' || statement.mnemonic === 'clearflag') {
    const flag = argument(statement, 'flag')
    if (flag) flags[flag.value] = statement.mnemonic === 'setflag'
  }

  const destination = argument(statement, 'destination')
  const value = argument(statement, 'value')
  if (destination && value && statement.mnemonic === 'setvar')
    variables[destination.value] = value.value
  if (destination && value && variables[destination.value] !== undefined) {
    if (statement.mnemonic === 'addvar') variables[destination.value] += value.value
    if (statement.mnemonic === 'subvar') variables[destination.value] -= value.value
  }
  return next
}

function decisionFor(statement: ScriptStatement, state: DebuggerState): Decision {
  const target = argument(statement, 'destination')?.blockLabel ?? null
  if (statement.mnemonic === 'end' || statement.mnemonic === 'return') {
    return { kind: 'terminal', explanation: statement.mnemonic }
  }
  if (statement.mnemonic === 'goto') {
    return { kind: 'goto', target, explanation: 'Unconditional jump' }
  }

  const flagMatch = /^(?:goto|call)_if_(set|unset)$/u.exec(statement.mnemonic)
  if (flagMatch) {
    const flag = argument(statement, 'flag')?.value
    const known = flag === undefined ? undefined : state.flags[flag]
    const expected = flagMatch[1] === 'set'
    return {
      kind: 'conditional',
      behavior: statement.mnemonic.startsWith('call_') ? 'call' : 'goto',
      target,
      result: known === undefined ? null : known === expected,
      explanation:
        flag === undefined
          ? 'The flag operand is unavailable.'
          : known === undefined
            ? `FLAG 0x${flag.toString(16).toUpperCase()} has no hypothetical value.`
            : `FLAG 0x${flag.toString(16).toUpperCase()} is ${known ? 'set' : 'clear'}.`
    }
  }

  const compareMatch = /^(?:goto|call)_if_(eq|ne|lt|le|gt|ge)$/u.exec(statement.mnemonic)
  if (compareMatch) {
    const left = argument(statement, 'left')
    const right = argument(statement, 'right')
    const leftValue = left === null ? undefined : state.variables[left.value]
    const rightValue =
      right === null
        ? undefined
        : right.domain === 'variable'
          ? state.variables[right.value]
          : right.value
    const known = leftValue !== undefined && rightValue !== undefined
    return {
      kind: 'conditional',
      behavior: statement.mnemonic.startsWith('call_') ? 'call' : 'goto',
      target,
      result: known ? COMPARISONS[compareMatch[1]](leftValue, rightValue) : null,
      explanation: known
        ? `${left?.text ?? 'left'} is ${leftValue}; ${right?.text ?? 'right'} is ${rightValue}.`
        : `Supply ${leftValue === undefined ? (left?.text ?? 'the left variable') : (right?.text ?? 'the right variable')} to prove this branch.`
    }
  }

  if (statement.mnemonic === 'goto_if' || statement.mnemonic === 'call_if') {
    return {
      kind: 'conditional',
      behavior: statement.mnemonic === 'call_if' ? 'call' : 'goto',
      target,
      result: null,
      explanation: 'The condition register depends on earlier runtime behavior.'
    }
  }
  if (statement.mnemonic === 'call') {
    return { kind: 'continue' }
  }
  return { kind: 'continue' }
}

function fallthrough(block: ScriptBlockView, blocks: readonly ScriptBlockView[]): string | null {
  return (
    blocks.find((candidate) => candidate.address === block.address + block.byteLength)?.label ??
    null
  )
}

function rank(certainty: BranchCertainty): number {
  return certainty === 'taken' ? 2 : certainty === 'possible' ? 1 : 0
}

/** Evaluates only facts the projected script proves. Unknowns intentionally fork. */
export function debugScript(view: ScriptView, initialState: DebuggerState): ScriptDebugResult {
  if (view.status !== 'ready' || view.entryLabel === null) {
    return { blocks: [], edges: [], trace: [], missingFacts: [view.reason || 'Script unavailable'] }
  }

  const byLabel = new Map(view.blocks.map((block) => [block.label, block]))
  const entered = new Map<string, { certainty: BranchCertainty; state: DebuggerState }>()
  const reached = new Map<
    string,
    { certainty: BranchCertainty; state: DebuggerState; reason: string }
  >()
  const edges: DebuggerEdge[] = []
  const missing = new Set<string>()
  const work: Array<{
    label: string
    certainty: BranchCertainty
    state: DebuggerState
    reason: string
  }> = [
    {
      label: view.entryLabel,
      certainty: 'taken',
      state: cloneState(initialState),
      reason: 'Entry point'
    }
  ]

  while (work.length > 0) {
    const current = work.shift()!
    const previous = entered.get(current.label)
    const entry = previous
      ? {
          certainty:
            rank(previous.certainty) >= rank(current.certainty)
              ? previous.certainty
              : current.certainty,
          state: mergeState(previous.state, current.state)
        }
      : { certainty: current.certainty, state: current.state }
    if (
      previous &&
      previous.certainty === entry.certainty &&
      sameState(previous.state, entry.state)
    )
      continue
    entered.set(current.label, entry)
    const block = byLabel.get(current.label)
    if (!block) continue

    const next = fallthrough(block, view.blocks)
    const enqueue = (
      to: string | null,
      kind: DebuggerEdge['kind'],
      certainty: BranchCertainty,
      explanation: string,
      state: DebuggerState
    ): void => {
      edges.push({ from: block.label, to, kind, certainty, explanation })
      if (to !== null && certainty !== 'unreached') {
        work.push({ label: to, certainty, state: cloneState(state), reason: explanation })
      }
    }

    let paths: Array<{ state: DebuggerState; certainty: BranchCertainty }> = [
      { state: entry.state, certainty: entry.certainty }
    ]
    let lastState = entry.state
    for (const statement of block.statements) {
      const continuing: typeof paths = []
      for (const path of paths) {
        const state = mutateState(statement, path.state)
        lastState = state
        if (statement.mnemonic === 'call') {
          enqueue(
            argument(statement, 'destination')?.blockLabel ?? null,
            'call',
            path.certainty,
            'Unconditional subroutine call',
            state
          )
        }
        const decision = decisionFor(statement, state)
        if (decision.kind === 'terminal') continue
        if (decision.kind === 'goto') {
          enqueue(decision.target, 'goto', path.certainty, decision.explanation, state)
          continue
        }
        if (decision.kind === 'conditional') {
          if (decision.result === null) missing.add(decision.explanation)
          const branchCertainty =
            decision.result === false
              ? 'unreached'
              : decision.result === null
                ? 'possible'
                : path.certainty
          enqueue(
            decision.target,
            decision.behavior === 'call' ? 'call' : 'branch',
            branchCertainty,
            decision.explanation,
            state
          )
          if (decision.behavior === 'call' || decision.result !== true) {
            continuing.push({
              state,
              certainty:
                decision.behavior === 'goto' && decision.result === null
                  ? 'possible'
                  : path.certainty
            })
          }
          continue
        }
        continuing.push({ state, certainty: path.certainty })
      }
      paths = continuing
      if (paths.length === 0) break
    }

    const states = paths.map((path) => path.state)
    const stateAfter = states.length === 0 ? lastState : states.reduce(mergeState)
    reached.set(current.label, {
      certainty: entry.certainty,
      state: stateAfter,
      reason: current.reason
    })
    for (const path of paths) {
      if (next !== null) {
        enqueue(next, 'fallthrough', path.certainty, 'Execution continues', path.state)
      }
    }
  }

  const blocks = view.blocks.map((block): DebuggerBlock => {
    const found = reached.get(block.label)
    return found
      ? {
          label: block.label,
          certainty: found.certainty,
          explanation: found.reason,
          stateAfter: found.state
        }
      : {
          label: block.label,
          certainty: 'unreached',
          explanation: 'Not reached under this state',
          stateAfter: cloneState(initialState)
        }
  })
  const trace = blocks.filter((block) => block.certainty === 'taken').map((block) => block.label)
  return { blocks, edges, trace, missingFacts: [...missing] }
}

export function findTrainerIds(view: ScriptView): number[] {
  const ids = new Set<number>()
  if (view.status !== 'ready') return []
  for (const block of view.blocks) {
    for (const statement of block.statements) {
      for (const value of statement.args) if (value.domain === 'trainer') ids.add(value.value)
    }
  }
  return [...ids]
}

export function collectStateReferences(view: ScriptView): {
  readonly flags: readonly ScriptStateReference[]
  readonly variables: readonly ScriptStateReference[]
} {
  const flags = new Map<number, string>()
  const variables = new Map<number, string>()
  if (view.status !== 'ready') return { flags: [], variables: [] }
  for (const block of view.blocks) {
    for (const statement of block.statements) {
      for (const argument of statement.args) {
        if (argument.domain === 'flag') flags.set(argument.value, argument.text)
        if (argument.domain === 'variable') variables.set(argument.value, argument.text)
      }
    }
  }
  const ordered = (entries: Map<number, string>): ScriptStateReference[] =>
    [...entries].sort(([left], [right]) => left - right).map(([id, label]) => ({ id, label }))
  return { flags: ordered(flags), variables: ordered(variables) }
}
