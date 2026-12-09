import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage, type RomOffset } from '@gen3/rom-core'
import { planScriptOperandEdit } from './script-operand-edit'

/**
 * A small synthetic script image, built the same way `move-structure.test.ts`
 * builds one — this package boundary (`src/main/rom`) does not reach into
 * `rom-scripts`' own internal test fixtures, so a local, minimal builder is
 * the established pattern rather than crossing it.
 */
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

const ENTRY_POINTER = (GBA_ROM_BASE + 0x100) >>> 0

/** `setflag FLAG_RECEIVED_POTION` (0x862) then `end`. */
function romWithSetflag(): RomImage {
  return new SyntheticScriptImage().write(0x100, [0x29, ...u16le(0x862), 0x02]).build()
}

/** warp: mapGroup(u8) mapNumber(u8) warpId(u8) x(u16) y(u16), then end. */
function romWithWarp(): RomImage {
  return new SyntheticScriptImage()
    .write(0x100, [0x39, 0x09, 0x02, 0xff, ...u16le(6), ...u16le(6), 0x02])
    .build()
}

/**
 * trainerbattle: type(u8) trainer(u16) localId(u16), then whichever trailing
 * pointers that type resolves to (defaulting to type 0, Single: intro +
 * defeat, 2 pointers) — then `end`. A `variantOperands` command, the shape
 * `planScriptOperandEdit`'s own selector-safety check exists for.
 */
function romWithTrainerBattle(type = 0): RomImage {
  return new SyntheticScriptImage()
    .write(0x100, [
      0x5c,
      type,
      ...u16le(1),
      ...u16le(2),
      ...pointerTo(0x300),
      ...pointerTo(0x300),
      0x02
    ])
    .write(0x300, [0xff])
    .build()
}

describe('planScriptOperandEdit', () => {
  it('changes a scalar operand and verifies it through the ordinary decoder', () => {
    const rom = romWithSetflag()
    const plan = planScriptOperandEdit(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x100,
      operandKey: 'flag',
      value: 0x900
    })

    expect(plan.observed.mnemonic).toBe('setflag')
    expect(plan.observed.operands.find((op) => op.key === 'flag')?.value).toBe(0x900)
    // One patch, exactly the two bytes of the u16 operand.
    expect(plan.changeSet.changedByteCount).toBe(2)
    expect(plan.changeSet.patches).toHaveLength(1)
    expect(plan.changeSet.patches[0]?.offset).toBe(0x101)
  })

  it('accounts for preceding operand widths on a multi-operand command', () => {
    const rom = romWithWarp()
    const plan = planScriptOperandEdit(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x100,
      operandKey: 'warpId',
      value: 3
    })

    expect(plan.changeSet.patches[0]?.offset).toBe(0x103)
    expect(plan.observed.operands.find((op) => op.key === 'warpId')?.value).toBe(3)
    // x and y, which come after warpId, are untouched.
    expect(plan.observed.operands.find((op) => op.key === 'x')?.value).toBe(6)
    expect(plan.observed.operands.find((op) => op.key === 'y')?.value).toBe(6)
  })

  it('refuses a command offset that is not in this script', () => {
    const rom = romWithSetflag()
    expect(() =>
      planScriptOperandEdit(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x200,
        operandKey: 'flag',
        value: 1
      })
    ).toThrow(/No command at/u)
  })

  it('refuses an operand key this command does not carry', () => {
    const rom = romWithSetflag()
    expect(() =>
      planScriptOperandEdit(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'nonexistent',
        value: 1
      })
    ).toThrow(/no operand named/u)
  })

  it('refuses a pointer-domain operand — that is a different kind of edit', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x67, ...pointerTo(0x300), 0x02]) // message @0x300; end
      .write(0x300, [0xff]) // an empty text block, terminator only
      .build()

    expect(() =>
      planScriptOperandEdit(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'text',
        value: 0
      })
    ).toThrow(/pointer/u)
  })

  it('refuses a value that does not fit the operand storage width', () => {
    const rom = romWithSetflag()
    expect(() =>
      planScriptOperandEdit(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'flag',
        value: 0x10000 // one past u16's range
      })
    ).toThrow(/must be between/u)
  })

  it('reaches the second command of an idiom span exactly like any other command', () => {
    // loadword 0, @0x300; callstd MSGBOX_NPC; end — a `msgbox` idiom.
    // `planScriptOperandEdit` has no idea it's part of one: it addresses the
    // `callstd` at 0x106 the same way it would any standalone command. The
    // read model (`idioms.ts`/`render.ts`) is what resolves an idiom
    // argument to this exact (commandOffset, operandKey) pair; this proves
    // the write side never needed to change to accept it.
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x0f, 0x00, ...pointerTo(0x300), 0x09, 2 /* MSGBOX_NPC */, 0x02])
      .write(0x300, [0xff])
      .build()

    const plan = planScriptOperandEdit(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x106,
      operandKey: 'function',
      value: 5
    })

    expect(plan.observed.mnemonic).toBe('callstd')
    expect(plan.observed.operands.find((op) => op.key === 'function')?.value).toBe(5)
    expect(plan.changeSet.patches[0]?.offset).toBe(0x107)
  })

  it('refuses a no-op edit rather than staging a change that changes nothing', () => {
    const rom = romWithSetflag()
    expect(() =>
      planScriptOperandEdit(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'flag',
        value: 0x862
      })
    ).toThrow(/already reads/u)
  })

  it('still allows editing trainer/localId on a variant command — only its own selector is guarded', () => {
    const rom = romWithTrainerBattle(0)
    const plan = planScriptOperandEdit(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x100,
      operandKey: 'trainer',
      value: 99
    })
    expect(plan.observed.operands.find((op) => op.key === 'trainer')?.value).toBe(99)
  })

  it('allows changing a variant command’s type when the resolved shape stays the same', () => {
    // Single (0) and Rematch (5) both resolve to [introText, defeatText] —
    // a genuinely safe edit a blanket ban on the whole leading operand set
    // would have wrongly refused.
    const rom = romWithTrainerBattle(0)
    const plan = planScriptOperandEdit(rom, {
      scriptPointer: ENTRY_POINTER,
      commandOffset: 0x100,
      operandKey: 'type',
      value: 5
    })
    expect(plan.observed.operands.find((op) => op.key === 'type')?.value).toBe(5)
  })

  it('refuses changing a variant command’s type when the resolved shape differs', () => {
    // Single (0) resolves to 2 pointers; Double (4) resolves to 3 — changing
    // it in place would misalign every command after it.
    const rom = romWithTrainerBattle(0)
    expect(() =>
      planScriptOperandEdit(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'type',
        value: 4
      })
    ).toThrow(/selects trainerbattle's own shape/u)
  })

  it('refuses changing a variant command’s type to an unrecognized value', () => {
    const rom = romWithTrainerBattle(0)
    expect(() =>
      planScriptOperandEdit(rom, {
        scriptPointer: ENTRY_POINTER,
        commandOffset: 0x100,
        operandKey: 'type',
        value: 200
      })
    ).toThrow(/selects trainerbattle's own shape/u)
  })
})
