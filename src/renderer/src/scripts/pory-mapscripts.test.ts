import { parsePory } from '@gen3/rom-scripts'
import { describe, expect, it } from 'vitest'
import {
  addEntry,
  addRow,
  entryText,
  readMapScripts,
  removeEntry,
  replaceSpan,
  type MapScriptsBlock
} from './pory-mapscripts'

const FILE = `mapscripts M_MapScripts {
    MAP_SCRIPT_ON_TRANSITION: M_OnTransition
    MAP_SCRIPT_ON_RESUME {
        setflag(FLAG_TEMP_1)
    }
    MAP_SCRIPT_ON_FRAME_TABLE [
        VAR_TEMP_0, 0: M_EventScript_Cutscene
        VAR_TEMP_1, 2 {
            setvar(VAR_TEMP_1, 3)
        }
    ]
}

script M_OnTransition {
    end
}
`

const blockOf = (source: string): MapScriptsBlock => {
  const statement = parsePory(source).statements.find((entry) => entry.kind === 'mapscripts')
  if (statement === undefined) throw new Error('no mapscripts')
  const block = readMapScripts(source, statement.span)
  if (block === null) throw new Error('unread')
  return block
}

describe('readMapScripts', () => {
  it('reads entries, their labels or steps, and the rows of a table', () => {
    const block = blockOf(FILE)
    expect(block.name).toBe('M_MapScripts')
    expect(block.entries.map((entry) => [entry.type, entry.target?.kind ?? 'table'])).toEqual([
      ['MAP_SCRIPT_ON_TRANSITION', 'label'],
      ['MAP_SCRIPT_ON_RESUME', 'inline'],
      ['MAP_SCRIPT_ON_FRAME_TABLE', 'table']
    ])
    const rows = block.entries[2].rows ?? []
    expect(rows.map((row) => [row.variable, row.value, row.target.kind])).toEqual([
      ['VAR_TEMP_0', '0', 'label'],
      ['VAR_TEMP_1', '2', 'inline']
    ])
  })
})

describe('map script edits', () => {
  it('points an entry at another script, touching only its label', () => {
    const entry = blockOf(FILE).entries[0]
    if (entry.target?.kind !== 'label') throw new Error('no label')
    expect(replaceSpan(FILE, entry.target.span, 'M_OnEnter')).toBe(
      FILE.replace(
        'MAP_SCRIPT_ON_TRANSITION: M_OnTransition',
        'MAP_SCRIPT_ON_TRANSITION: M_OnEnter'
      )
    )
  })

  it('removes an entry and a row by their lines', () => {
    const block = blockOf(FILE)
    expect(removeEntry(FILE, block.entries[0])).toBe(
      FILE.replace('    MAP_SCRIPT_ON_TRANSITION: M_OnTransition\n', '')
    )
    const row = (block.entries[2].rows ?? [])[0]
    expect(removeEntry(FILE, row)).toBe(
      FILE.replace('        VAR_TEMP_0, 0: M_EventScript_Cutscene\n', '')
    )
  })

  it('adds an entry, a table and a row that read back', () => {
    const block = blockOf(FILE)
    const added = addEntry(FILE, block, entryText('MAP_SCRIPT_ON_LOAD', 'M_OnLoad'))
    expect(added).toContain('    ]\n    MAP_SCRIPT_ON_LOAD: M_OnLoad\n}')
    expect(blockOf(added).entries).toHaveLength(4)

    const withRow = addRow(FILE, block.entries[2], 'VAR_STORY, 5: M_EventScript_Later')
    expect(withRow).toContain('        }\n        VAR_STORY, 5: M_EventScript_Later\n    ]')
    expect(blockOf(withRow).entries[2].rows).toHaveLength(3)

    const empty = 'mapscripts E_MapScripts {}\n'
    const opened = addEntry(empty, blockOf(empty), entryText('MAP_SCRIPT_ON_FRAME_TABLE', 'E_Go'))
    expect(opened).toBe(
      'mapscripts E_MapScripts {\n    MAP_SCRIPT_ON_FRAME_TABLE [\n        VAR_TEMP_0, 0: E_Go\n    ]\n}\n'
    )
    expect(blockOf(opened).entries[0].rows?.[0]).toMatchObject({
      variable: 'VAR_TEMP_0',
      value: '0'
    })
  })
})
