import type {
  PoryArgument,
  PoryConditionNode,
  PoryFile,
  PoryStep,
  PoryTopLevelNode
} from '@gen3/rom-scripts'
import { asQuotedPieces, autoStringValue, toAutoString } from '@gen3/rom-text'

/**
 * What each step of a script *does*, in words — the model under the Outline.
 *
 * The outline is a reading of the file, not a second copy of it: every step
 * here is a parsed statement with its offsets, described so a person can see
 * "Says …", "If FLAG_BADGE01_GET is set", "Gives 2 × ITEM_POTION" at a glance,
 * and every edit made through it is a splice of the characters that statement
 * occupies. Constants are shown as the constants they are — they are the
 * author's own vocabulary, and a prettified name that did not match the file
 * would be one more thing to translate back.
 */

export type StepTone =
  | 'say'
  | 'flow'
  | 'battle'
  | 'item'
  | 'flag'
  | 'move'
  | 'warp'
  | 'sound'
  | 'quiet'
  | 'label'
  | 'comment'
  | 'other'

export interface StepDescription {
  readonly tone: StepTone
  /** The verb, capitalised: "Says", "Sets", "Goes to". */
  readonly verb: string
  /** What it acts on, as written: a constant, a label, a count. */
  readonly subject: string
  /** Anything else worth reading at a glance. */
  readonly detail: string
}

/** The words a step shows, and where they are written. */
export interface StepText {
  readonly argument: PoryArgument
  /** Escaped value: `Hi!\nThere.` — a multi-line string read as its lexer reads it. */
  readonly value: string
  readonly form: 'plain' | 'format' | 'auto'
  /** Which role the words play: what is said, a trainer's challenge, … */
  readonly role: string
  /** Set when the words live in a `text` block this argument names. */
  readonly block: Extract<PoryTopLevelNode, { kind: 'text' }> | null
}

const MSGBOX_KINDS: Readonly<Record<string, string>> = {
  MSGBOX_NPC: 'locks, faces the player, releases',
  MSGBOX_SIGN: 'a sign',
  MSGBOX_DEFAULT: '',
  MSGBOX_YESNO: 'asks yes or no',
  MSGBOX_AUTOCLOSE: 'closes itself',
  MSGBOX_GETPOINTS: 'points'
}

/**
 * Steps that only hold the scene still or let it go — shown, but quietly, and
 * in words: the macro is one click away in the source.
 */
const QUIET: Readonly<Record<string, string>> = {
  lock: 'Hold them still',
  lockall: 'Hold everyone still',
  faceplayer: 'Face the player',
  release: 'Let them go',
  releaseall: 'Let everyone go',
  end: 'End',
  return: 'Return',
  waitmessage: 'Wait for the text',
  closemessage: 'Close the box',
  waitmovement: 'Wait for movement',
  waitstate: 'Wait for it to finish',
  waitse: 'Wait for the sound',
  waitfanfare: 'Wait for the fanfare',
  waitbuttonpress: 'Wait for a button',
  delay: 'Wait'
}

/** Who a movement moves, in words where the id is the player or a bare number. */
function mover(id: string): string {
  if (id === 'OBJ_EVENT_ID_PLAYER') return 'the player'
  if (id === 'OBJ_EVENT_ID_CAMERA') return 'the camera'
  if (/^\d+$/u.test(id)) return `object ${id}`
  return id
}

const TRAINER_ROLES = ['challenge', 'on losing', 'when you have one Pokémon', 'afterwards']

function argText(step: Extract<PoryStep, { kind: 'command' }>, index: number): string {
  return step.args[index]?.text ?? ''
}

export function describeStep(step: PoryStep): StepDescription {
  switch (step.kind) {
    case 'comment':
      return {
        tone: 'comment',
        verb: '',
        subject: step.text.replace(/^(#|\/\/)\s?/u, ''),
        detail: ''
      }
    case 'label':
      return { tone: 'label', verb: 'Label', subject: step.name, detail: step.scope ?? '' }
    case 'if':
      return {
        tone: 'flow',
        verb: 'If',
        subject: describeCondition(step.branches[0].condition),
        detail: ''
      }
    case 'while':
      return {
        tone: 'flow',
        verb: step.condition === null ? 'Repeat' : 'Repeat while',
        subject:
          step.condition === null
            ? 'until something breaks out'
            : describeCondition(step.condition),
        detail: ''
      }
    case 'do-while':
      return {
        tone: 'flow',
        verb: 'Do, then repeat while',
        subject: describeCondition(step.condition),
        detail: ''
      }
    case 'switch': {
      // A switch on VAR_RESULT is, almost always, on what was just answered.
      const subject = switchSubject(step.operand)
      return subject === 'VAR_RESULT'
        ? { tone: 'flow', verb: 'Depending on the answer', subject: '', detail: '' }
        : { tone: 'flow', verb: 'Depending on', subject, detail: '' }
    }
    case 'break':
      return { tone: 'flow', verb: 'Stop repeating', subject: '', detail: '' }
    case 'continue':
      return { tone: 'flow', verb: 'Start the next round', subject: '', detail: '' }
    case 'opaque':
      return { tone: 'other', verb: 'poryswitch', subject: '', detail: 'written by hand' }
    case 'command':
      return describeCommand(step)
  }
}

function describeCommand(step: Extract<PoryStep, { kind: 'command' }>): StepDescription {
  const name = step.name
  const arg = (index: number): string => argText(step, index)
  if (name === 'msgbox' || name === 'message' || name === 'messageautoscroll') {
    const kind = arg(1)
    return {
      tone: 'say',
      verb: kind === 'MSGBOX_YESNO' ? 'Asks' : kind === 'MSGBOX_SIGN' ? 'Reads' : 'Says',
      subject: '',
      detail: MSGBOX_KINDS[kind] ?? kind
    }
  }
  if (name.startsWith('trainerbattle')) {
    return {
      tone: 'battle',
      verb: 'Battles',
      subject: arg(0),
      detail: name.replace(/^trainerbattle_?/u, '')
    }
  }
  if (name === 'setflag' || name === 'clearflag') {
    return {
      tone: 'flag',
      verb: name === 'setflag' ? 'Sets' : 'Clears',
      subject: arg(0),
      detail: ''
    }
  }
  if (name === 'setvar')
    return { tone: 'flag', verb: 'Sets', subject: arg(0), detail: `to ${arg(1)}` }
  if (name === 'addvar')
    return { tone: 'flag', verb: 'Adds', subject: arg(1), detail: `to ${arg(0)}` }
  if (name === 'subvar')
    return { tone: 'flag', verb: 'Takes', subject: arg(1), detail: `from ${arg(0)}` }
  if (name === 'copyvar')
    return { tone: 'flag', verb: 'Copies', subject: arg(1), detail: `into ${arg(0)}` }
  if (name === 'giveitem' || name === 'finditem' || name === 'removeitem' || name === 'additem') {
    const count = arg(1)
    const verbs: Record<string, string> = {
      giveitem: 'Gives',
      finditem: 'Finds',
      removeitem: 'Takes away',
      additem: 'Adds to the bag'
    }
    return {
      tone: 'item',
      verb: verbs[name],
      subject: arg(0),
      detail: count && count !== '1' ? `× ${count}` : ''
    }
  }
  if (name === 'givemon' || name === 'giveegg') {
    return {
      tone: 'item',
      verb: name === 'giveegg' ? 'Gives an egg of' : 'Gives',
      subject: arg(0),
      detail: name === 'givemon' && arg(1) ? `level ${arg(1)}` : ''
    }
  }
  if (name === 'applymovement') {
    const how = step.args[1]
    return {
      tone: 'move',
      verb: 'Moves',
      subject: mover(arg(0)),
      detail: how === undefined ? '' : how.kind === 'moves' ? movesSummary(how.text) : how.text
    }
  }
  if (
    name === 'goto' ||
    name === 'call' ||
    name.startsWith('goto_if') ||
    name.startsWith('call_if')
  ) {
    const conditional = name.includes('_if')
    const target = step.args[step.args.length - 1]?.text ?? ''
    return {
      tone: 'flow',
      verb: name.startsWith('call') ? 'Runs' : 'Goes to',
      subject: target,
      detail: conditional
        ? `${name.replace(/^(goto|call)_/u, '')}(${step.args
            .slice(0, -1)
            .map((a) => a.text)
            .join(', ')})`
        : ''
    }
  }
  if (name.startsWith('warp')) {
    return {
      tone: 'warp',
      verb: 'Warps to',
      subject: arg(0),
      detail: step.args
        .slice(1)
        .map((a) => a.text)
        .join(', ')
    }
  }
  if (
    name === 'playse' ||
    name === 'playbgm' ||
    name === 'playfanfare' ||
    name === 'playmoncry' ||
    name === 'fadedefaultbgm'
  ) {
    return { tone: 'sound', verb: 'Plays', subject: arg(0), detail: name.replace(/^play/u, '') }
  }
  if (name === 'special' || name === 'specialvar') {
    return {
      tone: 'other',
      verb: 'Runs',
      subject: name === 'special' ? arg(0) : arg(1),
      detail: name === 'specialvar' ? `into ${arg(0)}` : ''
    }
  }
  if (Object.hasOwn(QUIET, name)) {
    // `waitmovement(0)` waits for every movement; the 0 says nothing.
    const args = step.args
      .map((a) => a.text)
      .filter((text) => !(name === 'waitmovement' && text === '0'))
    return {
      tone: 'quiet',
      verb: QUIET[name],
      subject: args.join(', '),
      detail: name === 'delay' && args.length > 0 ? 'frames' : ''
    }
  }
  return { tone: 'other', verb: name, subject: step.args.map((a) => a.text).join(', '), detail: '' }
}

/** `moves(walk_up * 2, face_left)` → `walk up ×2, face left`. */
export function movesSummary(text: string): string {
  const inner = text.replace(/^moves\s*\(/u, '').replace(/\)\s*$/u, '')
  return inner
    .split(/[\s,]+(?![*\d])/u)
    .join(' ')
    .replace(/\s*\*\s*(\d+)/gu, ' ×$1')
    .split(/\s+(?=[a-z])/u)
    .map((part) => part.replace(/_/gu, ' '))
    .join(', ')
}

function switchSubject(operand: string): string {
  const variable = /^var\s*\(\s*([^)]+?)\s*\)$/u.exec(operand)
  return variable === null ? operand : variable[1]
}

const COMPARISONS: Readonly<Record<string, string>> = {
  '==': 'is',
  '!=': 'is not',
  '<': 'is below',
  '>': 'is above',
  '<=': 'is at most',
  '>=': 'is at least'
}

/** A condition as a sentence: `FLAG_BADGE01_GET is set and TRAINER_CALVIN_1 is not beaten`. */
export function describeCondition(condition: PoryConditionNode | null): string {
  if (condition === null) return ''
  switch (condition.kind) {
    case 'flag':
      return `${condition.subject} is ${condition.negated ? 'not set' : 'set'}`
    case 'defeated':
      return `${condition.subject} is ${condition.negated ? 'not beaten' : 'beaten'}`
    case 'var': {
      if (condition.subject === 'VAR_RESULT' && condition.operator === '==') {
        if (condition.value === 'YES' || condition.value === 'TRUE') return 'they said yes'
        if (condition.value === 'NO' || condition.value === 'FALSE') return 'they said no'
      }
      if (condition.operator === null) return `${condition.subject} is not 0`
      return `${condition.subject} ${COMPARISONS[condition.operator] ?? condition.operator} ${condition.value ?? ''}`
    }
    case 'autovar': {
      const call = `${condition.command}(${condition.args.join(', ')})`
      if (condition.operator === null) return call
      return `${call} ${COMPARISONS[condition.operator] ?? condition.operator} ${condition.value ?? ''}`
    }
    case 'and':
      return `${describeCondition(condition.left)} and ${describeCondition(condition.right)}`
    case 'or':
      return `${describeCondition(condition.left)} or ${describeCondition(condition.right)}`
    case 'not':
      return `not (${describeCondition(condition.inner)})`
    case 'unknown':
      return condition.text
  }
}

/** The text blocks a file declares, by name, so a step naming one can show it. */
export function textBlocksOf(
  file: PoryFile
): ReadonlyMap<string, Extract<PoryTopLevelNode, { kind: 'text' }>> {
  const blocks = new Map<string, Extract<PoryTopLevelNode, { kind: 'text' }>>()
  for (const statement of file.statements) {
    if (statement.kind === 'text') blocks.set(statement.name, statement)
  }
  return blocks
}

/** The words a step shows — inline, in `format()`, or in a `text` block it names. */
export function stepTexts(
  source: string,
  step: PoryStep,
  blocks: ReadonlyMap<string, Extract<PoryTopLevelNode, { kind: 'text' }>>
): StepText[] {
  if (step.kind !== 'command') return []
  const trainer = step.name.startsWith('trainerbattle')
  const shows =
    trainer ||
    step.name === 'msgbox' ||
    step.name === 'message' ||
    step.name === 'messageautoscroll'
  if (!shows) return []
  const texts: StepText[] = []
  step.args.forEach((argument, index) => {
    const role = trainer ? (TRAINER_ROLES[texts.length] ?? 'words') : 'what is said'
    if (argument.kind === 'text' || argument.kind === 'format') {
      texts.push({ ...readText(source, argument), role, block: null })
      return
    }
    // In a trainer battle only the arguments after the trainer can be words.
    if (argument.kind === 'value' && (!trainer || index > 0)) {
      const block = blocks.get(argument.text)
      if (block?.value)
        texts.push({ ...readText(source, block.value), argument: block.value, role, block })
    }
  })
  return texts
}

/** A `text` block's own words, for when the block itself is what was chosen. */
export function textBlockWords(
  source: string,
  block: Extract<PoryTopLevelNode, { kind: 'text' }>
): StepText | null {
  if (block.value === null) return null
  return { ...readText(source, block.value), argument: block.value, role: 'the words', block }
}

function readText(source: string, argument: PoryArgument): Omit<StepText, 'role' | 'block'> {
  const pieces = argument.pieces.map((piece) => source.slice(piece.start, piece.end))
  const joined = pieces.join('')
  const auto = argument.kind === 'text' && pieces.length === 1 && /[\r\n]/u.test(joined)
  return {
    argument,
    value: auto ? autoStringValue(joined) : joined,
    form: argument.kind === 'format' ? 'format' : auto ? 'auto' : 'plain'
  }
}

/**
 * The file with one step's words replaced, and nothing else retyped: the
 * characters from the first piece's opening quote to the last piece's closing
 * one, written back in the form they came out in — one quoted piece per line
 * of the box when that is how they were written, a multi-line string when
 * that is what it was and the lexer would read the edit back the same.
 */
export function replaceStepText(source: string, text: StepText, value: string): string {
  const pieces = text.argument.pieces
  if (pieces.length === 0) return source
  const open = pieces[0].start - 1
  const close = pieces[pieces.length - 1].end + 1
  const lineStart = source.lastIndexOf('\n', open - 1) + 1
  const underQuote = source.slice(lineStart, open).replace(/[^\t]/gu, ' ')
  let written: string
  if (text.form === 'auto') {
    written = `"${toAutoString(value, `${underQuote} `) ?? value}"`
  } else if (pieces.length > 1 && text.form === 'plain') {
    written = asQuotedPieces(value, underQuote)
  } else {
    written = `"${value}"`
  }
  return source.slice(0, open) + written + source.slice(close)
}

// ─── Step forms ────────────────────────────────────────────────────────────

export interface ParameterSignature {
  readonly name: string
  readonly required: boolean
  readonly defaultValue: string | null
}

/** What a parameter takes, and so which control edits it. */
export type ParameterKind =
  | { readonly kind: 'constant'; readonly prefix: string }
  | { readonly kind: 'script-label' }
  | { readonly kind: 'movement-label' }
  | { readonly kind: 'text' }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'number' }
  | { readonly kind: 'free' }

const SONG_COMMANDS = /^(playbgm|playfanfare|fadenewbgm|savebgm|fadeoutbgm|setrespawn)$/u

/**
 * From a macro's parameter name to what it takes. The project's macros name
 * their parameters well enough (`flag`, `item`, `trainer`, `species`,
 * `localId`, `dest`) that one reading serves 400 commands; the few names that
 * mean different things in different commands are told apart by the command.
 */
export function parameterKind(command: string, parameter: ParameterSignature): ParameterKind {
  const name = parameter.name.toLowerCase()
  const fallback = parameter.defaultValue ?? ''
  if (fallback === 'TRUE' || fallback === 'FALSE') return { kind: 'boolean' }
  if (/text$|^msg$/u.test(name)) return { kind: 'text' }
  if (name === 'movements') return { kind: 'movement-label' }
  if (name.includes('flag')) return { kind: 'constant', prefix: 'FLAG_' }
  if (name === 'item') return { kind: 'constant', prefix: 'ITEM_' }
  if (name === 'species') return { kind: 'constant', prefix: 'SPECIES_' }
  if (name === 'trainer') return { kind: 'constant', prefix: 'TRAINER_' }
  if (name === 'move' || /^move\d$/u.test(name)) return { kind: 'constant', prefix: 'MOVE_' }
  if (name === 'localid') return { kind: 'constant', prefix: 'LOCALID_' }
  if (name === 'map' && command !== 'applymovement') return { kind: 'constant', prefix: 'MAP_' }
  if (name === 'type' && command.startsWith('msgbox'))
    return { kind: 'constant', prefix: 'MSGBOX_' }
  if (name === 'song' || name === 'music') {
    return {
      kind: 'constant',
      prefix:
        command === 'playse' || command === 'waitse'
          ? 'SE_'
          : SONG_COMMANDS.test(command)
            ? 'MUS_'
            : 'SE_'
    }
  }
  if (
    (name === 'dest' || name === 'destination' || name === 'script' || name === 'pointer') &&
    /^(goto|call)/u.test(command)
  ) {
    return { kind: 'script-label' }
  }
  if (
    name === 'destination' ||
    name === 'source' ||
    name === 'var' ||
    name === 'variable' ||
    name === 'dest'
  ) {
    return /var/u.test(command) ||
      /^(setvar|addvar|subvar|copyvar|setorcopyvar|random|specialvar)$/u.test(command)
      ? { kind: 'constant', prefix: 'VAR_' }
      : { kind: 'free' }
  }
  if (/^(amount|count|quantity|level|x|y|value|frames|time|index|slot|delay)$/u.test(name))
    return { kind: 'number' }
  return { kind: 'free' }
}

/**
 * The file with one argument of a command replaced — or supplied, when the
 * command stops short of it — and nothing else retyped. A missing argument
 * before it is filled with its default, since poryscript's arguments are
 * positional; a command written without parentheses gets them.
 */
export function replaceArgument(
  source: string,
  step: Extract<PoryStep, { kind: 'command' }>,
  index: number,
  value: string,
  parameters: readonly ParameterSignature[]
): string {
  const existing = step.args[index]
  if (existing !== undefined) {
    return source.slice(0, existing.span.start) + value + source.slice(existing.span.end)
  }
  const filled: string[] = []
  for (let position = step.args.length; position < index; position += 1) {
    filled.push(parameters[position]?.defaultValue ?? '0')
  }
  filled.push(value)
  if (!step.parenthesised) {
    const at = step.span.end
    return `${source.slice(0, at)}(${filled.join(', ')})${source.slice(at)}`
  }
  // Before the closing parenthesis, which is the step's last character.
  const close = step.span.end - 1
  const separator = step.args.length > 0 ? ', ' : ''
  return source.slice(0, close) + separator + filled.join(', ') + source.slice(close)
}

/** Labels a script can go to or call, and movements it can apply, declared in this file. */
export function labelsOf(file: PoryFile): {
  scripts: readonly string[]
  movements: readonly string[]
} {
  const scripts: string[] = []
  const movements: string[] = []
  const walk = (steps: readonly PoryStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'label') scripts.push(step.name)
      if (step.kind === 'if') step.branches.forEach((branch) => walk(branch.body.steps))
      if (step.kind === 'while' || step.kind === 'do-while') walk(step.body.steps)
      if (step.kind === 'switch') step.cases.forEach((entry) => walk(entry.steps))
    }
  }
  for (const statement of file.statements) {
    if (statement.kind === 'script') {
      scripts.push(statement.name)
      walk(statement.body.steps)
    }
    if (statement.kind === 'movement') movements.push(statement.name)
  }
  return { scripts, movements }
}

// ─── Adding, removing and moving steps ─────────────────────────────────────

/**
 * The lines a step occupies, when it has them to itself: from the start of
 * its first line to after the newline that ends its last. Null when
 * something else shares one of those lines (`lock faceplayer`), where only
 * the step's own characters can be taken out.
 */
function ownLines(source: string, step: PoryStep): { start: number; end: number } | null {
  const start = source.lastIndexOf('\n', step.span.start - 1) + 1
  const newline = source.indexOf('\n', step.span.end)
  const end = newline === -1 ? source.length : newline + 1
  const before = source.slice(start, step.span.start)
  const after = source.slice(step.span.end, newline === -1 ? source.length : newline)
  if (before.trim() !== '' || (after.trim() !== '' && !/^\s*(#|\/\/)/u.test(after))) return null
  return { start, end }
}

/** The indentation a new step in this block gets: its siblings', or one level in from the brace. */
export function blockIndent(source: string, steps: readonly PoryStep[], open: number): string {
  const sibling = steps.find((step) => step.kind !== 'label')
  if (sibling !== undefined) {
    const lineStart = source.lastIndexOf('\n', sibling.span.start - 1) + 1
    return source.slice(lineStart, sibling.span.start).replace(/\S.*$/u, '')
  }
  const lineStart = source.lastIndexOf('\n', open - 1) + 1
  const outer = /^[ \t]*/u.exec(source.slice(lineStart))?.[0] ?? ''
  return `${outer}    `
}

/**
 * The file with `text` (one or more lines, unindented) inserted as the
 * `index`th step of a block — before the step now there, or after the last,
 * or just inside an empty block's brace — indented like its siblings.
 * Returns where the new step starts, so it can be opened.
 */
export function insertStep(
  source: string,
  block: { readonly steps: readonly PoryStep[]; readonly open: number; readonly close: number },
  index: number,
  text: string
): { source: string; at: number } {
  const indent = blockIndent(source, block.steps, block.open)
  const lines = `${text
    .split('\n')
    .map((line) => (line === '' ? '' : indent + line))
    .join('\n')}\n`
  const next = block.steps[index]
  if (next !== undefined) {
    const lineStart = source.lastIndexOf('\n', next.span.start - 1) + 1
    return {
      source: source.slice(0, lineStart) + lines + source.slice(lineStart),
      at: lineStart + indent.length
    }
  }
  const last = block.steps[block.steps.length - 1]
  if (last !== undefined) {
    const newline = source.indexOf('\n', last.span.end)
    const at = newline === -1 ? source.length : newline + 1
    const prefix = newline === -1 ? '\n' : ''
    return {
      source: source.slice(0, at) + prefix + lines + source.slice(at),
      at: at + prefix.length + indent.length
    }
  }
  // An empty block: after its `{`, on a line of its own, before the `}`.
  const afterBrace = block.open + 1
  const closeLineStart = source.lastIndexOf('\n', block.close - 1) + 1
  const closeOnOwnLine =
    source.slice(closeLineStart, block.close).trim() === '' && closeLineStart > afterBrace
  if (closeOnOwnLine) {
    return {
      source: source.slice(0, closeLineStart) + lines + source.slice(closeLineStart),
      at: closeLineStart + indent.length
    }
  }
  const outer = indent.slice(0, Math.max(0, indent.length - 4))
  const inserted = `\n${lines}${outer}`
  return {
    source: source.slice(0, afterBrace) + inserted + source.slice(block.close),
    at: afterBrace + 1 + indent.length
  }
}

/**
 * The same, for a `switch` case, which has no braces: among its steps like
 * any block, or — a case that falls through, with none — on the line after
 * its `case X:`, one level in from it.
 */
export function insertInCase(
  source: string,
  entry: { readonly steps: readonly PoryStep[]; readonly colon: number },
  index: number,
  text: string
): { source: string; at: number } {
  if (entry.steps.length > 0) {
    return insertStep(
      source,
      { steps: entry.steps, open: entry.colon, close: entry.colon },
      index,
      text
    )
  }
  const lineStart = source.lastIndexOf('\n', entry.colon - 1) + 1
  const indent = `${/^[ \t]*/u.exec(source.slice(lineStart))?.[0] ?? ''}    `
  const newline = source.indexOf('\n', entry.colon)
  const at = newline === -1 ? source.length : newline + 1
  const lines = `${text
    .split('\n')
    .map((line) => (line === '' ? '' : indent + line))
    .join('\n')}\n`
  const prefix = newline === -1 ? '\n' : ''
  return {
    source: source.slice(0, at) + prefix + lines + source.slice(at),
    at: at + prefix.length + indent.length
  }
}

/** The file without one step: its whole lines when it has them, else just its characters. */
export function removeStep(source: string, step: PoryStep): string {
  const lines = ownLines(source, step)
  if (lines !== null) return source.slice(0, lines.start) + source.slice(lines.end)
  let end = step.span.end
  while (source[end] === ' ' || source[end] === '\t') end += 1
  return source.slice(0, step.span.start) + source.slice(end)
}

/**
 * The file with a step swapped with its neighbour above (`-1`) or below
 * (`+1`) in the same block. Only steps that have their lines to themselves
 * move, which is nearly every step anyone writes; anything else is left.
 */
export function moveStep(
  source: string,
  steps: readonly PoryStep[],
  index: number,
  delta: -1 | 1
): string {
  const other = index + delta
  if (other < 0 || other >= steps.length) return source
  const [first, second] = delta < 0 ? [steps[other], steps[index]] : [steps[index], steps[other]]
  const a = ownLines(source, first)
  const b = ownLines(source, second)
  if (a === null || b === null || a.end > b.start) return source
  const textA = source.slice(a.start, a.end)
  const textB = source.slice(b.start, b.end)
  const between = source.slice(a.end, b.start)
  // A last line without its newline keeps its place at the end of the file.
  const endsWithout = !textB.endsWith('\n')
  const swappedB = endsWithout ? `${textB}\n` : textB
  const swappedA = endsWithout ? textA.replace(/\n$/u, '') : textA
  return source.slice(0, a.start) + swappedB + between + swappedA + source.slice(b.end)
}

export interface StepTemplate {
  readonly id: string
  readonly label: string
  readonly description: string
  /** Poryscript, unindented; placeholders that compile, to be changed in the form. */
  readonly text: string
}

/**
 * What a person reaches for, as the poryscript it is. Every placeholder is a
 * name vanilla and expansion both declare, so the draft still compiles the
 * moment a step is added, and the step opens so it can be made right.
 */
export const STEP_TEMPLATES: readonly StepTemplate[] = [
  {
    id: 'say',
    label: 'Say something',
    description: 'A message box',
    text: 'msgbox("…", MSGBOX_DEFAULT)'
  },
  {
    id: 'ask',
    label: 'Ask yes or no',
    description: 'A question, and what happens on each answer',
    text: 'msgbox("…?", MSGBOX_YESNO)\nif (var(VAR_RESULT) == YES) {\n    msgbox("…")\n} else {\n    msgbox("…")\n}'
  },
  {
    id: 'if-flag',
    label: 'If a flag is set',
    description: 'Do something only once something has happened',
    text: 'if (flag(FLAG_TEMP_1)) {\n    msgbox("…")\n}'
  },
  {
    id: 'set-flag',
    label: 'Set a flag',
    description: 'Remember that this happened',
    text: 'setflag(FLAG_TEMP_1)'
  },
  {
    id: 'clear-flag',
    label: 'Clear a flag',
    description: 'Forget it again',
    text: 'clearflag(FLAG_TEMP_1)'
  },
  {
    id: 'set-var',
    label: 'Set a variable',
    description: 'Store a number',
    text: 'setvar(VAR_TEMP_1, 1)'
  },
  {
    id: 'give-item',
    label: 'Give an item',
    description: 'With the fanfare and message',
    text: 'giveitem(ITEM_POTION)'
  },
  {
    id: 'give-mon',
    label: 'Give a Pokémon',
    description: 'Species and level',
    text: 'givemon(SPECIES_PIKACHU, 5)'
  },
  {
    id: 'battle',
    label: 'Battle a trainer',
    description: 'Their challenge and what they say on losing',
    text: 'trainerbattle_single(TRAINER_NONE, "…", "…")'
  },
  {
    id: 'move',
    label: 'Move someone',
    description: 'Walk or face, then wait for them',
    text: 'applymovement(OBJ_EVENT_ID_PLAYER, moves(walk_up))\nwaitmovement(0)'
  },
  {
    id: 'warp',
    label: 'Warp',
    description: 'To a map, at a position',
    text: 'warp(MAP_LITTLEROOT_TOWN, 0, 0)'
  },
  { id: 'sound', label: 'Play a sound', description: 'A sound effect', text: 'playse(SE_SELECT)' },
  {
    id: 'lock',
    label: 'Lock and face the player',
    description: 'At the start of a conversation',
    text: 'lock\nfaceplayer'
  },
  {
    id: 'release',
    label: 'Release and end',
    description: 'At the end of a conversation',
    text: 'release\nend'
  },
  {
    id: 'goto',
    label: 'Go to another script',
    description: 'And do not come back',
    text: 'goto(Label)'
  }
]
