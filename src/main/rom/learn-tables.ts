import { ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage, RomOffset } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue, type RootTable } from '@gen3/rom-maps'
import { decodeGen3Text, encodeGen3Text, Gen3TextError } from '@gen3/rom-text'

/**
 * The three holes left in the Pokémon and battle tables.
 *
 * Species already covers level-up moves, TM/HM compatibility and tutor
 * compatibility. What it never covered:
 *
 * - **Egg moves**, the fourth way a Pokémon learns something.
 * - **Which move each TM teaches.** Compatibility says *whether* a species can
 *   learn TM26; nothing said TM26 is Earthquake.
 * - **Trainer classes** — their names, and the prize money each one pays.
 *
 * All three are fixed-extent arrays written in place, so none needs the
 * allocator. Two of them have a shape worth stating, because both are places
 * where believing the declaration would put bytes in the wrong slot.
 *
 * **Egg moves are one flat stream, not a table.** `gEggMoves` is a single
 * `u16` run in which a value above 20,000 is a species header — the species id
 * plus `EGG_MOVES_SPECIES_OFFSET` — and everything after it, until the next
 * header or the 0xFFFF terminator, is that species' egg moves. So a species
 * has no fixed slot and no fixed length, and *adding* a move to one shifts
 * every species after it. Editing a move in place is free; changing how many a
 * species has is a resize of the whole stream, and is refused here rather than
 * quietly relocating 2 KB that 165 species share.
 *
 * **`struct TrainerMoney` declares two bytes and occupies four.** `{u8 classId;
 * u8 value;}` reads as a two-byte record and the array steps four, with two
 * zero bytes between entries — 55 classes plus an 0xFF sentinel in 224 bytes.
 * Read at two, the money table appears to be half padding and every second
 * class pays nothing. The stride here is measured, like the heal-location
 * table's, not taken from the header.
 */

/** A value above this in `gEggMoves` is a species header, not a move. */
export const EGG_MOVES_SPECIES_OFFSET = 20_000
/** Ends the stream. */
export const EGG_MOVES_TERMINATOR = 0xffff

/** `gTrainerClassNames[][13]` — fixed-width, terminator-padded. */
export const TRAINER_CLASS_NAME_LENGTH = 13
/** Ends `gTrainerMoneyTable`. */
export const TRAINER_MONEY_SENTINEL = 0xff

export const EMERALD_US_EGG_MOVES: RootTable = {
  symbol: 'gEggMoves',
  baselineAddress: 0x0832add8,
  referenceSites: [0x7_03f0, 0x7_0468],
  byteLength: 2278,
  entryStride: 2,
  entryCount: 1139,
  description:
    'One flat u16 stream. A value above 20000 is a species header (species + EGG_MOVES_SPECIES_OFFSET); the values after it are that species’ egg moves, until the next header or the 0xFFFF terminator. 165 species have entries.'
}

export const EMERALD_US_TMHM_MOVES: RootTable = {
  symbol: 'sTMHMMoves',
  baselineAddress: 0x08616040,
  referenceSites: [0x1b_6d10, 0x1b_6d30],
  byteLength: 116,
  entryStride: 2,
  entryCount: 58,
  description:
    'Which move each machine teaches: 50 TMs then 8 HMs, as u16 move ids. Verified against the decompilation — HM01 is Cut (15) and HM08 is Dive (291).'
}

export const EMERALD_US_TRAINER_CLASS_NAMES: RootTable = {
  symbol: 'gTrainerClassNames',
  baselineAddress: 0x0830fcd4,
  referenceSites: [0x1_83b4, 0x6_f0ac, 0x14_f5b0, 0x19_27f0, 0x1c_b084, 0x1d_1b3c],
  byteLength: 858,
  entryStride: TRAINER_CLASS_NAME_LENGTH,
  entryCount: 66,
  description:
    '66 fixed-width class names of 13 bytes each, padded with the text terminator rather than with spaces.'
}

export const EMERALD_US_TRAINER_MONEY: RootTable = {
  symbol: 'gTrainerMoneyTable',
  baselineAddress: 0x0831aeb8,
  referenceSites: [0x4_e6a8],
  byteLength: 224,
  // Measured. `struct TrainerMoney` declares two bytes — `u8 classId, u8 value`
  // — and the array steps four. 55 classes plus the 0xFF sentinel fill 224.
  entryStride: 4,
  entryCount: 56,
  description:
    'Prize money per trainer class, as a class id and a multiplier. GetTrainerMoneyToGive scans for the class and pays 4 × level × value, so a class absent from this table pays the sentinel’s rate.'
}

// ---------------------------------------------------------------------------
// Egg moves
// ---------------------------------------------------------------------------

export interface EggMoveSet {
  readonly species: number
  /** Where the species header sits, for an operation that rewrites the run. */
  readonly headerOffset: RomOffset
  /** Where the first move sits. */
  readonly movesOffset: RomOffset
  readonly moves: readonly number[]
}

export interface EggMoveTable {
  readonly sets: readonly EggMoveSet[]
  /** Entries the stream holds, terminator included. */
  readonly length: number
  readonly issues: readonly MapIndexIssue[]
}

export function readEggMoves(rom: RomImage, root: RootTable = EMERALD_US_EGG_MOVES): EggMoveTable {
  const issues: MapIndexIssue[] = []
  const located = locateRoot(rom, root)
  issues.push(...located.issues, ...located.warnings)
  if (located.offset === null) return { sets: [], length: 0, issues }

  const capacity = root.entryCount ?? Math.floor(root.byteLength / 2)
  const sets: EggMoveSet[] = []
  let current: { species: number; headerOffset: RomOffset; moves: number[] } | null = null
  let index = 0

  const flush = (): void => {
    if (current === null) return
    sets.push({
      species: current.species,
      headerOffset: current.headerOffset,
      movesOffset: current.headerOffset + 2,
      moves: current.moves
    })
    current = null
  }

  for (; index < capacity; index += 1) {
    const offset = located.offset + index * 2
    if (offset + 2 > rom.size) {
      issues.push({ root: root.symbol, detail: 'The egg move stream runs past the ROM' })
      break
    }

    const value = rom.readU16LE(offset)
    if (value === EGG_MOVES_TERMINATOR) {
      flush()
      index += 1
      break
    }

    if (value > EGG_MOVES_SPECIES_OFFSET) {
      flush()
      current = { species: value - EGG_MOVES_SPECIES_OFFSET, headerOffset: offset, moves: [] }
      continue
    }

    if (current === null) {
      issues.push({
        root: root.symbol,
        detail: `A move at index ${index} precedes any species header`
      })
      continue
    }
    current.moves.push(value)
  }
  flush()

  return { sets, length: index, issues }
}

export class LearnTableEditError extends Error {}

export interface EggMoveEditRequest {
  readonly species: number
  /** Must be the same length as the set already has; see the module comment. */
  readonly moves: readonly number[]
}

/**
 * Rewrites one species' egg moves in place.
 *
 * Same length only. The stream is shared by every species after this one, so
 * adding a move would shift all of them — a resize of a 2 KB structure with two
 * declared referrers, which belongs to the allocator rather than here. Refusing
 * says so instead of silently truncating the neighbour.
 */
export function planEggMoveEdit(
  rom: RomImage,
  request: EggMoveEditRequest,
  root: RootTable = EMERALD_US_EGG_MOVES
): { readonly changeSet: ChangeSet; readonly before: readonly number[] } {
  const table = readEggMoves(rom, root)
  const set = table.sets.find((entry) => entry.species === request.species)
  if (!set) {
    throw new LearnTableEditError(`Species ${request.species} has no egg moves in this ROM`)
  }

  if (request.moves.length !== set.moves.length) {
    throw new LearnTableEditError(
      `Egg moves are one shared stream, so ${request.species} must keep exactly ${set.moves.length} of them. ` +
        'Adding or removing one shifts every species after it, which needs the allocator.'
    )
  }
  for (const move of request.moves) {
    if (!Number.isInteger(move) || move < 1 || move > EGG_MOVES_SPECIES_OFFSET) {
      throw new LearnTableEditError(`${move} is not a move id`)
    }
  }

  const bytes = new Uint8Array(request.moves.length * 2)
  request.moves.forEach((move, index) => {
    bytes[index * 2] = move & 0xff
    bytes[index * 2 + 1] = (move >>> 8) & 0xff
  })

  return {
    changeSet: new ChangeSetBuilder(rom, `Egg moves for species ${request.species}`)
      .patch(set.movesOffset, bytes, `gEggMoves for species ${request.species}`)
      .build(),
    before: set.moves
  }
}

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------

export interface MachineMove {
  /** 0-based. 0–49 are TM01–TM50, 50–57 are HM01–HM08. */
  readonly index: number
  readonly label: string
  readonly recordOffset: RomOffset
  readonly moveId: number
}

/** Where the HMs begin in `sTMHMMoves`. */
export const FIRST_HM_INDEX = 50

export function readMachineMoves(
  rom: RomImage,
  root: RootTable = EMERALD_US_TMHM_MOVES
): { readonly machines: readonly MachineMove[]; readonly issues: readonly MapIndexIssue[] } {
  const located = locateRoot(rom, root)
  const issues = [...located.issues, ...located.warnings]
  if (located.offset === null) return { machines: [], issues }

  const count = root.entryCount ?? Math.floor(root.byteLength / 2)
  const machines: MachineMove[] = []
  for (let index = 0; index < count; index += 1) {
    const recordOffset = located.offset + index * 2
    if (recordOffset + 2 > rom.size) break
    machines.push({
      index,
      label:
        index < FIRST_HM_INDEX
          ? `TM${String(index + 1).padStart(2, '0')}`
          : `HM${String(index - FIRST_HM_INDEX + 1).padStart(2, '0')}`,
      recordOffset,
      moveId: rom.readU16LE(recordOffset)
    })
  }
  return { machines, issues }
}

export function planMachineMoveEdit(
  rom: RomImage,
  request: { readonly index: number; readonly moveId: number },
  root: RootTable = EMERALD_US_TMHM_MOVES
): { readonly changeSet: ChangeSet; readonly before: MachineMove } {
  const { machines } = readMachineMoves(rom, root)
  const before = machines.find((entry) => entry.index === request.index)
  if (!before) throw new LearnTableEditError(`This ROM has no machine ${request.index}`)
  if (!Number.isInteger(request.moveId) || request.moveId < 0 || request.moveId > 0xffff) {
    throw new LearnTableEditError('A move id is a u16')
  }

  return {
    changeSet: new ChangeSetBuilder(rom, `${before.label} teaches move ${request.moveId}`)
      .patch(
        before.recordOffset,
        Uint8Array.of(request.moveId & 0xff, (request.moveId >>> 8) & 0xff),
        `sTMHMMoves[${request.index}]`
      )
      .build(),
    before
  }
}

// ---------------------------------------------------------------------------
// Trainer classes
// ---------------------------------------------------------------------------

export interface TrainerClass {
  readonly id: number
  readonly nameOffset: RomOffset
  readonly name: string
  /** Prize money multiplier, or null when the table does not list this class. */
  readonly money: number | null
  /** Where the money record sits, when there is one. */
  readonly moneyOffset: RomOffset | null
}

export function readTrainerClasses(
  rom: RomImage,
  nameRoot: RootTable = EMERALD_US_TRAINER_CLASS_NAMES,
  moneyRoot: RootTable = EMERALD_US_TRAINER_MONEY
): { readonly classes: readonly TrainerClass[]; readonly issues: readonly MapIndexIssue[] } {
  const names = locateRoot(rom, nameRoot)
  const money = locateRoot(rom, moneyRoot)
  const issues = [...names.issues, ...names.warnings, ...money.issues, ...money.warnings]
  if (names.offset === null) return { classes: [], issues }

  // The money table is keyed by class id and stops at its sentinel, so it is
  // read into a lookup rather than walked in step with the names.
  const rates = new Map<number, { value: number; offset: RomOffset }>()
  if (money.offset !== null) {
    const stride = moneyRoot.entryStride ?? 4
    const count = moneyRoot.entryCount ?? Math.floor(moneyRoot.byteLength / stride)
    for (let index = 0; index < count; index += 1) {
      const offset = money.offset + index * stride
      if (offset + 2 > rom.size) break
      const classId = rom.readU8(offset)
      if (classId === TRAINER_MONEY_SENTINEL) break
      rates.set(classId, { value: rom.readU8(offset + 1), offset })
    }
  }

  const stride = nameRoot.entryStride ?? TRAINER_CLASS_NAME_LENGTH
  const count = nameRoot.entryCount ?? Math.floor(nameRoot.byteLength / stride)
  const classes: TrainerClass[] = []
  for (let id = 0; id < count; id += 1) {
    const nameOffset = names.offset + id * stride
    if (nameOffset + stride > rom.size) break
    const rate = rates.get(id)
    classes.push({
      id,
      nameOffset,
      name: decodeGen3Text(rom.readBytes(nameOffset, stride)),
      money: rate?.value ?? null,
      moneyOffset: rate?.offset ?? null
    })
  }

  return { classes, issues }
}

export interface TrainerClassEditRequest {
  readonly id: number
  readonly name?: string
  readonly money?: number
}

/**
 * Renames a class, changes what it pays, or both.
 *
 * The name is a fixed-width field padded with the text terminator, so it never
 * moves and never needs an owner — `encodeGen3Text`'s `fixedLength` refuses a
 * name too long for the field rather than writing over the next class.
 *
 * Money is only offered for a class the table actually lists. `GetTrainerMoneyToGive`
 * scans for the class id and falls through to the sentinel's rate when it finds
 * none, so adding a row would change what an unlisted class pays — a growth of
 * a fixed array, not an edit.
 */
export function planTrainerClassEdit(
  rom: RomImage,
  request: TrainerClassEditRequest,
  nameRoot: RootTable = EMERALD_US_TRAINER_CLASS_NAMES,
  moneyRoot: RootTable = EMERALD_US_TRAINER_MONEY
): { readonly changeSet: ChangeSet; readonly before: TrainerClass } {
  const { classes } = readTrainerClasses(rom, nameRoot, moneyRoot)
  const before = classes.find((entry) => entry.id === request.id)
  if (!before) throw new LearnTableEditError(`This ROM has no trainer class ${request.id}`)

  const builder = new ChangeSetBuilder(rom, `Trainer class ${before.name.trim() || request.id}`)
  let changed = false

  if (request.name !== undefined && request.name !== before.name) {
    const width = nameRoot.entryStride ?? TRAINER_CLASS_NAME_LENGTH
    let encoded: Uint8Array
    try {
      encoded = encodeGen3Text(request.name, { fixedLength: width })
    } catch (error) {
      throw new LearnTableEditError(error instanceof Gen3TextError ? error.message : String(error))
    }
    builder.patch(before.nameOffset, encoded, `gTrainerClassNames[${request.id}]`)
    changed = true
  }

  if (request.money !== undefined && request.money !== before.money) {
    if (before.moneyOffset === null) {
      throw new LearnTableEditError(
        `The prize-money table does not list class ${request.id}, and adding a row would change what every unlisted class pays.`
      )
    }
    if (!Number.isInteger(request.money) || request.money < 0 || request.money > 0xff) {
      throw new LearnTableEditError('A prize-money multiplier is a single byte')
    }
    builder.patch(
      before.moneyOffset + 1,
      Uint8Array.of(request.money),
      `gTrainerMoneyTable rate for class ${request.id}`
    )
    changed = true
  }

  if (!changed) throw new LearnTableEditError('Nothing to change')
  return { changeSet: builder.build(), before }
}
