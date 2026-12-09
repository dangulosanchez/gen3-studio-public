import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  BERRY_SIZE,
  EMERALD_US_BERRIES,
  FlavourTableEditError,
  planBerryEdit,
  planNatureEdit,
  readBerries,
  readNatureStats
} from './flavour-tables'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Berries and natures.
 *
 * Every value below is from `src/data/berries.h` and `src/pokemon.c`'s
 * `gNatureStatTable`, so a drift in the address or — far likelier — in the
 * stride shows up as a named berry that stopped decoding.
 */
describe.skipIf(!romPath)('berries and natures', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('steps 28 bytes, not the 27 the struct’s fields add up to', () => {
    // Two `const u8 *` descriptions align the record to four. Read at 27 and
    // every berry after the first shifts by one and the names turn to noise.
    expect(EMERALD_US_BERRIES.entryStride).toBe(BERRY_SIZE)
    expect(EMERALD_US_BERRIES.byteLength / BERRY_SIZE).toBe(43)

    const { berries, issues } = readBerries(rom)
    expect(issues).toEqual([])
    expect(berries.length).toBe(43)
    expect(berries.map((berry) => berry.name.trim()).slice(0, 4)).toEqual([
      'CHERI',
      'CHESTO',
      'PECHA',
      'RAWST'
    ])
  })

  it('reads a berry’s growth, yield and flavours', () => {
    const cheri = readBerries(rom).berries[0]
    // CHERI: SOFT, 2.0cm, 3/2 yield, 3 hours a stage, 10 spicy, 25 smoothness.
    expect(cheri).toMatchObject({
      firmness: 2,
      size: 20,
      maxYield: 3,
      minYield: 2,
      stageDuration: 3,
      spicy: 10,
      dry: 0,
      sweet: 0,
      bitter: 0,
      sour: 0,
      smoothness: 25
    })
  })

  it('changes a berry without disturbing the next one', () => {
    const before = readBerries(rom).berries
    const planned = planBerryEdit(rom, { id: 0, spicy: 40, stageDuration: 1, name: 'FIERY' })
    const after = readBerries(applyChangeSet(rom, planned.changeSet)).berries

    expect(after[0].spicy).toBe(40)
    expect(after[0].stageDuration).toBe(1)
    expect(after[0].name.replace(/\0/gu, '').trim()).toBe('FIERY')
    // The neighbour is what proves the stride and the name padding are right.
    expect(after[1]).toEqual(before[1])
  })

  it('refuses a berry name too long for its fixed field', () => {
    expect(() => planBerryEdit(rom, { id: 0, name: 'ENORMOUSBERRY' })).toThrow(
      FlavourTableEditError
    )
  })

  it('reads the nature table as signed bytes', () => {
    const { natures, issues } = readNatureStats(rom)
    expect(issues).toEqual([])
    expect(natures.length).toBe(25)

    // HARDY is neutral; LONELY is +Attack / -Defense; BRAVE is +Attack / -Speed.
    expect(natures[0].modifiers).toEqual([0, 0, 0, 0, 0])
    expect(natures[1].modifiers).toEqual([1, -1, 0, 0, 0])
    expect(natures[2].modifiers).toEqual([1, 0, -1, 0, 0])
    // Read unsigned, every fall would be 255 instead of -1.
    expect(natures.some((nature) => nature.modifiers.some((value) => value < 0))).toBe(true)
  })

  it('rewrites one nature’s five modifiers', () => {
    const planned = planNatureEdit(rom, { id: 0, modifiers: [1, 0, 0, 0, -1] })
    expect(planned.changeSet.changedByteCount).toBe(5)

    const after = readNatureStats(applyChangeSet(rom, planned.changeSet)).natures
    expect(after[0].modifiers).toEqual([1, 0, 0, 0, -1])
    expect(after[1].modifiers).toEqual([1, -1, 0, 0, 0])
  })

  it('refuses a nature row of the wrong width', () => {
    expect(() => planNatureEdit(rom, { id: 0, modifiers: [1, 0] })).toThrow(FlavourTableEditError)
  })
})
