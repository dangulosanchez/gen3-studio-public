import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseAsmMapScriptEntries, readMapScriptFile } from './project-scripts'

/**
 * `parseAsmMapScriptEntries` against real files on disk, not inline strings —
 * the shape `readMapScriptFile` hands it is a project-relative path into a
 * real `data/maps/<Map>/scripts.inc`, and the two real fixtures below are
 * verbatim excerpts of `Route126/scripts.inc` and `FortreeCity_Gym/scripts.inc`
 * from the pokeemerald-expansion reference tree (measured 2026-09-18): the
 * plain `map_script TYPE, Label` shape and the `MAP_SCRIPT_ON_WARP_INTO_MAP_TABLE`
 * / `map_script_2` condition-table shape it points at.
 *
 * This is the assembly counterpart to the poryscript-side coverage in
 * `pory.test.ts` — same entry shape, read off the other source.
 */
describe('a map-scripts table read off hand-written assembly', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  function fixture(mapName: string, scriptsInc: string): string {
    const root = mkdtempSync(join(tmpdir(), 'gen3-asm-map-scripts-'))
    roots.push(root)
    const directory = join(root, 'data/maps', mapName)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'scripts.inc'), scriptsInc)
    return root
  }

  it('reads a plain map_script entry, table shape one', () => {
    const root = fixture(
      'Route126',
      [
        'Route126_MapScripts::',
        '\tmap_script MAP_SCRIPT_ON_TRANSITION, Route126_OnTransition',
        '\t.byte 0',
        '',
        'Route126_OnTransition:',
        '\tcall_if_set FLAG_SYS_WEATHER_CTRL, Common_EventScript_SetAbnormalWeather',
        '\tend',
        ''
      ].join('\n')
    )

    const file = readMapScriptFile(root, 'Route126')
    expect(file.source).toBe('asm')
    expect(file.hasMapScripts).toBe(true)
    expect(file.stub).toBe(false)

    const entries = parseAsmMapScriptEntries(
      readFileSync(join(root, 'data/maps/Route126/scripts.inc'), 'utf8'),
      'Route126_MapScripts'
    )
    expect(entries).toEqual([
      { type: 'MAP_SCRIPT_ON_TRANSITION', script: 'Route126_OnTransition' }
    ])
  })

  it('reads a condition table, table shape two, populated by map_script_2', () => {
    const root = fixture(
      'FortreeCity_Gym',
      [
        'FortreeCity_Gym_MapScripts::',
        '\tmap_script MAP_SCRIPT_ON_TRANSITION, FortreeCity_Gym_OnTransition',
        '\tmap_script MAP_SCRIPT_ON_WARP_INTO_MAP_TABLE, FortreeCity_Gym_OnWarp',
        '\t.byte 0',
        '',
        'FortreeCity_Gym_OnTransition:',
        '\tspecial RotatingGate_InitPuzzle',
        '\tend',
        '',
        'FortreeCity_Gym_OnWarp:',
        '\tmap_script_2 VAR_TEMP_0, VAR_TEMP_0, FortreeCity_Gym_EventScript_InitRotatingGates',
        '\t.2byte 0',
        '',
        '@ NOTE: this rotating gate puzzle makes use of VAR_TEMP_0 - VAR_TEMP_3',
        'FortreeCity_Gym_EventScript_InitRotatingGates::',
        '\tend',
        ''
      ].join('\n')
    )

    const source = readFileSync(join(root, 'data/maps/FortreeCity_Gym/scripts.inc'), 'utf8')
    const entries = parseAsmMapScriptEntries(source, 'FortreeCity_Gym_MapScripts')
    expect(entries).toEqual([
      { type: 'MAP_SCRIPT_ON_TRANSITION', script: 'FortreeCity_Gym_OnTransition' },
      {
        type: 'MAP_SCRIPT_ON_WARP_INTO_MAP_TABLE',
        cases: [
          {
            variable: 'VAR_TEMP_0',
            value: 'VAR_TEMP_0',
            script: 'FortreeCity_Gym_EventScript_InitRotatingGates'
          }
        ]
      }
    ])
  })

  it('degrades gracefully on a malformed table rather than throwing or over-reading', () => {
    // Three faults at once: no `.byte 0` terminator (bounded by the next label
    // instead), one line with broken syntax (missing the comma before the
    // label, so it is skipped rather than mis-parsed), and an
    // ON_FRAME_TABLE entry naming a sub-table that was never declared.
    const root = fixture(
      'BrokenTown',
      [
        'BrokenTown_MapScripts::',
        '\tmap_script MAP_SCRIPT_ON_TRANSITION, BrokenTown_OnTransition',
        '\tmap_script MAP_SCRIPT_ON_FRAME_TABLE BrokenTown_Missing',
        '\tmap_script MAP_SCRIPT_ON_LOAD, BrokenTown_OnLoad',
        '',
        'BrokenTown_OnTransition:',
        '\tend',
        '',
        'BrokenTown_OnLoad:',
        '\tend',
        ''
      ].join('\n')
    )

    const file = readMapScriptFile(root, 'BrokenTown')
    expect(file.source).toBe('asm')
    expect(file.hasMapScripts).toBe(true)

    const source = readFileSync(join(root, 'data/maps/BrokenTown/scripts.inc'), 'utf8')
    const entries = parseAsmMapScriptEntries(source, 'BrokenTown_MapScripts')
    // The malformed ON_FRAME_TABLE line (missing its comma) is not recognised
    // as an entry at all — skipped, not guessed at — so only the two
    // well-formed lines around it come back.
    expect(entries).toEqual([
      { type: 'MAP_SCRIPT_ON_TRANSITION', script: 'BrokenTown_OnTransition' },
      { type: 'MAP_SCRIPT_ON_LOAD', script: 'BrokenTown_OnLoad' }
    ])
  })

  it('returns nothing for a table or a sub-table that is not declared, rather than throwing', () => {
    const root = fixture('EmptyTown', 'EmptyTown_MapScripts::\n\t.byte 0\n')
    const source = readFileSync(join(root, 'data/maps/EmptyTown/scripts.inc'), 'utf8')
    expect(parseAsmMapScriptEntries(source, 'EmptyTown_MapScripts')).toEqual([])
    expect(parseAsmMapScriptEntries(source, 'NoSuchTable_MapScripts')).toEqual([])
  })
})
