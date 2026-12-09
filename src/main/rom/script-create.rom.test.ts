import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomPointerScan, surveyFreeSpace, type FreeSpaceReport } from '@gen3/rom-alloc'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { decodeMovementProgram, readMartList, StdScript } from '@gen3/rom-scripts'
import type { ScriptBlockSpec, ScriptCommandSpec } from '@gen3/contracts'
import { collectClaimedSpans } from './claimed-spans'
import { decodesAsScript } from './event-script-edit'
import { decodesAsText } from './script-text-edit'
import { planScriptCreate } from './script-create'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Authoring a script from nothing, against a real Emerald — allocated into
 * real free space rather than a synthetic image, the same "measure, don't
 * guess" discipline every other allocation-consuming write test in this
 * lane uses.
 */
describe.skipIf(!romPath)('creating a script in a clean Emerald', () => {
  let rom: RomImage
  let survey: FreeSpaceReport

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    survey = surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
  })

  function oneBlock(commands: ScriptCommandSpec[]): { blocks: ScriptBlockSpec[] } {
    return { blocks: [{ commands }] }
  }

  it('allocates real free space, writes, and verifies a new script', () => {
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'setflag', operands: [0x900] },
        { mnemonic: 'setvar', operands: [0x8000, 5] },
        { mnemonic: 'return', operands: [] }
      ]),
      { survey }
    )

    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual([
      'setflag',
      'setvar',
      'return'
    ])
    expect(plan.changeSet.patches).toHaveLength(1)
  })

  it('the resulting pointer is exactly what previewEventScriptEdit already accepts', () => {
    // event-script-edit.ts validates a raw pointer by actually decoding it as
    // a script (`decodesAsScript`), not just bounds-checking — this proves
    // the two operations agree without either duplicating the other's check.
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'setflag', operands: [0x901] },
        { mnemonic: 'end', operands: [] }
      ]),
      { survey }
    )

    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsScript(candidate, plan.pointer)).toBe(true)
  })

  it('authors a real script with a msgbox idiom, allocating text and script together', () => {
    const plan = planScriptCreate(
      rom,
      oneBlock([
        {
          mnemonic: 'msgbox',
          operands: [StdScript.MsgboxDefault],
          text: 'A trainer wants to battle!'
        },
        { mnemonic: 'return', operands: [] }
      ]),
      { survey }
    )

    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual([
      'loadword',
      'callstd',
      'return'
    ])
    expect(plan.changeSet.patches).toHaveLength(2)

    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsScript(candidate, plan.pointer)).toBe(true)
    const textPointer = plan.observed[0].commands[0].operands.find(
      (op) => op.key === 'value'
    )?.value
    expect(decodesAsText(candidate, textPointer as number)).toBe(true)
  })

  it('authors a real script with giveitem, no allocation beyond the script itself', () => {
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'giveitem', operands: [13, 1] },
        { mnemonic: 'return', operands: [] }
      ]),
      { survey }
    )

    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual([
      'setorcopyvar',
      'setorcopyvar',
      'callstd',
      'return'
    ])
    expect(plan.changeSet.patches).toHaveLength(1)
  })

  it('authors a real multi-block script with a forward reference, both blocks decoding correctly', () => {
    const blocks: ScriptBlockSpec[] = [
      {
        label: 'start',
        commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'finish' }]
      },
      {
        label: 'finish',
        commands: [
          { mnemonic: 'setflag', operands: [0x902] },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
    const plan = planScriptCreate(rom, { blocks }, { survey })

    expect(plan.observed).toHaveLength(2)
    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsScript(candidate, plan.pointer)).toBe(true)

    const space = new GbaAddressSpace(rom.size)
    const gotoTarget = plan.observed[0].commands[0].operands[0].value
    expect(space.toOffset(gotoTarget)).toBe(plan.observed[1].offset)
    expect(decodesAsScript(candidate, gotoTarget)).toBe(true)
  })

  it('authors the blocked-path example — msgbox ellipsis and applymovement together, end to end', () => {
    // The user's own motivating script (lock/msgbox/applymovement/release),
    // proving both features landed this pass in one real scenario rather
    // than only in isolation.
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'lock', operands: [] },
        {
          mnemonic: 'msgbox',
          operands: [StdScript.MsgboxDefault],
          text: 'Hmmm[.] Can’t go there yet.'
        },
        { mnemonic: 'applymovement', operands: [0xff], movements: ['right'] },
        { mnemonic: 'release', operands: [] },
        { mnemonic: 'return', operands: [] }
      ]),
      { survey }
    )

    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual([
      'lock',
      'loadword',
      'callstd',
      'applymovement',
      'release',
      'return'
    ])
    // msgbox text + movement list + the script itself.
    expect(plan.changeSet.patches).toHaveLength(3)

    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsScript(candidate, plan.pointer)).toBe(true)

    const textPointer = plan.observed[0].commands[1].operands.find(
      (op) => op.key === 'value'
    )?.value
    expect(decodesAsText(candidate, textPointer as number)).toBe(true)

    const space = new GbaAddressSpace(rom.size)
    const applymovementCommand = plan.observed[0].commands[3]
    expect(applymovementCommand.operands[0].value).toBe(0xff)
    const movementPointer = applymovementCommand.operands[1].value
    const movementOffset = space.toOffset(movementPointer)
    const program = decodeMovementProgram(candidate, movementOffset)
    expect(program.terminated).toBe(true)
    expect(program.actions.map((action) => action.name)).toEqual(['walk_normal_right'])
  })

  it('honours a #dynamic-style minOffset — the resulting pointer never addresses anything before it', () => {
    // Picked from the real survey rather than a hand-guessed constant: the
    // start of its largest offered span is guaranteed to have real free
    // space at and after it, on whatever ROM GEN3_EMERALD_ROM points at.
    const widest = [...survey.offered].sort((left, right) => right.length - left.length)[0]!
    const space = new GbaAddressSpace(rom.size)

    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'setflag', operands: [0x903] },
        { mnemonic: 'return', operands: [] }
      ]),
      { survey, minOffset: widest.start }
    )

    const offset = space.toOffset(plan.pointer)
    expect(offset).not.toBeNull()
    expect(offset as number).toBeGreaterThanOrEqual(widest.start)
  })

  it('authors a script with a text-pointer idiom and a pokemart idiom together, end to end', () => {
    // Exercises script-create.ts's own verification loop's 'mart' branch
    // through the real write path, not just idiom-expand.ts in isolation —
    // this is what a restructured if/else-by-elimination could still get
    // wrong even with expandIdiomCommands itself fully correct.
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'loadhelp', operands: [], text: 'Press A to talk.' },
        { mnemonic: 'pokemart', operands: [], martItems: [13, 14, 15] },
        { mnemonic: 'return', operands: [] }
      ]),
      { survey }
    )

    expect(plan.observed[0].commands.map((c) => c.mnemonic)).toEqual([
      'loadhelp',
      'pokemart',
      'return'
    ])
    // loadhelp text + pokemart list + the script itself.
    expect(plan.changeSet.patches).toHaveLength(3)

    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsScript(candidate, plan.pointer)).toBe(true)

    const space = new GbaAddressSpace(rom.size)
    const helpPointer = plan.observed[0].commands[0].operands[0].value
    expect(decodesAsText(candidate, helpPointer)).toBe(true)

    const martPointer = plan.observed[0].commands[1].operands[0].value
    const martOffset = space.toOffset(martPointer)
    const list = readMartList(candidate, martOffset)
    expect(list.terminated).toBe(true)
    expect(list.items).toEqual([13, 14, 15])
  })

  it('rewriting repoints every stored reference to the old script', () => {
    // Create a self-referencing script first (goto start): its own stored
    // `goto` operand is a real reference to its own address, so the rewrite
    // has something to find and repoint without touching any event table.
    const first = planScriptCreate(
      rom,
      { blocks: [{ label: 'start', commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'start' }] }] },
      { survey }
    )
    const afterFirst = applyChangeSet(rom, first.changeSet)
    const freshSurvey = surveyFreeSpace(afterFirst, {
      claims: collectClaimedSpans(afterFirst, {
        mapProfile: EMERALD_US_MAP_PROFILE,
        tableProfile: EMERALD_US_TABLE_PROFILE
      }).claims,
      fillByte: 0xff,
      pointerScan: RomPointerScan.of(afterFirst)
    })

    const rewrite = planScriptCreate(
      afterFirst,
      oneBlock([
        { mnemonic: 'setflag', operands: [0x902] },
        { mnemonic: 'end', operands: [] }
      ]),
      {
        survey: freshSurvey,
        repoint: { from: first.pointer, scan: RomPointerScan.of(afterFirst) }
      }
    )

    // Exactly the old script's own goto operand — nothing else in a clean
    // Emerald holds a pointer to fresh free space.
    expect(rewrite.repointedOffsets).toHaveLength(1)
    expect(rewrite.pointer).not.toBe(first.pointer)

    const candidate = applyChangeSet(afterFirst, rewrite.changeSet)
    const patched = candidate.readBytes(rewrite.repointedOffsets[0], 4)
    const word = (patched[0] | (patched[1] << 8) | (patched[2] << 16) | (patched[3] << 24)) >>> 0
    expect(word).toBe(rewrite.pointer)
  })

  it('a rewrite with nothing referencing the old address repoints nothing, without error', () => {
    // An arbitrary low address is the wrong "unreferenced" fixture — a raw
    // u32 scan finds coincidental data words for small values. A pointer
    // into fresh free space is the honest case: allocate one, never store
    // it anywhere, and rewriting from it finds nothing.
    const first = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'setflag', operands: [0x903] },
        { mnemonic: 'end', operands: [] }
      ]),
      { survey }
    )
    const plan = planScriptCreate(
      rom,
      oneBlock([
        { mnemonic: 'setflag', operands: [0x904] },
        { mnemonic: 'end', operands: [] }
      ]),
      { survey, repoint: { from: first.pointer, scan: RomPointerScan.of(rom) } }
    )
    expect(plan.repointedOffsets).toHaveLength(0)
  })
})
