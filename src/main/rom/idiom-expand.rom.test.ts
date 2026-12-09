import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { AllocationSession, RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { decodeMovementProgram, readMartList, StdScript } from '@gen3/rom-scripts'
import { collectClaimedSpans } from './claimed-spans'
import { decodesAsText } from './script-text-edit'
import { expandIdiomCommands } from './idiom-expand'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Expanding idiom macros against a real Emerald — allocated into real free
 * space rather than a synthetic image, the same "measure, don't guess"
 * discipline every other allocation-consuming write test in this lane uses.
 */
describe.skipIf(!romPath)('expanding idiom macros in a clean Emerald', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  function newSession(): AllocationSession {
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    const survey = surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
    return new AllocationSession(survey)
  }

  it('allocates real free space for msgbox text, and the pointer passes decodesAsText', () => {
    const result = expandIdiomCommands(
      rom,
      [
        {
          mnemonic: 'msgbox',
          operands: [StdScript.MsgboxDefault],
          text: 'A wild PIKACHU appeared!'
        }
      ],
      newSession()
    )

    expect(result.resourcePatches).toHaveLength(1)
    const patch = result.resourcePatches[0]
    if (patch.kind !== 'text') throw new Error('expected a text patch')
    expect(patch.intendedText).toBe('A wild PIKACHU appeared!')

    // Patch the real bytes into a candidate the ordinary way, and confirm
    // the pointer this expansion vouches for genuinely decodes as text.
    const bytes = rom.exportBytes()
    bytes.set(patch.bytes, patch.offset)
    const candidate = RomImage.from(bytes)
    const [pointer] = result.allowedPointerValues
    expect(decodesAsText(candidate, pointer)).toBe(true)
  })

  it('expands a real giveitem and msgbox together in one call without colliding', () => {
    const result = expandIdiomCommands(
      rom,
      [
        { mnemonic: 'giveitem', operands: [13, 1] },
        { mnemonic: 'msgbox', operands: [StdScript.MsgboxDefault], text: 'You got a POTION!' }
      ],
      newSession()
    )

    expect(result.commands).toHaveLength(5) // 3 for giveitem, 2 for msgbox
    expect(result.commands.map((c) => c.mnemonic)).toEqual([
      'setorcopyvar',
      'setorcopyvar',
      'callstd',
      'loadword',
      'callstd'
    ])
    expect(result.resourcePatches).toHaveLength(1)
  })

  it('allocates real free space for an applymovement list, and it decodes back correctly', () => {
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'applymovement', operands: [0xff], movements: ['right', 'right', 'run_up'] }],
      newSession()
    )

    expect(result.resourcePatches).toHaveLength(1)
    const patch = result.resourcePatches[0]
    if (patch.kind !== 'movement') throw new Error('expected a movement patch')

    const bytes = rom.exportBytes()
    bytes.set(patch.bytes, patch.offset)
    const candidate = RomImage.from(bytes)
    const decoded = decodeMovementProgram(candidate, patch.offset)

    expect(decoded.terminated).toBe(true)
    expect(decoded.actions.map((action) => action.value)).toEqual(patch.intendedActions)
  })

  it('allocates real free space for all three trainerbattle_double texts, each decoding as real text', () => {
    const result = expandIdiomCommands(
      rom,
      [
        {
          mnemonic: 'trainerbattle_double',
          operands: [0x1],
          texts: ['Ready?', 'Argh!', 'Not enough mons!']
        }
      ],
      newSession()
    )

    expect(result.resourcePatches).toHaveLength(3)
    const bytes = rom.exportBytes()
    for (const patch of result.resourcePatches) {
      if (patch.kind !== 'text') throw new Error('expected a text patch')
      bytes.set(patch.bytes, patch.offset)
    }
    const candidate = RomImage.from(bytes)

    expect(result.allowedPointerValues.size).toBe(3)
    for (const pointer of result.allowedPointerValues) {
      expect(decodesAsText(candidate, pointer)).toBe(true)
    }
    expect(result.commands).toHaveLength(1)
    expect(result.commands[0].mnemonic).toBe('trainerbattle')
    expect(result.commands[0].operands.slice(0, 3)).toEqual([4, 0x1, 0]) // type, trainer, LOCALID_NONE
  })

  it('allocates real free space for a loadhelp text-pointer idiom, and it decodes as real text', () => {
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'loadhelp', operands: [], text: 'Press A to talk.' }],
      newSession()
    )

    expect(result.resourcePatches).toHaveLength(1)
    const patch = result.resourcePatches[0]
    if (patch.kind !== 'text') throw new Error('expected a text patch')
    expect(patch.intendedText).toBe('Press A to talk.')

    const bytes = rom.exportBytes()
    bytes.set(patch.bytes, patch.offset)
    const candidate = RomImage.from(bytes)
    const [pointer] = result.allowedPointerValues
    expect(decodesAsText(candidate, pointer)).toBe(true)
    expect(result.commands).toEqual([{ mnemonic: 'loadhelp', operands: [pointer] }])
  })

  it('allocates real free space for a pokemart item list, and it decodes back correctly', () => {
    const result = expandIdiomCommands(
      rom,
      [{ mnemonic: 'pokemart', operands: [], martItems: [13, 14, 15] }],
      newSession()
    )

    expect(result.resourcePatches).toHaveLength(1)
    const patch = result.resourcePatches[0]
    if (patch.kind !== 'mart') throw new Error('expected a mart patch')

    const bytes = rom.exportBytes()
    bytes.set(patch.bytes, patch.offset)
    const candidate = RomImage.from(bytes)
    const decoded = readMartList(candidate, patch.offset)

    expect(decoded.terminated).toBe(true)
    expect(decoded.items).toEqual(patch.intendedItems)

    const [pointer] = result.allowedPointerValues
    expect(result.commands).toEqual([{ mnemonic: 'pokemart', operands: [pointer] }])
  })
})
