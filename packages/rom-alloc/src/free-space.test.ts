import { describe, expect, it } from 'vitest'
import type { RomImage } from '@gen3/rom-core'
import {
  offeredIntersectingClaims,
  surveyFreeSpace,
  type FreeSpaceOptions,
  type FreeSpaceReport
} from './free-space'
import { spanEnd, spansIntersect, type ClaimedSpan, type Span } from './span'
import { SyntheticRom } from './synthetic-rom.fixture'

const FILL = 0xff
const SIZE = 0x10000
const INTERIOR: Span = { start: 0x1000, length: 0x1000 }
const TRAILING: Span = { start: 0x3000, length: SIZE - 0x3000 }

/**
 * Data, a free run, data, and a free run to the end of the image.
 *
 * Both shapes §2.1 says matter: an interior run with real bytes on either side,
 * and a trailing run with nothing after it.
 */
function shapedRom(): SyntheticRom {
  return new SyntheticRom(SIZE)
    .fill(INTERIOR.start, INTERIOR.length, FILL)
    .fill(TRAILING.start, TRAILING.length, FILL)
}

function survey(rom: RomImage, options: Partial<FreeSpaceOptions> = {}): FreeSpaceReport {
  return surveyFreeSpace(rom, { fillByte: FILL, margin: 16, minimumRun: 32, ...options })
}

/** Every invariant an offered span has to satisfy, checked against the bytes. */
function assertOfferedIsSound(
  rom: RomImage,
  offered: readonly Span[],
  claims: readonly ClaimedSpan[] = []
): void {
  const ordered = [...offered].sort((left, right) => left.start - right.start)

  for (const [index, span] of ordered.entries()) {
    expect(span.length).toBeGreaterThan(0)
    expect(span.start).toBeGreaterThanOrEqual(0)
    expect(spanEnd(span)).toBeLessThanOrEqual(rom.size)

    const bytes = rom.readBytes(span.start, span.length)
    expect(bytes.every((byte) => byte === FILL)).toBe(true)

    const previous = ordered[index - 1]
    if (previous) expect(span.start).toBeGreaterThanOrEqual(spanEnd(previous))

    for (const claim of claims) expect(spansIntersect(span, claim.span)).toBe(false)
  }
}

describe('surveyFreeSpace', () => {
  it('reports the raw fill runs alongside what it will actually offer', () => {
    const report = survey(shapedRom().image())

    // Signal 1 on its own, so the cost of signals 2 and 3 stays visible.
    expect(report.fillRuns).toEqual([INTERIOR, TRAILING])
    expect(report.fillBytes).toBe(INTERIOR.length + TRAILING.length)
    expect(report.offeredBytes).toBeLessThan(report.fillBytes)
  })

  it('keeps a margin of fill between an offered span and real data', () => {
    const report = survey(shapedRom().image())

    expect(report.offered).toContainEqual({ start: 0x1010, length: 0x1000 - 32 })
    assertOfferedIsSound(shapedRom().image(), report.offered)
  })

  it('does not hold back a margin at the end of the image', () => {
    // There is nothing after the last byte for a margin to protect against, and
    // trimming one anyway would shrink the only run a clean Emerald has.
    const report = survey(shapedRom().image())

    expect(report.offered).toContainEqual({ start: 0x3010, length: SIZE - 0x3010 })
  })

  it('refuses to guess the fill byte', () => {
    expect(() => surveyFreeSpace(shapedRom().image(), { fillByte: 256 })).toThrow(RangeError)
    expect(() => surveyFreeSpace(shapedRom().image(), { fillByte: -1 })).toThrow(RangeError)
  })

  describe('signal 2 — not claimed', () => {
    const claims: ClaimedSpan[] = [
      { span: { start: 0x1400, length: 0x100 }, owner: 'wild encounter table' }
    ]

    it('splits a run around a claim and says who owns it', () => {
      const report = survey(shapedRom().image(), { claims })

      expect(report.rejected).toContainEqual({
        span: claims[0]!.span,
        reason: 'claimed',
        detail: 'wild encounter table owns these bytes'
      })
      expect(offeredIntersectingClaims(report, claims)).toEqual([])
      assertOfferedIsSound(shapedRom().image(), report.offered, claims)
    })

    it('keeps the margin away from the claim as well as from the run edges', () => {
      const report = survey(shapedRom().image(), { claims })

      expect(report.offered).toContainEqual({ start: 0x1010, length: 0x13f0 - 0x1010 })
      expect(report.offered).toContainEqual({ start: 0x1510, length: 0x1ff0 - 0x1510 })
    })

    it('offers nothing at all when a claim covers the run', () => {
      const covering: ClaimedSpan[] = [{ span: INTERIOR, owner: 'a table of 0xFF terminators' }]
      const report = survey(shapedRom().image(), { claims: covering })

      expect(offeredIntersectingClaims(report, covering)).toEqual([])
      expect(report.offered.some((span) => spansIntersect(span, INTERIOR))).toBe(false)
    })
  })

  describe('signal 3 — not referenced', () => {
    it('excludes the neighbourhood of an offset some word addresses', () => {
      const rom = shapedRom().pointerTo(0x100, 0x3800).image()
      const report = survey(rom)

      expect(report.referencedOffsetsInFill).toBe(1)
      expect(report.rejected).toContainEqual({
        span: { start: 0x3800 - 16, length: 33 },
        reason: 'referenced',
        detail: 'a 32-bit word in the ROM addresses 0x3800'
      })
      expect(report.offered.some((span) => spanEnd(span) > 0x37f0 && span.start < 0x3811)).toBe(
        false
      )
      assertOfferedIsSound(rom, report.offered)
    })

    it('sees a referrer stored off a four-byte boundary', () => {
      const rom = shapedRom().pointerTo(0x101, 0x3800).image()

      expect(survey(rom).referencedOffsetsInFill).toBe(1)
    })

    it('goes blind to that referrer if the scan is ever narrowed to aligned words', () => {
      // The regression this test guards is silent: a four-aligned survey looks
      // healthier, because it offers more. It offers more because it cannot see
      // three quarters of the pointers in the image.
      const rom = shapedRom().pointerTo(0x101, 0x3800).image()

      const narrowed = survey(rom, { scan: { stride: 4 } })

      expect(narrowed.referencedOffsetsInFill).toBe(0)
      expect(narrowed.offeredBytes).toBeGreaterThan(survey(rom).offeredBytes)
    })

    it('loses only the addressed neighbourhood, not the whole run', () => {
      // The measured reason: on a clean Emerald 4,364 words land inside the
      // 1.76 MB trailing run that provably nothing uses — one coincidence per
      // 423 bytes. Vetoing a run on any hit surrenders every free byte in the
      // image, so the survey excludes neighbourhoods instead. See Q8.
      const rom = shapedRom().pointerTo(0x100, 0x8000).image()
      const report = survey(rom)

      expect(report.offeredBytes).toBeGreaterThan(TRAILING.length - 200)
      expect(report.offered.length).toBeGreaterThan(2)
    })
  })

  describe('the floor', () => {
    it('offers nothing inside a run shorter than the minimum', () => {
      // The hack in §2.1 has exactly nine free bytes at its tail. Whatever else
      // a survey does, it must not offer them.
      const rom = new SyntheticRom(SIZE).fill(SIZE - 9, 9, FILL).image()
      const report = survey(rom)

      expect(report.fillRuns).toEqual([])
      expect(report.offered).toEqual([])
    })

    it('records a surviving fragment that is too small to be worth offering', () => {
      const rom = shapedRom().pointerTo(0x100, 0x1050).image()
      const report = survey(rom)

      // 0x1010..0x1040 is clean fill, and still below a 64-byte offer floor.
      const short = survey(rom, { minimumSpan: 64 }).rejected.filter(
        (r) => r.reason === 'too-short'
      )
      expect(short.some((entry) => entry.span.start === 0x1010)).toBe(true)
      expect(report.offered).toContainEqual({ start: 0x1010, length: 0x30 })
    })

    it('starts every offered span on the requested alignment', () => {
      const rom = shapedRom().pointerTo(0x100, 0x3801).image()
      const report = survey(rom, { alignment: 16 })

      for (const span of report.offered) expect(span.start % 16).toBe(0)
      assertOfferedIsSound(rom, report.offered)
    })

    it('defaults the floor high enough to clear a solid block of pixels', () => {
      // 0xFF is palette index 15 in every nibble, so a solid-colour block of
      // 4bpp tile graphics reads as padding to signal 1 and to nothing else.
      // The longest such run in a clean Emerald is 83 bytes. This test is what
      // stops the default drifting back down towards it; the number is measured
      // in the ROM-backed suite, not here.
      const graphics: Span = { start: 0x2100, length: 83 }
      const rom = new SyntheticRom(SIZE).fill(graphics.start, graphics.length, FILL).image()

      const report = surveyFreeSpace(rom, { fillByte: FILL })

      expect(report.fillRuns).toEqual([])
      expect(report.offered).toEqual([])
    })
  })

  it('survives every signal firing at once', () => {
    const claims: ClaimedSpan[] = [
      { span: { start: 0x1400, length: 0x40 }, owner: 'map grid' },
      { span: { start: 0x3f00, length: 0x200 }, owner: 'script block' }
    ]
    const rom = shapedRom()
      .pointerTo(0x100, 0x1800)
      .pointerTo(0x105, 0x3400)
      .pointerTo(0x10a, 0x9000)
      .image()

    const report = survey(rom, { claims, alignment: 4 })

    expect(report.referencedOffsetsInFill).toBe(3)
    expect(offeredIntersectingClaims(report, claims)).toEqual([])
    assertOfferedIsSound(rom, report.offered, claims)
    for (const addressed of [0x1800, 0x3400, 0x9000]) {
      expect(
        report.offered.some((span) => spanEnd(span) > addressed && span.start <= addressed)
      ).toBe(false)
    }
  })
})
