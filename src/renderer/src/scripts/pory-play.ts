import {
  parsePory,
  type PoryConditionNode,
  type PoryFile,
  type PoryStep,
  type PoryTopLevelNode
} from '@gen3/rom-scripts'
import { describeCondition, describeStep, stepTexts, textBlocksOf } from './pory-outline'

/**
 * A script played without a build.
 *
 * What a person wants from a test run is the conversation: each box as the
 * game shows it, A to go on, a question that waits for Yes or No and then
 * takes that branch, and what the script *did* — a flag set, an item given,
 * somebody walked — as it happened. This reads the parsed steps and does
 * exactly that much, and no more: it is not an emulator, and it says so when
 * a script goes somewhere it cannot follow (another file, a special).
 *
 * It is a pure function of the file, the world it starts in and the choices
 * made so far. The player re-runs it from the top after every choice, so
 * there is no stepping state to go stale when the draft changes under it; a
 * choice it needs and has not been given is where it stops and asks. A
 * condition it cannot decide from the world — a variable nothing set, a
 * constant it does not know the value of — is asked too, rather than guessed.
 */

export interface PlayWorld {
  readonly flags: ReadonlyMap<string, boolean>
  readonly vars: ReadonlyMap<string, number>
  readonly defeated: ReadonlySet<string>
}

export const EMPTY_WORLD: PlayWorld = { flags: new Map(), vars: new Map(), defeated: new Set() }

export type PlayBeat =
  | {
      readonly kind: 'say'
      /** Source spelling, escapes and all, as the dialogue editor measures it. */
      readonly text: string
      readonly form: 'plain' | 'format' | 'auto'
      readonly offset: number
    }
  | {
      readonly kind: 'effect'
      readonly text: string
      readonly tone: string
      readonly offset: number
    }
  | { readonly kind: 'chose'; readonly text: string; readonly offset: number }
  | { readonly kind: 'note'; readonly text: string; readonly offset: number }

export interface PlayChoice {
  readonly prompt: string
  readonly options: readonly string[]
  readonly offset: number
}

export interface PlayResult {
  readonly beats: readonly PlayBeat[]
  /** The choice the run stopped at; null when it ran to its end. */
  readonly pending: PlayChoice | null
  /** How the run ended, when it did. */
  readonly ending: string | null
  /** The world as the run left it. */
  readonly world: PlayWorld
}

const CONSTANTS: Readonly<Record<string, number>> = { YES: 1, NO: 0, TRUE: 1, FALSE: 0 }
/** Enough for any real conversation; a runaway loop stops here and says so. */
const STEP_LIMIT = 5000
const LOOP_LIMIT = 100

/** Steps that only hold or release the scene: not worth a line in the log. */
const SILENT = new Set([
  'lock',
  'lockall',
  'faceplayer',
  'release',
  'releaseall',
  'waitmessage',
  'closemessage',
  'waitmovement',
  'waitstate',
  'waitse',
  'waitfanfare',
  'waitbuttonpress',
  'delay'
])

function numberOf(text: string | null): number | null {
  if (text === null) return null
  const trimmed = text.trim()
  if (/^-?\d+$/u.test(trimmed)) return Number(trimmed)
  if (/^0x[0-9a-f]+$/iu.test(trimmed)) return Number.parseInt(trimmed, 16)
  return CONSTANTS[trimmed] ?? null
}

function compare(left: number, operator: string, right: number): boolean | null {
  switch (operator) {
    case '==':
      return left === right
    case '!=':
      return left !== right
    case '<':
      return left < right
    case '>':
      return left > right
    case '<=':
      return left <= right
    case '>=':
      return left >= right
    default:
      return null
  }
}

/** Thrown to unwind to the top when the run needs a choice it was not given. */
class NeedsChoice {
  constructor(readonly choice: PlayChoice) {}
}

type Signal =
  | { readonly kind: 'next' }
  | { readonly kind: 'break' | 'continue' | 'return' | 'end' }
  | { readonly kind: 'goto'; readonly label: string; readonly offset: number }

const NEXT: Signal = { kind: 'next' }

export function playScript(
  source: string,
  entry: string,
  start: PlayWorld = EMPTY_WORLD,
  choices: readonly number[] = [],
  file: PoryFile = parsePory(source)
): PlayResult {
  const scripts = new Map<string, Extract<PoryTopLevelNode, { kind: 'script' }>>()
  for (const statement of file.statements)
    if (statement.kind === 'script') scripts.set(statement.name, statement)
  const blocks = textBlocksOf(file)

  const beats: PlayBeat[] = []
  const flags = new Map(start.flags)
  const vars = new Map(start.vars)
  const defeated = new Set(start.defeated)
  let chosen = 0
  let steps = 0
  const world = (): PlayWorld => ({ flags, vars, defeated })

  const choose = (choice: PlayChoice): number => {
    if (chosen < choices.length) {
      const answer = choices[chosen]
      chosen += 1
      beats.push({
        kind: 'chose',
        text: `${choice.prompt} → ${choice.options[answer] ?? answer}`,
        offset: choice.offset
      })
      return answer
    }
    throw new NeedsChoice(choice)
  }

  const holds = (condition: PoryConditionNode | null, offset: number): boolean => {
    const known = evaluate(condition)
    if (known !== null) return known
    return (
      choose({
        prompt: `Is it so that ${describeCondition(condition)}?`,
        options: ['No', 'Yes'],
        offset
      }) === 1
    )
  }

  const evaluate = (condition: PoryConditionNode | null): boolean | null => {
    if (condition === null) return true
    switch (condition.kind) {
      case 'flag':
        return (flags.get(condition.subject) ?? false) !== condition.negated
      case 'defeated':
        return defeated.has(condition.subject) !== condition.negated
      case 'var': {
        const value = vars.get(condition.subject) ?? 0
        if (condition.operator === null) return value !== 0
        const right = numberOf(condition.value)
        return right === null ? null : compare(value, condition.operator, right)
      }
      case 'autovar':
      case 'unknown':
        return null
      case 'and': {
        const left = evaluate(condition.left)
        if (left === false) return false
        const right = evaluate(condition.right)
        if (right === false) return false
        return left === null || right === null ? null : true
      }
      case 'or': {
        const left = evaluate(condition.left)
        if (left === true) return true
        const right = evaluate(condition.right)
        if (right === true) return true
        return left === null || right === null ? null : false
      }
      case 'not': {
        const inner = evaluate(condition.inner)
        return inner === null ? null : !inner
      }
    }
  }

  const effect = (step: PoryStep): void => {
    const description = describeStep(step)
    const text = [description.verb, description.subject, description.detail]
      .filter(Boolean)
      .join(' ')
    beats.push({ kind: 'effect', text, tone: description.tone, offset: step.span.start })
  }

  const say = (step: PoryStep, index = 0): void => {
    const text = stepTexts(source, step, blocks)[index]
    if (text === undefined) {
      beats.push({
        kind: 'note',
        text: 'Says something this file does not hold.',
        offset: step.span.start
      })
      return
    }
    beats.push({ kind: 'say', text: text.value, form: text.form, offset: step.span.start })
  }

  const yesNo = (offset: number): void => {
    const answer = choose({ prompt: 'Yes or no?', options: ['No', 'Yes'], offset })
    vars.set('VAR_RESULT', answer)
  }

  const command = (step: Extract<PoryStep, { kind: 'command' }>): Signal => {
    const arg = (index: number): string => step.args[index]?.text ?? ''
    const name = step.name
    const offset = step.span.start
    if (name === 'end') return { kind: 'end' }
    if (name === 'return') return { kind: 'return' }
    if (name === 'goto') return { kind: 'goto', label: arg(0), offset }
    if (name === 'call') {
      const signal = run(arg(0), offset)
      return signal.kind === 'end' ? signal : NEXT
    }
    const conditional = /^(goto|call)_if_(\w+)$/u.exec(name)
    if (conditional !== null) {
      const [, how, test] = conditional
      const label = arg(step.args.length - 1)
      let result: boolean | null = null
      if (test === 'set' || test === 'unset') {
        result = (flags.get(arg(0)) ?? false) === (test === 'set')
      } else if (test === 'defeated' || test === 'not_defeated') {
        result = defeated.has(arg(0)) === (test === 'defeated')
      } else {
        const operators: Readonly<Record<string, string>> = {
          eq: '==',
          ne: '!=',
          lt: '<',
          gt: '>',
          le: '<=',
          ge: '>='
        }
        const right = numberOf(arg(1))
        if (operators[test] !== undefined && right !== null)
          result = compare(vars.get(arg(0)) ?? 0, operators[test], right)
      }
      const taken =
        result ??
        choose({
          prompt: `Does ${name}(${step.args
            .slice(0, -1)
            .map((a) => a.text)
            .join(', ')}) go to ${label}?`,
          options: ['No', 'Yes'],
          offset
        }) === 1
      if (!taken) return NEXT
      if (how === 'goto') return { kind: 'goto', label, offset }
      const signal = run(label, offset)
      return signal.kind === 'end' ? signal : NEXT
    }
    if (name === 'msgbox' || name === 'message' || name === 'messageautoscroll') {
      say(step)
      if (arg(1) === 'MSGBOX_YESNO') yesNo(offset)
      return NEXT
    }
    if (name === 'yesnobox') {
      yesNo(offset)
      return NEXT
    }
    if (name.startsWith('trainerbattle')) {
      const trainer = arg(0)
      if (defeated.has(trainer)) {
        beats.push({ kind: 'note', text: `${trainer} is already beaten, so no battle.`, offset })
        return NEXT
      }
      const texts = stepTexts(source, step, blocks)
      if (texts.length > 1) say(step, 0)
      effect(step)
      say(step, texts.length > 1 ? 1 : 0)
      defeated.add(trainer)
      beats.push({ kind: 'note', text: `You win: ${trainer} is now beaten.`, offset })
      // A script to go on to after the battle is the last argument that is a
      // bare label; without one, the game ends the script here.
      const after = step.args
        .slice(1)
        .find((argument) => argument.kind === 'value' && scripts.has(argument.text))
      return after === undefined ? { kind: 'end' } : { kind: 'goto', label: after.text, offset }
    }
    if (name === 'setflag' || name === 'clearflag') flags.set(arg(0), name === 'setflag')
    else if (name === 'setvar') {
      const value = numberOf(arg(1))
      if (value === null) vars.delete(arg(0))
      else vars.set(arg(0), value)
    } else if (name === 'addvar' || name === 'subvar') {
      const by = numberOf(arg(1))
      const current = vars.get(arg(0)) ?? 0
      if (by !== null) vars.set(arg(0), current + (name === 'addvar' ? by : -by))
    } else if (name === 'copyvar') {
      const from = vars.get(arg(1))
      if (from === undefined) vars.delete(arg(0))
      else vars.set(arg(0), from)
    } else if (name === 'specialvar') {
      // Whatever the special answers is not known here; a later test of it asks.
      vars.delete(arg(0))
    }
    if (!SILENT.has(name)) effect(step)
    if (name.startsWith('warp')) return { kind: 'end' }
    return NEXT
  }

  const block = (list: readonly PoryStep[]): Signal => {
    for (const step of list) {
      steps += 1
      if (steps > STEP_LIMIT) throw new Error('step limit')
      const signal = one(step)
      if (signal.kind !== 'next') return signal
    }
    return NEXT
  }

  const one = (step: PoryStep): Signal => {
    switch (step.kind) {
      case 'command':
        return command(step)
      case 'if': {
        for (const branch of step.branches) {
          if (branch.condition === null || holds(branch.condition, branch.span.start))
            return block(branch.body.steps)
        }
        return NEXT
      }
      case 'while':
      case 'do-while': {
        for (let round = 0; ; round += 1) {
          if (round >= LOOP_LIMIT) {
            beats.push({
              kind: 'note',
              text: `Stopped after ${LOOP_LIMIT} rounds of this loop.`,
              offset: step.span.start
            })
            return { kind: 'end' }
          }
          if (
            step.kind === 'while' &&
            step.condition !== null &&
            !holds(step.condition, step.span.start)
          )
            return NEXT
          const signal = block(step.body.steps)
          if (signal.kind === 'break') return NEXT
          if (signal.kind !== 'next' && signal.kind !== 'continue') return signal
          if (step.kind === 'do-while' && !holds(step.condition, step.span.start)) return NEXT
        }
      }
      case 'switch': {
        const subject = /^var\s*\(\s*([^)]+?)\s*\)$/u.exec(step.operand)?.[1] ?? null
        const value = subject === null ? null : (vars.get(subject) ?? null)
        const known = step.cases.map((entry) =>
          entry.value === null ? null : numberOf(entry.value)
        )
        let start = -1
        if (
          value !== null &&
          known.every((entry, index) => entry !== null || step.cases[index].value === null)
        ) {
          start = known.findIndex((entry) => entry === value)
          if (start === -1) start = step.cases.findIndex((entry) => entry.value === null)
        } else {
          start = choose({
            prompt: `Which case of ${subject ?? step.operand}?`,
            options: step.cases.map((entry) => entry.value ?? 'default'),
            offset: step.span.start
          })
        }
        if (start === -1) return NEXT
        // As poryscript compiles it: an empty case shares the body of the
        // next case that has one, and a case with a body never runs on into
        // the next — each ends by going past the switch.
        const body = step.cases.slice(start).find((entry) => entry.steps.length > 0)
        if (body === undefined) return NEXT
        const signal = block(body.steps)
        return signal.kind === 'break' ? NEXT : signal
      }
      case 'break':
      case 'continue':
        return { kind: step.kind }
      case 'opaque':
        beats.push({
          kind: 'note',
          text: 'A poryswitch, which this does not play.',
          offset: step.span.start
        })
        return NEXT
      default:
        return NEXT
    }
  }

  /** Runs one script by name; its `end`, a `return`, or its last step. */
  const run = (label: string, offset: number): Signal => {
    const script = scripts.get(label)
    if (script === undefined) {
      beats.push({
        kind: 'note',
        text: `Goes to ${label}, which is not in this file: the play stops here.`,
        offset
      })
      return { kind: 'end' }
    }
    const signal = block(script.body.steps)
    if (signal.kind === 'goto') return follow(signal)
    return signal
  }

  // A goto is a tail jump: it never comes back, so it is followed in a loop
  // rather than by recursion.
  const follow = (signal: Extract<Signal, { kind: 'goto' }>): Signal => {
    let next: Signal = signal
    let jumps = 0
    while (next.kind === 'goto') {
      jumps += 1
      if (jumps > LOOP_LIMIT) {
        beats.push({
          kind: 'note',
          text: 'Stopped: these scripts go to each other without end.',
          offset: next.offset
        })
        return { kind: 'end' }
      }
      const script = scripts.get(next.label)
      if (script === undefined) {
        beats.push({
          kind: 'note',
          text: `Goes to ${next.label}, which is not in this file: the play stops here.`,
          offset: next.offset
        })
        return { kind: 'end' }
      }
      next = block(script.body.steps)
    }
    return next
  }

  try {
    const signal = run(entry, scripts.get(entry)?.span.start ?? 0)
    return {
      beats,
      pending: null,
      ending:
        scripts.get(entry) === undefined
          ? 'There is no such script.'
          : signal.kind === 'end'
            ? 'The script ends.'
            : 'The script runs off its last step.',
      world: world()
    }
  } catch (cause) {
    if (cause instanceof NeedsChoice)
      return { beats, pending: cause.choice, ending: null, world: world() }
    if (cause instanceof Error && cause.message === 'step limit') {
      beats.push({ kind: 'note', text: `Stopped after ${STEP_LIMIT} steps.`, offset: 0 })
      return { beats, pending: null, ending: 'Stopped.', world: world() }
    }
    throw cause
  }
}

/** The flags, variables and trainers a script's conditions read, for choosing a starting world. */
export function playInputs(
  file: PoryFile,
  entry: string
): {
  readonly flags: readonly string[]
  readonly vars: readonly string[]
  readonly trainers: readonly string[]
} {
  const flags = new Set<string>()
  const vars = new Set<string>()
  const trainers = new Set<string>()
  const scripts = new Map<string, Extract<PoryTopLevelNode, { kind: 'script' }>>()
  for (const statement of file.statements)
    if (statement.kind === 'script') scripts.set(statement.name, statement)
  const seen = new Set<string>()
  const condition = (node: PoryConditionNode | null): void => {
    if (node === null) return
    if (node.kind === 'flag') flags.add(node.subject)
    else if (node.kind === 'defeated') trainers.add(node.subject)
    else if (node.kind === 'var' && node.subject !== 'VAR_RESULT') vars.add(node.subject)
    else if (node.kind === 'and' || node.kind === 'or') {
      condition(node.left)
      condition(node.right)
    } else if (node.kind === 'not') condition(node.inner)
  }
  const walk = (steps: readonly PoryStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'if')
        step.branches.forEach((branch) => {
          condition(branch.condition)
          walk(branch.body.steps)
        })
      if (step.kind === 'while' || step.kind === 'do-while') {
        condition(step.condition)
        walk(step.body.steps)
      }
      if (step.kind === 'switch') {
        const subject = /^var\s*\(\s*([^)]+?)\s*\)$/u.exec(step.operand)?.[1]
        if (subject !== undefined && subject !== 'VAR_RESULT') vars.add(subject)
        step.cases.forEach((entry) => walk(entry.steps))
      }
      if (step.kind !== 'command') continue
      const test = /^(?:goto|call)_if_(\w+)$/u.exec(step.name)?.[1]
      const first = step.args[0]?.text
      if (test !== undefined && first !== undefined) {
        if (test === 'set' || test === 'unset') flags.add(first)
        else if (test === 'defeated' || test === 'not_defeated') trainers.add(first)
        else if (first !== 'VAR_RESULT') vars.add(first)
      }
      if (step.name.startsWith('trainerbattle') && first !== undefined) trainers.add(first)
      const target = /^(goto|call)(_if_\w+)?$/u.test(step.name)
        ? step.args[step.args.length - 1]?.text
        : undefined
      if (target !== undefined && !seen.has(target) && scripts.has(target)) {
        seen.add(target)
        walk(scripts.get(target)?.body.steps ?? [])
      }
    }
  }
  seen.add(entry)
  walk(scripts.get(entry)?.body.steps ?? [])
  return { flags: [...flags], vars: [...vars], trainers: [...trainers] }
}
