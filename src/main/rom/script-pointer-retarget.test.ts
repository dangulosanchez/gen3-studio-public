import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage, type RomOffset } from '@gen3/rom-core'
import { encodeGen3Text } from '@gen3/rom-text'
import { planScriptPointerRetarget } from './script-pointer-retarget'

/** Same minimal synthetic-ROM builder `script-operand-edit.test.ts` uses. */
const ROM_SIZE = 0x1000

class SyntheticScriptImage {
  readonly bytes = new Uint8Array(ROM_SIZE)

  write(offset: RomOffset, values: readonly number[]): this {
    this.bytes.set(values, offset)
    return this
  }

  build(): RomImage {
    return RomImage.from(this.bytes)
  }
}

function u16le(value: number): readonly number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

function pointerTo(offset: RomOffset): readonly number[] {
  const value = (GBA_ROM_BASE + offset) >>> 0
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
}

function pointerOf(offset: RomOffset): number {
  return (GBA_ROM_BASE + offset) >>> 0
}

const ENTRY_POINTER = pointerOf(0x100)

describe('planScriptPointerRetarget — text', () => {
  it('points a message at a different, already-existing text block', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x67, ...pointerTo(0x300), 0x02]) // message @0x300; end
      .write(0x300, [0xff]) // empty text, terminator only
      .write(0x400, [...encodeGen3Text('HI', { terminate: true })])
      .build()

    const plan = planScriptPointerRetarget(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x100,
      operandKey: 'text',
      targetKind: 'text',
      newTarget: pointerOf(0x400)
    })

    expect(plan.target).toEqual({ kind: 'text', decoded: 'HI' })
    // Exactly the 4 pointer bytes, nothing else — no allocation.
    expect(plan.changeSet.changedByteCount).toBe(4)
    expect(plan.changeSet.patches).toHaveLength(1)
    expect(plan.changeSet.patches[0]?.offset).toBe(0x101)
  })

  it('retargets a msgbox idiom (loadword.value, raw domain "raw-pointer") the same way', () => {
    // loadword 0, @0x300; callstd MSGBOX_NPC; end — a `msgbox` idiom. The
    // decoded loadword.value operand's own domain is 'raw-pointer', not
    // 'text' — only the idiom-projection layer relabels it for display.
    // targetKind is what routes this correctly, not the decoded domain.
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x0f, 0x00, ...pointerTo(0x300), 0x09, 2 /* MSGBOX_NPC */, 0x02])
      .write(0x300, [0xff])
      .write(0x400, [...encodeGen3Text('HI', { terminate: true })])
      .build()

    const plan = planScriptPointerRetarget(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x100,
      operandKey: 'value',
      targetKind: 'text',
      newTarget: pointerOf(0x400)
    })

    expect(plan.target).toEqual({ kind: 'text', decoded: 'HI' })
    expect(plan.changeSet.patches[0]?.offset).toBe(0x102)
  })

  it('refuses an address that does not decode as text', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x67, ...pointerTo(0x300), 0x02])
      .write(0x300, [0xff])
      // 0x400 onward is left zero-filled with no terminator before the ROM ends.
      .build()

    expect(() =>
      planScriptPointerRetarget(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'text',
        targetKind: 'text',
        newTarget: pointerOf(0x400)
      })
    ).toThrow(/does not decode as text/u)
  })
})

describe('planScriptPointerRetarget — script', () => {
  it('redirects a goto to a different existing block, no longer reaching the old one', () => {
    // Entry: goto @0x140. blockA @0x140: end. blockB @0x200: end.
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x05, ...pointerTo(0x140)])
      .write(0x140, [0x02])
      .write(0x200, [0x02])
      .build()

    const plan = planScriptPointerRetarget(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x100,
      operandKey: 'destination',
      targetKind: 'script',
      newTarget: pointerOf(0x200)
    })

    expect(plan.target).toEqual({ kind: 'script', unreachable: [0x140] })
    expect(plan.changeSet.changedByteCount).toBe(4)
    expect(plan.changeSet.patches).toHaveLength(1)
  })

  it('reports no unreachable blocks when a second edge still reaches the old target', () => {
    // Entry: call @0x140 (keeps a live edge to blockA); goto @0x140 (the one
    // being redirected). blockA @0x140: return.
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x04, ...pointerTo(0x140)]) // call @0x140
      .write(0x105, [0x05, ...pointerTo(0x140)]) // goto @0x140
      .write(0x140, [0x03]) // return
      .write(0x200, [0x02]) // blockB: end
      .build()

    const plan = planScriptPointerRetarget(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x105,
      operandKey: 'destination',
      targetKind: 'script',
      newTarget: pointerOf(0x200)
    })

    expect(plan.target).toEqual({ kind: 'script', unreachable: [] })
  })

  it('refuses an address that does not decode as a script', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x05, ...pointerTo(0x140)])
      .write(0x140, [0x02])
      .write(0x200, [0xfe]) // an opcode this table does not define
      .build()

    expect(() =>
      planScriptPointerRetarget(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'destination',
        targetKind: 'script',
        newTarget: pointerOf(0x200)
      })
    ).toThrow(/does not decode as a script/u)
  })
})

describe('planScriptPointerRetarget — shared refusals', () => {
  it('refuses a command offset that is not in this script', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x05, ...pointerTo(0x140)])
      .write(0x140, [0x02])
      .build()

    expect(() =>
      planScriptPointerRetarget(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x200,
        operandKey: 'destination',
        targetKind: 'script',
        newTarget: pointerOf(0x140)
      })
    ).toThrow(/No command at/u)
  })

  it('refuses an operand key this command does not carry', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x05, ...pointerTo(0x140)])
      .write(0x140, [0x02])
      .build()

    expect(() =>
      planScriptPointerRetarget(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'nonexistent',
        targetKind: 'script',
        newTarget: pointerOf(0x140)
      })
    ).toThrow(/no operand named/u)
  })

  it('refuses a non-pointer operand — nothing to retarget', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x29, ...u16le(0x862), 0x02]) // setflag FLAG_RECEIVED_POTION; end
      .build()

    expect(() =>
      planScriptPointerRetarget(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'flag',
        targetKind: 'script',
        newTarget: pointerOf(0x140)
      })
    ).toThrow(/not a pointer operand/u)
  })

  it('refuses a no-op retarget rather than staging a change that changes nothing', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x05, ...pointerTo(0x140)])
      .write(0x140, [0x02])
      .build()

    expect(() =>
      planScriptPointerRetarget(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'destination',
        targetKind: 'script',
        newTarget: pointerOf(0x140)
      })
    ).toThrow(/already points at/u)
  })
})
