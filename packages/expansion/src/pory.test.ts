import { describe, expect, it } from 'vitest'
import {
  appendStatement,
  indexPory,
  poryQuote,
  renderCondition,
  parseMapScriptEntries,
  renderProgram,
  renderTopLevel,
  replaceStatement,
  type PoryProgram
} from './pory'

/**
 * The emitter is checked against the grammar in poryscript's README, and the
 * indexer against the emitter's own output plus the shapes a hand-written file
 * throws at it. Whether the emitted text actually *compiles* is the job of
 * `pory-compile.decomp.test.ts`, which runs the real binary.
 */
describe('rendering poryscript', () => {
  const program: PoryProgram = {
    statements: [
      { kind: 'const', name: 'CLERK', value: '2' },
      {
        kind: 'mapscripts',
        name: 'MyTown_MapScripts',
        entries: [
          { type: 'MAP_SCRIPT_ON_TRANSITION', script: 'MyTown_OnTransition' },
          {
            type: 'MAP_SCRIPT_ON_FRAME_TABLE',
            cases: [{ variable: 'VAR_TEMP_0', value: '1', script: 'MyTown_OnFrame' }]
          }
        ]
      },
      {
        kind: 'script',
        name: 'MyTown_EventScript_Clerk',
        body: [
          { kind: 'command', name: 'lock', args: [] },
          { kind: 'command', name: 'faceplayer', args: [] },
          {
            kind: 'if',
            branches: [
              {
                condition: {
                  kind: 'and',
                  left: { kind: 'flag', flag: 'FLAG_BADGE01_GET' },
                  right: { kind: 'var', variable: 'VAR_RESULT', operator: '!=', value: '0' }
                },
                body: [
                  {
                    kind: 'command',
                    name: 'msgbox',
                    args: [poryQuote('Hi, {PLAYER}!\\p"Quoted"'), 'MSGBOX_DEFAULT']
                  }
                ]
              },
              {
                condition: {
                  kind: 'defeated',
                  trainer: 'TRAINER_BRENDAN_ROUTE_103_MUDKIP',
                  negated: true
                },
                body: [{ kind: 'goto', target: 'MyTown_EventScript_Clerk_Later' }]
              }
            ],
            otherwise: [
              {
                kind: 'switch',
                variable: 'VAR_TEMP_1',
                cases: [
                  {
                    values: ['0', '1'],
                    body: [{ kind: 'command', name: 'setvar', args: ['VAR_TEMP_1', '2'] }]
                  }
                ],
                otherwise: [{ kind: 'break' }]
              }
            ]
          },
          { kind: 'label', name: 'MyTown_EventScript_Clerk_Later' },
          { kind: 'command', name: 'applymovement', args: ['CLERK', 'MyTown_Movement_Clerk'] },
          { kind: 'command', name: 'waitmovement', args: ['0'] },
          {
            kind: 'while',
            condition: { kind: 'var', variable: 'VAR_RESULT', operator: '==', value: '0' },
            body: [{ kind: 'command', name: 'yesnobox', args: ['0', '0'] }]
          },
          { kind: 'command', name: 'release', args: [] },
          { kind: 'command', name: 'end', args: [] }
        ]
      },
      {
        kind: 'movement',
        name: 'MyTown_Movement_Clerk',
        actions: ['walk_left', 'walk_left', 'walk_left', 'face_up', 'walk_left']
      },
      { kind: 'mart', name: 'MyTown_Mart', items: ['ITEM_POTION', 'ITEM_POKE_BALL'] },
      {
        kind: 'text',
        name: 'MyTown_Text_Sign',
        scope: 'local',
        lines: ['MY TOWN\\n', 'A quiet place.']
      },
      { kind: 'raw', body: 'MyTown_Braille:\n\t.braille "ABC$"\n' }
    ]
  }

  it('prints the README grammar', () => {
    expect(renderProgram(program)).toBe(
      [
        'const CLERK = 2',
        '',
        'mapscripts MyTown_MapScripts {',
        '    MAP_SCRIPT_ON_TRANSITION: MyTown_OnTransition',
        '    MAP_SCRIPT_ON_FRAME_TABLE [',
        '        VAR_TEMP_0, 1: MyTown_OnFrame',
        '    ]',
        '}',
        '',
        'script MyTown_EventScript_Clerk {',
        '    lock',
        '    faceplayer',
        '    if (flag(FLAG_BADGE01_GET) && var(VAR_RESULT) != 0) {',
        '        msgbox("Hi, {PLAYER}!\\p\\"Quoted\\"", MSGBOX_DEFAULT)',
        '    } elif (!defeated(TRAINER_BRENDAN_ROUTE_103_MUDKIP)) {',
        '        goto(MyTown_EventScript_Clerk_Later)',
        '    } else {',
        '        switch (var(VAR_TEMP_1)) {',
        '            case 0:',
        '            case 1:',
        '                setvar(VAR_TEMP_1, 2)',
        '            default:',
        '                break',
        '        }',
        '    }',
        'MyTown_EventScript_Clerk_Later:',
        '    applymovement(CLERK, MyTown_Movement_Clerk)',
        '    waitmovement(0)',
        '    while (var(VAR_RESULT) == 0) {',
        '        yesnobox(0, 0)',
        '    }',
        '    release',
        '    end',
        '}',
        '',
        'movement MyTown_Movement_Clerk {',
        '    walk_left * 3',
        '    face_up',
        '    walk_left',
        '}',
        '',
        'mart MyTown_Mart {',
        '    ITEM_POTION',
        '    ITEM_POKE_BALL',
        '}',
        '',
        'text(local) MyTown_Text_Sign {',
        '    "MY TOWN\\n"',
        '    "A quiet place."',
        '}',
        '',
        'raw `',
        'MyTown_Braille:',
        '\t.braille "ABC$"',
        '`',
        ''
      ].join('\n')
    )
  })

  it('spells out precedence when and/or mix', () => {
    expect(
      renderCondition({
        kind: 'and',
        left: { kind: 'flag', flag: 'A' },
        right: { kind: 'or', left: { kind: 'flag', flag: 'B' }, right: { kind: 'flag', flag: 'C' } }
      })
    ).toBe('flag(A) && (flag(B) || flag(C))')
    expect(renderCondition({ kind: 'not', inner: { kind: 'flag', flag: 'A' } })).toBe('!(flag(A))')
  })

  it('quotes text without touching the decomp escapes', () => {
    expect(poryQuote('Line\\nNext\\lMore\\pPara')).toBe('"Line\\nNext\\lMore\\pPara"')
    expect(poryQuote('a "b" c\\d')).toBe('"a \\"b\\" c\\\\d"')
  })

  it('indexes what it rendered', () => {
    const source = renderProgram(program)
    const index = indexPory(source)

    expect(index.problems).toEqual([])
    expect(
      index.statements.map((statement) => [statement.kind, statement.name, statement.scope])
    ).toEqual([
      ['const', 'CLERK', 'global'],
      ['mapscripts', 'MyTown_MapScripts', 'global'],
      ['script', 'MyTown_EventScript_Clerk', 'global'],
      ['movement', 'MyTown_Movement_Clerk', 'local'],
      ['mart', 'MyTown_Mart', 'local'],
      ['text', 'MyTown_Text_Sign', 'local'],
      ['raw', null, 'global']
    ])

    const script = index.statements[2]
    expect(script.startLine).toBe(10)
    expect(script.endLine).toBe(34)
    expect(script.labels).toEqual([
      { name: 'MyTown_EventScript_Clerk_Later', scope: 'local', line: 26 }
    ])
    expect(source.slice(script.start, script.end)).toBe(script.text)
    expect(index.declared.get('MyTown_EventScript_Clerk_Later')).toBe(script)
    // `case 0:` and `default:` look like labels and are not.
    expect(index.declared.has('default')).toBe(false)
  })

  it('is not fooled by braces in strings, comments or raw blocks', () => {
    const source = [
      '# a comment { with a brace',
      'script A { // and } another',
      '    msgbox("text with } brace")',
      '}',
      'raw `',
      'Label:',
      '    .string "{ nope$"',
      '`',
      'script(local) B {',
      'Inner(global):',
      '    end',
      '}',
      ''
    ].join('\n')
    const index = indexPory(source)
    expect(index.problems).toEqual([])
    expect(
      index.statements.map((statement) => [
        statement.kind,
        statement.name,
        statement.scope,
        statement.startLine,
        statement.endLine
      ])
    ).toEqual([
      ['script', 'A', 'global', 2, 4],
      ['raw', null, 'global', 5, 8],
      ['script', 'B', 'local', 9, 12]
    ])
    expect(index.statements[2].labels).toEqual([{ name: 'Inner', scope: 'global', line: 10 }])
  })

  it('reports a statement that never closes', () => {
    const index = indexPory('script A {\n    lock\n')
    expect(index.problems).toEqual([{ line: 1, message: 'script A never closes its brace' }])
    expect(index.statements).toHaveLength(1)
  })

  it('replaces one statement and appends another without touching the rest', () => {
    const source = 'script A {\n    end\n}\n\nscript B {\n    return\n}\n'
    const index = indexPory(source)
    const replaced = replaceStatement(
      source,
      index.statements[0],
      'script A {\n    release\n    end\n}'
    )
    expect(replaced).toBe('script A {\n    release\n    end\n}\n\nscript B {\n    return\n}\n')
    expect(() => replaceStatement(replaced, index.statements[1], 'x')).toThrow(
      /moved since it was indexed/u
    )
    expect(appendStatement(replaced, 'text T {\n    "hi"\n}')).toBe(
      'script A {\n    release\n    end\n}\n\nscript B {\n    return\n}\n\ntext T {\n    "hi"\n}\n'
    )
    expect(appendStatement('', 'script C {}')).toBe('script C {}\n')
  })
})

describe('reading a map-scripts block back', () => {
  it('reads each form a real project uses', () => {
    const text = [
      'mapscripts MyTown_MapScripts {',
      '    MAP_SCRIPT_ON_TRANSITION: MyTown_OnTransition',
      '    # a comment, and a blank line follow',
      '',
      '    MAP_SCRIPT_ON_FRAME_TABLE [',
      '        VAR_TEMP_1, 1: MyTown_OnFrame',
      '        VAR_TEMP_1, 2: MyTown_OnFrameTwo',
      '    ]',
      '    MAP_SCRIPT_ON_RESUME {',
      '        lock',
      '        if (flag(FLAG_TEMP_1)) {',
      '            release',
      '        }',
      '    }',
      '    MAP_SCRIPT_ON_LOAD: MyTown_OnLoad',
      '}'
    ].join('\n')

    expect(parseMapScriptEntries(text)).toEqual([
      { type: 'MAP_SCRIPT_ON_TRANSITION', script: 'MyTown_OnTransition' },
      {
        type: 'MAP_SCRIPT_ON_FRAME_TABLE',
        cases: [
          { variable: 'VAR_TEMP_1', value: '1', script: 'MyTown_OnFrame' },
          { variable: 'VAR_TEMP_1', value: '2', script: 'MyTown_OnFrameTwo' }
        ]
      },
      // An inline body has no label of its own until the compiler mints one.
      { type: 'MAP_SCRIPT_ON_RESUME', script: '' },
      { type: 'MAP_SCRIPT_ON_LOAD', script: 'MyTown_OnLoad' }
    ])
  })

  it('reads an empty table as no entries, not as a broken one', () => {
    expect(parseMapScriptEntries('mapscripts X_MapScripts {}')).toEqual([])
    expect(parseMapScriptEntries('mapscripts X_MapScripts {\n}\n')).toEqual([])
  })

  it('round-trips what the emitter writes', () => {
    const rendered = renderTopLevel({
      kind: 'mapscripts',
      name: 'MyTown_MapScripts',
      entries: [
        { type: 'MAP_SCRIPT_ON_TRANSITION', script: 'A' },
        {
          type: 'MAP_SCRIPT_ON_FRAME_TABLE',
          cases: [{ variable: 'VAR_X', value: '3', script: 'B' }]
        }
      ]
    })
    expect(parseMapScriptEntries(rendered)).toEqual([
      { type: 'MAP_SCRIPT_ON_TRANSITION', script: 'A' },
      { type: 'MAP_SCRIPT_ON_FRAME_TABLE', cases: [{ variable: 'VAR_X', value: '3', script: 'B' }] }
    ])
  })
})
