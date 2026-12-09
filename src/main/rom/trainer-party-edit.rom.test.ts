import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { RomTableReader, TrainerTableReader } from '@gen3/rom-tables'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'
import { createDocumentSession } from './document-sessions'
import { planTrainerPartyEdit, resolveTrainerTable } from './trainer-party-edit'

const romPath = process.env['GEN3_EMERALD_ROM']
const TRAINER_ID = 265

describe.skipIf(!romPath)('repointing a trainer party in clean Emerald', () => {
  let bytes: Uint8Array
  let rom: RomImage
  let target: {
    trainerId: number
    expectedPartyPointer: number
    expectedPartyFlags: number
    expectedPartySize: number
  }
  let context: {
    claims: ReturnType<typeof collectClaimedSpans>['claims']
    pointerScan: RomPointerScan
    survey: ReturnType<typeof surveyFreeSpace>
  }

  beforeAll(() => {
    bytes = new Uint8Array(readFileSync(romPath as string))
    rom = RomImage.from(bytes)
    const table = resolveTrainerTable(rom, EMERALD_US_TABLE_PROFILE)
    const row = table.offset + TRAINER_ID * table.stride
    target = {
      trainerId: TRAINER_ID,
      expectedPartyFlags: rom.readU8(row + table.flagsOffset),
      expectedPartySize: rom.readU8(row + table.sizeOffset),
      expectedPartyPointer: rom.readU32LE(row + table.pointerOffset)
    }
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    context = {
      claims,
      pointerScan,
      survey: surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
    }
  })

  const plan = (): ReturnType<typeof planTrainerPartyEdit> =>
    planTrainerPartyEdit(
      rom,
      EMERALD_US_TABLE_PROFILE,
      target,
      {
        hasCustomMoves: true,
        hasHeldItems: true,
        members: [
          { iv: 31, level: 50, speciesId: 282, heldItemId: 13, moveIds: [94, 85, 247, 0] },
          { iv: 25, level: 48, speciesId: 306, heldItemId: 0, moveIds: [231, 89, 157, 0] }
        ]
      },
      context
    )

  it('claims the original party and installs a decoded replacement elsewhere', () => {
    const originalOffset = target.expectedPartyPointer - 0x0800_0000
    expect(
      context.claims.some(
        (claim) =>
          claim.span.start <= originalOffset &&
          claim.span.start + claim.span.length > originalOffset
      )
    ).toBe(true)

    const outcome = plan()
    expect(outcome.allocation.start).not.toBe(originalOffset)
    expect(
      rom.readBytes(outcome.allocation.start, outcome.allocation.length).every((v) => v === 0xff)
    ).toBe(true)

    const session = createDocumentSession(romPath as string, bytes)
    session.stageChangeSet(outcome.changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(outcome.changeSet.id)
    const reader = new TrainerTableReader(
      session.image,
      new RomTableReader(session.image, EMERALD_US_TABLE_PROFILE.tables['trainers']!),
      EMERALD_US_TABLE_PROFILE.trainerDetails!
    )
    const entity = reader.readEntityById(`trainers:${TRAINER_ID}`)
    expect(entity.values['partySize']).toBe(2)
    expect(entity.values['party1SpeciesId']).toBe(282)
    expect(entity.values['party1HeldItemId']).toBe(13)
    expect(entity.values['party1Move1Id']).toBe(94)
  })

  it('preserves the old party and undoes the whole image byte-for-byte', () => {
    const outcome = plan()
    const session = createDocumentSession(romPath as string, bytes)
    const digest = (): string =>
      createHash('sha256').update(session.image.exportBytes()).digest('hex')
    const before = digest()
    const oldPartyOffset = target.expectedPartyPointer - 0x0800_0000
    const oldParty = session.image.readBytes(oldPartyOffset, target.expectedPartySize * 8)

    session.stageChangeSet(outcome.changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(outcome.changeSet.id)
    expect(session.image.readBytes(oldPartyOffset, oldParty.length)).toEqual(oldParty)
    expect(digest()).not.toBe(before)
    session.undo()
    expect(digest()).toBe(before)
  })
})
