import { describe, expect, it } from 'vitest'
import { pointerTo, ScriptRomBuilder, u16le } from '../synthetic-script.fixture'
import { decodeCommand, operandOffset, operandValue } from './decoder'
import { allCommandDefinitions, findCommandDefinition } from './definitions'
import { encodeCommand } from './encoder'
import { TrainerBattleType } from './trainer-battle'

describe('command table', () => {
  it('defines every opcode from 0x00 to 0xE2 exactly once', () => {
    const definitions = allCommandDefinitions()
    expect(definitions).toHaveLength(0xe3)

    const opcodes = new Set(definitions.map((definition) => definition.opcode))
    expect(opcodes.size).toBe(definitions.length)
  })

  it('places the commands used to cross-check both sources at their known opcodes', () => {
    // These checkpoints are what establish that the reference build's macro
    // ordering and the legacy table's numbering describe the same sequence.
    expect(findCommandDefinition(0x5c)?.mnemonic).toBe('trainerbattle')
    expect(findCommandDefinition(0x67)?.mnemonic).toBe('message')
    expect(findCommandDefinition(0x6c)?.mnemonic).toBe('release')
    expect(findCommandDefinition(0xb8)?.mnemonic).toBe('setvaddress')
    expect(findCommandDefinition(0xdf)?.mnemonic).toBe('pokenavcall')
  })

  it('types operands by domain rather than by width', () => {
    const setflag = findCommandDefinition(0x29)!
    const setvar = findCommandDefinition(0x16)!

    // Both store a u16. Only the domain distinguishes them, and that
    // distinction is exactly what a byte-level round trip cannot verify.
    expect(setflag.operands[0].storage).toBe('u16')
    expect(setvar.operands[0].storage).toBe('u16')
    expect(setflag.operands[0].domain).toBe('flag')
    expect(setvar.operands[0].domain).toBe('variable')
  })

  it('expands a map reference into its two stored bytes', () => {
    const warp = findCommandDefinition(0x39)!
    expect(warp.operands.map((operand) => operand.key)).toEqual([
      'mapGroup',
      'mapNumber',
      'warpId',
      'x',
      'y'
    ])
    // opcode + group + number + warpId + x + y
    expect(warp.operands.length).toBe(5)
  })
})

describe('decodeCommand', () => {
  it('reads a fixed-width command and reports its encoded length', () => {
    const rom = new ScriptRomBuilder().write(0x100, [0x29, ...u16le(0x0862)]).build()

    const result = decodeCommand(rom, 0x100)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.command.mnemonic).toBe('setflag')
    expect(result.command.length).toBe(3)
    expect(operandValue(result.command, 'flag')).toBe(0x0862)
    expect(result.command.operands[0].domain).toBe('flag')
  })

  it('reads a no-operand command as one byte', () => {
    const rom = new ScriptRomBuilder().write(0x100, [0x6a]).build()

    const result = decodeCommand(rom, 0x100)
    expect(result.ok && result.command.length).toBe(1)
    expect(result.ok && result.command.mnemonic).toBe('lock')
  })

  it('refuses an unknown opcode rather than assuming a length', () => {
    const rom = new ScriptRomBuilder().write(0x100, [0xf5]).build()

    const result = decodeCommand(rom, 0x100)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure).toBe('unknown-opcode')
  })

  it('refuses a command whose payload runs past the end of the ROM', () => {
    const rom = new ScriptRomBuilder(0x104).write(0x100, [0x05, 0x00, 0x00, 0x00]).build()

    const result = decodeCommand(rom, 0x100)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure).toBe('out-of-bounds')
  })
})

describe('operandOffset', () => {
  it('places the first operand right after the opcode byte', () => {
    const rom = new ScriptRomBuilder().write(0x100, [0x29, ...u16le(0x0862)]).build()
    const result = decodeCommand(rom, 0x100)
    if (!result.ok) throw new Error('expected setflag to decode')

    expect(operandOffset(result.command, 'flag')).toBe(0x101)
  })

  it('accounts for the widths of every preceding operand', () => {
    // warp: mapGroup(u8) mapNumber(u8) warpId(u8) x(u16) y(u16)
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x39, 0x09, 0x02, 0xff, ...u16le(6), ...u16le(7)])
      .build()
    const result = decodeCommand(rom, 0x100)
    if (!result.ok) throw new Error('expected warp to decode')

    expect(operandOffset(result.command, 'mapGroup')).toBe(0x101)
    expect(operandOffset(result.command, 'mapNumber')).toBe(0x102)
    expect(operandOffset(result.command, 'warpId')).toBe(0x103)
    expect(operandOffset(result.command, 'x')).toBe(0x104)
    expect(operandOffset(result.command, 'y')).toBe(0x106)
  })

  it('reports null for a key this command does not carry', () => {
    const rom = new ScriptRomBuilder().write(0x100, [0x29, ...u16le(0x0862)]).build()
    const result = decodeCommand(rom, 0x100)
    if (!result.ok) throw new Error('expected setflag to decode')

    expect(operandOffset(result.command, 'nonexistent')).toBeNull()
  })
})

describe('trainerbattle', () => {
  const leading = (type: number): readonly number[] => [
    0x5c,
    type,
    ...u16le(0x0022),
    ...u16le(0x0001)
  ]

  it.each([
    [TrainerBattleType.Single, 2, 14],
    [TrainerBattleType.SingleNoIntroText, 1, 10],
    [TrainerBattleType.Double, 3, 18],
    [TrainerBattleType.ContinueScriptDouble, 4, 22]
  ])('sizes type %i with %i pointers as %i bytes', (type, pointers, expectedLength) => {
    const payload = [...leading(type)]
    for (let index = 0; index < pointers; index += 1) payload.push(...pointerTo(0x400))

    const rom = new ScriptRomBuilder().write(0x100, payload).build()
    const result = decodeCommand(rom, 0x100)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.command.length).toBe(expectedLength)
  })

  it('gives the continuation pointer the script domain so the walker follows it', () => {
    const payload = [
      ...leading(TrainerBattleType.ContinueScript),
      ...pointerTo(0x400),
      ...pointerTo(0x440),
      ...pointerTo(0x480)
    ]
    const rom = new ScriptRomBuilder().write(0x100, payload).build()

    const result = decodeCommand(rom, 0x100)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const domains = Object.fromEntries(
      result.command.operands.map((operand) => [operand.key, operand.domain])
    )
    expect(domains.introText).toBe('text')
    expect(domains.defeatText).toBe('text')
    expect(domains.continueScript).toBe('script')
  })

  it('fails closed on an unrecognised battle type instead of guessing a length', () => {
    // The legacy tool hardcodes one shape here. Reading the wrong length does
    // not merely mis-render this command: the walker resumes mid-payload and
    // every command after it decodes as garbage.
    const rom = new ScriptRomBuilder().write(0x100, [...leading(0x63)]).build()

    const result = decodeCommand(rom, 0x100)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure).toBe('unknown-variant')
  })
})

describe('encodeCommand', () => {
  it('round trips every fixed-width command shape byte for byte', () => {
    for (const definition of allCommandDefinitions()) {
      if (definition.variantOperands !== undefined) continue

      // Fill each operand with a value that exercises all of its bytes.
      const payload: number[] = [definition.opcode]
      for (const operand of definition.operands) {
        const width = operand.storage === 'u8' ? 1 : operand.storage === 'u16' ? 2 : 4
        for (let byte = 0; byte < width; byte += 1) payload.push(0x10 + byte)
      }

      const rom = new ScriptRomBuilder().write(0x100, payload).build()
      const result = decodeCommand(rom, 0x100)

      expect(result.ok, `${definition.mnemonic} failed to decode`).toBe(true)
      if (!result.ok) continue

      expect(Array.from(encodeCommand(result.command)), definition.mnemonic).toEqual(payload)
    }
  })

  it('round trips a variable-shape command with the shape it was read with', () => {
    const payload = [
      0x5c,
      TrainerBattleType.ContinueScriptDoubleNoMusic,
      ...u16le(0x1234),
      ...u16le(0x0007),
      ...pointerTo(0x400),
      ...pointerTo(0x440),
      ...pointerTo(0x480),
      ...pointerTo(0x4c0)
    ]
    const rom = new ScriptRomBuilder().write(0x100, payload).build()

    const result = decodeCommand(rom, 0x100)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(Array.from(encodeCommand(result.command))).toEqual(payload)
  })
})
