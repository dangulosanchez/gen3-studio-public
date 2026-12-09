import type { PoryArgument, PoryTopLevelNode } from '@gen3/rom-scripts'

/**
 * A movement as a list of steps, read from and written back to poryscript.
 *
 * Two places hold one: an inline `moves(walk_up * 2, face_left)` argument,
 * and a `movement Name { walk_up * 2 face_left }` block. Both are a list of
 * movement macros with an optional repeat count, and both are edited as that
 * list — the editor never sees the spelling — and written back in the
 * spelling each already uses: `moves(a * 2, b)` inline, one macro per line in
 * a block. Anything the list cannot say (a `poryswitch` in a block) is left
 * for Source.
 */

export interface MovementStep {
  readonly name: string
  readonly count: number
}

/** `moves(walk_up * 2, face_left)` → its steps. Separators may be commas or spaces. */
export function parseMoves(text: string): MovementStep[] {
  const inner = text.replace(/^\s*moves\s*\(/u, '').replace(/\)\s*$/u, '')
  const steps: MovementStep[] = []
  const pattern = /([A-Za-z_][A-Za-z0-9_]*)(?:\s*\*\s*(\d+))?/gu
  for (const match of inner.matchAll(pattern)) {
    steps.push({ name: match[1], count: match[2] === undefined ? 1 : Number(match[2]) })
  }
  return steps
}

export function renderMoves(steps: readonly MovementStep[]): string {
  return `moves(${steps.map(renderStep).join(', ')})`
}

const renderStep = (step: MovementStep): string =>
  step.count > 1 ? `${step.name} * ${step.count}` : step.name

/** The file with an inline `moves(…)` argument rewritten from a list. */
export function replaceMoves(
  source: string,
  argument: PoryArgument,
  steps: readonly MovementStep[]
): string {
  return source.slice(0, argument.span.start) + renderMoves(steps) + source.slice(argument.span.end)
}

/**
 * The file with a `movement` block's body rewritten from a list, one macro per
 * line at the block's own indentation. The braces and the name stay where
 * they are; only what is between them changes.
 */
export function replaceMovementBlock(
  source: string,
  block: Extract<PoryTopLevelNode, { kind: 'movement' }>,
  steps: readonly MovementStep[]
): string {
  const open = source.indexOf('{', block.span.start)
  const close = block.span.end - 1
  if (open === -1 || source[close] !== '}') return source
  const first = block.steps[0]
  const indent =
    first === undefined
      ? '    '
      : source.slice(source.lastIndexOf('\n', first.span.start - 1) + 1, first.span.start)
  const body =
    steps.length === 0 ? '\n' : `\n${steps.map((step) => indent + renderStep(step)).join('\n')}\n`
  return source.slice(0, open + 1) + body + source.slice(close)
}

/**
 * Appends a step, folding it into the last one when it is the same macro —
 * pressing "walk up" three times is `walk_up * 3`, which is how anybody would
 * write it by hand.
 */
export function appendMovement(steps: readonly MovementStep[], name: string): MovementStep[] {
  const last = steps[steps.length - 1]
  if (last !== undefined && last.name === name) {
    return [...steps.slice(0, -1), { name, count: last.count + 1 }]
  }
  return [...steps, { name, count: 1 }]
}

export type Direction = 'up' | 'down' | 'left' | 'right'

/** Which way a movement faces or goes, when its name says: for the chip's arrow. */
export function directionOf(name: string): Direction | null {
  const match = /(?:^|_)(up|down|left|right)(?:_|$)/u.exec(name)
  return match === null ? null : (match[1] as Direction)
}

/**
 * The D-pad's four verbs, spelled as this project's macros spell them, when
 * it declares them: `walk_up`, `face_up`, `jump_up`… A project that renamed
 * them simply gets fewer buttons, and the full list is still there.
 */
export function directional(
  actions: readonly string[],
  verb: string
): Partial<Record<Direction, string>> {
  const found: Partial<Record<Direction, string>> = {}
  for (const direction of ['up', 'down', 'left', 'right'] as const) {
    const name = `${verb}_${direction}`
    if (actions.includes(name)) found[direction] = name
  }
  return found
}
