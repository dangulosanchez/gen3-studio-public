import { describe, expect, it } from 'vitest'
import {
  appendScript,
  findPiece,
  freshScriptName,
  poryTreeItems,
  renameLabel,
  replacePiece,
  shortName
} from './pory-tree'

const FILE = `mapscripts Route102_MapScripts {}

const LOCAL = 3

script Route102_EventScript_Boy {
    msgbox(Route102_Text_Hi, MSGBOX_NPC)
    end
}

text Route102_Text_Hi {
    "Hi!"
}

movement Route102_Movement_Leave {
    walk_down * 3
}

raw \`
Route102_EventScript_Sign::
    msgbox Route102_Text_Sign, MSGBOX_SIGN
    end

Route102_Text_Sign::
    .string "ROUTE 102$"
\`
`

describe('poryTreeItems', () => {
  it('lists what the file declares, in order, short-named', () => {
    expect(poryTreeItems(FILE, 'Route102').map((item) => [item.kind, item.short])).toEqual([
      ['mapscripts', 'MapScripts'],
      ['script', 'Boy'],
      ['text', 'Hi'],
      ['movement', 'Leave'],
      // A raw block's script labels, not the data labels its scripts name.
      ['raw', 'Sign']
    ])
  })

  it('leaves a name from elsewhere whole', () => {
    expect(shortName('Common_EventScript_Heal', 'Route102')).toBe('Common_EventScript_Heal')
    expect(shortName('Route102_Special', 'Route102')).toBe('Special')
  })
})

describe('findPiece and replacePiece', () => {
  it('cuts one script out and splices an edit back without touching the rest', () => {
    const piece = findPiece(FILE, 'Route102_EventScript_Boy')
    expect(piece).not.toBeNull()
    if (piece === null) return
    expect(piece.firstLine).toBe(5)
    const slice = FILE.slice(piece.span.start, piece.span.end)
    expect(slice.startsWith('script Route102_EventScript_Boy {')).toBe(true)
    expect(slice.endsWith('}')).toBe(true)

    const edited = slice.replace('    end', '    release\n    end')
    const { source, name } = replacePiece(FILE, piece, edited)
    expect(name).toBe('Route102_EventScript_Boy')
    expect(source).toBe(FILE.replace('    end\n}\n\ntext', '    release\n    end\n}\n\ntext'))
  })

  it('follows a rename made inside the piece', () => {
    const piece = findPiece(FILE, 'Route102_EventScript_Boy')
    if (piece === null) throw new Error('no piece')
    const slice = FILE.slice(piece.span.start, piece.span.end)
    expect(replacePiece(FILE, piece, slice.replace('_Boy', '_Kid')).name).toBe(
      'Route102_EventScript_Kid'
    )
  })

  it('opens a raw label as its whole block', () => {
    const piece = findPiece(FILE, 'Route102_EventScript_Sign')
    expect(piece?.kind).toBe('raw')
    expect(FILE.slice(piece?.span.start, piece?.span.end).startsWith('raw `')).toBe(true)
    expect(findPiece(FILE, 'Route102_Text_Sign')).toBeNull()
    expect(findPiece(FILE, 'Nowhere')).toBeNull()
  })
})

describe('new scripts', () => {
  it('names one the file does not have and appends it', () => {
    const taken = new Set(['Route102_EventScript_New'])
    const name = freshScriptName('Route102', taken)
    expect(name).toBe('Route102_EventScript_New2')
    const source = appendScript(FILE, name)
    expect(source.startsWith(FILE.trimEnd())).toBe(true)
    expect(findPiece(source, name)?.kind).toBe('script')
    expect(appendScript('', name).startsWith('script ')).toBe(true)
  })
})

describe('renameLabel', () => {
  it('renames every reference, in poryscript and raw assembly, and no words', () => {
    const source = `script Route102_EventScript_Boy {
    msgbox("Talk to Route102_EventScript_Boy!", MSGBOX_NPC)
    goto(Route102_EventScript_Boy)
    call_if_set(FLAG_X, Route102_EventScript_Boy)
}

raw \`
Other::
    goto Route102_EventScript_Boy
    .string "Route102_EventScript_Boy$"
\`
`
    const renamed = renameLabel(source, 'Route102_EventScript_Boy', 'Route102_EventScript_Kid')
    expect(renamed).toContain('script Route102_EventScript_Kid {')
    expect(renamed).toContain('goto(Route102_EventScript_Kid)')
    expect(renamed).toContain('call_if_set(FLAG_X, Route102_EventScript_Kid)')
    expect(renamed).toContain('    goto Route102_EventScript_Kid\n')
    // Words in strings stay words.
    expect(renamed).toContain('"Talk to Route102_EventScript_Boy!"')
    expect(renamed).toContain('.string "Route102_EventScript_Boy$"')
  })

  it('leaves a longer name that merely starts the same alone', () => {
    const source = 'script A_Boy {\n    goto(A_Boy2)\n}\n'
    expect(renameLabel(source, 'A_Boy', 'A_Kid')).toBe('script A_Kid {\n    goto(A_Boy2)\n}\n')
  })
})
