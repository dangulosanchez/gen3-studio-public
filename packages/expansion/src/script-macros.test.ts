import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readScriptMacros } from './script-macros'

describe('event command macro discovery', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })
  function write(root: string, file: string, text: string): void {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  function fixture(): string {
    const root = mkdtempSync(join(tmpdir(), 'gen3-macros-'))
    roots.push(root)
    write(root, 'asm/macros/event.inc', '.macro special function:req\n.endm\nMSGBOX_DEFAULT = 4\n')
    write(
      root,
      'asm/macros/movement.inc',
      'create_movement_action walk_left, MOVEMENT_ACTION_WALK_NORMAL_LEFT\n'
    )
    write(
      root,
      'data/specials.inc',
      'def_special HealPlayerParty\ndef_special WaitForScene, waitstate=1\n'
    )
    return root
  }

  it('keeps the original tables when the entrypoint is absent', () => {
    const macros = readScriptMacros(fixture())
    expect([...macros.commands]).toEqual(['special'])
    expect(macros.symbols.has('MSGBOX_DEFAULT')).toBe(true)
    expect(macros.movementMacros.get('MOVEMENT_ACTION_WALK_NORMAL_LEFT')).toBe('walk_left')
    expect([...macros.waitstateSpecials]).toEqual(['WaitForScene'])
  })

  it('discovers included helpers, their signatures and symbols with nested cyclic includes', () => {
    const root = fixture()
    write(
      root,
      'data/event_scripts.s',
      '.include "asm/macros/event.inc"\r\n.include "asm/macros/story.inc" @ commands\r\n.include "asm/macros/story.inc"\r\n'
    )
    write(
      root,
      'asm/macros/story.inc',
      '@ A story beat.\n.macro story_beat frames=30\n.endm\nSTORY_READY = 1\n.include "asm/macros/story/nested.inc"\n'
    )
    write(
      root,
      'asm/macros/story/nested.inc',
      '.macro story_notice actor:req\n.endm\n.include "asm/macros/story.inc"\n'
    )
    const macros = readScriptMacros(root)
    expect([...macros.commands]).toEqual(['special', 'story_beat', 'story_notice'])
    expect(macros.signatures.get('story_beat')).toEqual({
      parameters: [{ name: 'frames', required: false, defaultValue: '30' }],
      help: 'A story beat.'
    })
    expect(macros.signatures.get('story_notice')?.parameters).toEqual([
      { name: 'actor', required: true, defaultValue: null }
    ])
    expect(macros.symbols.has('STORY_READY')).toBe(true)
  })

  it('excludes commented, unreferenced, generic, movement and escaping sources', () => {
    const root = fixture()
    write(
      root,
      'data/event_scripts.s',
      [
        '@ .include "asm/macros/commented.inc"',
        '// .include "asm/macros/commented.inc"',
        '/*\n.include "asm/macros/commented.inc"\n*/',
        '.include "asm/macros.inc"',
        '.include "asm/macros/movement.inc"',
        '.include "data/maps/Town/scripts.inc"',
        '.include "asm/macros/../../outside.inc"',
        '.include "/tmp/outside.inc"',
        '.include "asm/macros/story.inc"'
      ].join('\n')
    )
    write(root, 'asm/macros.inc', '.include "asm/macros/map.inc"\n.macro generic\n.endm\n')
    write(root, 'asm/macros/map.inc', '.macro map_script\n.endm\n')
    write(root, 'asm/macros/unused.inc', '.macro unused\n.endm\n')
    write(root, 'data/maps/Town/scripts.inc', '.macro map_local\n.endm\n')
    write(
      root,
      'asm/macros/story.inc',
      '/*\n.macro commented\n.endm\n*/\n.macro story_heal_party\n.endm\n'
    )
    expect([...readScriptMacros(root).commands]).toEqual(['special', 'story_heal_party'])
  })

  it('does not read a macro include symlink outside the project', () => {
    const root = fixture()
    const outside = fixture()
    write(outside, 'external.inc', '.macro external_command\n.endm\n')
    symlinkSync(join(outside, 'external.inc'), join(root, 'asm/macros/external.inc'))
    write(root, 'data/event_scripts.s', '.include "asm/macros/external.inc"\n')
    expect([...readScriptMacros(root).commands]).toEqual(['special'])
  })

  it('reports a missing included command source rather than silently dropping commands', () => {
    const root = fixture()
    write(root, 'data/event_scripts.s', '.include "asm/macros/missing.inc"\n')
    expect(() => readScriptMacros(root)).toThrow(/ENOENT/u)
  })
})
