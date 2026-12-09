import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import { createDocumentSession } from './document-sessions'
import { isPayloadRefusal, stageOwnedPayload, type OwnedPayloadOptions } from './owned-payload'
import { isMoveRefusal, stageMove } from './move-structure'
import {
  insertLearnsetEntry,
  learnsetConsumers,
  planLearnsetDetach,
  planLearnsetEdit,
  readLearnset,
  type LearnsetTable
} from './learnset-edit'

/**
 * Adding a move to a level-up learnset in a real image.
 *
 * The first thing this project grows that is not a string. It is here rather
 * than in a map because the ownership chain is one level deep — a species slot
 * names a learnset and nothing else does — so the consumer set is checkable by
 * inspection, and a wrong answer from the impact model is obvious rather than
 * subtle.
 *
 * Measured 2026-08-11: 412 species, 411 distinct learnset pointers, exactly one
 * shared by species 0 and 1. That pair is the fixture for the sharing policy.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('adding a level-up move in a clean Emerald', () => {
  let rom: RomImage
  let options: OwnedPayloadOptions
  let table: LearnsetTable
  /** A species whose learnset nothing else shares. */
  let soleOwner: number
  /** The two species that share one, from the measurement above. */
  let sharedPair: number[]

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claimed = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)

    options = {
      claimed,
      scriptOperandOffsets: collectScriptOperandOffsets(rom, {
        mapProfile: EMERALD_US_MAP_PROFILE
      }).offsets,
      pointerScan,
      survey: surveyFreeSpace(rom, { claims: claimed, fillByte: 0xff, pointerScan })
    }

    table = {
      pointersOffset: EMERALD_US_TABLE_PROFILE.speciesDetails!.levelUpMovePointersOffset,
      speciesCount: 412
    }

    const space = new GbaAddressSpace(rom.size)
    let sole: number | null = null
    let shared: number[] | null = null

    for (let species = 1; species < table.speciesCount; species += 1) {
      const pointer = rom.readU32LE(table.pointersOffset + species * 4)
      if (space.tryToOffset(pointer) === null) continue
      const consumers = learnsetConsumers(rom, table, pointer)
      if (consumers.length === 1 && sole === null) sole = species
      if (consumers.length > 1 && shared === null) shared = consumers.map((c) => Number(c.id))
      if (sole !== null && shared !== null) break
    }

    if (sole === null) throw new Error('No exclusively owned learnset found')
    soleOwner = sole
    sharedPair = shared ?? []
  })

  const currentEntries = (species: number): ReturnType<typeof readLearnset>['entries'] => {
    const space = new GbaAddressSpace(rom.size)
    const pointer = rom.readU32LE(table.pointersOffset + species * 4)
    return readLearnset(rom, space.tryToOffset(pointer)!).entries
  }

  it('finds the sharing the measurement predicted', () => {
    // If this ever changes, the fixtures below are testing something else.
    expect(sharedPair.length).toBeGreaterThan(1)
    expect(
      learnsetConsumers(rom, table, rom.readU32LE(table.pointersOffset + soleOwner * 4))
    ).toHaveLength(1)
  })

  it('grows a learnset, repoints the species slot, and reads back in order', () => {
    const entries = insertLearnsetEntry(currentEntries(soleOwner), { level: 3, move: 33 })
    const outcome = planLearnsetEdit(
      rom,
      { species: soleOwner, entries, table, policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    expect(outcome.plan.strategy).toBe('relocated')
    // The verification decoded through the species slot, not the destination.
    expect(outcome.plan.observed.entries).toHaveLength(entries.length)
    expect(outcome.plan.observed.entries.map((e) => e.level)).toEqual(
      [...entries].map((e) => e.level)
    )
    // Payload plus exactly one four-byte pointer. No metadata: the terminator
    // is the count, which is why this is the easiest structure to grow.
    expect(outcome.plan.changeSet.changedByteCount).toBe(outcome.plan.destination.length + 4)
  })

  it('keeps the new move in level order rather than appending it', () => {
    const before = currentEntries(soleOwner)
    const entries = insertLearnsetEntry(before, { level: 1, move: 33 })

    expect(entries[0]).toEqual({ level: 1, move: 33 })
    const levels = entries.map((entry) => entry.level)
    expect([...levels].sort((a, b) => a - b)).toEqual(levels)
  })

  it('shrinks in place when a move is removed', () => {
    const entries = currentEntries(soleOwner).slice(0, -1)
    const outcome = planLearnsetEdit(
      rom,
      { species: soleOwner, entries, table, policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return
    expect(outcome.plan.strategy).toBe('in-place')
  })

  it('refuses a shared learnset planned as exclusive, and names every species', () => {
    // The point of the whole impact model. Two species read these bytes; an
    // edit that believes it is exclusive is wrong about what it is changing.
    const species = sharedPair[0]
    const entries = insertLearnsetEntry(currentEntries(species), { level: 5, move: 33 })
    const outcome = planLearnsetEdit(rom, { species, entries, table, policy: 'exclusive' }, options)

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.reason).toBe('unacknowledged-consumers')
    expect(outcome.refusal.consumers.map((c) => Number(c.id)).sort((a, b) => a - b)).toEqual(
      [...sharedPair].sort((a, b) => a - b)
    )
  })

  it('proceeds on a shared learnset once the caller accepts the consequence', () => {
    const species = sharedPair[0]
    const entries = insertLearnsetEntry(currentEntries(species), { level: 5, move: 33 })
    const outcome = planLearnsetEdit(
      rom,
      { species, entries, table, policy: 'accepted-shared' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return
    expect(outcome.plan.impact.consumers.length).toBeGreaterThan(1)
  })

  it('refuses to give one sharer its own copy, because that is not built', () => {
    const species = sharedPair[0]
    const entries = insertLearnsetEntry(currentEntries(species), { level: 5, move: 33 })
    const outcome = planLearnsetEdit(rom, { species, entries, table, policy: 'detached' }, options)

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.reason).toBe('detach-not-implemented')
  })

  it('changes nothing outside the payload and the one pointer', () => {
    const entries = insertLearnsetEntry(currentEntries(soleOwner), { level: 7, move: 33 })
    const outcome = planLearnsetEdit(
      rom,
      { species: soleOwner, entries, table, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const before = session.image.exportBytes()
    stageOwnedPayload(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)
    const after = session.image.exportBytes()

    const allowed = new Set<number>()
    const { destination } = outcome.plan
    for (let i = 0; i < destination.length; i += 1) allowed.add(destination.start + i)
    const slot = table.pointersOffset + soleOwner * 4
    for (let i = 0; i < 4; i += 1) allowed.add(slot + i)

    const unexpected: number[] = []
    for (let i = 0; i < before.length; i += 1) {
      if (before[i] !== after[i] && !allowed.has(i)) unexpected.push(i)
    }
    expect(unexpected).toEqual([])
  })

  it('leaves the old learnset bytes where they were, and restores on undo', () => {
    const entries = insertLearnsetEntry(currentEntries(soleOwner), { level: 9, move: 33 })
    const outcome = planLearnsetEdit(
      rom,
      { species: soleOwner, entries, table, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const digest = (): string =>
      createHash('sha1').update(session.image.exportBytes()).digest('hex')
    const original = digest()
    const { source } = outcome.plan
    const sourceBefore = session.image.readBytes(source.start, source.length)

    stageOwnedPayload(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)

    // §4.5: released, never blanked.
    expect(session.image.readBytes(source.start, source.length)).toEqual(sourceBefore)
    expect(digest()).not.toBe(original)

    session.undo()
    expect(digest()).toBe(original)
  })

  it('detaches one sharer, leaving the other reading the original bytes at the original address', () => {
    const [detached, remaining] = sharedPair
    const beforeEntries = currentEntries(detached)
    const outcome = planLearnsetDetach(rom, { species: detached, table }, options)

    expect(isMoveRefusal(outcome)).toBe(false)
    if (isMoveRefusal(outcome)) return

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const remainingPointerBefore = session.image.readU32LE(table.pointersOffset + remaining * 4)
    const oldPointer = rom.readU32LE(table.pointersOffset + detached * 4)

    stageMove(session, outcome.move)
    session.applyChangeSet(outcome.move.changeSet.id)

    // The detached species points somewhere new, with byte-identical content.
    const newPointer = session.image.readU32LE(table.pointersOffset + detached * 4)
    expect(newPointer).not.toBe(oldPointer)
    const space = new GbaAddressSpace(session.image.size)
    expect(readLearnset(session.image, space.tryToOffset(newPointer)!).entries).toEqual(
      beforeEntries
    )

    // The species that stayed behind still points at the original bytes, unmoved.
    expect(session.image.readU32LE(table.pointersOffset + remaining * 4)).toBe(
      remainingPointerBefore
    )
    expect(readLearnset(session.image, space.tryToOffset(remainingPointerBefore)!).entries).toEqual(
      currentEntries(remaining)
    )

    // Both are now exclusive owners of their own bytes.
    expect(learnsetConsumers(session.image, table, newPointer)).toHaveLength(1)
    expect(learnsetConsumers(session.image, table, remainingPointerBefore)).toHaveLength(1)
  })

  it('leaves the shared bytes exactly as they were, and restores on undo', () => {
    const [detached] = sharedPair
    const outcome = planLearnsetDetach(rom, { species: detached, table }, options)
    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const digest = (): string =>
      createHash('sha1').update(session.image.exportBytes()).digest('hex')
    const original = digest()
    const { source } = outcome.move
    const sourceBefore = session.image.readBytes(source.start, source.length)

    stageMove(session, outcome.move)
    session.applyChangeSet(outcome.move.changeSet.id)

    expect(session.image.readBytes(source.start, source.length)).toEqual(sourceBefore)
    expect(digest()).not.toBe(original)

    session.undo()
    expect(digest()).toBe(original)
  })
})
