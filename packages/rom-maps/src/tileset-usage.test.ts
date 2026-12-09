import { describe, expect, it } from 'vitest'
import { firstRunFor, freeRuns } from './tileset-usage'

/**
 * Finding room for imported art.
 *
 * The question a caller has is not "how many slots are free" but "where is
 * there room for N in a row", so these pin the run arithmetic. Getting it wrong
 * places art over art another map is using — and the ids stay legal, so nothing
 * downstream would catch it.
 */
describe('freeRuns', () => {
  it('finds a single run in an empty space', () => {
    expect(freeRuns(new Set(), 8)).toEqual([{ start: 0, length: 8 }])
  })

  it('finds nothing when everything is taken', () => {
    expect(freeRuns(new Set([0, 1, 2]), 3)).toEqual([])
  })

  it('splits around a used slot', () => {
    expect(freeRuns(new Set([3]), 8).sort((a, b) => a.start - b.start)).toEqual([
      { start: 0, length: 3 },
      { start: 4, length: 4 }
    ])
  })

  it('closes a run that reaches the end of the space', () => {
    // An off-by-one here silently drops the last free slot, or invents one past
    // the capacity.
    expect(freeRuns(new Set([0]), 4)).toEqual([{ start: 1, length: 3 }])
  })

  it('orders runs longest first', () => {
    const runs = freeRuns(new Set([2, 6]), 12)

    expect(runs[0].length).toBeGreaterThanOrEqual(runs[1].length)
  })

  it('offsets every run by the base, for a secondary tileset', () => {
    // Secondary metatiles are addressed from 512, so a run reported at 0 would
    // send an import into the primary.
    expect(freeRuns(new Set([512]), 4, 512)).toEqual([{ start: 513, length: 3 }])
  })
})

describe('firstRunFor', () => {
  it('takes the earliest run that fits, not the largest', () => {
    // Placing art as early as possible leaves the big gap at the end intact.
    const runs = [
      { start: 100, length: 40 },
      { start: 4, length: 8 }
    ]

    expect(firstRunFor(runs, 6)).toEqual({ start: 4, length: 8 })
  })

  it('skips a run that is too short', () => {
    const runs = [
      { start: 4, length: 2 },
      { start: 20, length: 10 }
    ]

    expect(firstRunFor(runs, 6)).toEqual({ start: 20, length: 10 })
  })

  it('answers null when nothing is big enough', () => {
    expect(firstRunFor([{ start: 0, length: 3 }], 99)).toBeNull()
  })
})
