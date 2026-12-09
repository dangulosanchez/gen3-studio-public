import { describe, expect, it } from 'vitest'
import { matchingChoices, parseChoiceNumber, searchableChoiceLabel } from './choice-values'

describe('semantic choice values', () => {
  it('accepts decimal and hexadecimal raw ids without accepting partial input', () => {
    expect(parseChoiceNumber('405')).toBe(405)
    expect(parseChoiceNumber('0x195')).toBe(405)
    expect(parseChoiceNumber('0X195')).toBe(405)
    expect(parseChoiceNumber('0x')).toBeNull()
    expect(parseChoiceNumber('Littleroot')).toBeNull()
  })

  it('keeps the decimal and hexadecimal id visible in a searchable label', () => {
    expect(searchableChoiceLabel({ value: 405, label: 'Littleroot Town' })).toBe(
      'Littleroot Town · 405 · 0x195'
    )
  })

  it('finds named choices without requiring the caller to know their ids', () => {
    const choices = [
      { value: 406, label: 'Oldale Town' },
      { value: 405, label: 'Littleroot Town' },
      { value: 407, label: 'Petalburg City' }
    ]

    expect(matchingChoices(choices, 'little')).toEqual([{ value: 405, label: 'Littleroot Town' }])
    expect(matchingChoices(choices, '0x195')).toEqual([{ value: 405, label: 'Littleroot Town' }])
  })

  it('searches constants the same way, by name and by the constant itself', () => {
    // A project'svalue is a `TRAINER_` constant, and the name beside it is renamed
    // freely — "Alan" is TRAINER_GRUNT_SPACE_CENTER_1, which is the whole
    // reason scrolling a list of constants was useless.
    const choices = [
      { value: 'TRAINER_GRUNT_SPACE_CENTER_1', label: 'Alan · TRAINER_GRUNT_SPACE_CENTER_1' },
      { value: 'TRAINER_AARON', label: 'AARON · TRAINER_AARON' }
    ]

    expect(matchingChoices(choices, 'alan')).toEqual([choices[0]])
    expect(matchingChoices(choices, 'TRAINER_AARON')).toEqual([choices[1]])
    // No hexadecimal reading of something that is not a number.
    expect(matchingChoices(choices, 'nobody')).toEqual([])
  })

  it('finds a choice by the constant behind a friendlier label', () => {
    // The project shows byte 2 as "Wander around" because that is what the ROM
    // editor calls it; somebody in a decomp types the constant instead.
    const choices = [
      { value: 1, label: 'Look around', symbol: 'MOVEMENT_TYPE_LOOK_AROUND' },
      { value: 2, label: 'Wander around', symbol: 'MOVEMENT_TYPE_WANDER_AROUND' }
    ]

    expect(matchingChoices(choices, 'wander')).toEqual([choices[1]])
    expect(matchingChoices(choices, 'MOVEMENT_TYPE_WANDER')).toEqual([choices[1]])
    expect(matchingChoices(choices, '0x2')).toEqual([choices[1]])
  })
})
