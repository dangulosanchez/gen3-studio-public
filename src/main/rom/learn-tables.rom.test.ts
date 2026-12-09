import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_TRAINER_MONEY,
  FIRST_HM_INDEX,
  LearnTableEditError,
  planEggMoveEdit,
  planMachineMoveEdit,
  planTrainerClassEdit,
  readEggMoves,
  readMachineMoves,
  readTrainerClasses
} from './learn-tables'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The three tables Species and Trainers never covered.
 *
 * Every constant below came out of the reference build — `include/constants/
 * moves.h`, `trainers.h`, and `src/data/pokemon/egg_moves.h` — so a drift in
 * any address, stride or encoding shows up as a named value that stopped
 * matching rather than as a count that moved.
 */
describe.skipIf(!romPath)('learn tables', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('reads which move each machine teaches', () => {
    const { machines, issues } = readMachineMoves(rom)
    expect(issues).toEqual([])
    expect(machines.length).toBe(58)

    // The HMs are the check that matters: eight moves everyone knows by name.
    const hms = machines.slice(FIRST_HM_INDEX).map((entry) => entry.moveId)
    // Cut, Fly, Surf, Strength, Flash, Rock Smash, Waterfall, Dive.
    expect(hms).toEqual([15, 19, 57, 70, 148, 249, 127, 291])
    expect(machines[FIRST_HM_INDEX].label).toBe('HM01')
    expect(machines[0].label).toBe('TM01')
  })

  it('rewrites one machine without touching its neighbours', () => {
    const before = readMachineMoves(rom).machines
    const planned = planMachineMoveEdit(rom, { index: 0, moveId: 15 })
    expect(planned.changeSet.changedByteCount).toBe(2)

    const after = readMachineMoves(applyChangeSet(rom, planned.changeSet)).machines
    expect(after[0].moveId).toBe(15)
    expect(after[1].moveId).toBe(before[1].moveId)
  })

  it('walks the egg move stream into one set per species', () => {
    const table = readEggMoves(rom)
    expect(table.issues).toEqual([])
    // 165 species have egg moves in a clean Emerald.
    expect(table.sets.length).toBe(165)
    // The stream opens with Bulbasaur.
    expect(table.sets[0].species).toBe(1)
    expect(table.sets[0].moves.length).toBeGreaterThan(0)
    // Nothing in a set may look like a header, or the walk lost its place.
    expect(table.sets.every((set) => set.moves.every((move) => move < 20_000))).toBe(true)
  })

  it('rewrites a species’ egg moves in place', () => {
    const before = readEggMoves(rom)
    const target = before.sets[0]
    const moves = [...target.moves]
    moves[0] = 33

    const planned = planEggMoveEdit(rom, { species: target.species, moves })
    const after = readEggMoves(applyChangeSet(rom, planned.changeSet))
    expect(after.sets[0].moves[0]).toBe(33)
    // The neighbour is the proof nothing shifted.
    expect(after.sets[1]).toEqual(before.sets[1])
  })

  it('refuses to change how many egg moves a species has', () => {
    // One shared stream: adding a move shifts all 164 species after it.
    const target = readEggMoves(rom).sets[0]
    expect(() =>
      planEggMoveEdit(rom, { species: target.species, moves: [...target.moves, 33] })
    ).toThrow(LearnTableEditError)
  })

  it('reads trainer class names and what each one pays', () => {
    const { classes, issues } = readTrainerClasses(rom)
    expect(issues).toEqual([])
    expect(classes.length).toBe(66)

    // TRAINER_CLASS_TEAM_AQUA is 0x3 and pays 5; AQUA_ADMIN is 0xb and pays 10.
    expect(classes[0x3].money).toBe(5)
    expect(classes[0xb].money).toBe(10)
    expect(classes[0xb].name.trim().length).toBeGreaterThan(0)

    // Not every class is in the money table, and that is a real distinction:
    // GetTrainerMoneyToGive falls through to the sentinel for those.
    expect(classes.some((entry) => entry.money === null)).toBe(true)
  })

  it('steps the money table four bytes, not the two its struct declares', () => {
    // Read at two, every second class appears to pay nothing.
    expect(EMERALD_US_TRAINER_MONEY.entryStride).toBe(4)
    const { classes } = readTrainerClasses(rom)
    const paid = classes.filter((entry) => entry.money !== null && entry.money > 0)
    expect(paid.length).toBeGreaterThan(40)
  })

  it('renames a class into its fixed-width field', () => {
    const planned = planTrainerClassEdit(rom, { id: 0xb, name: 'RIVAL' })
    const after = readTrainerClasses(applyChangeSet(rom, planned.changeSet)).classes
    expect(after[0xb].name.replace(/\0/gu, '').trim()).toBe('RIVAL')
    // Padded with the terminator, so the next class is untouched.
    expect(after[0xc].name).toBe(readTrainerClasses(rom).classes[0xc].name)
  })

  it('refuses a name too long for the field rather than writing over the next class', () => {
    expect(() =>
      planTrainerClassEdit(rom, { id: 0xb, name: 'AN EXTREMELY LONG CLASS NAME' })
    ).toThrow(LearnTableEditError)
  })

  it('changes what a class pays', () => {
    const planned = planTrainerClassEdit(rom, { id: 0xb, money: 99 })
    expect(planned.changeSet.changedByteCount).toBe(1)
    const after = readTrainerClasses(applyChangeSet(rom, planned.changeSet)).classes
    expect(after[0xb].money).toBe(99)
    expect(after[0x3].money).toBe(5)
  })

  it('refuses money for a class the table does not list', () => {
    const unlisted = readTrainerClasses(rom).classes.find((entry) => entry.money === null)!
    expect(() => planTrainerClassEdit(rom, { id: unlisted.id, money: 10 })).toThrow(
      LearnTableEditError
    )
  })
})
