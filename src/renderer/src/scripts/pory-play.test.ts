import { parsePory } from '@gen3/rom-scripts'
import { describe, expect, it } from 'vitest'
import { EMPTY_WORLD, playInputs, playScript, type PlayBeat } from './pory-play'

const FILE = `script Chooser {
    lock
    faceplayer
    if (flag(FLAG_TALKED)) {
        msgbox("Back again?", MSGBOX_NPC)
        end
    }
    msgbox("Want a Potion?", MSGBOX_YESNO)
    switch (var(VAR_RESULT)) {
        case YES:
            giveitem(ITEM_POTION, 2)
            setflag(FLAG_TALKED)
            msgbox("Take care!")
        case NO:
            msgbox("Suit yourself.")
    }
    call(Helper)
    release
    end
}

script Helper {
    msgbox("From the helper.")
    return
}

script Fighter {
    trainerbattle_single(TRAINER_CALVIN_1, Fighter_Intro, "I lost!", Fighter_After)
    msgbox("Never reached.")
    end
}

script Fighter_After {
    msgbox("Good battle.")
    end
}

text Fighter_Intro {
    "Let's battle!"
}

script Unsure {
    if (var(VAR_STORY) == STORY_DONE) {
        msgbox("Done.")
    } else {
        msgbox("Not yet.")
    }
    goto(Elsewhere)
}
`

const said = (beats: readonly PlayBeat[]): string[] =>
  beats.filter((beat) => beat.kind === 'say').map((beat) => beat.text)

describe('playScript', () => {
  it('stops at a yes-or-no and asks, then takes the branch the answer picks', () => {
    const asked = playScript(FILE, 'Chooser')
    expect(said(asked.beats)).toEqual(['Want a Potion?'])
    expect(asked.pending?.options).toEqual(['No', 'Yes'])

    const yes = playScript(FILE, 'Chooser', EMPTY_WORLD, [1])
    // A case never runs on into the next: poryscript ends each one by going
    // past the switch (checked against its compiler).
    expect(said(yes.beats)).toEqual(['Want a Potion?', 'Take care!', 'From the helper.'])
    expect(
      yes.beats.some((beat) => beat.kind === 'effect' && beat.text.includes('ITEM_POTION'))
    ).toBe(true)
    expect(yes.world.flags.get('FLAG_TALKED')).toBe(true)
    expect(yes.pending).toBeNull()
    expect(yes.ending).toBe('The script ends.')

    const no = playScript(FILE, 'Chooser', EMPTY_WORLD, [0])
    expect(said(no.beats)).toEqual(['Want a Potion?', 'Suit yourself.', 'From the helper.'])
  })

  it('reads the world it starts in', () => {
    const again = playScript(FILE, 'Chooser', {
      ...EMPTY_WORLD,
      flags: new Map([['FLAG_TALKED', true]])
    })
    expect(said(again.beats)).toEqual(['Back again?'])
  })

  it('plays a trainer battle through to the script after it, once', () => {
    const first = playScript(FILE, 'Fighter')
    expect(said(first.beats)).toEqual(["Let's battle!", 'I lost!', 'Good battle.'])
    expect(first.world.defeated.has('TRAINER_CALVIN_1')).toBe(true)
    const second = playScript(FILE, 'Fighter', first.world)
    expect(said(second.beats)).toEqual(['Never reached.'])
  })

  it('asks what it cannot decide, and says where it cannot follow', () => {
    const unsure = playScript(FILE, 'Unsure')
    expect(unsure.pending?.prompt).toContain('VAR_STORY')
    const done = playScript(FILE, 'Unsure', EMPTY_WORLD, [1])
    expect(said(done.beats)).toEqual(['Done.'])
    expect(done.beats.at(-1)).toMatchObject({ kind: 'note' })
    expect(done.beats.at(-1)?.text).toContain('Elsewhere')
  })

  it('shares an empty case with the case after it', () => {
    const shared = `script S {
    switch (var(VAR_X)) {
        case 1:
        case 2:
            msgbox("One or two.")
        default:
            msgbox("Anything else.")
    }
    end
}
`
    const one = { ...EMPTY_WORLD, vars: new Map([['VAR_X', 1]]) }
    expect(said(playScript(shared, 'S', one).beats)).toEqual(['One or two.'])
    const five = { ...EMPTY_WORLD, vars: new Map([['VAR_X', 5]]) }
    expect(said(playScript(shared, 'S', five).beats)).toEqual(['Anything else.'])
  })

  it('stops a loop that never ends', () => {
    const looping = playScript('script L {\n    while {\n        setflag(FLAG_X)\n    }\n}\n', 'L')
    expect(looping.beats.at(-1)?.text).toContain('Stopped')
  })

  it('lists what a script reads, for choosing where to start', () => {
    const inputs = playInputs(parsePory(FILE), 'Chooser')
    expect(inputs.flags).toEqual(['FLAG_TALKED'])
    expect(playInputs(parsePory(FILE), 'Fighter').trainers).toEqual(['TRAINER_CALVIN_1'])
    expect(playInputs(parsePory(FILE), 'Unsure').vars).toEqual(['VAR_STORY'])
  })
})
