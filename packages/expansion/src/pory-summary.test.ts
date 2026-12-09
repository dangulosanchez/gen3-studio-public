import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sharedScriptSummary, spriteLabel, summariseMapScripts } from './pory-summary'

/**
 * Reading what a script does out of the script.
 *
 * Written against a directory this test makes, rather than a real project: the
 * shapes below are the ones the user's 432 imported scripts actually take, and
 * pinning them here means a change to the reader fails on the shape rather
 * than on somebody's hack having been edited that morning.
 */
describe('what a map’s scripts do', () => {
  let root: string

  const withPory = (text: string): ReturnType<typeof summariseMapScripts> => {
    mkdirSync(join(root, 'data/maps/TestTown'), { recursive: true })
    writeFileSync(join(root, 'data/maps/TestTown/scripts.pory'), text, 'utf8')
    return summariseMapScripts(root, 'TestTown')
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gen3-pory-summary-'))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('quotes what a person says, not the name of the file it is in', () => {
    const summaries = withPory(`
mapscripts TestTown_MapScripts {}

script TestTown_EventScript_Npc1 {
    lock
    faceplayer
    msgbox("Have you seen the flowers\\nnear the cave entrance?", MSGBOX_DEFAULT)
    release
    end
}
`)
    const npc = summaries.get('TestTown_EventScript_Npc1')
    expect(npc?.firstText).toBe('Have you seen the flowers near the cave entrance?')
    expect(npc?.archetype?.id).toBe('talk')
  })

  it('quotes a message wrapped over several lines, not just its first line', () => {
    const summaries = withPory(`
mapscripts TestTown_MapScripts {}

script TestTown_EventScript_Long {
    msgbox("Have you seen the flowers near the\\n"
        "cave entrance? I planted those!", MSGBOX_AUTOCLOSE)
    end
}
`)
    expect(summaries.get('TestTown_EventScript_Long')?.firstText).toBe(
      'Have you seen the flowers near the cave entrance? I planted those!'
    )
  })

  it('follows msgbox to a text block in the same file', () => {
    const summaries = withPory(`
mapscripts TestTown_MapScripts {}

script TestTown_EventScript_Sign {
    msgbox(TestTown_Text_Sign, MSGBOX_SIGN)
    end
}

text TestTown_Text_Sign {
    "Route 1 ロ Example Town\\nRoute 2 ワ"
}
`)
    // The arrows are byte 7B and its siblings; `charmap.txt` gives each of them
    // a katakana name as well as an arrow name, and the importer wrote the
    // katakana. The game draws an arrow, so the row says one.
    expect(summaries.get('TestTown_EventScript_Sign')?.firstText).toBe(
      'Route 1 ← Example Town Route 2 →'
    )
  })

  it('quotes a trainer’s challenge rather than the speech they make after losing', () => {
    const summaries = withPory(`
mapscripts TestTown_MapScripts {}

script TestTown_EventScript_Youngster {
    trainerbattle_single(TRAINER_YOUNGSTER_CALVIN, "I'm looking for a battle!", "You won. It's all yours.")
    msgbox("Head over east for Route 2.", MSGBOX_AUTOCLOSE)
    end
}
`)
    const trainer = summaries.get('TestTown_EventScript_Youngster')
    expect(trainer?.firstText).toBe("I'm looking for a battle!")
    expect(trainer?.archetype?.id).toBe('trainer')
    expect(trainer?.archetype?.detail).toBe('YOUNGSTER CALVIN')
  })

  it('tells a script that always says the same thing from one that does not', () => {
    const summaries = withPory(`
mapscripts TestTown_MapScripts {}

script TestTown_EventScript_Gate {
    lock
    if (flag(FLAG_BADGE01_GET) == TRUE) {
        msgbox("Go right ahead.", MSGBOX_DEFAULT)
    } else {
        msgbox("Nobody gets through without a Badge.", MSGBOX_DEFAULT)
    }
    release
    end
}
`)
    expect(summaries.get('TestTown_EventScript_Gate')?.archetype?.id).toBe('conditional-talk')
  })

  it('says nothing rather than guessing at a shape it does not know', () => {
    const summaries = withPory(`
mapscripts TestTown_MapScripts {}

script TestTown_EventScript_Odd {
    setvar(VAR_TEMP_1, 3)
    special(DoSomethingUnusual)
    end
}
`)
    const odd = summaries.get('TestTown_EventScript_Odd')
    expect(odd).toBeDefined()
    expect(odd?.archetype).toBeNull()
    expect(odd?.firstText).toBe('')
  })

  it('recognises the scripts no map declares', () => {
    // An object pointing at one of these has no body in its own file; the
    // sprite and the shared label are the whole meaning.
    expect(sharedScriptSummary('EventScript_CutTree')?.archetype?.label).toBe('Cut tree')
    expect(sharedScriptSummary('Common_EventScript_FindItem')?.archetype?.id).toBe('item-ball')
    expect(sharedScriptSummary('TestTown_EventScript_Npc1')).toBeNull()
  })

  /**
   * Most maps in a ported project are still vanilla assembly — the importer
   * takes one map at a time — and they are browsed just as often.
   */
  it('reads a map whose scripts are still assembly', () => {
    mkdirSync(join(root, 'data/maps/AsmTown'), { recursive: true })
    writeFileSync(
      join(root, 'data/maps/AsmTown/scripts.inc'),
      [
        'AsmTown_MapScripts::',
        '\t.byte 0',
        '',
        'AsmTown_EventScript_Boy::',
        '\tlock',
        '\tfaceplayer',
        '\tmsgbox AsmTown_Text_Boy, MSGBOX_DEFAULT',
        '\trelease',
        '\tend',
        '',
        'AsmTown_EventScript_Youngster::',
        '\ttrainerbattle_single TRAINER_YOUNGSTER_BEN, AsmTown_Text_Intro, AsmTown_Text_Defeat',
        '\tmsgbox AsmTown_Text_Boy, MSGBOX_AUTOCLOSE',
        '\tend',
        '',
        'AsmTown_EventScript_Gate::',
        '\tgoto_if_set FLAG_BADGE01_GET, AsmTown_EventScript_Boy',
        '\tmsgbox AsmTown_Text_Boy, MSGBOX_DEFAULT',
        '\tend',
        '',
        'AsmTown_Text_Boy:',
        '\t.string "I like shorts!\\n"',
        '\t.string "They\'re comfy and easy to wear!$"',
        '',
        'AsmTown_Text_Intro:',
        '\t.string "Let\'s battle!$"',
        '',
        'AsmTown_Text_Defeat:',
        '\t.string "I lost!$"',
        ''
      ].join('\n'),
      'utf8'
    )
    const summaries = summariseMapScripts(root, 'AsmTown')

    const boy = summaries.get('AsmTown_EventScript_Boy')
    // The `$` is assembly's string terminator, not something anyone said.
    expect(boy?.firstText).toBe("I like shorts! They're comfy and easy to wear!")
    expect(boy?.archetype?.id).toBe('talk')

    const trainer = summaries.get('AsmTown_EventScript_Youngster')
    expect(trainer?.firstText).toBe("Let's battle!")
    expect(trainer?.archetype?.detail).toBe('YOUNGSTER BEN')

    // A jump that only sometimes happens is assembly's way of writing `if`.
    expect(summaries.get('AsmTown_EventScript_Gate')?.archetype?.id).toBe('conditional-talk')
    // A block of words is not a script and is never offered as one.
    expect(summaries.has('AsmTown_Text_Boy')).toBe(false)
  })

  it('does not print a wall of braille dots as dialogue', () => {
    const summaries = withPory(`
mapscripts TestTown_MapScripts {}

script TestTown_EventScript_Wall {
    lockall
    braillemessage(TestTown_Braille_Abc)
    waitbuttonpress
    releaseall
    end
}
`)
    const wall = summaries.get('TestTown_EventScript_Wall')
    expect(wall?.archetype?.id).toBe('braille')
    expect(wall?.firstText).toBe('')
  })

  it('names a person by their sprite', () => {
    expect(spriteLabel('OBJ_EVENT_GFX_BRENDAN_NORMAL')).toBe('Brendan Normal')
    expect(spriteLabel('OBJ_EVENT_GFX_ITEM_BALL')).toBe('Item Ball')
    // Something that is not a graphics constant is left exactly as it reads.
    expect(spriteLabel('VAR_OBJ_GFX_ID_0')).toBe('VAR_OBJ_GFX_ID_0')
  })
})
