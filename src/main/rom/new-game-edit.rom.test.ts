import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { encodeGen3Text } from '@gen3/rom-text'
import {
  EMERALD_US_NEW_GAME_TEXTS,
  planStarterEdit,
  readNewGame,
  readStarters,
  StarterEditError
} from './new-game-edit'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The opening.
 *
 * Species ids and string contents below came from the reference build; the
 * addresses came from its symbol table and were confirmed by finding exactly
 * one word in the ROM that holds each.
 */
describe.skipIf(!romPath)('new game', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('reads the three starters the game actually offers', () => {
    const { starters, issues } = readStarters(rom)
    expect(issues).toEqual([])
    // SPECIES_TREECKO, SPECIES_TORCHIC, SPECIES_MUDKIP.
    expect(starters.map((entry) => entry.speciesId)).toEqual([277, 280, 283])
    expect(starters[1].recordOffset - starters[0].recordOffset).toBe(2)
  })

  it('resolves every line of the speech through its own literal pool word', () => {
    const view = readNewGame(rom)
    expect(view.issues).toEqual([])
    expect(view.texts.length).toBe(EMERALD_US_NEW_GAME_TEXTS.length)

    const byOrGirl = view.texts.find((text) => text.symbol === 'gText_Birch_BoyOrGirl')
    expect(byOrGirl?.text).toBe('Are you a boy?\nOr are you a girl?')
    // The site that located it is the site a relocation would rewrite.
    expect(byOrGirl?.owner.offset).toBe(0x3_0dfc)

    const welcome = view.texts.find((text) => text.symbol === 'gText_Birch_Welcome')
    expect(welcome?.text).toContain('Hi!')
    expect(welcome?.byteLength).toBeGreaterThan(0)

    // Two forms, and the panel edits the second: the speech is full of
    // paragraph breaks, and only the escape form can be handed back to the
    // encoder. Proven by re-encoding it to the bytes it came from.
    expect(welcome?.source).toContain('{FB}')
    expect(Array.from(encodeGen3Text(welcome!.source, { terminate: true }))).toEqual(
      Array.from(rom.readBytes(welcome!.offset, welcome!.byteLength!))
    )
  })

  it('reads both lists of preset names', () => {
    const view = readNewGame(rom)
    expect(view.maleNames.length).toBe(20)
    expect(view.femaleNames.length).toBe(20)
    expect(view.maleNames[0].name).toBe('STU')
    expect(view.femaleNames[0].name).toBe('KIMMY')
    // Each name's owner is the table slot holding its pointer.
    expect(view.maleNames[1].owner.offset - view.maleNames[0].owner.offset).toBe(4)
  })

  it('swaps a starter without touching the other two', () => {
    const before = readStarters(rom).starters

    const planned = planStarterEdit(rom, { slot: 0, speciesId: 25 })
    expect(planned.changeSet.changedByteCount).toBe(2)

    const after = readStarters(applyChangeSet(rom, planned.changeSet)).starters
    expect(after[0].speciesId).toBe(25)
    expect(after[1].speciesId).toBe(before[1].speciesId)
    expect(after[2].speciesId).toBe(before[2].speciesId)
  })

  it('refuses a slot the array does not have', () => {
    expect(() => planStarterEdit(rom, { slot: 3, speciesId: 25 })).toThrow(StarterEditError)
  })
})
