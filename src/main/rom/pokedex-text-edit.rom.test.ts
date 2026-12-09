import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomPointerScan, surveyFreeSpace, type DeclaredReference } from '@gen3/rom-alloc'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import { createDocumentSession } from './document-sessions'
import { isTextEditRefusal, planTextReplacement, stageTextEdit } from './script-text-edit'

/**
 * The same text operation, owned by a table row instead of a script.
 *
 * This is the point of separating the owner from the operation. A Pokédex
 * description is a pointer at `+0x10` of a 32-byte entry; a message is a
 * pointer inside a script command at some byte offset that is usually not even
 * word-aligned. Nothing about growing a string should care which, and this is
 * the fixture that says so — if the two ever need different code, they will
 * also drift in how they are verified.
 *
 * Measured 2026-08-11: all 387 entries name a distinct description. Sharing is
 * not a risk here, which is exactly why it is the right second owner to try —
 * the operation is exercised without the sharing policy also being on trial.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

/** `struct PokedexEntry.description`, per the species reader. */
const DESCRIPTION_FIELD = 0x10

describe.skipIf(!romPath)('rewriting a Pokedex description in a clean Emerald', () => {
  let rom: RomImage
  let options: {
    claimed: ReturnType<typeof collectClaimedSpans>['claims']
    scriptOperandOffsets: ReadonlySet<number>
    pointerScan: RomPointerScan
    survey: ReturnType<typeof surveyFreeSpace>
  }
  let entryOffset: number
  let descriptionPointer: number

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

    const dex = EMERALD_US_TABLE_PROFILE.speciesDetails!.pokedex
    const space = new GbaAddressSpace(rom.size)

    // Bulbasaur is national dex 1; entry 0 is the "?????" placeholder.
    entryOffset = dex.romOffset + 1 * dex.entryStride
    descriptionPointer = rom.readU32LE(entryOffset + DESCRIPTION_FIELD)
    expect(space.tryToOffset(descriptionPointer)).not.toBeNull()
  })

  const owner = (): DeclaredReference => ({
    offset: entryOffset + DESCRIPTION_FIELD,
    describedBy: 'Pokedex entry 1 description'
  })

  const plan = (text: string): ReturnType<typeof planTextReplacement> =>
    planTextReplacement(
      rom,
      {
        textPointer: descriptionPointer,
        owners: [owner()],
        text,
        describedBy: 'this description'
      },
      options
    )

  it('writes a shorter description over the old one', () => {
    const outcome = plan('A small seed POKéMON.')
    expect(isTextEditRefusal(outcome)).toBe(false)
    if (isTextEditRefusal(outcome)) return

    expect(outcome.plan.strategy).toBe('in-place')
    expect(outcome.plan.decoded).toBe('A small seed POKéMON.')
  })

  it('relocates a longer one and repoints the table row', () => {
    const long =
      'A considerably longer Pokedex description than the one this entry started with, long enough that it cannot possibly fit in the space the original occupied.'
    const outcome = plan(long)
    expect(isTextEditRefusal(outcome)).toBe(false)
    if (isTextEditRefusal(outcome)) return

    expect(outcome.plan.strategy).toBe('relocated')
    expect(outcome.plan.decoded).toBe(long)
    expect(outcome.plan.changeSet.changedByteCount).toBe(outcome.plan.destination.length + 4)
  })

  it('proves the result by following the table row, not the destination', () => {
    // The verification reads the pointer out of the entry, resolves it, and
    // decodes there. A plan that wrote the right bytes but repointed the wrong
    // field would satisfy a destination-first check and fail this one.
    const outcome = plan('A different description entirely, longer than before so that it moves.')
    if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    stageTextEdit(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)

    const space = new GbaAddressSpace(session.image.size)
    const stored = session.image.readU32LE(entryOffset + DESCRIPTION_FIELD)
    expect(space.tryToOffset(stored)).toBe(outcome.plan.destination.start)
  })

  it('leaves the original description bytes where they were, when it relocates', () => {
    const outcome = plan(
      'A description long enough that it cannot possibly be written over the one already there, ' +
        'which forces the allocator to find it somewhere else and repoint the entry at it.'
    )
    if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)
    // Asserted, so this cannot quietly become an in-place test again — where
    // overwriting the source is the correct behaviour, not a violation.
    expect(outcome.plan.strategy).toBe('relocated')

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const { source } = outcome.plan
    const before = session.image.readBytes(source.start, source.length)

    stageTextEdit(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)

    expect(session.image.readBytes(source.start, source.length)).toEqual(before)
  })

  it('restores the image byte for byte on undo', () => {
    const outcome = plan(
      'Yet another description, once again far too long to stay where it was, so that undo has ' +
        'both a new payload and a repointed table row to take back.'
    )
    if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    // Digests, not arrays: asserting equality on sixteen megabytes makes the
    // runner build a diff of it and run the heap out before it can report.
    const digest = (): string =>
      createHash('sha1').update(session.image.exportBytes()).digest('hex')
    const original = digest()

    stageTextEdit(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)
    expect(digest()).not.toBe(original)

    session.undo()
    expect(digest()).toBe(original)
  })

  it('refuses when the owner does not hold the pointer it was declared to hold', () => {
    // §4.2 in miniature: a declared reference that is wrong means a profile is
    // lying, and moving on it is how a pointer is left dangling.
    const outcome = planTextReplacement(
      rom,
      {
        textPointer: descriptionPointer,
        owners: [{ offset: entryOffset, describedBy: 'the category name, not the description' }],
        text: 'anything',
        describedBy: 'this description'
      },
      options
    )

    expect(isTextEditRefusal(outcome)).toBe(true)
    if (!isTextEditRefusal(outcome)) return
    // `declared-mismatch`, not `no-known-referrer`: the operation can tell the
    // difference between "nobody points here" and "you told me this field
    // points here and it does not", and the second is the more useful answer.
    expect(outcome.refusal.reason).toBe('declared-mismatch')
  })
})
