import { describe, expect, it } from 'vitest'
import {
  AllocationSession,
  isRefusal,
  surveyFreeSpace,
  type Allocation,
  type Span
} from '@gen3/rom-alloc'
import { GBA_ROM_BASE, RomImage, type RomOffset } from '@gen3/rom-core'
import { RomDocumentSession } from './document-sessions'
import {
  describeDifferences,
  isMoveRefusal,
  planStructureMove,
  stageMove,
  type MoveOutcome,
  type MoveVerification
} from './move-structure'

/**
 * The mover, against bytes a test wrote and therefore fully understands.
 *
 * These are the properties that do not need a cartridge: that a shared
 * structure is refused rather than moved, that an undeclared referrer stops the
 * move and names the offset, that the discriminator dismisses a coincidence and
 * keeps a script operand, and that the session's undo puts every byte back.
 * `move-structure.rom.test.ts` next door asks the same questions of real data,
 * where the interesting cases are ones nobody wrote on purpose.
 *
 * The synthetic image is mostly zeros because a zero word is not a valid GBA
 * pointer, so every referrer these tests see is one they planted.
 */
const ROM_SIZE = 0x20000
/** A twenty-byte structure shaped like a `MapEvents`: four counts, four pointers. */
const STRUCTURE: Span = { start: 0x2000, length: 20 }
/** The one field that names it, standing in for a map header's `+0x04`. */
const HEADER_FIELD = 0x104
/** Arrays the structure points at. They do not move; only the header does. */
const OBJECTS = 0x3000
const WARPS = 0x3400
const OBJECT_SIZE = 24
const WARP_SIZE = 8
/** A 64 KB run of padding at the tail, so the survey has something to offer. */
const FREE_START = 0x10000

class SyntheticImage {
  readonly bytes = new Uint8Array(ROM_SIZE)

  write(offset: RomOffset, values: readonly number[]): this {
    this.bytes.set(values, offset)
    return this
  }

  fill(offset: RomOffset, length: number, byte: number): this {
    this.bytes.fill(byte, offset, offset + length)
    return this
  }

  /** Stores a little-endian pointer, at any alignment. */
  pointerTo(offset: RomOffset, target: RomOffset): this {
    const value = (GBA_ROM_BASE + target) >>> 0
    this.bytes[offset] = value & 0xff
    this.bytes[offset + 1] = (value >>> 8) & 0xff
    this.bytes[offset + 2] = (value >>> 16) & 0xff
    this.bytes[offset + 3] = (value >>> 24) & 0xff
    return this
  }

  image(): RomImage {
    return RomImage.from(this.bytes)
  }
}

/** A ROM with one structure, one reference to it, and room to move it into. */
function buildRom(): SyntheticImage {
  const rom = new SyntheticImage()
    .write(STRUCTURE.start, [2, 1, 0, 0])
    .pointerTo(STRUCTURE.start + 4, OBJECTS)
    .pointerTo(STRUCTURE.start + 8, WARPS)
    .pointerTo(HEADER_FIELD, STRUCTURE.start)
    .fill(FREE_START, ROM_SIZE - FREE_START, 0xff)

  // Recognisable contents, so a re-read that silently resolves the wrong bytes
  // shows up as a difference rather than as two empty arrays agreeing.
  for (let index = 0; index < 2 * OBJECT_SIZE; index += 1) rom.bytes[OBJECTS + index] = index + 1
  for (let index = 0; index < WARP_SIZE; index += 1) rom.bytes[WARPS + index] = 0x40 + index

  return rom
}

const declared = [{ offset: HEADER_FIELD, describedBy: 'map 3.1 header +0x04' }]

interface DecodedStructure {
  readonly counts: readonly number[]
  readonly objects: Uint8Array
  readonly warps: Uint8Array
}

/**
 * The "ordinary decode path" for this shape.
 *
 * It resolves the structure's own pointers and reads what they address, which
 * is the part a move can break: the header travels, the arrays do not, and a
 * copy that dropped or mangled a pointer would come back with different bytes
 * here rather than merely different bytes there.
 */
function readStructure(image: RomImage, at: Span): DecodedStructure {
  const counts = [0, 1, 2, 3].map((index) => image.readU8(at.start + index))
  const objects = image.readU32LE(at.start + 4) - GBA_ROM_BASE
  const warps = image.readU32LE(at.start + 8) - GBA_ROM_BASE
  return {
    counts,
    objects: image.readBytes(objects, counts[0]! * OBJECT_SIZE),
    warps: image.readBytes(warps, counts[1]! * WARP_SIZE)
  }
}

const verification: MoveVerification<DecodedStructure> = { decode: readStructure }

function allocate(image: RomImage, size = STRUCTURE.length): Allocation {
  const session = new AllocationSession(surveyFreeSpace(image, { fillByte: 0xff }))
  const proposal = session.propose(size, 4, 'one more NPC than the array holds')
  if (isRefusal(proposal)) throw new Error('the synthetic tail should have had room')
  return proposal.allocation
}

function plan(
  rom: SyntheticImage,
  overrides: {
    declared?: typeof declared
    acknowledged?: typeof declared
    scriptOperandOffsets?: ReadonlySet<RomOffset>
    allocation?: Allocation
    verification?: MoveVerification<unknown>
  } = {}
): { outcome: MoveOutcome; image: RomImage; allocation: Allocation } {
  const image = rom.image()
  const allocation = overrides.allocation ?? allocate(image)
  const outcome = planStructureMove(
    image,
    {
      source: STRUCTURE,
      allocation,
      declared: overrides.declared ?? declared,
      acknowledged: overrides.acknowledged,
      describedBy: 'the event header of map 3.1'
    },
    (overrides.verification as MoveVerification<DecodedStructure>) ?? verification,
    { scriptOperandOffsets: overrides.scriptOperandOffsets }
  )
  return { outcome, image, allocation }
}

describe('planStructureMove', () => {
  it('copies the structure and repoints the one reference that names it', () => {
    const { outcome, image, allocation } = plan(buildRom())

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    const { changeSet, candidate, rewritten, destination } = outcome.move

    expect(destination).toEqual({ start: allocation.span.start, length: STRUCTURE.length })
    expect(changeSet.patches).toHaveLength(2)
    expect(changeSet.changedByteCount).toBe(STRUCTURE.length + 4)
    expect(rewritten).toHaveLength(1)
    expect(rewritten[0]).toMatchObject({
      offset: HEADER_FIELD,
      from: GBA_ROM_BASE + STRUCTURE.start,
      to: GBA_ROM_BASE + allocation.span.start,
      intoSpan: 0
    })

    // The candidate holds the structure twice and reads it through the new
    // address, which is the whole of what a move is.
    expect(candidate.readU32LE(HEADER_FIELD)).toBe(GBA_ROM_BASE + allocation.span.start)
    expect([...candidate.readBytes(allocation.span.start, STRUCTURE.length)]).toEqual([
      ...image.readBytes(STRUCTURE.start, STRUCTURE.length)
    ])
  })

  it('changes nothing else in the image — acceptance item 4', () => {
    // "A move is invisible" as a byte-level property: outside the copy and the
    // one repointed word, the candidate is the original. Asserted over the
    // whole image rather than trusted from `applyChangeSet`, because the claim
    // being made is about this operation and not about that function.
    const { outcome, image, allocation } = plan(buildRom())

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    const before = image.exportBytes()
    const after = outcome.move.candidate.exportBytes()

    const touched = new Set<number>()
    for (let index = 0; index < STRUCTURE.length; index += 1) {
      touched.add(allocation.span.start + index)
    }
    for (let index = 0; index < 4; index += 1) touched.add(HEADER_FIELD + index)

    const unexpected: number[] = []
    for (let offset = 0; offset < before.length; offset += 1) {
      if (before[offset] !== after[offset] && !touched.has(offset)) unexpected.push(offset)
    }

    expect(unexpected).toEqual([])
  })

  it('leaves the old span exactly where it was, because nothing reclaims it yet', () => {
    // §4.5. A freed span is released, never blanked: if this mover missed a
    // reference, the bytes it reads are still the bytes it always read.
    const { outcome, image } = plan(buildRom())

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    expect([...outcome.move.candidate.readBytes(STRUCTURE.start, STRUCTURE.length)]).toEqual([
      ...image.readBytes(STRUCTURE.start, STRUCTURE.length)
    ])
  })

  it('re-reads the moved structure and gets the same thing back', () => {
    const { outcome, image, allocation } = plan(buildRom())

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    const before = readStructure(image, STRUCTURE)
    const after = readStructure(outcome.move.candidate, {
      start: allocation.span.start,
      length: STRUCTURE.length
    })

    expect(describeDifferences(before, after)).toEqual([])
    expect([...after.objects]).toEqual([...before.objects])
  })

  it('refuses a structure two declared references point at — §4.4', () => {
    // The v1 boundary, and the reason it is drawn here. §2.3 measures 454 maps
    // behind one connections pointer: moving a shared structure changes every
    // sharer, and deciding which one the user meant is a different operation.
    const rom = buildRom().pointerTo(0x108, STRUCTURE.start)
    const { outcome } = plan(rom, {
      declared: [...declared, { offset: 0x108, describedBy: 'map 3.2 header +0x04' }]
    })

    if (!isMoveRefusal(outcome)) throw new Error('a shared structure must not be moved')
    expect(outcome.refusal.reason).toBe('shared')
    expect(outcome.refusal.detail).toContain('map 3.1 header +0x04')
    expect(outcome.refusal.detail).toContain('map 3.2 header +0x04')
  })

  it('acknowledges a second referrer instead of moving it, and leaves its word alone', () => {
    // The detach case: a structure shared by two owners, moved on behalf of
    // just one. The other owner's pointer is not a mystery the scan should
    // block on — it is named, and named specifically so it is left standing.
    const rom = buildRom().pointerTo(0x108, STRUCTURE.start)
    const { outcome, image } = plan(rom, {
      acknowledged: [{ offset: 0x108, describedBy: 'map 3.2 header +0x04' }]
    })

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    // Rewrote the one declared reference, not the acknowledged one.
    expect(outcome.move.rewritten).toHaveLength(1)
    expect(outcome.move.rewritten[0]?.offset).toBe(HEADER_FIELD)
    expect(image.readU32LE(0x108)).toBe(rom.image().readU32LE(0x108))
  })

  it('still refuses an acknowledged-but-otherwise-unexplained pointer if it is not named', () => {
    // Acknowledging one offset does not widen the dismissal to every stray
    // word — only the specific offset named is exempted.
    const rom = buildRom().pointerTo(0x108, STRUCTURE.start).pointerTo(0x900, STRUCTURE.start)
    const { outcome } = plan(rom, {
      acknowledged: [{ offset: 0x108, describedBy: 'map 3.2 header +0x04' }]
    })

    if (!isMoveRefusal(outcome)) throw new Error('the unnamed 0x900 referrer must still block')
    expect(outcome.refusal.reason).toBe('undeclared-referrer')
    expect(outcome.refusal.detail).toContain('0x900')
  })

  it('counts two descriptions of one field as one referrer', () => {
    // Sharing is about words in the ROM, not about how many names a caller has
    // for the same word. Getting this wrong would refuse every structure whose
    // reference a profile happens to describe twice.
    const { outcome } = plan(buildRom(), {
      declared: [...declared, { offset: HEADER_FIELD, describedBy: 'the same field again' }]
    })

    expect(isMoveRefusal(outcome)).toBe(false)
  })

  it('refuses when a stray aligned word points at the structure, and names it — item 5', () => {
    // Acceptance item 5. An aligned word nobody declared is a pointer the ARM
    // core really could load, so it is either a referrer nothing models or a
    // coincidence, and no evidence in the ROM tells the two apart.
    const { outcome } = plan(buildRom().pointerTo(0x900, STRUCTURE.start))

    if (!isMoveRefusal(outcome)) throw new Error('an unexplained referrer must stop the move')
    expect(outcome.refusal.reason).toBe('undeclared-referrer')
    expect(outcome.refusal.detail).toContain('0x900')
    expect(outcome.refusal.classification?.unexplained).toHaveLength(1)
  })

  it('refuses on a word pointing into the middle of the structure', () => {
    // A referrer to an interior field is invalidated by a move exactly as much
    // as one to the first byte, so being mid-structure never dismisses it.
    const { outcome } = plan(buildRom().pointerTo(0x900, STRUCTURE.start + 7))

    if (!isMoveRefusal(outcome)) throw new Error('a mid-structure referrer must stop the move')
    expect(outcome.refusal.classification?.unexplained[0]?.intoSpan).toBe(7)
  })

  it('keeps an unaligned word that a decoded script stores — item 11, first half', () => {
    // The one exception to the alignment rule, and the reason the scan is
    // unaligned at all: script operands are byte-packed and the interpreter
    // reads them itself, so a pointer inside a command is real at any offset.
    const { outcome } = plan(buildRom().pointerTo(0x903, STRUCTURE.start), {
      scriptOperandOffsets: new Set([0x903])
    })

    if (!isMoveRefusal(outcome)) throw new Error('a script-held pointer must stop the move')
    expect(outcome.refusal.reason).toBe('undeclared-referrer')
    expect(outcome.refusal.classification?.scriptOperands).toHaveLength(1)
    expect(outcome.refusal.classification?.scriptOperands[0]?.match.offset).toBe(0x903)
    expect(outcome.refusal.detail).toContain('script-operand')
  })

  it('dismisses the identical word when no script stores it — item 11, second half', () => {
    // Same bytes, same offset, no script: the ARM core cannot load a pointer
    // from an unaligned address, so this one is a byte pattern. Both directions
    // are asserted because the entire value of the filter is the distinction.
    const { outcome } = plan(buildRom().pointerTo(0x903, STRUCTURE.start))

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    expect(outcome.move.classification.dismissed).toHaveLength(1)
    expect(outcome.move.classification.dismissed[0]?.verdict).toBe('unaligned-non-operand')
  })

  it('refuses when a declared reference does not hold what it was declared to hold', () => {
    // §4.2's other direction: fewer found than declared means a profile is
    // lying, and moving on a wrong declaration is how a pointer is left
    // dangling in bytes that now mean something else.
    const rom = buildRom().pointerTo(HEADER_FIELD, 0x4000)
    const { outcome } = plan(rom)

    if (!isMoveRefusal(outcome)) throw new Error('a lying declaration must stop the move')
    expect(outcome.refusal.reason).toBe('declared-mismatch')
    expect(outcome.refusal.detail).toContain('map 3.1 header +0x04')
  })

  it('refuses when nothing declared points at the structure', () => {
    // A move with no reference to rewrite writes a copy nobody reads and leaves
    // the original in place: an operation that looks like it worked.
    const { outcome } = plan(buildRom(), { declared: [] })

    if (!isMoveRefusal(outcome)) throw new Error('an unreferenced structure must not be moved')
    // The header field still points at the structure, so the scan sees it as an
    // undeclared aligned referrer first. Either refusal is correct; what must
    // never happen is a move.
    expect(['no-known-referrer', 'undeclared-referrer']).toContain(outcome.refusal.reason)
  })

  it('refuses an allocation smaller than the structure', () => {
    const image = buildRom().image()
    const allocation = allocate(image, 8)
    const { outcome } = plan(buildRom(), { allocation })

    if (!isMoveRefusal(outcome)) throw new Error('a short allocation must stop the move')
    expect(outcome.refusal.reason).toBe('destination-too-small')
  })

  it('refuses a destination that overlaps the structure', () => {
    const { outcome } = plan(buildRom(), {
      allocation: {
        span: { start: STRUCTURE.start + 8, length: STRUCTURE.length },
        reason: 'a span that eats its own input',
        alignment: 4
      }
    })

    if (!isMoveRefusal(outcome)) throw new Error('an overlapping destination must stop the move')
    expect(outcome.refusal.reason).toBe('destination-overlaps-source')
  })

  it('refuses a destination that does not sit where it was proposed to sit', () => {
    const { outcome } = plan(buildRom(), {
      allocation: {
        span: { start: FREE_START + 0x21, length: STRUCTURE.length },
        reason: 'an allocation that lost its alignment on the way here',
        alignment: 4
      }
    })

    if (!isMoveRefusal(outcome)) throw new Error('a misaligned destination must stop the move')
    expect(outcome.refusal.reason).toBe('misaligned')
  })

  it('refuses when the ordinary reader disagrees about the moved structure', () => {
    // The step §4.6 exists for. This reader reports the offset it read from,
    // which genuinely changes under a move — so the default comparison is right
    // to object, and the caller is the only one who can say otherwise.
    const { outcome } = plan(buildRom(), {
      verification: {
        decode: (image, at) => ({ ...readStructure(image, at), recordOffset: at.start })
      }
    })

    if (!isMoveRefusal(outcome)) throw new Error('a disagreeing re-read must stop the move')
    expect(outcome.refusal.reason).toBe('verification-failed')
    expect(outcome.refusal.detail).toContain('recordOffset')
  })

  it('accepts it once the caller says which fields are allowed to move', () => {
    const { outcome } = plan(buildRom(), {
      verification: {
        decode: (image, at) => ({ ...readStructure(image, at), recordOffset: at.start }),
        differences: (intended, observed) =>
          describeDifferences(
            { ...(intended as object), recordOffset: 0 },
            { ...(observed as object), recordOffset: 0 }
          )
      }
    })

    expect(isMoveRefusal(outcome)).toBe(false)
  })
})

describe('a moved structure and the session that owns it', () => {
  function session(): { session: RomDocumentSession; original: Uint8Array } {
    const original = buildRom().bytes
    return {
      session: new RomDocumentSession('/synthetic.gba', original),
      original: original.slice()
    }
  }

  it('stages through the ordinary path, so the change is not applied yet', () => {
    const { session: document, original } = session()
    const outcome = planStructureMove(
      document.image,
      {
        source: STRUCTURE,
        allocation: allocate(document.image),
        declared,
        describedBy: 'the event header of map 3.1'
      },
      verification
    )

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    const changeSet = stageMove(document, outcome.move)

    expect(document.getChangeSet(changeSet.id)).toBe(changeSet)
    expect([...document.image.exportBytes()]).toEqual([...original])
  })

  it('restores every byte on undo, including the newly allocated span — item 7', () => {
    // Acceptance item 7, through the undo the application already has rather
    // than one invented here: `RomDocumentSession.undo` inverts the ChangeSet
    // and re-checks its preconditions on the way back, which is the behaviour a
    // user reaches through the undoLastChange channel.
    const { session: document, original } = session()
    const allocation = allocate(document.image)
    const outcome = planStructureMove(
      document.image,
      { source: STRUCTURE, allocation, declared, describedBy: 'the event header of map 3.1' },
      verification
    )

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    const changeSet = stageMove(document, outcome.move)
    document.applyChangeSet(changeSet.id)

    expect(document.image.readU32LE(HEADER_FIELD)).toBe(GBA_ROM_BASE + allocation.span.start)
    expect(document.undoDepth).toBe(1)

    document.undo()

    // Byte-identical, and the allocated span specifically: a move writes into
    // space that was padding, and an undo that restored the pointer but left
    // the copy behind would leave the ROM readable and quietly different.
    expect([...document.image.exportBytes()]).toEqual([...original])
    expect(
      document.image.readBytes(allocation.span.start, STRUCTURE.length).every((b) => b === 0xff)
    ).toBe(true)
  })

  it('redoes the move it just took back', () => {
    const { session: document } = session()
    const allocation = allocate(document.image)
    const outcome = planStructureMove(
      document.image,
      { source: STRUCTURE, allocation, declared, describedBy: 'the event header of map 3.1' },
      verification
    )

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    document.applyChangeSet(stageMove(document, outcome.move).id)
    document.undo()
    document.redo()

    expect(document.image.readU32LE(HEADER_FIELD)).toBe(GBA_ROM_BASE + allocation.span.start)
  })
})

describe('describeDifferences', () => {
  it('names the path to the first field that changed', () => {
    expect(describeDifferences({ counts: [1, 2] }, { counts: [1, 3] })).toEqual([
      'counts[1]: 2 became 3'
    ])
  })

  it('compares raw bytes by content rather than by identity', () => {
    expect(describeDifferences(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toEqual([])
    expect(describeDifferences(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toHaveLength(1)
  })

  it('reports a list that changed length rather than walking off the end', () => {
    expect(describeDifferences([1, 2], [1])).toEqual(['the structure: 2 entries became 1'])
  })
})
