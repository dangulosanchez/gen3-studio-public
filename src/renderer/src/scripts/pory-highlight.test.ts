import { describe, expect, it } from 'vitest'
import {
  enclosingCall,
  highlightPoryLine,
  isCommandPosition,
  wordBeforeCaret
} from './pory-highlight'

describe('poryscript highlighting', () => {
  it('colours keywords, commands, labels, strings, constants and comments', () => {
    const kinds = (line: string): string =>
      highlightPoryLine(line)
        .map((span) => `${span.kind}:${span.text}`)
        .join('|')
    expect(kinds('script MyTown_EventScript_Npc1 {')).toBe(
      'keyword:script|plain: |label:MyTown_EventScript_Npc1|plain: |brace:{'
    )
    expect(kinds('    msgbox("Hi \\"there\\"", MSGBOX_YESNO) # greet')).toBe(
      'plain:    |command:msgbox|brace:(|string:"Hi \\"there\\""|plain:, |constant:MSGBOX_YESNO|brace:)|plain: |comment:# greet'
    )
    expect(kinds('    if (flag(FLAG_TEMP_1)) {')).toBe(
      'plain:    |keyword:if|plain: |brace:(|keyword:flag|brace:(|constant:FLAG_TEMP_1|brace:))|plain: |brace:{'
    )
    expect(kinds('MyLabel:')).toBe('label:MyLabel|plain::')
    expect(kinds('    setvar(VAR_TEMP_1, 0x10)')).toBe(
      'plain:    |command:setvar|brace:(|constant:VAR_TEMP_1|plain:, |number:0x10|brace:)'
    )
    expect(kinds('    release')).toBe('plain:    |command:release')
  })

  it('knows the word, the position and the enclosing call for completion', () => {
    const source = '    special(HealPl'
    expect(wordBeforeCaret(source, source.length)).toEqual({ text: 'HealPl', start: 12 })
    expect(enclosingCall(source, source.length)).toBe('special')
    expect(isCommandPosition('    rele', 4)).toBe(true)
    expect(isCommandPosition('    setflag(FL', 12)).toBe(false)
    expect(enclosingCall('    applymovement(LOCALID_PLAYER, moves(walk_l', 46)).toBe('moves')
  })
})
