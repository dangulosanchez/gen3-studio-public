import type { ScriptCommandSpec } from '../commands/build'
import type { ScriptCommand } from '../commands/decoder'
import type { ScriptOperand } from '../commands/operands'
import { isMsgboxStdScript, StdScript, stdScriptName } from '../registries/std-scripts'

/**
 * The idiom layer.
 *
 * Several of the mnemonics people actually read are assembler macros, not
 * opcodes. `msgbox` is `loadword` plus `callstd`; `giveitem` is two
 * `setorcopyvar`s plus a `callstd`. A view built straight from commands shows
 * `loadword 0, @0x81A2B3C` where the author wrote `msgbox`.
 *
 * So projection sits between the command stream and every view, and it runs in
 * both directions: recognition collapses a span into one statement, expansion
 * puts the exact commands back.
 *
 * The hard requirement is that recognition loses nothing. Two different command
 * sequences can project to the same text, so a statement records which idiom
 * variant it matched and which commands it covers. `recognise` then `expand`
 * must reproduce the original span exactly — that is a test, not an aspiration,
 * because everything downstream (selection, deletion, undo, byte highlighting)
 * indexes through `commandSpan`.
 *
 * Recognition is deliberately conservative. An unmatched sequence projects as
 * its raw commands, so failing to recognise an idiom costs readability and
 * nothing else. Guessing one wrong would corrupt a re-encode.
 */

/** Script-local variables the item idioms pass their arguments through. */
export const VAR_0x8000 = 0x8000
export const VAR_0x8001 = 0x8001

/** Condition byte for the flag-testing branch macros. */
const CONDITION_TRUE = 1
const CONDITION_FALSE = 0

/**
 * The condition byte a conditional branch tests, from the reference build's
 * `sScriptConditionTable` in `src/scrcmd.c`, which is indexed by this enum.
 *
 * `EQUAL = 1` is stated independently in `asm/macros/event.inc`, whose comment
 * on `trycompare` gives "'goto_if 1' for goto_if_eq". The flag macros reuse the
 * same byte: `goto_if_set` is `checkflag` then `goto_if TRUE`, and TRUE is 1,
 * which is why a set-flag test and an equality test are the same opcode with
 * the same operand.
 */
export const ComparisonOperator = {
  LessThan: 0,
  Equal: 1,
  GreaterThan: 2,
  LessThanOrEqual: 3,
  GreaterThanOrEqual: 4,
  NotEqual: 5
} as const

const COMPARISON_SUFFIX: Readonly<Record<number, string>> = {
  [ComparisonOperator.LessThan]: 'lt',
  [ComparisonOperator.Equal]: 'eq',
  [ComparisonOperator.GreaterThan]: 'gt',
  [ComparisonOperator.LessThanOrEqual]: 'le',
  [ComparisonOperator.GreaterThanOrEqual]: 'ge',
  [ComparisonOperator.NotEqual]: 'ne'
}

export function comparisonName(condition: number): string | null {
  return COMPARISON_SUFFIX[condition] ?? null
}

const CONDITION_BY_SUFFIX: ReadonlyMap<string, number> = new Map(
  Object.entries(COMPARISON_SUFFIX).map(([condition, suffix]) => [suffix, Number(condition)])
)

/** The inverse of `comparisonName` — `'eq'` back to `1`, and so on. */
export function comparisonCondition(suffix: string): number | null {
  return CONDITION_BY_SUFFIX.get(suffix) ?? null
}

export interface ProjectedArgument {
  readonly key: string
  readonly value: number
  readonly domain: ScriptOperand['domain']
  /**
   * Which underlying command this value came from — an index into this
   * statement's own `commandSpan`/`commands` — and which of that command's
   * operand keys. Every matcher already looks this up via `operand()` to
   * build the arg in the first place; this just keeps it instead of
   * discarding it, which is what makes a scalar edit reach an idiom argument
   * exactly as unambiguously as it reaches a raw command's.
   */
  readonly source: { readonly commandIndex: number; readonly operandKey: string }
}

export interface ProjectedStatement {
  /** Stable within one projection, for selection and cursor placement. */
  readonly id: string
  /** The displayed mnemonic: an idiom name, or the command's own. */
  readonly mnemonic: string
  /** Present when this statement collapses more than one command. */
  readonly idiom?: { readonly id: string; readonly variant: string }
  readonly args: readonly ProjectedArgument[]
  /** Offsets of the commands this statement covers, in order. */
  readonly commandSpan: readonly number[]
  /** The covered commands, kept so expansion is exact rather than regenerated. */
  readonly commands: readonly ScriptCommand[]
}

function operand(command: ScriptCommand, key: string): ScriptOperand | undefined {
  return command.operands.find((candidate) => candidate.key === key)
}

function operandIs(command: ScriptCommand, key: string, value: number): boolean {
  return operand(command, key)?.value === value
}

function argsOf(command: ScriptCommand): ProjectedArgument[] {
  return command.operands.map((item) => ({
    key: item.key,
    value: item.value,
    domain: item.domain,
    source: { commandIndex: 0, operandKey: item.key }
  }))
}

interface IdiomMatch {
  readonly mnemonic: string
  readonly idiomId: string
  readonly variant: string
  readonly args: readonly ProjectedArgument[]
  readonly length: number
}

type IdiomMatcher = (window: readonly ScriptCommand[]) => IdiomMatch | null

/**
 * `msgbox text, TYPE` — `loadword 0, text` then `callstd <a msgbox type>`.
 *
 * The `callstd` index must be one of the message types. `loadword` followed by
 * `callstd STD_OBTAIN_ITEM` is not a msgbox, and collapsing it into one would
 * both mislabel it and break the expansion.
 */
const matchMsgbox: IdiomMatcher = (window) => {
  const [load, std] = window
  if (load?.mnemonic !== 'loadword' || std?.mnemonic !== 'callstd') return null
  if (!operandIs(load, 'destIndex', 0)) return null

  const type = operand(std, 'function')
  if (type === undefined || !isMsgboxStdScript(type.value)) return null

  const text = operand(load, 'value')
  if (text === undefined) return null

  return {
    mnemonic: 'msgbox',
    idiomId: 'msgbox',
    variant: stdScriptName(type.value) ?? String(type.value),
    args: [
      {
        key: 'text',
        value: text.value,
        domain: 'text',
        source: { commandIndex: 0, operandKey: 'value' }
      },
      {
        key: 'type',
        value: type.value,
        domain: 'std-script',
        source: { commandIndex: 1, operandKey: 'function' }
      }
    ],
    length: 2
  }
}

/** `giveitem` / `finditem` — two `setorcopyvar`s then the matching `callstd`. */
function matchTwoArgItem(mnemonic: string, stdIndex: number): IdiomMatcher {
  return (window) => {
    const [first, second, std] = window
    if (first?.mnemonic !== 'setorcopyvar' || second?.mnemonic !== 'setorcopyvar') return null
    if (std?.mnemonic !== 'callstd') return null
    if (!operandIs(first, 'destination', VAR_0x8000)) return null
    if (!operandIs(second, 'destination', VAR_0x8001)) return null
    if (!operandIs(std, 'function', stdIndex)) return null

    const item = operand(first, 'source')
    const amount = operand(second, 'source')
    if (item === undefined || amount === undefined) return null

    return {
      mnemonic,
      idiomId: mnemonic,
      variant: stdScriptName(stdIndex) ?? String(stdIndex),
      args: [
        {
          key: 'item',
          value: item.value,
          domain: 'item',
          source: { commandIndex: 0, operandKey: 'source' }
        },
        {
          key: 'amount',
          value: amount.value,
          domain: 'literal',
          source: { commandIndex: 1, operandKey: 'source' }
        }
      ],
      length: 3
    }
  }
}

/** `givedecoration` — one `setorcopyvar` then `callstd STD_OBTAIN_DECORATION`. */
const matchGiveDecoration: IdiomMatcher = (window) => {
  const [first, std] = window
  if (first?.mnemonic !== 'setorcopyvar' || std?.mnemonic !== 'callstd') return null
  if (!operandIs(first, 'destination', VAR_0x8000)) return null
  if (!operandIs(std, 'function', StdScript.ObtainDecoration)) return null

  const decoration = operand(first, 'source')
  if (decoration === undefined) return null

  return {
    mnemonic: 'givedecoration',
    idiomId: 'givedecoration',
    variant: 'STD_OBTAIN_DECORATION',
    args: [
      {
        key: 'decoration',
        value: decoration.value,
        domain: 'decoration',
        source: { commandIndex: 0, operandKey: 'source' }
      }
    ],
    length: 2
  }
}

/** `goto_if_set` / `goto_if_unset` / `call_if_set` / `call_if_unset`. */
function matchFlagBranch(branch: 'goto_if' | 'call_if', set: boolean): IdiomMatcher {
  const condition = set ? CONDITION_TRUE : CONDITION_FALSE
  const mnemonic = `${branch === 'goto_if' ? 'goto' : 'call'}_if_${set ? 'set' : 'unset'}`

  return (window) => {
    const [check, jump] = window
    if (check?.mnemonic !== 'checkflag' || jump?.mnemonic !== branch) return null
    if (!operandIs(jump, 'condition', condition)) return null

    const flag = operand(check, 'flag')
    const destination = operand(jump, 'destination')
    if (flag === undefined || destination === undefined) return null

    return {
      mnemonic,
      idiomId: mnemonic,
      variant: set ? 'TRUE' : 'FALSE',
      args: [
        {
          key: 'flag',
          value: flag.value,
          domain: 'flag',
          source: { commandIndex: 0, operandKey: 'flag' }
        },
        {
          key: 'destination',
          value: destination.value,
          domain: 'script',
          source: { commandIndex: 1, operandKey: 'destination' }
        }
      ],
      length: 2
    }
  }
}

/**
 * `goto_if_eq` and its five siblings — a comparison then a conditional branch.
 *
 * By volume this is the biggest readability win in the set. A branch on a
 * variable is two commands and reads as `compare_var_to_value VAR_0x800D, 1`
 * followed by `goto_if 1, @somewhere`, where the two `1`s mean entirely
 * different things: the first is a value, the second is `EQUAL`.
 *
 * Both comparison forms are handled. `compare_var_to_value` yields
 * `goto_if_eq VAR, value, @dest`; `compare_var_to_var` compares two variables
 * and keeps both as variable operands, because rendering the second as a plain
 * number would read as a literal.
 */
function matchCompareBranch(branch: 'goto_if' | 'call_if', againstVar: boolean): IdiomMatcher {
  const compareWith = againstVar ? 'compare_var_to_var' : 'compare_var_to_value'
  const prefix = branch === 'goto_if' ? 'goto' : 'call'

  return (window) => {
    const [compare, jump] = window
    if (compare?.mnemonic !== compareWith || jump?.mnemonic !== branch) return null

    const condition = operand(jump, 'condition')
    const suffix = condition === undefined ? null : comparisonName(condition.value)
    if (condition === undefined || suffix === null) return null

    const left = operand(compare, againstVar ? 'var1' : 'var')
    const right = operand(compare, againstVar ? 'var2' : 'value')
    const destination = operand(jump, 'destination')
    if (left === undefined || right === undefined || destination === undefined) return null

    return {
      mnemonic: `${prefix}_if_${suffix}`,
      idiomId: `${prefix}_if_compare`,
      // The variant carries both halves the mnemonic hides, so expansion can
      // rebuild the exact pair rather than inferring it from the name.
      variant: `${compareWith}:${condition.value}`,
      args: [
        {
          key: 'left',
          value: left.value,
          domain: 'variable',
          source: { commandIndex: 0, operandKey: againstVar ? 'var1' : 'var' }
        },
        {
          key: 'right',
          value: right.value,
          domain: againstVar ? 'variable' : 'literal',
          source: { commandIndex: 0, operandKey: againstVar ? 'var2' : 'value' }
        },
        {
          key: 'destination',
          value: destination.value,
          domain: 'script',
          source: { commandIndex: 1, operandKey: 'destination' }
        }
      ],
      length: 2
    }
  }
}

/**
 * Matchers in priority order. Longer spans come first so a three-command idiom
 * is not shadowed by a two-command prefix of itself.
 */
const MATCHERS: readonly IdiomMatcher[] = [
  matchTwoArgItem('giveitem', StdScript.ObtainItem),
  matchTwoArgItem('finditem', StdScript.FindItem),
  matchMsgbox,
  matchGiveDecoration,
  matchFlagBranch('goto_if', true),
  matchFlagBranch('goto_if', false),
  matchFlagBranch('call_if', true),
  matchFlagBranch('call_if', false),
  matchCompareBranch('goto_if', false),
  matchCompareBranch('goto_if', true),
  matchCompareBranch('call_if', false),
  matchCompareBranch('call_if', true)
]

/** The longest window any matcher inspects. */
const MAX_IDIOM_LENGTH = 3

/**
 * Collapses recognised command sequences into projected statements.
 *
 * Commands that match nothing become single-command statements, so the result
 * always covers the whole input exactly once.
 */
export function recogniseIdioms(commands: readonly ScriptCommand[]): ProjectedStatement[] {
  const statements: ProjectedStatement[] = []
  let index = 0

  while (index < commands.length) {
    const window = commands.slice(index, index + MAX_IDIOM_LENGTH)
    let matched: IdiomMatch | null = null

    for (const matcher of MATCHERS) {
      matched = matcher(window)
      if (matched !== null) break
    }

    const covered =
      matched === null ? [commands[index]] : commands.slice(index, index + matched.length)

    statements.push({
      id: `stmt-${statements.length + 1}`,
      mnemonic: matched?.mnemonic ?? commands[index].mnemonic,
      idiom: matched === null ? undefined : { id: matched.idiomId, variant: matched.variant },
      args: matched?.args ?? argsOf(commands[index]),
      commandSpan: covered.map((command) => command.offset),
      commands: covered
    })

    index += matched?.length ?? 1
  }

  return statements
}

/**
 * Puts the commands back.
 *
 * The statement carries the commands it covered rather than regenerating them
 * from its arguments, which is what makes the round trip exact by construction:
 * there is no second encoder to disagree with the first.
 */
export function expandStatements(
  statements: readonly ProjectedStatement[]
): readonly ScriptCommand[] {
  const commands: ScriptCommand[] = []
  for (const statement of statements) commands.push(...statement.commands)
  return commands
}

/**
 * The other direction from the matchers above: a friendly idiom, typed as
 * arguments rather than decoded from bytes, becomes the exact raw commands
 * it stands for — ready for `buildCommand`. Each one reuses the same
 * constants its matcher already checks against (`VAR_0x8000`/`VAR_0x8001`,
 * the relevant `StdScript` index), so recognition and synthesis cannot drift
 * apart; the round trip (`synthesise` then `recognise` recovers the same
 * idiom and arguments) is the correctness proof, tested directly.
 *
 * Unlike the matchers, these never fail on shape — the caller already knows
 * it wants `giveitem`, not a pointer-shaped coincidence in decoded bytes — so
 * there is nothing here to refuse. Validating the *arguments* (an item that
 * exists, a msgbox type that is actually a msgbox) is the caller's job, the
 * same way `buildCommand` validates a raw command's operand count rather
 * than this layer doing it twice.
 */

/** `giveitem item, amount` / `finditem item, amount`. */
export function synthesiseGiveItemCommands(
  mnemonic: 'giveitem' | 'finditem',
  item: number,
  amount: number
): readonly ScriptCommandSpec[] {
  const stdIndex = mnemonic === 'giveitem' ? StdScript.ObtainItem : StdScript.FindItem
  return [
    { mnemonic: 'setorcopyvar', operands: [VAR_0x8000, item] },
    { mnemonic: 'setorcopyvar', operands: [VAR_0x8001, amount] },
    { mnemonic: 'callstd', operands: [stdIndex] }
  ]
}

/** `givedecoration decoration`. */
export function synthesiseGiveDecorationCommands(decoration: number): readonly ScriptCommandSpec[] {
  return [
    { mnemonic: 'setorcopyvar', operands: [VAR_0x8000, decoration] },
    { mnemonic: 'callstd', operands: [StdScript.ObtainDecoration] }
  ]
}

/**
 * `msgbox text, type` — `textPointer` is the caller's problem (it has to
 * come from somewhere the text actually lives), `type` must satisfy
 * `isMsgboxStdScript`, also the caller's to check before calling this.
 */
export function synthesiseMsgboxCommands(
  textPointer: number,
  type: number
): readonly ScriptCommandSpec[] {
  return [
    { mnemonic: 'loadword', operands: [0, textPointer] },
    { mnemonic: 'callstd', operands: [type] }
  ]
}

export type FlagBranchMnemonic = 'goto_if_set' | 'goto_if_unset' | 'call_if_set' | 'call_if_unset'

/**
 * `goto_if_set flag, destination` and its three siblings — `checkflag` then
 * `goto_if`/`call_if`, `destination` already resolved (a block label
 * resolves to a real address before this is ever called, the same as a
 * hand-typed raw `goto_if` already requires).
 */
export function synthesiseFlagBranchCommands(
  mnemonic: FlagBranchMnemonic,
  flag: number,
  destination: number
): readonly ScriptCommandSpec[] {
  const branch = mnemonic.startsWith('goto') ? 'goto_if' : 'call_if'
  const condition = mnemonic.endsWith('_set') ? CONDITION_TRUE : CONDITION_FALSE
  return [
    { mnemonic: 'checkflag', operands: [flag] },
    { mnemonic: branch, operands: [condition, destination] }
  ]
}

export type CompareBranchMnemonic =
  | 'goto_if_lt'
  | 'goto_if_eq'
  | 'goto_if_gt'
  | 'goto_if_le'
  | 'goto_if_ge'
  | 'goto_if_ne'
  | 'call_if_lt'
  | 'call_if_eq'
  | 'call_if_gt'
  | 'call_if_le'
  | 'call_if_ge'
  | 'call_if_ne'

/**
 * `goto_if_eq variable, value, destination` and its eleven siblings —
 * `compare_var_to_value` then `goto_if`/`call_if`. Only the
 * variable-to-value comparison form is synthesised; a branch on two
 * variables still has to be written as the raw `compare_var_to_var` pair.
 */
export function synthesiseCompareBranchCommands(
  mnemonic: CompareBranchMnemonic,
  variable: number,
  value: number,
  destination: number
): readonly ScriptCommandSpec[] {
  const branch = mnemonic.startsWith('goto') ? 'goto_if' : 'call_if'
  const suffix = mnemonic.slice(mnemonic.lastIndexOf('_') + 1)
  const condition = comparisonCondition(suffix) as number
  return [
    { mnemonic: 'compare_var_to_value', operands: [variable, value] },
    { mnemonic: branch, operands: [condition, destination] }
  ]
}
