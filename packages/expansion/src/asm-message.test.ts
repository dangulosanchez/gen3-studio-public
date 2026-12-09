import { describe, expect, it } from 'vitest'
import { findAsmMessages } from './asm-message'

const FILE = `Route102_MapScripts::
	.byte 0

Route102_EventScript_LittleBoy::
	msgbox Route102_Text_ImNotVeryTall, MSGBOX_NPC
	end

Route102_EventScript_Calvin::
	trainerbattle_single TRAINER_CALVIN_1, Route102_Text_CalvinIntro, Route102_Text_CalvinDefeated, Route102_EventScript_CalvinRegisterMatchCallAfterBattle
	specialvar VAR_RESULT, ShouldTryRematchBattle
	goto_if_eq VAR_RESULT, TRUE, Route102_EventScript_CalvinRematch
	msgbox Route102_Text_CalvinPostBattle, MSGBOX_DEFAULT @ after the battle
	release
	end

Route102_EventScript_CalvinRematch::
	msgbox Route102_Text_NotThisOne, MSGBOX_DEFAULT
	end

Route102_Text_ImNotVeryTall:
	.string "I'm…not very tall, so I sink right\\n"
	.string "into tall grass.$"
`

describe('findAsmMessages', () => {
  it('finds the label a msgbox names', () => {
    expect(findAsmMessages(FILE, 'Route102_EventScript_LittleBoy')).toEqual([
      { command: 'msgbox', textLabel: 'Route102_Text_ImNotVeryTall' }
    ])
  })

  it('reads a trainer’s intro and defeat, and stops at the next label', () => {
    const found = findAsmMessages(FILE, 'Route102_EventScript_Calvin')
    expect(found.map((entry) => entry.textLabel)).toEqual([
      'Route102_Text_CalvinIntro',
      'Route102_Text_CalvinDefeated',
      // The script it continues to after the battle is a label too; the
      // caller keeps only labels that declare words.
      'Route102_EventScript_CalvinRegisterMatchCallAfterBattle',
      'Route102_Text_CalvinPostBattle'
    ])
  })

  it('never offers a constant or a label another block shows', () => {
    const found = findAsmMessages(FILE, 'Route102_EventScript_Calvin')
    expect(found.some((entry) => /^TRAINER_|^MSGBOX_|^VAR_/u.test(entry.textLabel))).toBe(false)
    expect(found.some((entry) => entry.textLabel === 'Route102_Text_NotThisOne')).toBe(false)
  })

  it('is empty for a label the file does not declare', () => {
    expect(findAsmMessages(FILE, 'Nowhere')).toEqual([])
  })
})
