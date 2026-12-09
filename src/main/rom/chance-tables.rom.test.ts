import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  ChanceTableEditError,
  planItemRollEdit,
  planRoamerSetEdit,
  readLotteryPrizes,
  readPickupItems,
  readRarePickupItems,
  readRoamerLocations,
  ROAMER_SLOT_EMPTY
} from './chance-tables'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * What Pickup finds, where a roamer goes, what the lottery pays.
 *
 * Item ids below are from `include/constants/items.h` and the arrays in
 * `battle_script_commands.c`, `roamer.c` and `lottery_corner.c`.
 */
describe.skipIf(!romPath)('chance tables', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('reads both Pickup lists, which are different lengths', () => {
    const common = readPickupItems(rom)
    const rare = readRarePickupItems(rom)
    expect(common.issues).toEqual([])
    expect(rare.issues).toEqual([])

    // POTION, ANTIDOTE, SUPER POTION, GREAT BALL, REPEL, ESCAPE ROPE.
    expect(common.rolls.slice(0, 6).map((roll) => roll.itemId)).toEqual([13, 14, 22, 3, 86, 85])
    expect(common.rolls.length).toBe(18)
    // HYPER POTION, NUGGET, KING'S ROCK, FULL RESTORE, ETHER.
    expect(rare.rolls.slice(0, 5).map((roll) => roll.itemId)).toEqual([21, 110, 187, 19, 34])
    expect(rare.rolls.length).toBe(11)
  })

  it('reads the lottery prizes worst to best', () => {
    // PP UP, EXP SHARE, MAX REVIVE, MASTER BALL.
    expect(readLotteryPrizes(rom).rolls.map((roll) => roll.itemId)).toEqual([69, 182, 25, 1])
  })

  it('rewrites one roll without touching its neighbours', () => {
    const before = readPickupItems(rom).rolls
    const planned = planItemRollEdit(rom, { table: 'pickup', index: 0, itemId: 1 })
    expect(planned.changeSet.changedByteCount).toBe(2)

    const after = readPickupItems(applyChangeSet(rom, planned.changeSet)).rolls
    expect(after[0].itemId).toBe(1)
    expect(after[1].itemId).toBe(before[1].itemId)
  })

  it('reads the roamer table as a graph of location sets', () => {
    const { sets, issues } = readRoamerLocations(rom)
    expect(issues).toEqual([])
    expect(sets.length).toBe(21)

    // Set 0 begins on route 110, which is map 25 in group 0.
    expect(sets[0].route).toBe(25)
    expect(sets[0].moves).toEqual([26, 32, 33, 49])
    // Empty slots are dropped rather than reported as map 255.
    expect(sets.every((set) => set.moves.every((move) => move !== ROAMER_SLOT_EMPTY))).toBe(true)

    // The last row is the terminator, which is why the game counts one fewer.
    expect(sets.at(-1)?.terminator).toBe(true)
    expect(sets.filter((set) => set.terminator).length).toBe(1)
  })

  it('rewrites a location set and pads the unused slots', () => {
    const planned = planRoamerSetEdit(rom, { index: 0, route: 25, moves: [26, 27] })
    expect(planned.changeSet.changedByteCount).toBe(6)

    const after = readRoamerLocations(applyChangeSet(rom, planned.changeSet)).sets
    expect(after[0].route).toBe(25)
    expect(after[0].moves).toEqual([26, 27])
    // Still exactly one terminator: the padding must not create another.
    expect(after.filter((set) => set.terminator).length).toBe(1)
  })

  it('refuses to write over the terminator row', () => {
    // Blanking it would make the game count a row of 0xFF as a destination and
    // send the roamer to map 255.
    const last = readRoamerLocations(rom).sets.at(-1)!
    expect(() => planRoamerSetEdit(rom, { index: last.index, route: 25, moves: [] })).toThrow(
      ChanceTableEditError
    )
  })

  it('refuses more destinations than a set holds', () => {
    expect(() =>
      planRoamerSetEdit(rom, { index: 0, route: 25, moves: [1, 2, 3, 4, 5, 6] })
    ).toThrow(ChanceTableEditError)
  })
})
