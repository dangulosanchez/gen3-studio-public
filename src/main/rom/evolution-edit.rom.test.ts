import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { createDocumentSession } from './document-sessions'
import { planEvolutionEdit, readEvolutionSlots, type EvolutionTable } from './evolution-edit'

/**
 * Editing evolution slots in a real image.
 *
 * Unlike a learnset, `gEvolutionTable` never grows: every species already
 * owns exactly `slotCount` slots inline, so this is the plain in-place case —
 * no allocator, no ownership question, no consumer set.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('editing evolution slots in a clean Emerald', () => {
  let rom: RomImage
  let table: EvolutionTable
  const methodCount = EMERALD_US_TABLE_PROFILE.speciesDetails!.valueLabels.evolutionMethods.length

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const definition = EMERALD_US_TABLE_PROFILE.speciesDetails!.evolutions
    table = {
      romOffset: definition.romOffset,
      speciesStride: definition.speciesStride,
      slotStride: definition.slotStride,
      slotCount: definition.slotCount,
      speciesCount: 412
    }
  })

  it('reads Bulbasaur evolving into Ivysaur at level 16', () => {
    // Species #1, slot 1: method 4 (Level), parameter 16, target #2.
    const slots = readEvolutionSlots(rom, table, 1)
    expect(slots).toHaveLength(table.slotCount)
    expect(slots[0]).toEqual({ method: 4, parameter: 16, target: 2 })
  })

  it('rejects a slot count that does not match this species', () => {
    expect(() =>
      planEvolutionEdit(rom, {
        species: 1,
        slots: readEvolutionSlots(rom, table, 1).slice(0, -1),
        table,
        methodCount
      })
    ).toThrow(/exactly \d+ evolution slots/)
  })

  it('rejects an out-of-range method or target species', () => {
    const slots = readEvolutionSlots(rom, table, 1)
    expect(() =>
      planEvolutionEdit(rom, {
        species: 1,
        slots: slots.map((slot, index) => (index === 0 ? { ...slot, method: methodCount } : slot)),
        table,
        methodCount
      })
    ).toThrow(/method must be between/)
    expect(() =>
      planEvolutionEdit(rom, {
        species: 1,
        slots: slots.map((slot, index) => (index === 0 ? { ...slot, target: 99999 } : slot)),
        table,
        methodCount
      })
    ).toThrow(/target species must be between/)
  })

  it('writes a changed slot and reads it back through the ordinary decoder', () => {
    const before = readEvolutionSlots(rom, table, 1)
    const slots = before.map((slot, index) =>
      index === 0 ? { method: 5, parameter: 0, target: 3 } : slot
    )
    const plan = planEvolutionEdit(rom, { species: 1, slots, table, methodCount })

    expect(plan.slots[0]).toEqual({ method: 5, parameter: 0, target: 3 })
    // Every other slot on this species is untouched.
    expect(plan.slots.slice(1)).toEqual(before.slice(1))
  })

  it('touches only the 6 live bytes per changed slot, leaving padding alone', () => {
    const before = readEvolutionSlots(rom, table, 1)
    const slots = before.map((slot, index) =>
      index === 0 ? { method: 5, parameter: 0, target: 3 } : slot
    )
    const plan = planEvolutionEdit(rom, { species: 1, slots, table, methodCount })

    // One slot changed: method, parameter, and target, 2 bytes each.
    expect(plan.changeSet.changedByteCount).toBe(6)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(plan.changeSet.id)

    const rowOffset = table.romOffset + 1 * table.speciesStride
    // The two padding bytes after slot 1's target species are untouched.
    expect(session.image.readU16LE(rowOffset + 6)).toBe(rom.readU16LE(rowOffset + 6))
  })

  it('restores exactly on undo', () => {
    const before = readEvolutionSlots(rom, table, 1)
    const slots = before.map((slot, index) =>
      index === 0 ? { method: 5, parameter: 0, target: 3 } : slot
    )
    const plan = planEvolutionEdit(rom, { species: 1, slots, table, methodCount })

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const digest = (): string =>
      createHash('sha1').update(session.image.exportBytes()).digest('hex')
    const original = digest()

    session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(plan.changeSet.id)
    expect(digest()).not.toBe(original)

    session.undo()
    expect(digest()).toBe(original)
    expect(readEvolutionSlots(session.image, table, 1)).toEqual(before)
  })
})
