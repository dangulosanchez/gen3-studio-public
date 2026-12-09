import { GBA_ROM_BASE } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { buildCommand, type ScriptCommandSpec } from '../commands/build'
import { decodeCommand, type ScriptCommand } from '../commands/decoder'
import { encodeCommands } from '../commands/encoder'
import { StdScript } from '../registries/std-scripts'
import { pointerTo, ScriptRomBuilder, u16le } from '../synthetic-script.fixture'
import {
  ComparisonOperator,
  expandStatements,
  recogniseIdioms,
  synthesiseCompareBranchCommands,
  synthesiseFlagBranchCommands,
  synthesiseGiveDecorationCommands,
  synthesiseGiveItemCommands,
  synthesiseMsgboxCommands,
  type CompareBranchMnemonic,
  type FlagBranchMnemonic,
  VAR_0x8000,
  VAR_0x8001
} from './idioms'

/** Decodes a byte run into the command list the projection operates on. */
function commandsFrom(bytes: readonly number[], at = 0x100): ScriptCommand[] {
  const rom = new ScriptRomBuilder().write(at, bytes).build()
  const commands: ScriptCommand[] = []
  let cursor = at

  while (cursor < at + bytes.length) {
    const result = decodeCommand(rom, cursor)
    if (!result.ok) throw new Error(result.detail)
    commands.push(result.command)
    cursor += result.command.length
  }

  return commands
}

const setorcopyvar = (destination: number, source: number): readonly number[] => [
  0x1a,
  ...u16le(destination),
  ...u16le(source)
]

describe('recogniseIdioms', () => {
  it('collapses loadword plus callstd into msgbox', () => {
    const commands = commandsFrom([
      0x0f,
      0x00,
      ...pointerTo(0x300), // loadword 0, @0x300
      0x09,
      StdScript.MsgboxNpc // callstd MSGBOX_NPC
    ])

    const [statement, ...rest] = recogniseIdioms(commands)

    expect(rest).toHaveLength(0)
    expect(statement.mnemonic).toBe('msgbox')
    expect(statement.idiom).toEqual({ id: 'msgbox', variant: 'MSGBOX_NPC' })
    expect(statement.commandSpan).toHaveLength(2)
    expect(statement.args).toEqual([
      {
        key: 'text',
        value: (GBA_ROM_BASE + 0x300) >>> 0,
        domain: 'text',
        source: { commandIndex: 0, operandKey: 'value' }
      },
      {
        key: 'type',
        value: StdScript.MsgboxNpc,
        domain: 'std-script',
        source: { commandIndex: 1, operandKey: 'function' }
      }
    ])
  })

  it('does not treat loadword plus a non-message callstd as a msgbox', () => {
    // Collapsing this would both mislabel it and break the expansion.
    const commands = commandsFrom([
      0x0f,
      0x00,
      ...pointerTo(0x300),
      0x09,
      StdScript.ObtainItem // not a message type
    ])

    const statements = recogniseIdioms(commands)

    expect(statements).toHaveLength(2)
    expect(statements.map((statement) => statement.mnemonic)).toEqual(['loadword', 'callstd'])
  })

  it('collapses the three-command giveitem sequence', () => {
    const commands = commandsFrom([
      ...setorcopyvar(VAR_0x8000, 0x000d), // item
      ...setorcopyvar(VAR_0x8001, 0x0001), // amount
      0x09,
      StdScript.ObtainItem
    ])

    const [statement] = recogniseIdioms(commands)

    expect(statement.mnemonic).toBe('giveitem')
    expect(statement.commandSpan).toHaveLength(3)
    expect(statement.args.map((arg) => [arg.key, arg.value, arg.domain])).toEqual([
      ['item', 0x000d, 'item'],
      ['amount', 0x0001, 'literal']
    ])
    // Both args come from the first two `setorcopyvar`s (commands 0 and 1),
    // never from the trailing `callstd` — which is what makes each one a
    // distinct, unambiguous edit target.
    expect(statement.args.map((arg) => arg.source)).toEqual([
      { commandIndex: 0, operandKey: 'source' },
      { commandIndex: 1, operandKey: 'source' }
    ])
  })

  it("names givedecoration's one argument's source", () => {
    const commands = commandsFrom([
      ...setorcopyvar(VAR_0x8000, 0x0003),
      0x09,
      StdScript.ObtainDecoration
    ])

    const [statement] = recogniseIdioms(commands)

    expect(statement.mnemonic).toBe('givedecoration')
    expect(statement.args[0].source).toEqual({ commandIndex: 0, operandKey: 'source' })
  })

  it('is not shadowed by a shorter idiom sharing its prefix', () => {
    // givedecoration is setorcopyvar + callstd, a prefix shape of giveitem's
    // three commands. Ordering the matchers wrongly would split this in two.
    const commands = commandsFrom([
      ...setorcopyvar(VAR_0x8000, 0x0004),
      ...setorcopyvar(VAR_0x8001, 0x0002),
      0x09,
      StdScript.FindItem
    ])

    const statements = recogniseIdioms(commands)

    expect(statements).toHaveLength(1)
    expect(statements[0].mnemonic).toBe('finditem')
  })

  it('collapses checkflag plus goto_if into goto_if_set and goto_if_unset', () => {
    const set = recogniseIdioms(
      commandsFrom([0x2b, ...u16le(0x0862), 0x06, 0x01, ...pointerTo(0x400)])
    )
    const unset = recogniseIdioms(
      commandsFrom([0x2b, ...u16le(0x0862), 0x06, 0x00, ...pointerTo(0x400)])
    )

    expect(set[0].mnemonic).toBe('goto_if_set')
    expect(unset[0].mnemonic).toBe('goto_if_unset')
    expect(set[0].args[0]).toEqual({
      key: 'flag',
      value: 0x0862,
      domain: 'flag',
      source: { commandIndex: 0, operandKey: 'flag' }
    })
    expect(set[0].args[1].domain).toBe('script')
    // The destination comes from the second command (the branch itself),
    // not the flag check.
    expect(set[0].args[1].source).toEqual({ commandIndex: 1, operandKey: 'destination' })
  })

  it('collapses a comparison and its branch into one goto_if_eq', () => {
    // The two bytes that read as `1` here mean different things: the first is
    // the value being compared against, the second is the EQUAL condition.
    // Showing them as one statement is the point of the idiom.
    const commands = commandsFrom([
      0x21,
      ...u16le(0x800d),
      ...u16le(0x0001), // compare_var_to_value VAR_0x800D, 1
      0x06,
      0x01,
      ...pointerTo(0x400) // goto_if EQUAL, @0x400
    ])

    const [statement, ...rest] = recogniseIdioms(commands)

    expect(rest).toHaveLength(0)
    expect(statement.mnemonic).toBe('goto_if_eq')
    expect(statement.args.map((arg) => [arg.key, arg.value, arg.domain])).toEqual([
      ['left', 0x800d, 'variable'],
      ['right', 1, 'literal'],
      ['destination', (GBA_ROM_BASE + 0x400) >>> 0, 'script']
    ])
    // `left` and `right` both trace back to the comparison command (index 0)
    // under its real operand keys, `var`/`value` — not the displayed
    // `left`/`right` names. `destination` traces to the branch (index 1).
    expect(statement.args.map((arg) => arg.source)).toEqual([
      { commandIndex: 0, operandKey: 'var' },
      { commandIndex: 0, operandKey: 'value' },
      { commandIndex: 1, operandKey: 'destination' }
    ])
  })

  it.each([
    [ComparisonOperator.LessThan, 'goto_if_lt'],
    [ComparisonOperator.Equal, 'goto_if_eq'],
    [ComparisonOperator.GreaterThan, 'goto_if_gt'],
    [ComparisonOperator.LessThanOrEqual, 'goto_if_le'],
    [ComparisonOperator.GreaterThanOrEqual, 'goto_if_ge'],
    [ComparisonOperator.NotEqual, 'goto_if_ne']
  ])('names condition %i as %s', (condition, mnemonic) => {
    const commands = commandsFrom([
      0x21,
      ...u16le(0x4001),
      ...u16le(0x0002),
      0x06,
      condition,
      ...pointerTo(0x400)
    ])

    expect(recogniseIdioms(commands)[0].mnemonic).toBe(mnemonic)
  })

  it('keeps both sides as variables when comparing var to var', () => {
    const commands = commandsFrom([
      0x22,
      ...u16le(0x4001),
      ...u16le(0x4002), // compare_var_to_var
      0x06,
      ComparisonOperator.NotEqual,
      ...pointerTo(0x400)
    ])

    const [statement] = recogniseIdioms(commands)

    expect(statement.mnemonic).toBe('goto_if_ne')
    // Rendering the right-hand side as a plain number would read as a literal.
    expect(statement.args[1].domain).toBe('variable')
    // Against a variable, the operand keys are `var1`/`var2`, not `var`/`value`.
    expect(statement.args[0].source).toEqual({ commandIndex: 0, operandKey: 'var1' })
    expect(statement.args[1].source).toEqual({ commandIndex: 0, operandKey: 'var2' })
  })

  it('does not confuse a flag test with an equality test', () => {
    // Both branch on condition byte 1. Only the preceding command separates
    // `goto_if_set FLAG` from `goto_if_eq VAR, value`.
    const flag = recogniseIdioms(
      commandsFrom([0x2b, ...u16le(0x0862), 0x06, 0x01, ...pointerTo(0x400)])
    )
    const compare = recogniseIdioms(
      commandsFrom([0x21, ...u16le(0x0862), ...u16le(1), 0x06, 0x01, ...pointerTo(0x400)])
    )

    expect(flag[0].mnemonic).toBe('goto_if_set')
    expect(compare[0].mnemonic).toBe('goto_if_eq')
  })

  it('leaves a branch on an undefined condition byte as raw commands', () => {
    // Six operators are defined. A seventh would be a decode we do not
    // understand, and inventing a name for it would hide that.
    const commands = commandsFrom([
      0x21,
      ...u16le(0x4001),
      ...u16le(0x0002),
      0x06,
      0x09,
      ...pointerTo(0x400)
    ])

    expect(recogniseIdioms(commands).map((s) => s.mnemonic)).toEqual([
      'compare_var_to_value',
      'goto_if'
    ])
  })

  it('leaves an unrecognised command as its own statement', () => {
    const commands = commandsFrom([0x6a, 0x5a, 0x02]) // lock; faceplayer; end
    const statements = recogniseIdioms(commands)

    expect(statements.map((statement) => statement.mnemonic)).toEqual(['lock', 'faceplayer', 'end'])
    for (const statement of statements) {
      expect(statement.idiom).toBeUndefined()
      expect(statement.commandSpan).toHaveLength(1)
    }
  })
})

describe('idiom round trip', () => {
  /**
   * The load-bearing property. Everything downstream — selection, deletion,
   * undo, byte highlighting — indexes through commandSpan, and a re-encode
   * after an edit walks back through expansion. If recognising then expanding
   * were not the identity, projection would quietly corrupt scripts.
   */
  const cases: Record<string, readonly number[]> = {
    msgbox: [0x0f, 0x00, ...pointerTo(0x300), 0x09, StdScript.MsgboxDefault],
    giveitem: [
      ...setorcopyvar(VAR_0x8000, 0x000d),
      ...setorcopyvar(VAR_0x8001, 0x0001),
      0x09,
      StdScript.ObtainItem
    ],
    givedecoration: [...setorcopyvar(VAR_0x8000, 0x0003), 0x09, StdScript.ObtainDecoration],
    goto_if_set: [0x2b, ...u16le(0x0862), 0x06, 0x01, ...pointerTo(0x400)],
    call_if_unset: [0x2b, ...u16le(0x0101), 0x07, 0x00, ...pointerTo(0x400)],
    mixed: [
      0x6a, // lock
      0x5a, // faceplayer
      0x0f,
      0x00,
      ...pointerTo(0x300),
      0x09,
      StdScript.MsgboxNpc, // msgbox
      0x2b,
      ...u16le(0x0862),
      0x06,
      0x01,
      ...pointerTo(0x400), // goto_if_set
      0x6c, // release
      0x02 // end
    ],
    goto_if_eq: [0x21, ...u16le(0x800d), ...u16le(1), 0x06, 0x01, ...pointerTo(0x400)],
    goto_if_ne_var: [
      0x22,
      ...u16le(0x4001),
      ...u16le(0x4002),
      0x06,
      ComparisonOperator.NotEqual,
      ...pointerTo(0x400)
    ],
    call_if_ge: [
      0x21,
      ...u16le(0x4001),
      ...u16le(3),
      0x07,
      ComparisonOperator.GreaterThanOrEqual,
      ...pointerTo(0x400)
    ],
    'undefined condition': [0x21, ...u16le(0x4001), ...u16le(2), 0x06, 0x09, ...pointerTo(0x400)],
    'unrecognised only': [0x6a, 0x5a, 0x6c, 0x02]
  }

  it.each(Object.entries(cases))('recognise then expand is the identity for %s', (_name, bytes) => {
    const commands = commandsFrom(bytes)
    const expanded = expandStatements(recogniseIdioms(commands))

    expect(expanded).toEqual(commands)
    expect(Array.from(encodeCommands(expanded))).toEqual([...bytes])
  })

  it('covers every input command exactly once', () => {
    const commands = commandsFrom(cases.mixed)
    const statements = recogniseIdioms(commands)

    const covered = statements.flatMap((statement) => statement.commandSpan)
    expect(covered).toEqual(commands.map((command) => command.offset))
    expect(new Set(covered).size).toBe(covered.length)
  })
})

/**
 * The reverse direction: synthesise commands from an idiom's own arguments,
 * then confirm `recogniseIdioms` recovers the identical idiom and arguments
 * — the same round-trip property `recognise then expand is the identity`
 * proves above, but starting from the other end. Built directly via
 * `buildCommand` rather than through real ROM bytes: the matchers only ever
 * look at mnemonic and operand values, never an absolute offset, so this is
 * exactly as strong a proof without a synthetic image.
 */
function buildAll(specs: readonly ScriptCommandSpec[]): ScriptCommand[] {
  return specs.map((spec) => {
    // Trusts every operand as a plausible pointer for this fixture's own
    // purposes — the same allowlist idiom-expand.ts computes for real, just
    // handed to buildCommand directly instead of threading through a whole
    // ChangeSet-producing pipeline.
    const result = buildCommand(spec, { allowedPointerValues: new Set(spec.operands) })
    if (!result.ok) throw new Error(result.detail)
    return result.command
  })
}

describe('synthesise* — the inverse of the matchers above', () => {
  it('giveitem round-trips through recogniseIdioms', () => {
    const commands = buildAll(synthesiseGiveItemCommands('giveitem', 0xd, 3))
    const [statement, ...rest] = recogniseIdioms(commands)

    expect(rest).toHaveLength(0)
    expect(statement.mnemonic).toBe('giveitem')
    expect(statement.args.map((arg) => [arg.key, arg.value])).toEqual([
      ['item', 0xd],
      ['amount', 3]
    ])
  })

  it('finditem round-trips through recogniseIdioms', () => {
    const commands = buildAll(synthesiseGiveItemCommands('finditem', 0x2a, 1))
    const [statement] = recogniseIdioms(commands)

    expect(statement.mnemonic).toBe('finditem')
    expect(statement.args.map((arg) => [arg.key, arg.value])).toEqual([
      ['item', 0x2a],
      ['amount', 1]
    ])
  })

  it('givedecoration round-trips through recogniseIdioms', () => {
    const commands = buildAll(synthesiseGiveDecorationCommands(0x7))
    const [statement] = recogniseIdioms(commands)

    expect(statement.mnemonic).toBe('givedecoration')
    expect(statement.args).toEqual([expect.objectContaining({ key: 'decoration', value: 0x7 })])
  })

  it('msgbox round-trips through recogniseIdioms', () => {
    const pointer = (GBA_ROM_BASE + 0x300) >>> 0
    const commands = buildAll(synthesiseMsgboxCommands(pointer, StdScript.MsgboxDefault))
    const [statement] = recogniseIdioms(commands)

    expect(statement.mnemonic).toBe('msgbox')
    expect(statement.idiom).toEqual({ id: 'msgbox', variant: 'MSGBOX_DEFAULT' })
    expect(statement.args.map((arg) => [arg.key, arg.value])).toEqual([
      ['text', pointer],
      ['type', StdScript.MsgboxDefault]
    ])
  })

  const flagBranchMnemonics: readonly FlagBranchMnemonic[] = [
    'goto_if_set',
    'goto_if_unset',
    'call_if_set',
    'call_if_unset'
  ]

  it.each(flagBranchMnemonics)('%s round-trips through recogniseIdioms', (mnemonic) => {
    const destination = (GBA_ROM_BASE + 0x400) >>> 0
    const commands = buildAll(synthesiseFlagBranchCommands(mnemonic, 0x862, destination))
    const [statement, ...rest] = recogniseIdioms(commands)

    expect(rest).toHaveLength(0)
    expect(statement.mnemonic).toBe(mnemonic)
    expect(statement.args.map((arg) => [arg.key, arg.value])).toEqual([
      ['flag', 0x862],
      ['destination', destination]
    ])
  })

  const compareBranchMnemonics: readonly CompareBranchMnemonic[] = [
    'goto_if_lt',
    'goto_if_eq',
    'goto_if_gt',
    'goto_if_le',
    'goto_if_ge',
    'goto_if_ne',
    'call_if_lt',
    'call_if_eq',
    'call_if_gt',
    'call_if_le',
    'call_if_ge',
    'call_if_ne'
  ]

  it.each(compareBranchMnemonics)('%s round-trips through recogniseIdioms', (mnemonic) => {
    const destination = (GBA_ROM_BASE + 0x400) >>> 0
    const commands = buildAll(synthesiseCompareBranchCommands(mnemonic, 0x8010, 5, destination))
    const [statement, ...rest] = recogniseIdioms(commands)

    expect(rest).toHaveLength(0)
    expect(statement.mnemonic).toBe(mnemonic)
    expect(statement.args.map((arg) => [arg.key, arg.value, arg.domain])).toEqual([
      ['left', 0x8010, 'variable'],
      ['right', 5, 'literal'],
      ['destination', destination, 'script']
    ])
  })
})
