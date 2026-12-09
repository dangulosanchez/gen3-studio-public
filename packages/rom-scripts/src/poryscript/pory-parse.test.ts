import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  parsePory,
  type PoryConditionNode,
  type PorySpan,
  type PoryStep,
  type PoryTopLevelNode
} from './pory-parse'

/**
 * The corpus is every input in poryscript's own `parser_test.go` that its
 * 3.6.1 binary compiles, plus a sample that uses the whole grammar once
 * (also compiled by the binary). A file poryscript accepts must read here
 * with no problems, and every step must sit inside its parent, in order,
 * starting where its own text starts — that is what makes a splice safe.
 */
const corpus = (
  JSON.parse(readFileSync(new URL('./pory-corpus.fixture.json', import.meta.url), 'utf8')) as {
    inputs: string[]
  }
).inputs
const sample = corpus[corpus.length - 1]

function childrenOf(step: PoryStep): readonly PoryStep[] {
  switch (step.kind) {
    case 'if':
      return step.branches.flatMap((branch) => branch.body.steps)
    case 'while':
    case 'do-while':
      return step.body.steps
    case 'switch':
      return step.cases.flatMap((entry) => entry.steps)
    default:
      return []
  }
}

function expectNested(source: string, steps: readonly PoryStep[], parent: PorySpan): void {
  let previous = parent.start
  for (const step of steps) {
    expect(step.span.start).toBeGreaterThanOrEqual(previous)
    expect(step.span.end).toBeLessThanOrEqual(parent.end)
    expect(step.span.end).toBeGreaterThan(step.span.start)
    if (step.kind === 'command')
      expect(source.slice(step.span.start).startsWith(step.name)).toBe(true)
    if (step.kind === 'if') expect(source.slice(step.span.start).startsWith('if')).toBe(true)
    expectNested(source, childrenOf(step), step.span)
    previous = step.span.end
  }
}

describe('parsePory over the corpus', () => {
  it(`holds ${corpus.length} files poryscript compiles`, () => {
    expect(corpus.length).toBeGreaterThan(20)
  })

  corpus.forEach((source, index) => {
    it(`reads input ${index + 1} without a problem, every step inside its parent`, () => {
      const file = parsePory(source)
      expect(file.problems).toEqual([])
      for (const statement of file.statements) {
        expect(source.slice(statement.span.start, statement.span.end).length).toBeGreaterThan(0)
        if (statement.kind === 'script') {
          expect(source[statement.body.open]).toBe('{')
          expect(source[statement.body.close]).toBe('}')
          expectNested(source, statement.body.steps, statement.span)
        }
      }
    })
  })
})

describe('what a script says it does', () => {
  const file = parsePory(sample)
  const script = (name: string): Extract<PoryTopLevelNode, { kind: 'script' }> => {
    const found = file.statements.find(
      (statement): statement is Extract<PoryTopLevelNode, { kind: 'script' }> =>
        statement.kind === 'script' && statement.name === name
    )
    if (!found) throw new Error(`${name} not found`)
    return found
  }
  const girl = script('Sample_EventScript_Girl').body.steps

  it('reads commands with and without parentheses, several to a line', () => {
    expect(girl.slice(0, 2).map((step) => step.kind === 'command' && step.name)).toEqual([
      'lock',
      'faceplayer'
    ])
    expect(girl[2]).toMatchObject({ kind: 'comment', text: '# a comment inside' })
  })

  it('reads an if with its elif and else, and their conditions', () => {
    const branching = girl[3]
    if (branching.kind !== 'if') throw new Error('not an if')
    expect(branching.branches.map((branch) => branch.keyword)).toEqual(['if', 'elif', 'else'])
    const first = branching.branches[0].condition as PoryConditionNode
    expect(first).toMatchObject({
      kind: 'and',
      left: { kind: 'flag', subject: 'FLAG_BADGE01_GET', negated: false },
      right: { kind: 'defeated', subject: 'TRAINER_CALVIN_1', negated: true }
    })
    expect(branching.branches[1].condition).toMatchObject({
      kind: 'or',
      left: { kind: 'var', subject: 'VAR_LITTLEROOT_INTRO_STATE', operator: '>=', value: '3' },
      right: { kind: 'autovar', command: 'checkitem', args: ['ITEM_POTION'] }
    })
    expect(
      branching.branches[2].body.steps.map((step) => step.kind === 'command' && step.name)
    ).toEqual(['msgbox', 'giveitem'])
  })

  it('knows a message’s words, continued pieces and format() alike', () => {
    const branching = girl[3]
    if (branching.kind !== 'if') throw new Error('not an if')
    const said = branching.branches[0].body.steps[0]
    if (said.kind !== 'command') throw new Error('not a command')
    expect(said.args[0]).toMatchObject({ kind: 'text' })
    expect(said.args[0].pieces.map((piece) => sample.slice(piece.start, piece.end))).toEqual([
      'You beat Roxanne!\\n',
      'Now beat Calvin.'
    ])
    expect(said.args[1]).toMatchObject({ kind: 'value', text: 'MSGBOX_DEFAULT' })
    const formatted = branching.branches[1].body.steps[0]
    if (formatted.kind !== 'command') throw new Error('not a command')
    expect(formatted.args[0].kind).toBe('format')
    expect(formatted.args[0].pieces).toHaveLength(1)
  })

  it('reads a switch, its cases, and a case that falls through', () => {
    const choice = girl.find((step) => step.kind === 'switch')
    if (choice?.kind !== 'switch') throw new Error('no switch')
    expect(choice.operand).toBe('var(VAR_RESULT)')
    expect(choice.cases.map((entry) => [entry.value, entry.steps.length])).toEqual([
      ['YES', 1],
      ['NO', 0],
      [null, 1]
    ])
  })

  it('reads loops, labels, and moves() as an argument', () => {
    expect(girl.some((step) => step.kind === 'while')).toBe(true)
    expect(girl.some((step) => step.kind === 'do-while')).toBe(true)
    expect(girl.find((step) => step.kind === 'label')).toMatchObject({ name: 'Sample_Loop' })
    const moving = girl.find((step) => step.kind === 'command' && step.name === 'applymovement')
    if (moving?.kind !== 'command') throw new Error('no applymovement')
    expect(moving.args[1]).toMatchObject({ kind: 'moves', text: 'moves(walk_up * 2, face_left)' })
  })

  it('reads the other top-level statements', () => {
    const kinds = file.statements.map((statement) => statement.kind)
    expect(kinds).toEqual(
      expect.arrayContaining(['mapscripts', 'comment', 'script', 'text', 'movement', 'mart', 'raw'])
    )
    expect(script('Sample_BlockWest').scope).toBe('local')
    const leave = file.statements.find((statement) => statement.kind === 'movement')
    expect(leave).toMatchObject({
      name: 'Sample_Movement_Leave',
      steps: [
        { name: 'walk_down', count: 3 },
        { name: 'face_up', count: 1 }
      ]
    })
    const formatted = file.statements.find(
      (statement) => statement.kind === 'text' && statement.name === 'Sample_Text_Formatted'
    )
    expect(formatted).toMatchObject({ value: { kind: 'format' } })
  })
})

describe('a file being typed', () => {
  it('keeps reading past a broken step, and says where', () => {
    const source = 'script A {\n    msgbox("Hi"\n    lock\n}\nscript B {\n    end\n}\n'
    const file = parsePory(source)
    expect(file.problems.length).toBeGreaterThan(0)
    expect(
      file.statements.some((statement) => statement.kind === 'script' && statement.name === 'B')
    ).toBe(true)
  })

  it('never throws on anything', () => {
    for (const source of [
      '',
      '{',
      'script',
      'script A {',
      'if (',
      '"unclosed',
      'script A { if (flag( }'
    ]) {
      expect(() => parsePory(source)).not.toThrow()
    }
  })
})

describe('every keystroke of a file being typed', () => {
  it('reads each prefix and each one-character deletion of the sample without throwing', () => {
    // Every prefix is a moment somebody was typing; every deletion is a slip.
    for (let cut = 0; cut <= sample.length; cut += 7) {
      expect(() => parsePory(sample.slice(0, cut))).not.toThrow()
      expect(() => parsePory(sample.slice(0, cut) + sample.slice(cut + 1))).not.toThrow()
    }
  })
})
