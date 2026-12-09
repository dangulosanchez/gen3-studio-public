import { describe, expect, it } from 'vitest'
import { buildCommand, buildCommandSequence } from './build'
import { encodeCommand } from './encoder'

describe('buildCommand', () => {
  it('builds a real command from a mnemonic and positional operand values', () => {
    const result = buildCommand({ mnemonic: 'setflag', operands: [0x900] })
    if (!result.ok) throw new Error(result.detail)

    expect(result.command.mnemonic).toBe('setflag')
    expect(result.command.opcode).toBe(0x29)
    expect(result.command.operands).toEqual([
      { key: 'flag', storage: 'u16', domain: 'flag', value: 0x900 }
    ])
  })

  it('is ready for encodeCommand, opcode byte plus each operand width', () => {
    const result = buildCommand({ mnemonic: 'setflag', operands: [0x900] })
    if (!result.ok) throw new Error(result.detail)

    expect(Array.from(encodeCommand(result.command))).toEqual([0x29, 0x00, 0x09])
  })

  it('maps values onto multiple operands in declaration order', () => {
    const result = buildCommand({ mnemonic: 'setvar', operands: [0x8000, 5] })
    if (!result.ok) throw new Error(result.detail)

    expect(result.command.operands.map((op) => [op.key, op.value])).toEqual([
      ['destination', 0x8000],
      ['value', 5]
    ])
  })

  it('refuses an unknown mnemonic', () => {
    const result = buildCommand({ mnemonic: 'not_a_real_command', operands: [] })
    expect(result).toMatchObject({ ok: false, failure: 'unknown-mnemonic' })
  })

  it('refuses too few operands to even read a variant command’s own selector', () => {
    // trainerbattle needs type/trainer/localId (3) before its shape is known.
    const result = buildCommand({ mnemonic: 'trainerbattle', operands: [0] })
    expect(result).toMatchObject({ ok: false, failure: 'wrong-operand-count' })
  })

  it('refuses a variant command whose selector does not resolve to any known shape', () => {
    const result = buildCommand({ mnemonic: 'trainerbattle', operands: [99, 1, 1] })
    expect(result).toMatchObject({ ok: false, failure: 'unknown-variant' })
  })

  it('resolves a variant command’s real shape and builds it, given a vouched-for pointer', () => {
    // Type 3 (SingleNoIntroText) needs exactly one trailing pointer, defeatText.
    const result = buildCommand(
      { mnemonic: 'trainerbattle', operands: [3, 1, 1, 0x8000000] },
      { allowedPointerValues: new Set([0x8000000]) }
    )
    if (!result.ok) throw new Error(result.detail)
    expect(result.command.operands.map((op) => [op.key, op.value])).toEqual([
      ['type', 3],
      ['trainer', 1],
      ['localId', 1],
      ['defeatText', 0x8000000]
    ])
  })

  it('refuses a variant command’s resolved (not leading) pointer operand when not vouched for', () => {
    // Type 0 (Single) needs introText + defeatText, both pointer-domain.
    const result = buildCommand({
      mnemonic: 'trainerbattle',
      operands: [0, 1, 1, 0x8000000, 0x8000010]
    })
    expect(result).toMatchObject({ ok: false, failure: 'pointer-operand-unsupported' })
  })

  it('reports the resolved operand count, not the leading one, on a variant command’s count mismatch', () => {
    // Type 0 (Single) resolves to exactly 5 operands; 6 given.
    const result = buildCommand(
      { mnemonic: 'trainerbattle', operands: [0, 1, 1, 0x8000000, 0x8000010, 0x8000020] },
      { allowedPointerValues: new Set([0x8000000, 0x8000010, 0x8000020]) }
    )
    expect(result).toMatchObject({
      ok: false,
      failure: 'wrong-operand-count',
      detail: expect.stringContaining('takes 5 operand(s), got 6')
    })
  })

  it('refuses a command with a pointer-domain operand', () => {
    // goto_if condition(u8 comparison), destination(pointer script)
    const result = buildCommand({ mnemonic: 'goto_if', operands: [1, 0x8000000] })
    expect(result).toMatchObject({ ok: false, failure: 'pointer-operand-unsupported' })
  })

  it('refuses too few operands', () => {
    const result = buildCommand({ mnemonic: 'setvar', operands: [0x8000] })
    expect(result).toMatchObject({ ok: false, failure: 'wrong-operand-count' })
  })

  it('refuses too many operands', () => {
    const result = buildCommand({ mnemonic: 'setflag', operands: [1, 2] })
    expect(result).toMatchObject({ ok: false, failure: 'wrong-operand-count' })
  })

  it('a command with no operands takes an empty list', () => {
    const result = buildCommand({ mnemonic: 'end', operands: [] })
    if (!result.ok) throw new Error(result.detail)
    expect(result.command.operands).toEqual([])
  })

  it('accepts a pointer-domain operand whose exact value is on the allowlist', () => {
    const result = buildCommand(
      { mnemonic: 'goto_if', operands: [1, 0x8000000] },
      { allowedPointerValues: new Set([0x8000000]) }
    )
    if (!result.ok) throw new Error(result.detail)
    expect(result.command.operands.map((op) => op.value)).toEqual([1, 0x8000000])
  })

  it('still refuses a pointer value that is not on the allowlist', () => {
    const result = buildCommand(
      { mnemonic: 'goto_if', operands: [1, 0x8000000] },
      { allowedPointerValues: new Set([0x9000000]) }
    )
    expect(result).toMatchObject({ ok: false, failure: 'pointer-operand-unsupported' })
  })
})

describe('buildCommandSequence', () => {
  it('builds a whole ordered list', () => {
    const result = buildCommandSequence([
      { mnemonic: 'setflag', operands: [0x900] },
      { mnemonic: 'setvar', operands: [0x8000, 5] },
      { mnemonic: 'end', operands: [] }
    ])
    if (!result.ok) throw new Error(result.detail)

    expect(result.commands.map((c) => c.mnemonic)).toEqual(['setflag', 'setvar', 'end'])
  })

  it('names which line failed to build', () => {
    const result = buildCommandSequence([
      { mnemonic: 'setflag', operands: [0x900] },
      { mnemonic: 'not_a_real_command', operands: [] }
    ])
    expect(result).toMatchObject({ ok: false, detail: expect.stringContaining('Line 2') })
  })

  it('refuses a non-continuing command anywhere but last', () => {
    // return does not continue; here it sits before playfanfare.
    const result = buildCommandSequence([
      { mnemonic: 'return', operands: [] },
      { mnemonic: 'playfanfare', operands: [370] }
    ])
    expect(result).toMatchObject({
      ok: false,
      detail: expect.stringContaining('does not continue')
    })
  })

  it('allows a non-continuing command as the last line', () => {
    const result = buildCommandSequence([
      { mnemonic: 'playfanfare', operands: [370] },
      { mnemonic: 'return', operands: [] }
    ])
    if (!result.ok) throw new Error(result.detail)
    expect(result.commands.map((c) => c.mnemonic)).toEqual(['playfanfare', 'return'])
  })

  it('accepts an empty list — callers decide whether that is meaningful', () => {
    const result = buildCommandSequence([])
    expect(result).toEqual({ ok: true, commands: [] })
  })

  it('threads the pointer allowlist through to every line', () => {
    const result = buildCommandSequence(
      [
        { mnemonic: 'goto_if', operands: [1, 0x8000000] },
        { mnemonic: 'return', operands: [] }
      ],
      { allowedPointerValues: new Set([0x8000000]) }
    )
    if (!result.ok) throw new Error(result.detail)
    expect(result.commands.map((c) => c.mnemonic)).toEqual(['goto_if', 'return'])
  })
})
