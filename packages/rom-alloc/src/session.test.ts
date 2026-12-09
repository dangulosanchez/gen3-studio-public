import { describe, expect, it } from 'vitest'
import { surveyFreeSpace, type FreeSpaceReport } from './free-space'
import { AllocationSession, isRefusal, type Allocation } from './session'
import { spanEnd, spansIntersect } from './span'
import { SyntheticRom } from './synthetic-rom.fixture'

const FILL = 0xff
const SIZE = 0x10000

function surveyOf(rom = new SyntheticRom(SIZE).fill(0x1000, SIZE - 0x1000, FILL)): FreeSpaceReport {
  return surveyFreeSpace(rom.image(), { fillByte: FILL, margin: 16, minimumRun: 32 })
}

function allocationOf(proposal: ReturnType<AllocationSession['propose']>): Allocation {
  if (isRefusal(proposal)) throw new Error(proposal.refusal.detail)
  return proposal.allocation
}

describe('AllocationSession', () => {
  it('never hands the same byte to two proposals', () => {
    // Acceptance §7.3. Written as a soak rather than a pair, because the way
    // this fails is a splice that drops the wrong fragment on the hundredth
    // call, not the second.
    const session = new AllocationSession(surveyOf())
    const taken: Allocation[] = []

    for (let index = 0; index < 200; index += 1) {
      const proposal = session.propose(48 + (index % 7) * 16, 4, `edit ${index}`)
      if (isRefusal(proposal)) break
      taken.push(proposal.allocation)
    }

    expect(taken.length).toBeGreaterThan(100)
    expect(session.overlappingAllocations()).toEqual([])

    const ordered = [...taken].sort((left, right) => left.span.start - right.span.start)
    for (const [index, allocation] of ordered.entries()) {
      const previous = ordered[index - 1]
      if (previous) expect(allocation.span.start).toBeGreaterThanOrEqual(spanEnd(previous.span))
    }
  })

  it('only ever proposes bytes the survey offered', () => {
    const survey = surveyOf()
    const session = new AllocationSession(survey)

    for (let index = 0; index < 50; index += 1) {
      const proposal = session.propose(64, 4, `edit ${index}`)
      if (isRefusal(proposal)) break
      const { span } = proposal.allocation
      expect(
        survey.offered.some((offer) => span.start >= offer.start && spanEnd(span) <= spanEnd(offer))
      ).toBe(true)
    }
  })

  it('honours the requested alignment without losing the gap it skipped', () => {
    const survey = surveyOf()
    const before = new AllocationSession(survey).remaining

    const session = new AllocationSession(survey)
    const allocation = allocationOf(session.propose(64, 256, 'an aligned structure'))

    expect(allocation.span.start % 256).toBe(0)
    // The bytes skipped to reach alignment are still free; a session that
    // silently drops them leaks space on every proposal.
    expect(session.remaining).toBe(before - 64)
  })

  it('spends the smallest window that fits, keeping the large ones whole', () => {
    // Fragmentation is the real constraint. A clean Emerald's tail surveys as a
    // few thousand windows, only two of which can hold the largest map grid, so
    // a first-fit session would spend one of them on a 48-byte event array.
    const rom = new SyntheticRom(SIZE).fill(0x1000, 0x100, FILL).fill(0x4000, 0x4000, FILL).image()
    const survey = surveyFreeSpace(rom, { fillByte: FILL, margin: 16, minimumRun: 32 })
    const session = new AllocationSession(survey)

    const small = allocationOf(session.propose(64, 4, 'one more NPC'))

    expect(small.span.start).toBeGreaterThanOrEqual(0x1010)
    expect(small.span.start).toBeLessThan(0x1100)
    expect(allocationOf(session.propose(0x3f00, 4, 'a resized grid')).span.start).toBeGreaterThan(
      0x4000
    )
  })

  it('refuses rather than returning a span it cannot back', () => {
    const session = new AllocationSession(surveyOf())

    const proposal = session.propose(SIZE * 2, 4, 'a table nobody can fit')

    expect(isRefusal(proposal)).toBe(true)
    if (isRefusal(proposal)) {
      expect(proposal.refusal.reason).toBe('a table nobody can fit')
      expect(proposal.refusal.largestAvailable).toBeGreaterThan(0)
    }
    expect(session.allocations).toEqual([])
  })

  it('refuses a request that cannot be met at the alignment asked for', () => {
    const rom = new SyntheticRom(SIZE).fill(0x1000, 0x100, FILL).image()
    const session = new AllocationSession(
      surveyFreeSpace(rom, { fillByte: FILL, margin: 16, minimumRun: 32 })
    )

    // 0xE0 bytes are free from 0x1010, but none of it starts on a 0x1000
    // boundary.
    expect(isRefusal(session.propose(0x40, 0x1000, 'an over-aligned structure'))).toBe(true)
  })

  it('refuses a size or alignment that is not a size or an alignment', () => {
    const session = new AllocationSession(surveyOf())

    expect(() => session.propose(0, 4, 'nothing')).toThrow(RangeError)
    expect(() => session.propose(-8, 4, 'less than nothing')).toThrow(RangeError)
    expect(() => session.propose(8, 0, 'no alignment')).toThrow(RangeError)
  })

  it('leaves the survey it was given untouched', () => {
    const survey = surveyOf()
    const offeredBefore = JSON.stringify(survey.offered)
    const session = new AllocationSession(survey)

    session.propose(64, 4, 'an edit')

    expect(JSON.stringify(survey.offered)).toBe(offeredBefore)
  })

  it('honours minOffset — XSE-style #dynamic — by never proposing anything before it', () => {
    const survey = surveyOf()
    // The unfiltered survey offers space starting well before this; a
    // session built with minOffset must still refuse to use any of it.
    const floor = 0x8000
    const session = new AllocationSession(survey, { minOffset: floor })

    for (let index = 0; index < 20; index += 1) {
      const proposal = session.propose(64, 4, `edit ${index}`)
      if (isRefusal(proposal)) break
      expect(proposal.allocation.span.start).toBeGreaterThanOrEqual(floor)
    }
  })

  it('clips a span straddling minOffset rather than dropping it whole', () => {
    // The synthetic fill starts at 0x1000; a floor landing inside that run
    // should still leave everything from the floor onward offerable.
    const survey = surveyOf()
    const floor = 0x1200
    const session = new AllocationSession(survey, { minOffset: floor })

    const allocation = allocationOf(session.propose(64, 4, 'right after the floor'))
    expect(allocation.span.start).toBeGreaterThanOrEqual(floor)
    expect(allocation.span.start).toBeLessThan(floor + 64)
  })

  it('reports a smaller largestAvailable once minOffset clips into the widest window', () => {
    const rom = new SyntheticRom(SIZE).fill(0x1000, 0x100, FILL).fill(0x4000, 0x4000, FILL).image()
    const survey = surveyFreeSpace(rom, { fillByte: FILL, margin: 16, minimumRun: 32 })

    // Too big for either session to satisfy, on purpose — both refuse, and
    // it's the refusal's own largestAvailable being compared, not whether
    // the request itself succeeds.
    const unrestricted = new AllocationSession(survey).propose(SIZE, 4, 'too big for anything')
    const restricted = new AllocationSession(survey, { minOffset: 0x4100 }).propose(
      SIZE,
      4,
      'too big for anything'
    )
    if (!isRefusal(unrestricted) || !isRefusal(restricted)) {
      throw new Error('expected both proposals to refuse')
    }
    expect(restricted.refusal.largestAvailable).toBeLessThan(unrestricted.refusal.largestAvailable)
  })

  it('behaves exactly like no option at all when minOffset is 0 or omitted', () => {
    const survey = surveyOf()
    const withDefault = new AllocationSession(survey)
    const withExplicitZero = new AllocationSession(survey, { minOffset: 0 })

    expect(withExplicitZero.remaining).toBe(withDefault.remaining)
  })

  it('does not intersect anything, ever, across many random sizes', () => {
    const session = new AllocationSession(surveyOf())
    let seed = 20260810

    for (let index = 0; index < 300; index += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      const size = 4 + (seed % 512)
      const alignment = [1, 2, 4, 16][seed % 4]!
      if (isRefusal(session.propose(size, alignment, `random ${index}`))) break
    }

    const spans = session.allocations.map((allocation) => allocation.span)
    for (let i = 0; i < spans.length; i += 1) {
      for (let j = i + 1; j < spans.length; j += 1) {
        expect(spansIntersect(spans[i]!, spans[j]!)).toBe(false)
      }
    }
  })
})
