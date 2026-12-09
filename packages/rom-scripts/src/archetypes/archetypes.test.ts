import { describe, expect, it } from 'vitest'
import type { ScriptCommand } from '../commands/decoder'
import { BROKEN_SCRIPT, hasNoScript, NO_SCRIPT, recogniseScriptArchetype } from './archetypes'

/**
 * The recognition rules, without a ROM.
 *
 * Each case is the smallest command sequence that should decide, because the
 * rules are about which command is *present*, not about a whole script. The
 * corpus test beside the operations proves the rules fire on real data;
 * these prove they fire on the right thing and stay silent otherwise.
 */

/** Just enough of a command for the classifier, which reads two fields. */
function command(mnemonic: string, ...operands: readonly number[]): ScriptCommand {
  return {
    offset: 0,
    length: 1,
    opcode: 0,
    mnemonic,
    operands: operands.map((value) => ({ key: 'value', value }) as never),
    controlFlow: { continues: true } as never,
    confidence: 'verified' as never
  }
}

describe('recognising what a script is', () => {
  it('names a cut tree by the move it asks for', () => {
    const archetype = recogniseScriptArchetype([
      command('lockall'),
      command('checkflag', 0x86a),
      command('checkpartymove', 15),
      command('setfieldeffectargument', 0)
    ])

    // The mapper's word for it, not the check's.
    expect(archetype).toMatchObject({
      id: 'field-move-obstacle',
      label: 'Cut tree',
      confidence: 'certain'
    })
  })

  it.each([
    [70, 'Strength boulder'],
    [249, 'Breakable rock'],
    [57, 'Surf spot']
  ])('names field move %i as %s', (move, label) => {
    expect(recogniseScriptArchetype([command('checkpartymove', move)])).toMatchObject({ label })
  })

  it('falls back to a generic name for a field move it has no word for', () => {
    const archetype = recogniseScriptArchetype([command('checkpartymove', 200)])
    expect(archetype).toMatchObject({ id: 'field-move-obstacle', detail: 'move 200' })
    // Still certain: `checkpartymove` decides the archetype even when the
    // particular move is unknown.
    expect(archetype?.confidence).toBe('certain')
  })

  it('prefers the trainer battle when a script both fights and talks', () => {
    // Nearly every trainer script also shows text. Ordering is the whole rule.
    expect(
      recogniseScriptArchetype([command('loadword', 0), command('trainerbattle', 0)])
    ).toMatchObject({ id: 'trainer-battle' })
  })

  it('does not call a plain conversation a one-time one', () => {
    expect(recogniseScriptArchetype([command('loadword', 0), command('callstd', 4)])).toMatchObject(
      {
        id: 'conversation',
        confidence: 'likely'
      }
    )
  })

  it('calls it one-time only when it both speaks and sets a flag', () => {
    const archetype = recogniseScriptArchetype([
      command('loadword', 0),
      command('callstd', 4),
      command('setflag', 0x2b3)
    ])
    expect(archetype).toMatchObject({ id: 'one-time-conversation', confidence: 'likely' })
    // The flag is the useful part: it is what the author has to not reuse.
    expect(archetype?.detail).toBe('sets flag 0x2B3')
  })

  it('reports a shop, a gift and a static battle by their deciding command', () => {
    expect(recogniseScriptArchetype([command('pokemart', 0)])).toMatchObject({ id: 'shop' })
    expect(recogniseScriptArchetype([command('givemon', 0)])).toMatchObject({ id: 'gift-pokemon' })
    expect(recogniseScriptArchetype([command('setwildbattle', 0)])).toMatchObject({
      id: 'static-encounter'
    })
  })

  it('ranks a special below anything more specific', () => {
    // A great many scripts call a special as well as doing something nameable;
    // reaching the special rule must mean it was the only notable thing.
    expect(
      recogniseScriptArchetype([command('special', 0xf3), command('givemon', 0)])
    ).toMatchObject({ id: 'gift-pokemon' })
    expect(recogniseScriptArchetype([command('special', 0xf3)])).toMatchObject({
      id: 'runs-special',
      detail: 'special 0xF3'
    })
  })

  it('says nothing rather than guess', () => {
    // Failing to recognise costs readability; guessing wrong is a lie on the
    // screen. An unmatched script is displayed as the script it is.
    expect(recogniseScriptArchetype([command('lockall'), command('releaseall')])).toBeNull()
    expect(recogniseScriptArchetype([])).toBeNull()
  })

  it('keeps "no script" and "broken pointer" apart', () => {
    // 778 object events in a stock Emerald have no script and every one is
    // deliberate, so this must never read as a defect. A non-null pointer that
    // leads nowhere is a defect.
    expect(hasNoScript(0)).toBe(true)
    expect(hasNoScript(0xffffffff)).toBe(false)
    expect(NO_SCRIPT.label).toBe('No script')
    expect(BROKEN_SCRIPT.label).toMatch(/nowhere/u)
  })
})
