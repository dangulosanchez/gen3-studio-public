import { describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { AllocationSession, surveyFreeSpace } from '@gen3/rom-alloc'
import { StdScript } from '@gen3/rom-scripts'
import { expandIdiomCommands } from './idiom-expand'

/**
 * A small synthetic ROM, the same local convention every other `src/main/rom`
 * write test uses.
 */
const FILL = 0xff
const ROM_SIZE = 0x10000
/** Past this, the image is free space text can be allocated into. */
const CLAIMED_END = 0x1000

class SyntheticImage {
  readonly bytes = new Uint8Array(ROM_SIZE).fill(FILL)

  constructor() {
    this.bytes.fill(0, 0, CLAIMED_END)
  }

  build(): RomImage {
    return RomImage.from(this.bytes)
  }
}

function sessionFor(rom: RomImage): AllocationSession {
  const survey = surveyFreeSpace(rom, { fillByte: FILL, margin: 16, minimumRun: 32 })
  return new AllocationSession(survey)
}

/** No byte in the image matches this fill byte, so every proposal refuses. */
function emptySessionFor(rom: RomImage): AllocationSession {
  return new AllocationSession(surveyFreeSpace(rom, { fillByte: 0x01, margin: 16, minimumRun: 32 }))
}

describe('expandIdiomCommands', () => {
  it('expands giveitem with no allocation and no text patches', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'giveitem', operands: [0xd, 1] }],
      sessionFor(rom)
    )

    expect(result.commands).toEqual([
      { mnemonic: 'setorcopyvar', operands: [0x8000, 0xd] },
      { mnemonic: 'setorcopyvar', operands: [0x8001, 1] },
      { mnemonic: 'callstd', operands: [StdScript.ObtainItem] }
    ])
    expect(result.resourcePatches).toHaveLength(0)
    expect(result.allowedPointerValues.size).toBe(0)
  })

  it('expands finditem with the matching std-script index', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'finditem', operands: [0x2a, 3] }],
      sessionFor(rom)
    )

    expect(result.commands[2]).toEqual({ mnemonic: 'callstd', operands: [StdScript.FindItem] })
  })

  it('expands givedecoration', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'givedecoration', operands: [0x7] }],
      sessionFor(rom)
    )

    expect(result.commands).toEqual([
      { mnemonic: 'setorcopyvar', operands: [0x8000, 0x7] },
      { mnemonic: 'callstd', operands: [StdScript.ObtainDecoration] }
    ])
  })

  it('passes a raw, non-idiom command through unchanged', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'setflag', operands: [0x900] }],
      sessionFor(rom)
    )

    expect(result.commands).toEqual([{ mnemonic: 'setflag', operands: [0x900] }])
  })

  it('expands msgbox: allocates text, vouches for the pointer, expands to loadword/callstd', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'msgbox', operands: [StdScript.MsgboxDefault], text: 'Hello there!' }],
      sessionFor(rom)
    )

    expect(result.resourcePatches).toHaveLength(1)
    const patch = result.resourcePatches[0]
    if (patch.kind !== 'text') throw new Error('expected a text patch')
    expect(patch.intendedText).toBe('Hello there!')
    const patchOffset = patch.offset
    expect(patchOffset).toBeGreaterThanOrEqual(CLAIMED_END)

    const space = new GbaAddressSpace(rom.size)
    const pointer = space.toPointer(patchOffset)
    expect(result.allowedPointerValues.has(pointer)).toBe(true)
    expect(result.commands).toEqual([
      { mnemonic: 'loadword', operands: [0, pointer] },
      { mnemonic: 'callstd', operands: [StdScript.MsgboxDefault] }
    ])
  })

  it('two msgbox lines in one call get two distinct, non-overlapping spans', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [
        { mnemonic: 'msgbox', operands: [StdScript.MsgboxDefault], text: 'First.' },
        { mnemonic: 'msgbox', operands: [StdScript.MsgboxYesNo], text: 'Second, a bit longer.' }
      ],
      sessionFor(rom)
    )

    expect(result.resourcePatches).toHaveLength(2)
    const [first, second] = result.resourcePatches
    const firstEnd = first.offset + first.bytes.length
    const overlap = second.offset < firstEnd && first.offset < second.offset + second.bytes.length
    expect(overlap).toBe(false)
    expect(result.allowedPointerValues.size).toBe(2)
  })

  it('refuses msgbox with no text', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'msgbox', operands: [StdScript.MsgboxDefault] }],
        sessionFor(rom)
      )
    ).toThrow(/needs dialogue text/u)
  })

  it('refuses msgbox with the wrong operand count', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(rom, [{ mnemonic: 'msgbox', operands: [], text: 'Hi.' }], sessionFor(rom))
    ).toThrow(/takes one operand/u)
  })

  it('refuses a type that is not a message-box std-script, naming the valid ones', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'msgbox', operands: [StdScript.ObtainItem], text: 'Hi.' }],
        sessionFor(rom)
      )
    ).toThrow(/MSGBOX_DEFAULT/u)
  })

  it('refuses unencodable msgbox text', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'msgbox', operands: [StdScript.MsgboxDefault], text: '日本語' }],
        sessionFor(rom)
      )
    ).toThrow(/Line 1/u)
  })

  it('refuses msgbox text when there is no free space', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'msgbox', operands: [StdScript.MsgboxDefault], text: 'Hi.' }],
        emptySessionFor(rom)
      )
    ).toThrow(/Largest available is 0 bytes/u)
  })

  it('refuses the wrong operand count for giveitem', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(rom, [{ mnemonic: 'giveitem', operands: [1] }], sessionFor(rom))
    ).toThrow(/takes two operands/u)
  })

  it('refuses the wrong operand count for givedecoration', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(rom, [{ mnemonic: 'givedecoration', operands: [1, 2] }], sessionFor(rom))
    ).toThrow(/takes one operand/u)
  })

  it('refuses text set on a non-msgbox mnemonic', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'setflag', operands: [0x900], text: 'stray' }],
        sessionFor(rom)
      )
    ).toThrow(/text is only meaningful for msgbox/u)
  })

  it('expands applymovement: allocates the movement list, vouches for the pointer', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'applymovement', operands: [0xff], movements: ['right', 'right', 'run_up'] }],
      sessionFor(rom)
    )

    expect(result.resourcePatches).toHaveLength(1)
    const patch = result.resourcePatches[0]
    if (patch.kind !== 'movement') throw new Error('expected a movement patch')
    expect(patch.intendedActions).toHaveLength(3)
    expect(patch.bytes).toHaveLength(4) // 3 actions + terminator
    expect(patch.bytes[3]).toBe(0xfe) // MOVEMENT_STEP_END

    const space = new GbaAddressSpace(rom.size)
    const pointer = space.toPointer(patch.offset)
    expect(result.allowedPointerValues.has(pointer)).toBe(true)
    expect(result.commands).toEqual([{ mnemonic: 'applymovement', operands: [0xff, pointer] }])
  })

  it('refuses applymovement with no movement list', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(rom, [{ mnemonic: 'applymovement', operands: [0xff] }], sessionFor(rom))
    ).toThrow(/needs a movement list/u)
  })

  it('refuses applymovement with the wrong operand count', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'applymovement', operands: [0xff, 0x1], movements: ['right'] }],
        sessionFor(rom)
      )
    ).toThrow(/takes one operand, the object/u)
  })

  it('refuses an empty movement list', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'applymovement', operands: [0xff], movements: [] }],
        sessionFor(rom)
      )
    ).toThrow(/at least one movement action/u)
  })

  it('refuses a typed step_end — it is implicit', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'applymovement', operands: [0xff], movements: ['right', 'step_end'] }],
        sessionFor(rom)
      )
    ).toThrow(/step_end is implicit/u)
  })

  it('refuses an unrecognized movement action, naming it', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'applymovement', operands: [0xff], movements: ['moonwalk'] }],
        sessionFor(rom)
      )
    ).toThrow(/"moonwalk" is not a recognized movement action/u)
  })

  it('refuses a movement list when there is no free space', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'applymovement', operands: [0xff], movements: ['right'] }],
        emptySessionFor(rom)
      )
    ).toThrow(/Largest available is 0 bytes/u)
  })

  it('refuses movements set on a non-applymovement mnemonic', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'setflag', operands: [0x900], movements: ['right'] }],
        sessionFor(rom)
      )
    ).toThrow(/movements is only meaningful for applymovement/u)
  })

  // No local id in any of these: the real pret convenience macros of the
  // same name never take one either, hardcoding LOCALID_NONE (0)
  // internally — this app's idioms mirror that exactly.
  it('expands trainerbattle_no_intro: one text, type 3, LOCALID_NONE, one trailing pointer', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'trainerbattle_no_intro', operands: [0x1], texts: ['Argh!'] }],
      sessionFor(rom)
    )

    expect(result.resourcePatches).toHaveLength(1)
    const patch = result.resourcePatches[0]
    if (patch.kind !== 'text') throw new Error('expected a text patch')
    expect(patch.intendedText).toBe('Argh!')

    const space = new GbaAddressSpace(rom.size)
    const pointer = space.toPointer(patch.offset)
    expect(result.allowedPointerValues.has(pointer)).toBe(true)
    expect(result.commands).toEqual([{ mnemonic: 'trainerbattle', operands: [3, 0x1, 0, pointer] }])
  })

  it('expands trainerbattle_double: three texts, type 4, LOCALID_NONE, three trailing pointers in order', () => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [
        {
          mnemonic: 'trainerbattle_double',
          operands: [0x1],
          texts: ['Ready?', 'Argh!', 'Not enough mons!']
        }
      ],
      sessionFor(rom)
    )

    expect(result.resourcePatches).toHaveLength(3)
    const texts = result.resourcePatches.map((patch) => {
      if (patch.kind !== 'text') throw new Error('expected a text patch')
      return patch.intendedText
    })
    expect(texts).toEqual(['Ready?', 'Argh!', 'Not enough mons!'])

    const space = new GbaAddressSpace(rom.size)
    const pointers = result.resourcePatches.map((patch) => space.toPointer(patch.offset))
    expect(new Set(pointers).size).toBe(3) // three distinct allocations
    for (const pointer of pointers) expect(result.allowedPointerValues.has(pointer)).toBe(true)
    expect(result.commands).toEqual([
      { mnemonic: 'trainerbattle', operands: [4, 0x1, 0, ...pointers] }
    ])
  })

  it('refuses trainerbattle idioms with the wrong operand count', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'trainerbattle_single', operands: [0x1, 0x2], texts: ['a', 'b'] }],
        sessionFor(rom)
      )
    ).toThrow(/takes one operand, the trainer/u)
  })

  it('refuses a trainerbattle idiom with no texts', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'trainerbattle_single', operands: [0x1] }],
        sessionFor(rom)
      )
    ).toThrow(/needs 2 line\(s\) of dialogue text — got 0/u)
  })

  it('refuses a trainerbattle idiom with too few texts', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'trainerbattle_double', operands: [0x1], texts: ['only one'] }],
        sessionFor(rom)
      )
    ).toThrow(/needs 3 line\(s\) of dialogue text — got 1/u)
  })

  it('refuses texts set on a non-trainerbattle-idiom mnemonic', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'setflag', operands: [0x900], texts: ['stray'] }],
        sessionFor(rom)
      )
    ).toThrow(/texts is only meaningful for a trainerbattle idiom/u)
  })

  it('refuses a trainerbattle idiom when there is no free space', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'trainerbattle_no_intro', operands: [0x1], texts: ['Argh!'] }],
        emptySessionFor(rom)
      )
    ).toThrow(/Largest available is 0 bytes/u)
  })

  it.each([
    'message',
    'braillemessage',
    'messageautoscroll',
    'loadhelp',
    'messageinstant',
    'pokenavcall'
  ])('expands %s: one text, no other operands, one pointer', (mnemonic) => {
    const rom = new SyntheticImage().build()
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic, operands: [], text: 'Hello there!' }],
      sessionFor(rom)
    )

    expect(result.resourcePatches).toHaveLength(1)
    const patch = result.resourcePatches[0]
    if (patch.kind !== 'text') throw new Error('expected a text patch')
    expect(patch.intendedText).toBe('Hello there!')

    const space = new GbaAddressSpace(rom.size)
    const pointer = space.toPointer(patch.offset)
    expect(result.allowedPointerValues.has(pointer)).toBe(true)
    expect(result.commands).toEqual([{ mnemonic, operands: [pointer] }])
  })

  it('refuses a text-pointer idiom with no text', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(rom, [{ mnemonic: 'loadhelp', operands: [] }], sessionFor(rom))
    ).toThrow(/loadhelp needs text/u)
  })

  it('refuses a text-pointer idiom given an operand — it takes text only', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'message', operands: [0x1], text: 'Hi.' }],
        sessionFor(rom)
      )
    ).toThrow(/takes no operands besides its text — got 1/u)
  })

  it('refuses a text-pointer idiom when there is no free space', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'loadhelp', operands: [], text: 'Hi.' }],
        emptySessionFor(rom)
      )
    ).toThrow(/Largest available is 0 bytes/u)
  })

  it('refuses text set on a mnemonic that takes neither msgbox nor a text-pointer idiom shape', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'setflag', operands: [0x900], text: 'stray' }],
        sessionFor(rom)
      )
    ).toThrow(/text is only meaningful for msgbox or a text-pointer idiom/u)
  })

  it.each(['pokemart', 'pokemartdecoration', 'pokemartdecoration2'])(
    'expands %s: a bracketed item list, no other operands, one pointer',
    (mnemonic) => {
      const rom = new SyntheticImage().build()
      const result = expandIdiomCommands(
        rom,
        [{ mnemonic, operands: [], martItems: [0xd, 0xe, 0xf] }],
        sessionFor(rom)
      )

      expect(result.resourcePatches).toHaveLength(1)
      const patch = result.resourcePatches[0]
      if (patch.kind !== 'mart') throw new Error('expected a mart patch')
      expect(patch.intendedItems).toEqual([0xd, 0xe, 0xf])

      const space = new GbaAddressSpace(rom.size)
      const pointer = space.toPointer(patch.offset)
      expect(result.allowedPointerValues.has(pointer)).toBe(true)
      expect(result.commands).toEqual([{ mnemonic, operands: [pointer] }])
    }
  )

  it('refuses a pokemart idiom with no item list', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(rom, [{ mnemonic: 'pokemart', operands: [] }], sessionFor(rom))
    ).toThrow(/pokemart needs a bracketed list of item ids/u)
  })

  it('refuses a pokemart idiom with an empty item list', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'pokemart', operands: [], martItems: [] }],
        sessionFor(rom)
      )
    ).toThrow(/pokemart needs at least one item/u)
  })

  it('refuses a pokemart idiom given an operand — it takes an item list only', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'pokemart', operands: [0x1], martItems: [0xd] }],
        sessionFor(rom)
      )
    ).toThrow(/takes no operands besides its item list — got 1/u)
  })

  it('refuses a pokemart idiom when there is no free space', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'pokemart', operands: [], martItems: [0xd] }],
        emptySessionFor(rom)
      )
    ).toThrow(/Largest available is 0 bytes/u)
  })

  it('refuses martItems set on an unrelated mnemonic', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'setflag', operands: [0x900], martItems: [0xd] }],
        sessionFor(rom)
      )
    ).toThrow(/martItems is only meaningful for pokemart\/pokemartdecoration\/pokemartdecoration2/u)
  })

  const flagBranchCases: ReadonlyArray<
    readonly [mnemonic: string, branch: string, condition: number]
  > = [
    ['goto_if_set', 'goto_if', 1],
    ['goto_if_unset', 'goto_if', 0],
    ['call_if_set', 'call_if', 1],
    ['call_if_unset', 'call_if', 0]
  ]

  it.each(flagBranchCases)(
    'expands %s: checkflag then %s with the matching condition, carrying labelRef',
    (mnemonic, branch, condition) => {
      const rom = new SyntheticImage().build()
      // Operand 1 is the placeholder `command-rows.ts` always leaves at the
      // label position — the same shape a raw `goto_if 0x1, loop` line
      // already carries, not something specific to this idiom.
      const result = expandIdiomCommands(
        rom,
        [{ mnemonic, operands: [0x862, 0], labelRef: 'loop' }],
        sessionFor(rom)
      )

      expect(result.commands).toEqual([
        { mnemonic: 'checkflag', operands: [0x862] },
        { mnemonic: branch, operands: [condition, 0], labelRef: 'loop' }
      ])
    }
  )

  it('refuses the wrong operand count for goto_if_set', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'goto_if_set', operands: [0x862, 1, 0], labelRef: 'loop' }],
        sessionFor(rom)
      )
    ).toThrow(/takes one operand/u)
  })

  it('refuses goto_if_set with no destination label', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(rom, [{ mnemonic: 'goto_if_set', operands: [0x862, 0] }], sessionFor(rom))
    ).toThrow(/needs a destination label/u)
  })

  const compareBranchCases: ReadonlyArray<
    readonly [mnemonic: string, branch: string, condition: number]
  > = [
    ['goto_if_lt', 'goto_if', 0],
    ['goto_if_eq', 'goto_if', 1],
    ['goto_if_gt', 'goto_if', 2],
    ['goto_if_le', 'goto_if', 3],
    ['goto_if_ge', 'goto_if', 4],
    ['goto_if_ne', 'goto_if', 5],
    ['call_if_lt', 'call_if', 0],
    ['call_if_eq', 'call_if', 1],
    ['call_if_gt', 'call_if', 2],
    ['call_if_le', 'call_if', 3],
    ['call_if_ge', 'call_if', 4],
    ['call_if_ne', 'call_if', 5]
  ]

  it.each(compareBranchCases)(
    'expands %s: compare_var_to_value then %s with the matching condition, carrying labelRef',
    (mnemonic, branch, condition) => {
      const rom = new SyntheticImage().build()
      const result = expandIdiomCommands(
        rom,
        [{ mnemonic, operands: [0x8010, 5, 0], labelRef: 'loop' }],
        sessionFor(rom)
      )

      expect(result.commands).toEqual([
        { mnemonic: 'compare_var_to_value', operands: [0x8010, 5] },
        { mnemonic: branch, operands: [condition, 0], labelRef: 'loop' }
      ])
    }
  )

  it('refuses the wrong operand count for goto_if_eq', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'goto_if_eq', operands: [0x8010, 0], labelRef: 'loop' }],
        sessionFor(rom)
      )
    ).toThrow(/takes two operands/u)
  })

  it('refuses goto_if_eq with no destination label', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'goto_if_eq', operands: [0x8010, 5, 0] }],
        sessionFor(rom)
      )
    ).toThrow(/needs a destination label/u)
  })

  it('refuses text set on goto_if_set', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      expandIdiomCommands(
        rom,
        [{ mnemonic: 'goto_if_set', operands: [0x862, 0], labelRef: 'loop', text: 'stray' }],
        sessionFor(rom)
      )
    ).toThrow(/text is only meaningful for msgbox/u)
  })
})
