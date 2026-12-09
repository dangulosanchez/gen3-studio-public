import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { GBA_NULL_POINTER, GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { isPointerDomain, OPERAND_WIDTHS, walkScriptGraph } from '@gen3/rom-scripts'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import { createDocumentSession } from './document-sessions'
import {
  decodesAsText,
  isTextEditRefusal,
  planScriptTextEdit,
  stageTextEdit
} from './script-text-edit'

/**
 * Rewriting dialogue in a real image.
 *
 * The first operation here that can make data grow, so it is checked the way
 * the mover was: not only that its own tests pass, but that the whole image
 * outside the bytes it claims to touch is untouched, and that undo puts every
 * one of them back.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('rewriting a line of dialogue in a clean Emerald', () => {
  let rom: RomImage
  let claimed: ReturnType<typeof collectClaimedSpans>['claims']
  let operands: ReadonlySet<number>
  // One scan and one survey for the whole suite. Both are whole-image work and
  // rebuilding them per plan exhausts the heap — which is exactly why
  // TextEditOptions lets them be shared.
  let pointerScan: RomPointerScan
  let survey: ReturnType<typeof surveyFreeSpace>
  let subject: { script: number; text: number }

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    claimed = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    operands = collectScriptOperandOffsets(rom, { mapProfile: EMERALD_US_MAP_PROFILE }).offsets
    pointerScan = RomPointerScan.of(rom)
    survey = surveyFreeSpace(rom, { claims: claimed, fillByte: 0xff, pointerScan })

    const space = new GbaAddressSpace(rom.size)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    let found: { script: number; text: number } | null = null

    outer: for (const map of index.maps) {
      for (const object of readMapEvents(rom, map.header).objects) {
        if (object.script === GBA_NULL_POINTER) continue
        if (space.tryToOffset(object.script) === null) continue

        const graph = walkScriptGraph(rom, [
          { pointer: object.script, source: { kind: 'object-event' } }
        ])
        const pointers = new Set<number>()
        for (const block of graph.blocks.values()) {
          for (const command of block.commands) {
            for (const operand of command.operands) {
              if (
                OPERAND_WIDTHS[operand.storage] === 4 &&
                isPointerDomain(operand.domain) &&
                space.tryToOffset(operand.value) !== null
              ) {
                pointers.add(operand.value)
              }
            }
          }
        }
        if (pointers.size === 1) {
          found = { script: object.script, text: [...pointers][0] }
          break outer
        }
      }
    }

    if (found === null) throw new Error('No single-text NPC script found')
    subject = found
  })

  const plan = (text: string): ReturnType<typeof planScriptTextEdit> =>
    planScriptTextEdit(
      rom,
      { scriptPointer: subject.script, textPointer: subject.text, text, describedBy: 'this line' },
      { claimed, scriptOperandOffsets: operands, pointerScan, survey }
    )

  it('writes a shorter line over the old one without allocating', () => {
    const outcome = plan('Hi.')
    expect(isTextEditRefusal(outcome)).toBe(false)
    if (isTextEditRefusal(outcome)) return

    expect(outcome.plan.strategy).toBe('in-place')
    expect(outcome.plan.decoded).toBe('Hi.')
    // Only the new string and its terminator. Nothing is repointed.
    expect(outcome.plan.changeSet.patches).toHaveLength(1)
  })

  it('relocates a longer line and repoints the script at it', () => {
    const long =
      'A considerably longer line than the one that used to be here, long enough that it cannot possibly fit.'
    const outcome = plan(long)
    expect(isTextEditRefusal(outcome)).toBe(false)
    if (isTextEditRefusal(outcome)) return

    expect(outcome.plan.strategy).toBe('relocated')
    expect(outcome.plan.decoded).toBe(long)
    // The text, plus exactly one four-byte pointer.
    expect(outcome.plan.changeSet.changedByteCount).toBe(outcome.plan.destination.length + 4)
  })

  it('changes nothing outside the new text and the one pointer', () => {
    const long =
      'A considerably longer line than the one that used to be here, long enough that it cannot possibly fit.'
    const outcome = plan(long)
    if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const before = session.image.exportBytes()
    stageTextEdit(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)
    const after = session.image.exportBytes()

    const allowed = new Set<number>()
    const { destination } = outcome.plan
    for (let index = 0; index < destination.length; index += 1)
      allowed.add(destination.start + index)
    const pointerPatch = outcome.plan.changeSet.patches.find(
      (patch) => patch.offset !== destination.start
    )!
    for (let index = 0; index < 4; index += 1) allowed.add(pointerPatch.offset + index)

    const unexpected: number[] = []
    for (let index = 0; index < before.length; index += 1) {
      if (before[index] !== after[index] && !allowed.has(index)) unexpected.push(index)
    }
    expect(unexpected).toEqual([])
  })

  it('leaves the old text exactly where it was', () => {
    // §4.5: a released span is never blanked, so a reference this tool failed
    // to find still reads what it always read.
    const long =
      'A considerably longer line than the one that used to be here, long enough that it cannot possibly fit.'
    const outcome = plan(long)
    if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const { source } = outcome.plan
    const before = session.image.readBytes(source.start, source.length)
    stageTextEdit(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)

    expect(session.image.readBytes(source.start, source.length)).toEqual(before)
  })

  it('restores the image byte for byte when the session undoes it', () => {
    const outcome = plan(
      'A line long enough to need somewhere else to live entirely, unlike the original.'
    )
    if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    // Digests, not arrays. Asserting equality on sixteen megabytes makes the
    // runner build a diff of it, which runs the heap out before it can report.
    const digest = (): string =>
      createHash('sha1').update(session.image.exportBytes()).digest('hex')

    const original = digest()

    stageTextEdit(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)
    expect(digest()).not.toBe(original)

    session.undo()
    expect(digest()).toBe(original)
  })

  it('the [.] ellipsis shorthand verifies against a real write, not just the literal typed text', () => {
    // decodeGen3Text(encodeGen3Text('[.]')) is '…', not '[.]' — this would
    // throw "Candidate verification failed" if the check ever regressed to
    // comparing the raw typed request text again.
    const outcome = plan('Hmmm[.] Really?')
    expect(isTextEditRefusal(outcome)).toBe(false)
    if (isTextEditRefusal(outcome)) return
    expect(outcome.plan.decoded).toBe('Hmmm… Really?')
  })

  it('refuses text the Gen III character set cannot hold', () => {
    const outcome = plan('日本語')
    expect(isTextEditRefusal(outcome)).toBe(true)
    if (!isTextEditRefusal(outcome)) return
    expect(outcome.refusal.reason).toBe('unencodable')
  })

  it('refuses a pointer that does not address this ROM', () => {
    const outcome = planScriptTextEdit(
      rom,
      { scriptPointer: subject.script, textPointer: 0x1, text: 'x', describedBy: 'this line' },
      { claimed, scriptOperandOffsets: operands, pointerScan, survey }
    )
    expect(isTextEditRefusal(outcome)).toBe(true)
  })

  it('decodesAsText accepts a real message pointer found in the corpus', () => {
    expect(decodesAsText(rom, subject.text)).toBe(true)
  })

  it('decodesAsText rejects a pointer that does not address this ROM', () => {
    expect(decodesAsText(rom, 0x1)).toBe(false)
  })
})
