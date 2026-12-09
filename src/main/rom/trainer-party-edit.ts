import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import {
  AllocationSession,
  isRefusal,
  RomPointerScan,
  surveyFreeSpace,
  type ClaimedSpan,
  type FreeSpaceReport
} from '@gen3/rom-alloc'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import type { EntityTableDefinition, TableProfileDefinition } from '@gen3/rom-tables'

export interface TrainerPartyMemberEdit {
  readonly iv: number
  readonly level: number
  readonly speciesId: number
  readonly heldItemId: number
  readonly moveIds: readonly [number, number, number, number]
}

export interface TrainerPartyEditRecipe {
  readonly hasCustomMoves: boolean
  readonly hasHeldItems: boolean
  readonly members: readonly TrainerPartyMemberEdit[]
}

export interface TrainerPartyEditTarget {
  readonly trainerId: number
  readonly expectedPartyPointer: number
  readonly expectedPartyFlags: number
  readonly expectedPartySize: number
}

export interface TrainerPartyEditPlan {
  readonly changeSet: ChangeSet
  readonly allocation: { readonly start: number; readonly length: number }
  readonly partyPointer: number
  readonly oldPartySharedByTrainerIds: readonly number[]
}

export interface TrainerPartyEditOptions {
  readonly claims: readonly ClaimedSpan[]
  readonly survey?: FreeSpaceReport
  readonly pointerScan?: RomPointerScan
}

interface ResolvedTrainerTable {
  readonly definition: EntityTableDefinition
  readonly offset: number
  readonly stride: number
  readonly flagsOffset: number
  readonly sizeOffset: number
  readonly pointerOffset: number
}

function integerFieldOffset(definition: EntityTableDefinition, key: string): number {
  const field = definition.fields.find((entry) => entry.key === key)
  if (!field || !('offset' in field)) throw new Error(`Trainer profile field ${key} is missing.`)
  return field.offset
}

export function resolveTrainerTable(
  rom: RomImage,
  profile: TableProfileDefinition
): ResolvedTrainerTable {
  const definition = profile.tables['trainers']
  if (!definition) throw new Error('This ROM profile has no trainer table.')
  const source = definition.sources.find((entry) => entry.id === 'trainers')
  if (!source) throw new Error('This ROM profile has no gTrainers source.')
  const { resolved } = resolveTableAnchor(rom, {
    symbol: source.symbol,
    baselineAddress: (0x0800_0000 + source.romOffset) >>> 0,
    referenceSites: source.referenceSites ?? []
  })
  const offset = resolved?.offset ?? (source.referenceSites?.length ? null : source.romOffset)
  if (offset === null) throw new Error('The trainer table location is ambiguous in this ROM.')
  return {
    definition,
    offset,
    stride: source.entryStride,
    flagsOffset: integerFieldOffset(definition, 'partyFlags'),
    sizeOffset: integerFieldOffset(definition, 'partySize'),
    pointerOffset: integerFieldOffset(definition, 'partyPointer')
  }
}

function assertInteger(label: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be between ${minimum} and ${maximum}.`)
  }
}

function validateRecipe(recipe: TrainerPartyEditRecipe, profile: TableProfileDefinition): void {
  const speciesCount = profile.tables['species']?.entityCount ?? 0
  const itemCount = profile.tables['items']?.entityCount ?? 0
  const moveCount = profile.tables['moves']?.entityCount ?? 0
  if (recipe.members.length < 1 || recipe.members.length > 6) {
    throw new Error('A trainer party must contain between 1 and 6 Pokémon.')
  }
  recipe.members.forEach((member, index) => {
    const slot = `Party slot ${index + 1}`
    // Emerald scales this 0–255 trainer value into a per-stat IV of 0–31.
    // Although the source struct stores u16, higher values overflow the
    // engine's u8 fixedIV result and are not meaningful.
    assertInteger(`${slot} IV`, member.iv, 0, 255)
    assertInteger(`${slot} level`, member.level, 1, 100)
    assertInteger(`${slot} species`, member.speciesId, 1, speciesCount - 1)
    assertInteger(`${slot} held item`, member.heldItemId, 0, itemCount - 1)
    if (!recipe.hasHeldItems && member.heldItemId !== 0) {
      throw new Error(`${slot} has an item while held items are disabled.`)
    }
    if (member.moveIds.length !== 4) throw new Error(`${slot} must have exactly four move slots.`)
    member.moveIds.forEach((moveId, move) =>
      assertInteger(`${slot} move ${move + 1}`, moveId, 0, moveCount - 1)
    )
    if (!recipe.hasCustomMoves && member.moveIds.some((moveId) => moveId !== 0)) {
      throw new Error(`${slot} has custom moves while custom moves are disabled.`)
    }
  })
}

function writeU16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff
  bytes[offset + 1] = (value >>> 8) & 0xff
}

function u32(value: number): Uint8Array {
  return Uint8Array.of(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff
  )
}

export function encodeTrainerParty(recipe: TrainerPartyEditRecipe): Uint8Array {
  const stride = recipe.hasCustomMoves ? 16 : 8
  const bytes = new Uint8Array(stride * recipe.members.length)
  recipe.members.forEach((member, index) => {
    const start = index * stride
    writeU16(bytes, start, member.iv)
    bytes[start + 2] = member.level
    writeU16(bytes, start + 4, member.speciesId)
    if (recipe.hasHeldItems) writeU16(bytes, start + 6, member.heldItemId)
    if (recipe.hasCustomMoves) {
      const movesStart = start + (recipe.hasHeldItems ? 8 : 6)
      member.moveIds.forEach((moveId, move) => writeU16(bytes, movesStart + move * 2, moveId))
    }
  })
  return bytes
}

/** Allocates a new party and repoints one existing trainer row. */
export function planTrainerPartyEdit(
  rom: RomImage,
  profile: TableProfileDefinition,
  target: TrainerPartyEditTarget,
  recipe: TrainerPartyEditRecipe,
  options: TrainerPartyEditOptions
): TrainerPartyEditPlan {
  validateRecipe(recipe, profile)
  const table = resolveTrainerTable(rom, profile)
  assertInteger('Trainer ID', target.trainerId, 0, table.definition.entityCount - 1)
  const row = table.offset + target.trainerId * table.stride
  const currentFlags = rom.readU8(row + table.flagsOffset)
  const currentSize = rom.readU8(row + table.sizeOffset)
  const currentPointer = rom.readU32LE(row + table.pointerOffset)
  if (
    currentFlags !== target.expectedPartyFlags ||
    currentSize !== target.expectedPartySize ||
    currentPointer !== target.expectedPartyPointer
  ) {
    throw new Error('This trainer party changed since it was opened. Reload it before preparing.')
  }

  const details = profile.trainerDetails
  if (!details) throw new Error('This ROM profile does not describe trainer party formats.')
  const formatMask = details.partyFlags.customMovesMask | details.partyFlags.heldItemMask
  const nextFlags =
    (currentFlags & ~formatMask) |
    (recipe.hasCustomMoves ? details.partyFlags.customMovesMask : 0) |
    (recipe.hasHeldItems ? details.partyFlags.heldItemMask : 0)
  const party = encodeTrainerParty(recipe)
  const oldPartySharedByTrainerIds: number[] = []
  if (currentPointer !== 0) {
    for (let trainerId = 0; trainerId < table.definition.entityCount; trainerId += 1) {
      const otherRow = table.offset + trainerId * table.stride
      if (rom.readU32LE(otherRow + table.pointerOffset) === currentPointer) {
        oldPartySharedByTrainerIds.push(trainerId)
      }
    }
  }

  const pointerScan = options.pointerScan ?? RomPointerScan.of(rom)
  const survey =
    options.survey ?? surveyFreeSpace(rom, { claims: options.claims, fillByte: 0xff, pointerScan })
  const proposal = new AllocationSession(survey).propose(
    party.length,
    4,
    `Replacement party for trainer ${target.trainerId}`
  )
  if (isRefusal(proposal)) {
    throw new Error(
      `No verified free-space run can hold this ${party.length}-byte party. ` +
        `Largest available is ${proposal.refusal.largestAvailable} bytes.`
    )
  }
  const allocation = proposal.allocation.span
  const partyPointer = new GbaAddressSpace(rom.size).toPointer(allocation.start)
  const builder = new ChangeSetBuilder(rom, `Replace trainer ${target.trainerId} party`)
  builder.patch(allocation.start, party, 'Install forked trainer party data')
  if (nextFlags !== currentFlags) {
    builder.patch(
      row + table.flagsOffset,
      Uint8Array.of(nextFlags),
      'Select the replacement party record format'
    )
  }
  if (recipe.members.length !== currentSize) {
    builder.patch(
      row + table.sizeOffset,
      Uint8Array.of(recipe.members.length),
      'Set the replacement party size'
    )
  }
  builder.patch(
    row + table.pointerOffset,
    u32(partyPointer),
    oldPartySharedByTrainerIds.length > 1
      ? `Repoint only trainer ${target.trainerId}; preserve the party shared by ${oldPartySharedByTrainerIds.length} trainers`
      : `Point trainer ${target.trainerId} at the replacement party`
  )
  const changeSet = builder.build()
  const candidate = applyChangeSet(rom, changeSet)
  if (
    candidate.readU8(row + table.flagsOffset) !== nextFlags ||
    candidate.readU8(row + table.sizeOffset) !== recipe.members.length ||
    candidate.readU32LE(row + table.pointerOffset) !== partyPointer ||
    !candidate
      .readBytes(allocation.start, party.length)
      .every((byte, index) => byte === party[index])
  ) {
    throw new Error('Candidate verification failed while rereading the replacement trainer party.')
  }

  return {
    changeSet,
    allocation: { start: allocation.start, length: party.length },
    partyPointer,
    oldPartySharedByTrainerIds
  }
}
