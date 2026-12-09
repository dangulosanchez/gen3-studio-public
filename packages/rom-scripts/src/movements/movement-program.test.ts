import { describe, expect, it } from 'vitest'
import { ScriptRomBuilder } from '../synthetic-script.fixture'
import {
  allMovementActionTokens,
  decodeMovementProgram,
  encodeMovementProgram,
  MAX_MOVEMENT_ACTION,
  movementActionName,
  MOVEMENT_STEP_END,
  resolveMovementActionToken
} from './movement-program'

describe('movement action table', () => {
  it('runs contiguously from face_down to fly_down', () => {
    expect(movementActionName(0x00)).toBe('face_down')
    expect(movementActionName(0x0b)).toBe('walk_normal_right')
    expect(movementActionName(0x3e)).toBe('face_player')
    expect(movementActionName(0x9d)).toBe('fly_down')
    expect(MAX_MOVEMENT_ACTION).toBe(0x9d)
  })

  it('names the terminator and nothing between it and the defined range', () => {
    expect(movementActionName(MOVEMENT_STEP_END)).toBe('step_end')
    expect(movementActionName(0x9e)).toBeNull()
    expect(movementActionName(0xfd)).toBeNull()
  })
})

describe('decodeMovementProgram', () => {
  it('reads actions up to the terminator and reports the encoded length', () => {
    const rom = new ScriptRomBuilder().write(0x100, [0x09, 0x09, 0x02, MOVEMENT_STEP_END]).build()

    const program = decodeMovementProgram(rom, 0x100)

    expect(program.terminated).toBe(true)
    expect(program.length).toBe(4)
    expect(program.actions.map((action) => action.name)).toEqual([
      'walk_normal_up',
      'walk_normal_up',
      'face_left'
    ])
  })

  it('carries an unknown action through by value rather than failing', () => {
    // Every action is one byte with no operands, so an unrecognised value
    // cannot desynchronise the stream. That is why this can be permissive
    // where the script decoder has to refuse an unknown opcode outright.
    const rom = new ScriptRomBuilder().write(0x100, [0x00, 0xc3, 0x01, MOVEMENT_STEP_END]).build()

    const program = decodeMovementProgram(rom, 0x100)

    expect(program.terminated).toBe(true)
    expect(program.actions).toHaveLength(3)
    expect(program.actions[1]).toEqual({ value: 0xc3, name: null })
  })

  it('reports an unterminated program instead of running to the end of the ROM', () => {
    const rom = new ScriptRomBuilder(0x104).write(0x100, [0x00, 0x01, 0x02, 0x03]).build()

    const program = decodeMovementProgram(rom, 0x100)

    expect(program.terminated).toBe(false)
    expect(program.actions).toHaveLength(4)
  })

  it('reads an immediately terminated program as empty', () => {
    const rom = new ScriptRomBuilder().write(0x100, [MOVEMENT_STEP_END]).build()
    const program = decodeMovementProgram(rom, 0x100)

    expect(program.actions).toHaveLength(0)
    expect(program.terminated).toBe(true)
    expect(program.length).toBe(1)
  })
})

describe('movement round trip', () => {
  it.each([
    ['a normal walk', [0x09, 0x09, 0x0a, 0x02, MOVEMENT_STEP_END]],
    ['unknown actions', [0x00, 0xc3, 0xa0, 0x01, MOVEMENT_STEP_END]],
    ['empty', [MOVEMENT_STEP_END]],
    ['every defined action', [...Array.from({ length: 0x9e }, (_, i) => i), MOVEMENT_STEP_END]]
  ])('re-encodes %s byte for byte', (_name, bytes) => {
    const rom = new ScriptRomBuilder().write(0x100, bytes).build()
    const program = decodeMovementProgram(rom, 0x100)

    expect(Array.from(encodeMovementProgram(program))).toEqual(bytes)
  })

  it('does not invent a terminator for a program that lacked one', () => {
    const rom = new ScriptRomBuilder(0x103).write(0x100, [0x00, 0x01, 0x02]).build()
    const program = decodeMovementProgram(rom, 0x100)

    expect(Array.from(encodeMovementProgram(program))).toEqual([0x00, 0x01, 0x02])
  })
})

describe('movement action aliases', () => {
  it('resolves the four cardinal aliases to their real walk_normal_* actions', () => {
    for (const [alias, real] of [
      ['up', 'walk_normal_up'],
      ['down', 'walk_normal_down'],
      ['left', 'walk_normal_left'],
      ['right', 'walk_normal_right']
    ] as const) {
      const value = resolveMovementActionToken(alias)
      expect(value).not.toBeNull()
      expect(movementActionName(value!)).toBe(real)
    }
  })

  it('resolves run_* to walk_fast_*, not player_run_*', () => {
    const value = resolveMovementActionToken('run_right')
    expect(value).not.toBeNull()
    expect(movementActionName(value!)).toBe('walk_fast_right')
  })

  it('resolves an exact ACTION_NAMES match with no alias needed', () => {
    expect(resolveMovementActionToken('face_down')).toBe(0x00)
    expect(movementActionName(resolveMovementActionToken('delay_4')!)).toBe('delay_4')
  })

  it('never resolves step_end — that is a display-only label for the terminator', () => {
    expect(resolveMovementActionToken('step_end')).toBeNull()
  })

  it('rejects an unrecognized token', () => {
    expect(resolveMovementActionToken('moonwalk')).toBeNull()
  })

  it('lists every alias and every real name as a typeable token', () => {
    const tokens = allMovementActionTokens()
    expect(tokens).toContain('right')
    expect(tokens).toContain('walk_normal_right')
    expect(tokens).not.toContain('step_end')
  })
})
