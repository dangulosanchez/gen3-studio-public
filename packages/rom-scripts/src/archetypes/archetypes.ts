import type { ScriptCommand } from '../commands/decoder'

/**
 * What kind of thing a script *is*.
 *
 * A hacker does not think in `checkpartymove 0xF`; they think "that's a cut
 * tree". The events list already says what each row is *about* — where a warp
 * goes, what a sign says — but for people it said nothing at all, because a
 * person's subject is their behaviour and their behaviour is a script.
 *
 * ## Why shape and not identity
 *
 * The obvious approach is to match the script pointer: every cut tree in
 * Emerald points at the same script, so a table of known addresses would name
 * them. Measured across a real hack, that approach covers **439 of 2991 object
 * events** — 15%. There are 1690 distinct script pointers for 2991 objects,
 * because the moment anybody edits a script it stops being the shared one. So
 * recognition works on the decoded command sequence, which survives editing,
 * relocation, and a hack having repointed everything.
 *
 * A crude version of these rules classified **93%** of that ROM's object
 * scripts.
 *
 * ## Conservative, like the idiom layer
 *
 * `idioms.ts` states the rule this follows: failing to recognise something
 * costs readability and nothing else, while guessing wrong is a lie on the
 * screen. So every rule here requires a command that *only* appears in that
 * archetype, ordered most specific first, and anything unmatched returns
 * `null` and is displayed as the raw script it is.
 *
 * Nothing here writes. Recognition is a reading of what is already in the ROM,
 * which is why it ships before anything that creates these from a menu.
 */

export type ScriptArchetypeId =
  | 'no-script'
  | 'broken-script'
  | 'field-move-obstacle'
  | 'trainer-battle'
  | 'static-encounter'
  | 'gift-pokemon'
  | 'gives-item'
  | 'shop'
  | 'one-time-conversation'
  | 'conversation'
  | 'runs-special'

export interface ScriptArchetype {
  readonly id: ScriptArchetypeId
  /** What to put on the row, in the words a mapper uses. */
  readonly label: string
  /**
   * `certain` when the deciding command appears in no other archetype —
   * `trainerbattle`, `checkpartymove`, `pokemart`. `likely` when the rule is a
   * reading of a shape rather than a single unambiguous command.
   */
  readonly confidence: 'certain' | 'likely'
  /** The operand that made it specific, when there is one worth showing. */
  readonly detail?: string
}

/**
 * Field moves, by the object the mapper sees rather than the move.
 *
 * A script that asks whether the party knows Cut is standing in front of a cut
 * tree. Naming it "needs Cut" would describe the check; naming it "Cut tree"
 * describes the thing, which is what the row is for.
 */
const FIELD_MOVE_LABELS: Readonly<Record<number, string>> = {
  15: 'Cut tree',
  19: 'Fly point',
  57: 'Surf spot',
  70: 'Strength boulder',
  127: 'Waterfall',
  148: 'Dark cave (Flash)',
  249: 'Breakable rock',
  291: 'Dive spot'
}

/** Mnemonics that show text to the player. */
const SAYS_SOMETHING = new Set(['message', 'vmessage', 'messageautoscroll', 'messageinstant'])

/**
 * `msgbox` is `loadword` into script variable 0 then `callstd`.
 *
 * Matched here rather than through the idiom layer because recognition must
 * work on a raw command stream — the archetype of a script should not depend
 * on whether its caller happened to run projection first.
 */
function saysSomething(commands: readonly ScriptCommand[]): boolean {
  return commands.some(
    (command) =>
      SAYS_SOMETHING.has(command.mnemonic) ||
      command.mnemonic === 'callstd' ||
      command.mnemonic === 'loadword'
  )
}

function firstOperand(commands: readonly ScriptCommand[], mnemonic: string): number | null {
  const found = commands.find((command) => command.mnemonic === mnemonic)
  const operand = found?.operands[0]
  return operand ? Number(operand.value) : null
}

function has(commands: readonly ScriptCommand[], ...mnemonics: readonly string[]): boolean {
  return commands.some((command) => mnemonics.includes(command.mnemonic))
}

/**
 * Names the archetype of a decoded script, or returns null rather than guess.
 *
 * `commands` is every command reachable from the entry, flattened — an
 * archetype's deciding command is frequently not in the first block, because
 * the first block is usually a flag check that branches to the real work.
 */
export function recogniseScriptArchetype(
  commands: readonly ScriptCommand[]
): ScriptArchetype | null {
  if (commands.length === 0) return null

  // Most specific first. Each of these commands appears in essentially one
  // kind of script, so the first match is the answer.
  if (has(commands, 'trainerbattle', 'dotrainerbattle')) {
    const trainer = firstOperand(commands, 'trainerbattle')
    return {
      id: 'trainer-battle',
      label: 'Trainer battle',
      confidence: 'certain',
      ...(trainer === null ? {} : { detail: `kind ${trainer}` })
    }
  }

  if (has(commands, 'checkpartymove')) {
    const move = firstOperand(commands, 'checkpartymove')
    const known = move === null ? undefined : FIELD_MOVE_LABELS[move]
    return {
      id: 'field-move-obstacle',
      label: known ?? 'Field move obstacle',
      confidence: 'certain',
      ...(known || move === null ? {} : { detail: `move ${move}` })
    }
  }

  if (has(commands, 'pokemart', 'pokemartdecoration', 'pokemartdecoration2')) {
    return { id: 'shop', label: 'Shop', confidence: 'certain' }
  }

  if (has(commands, 'givemon', 'giveegg')) {
    return { id: 'gift-pokemon', label: 'Gives a Pokémon', confidence: 'certain' }
  }

  if (has(commands, 'setwildbattle', 'dowildbattle')) {
    return { id: 'static-encounter', label: 'Static Pokémon battle', confidence: 'certain' }
  }

  if (has(commands, 'additem', 'checkitemspace', 'addpcitem')) {
    return { id: 'gives-item', label: 'Gives an item', confidence: 'certain' }
  }

  // Below here the rules read a shape rather than one telling command, so they
  // are marked `likely` and the caller can present them more quietly.
  if (has(commands, 'setflag') && saysSomething(commands)) {
    const flag = firstOperand(commands, 'setflag')
    return {
      id: 'one-time-conversation',
      label: 'Happens once',
      confidence: 'likely',
      ...(flag === null ? {} : { detail: `sets flag 0x${flag.toString(16).toUpperCase()}` })
    }
  }

  if (saysSomething(commands)) {
    return { id: 'conversation', label: 'Conversation', confidence: 'likely' }
  }

  // Last, because a great many scripts call a special *as well as* doing
  // something recognisable. Reaching here means it was the only notable thing.
  if (has(commands, 'special', 'specialvar', 'callnative', 'gotonative')) {
    const special = firstOperand(commands, 'special')
    return {
      id: 'runs-special',
      label: 'Runs an engine routine',
      confidence: 'likely',
      ...(special === null ? {} : { detail: `special 0x${special.toString(16).toUpperCase()}` })
    }
  }

  return null
}

/**
 * An event with no script at all.
 *
 * Deliberately *not* called "unfinished". Measured in a stock Emerald: **778 of
 * 2941 object events have no script**, and none of them are a mistake — they
 * are the townspeople who wander, the decorations, everyone whose whole purpose
 * is to be somewhere. A freshly added event looks identical, and the row cannot
 * tell the two apart, so it says the one thing that is true of both.
 */
export function hasNoScript(pointer: number): boolean {
  return pointer === 0
}

export const NO_SCRIPT: ScriptArchetype = {
  id: 'no-script',
  label: 'No script',
  confidence: 'certain'
}

/**
 * A script pointer that is not null and does not lead anywhere.
 *
 * A separate answer from "no script", and the difference matters at runtime: an
 * event with a null script does nothing when the player interacts with it,
 * while one holding `0xFFFFFFFF` sends the interpreter somewhere that is not a
 * script. Reporting both as "empty" would hide the one that is a bug.
 *
 * Stock Emerald has **none**; the ROM this was written against has four, all on
 * one map.
 */
export const BROKEN_SCRIPT: ScriptArchetype = {
  id: 'broken-script',
  label: 'Script pointer goes nowhere',
  confidence: 'certain'
}
