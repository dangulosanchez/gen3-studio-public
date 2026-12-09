import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE } from '@gen3/rom-core'
import { formatReferenceReport, referencesTo, referencesToEach } from './references'
import type { Span } from './span'
import { SyntheticRom } from './synthetic-rom.fixture'

/** A structure at a plausible address, with a header field pointing at it. */
const STRUCTURE: Span = { start: 0x2000, length: 0x20 }
const HEADER_FIELD = 0x104

function romWithOneDeclaredReference(): SyntheticRom {
  return new SyntheticRom(0x8000).pointerTo(HEADER_FIELD, STRUCTURE.start)
}

const declared = [{ offset: HEADER_FIELD, describedBy: 'map 3.1 header +0x04' }]

describe('referencesTo', () => {
  it('confirms a declared reference against the bytes rather than trusting it', () => {
    const report = referencesTo(romWithOneDeclaredReference().image(), STRUCTURE, declared)

    expect(report.declared).toEqual([
      {
        offset: HEADER_FIELD,
        describedBy: 'map 3.1 header +0x04',
        pointer: GBA_ROM_BASE + STRUCTURE.start,
        targetOffset: STRUCTURE.start,
        aligned: true
      }
    ])
    expect(report.undeclared).toEqual([])
    expect(report.mismatched).toEqual([])
    expect(report.explained).toBe(true)
  })

  it('reports a stray word equal to the structure address as undeclared', () => {
    // Acceptance §7.5, minus the move: the tool cannot tell a coincidence from
    // a referrer it does not model, so it has to surface the offset and let the
    // policy above it refuse.
    const rom = romWithOneDeclaredReference().pointerTo(0x900, STRUCTURE.start).image()

    const report = referencesTo(rom, STRUCTURE, declared)

    expect(report.declared).toHaveLength(1)
    expect(report.undeclared).toHaveLength(1)
    expect(report.undeclared[0]).toMatchObject({ offset: 0x900, aligned: true })
    expect(report.explained).toBe(false)
  })

  it('reports a stray word stored off a four-byte boundary', () => {
    const rom = romWithOneDeclaredReference().pointerTo(0x903, STRUCTURE.start).image()

    const report = referencesTo(rom, STRUCTURE, declared)

    expect(report.undeclared).toHaveLength(1)
    expect(report.undeclared[0]).toMatchObject({ offset: 0x903, aligned: false })
  })

  it('would call that ROM clean if the scan were narrowed to aligned words', () => {
    // Acceptance §7.8 in its read-only half. If this test ever passes with
    // `explained: true` at stride 1, the scan has been narrowed and the report
    // is no longer evidence of anything.
    const rom = romWithOneDeclaredReference().pointerTo(0x903, STRUCTURE.start).image()

    expect(referencesTo(rom, STRUCTURE, declared, { scan: { stride: 4 } }).explained).toBe(true)
    expect(referencesTo(rom, STRUCTURE, declared).explained).toBe(false)
  })

  it('catches a word that points into the middle of the structure', () => {
    // A referrer into an interior field is still a referrer: moving the
    // structure invalidates it exactly as much as one to its first byte.
    const rom = romWithOneDeclaredReference()
      .pointerTo(0x900, STRUCTURE.start + 0x11)
      .image()

    const report = referencesTo(rom, STRUCTURE, declared)

    expect(report.undeclared).toHaveLength(1)
    expect(report.undeclared[0]?.targetOffset).toBe(STRUCTURE.start + 0x11)
  })

  it('ignores a word that lands just past the structure', () => {
    const rom = romWithOneDeclaredReference()
      .pointerTo(0x900, STRUCTURE.start + 0x20)
      .image()

    expect(referencesTo(rom, STRUCTURE, declared).undeclared).toEqual([])
  })

  it('reports a declaration the ROM does not support', () => {
    // §4.2's other direction: fewer found than declared means a profile is
    // lying, which is as much a reason to stop as an unexplained referrer.
    const rom = new SyntheticRom(0x8000).pointerTo(HEADER_FIELD, 0x3000).image()

    const report = referencesTo(rom, STRUCTURE, declared)

    expect(report.declared).toEqual([])
    expect(report.mismatched).toHaveLength(1)
    expect(report.mismatched[0]).toMatchObject({
      offset: HEADER_FIELD,
      pointer: GBA_ROM_BASE + 0x3000
    })
    expect(report.explained).toBe(false)
  })

  it('reports a declaration that points outside the image instead of throwing', () => {
    const rom = romWithOneDeclaredReference().image()

    const report = referencesTo(rom, STRUCTURE, [
      ...declared,
      { offset: 0x7ffe, describedBy: 'a profile that has run off the end' }
    ])

    expect(report.declared).toHaveLength(1)
    expect(report.mismatched[0]?.pointer).toBeNull()
  })

  it('credits every declaration naming an offset, and leaves nothing undeclared', () => {
    const rom = romWithOneDeclaredReference().image()

    const report = referencesTo(rom, STRUCTURE, [
      ...declared,
      { offset: HEADER_FIELD, describedBy: 'the same field, declared twice' }
    ])

    expect(report.declared).toHaveLength(2)
    expect(report.undeclared).toEqual([])
  })

  it('names the offending offset in its formatted form', () => {
    const rom = romWithOneDeclaredReference().pointerTo(0x903, STRUCTURE.start).image()

    const text = formatReferenceReport(referencesTo(rom, STRUCTURE, declared))

    expect(text).toContain('0x903')
    expect(text).toContain('unaligned')
  })

  it('refuses an empty span', () => {
    expect(() =>
      referencesTo(romWithOneDeclaredReference().image(), { start: 0x2000, length: 0 }, [])
    ).toThrow(RangeError)
  })

  describe('batched', () => {
    // The batch form exists to make a whole-ROM measurement affordable, so the
    // property that matters is that it agrees with the form the tests above
    // pin down — including for spans that overlap, which the single-span form
    // never has to think about.
    const spans: Span[] = [
      { start: 0x2000, length: 0x20 },
      { start: 0x2010, length: 0x20 },
      { start: 0x2000, length: 0x20 },
      { start: 0x3000, length: 0x8 }
    ]

    function romWithScatteredReferrers(): SyntheticRom {
      return new SyntheticRom(0x8000)
        .pointerTo(HEADER_FIELD, 0x2000)
        .pointerTo(0x200, 0x2018)
        .pointerTo(0x301, 0x2024)
        .pointerTo(0x400, 0x3004)
        .pointerTo(0x500, 0x3008)
    }

    it('answers every span exactly as one pass each would', () => {
      const rom = romWithScatteredReferrers().image()
      const requests = spans.map((span) => ({ span, declared }))

      const batched = referencesToEach(rom, requests)

      expect(batched).toHaveLength(spans.length)
      for (const [index, span] of spans.entries()) {
        const alone = referencesTo(rom, span, declared)
        expect(batched[index]?.undeclared.map((match) => match.offset)).toEqual(
          alone.undeclared.map((match) => match.offset)
        )
        expect(batched[index]?.declared.length).toBe(alone.declared.length)
        expect(batched[index]?.mismatched.length).toBe(alone.mismatched.length)
      }
    })

    it('gives a duplicated span its own answer rather than merging it away', () => {
      const rom = romWithScatteredReferrers().image()

      const batched = referencesToEach(
        rom,
        spans.map((span) => ({ span, declared }))
      )

      expect(batched[0]?.undeclared).toEqual(batched[2]?.undeclared)
      expect(batched[0]?.undeclared.length).toBeGreaterThan(0)
    })

    it('refuses an empty span anywhere in the batch', () => {
      expect(() =>
        referencesToEach(romWithScatteredReferrers().image(), [
          { span: { start: 0x2000, length: 0x20 }, declared },
          { span: { start: 0x2000, length: 0 }, declared }
        ])
      ).toThrow(RangeError)
    })
  })
})
