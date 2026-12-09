import { parsePory, type PoryBlock, type PoryStep, type PorySwitchCase } from '@gen3/rom-scripts'
import { describe, expect, it } from 'vitest'
import {
  describeCondition,
  describeStep,
  insertInCase,
  insertStep,
  labelsOf,
  moveStep,
  removeStep,
  STEP_TEMPLATES,
  movesSummary,
  parameterKind,
  replaceArgument,
  replaceStepText,
  stepTexts,
  textBlocksOf
} from './pory-outline'

const SOURCE = `script S {
    lock
    msgbox("I like shorts!\\n"
           "They're comfy!", MSGBOX_NPC)
    if (flag(FLAG_BADGE01_GET) && !defeated(TRAINER_CALVIN_1)) {
        giveitem(ITEM_POTION, 2)
    }
    msgbox("Want one?", MSGBOX_YESNO)
    if (var(VAR_RESULT) == YES) {
        setflag(FLAG_TEMP_1)
    }
    trainerbattle_single(TRAINER_CALVIN_1, S_Text_Intro, "I lost!")
    applymovement(OBJ_EVENT_ID_PLAYER, moves(walk_up * 2, face_left))
    msgbox(format("Prose the build wraps."))
    release
    end
}

text S_Text_Intro {
    "Let's battle!"
}
`

const file = parsePory(SOURCE)
const script = file.statements.find((statement) => statement.kind === 'script')
const steps = script?.kind === 'script' ? script.body.steps : []
const blocks = textBlocksOf(file)
const command = (name: string, nth = 0): PoryStep =>
  steps.filter((step) => step.kind === 'command' && step.name === name)[nth]

describe('describeStep', () => {
  it('says what a message box does', () => {
    expect(describeStep(command('msgbox'))).toMatchObject({
      tone: 'say',
      verb: 'Says',
      detail: 'locks, faces the player, releases'
    })
    expect(describeStep(command('msgbox', 1))).toMatchObject({ verb: 'Asks' })
  })

  it('names what is given, set and fought', () => {
    const ifStep = steps.find((step) => step.kind === 'if')
    if (ifStep?.kind !== 'if') throw new Error('no if')
    expect(describeStep(ifStep.branches[0].body.steps[0])).toMatchObject({
      verb: 'Gives',
      subject: 'ITEM_POTION',
      detail: '× 2'
    })
    expect(describeStep(command('trainerbattle_single'))).toMatchObject({
      tone: 'battle',
      subject: 'TRAINER_CALVIN_1'
    })
    expect(describeStep(command('lock'))).toMatchObject({ tone: 'quiet' })
  })

  it('says the quiet steps and the usual subjects in words', () => {
    expect(describeStep(command('lock'))).toMatchObject({ verb: 'Hold them still', subject: '' })
    expect(describeStep(command('applymovement'))).toMatchObject({ subject: 'the player' })
    const other = parsePory(
      'script T {\n    toString\n    waitmovement(0)\n    switch (var(VAR_RESULT)) {\n    }\n}\n'
    ).statements[0]
    const [unknown, wait, answer] = other.kind === 'script' ? other.body.steps : []
    // An own-property lookup: a macro named like a prototype key is not quiet.
    expect(describeStep(unknown)).toMatchObject({ tone: 'other', verb: 'toString' })
    expect(describeStep(wait)).toMatchObject({ verb: 'Wait for movement', subject: '' })
    expect(describeStep(answer)).toMatchObject({ verb: 'Depending on the answer', subject: '' })
  })

  it('reads a movement as steps', () => {
    expect(describeStep(command('applymovement'))).toMatchObject({
      verb: 'Moves',
      detail: 'walk up ×2, face left'
    })
    expect(movesSummary('moves(walk_down * 3 face_up)')).toBe('walk down ×3, face up')
  })
})

describe('describeCondition', () => {
  it('reads a condition as a sentence', () => {
    const [first, , second] = steps
      .filter((step) => step.kind === 'if' || step.kind === 'command')
      .filter((step) => step.kind === 'if')
    if (first?.kind !== 'if') throw new Error('no if')
    expect(describeCondition(first.branches[0].condition)).toBe(
      'FLAG_BADGE01_GET is set and TRAINER_CALVIN_1 is not beaten'
    )
    void second
    const answer = steps.filter((step) => step.kind === 'if')[1]
    if (answer?.kind !== 'if') throw new Error('no second if')
    expect(describeCondition(answer.branches[0].condition)).toBe('they said yes')
  })
})

describe('stepTexts and replaceStepText', () => {
  it('finds the words inline, in a text block, and in format()', () => {
    expect(stepTexts(SOURCE, command('msgbox'), blocks)[0]).toMatchObject({
      value: "I like shorts!\\nThey're comfy!",
      form: 'plain',
      block: null
    })
    const battle = stepTexts(SOURCE, command('trainerbattle_single'), blocks)
    expect(battle.map((text) => [text.role, text.value])).toEqual([
      ['challenge', "Let's battle!"],
      ['on losing', 'I lost!']
    ])
    expect(battle[0].block?.name).toBe('S_Text_Intro')
    expect(stepTexts(SOURCE, command('msgbox', 2), blocks)[0]).toMatchObject({ form: 'format' })
  })

  it('writes words back one piece per line of the box when that is how they were written', () => {
    const [said] = stepTexts(SOURCE, command('msgbox'), blocks)
    const after = replaceStepText(SOURCE, said, 'Shorts!\\nComfy!\\pAnd easy.')
    expect(after).toContain(
      'msgbox("Shorts!\\n"\n           "Comfy!\\p"\n           "And easy.", MSGBOX_NPC)'
    )
    // Nothing else moved.
    expect(after.replace(/msgbox\("Shorts[\s\S]*?MSGBOX_NPC\)/u, '')).toBe(
      SOURCE.replace(/msgbox\("I like[\s\S]*?MSGBOX_NPC\)/u, '')
    )
  })

  it('writes a single piece back as a single piece, into a text block where it lives', () => {
    const [intro] = stepTexts(SOURCE, command('trainerbattle_single'), blocks)
    const after = replaceStepText(SOURCE, intro, 'Battle me!')
    expect(after).toContain('text S_Text_Intro {\n    "Battle me!"\n}')
    expect(after).toContain('trainerbattle_single(TRAINER_CALVIN_1, S_Text_Intro, "I lost!")')
  })
})

describe('step forms', () => {
  const form = (
    command: string,
    name: string,
    defaultValue: string | null = null
  ): ReturnType<typeof parameterKind> =>
    parameterKind(command, { name, required: defaultValue === null, defaultValue })

  it('reads what a parameter takes from its name', () => {
    expect(form('setflag', 'flag')).toEqual({ kind: 'constant', prefix: 'FLAG_' })
    expect(form('giveitem', 'item')).toEqual({ kind: 'constant', prefix: 'ITEM_' })
    expect(form('giveitem', 'amount', '1')).toEqual({ kind: 'number' })
    expect(form('setvar', 'destination')).toEqual({ kind: 'constant', prefix: 'VAR_' })
    expect(form('goto_if_set', 'dest')).toEqual({ kind: 'script-label' })
    expect(form('msgbox', 'type', 'MSGBOX_DEFAULT')).toEqual({
      kind: 'constant',
      prefix: 'MSGBOX_'
    })
    expect(form('trainerbattle_single', 'intro_text')).toEqual({ kind: 'text' })
    expect(form('trainerbattle_single', 'music', 'TRUE')).toEqual({ kind: 'boolean' })
    expect(form('playse', 'song')).toEqual({ kind: 'constant', prefix: 'SE_' })
    expect(form('playbgm', 'song')).toEqual({ kind: 'constant', prefix: 'MUS_' })
    expect(form('applymovement', 'movements')).toEqual({ kind: 'movement-label' })
    expect(form('warp', 'map')).toEqual({ kind: 'constant', prefix: 'MAP_' })
  })

  it('replaces one argument and nothing else', () => {
    const ifStep = steps.find((step) => step.kind === 'if')
    if (ifStep?.kind !== 'if') throw new Error('no if')
    const give = ifStep.branches[0].body.steps[0]
    if (give.kind !== 'command') throw new Error('not a command')
    const after = replaceArgument(SOURCE, give, 0, 'ITEM_SUPER_POTION', [])
    expect(after).toContain('giveitem(ITEM_SUPER_POTION, 2)')
    expect(after.length - SOURCE.length).toBe('ITEM_SUPER_POTION'.length - 'ITEM_POTION'.length)
  })

  it('supplies a missing argument, filling the ones before it with their defaults', () => {
    const source = 'script S {\n    lock\n    giveitem(ITEM_POTION)\n}\n'
    const parsed = parsePory(source)
    const body = parsed.statements[0].kind === 'script' ? parsed.statements[0].body.steps : []
    const [lock, give] = body
    if (lock.kind !== 'command' || give.kind !== 'command') throw new Error('not commands')
    const params = [
      { name: 'item', required: true, defaultValue: null },
      { name: 'amount', required: false, defaultValue: '1' },
      { name: 'extra', required: false, defaultValue: null }
    ]
    expect(replaceArgument(source, give, 1, '5', params)).toContain('giveitem(ITEM_POTION, 5)')
    expect(replaceArgument(source, give, 2, 'X', params)).toContain('giveitem(ITEM_POTION, 1, X)')
    expect(replaceArgument(source, lock, 0, 'A', [])).toContain('    lock(A)\n')
  })

  it('lists the labels and movements a file declares', () => {
    expect(labelsOf(parsePory(SOURCE))).toEqual({ scripts: ['S'], movements: [] })
  })
})

describe('adding, removing and moving steps', () => {
  const FILE =
    'script S {\n    lock\n    msgbox("One")\n    msgbox("Two")\n    end\n}\n\nscript E {\n}\n'
  const read = (source: string, name = 'S'): PoryBlock => {
    const parsed = parsePory(source)
    const found = parsed.statements.find(
      (statement) => statement.kind === 'script' && statement.name === name
    )
    if (found?.kind !== 'script') throw new Error(`no ${name}`)
    return found.body
  }

  it('inserts a step before another, indented like its siblings', () => {
    const body = read(FILE)
    const { source, at } = insertStep(FILE, body, 1, 'faceplayer')
    expect(source).toBe(FILE.replace('    lock\n', '    lock\n    faceplayer\n'))
    expect(source.slice(at).startsWith('faceplayer')).toBe(true)
  })

  it('appends after the last step, and fills an empty block', () => {
    const body = read(FILE)
    expect(insertStep(FILE, body, 4, 'release').source).toContain('    end\n    release\n}')
    const empty = read(FILE, 'E')
    expect(insertStep(FILE, empty, 0, 'msgbox("Hi")\nend').source).toContain(
      'script E {\n    msgbox("Hi")\n    end\n}'
    )
    const inline = 'script E {}\n'
    expect(insertStep(inline, read(inline, 'E'), 0, 'end').source).toBe('script E {\n    end\n}\n')
  })

  it('indents every line of a template, nested blocks included', () => {
    const ask = STEP_TEMPLATES.find((template) => template.id === 'ask')?.text ?? ''
    const { source } = insertStep(FILE, read(FILE), 3, ask)
    expect(source).toContain('    if (var(VAR_RESULT) == YES) {\n        msgbox("…")\n    } else {')
    expect(parsePory(source).problems).toEqual([])
  })

  it('removes a step and its line, or only its characters when it shares one', () => {
    const body = read(FILE)
    expect(removeStep(FILE, body.steps[1])).toBe(FILE.replace('    msgbox("One")\n', ''))
    const shared = 'script S {\n    lock faceplayer\n}\n'
    const [, face] = read(shared).steps
    expect(removeStep(shared, face)).toBe(
      'script S {\n    lock \n}\n'.replace('lock \n', 'lock \n')
    )
  })

  it('moves a step up and down, and not past the ends', () => {
    const body = read(FILE)
    expect(moveStep(FILE, body.steps, 2, -1)).toBe(
      FILE.replace(
        '    msgbox("One")\n    msgbox("Two")\n',
        '    msgbox("Two")\n    msgbox("One")\n'
      )
    )
    expect(moveStep(FILE, body.steps, 1, 1)).toBe(moveStep(FILE, body.steps, 2, -1))
    expect(moveStep(FILE, body.steps, 0, -1)).toBe(FILE)
  })

  it('offers templates that all read as poryscript', () => {
    for (const template of STEP_TEMPLATES) {
      const { source } = insertStep(FILE, read(FILE), 1, template.text)
      expect(parsePory(source).problems, template.id).toEqual([])
    }
  })
})

describe('switch cases', () => {
  const FILE =
    'script S {\n    switch (var(VAR_RESULT)) {\n        case YES:\n            msgbox("Yes!")\n        case NO:\n        default:\n            msgbox("No.")\n    }\n}\n'
  const cases = (source: string): readonly PorySwitchCase[] => {
    const script = parsePory(source).statements[0]
    if (script.kind !== 'script') throw new Error('no script')
    const choice = script.body.steps[0]
    if (choice.kind !== 'switch') throw new Error('no switch')
    return choice.cases
  }

  it('adds among a case’s steps, indented like them', () => {
    const [yes] = cases(FILE)
    const { source } = insertInCase(FILE, yes, 1, 'setflag(FLAG_TEMP_1)')
    expect(source).toContain(
      '            msgbox("Yes!")\n            setflag(FLAG_TEMP_1)\n        case NO:'
    )
    expect(parsePory(source).problems).toEqual([])
  })

  it('gives a case that falls through its first step, one level in from the case', () => {
    const [, no] = cases(FILE)
    const { source } = insertInCase(FILE, no, 0, 'msgbox("Nope")')
    expect(source).toContain('        case NO:\n            msgbox("Nope")\n        default:')
    expect(cases(source)[1].steps).toHaveLength(1)
  })
})
