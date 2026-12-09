import { describe, expect, it } from 'vitest'
import { fileLabels, undeclaredLabels, undeclaredNames } from './pory-names'

const FAMILIES = [
  { prefix: 'FLAG_', names: ['FLAG_BADGE01_GET', 'FLAG_TEMP_1'] },
  { prefix: 'ITEM_', names: ['ITEM_POTION'] },
  { prefix: 'MAP_SCRIPT_', names: ['MAP_SCRIPT_ON_LOAD'] },
  { prefix: 'MAP_', names: [] },
  { prefix: 'LOCALID_', names: ['LOCALID_PLAYER'] }
]

describe('undeclaredNames', () => {
  it('marks a name in a declared family that the project does not declare, with its line', () => {
    const source = 'script S {\n    setflag(FLAG_BADGE1_GET)\n    giveitem(ITEM_POTION)\n}\n'
    expect(undeclaredNames(source, FAMILIES)).toEqual([
      { name: 'FLAG_BADGE1_GET', offset: source.indexOf('FLAG_BADGE1_GET'), line: 2 }
    ])
  })

  it('checks conditions and every argument, not only the first', () => {
    const source =
      'script S {\n    if (flag(FLAG_NOPE)) {\n        giveitem(ITEM_NOPE, 2)\n    }\n}\n'
    expect(undeclaredNames(source, FAMILIES).map((entry) => [entry.name, entry.line])).toEqual([
      ['FLAG_NOPE', 2],
      ['ITEM_NOPE', 3]
    ])
  })

  it('never checks a family the project did not read, local ids, or the file’s own constants', () => {
    const source =
      'const FLAG_MINE = FLAG_TEMP_1\nscript S {\n    warp(MAP_ANYWHERE, 0, 0)\n    applymovement(LOCALID_BOB, M)\n    setflag(FLAG_MINE)\n}\n'
    expect(undeclaredNames(source, FAMILIES)).toEqual([])
  })

  it('files a name under its longest prefix', () => {
    const source = 'mapscripts M {\n    MAP_SCRIPT_ON_LOAD: S\n}\n'
    expect(undeclaredNames(source, FAMILIES)).toEqual([])
  })

  it('ignores words inside strings and comments', () => {
    const source = 'script S {\n    # FLAG_NOT_CODE\n    msgbox("FLAG_ALSO_NOT")\n}\n'
    expect(undeclaredNames(source, FAMILIES)).toEqual([])
  })
})

describe('undeclaredLabels', () => {
  const SOURCE = `script S {
    goto_if_set(FLAG_TEMP_1, S_Elsewhere)
    call(Common_EventScript_ShowPokemart)
    msgbox(S_Text_Gone, MSGBOX_DEFAULT)
    msgbox("Inline words are not labels")
    applymovement(1, S_Movement_Walk)
    goto(S_Local)
S_Local:
    end
}

movement S_Movement_Walk {
    walk_up
}

raw \`
S_Elsewhere::
	end
\`
`
  it('marks a label nobody declares, and nothing the file or project does', () => {
    const found = undeclaredLabels(SOURCE, new Set(['Common_EventScript_ShowPokemart']))
    expect(found.map((entry) => [entry.name, entry.line])).toEqual([['S_Text_Gone', 4]])
  })

  it('reads every label the file declares, raw assembly included', () => {
    expect([...fileLabels(SOURCE)].sort()).toEqual([
      'S',
      'S_Elsewhere',
      'S_Local',
      'S_Movement_Walk'
    ])
  })
})
