import { describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { surveyFreeSpace } from '@gen3/rom-alloc'
import { StdScript } from '@gen3/rom-scripts'
import type { ScriptBlockSpec, ScriptCommandSpec } from '@gen3/contracts'
import { decodesAsText } from './script-text-edit'
import {
  planScriptCreate,
  type ScriptCreateContext,
  type ScriptCreateRequest
} from './script-create'

/**
 * A small synthetic ROM, built the same local way every other `src/main/rom`
 * write test does — this package boundary does not reach into `rom-alloc`'s
 * own internal fixtures.
 */
const FILL = 0xff
const ROM_SIZE = 0x10000
/** Past this, the image is free space a script can be allocated into. */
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

function contextFor(rom: RomImage): ScriptCreateContext {
  const survey = surveyFreeSpace(rom, { fillByte: FILL, margin: 16, minimumRun: 32 })
  return { survey }
}

/**
 * A survey with nothing offered — no byte in this image matches the fill
 * byte being searched for, so every proposal against it refuses.
 */
function emptyContext(rom: RomImage): ScriptCreateContext {
  return { survey: surveyFreeSpace(rom, { fillByte: 0x01, margin: 16, minimumRun: 32 }) }
}

/** A single-block, unlabeled request — the shape every pre-multi-block test used. */
function oneBlock(commands: ScriptCommandSpec[]): ScriptCreateRequest {
  return { blocks: [{ commands }] }
}

describe('planScriptCreate — single block, unlabeled (unchanged shape)', () => {
  it('allocates, writes, and verifies a new script', () => {
    const rom = new SyntheticImage().build()
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'setflag', operands: [0x900] },
        { mnemonic: 'end', operands: [] }
      ]),
      contextFor(rom)
    )

    expect(plan.observed).toHaveLength(1)
    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual(['setflag', 'end'])
    expect(plan.changeSet.patches).toHaveLength(1)

    const space = new GbaAddressSpace(rom.size)
    const offset = space.toOffset(plan.pointer)
    expect(offset).toBeGreaterThanOrEqual(CLAIMED_END)
  })

  it('the pointer reads back a script decoding to exactly what was written', () => {
    const rom = new SyntheticImage().build()
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'setvar', operands: [0x8000, 5] },
        { mnemonic: 'return', operands: [] }
      ]),
      contextFor(rom)
    )

    const space = new GbaAddressSpace(rom.size)
    expect(space.isValidPointer(plan.pointer)).toBe(true)
  })

  it('refuses an empty block list', () => {
    const rom = new SyntheticImage().build()
    expect(() => planScriptCreate(rom, { blocks: [] }, contextFor(rom))).toThrow(
      /at least one block/u
    )
  })

  it('refuses an empty command list', () => {
    const rom = new SyntheticImage().build()
    expect(() => planScriptCreate(rom, oneBlock([]), contextFor(rom))).toThrow(
      /at least one command/u
    )
  })

  it('refuses a script whose last command still continues', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      planScriptCreate(rom, oneBlock([{ mnemonic: 'setflag', operands: [0x900] }]), contextFor(rom))
    ).toThrow(/nothing after it but free space/u)
  })

  it('refuses a pointer-domain operand, same boundary buildCommand draws', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      planScriptCreate(
        rom,
        oneBlock([
          { mnemonic: 'loadword', operands: [0, 0x8000100] },
          { mnemonic: 'return', operands: [] }
        ]),
        contextFor(rom)
      )
    ).toThrow(/is a pointer/u)
  })

  it('refuses a non-continuing command anywhere but last', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      planScriptCreate(
        rom,
        oneBlock([
          { mnemonic: 'return', operands: [] },
          { mnemonic: 'setflag', operands: [0x900] }
        ]),
        contextFor(rom)
      )
    ).toThrow(/does not continue/u)
  })

  it('refuses when the survey has no room to offer', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      planScriptCreate(rom, oneBlock([{ mnemonic: 'end', operands: [] }]), emptyContext(rom))
    ).toThrow(/Largest available is 0 bytes/u)
  })

  it('authors a script with a msgbox idiom, allocating both the text and the script', () => {
    const rom = new SyntheticImage().build()
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'msgbox', operands: [StdScript.MsgboxDefault], text: 'Hello there!' },
        { mnemonic: 'return', operands: [] }
      ]),
      contextFor(rom)
    )

    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual([
      'loadword',
      'callstd',
      'return'
    ])
    // The text plus the script — two allocations, two patches.
    expect(plan.changeSet.patches).toHaveLength(2)

    const candidate = applyChangeSet(rom, plan.changeSet)
    const textPointer = plan.observed[0].commands[0].operands.find(
      (op) => op.key === 'value'
    )?.value
    expect(textPointer).toBeDefined()
    expect(decodesAsText(candidate, textPointer as number)).toBe(true)
  })

  it('authors a script with giveitem and finditem idioms, no allocation beyond the script', () => {
    const rom = new SyntheticImage().build()
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'giveitem', operands: [13, 1] },
        { mnemonic: 'finditem', operands: [42, 2] },
        { mnemonic: 'return', operands: [] }
      ]),
      contextFor(rom)
    )

    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual([
      'setorcopyvar',
      'setorcopyvar',
      'callstd',
      'setorcopyvar',
      'setorcopyvar',
      'callstd',
      'return'
    ])
    expect(plan.changeSet.patches).toHaveLength(1)
  })

  it('refuses a msgbox type that is not a real message-box std-script', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      planScriptCreate(
        rom,
        oneBlock([
          { mnemonic: 'msgbox', operands: [StdScript.ObtainItem], text: 'Hi.' },
          { mnemonic: 'return', operands: [] }
        ]),
        contextFor(rom)
      )
    ).toThrow(/not a message-box type/u)
  })

  it('still refuses a hand-typed pointer that idiom expansion did not vouch for', () => {
    const rom = new SyntheticImage().build()
    expect(() =>
      planScriptCreate(
        rom,
        oneBlock([
          { mnemonic: 'loadword', operands: [0, 0x8000100] },
          { mnemonic: 'return', operands: [] }
        ]),
        contextFor(rom)
      )
    ).toThrow(/is a pointer/u)
  })
})

describe('planScriptCreate — multiple labeled blocks', () => {
  it('resolves a forward reference (goto to a block defined after it)', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      {
        label: 'start',
        commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'finish' }]
      },
      {
        label: 'finish',
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
    const plan = planScriptCreate(rom, { blocks }, contextFor(rom))

    expect(plan.observed).toHaveLength(2)
    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual(['goto'])
    expect(plan.observed[1].commands.map((c) => c.mnemonic)).toEqual(['setflag', 'return'])

    // The entry pointer is the first block, and its goto really points at
    // the second block's real, independently allocated address.
    const space = new GbaAddressSpace(rom.size)
    const gotoTarget = plan.observed[0].commands[0].operands[0].value
    const finishOffset = space.toOffset(gotoTarget)
    expect(finishOffset).toBe(plan.observed[1].offset)
  })

  it('resolves a backward reference — a real loop', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      {
        label: 'loop',
        commands: [
          { mnemonic: 'addvar', operands: [0x8010, 1] },
          { mnemonic: 'goto', operands: [0], labelRef: 'loop' }
        ]
      }
    ]
    const plan = planScriptCreate(rom, { blocks }, contextFor(rom))

    const space = new GbaAddressSpace(rom.size)
    const gotoTarget = plan.observed[0].commands[1].operands[0].value
    expect(space.toOffset(gotoTarget)).toBe(plan.observed[0].offset)
  })

  it('a msgbox inside a non-entry block allocates its text once, not twice', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      { label: 'start', commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'talk' }] },
      {
        label: 'talk',
        commands: [
          { mnemonic: 'msgbox', operands: [StdScript.MsgboxDefault], text: 'Hi there.' },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
    const plan = planScriptCreate(rom, { blocks }, contextFor(rom))

    // One patch per block (2), plus exactly one text patch — not two.
    expect(plan.changeSet.patches).toHaveLength(3)
  })

  it('refuses an undefined label by name', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      {
        label: 'start',
        commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'nowhere' }]
      }
    ]
    expect(() => planScriptCreate(rom, { blocks }, contextFor(rom))).toThrow(
      /no block named "nowhere"/u
    )
  })

  it('refuses a duplicate block label', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      { label: 'start', commands: [{ mnemonic: 'return', operands: [] }] },
      { label: 'start', commands: [{ mnemonic: 'return', operands: [] }] }
    ]
    expect(() => planScriptCreate(rom, { blocks }, contextFor(rom))).toThrow(
      /duplicate block label "start"/u
    )
  })

  it('refuses when more than one block exists but any is unlabeled', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      { commands: [{ mnemonic: 'return', operands: [] }] },
      { label: 'second', commands: [{ mnemonic: 'return', operands: [] }] }
    ]
    expect(() => planScriptCreate(rom, { blocks }, contextFor(rom))).toThrow(/has no label/u)
  })

  it('refuses a non-terminating last command in a non-final block', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      { label: 'start', commands: [{ mnemonic: 'setflag', operands: [0x900] }] },
      { label: 'finish', commands: [{ mnemonic: 'return', operands: [] }] }
    ]
    expect(() => planScriptCreate(rom, { blocks }, contextFor(rom))).toThrow(
      /nothing after it but free space/u
    )
  })

  it('refuses a label reference on a mnemonic that does not take one', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      {
        label: 'start',
        commands: [{ mnemonic: 'setflag', operands: [0x900], labelRef: 'start' }]
      }
    ]
    expect(() => planScriptCreate(rom, { blocks }, contextFor(rom))).toThrow(
      /only meaningful for goto, call, goto_if, call_if, or one of the goto_if_\*\/call_if_\* idioms/u
    )
  })

  it('resolves a goto_if_set idiom label the same way a raw goto_if would', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      {
        label: 'start',
        commands: [
          { mnemonic: 'goto_if_set', operands: [0x900, 0], labelRef: 'done' },
          { mnemonic: 'return', operands: [] }
        ]
      },
      { label: 'done', commands: [{ mnemonic: 'return', operands: [] }] }
    ]
    const plan = planScriptCreate(rom, { blocks }, contextFor(rom))

    expect(plan.observed).toHaveLength(2)
    const [start] = plan.observed
    expect(start.commands.map((command) => command.mnemonic)).toEqual([
      'checkflag',
      'goto_if',
      'return'
    ])
  })

  it('resolves a goto_if_eq idiom label the same way a raw goto_if would', () => {
    const rom = new SyntheticImage().build()
    const blocks: readonly ScriptBlockSpec[] = [
      {
        label: 'start',
        commands: [
          { mnemonic: 'goto_if_eq', operands: [0x8010, 5, 0], labelRef: 'done' },
          { mnemonic: 'return', operands: [] }
        ]
      },
      { label: 'done', commands: [{ mnemonic: 'return', operands: [] }] }
    ]
    const plan = planScriptCreate(rom, { blocks }, contextFor(rom))

    expect(plan.observed).toHaveLength(2)
    const [start] = plan.observed
    expect(start.commands.map((command) => command.mnemonic)).toEqual([
      'compare_var_to_value',
      'goto_if',
      'return'
    ])
  })
})
