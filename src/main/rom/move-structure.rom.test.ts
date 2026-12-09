import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  AllocationSession,
  classifyUndeclared,
  isRefusal,
  referencesToEach,
  RomPointerScan,
  surveyFreeSpace,
  type Allocation,
  type DeclaredReference,
  type Span
} from '@gen3/rom-alloc'
import { GBA_ROM_BASE, GbaAddressSpace, RomImage, type RomOffset } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  MAP_EVENTS_SIZE,
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  type MapHeader
} from '@gen3/rom-maps'
import { walkScriptGraph } from '@gen3/rom-scripts'
import { decodeGen3Text, GEN3_TEXT_TERMINATOR } from '@gen3/rom-text'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'
import { RomDocumentSession } from './document-sessions'
import {
  describeDifferences,
  isMoveRefusal,
  planStructureMove,
  stageMove,
  type MoveOutcome
} from './move-structure'
import { collectMapScriptRoots, collectScriptOperandOffsets } from './script-operands'

/**
 * The mover against a real cartridge.
 *
 * The synthetic suite next door proves the rules; this one proves they survive
 * contact with data nobody wrote for the purpose. Two structures are moved: a
 * `MapEvents` header, whose one referrer is an aligned map-header field, and a
 * text block, whose one referrer is a byte-packed pointer inside a decoded
 * script command and is therefore *unaligned*. The second is the case
 * acceptance item 11 was written for, and it can only exist on a real image.
 *
 * Nothing is written to disk. Every move goes into a `RomDocumentSession`
 * built from bytes read here, and the file on disk is opened read-only.
 *
 * Opt-in via GEN3_EMERALD_ROM. The image is copyrighted and stays untracked.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

const FILL_BYTE = 0xff
/** Long enough to be a real structure, short enough for coincidences to be rare. */
const MAX_TEXT_BYTES = 200

interface MoveSubject {
  readonly span: Span
  readonly declared: readonly DeclaredReference[]
  readonly describedBy: string
}

function loadRom(path: string): RomImage {
  return RomImage.from(new Uint8Array(readFileSync(path)))
}

/** A text block's stored extent, terminator included. */
function textLength(rom: RomImage, offset: RomOffset, cap: number): number {
  for (let length = 0; length < cap; length += 1) {
    if (offset + length >= rom.size) return length
    if (rom.readU8(offset + length) === GEN3_TEXT_TERMINATOR) return length + 1
  }
  return 0
}

describe.skipIf(!romPath)('Moving a real structure in a clean Emerald', () => {
  let rom: RomImage
  let scan: RomPointerScan
  let operandOffsets: ReadonlySet<RomOffset>
  let allocations: AllocationSession
  let space: GbaAddressSpace

  /** A MapEvents header with exactly one map behind it and a clear scan. */
  let mapEvents: MoveSubject
  let mapEventsHeader: MapHeader
  /** A text block whose only referrer is an unaligned script operand. */
  let scriptText: MoveSubject

  beforeAll(() => {
    rom = loadRom(romPath as string)
    space = new GbaAddressSpace(rom.size)
    scan = RomPointerScan.of(rom)
    operandOffsets = collectScriptOperandOffsets(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE
    }).offsets

    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    allocations = new AllocationSession(
      surveyFreeSpace(rom, { fillByte: FILL_BYTE, claims, margin: 16, pointerScan: scan })
    )

    mapEvents = pickMapEvents()
    scriptText = pickScriptText()

    console.log(
      [
        '\nSubjects chosen from the image, not written into the test',
        `  MapEvents   ${describeSpan(mapEvents.span)} <- ${mapEvents.declared[0]?.describedBy}`,
        `  text block  ${describeSpan(scriptText.span)} <- ${scriptText.declared[0]?.describedBy}`,
        `              stored at 0x${scriptText.declared[0]?.offset.toString(16)}, ` +
          `${(scriptText.declared[0] as DeclaredReference).offset % 4 === 0 ? 'aligned' : 'UNALIGNED'}`,
        `  script operand offsets ${operandOffsets.size}`,
        ''
      ].join('\n')
    )
  })

  function describeSpan(span: Span): string {
    return `0x${span.start.toString(16)}+${span.length}`
  }

  /**
   * The first MapEvents structure exactly one map names and nothing else
   * addresses.
   *
   * Chosen from the image rather than hard-coded, because the point of the
   * exercise is that the mover picks its own fights: a structure that turns out
   * to be shared, or to have a residue the classifier cannot dismiss, is one
   * this version refuses, and the search is what proves such a structure exists
   * at all.
   */
  function pickMapEvents(): MoveSubject {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const byTarget = new Map<RomOffset, { declared: DeclaredReference[]; header: MapHeader }>()

    for (const map of index.maps) {
      const target = space.tryToOffset(map.header.events)
      if (target === null) continue
      const existing = byTarget.get(target)
      const declaration: DeclaredReference = {
        offset: map.headerOffset + 4,
        describedBy: `map ${mapKeyToString(map.key)} header +0x04`
      }
      if (existing) existing.declared.push(declaration)
      else byTarget.set(target, { declared: [declaration], header: map.header })
    }

    const targets = [...byTarget].filter(([, entry]) => entry.declared.length === 1)
    const reports = referencesToEach(
      rom,
      targets.map(([target, entry]) => ({
        span: { start: target, length: MAP_EVENTS_SIZE },
        declared: entry.declared
      })),
      { pointerScan: scan }
    )

    for (const [position, report] of reports.entries()) {
      const classification = classifyUndeclared(report.span, report.undeclared, {
        scriptOperandOffsets: operandOffsets
      })
      if (!classification.clear || report.mismatched.length > 0) continue
      const [, entry] = targets[position]!
      mapEventsHeader = entry.header
      return {
        span: report.span,
        declared: entry.declared,
        describedBy: `the ${entry.declared[0]?.describedBy.slice(4, -12)} event header`
      }
    }

    throw new Error('no unshared MapEvents structure in this image, which contradicts §2.3')
  }

  /**
   * The first short text block whose only referrer in the whole ROM is one
   * pointer operand inside a decoded script command.
   *
   * §2.4 measures 74.4% of script-held pointers landing off a four-byte
   * boundary. This search asks specifically for one of those, because a
   * declared reference that a 4-aligned scan could never have found is the
   * sharpest case the mover has to handle correctly.
   */
  function pickScriptText(): MoveSubject {
    const graph = walkScriptGraph(rom, collectMapScriptRoots(rom, EMERALD_US_MAP_PROFILE), {
      maxBlocks: 65536
    })

    const candidates: { span: Span; offset: RomOffset }[] = []
    const seen = new Set<RomOffset>()
    for (const resource of graph.resources) {
      if (resource.domain !== 'text' || resource.offset === null) continue
      if (seen.has(resource.offset)) continue
      seen.add(resource.offset)
      const length = textLength(rom, resource.offset, MAX_TEXT_BYTES)
      if (length < 8) continue
      candidates.push({ span: { start: resource.offset, length }, offset: resource.offset })
    }

    const reports = referencesToEach(
      rom,
      candidates.map((candidate) => ({ span: candidate.span, declared: [] })),
      { pointerScan: scan }
    )

    for (const [position, report] of reports.entries()) {
      // Exactly one word in the entire ROM addresses it, that word is stored
      // off a four-byte boundary, and a decoded script is what stores it.
      if (report.undeclared.length !== 1) continue
      const match = report.undeclared[0]!
      if (match.aligned) continue
      if (!operandOffsets.has(match.offset)) continue
      if (match.targetOffset !== report.span.start) continue

      return {
        span: candidates[position]!.span,
        declared: [
          {
            offset: match.offset,
            describedBy: `a script pointer operand at 0x${match.offset.toString(16)}`
          }
        ],
        describedBy: 'a text block a script points at'
      }
    }

    throw new Error('no singly-referenced text block behind an unaligned script operand')
  }

  function propose(size: number, reason: string): Allocation {
    const proposal = allocations.propose(size, 4, reason)
    if (isRefusal(proposal)) throw new Error(proposal.refusal.detail)
    return proposal.allocation
  }

  function moveMapEvents(
    image: RomImage,
    allocation: Allocation,
    declared = mapEvents.declared
  ): MoveOutcome {
    return planStructureMove(
      image,
      {
        source: mapEvents.span,
        allocation,
        declared,
        describedBy: mapEvents.describedBy
      },
      {
        // The ordinary decode path, pointed at whichever image and span it is
        // handed. Nothing here re-implements the reader.
        decode: (candidate, at) =>
          readMapEvents(candidate, { ...mapEventsHeader, events: GBA_ROM_BASE + at.start })
      },
      { pointerScan: RomPointerScan.of(image), scriptOperandOffsets: operandOffsets }
    )
  }

  it('moves a MapEvents header and leaves every other byte alone — item 4', () => {
    const allocation = propose(MAP_EVENTS_SIZE, 'one more NPC than the array holds')
    const outcome = moveMapEvents(rom, allocation)

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    const { candidate, rewritten, changeSet } = outcome.move

    expect(changeSet.patches).toHaveLength(2)
    expect(rewritten[0]?.to).toBe(GBA_ROM_BASE + allocation.span.start)

    const before = rom.exportBytes()
    const after = candidate.exportBytes()
    const touched = new Set<number>()
    for (const patch of changeSet.patches) {
      for (let index = 0; index < patch.after.byteLength; index += 1)
        touched.add(patch.offset + index)
    }

    let unexpected = 0
    for (let offset = 0; offset < before.length; offset += 1) {
      if (before[offset] !== after[offset] && !touched.has(offset)) unexpected += 1
    }

    expect(unexpected).toBe(0)
    expect(touched.size).toBe(MAP_EVENTS_SIZE + 4)
  })

  it('leaves all 518 maps reading exactly as they did — item 4', () => {
    // The invisibility claim, asked of the readers rather than of the bytes.
    // Every map in the game is decoded from the candidate through the ordinary
    // path and compared field by field with the same decode of the original,
    // including the one whose event header now lives in what used to be
    // padding.
    const allocation = propose(MAP_EVENTS_SIZE, 'one more NPC than the array holds')
    const outcome = moveMapEvents(rom, allocation)

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    const candidate = outcome.move.candidate

    const original = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const moved = readMapIndex(candidate, EMERALD_US_MAP_PROFILE)
    expect(moved.maps).toHaveLength(original.maps.length)
    expect(original.maps.length).toBeGreaterThan(500)

    const differences: string[] = []
    for (const [position, map] of original.maps.entries()) {
      const after = moved.maps[position]!
      const problems = describeDifferences(
        readMapEvents(rom, map.header),
        readMapEvents(candidate, after.header)
      )
      if (problems.length > 0) {
        differences.push(`map ${mapKeyToString(map.key)}: ${problems[0]}`)
      }
    }

    expect(differences).toEqual([])
  })

  it('restores the image byte for byte when the session undoes it — item 7', () => {
    // Through `RomDocumentSession.undo`, which is what the undoLastChange IPC
    // channel calls. The mover does not own an undo, and should not: inverting
    // a ChangeSet and re-checking its preconditions on the way back is already
    // the application's behaviour.
    const original = new Uint8Array(readFileSync(romPath as string))
    const document = new RomDocumentSession(romPath as string, original)
    const allocation = propose(MAP_EVENTS_SIZE, 'a map that grew an NPC and then lost it again')
    const outcome = moveMapEvents(document.image, allocation)

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
    document.applyChangeSet(stageMove(document, outcome.move).id)

    expect(document.image.readU32LE(mapEvents.declared[0]!.offset)).toBe(
      GBA_ROM_BASE + allocation.span.start
    )
    expect(document.hasUnsavedChanges).toBe(true)

    document.undo()

    const restored = document.image.exportBytes()
    let differing = 0
    for (let offset = 0; offset < original.length; offset += 1) {
      if (original[offset] !== restored[offset]) differing += 1
    }

    expect(differing).toBe(0)
    // Named separately because it is the byte range a move introduces and the
    // one an incomplete undo would leave behind.
    expect(
      document.image
        .readBytes(allocation.span.start, MAP_EVENTS_SIZE)
        .every((byte) => byte === FILL_BYTE)
    ).toBe(true)
  })

  it('refuses to move a MapEvents structure that several maps share — §4.4', () => {
    // §2.3 measures one event list behind twelve maps. Declaring all of its
    // referrers and asking for a move must produce a refusal that names them,
    // not a rewrite of twelve map headers.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const byTarget = new Map<RomOffset, DeclaredReference[]>()
    for (const map of index.maps) {
      const target = space.tryToOffset(map.header.events)
      if (target === null) continue
      byTarget.set(target, [
        ...(byTarget.get(target) ?? []),
        { offset: map.headerOffset + 4, describedBy: `map ${mapKeyToString(map.key)} header +0x04` }
      ])
    }

    const shared = [...byTarget].sort((left, right) => right[1].length - left[1].length)[0]!
    expect(shared[1].length).toBeGreaterThan(1)

    const outcome = planStructureMove(
      rom,
      {
        source: { start: shared[0], length: MAP_EVENTS_SIZE },
        allocation: propose(MAP_EVENTS_SIZE, 'an event list several maps read'),
        declared: shared[1],
        describedBy: 'an event header several maps share'
      },
      { decode: (image, at) => image.readBytes(at.start, at.length) },
      { pointerScan: scan, scriptOperandOffsets: operandOffsets }
    )

    if (!isMoveRefusal(outcome)) throw new Error('a shared event header must not be moved')
    expect(outcome.refusal.reason).toBe('shared')
    expect(outcome.refusal.detail).toContain(shared[1][0]!.describedBy)
  })

  describe('a text block behind an unaligned script pointer', () => {
    function moveText(
      declared: readonly DeclaredReference[],
      scriptOperandOffsets: ReadonlySet<RomOffset> | undefined
    ): MoveOutcome {
      return planStructureMove(
        rom,
        {
          source: scriptText.span,
          allocation: propose(scriptText.span.length, 'a string that outgrew its box'),
          declared,
          describedBy: scriptText.describedBy
        },
        { decode: (image, at) => decodeGen3Text(image.readBytes(at.start, at.length)) },
        { pointerScan: scan, scriptOperandOffsets }
      )
    }

    it('blocks when the operand is undeclared, and says so loudly — item 11', () => {
      // A pointer stored inside a decoded script command, at an offset a
      // 4-aligned scan cannot see, arriving undeclared. The verdict is
      // `script-operand`, and it blocks — not because it might be a referrer
      // but because it is one, and the caller's declared set is missing it.
      const outcome = moveText([], operandOffsets)

      if (!isMoveRefusal(outcome)) throw new Error('an undeclared script operand must block')
      expect(outcome.refusal.reason).toBe('undeclared-referrer')
      expect(outcome.refusal.classification?.scriptOperands).toHaveLength(1)
      expect(outcome.refusal.classification?.scriptOperands[0]?.match.offset).toBe(
        scriptText.declared[0]!.offset
      )
      expect(outcome.refusal.classification?.scriptOperands[0]?.match.aligned).toBe(false)
    })

    it('dismisses the identical word when no script is known to store it — item 11', () => {
      // The other direction, which is what makes the first one mean something.
      // Same image, same word, same unaligned offset: with no operand set the
      // classifier can only see an address the ARM core could not load, and it
      // dismisses it. The move then fails for having no referrer at all, which
      // is proof the dismissal happened rather than a second block.
      const outcome = moveText([], undefined)

      if (!isMoveRefusal(outcome)) throw new Error('a move with no referrer must still refuse')
      expect(outcome.refusal.reason).toBe('no-known-referrer')
      expect(outcome.refusal.classification?.dismissed).toHaveLength(1)
      expect(outcome.refusal.classification?.dismissed[0]?.verdict).toBe('unaligned-non-operand')
    })

    it('rewrites the unaligned pointer when the operand is declared', () => {
      // And the payoff: a real script-held pointer, three bytes off a word
      // boundary, rewritten in place while the text reads back identically.
      const outcome = moveText(scriptText.declared, operandOffsets)

      if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)
      const { candidate, destination, rewritten } = outcome.move

      expect(rewritten[0]?.offset).toBe(scriptText.declared[0]!.offset)
      expect(rewritten[0]!.offset % 4).not.toBe(0)
      expect(candidate.readU32LE(rewritten[0]!.offset)).toBe(GBA_ROM_BASE + destination.start)
      expect(decodeGen3Text(candidate.readBytes(destination.start, destination.length))).toBe(
        decodeGen3Text(rom.readBytes(scriptText.span.start, scriptText.span.length))
      )
      expect(
        decodeGen3Text(candidate.readBytes(destination.start, destination.length)).length
      ).toBeGreaterThan(0)
    })
  })

  it('never hands the same bytes to two moves in one session', () => {
    // Acceptance item 3 restated where it matters: two moves that shared a
    // destination would corrupt each other, and the session is the only thing
    // standing between them.
    expect(allocations.overlappingAllocations()).toEqual([])
    expect(allocations.allocations.length).toBeGreaterThan(1)
  })
})
