import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage } from '@gen3/rom-core'

/**
 * Evolution slots: a fixed-size array, not a growable structure.
 *
 * Measured against a clean Emerald: `gEvolutionTable` gives every species
 * exactly 5 slots inline, 8 bytes apart (`method` u16, `parameter` u16,
 * `targetSpecies` u16, then 2 bytes of padding this operation never touches).
 * No pointer, no terminator, no count byte — a slot with `method === 0` is
 * simply unused. That makes this the plain in-place case: every species owns
 * its own slots exclusively, so there is no allocator, no consumer set, and
 * no ownership question to ask.
 */

export interface EvolutionSlot {
  readonly method: number
  readonly parameter: number
  readonly target: number
}

export interface EvolutionTable {
  /** `gEvolutionTable`, as a ROM offset. */
  readonly romOffset: number
  readonly speciesStride: number
  readonly slotStride: number
  readonly slotCount: number
  readonly speciesCount: number
}

function slotOffset(table: EvolutionTable, species: number, slot: number): number {
  return table.romOffset + species * table.speciesStride + slot * table.slotStride
}

export function readEvolutionSlots(
  rom: RomImage,
  table: EvolutionTable,
  species: number
): EvolutionSlot[] {
  const slots: EvolutionSlot[] = []
  for (let slot = 0; slot < table.slotCount; slot += 1) {
    const offset = slotOffset(table, species, slot)
    slots.push({
      method: rom.readU16LE(offset),
      parameter: rom.readU16LE(offset + 2),
      target: rom.readU16LE(offset + 4)
    })
  }
  return slots
}

function assertInteger(label: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be between ${minimum} and ${maximum}.`)
  }
}

export interface EvolutionEditRequest {
  readonly species: number
  readonly slots: readonly EvolutionSlot[]
  readonly table: EvolutionTable
  readonly methodCount: number
}

export interface EvolutionEditPlan {
  readonly changeSet: ChangeSet
  readonly slots: readonly EvolutionSlot[]
}

/** Validates, writes, and verifies every slot for one species in one ChangeSet. */
export function planEvolutionEdit(rom: RomImage, request: EvolutionEditRequest): EvolutionEditPlan {
  const { table } = request
  assertInteger('Species', request.species, 0, table.speciesCount - 1)
  if (request.slots.length !== table.slotCount) {
    throw new Error(`This species has exactly ${table.slotCount} evolution slots.`)
  }
  request.slots.forEach((entry, index) => {
    assertInteger(`Slot ${index + 1} method`, entry.method, 0, request.methodCount - 1)
    assertInteger(`Slot ${index + 1} parameter`, entry.parameter, 0, 0xffff)
    assertInteger(`Slot ${index + 1} target species`, entry.target, 0, table.speciesCount - 1)
  })

  const current = readEvolutionSlots(rom, table, request.species)
  const builder = new ChangeSetBuilder(rom, `Replace species ${request.species} evolutions`)
  request.slots.forEach((entry, index) => {
    const existing = current[index]!
    if (
      entry.method === existing.method &&
      entry.parameter === existing.parameter &&
      entry.target === existing.target
    ) {
      return
    }
    const offset = slotOffset(table, request.species, index)
    builder.patch(
      offset,
      Uint8Array.of(
        entry.method & 0xff,
        (entry.method >>> 8) & 0xff,
        entry.parameter & 0xff,
        (entry.parameter >>> 8) & 0xff,
        entry.target & 0xff,
        (entry.target >>> 8) & 0xff
      ),
      `Evolution slot ${index + 1}`
    )
  })

  const changeSet = builder.build()
  const candidate = applyChangeSet(rom, changeSet)
  const observed = readEvolutionSlots(candidate, table, request.species)
  observed.forEach((entry, index) => {
    const intended = request.slots[index]!
    if (
      entry.method !== intended.method ||
      entry.parameter !== intended.parameter ||
      entry.target !== intended.target
    ) {
      throw new Error(
        `Candidate verification failed while rereading evolution slot ${index + 1} for species ${request.species}.`
      )
    }
  })

  return { changeSet, slots: observed }
}
