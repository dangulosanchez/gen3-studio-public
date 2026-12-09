import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findProjectScriptUses, searchProjectScripts } from './expansion-script-uses'

// A scratch project built per test: never the user's.
let root: string | null = null
afterEach(() => {
  if (root !== null) rmSync(root, { recursive: true, force: true })
  root = null
})

function project(files: Record<string, string>): string {
  root = mkdtempSync(join(tmpdir(), 'script-uses-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

describe('findProjectScriptUses', () => {
  it('finds the declaration, the scripts and events that name it, and nothing twice', () => {
    const at = project({
      'data/maps/Town/scripts.pory':
        'script Town_EventScript_Nurse {\n    msgbox("Hi")\n    end\n}\n\nscript Town_Other {\n    goto(Town_EventScript_Nurse)\n}\n',
      // Generated from the .pory: not read, or the goto would count twice.
      'data/maps/Town/scripts.inc': 'Town_EventScript_Nurse::\n\tgoto Town_EventScript_Nurse\n',
      'data/maps/Town/map.json': JSON.stringify({
        object_events: [{ script: 'Town_EventScript_Nurse', local_id: 'LOCALID_NURSE' }],
        coord_events: [],
        bg_events: []
      }),
      'data/maps/Route/scripts.inc':
        'Route_EventScript_Sign::\n\tcall Town_EventScript_Nurse\n\tend\n',
      'data/maps/Route/map.json': JSON.stringify({ object_events: [], bg_events: [] }),
      'data/scripts/shared.inc': '\tgoto Town_EventScript_NurseTwo\n'
    })
    const found = findProjectScriptUses(at, 'Town_EventScript_Nurse')
    expect(found.declared).toMatchObject({
      file: 'data/maps/Town/scripts.pory',
      line: 1,
      map: 'Town'
    })
    expect(found.uses.map((place) => [place.file, place.line, place.text])).toEqual([
      ['data/maps/Route/scripts.inc', 2, 'call Town_EventScript_Nurse'],
      ['data/maps/Town/scripts.pory', 7, 'goto(Town_EventScript_Nurse)'],
      ['data/maps/Town/map.json', 0, 'object 0 (LOCALID_NURSE)']
    ])
  })

  it('answers nothing for a name that is not a label', () => {
    const at = project({ 'data/maps/Town/scripts.pory': 'script A {\n}\n' })
    expect(findProjectScriptUses(at, 'not a label')).toEqual({
      label: 'not a label',
      declared: null,
      uses: []
    })
  })
})

describe('searchProjectScripts', () => {
  it('finds words as written, case aside, each with the script it is in', () => {
    const at = project({
      'data/maps/Woods/scripts.pory':
        'script Woods_EventScript_Hiker {\n    msgbox("The rare ZORUA lives here.")\n    end\n}\n',
      'data/maps/Woods/map.json': '{}',
      'data/scripts/rumors.inc': 'Rumor_Text_Zorua::\n\t.string "I heard a Zorua…$"\n'
    })
    const found = searchProjectScripts(at, 'zorua')
    expect(found.places.map((place) => [place.map, place.script, place.line])).toEqual([
      ['Woods', 'Woods_EventScript_Hiker', 2],
      [null, 'Rumor_Text_Zorua', 1],
      [null, 'Rumor_Text_Zorua', 2]
    ])
    expect(searchProjectScripts(at, 'z').places).toEqual([])
  })
})
