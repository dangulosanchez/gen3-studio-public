import { describe, expect, it } from 'vitest'
import type { TilesetCapacity } from '@gen3/contracts'
import { freeTotal, isMetatileSpare, isTileSpare } from './tileset-capacity'

/**
 * The re-basing between the pair's shared id space and one tileset's own.
 *
 * Worth its own test because it is the single asymmetry of this format that
 * everything else trips over: metatile ids are shared across the pair, and a
 * secondary's measurements are indexed from its own zero.
 */

/** A capacity with only the fields these two functions read. */
function capacity(patch: Partial<TilesetCapacity>): TilesetCapacity {
  return {
    tilesetAddress: 0,
    mapsUsing: 1,
    metatileCount: 512,
    metatileBase: 0,
    tileCount: 512,
    isCompressed: false,
    freeTileRuns: [],
    freeMetatileRuns: [],
    freePaletteBanks: [],
    ...patch
  }
}

describe('isMetatileSpare', () => {
  it('finds an id inside a free run', () => {
    const measured = capacity({ freeMetatileRuns: [{ start: 100, length: 20 }] })

    expect(isMetatileSpare(measured, 100)).toBe(true)
    expect(isMetatileSpare(measured, 119)).toBe(true)
  })

  it('excludes the slot just past the end of a run', () => {
    const measured = capacity({ freeMetatileRuns: [{ start: 100, length: 20 }] })

    expect(isMetatileSpare(measured, 120)).toBe(false)
    expect(isMetatileSpare(measured, 99)).toBe(false)
  })

  it('rebases into a secondary tileset before answering', () => {
    // Emerald's secondary metatiles start at 512 in the shared space and at 0 in
    // their own. Free run 3 is global id 515, and asking about global 3 is
    // asking about a primary block this measurement says nothing about.
    const measured = capacity({
      metatileBase: 512,
      metatileCount: 512,
      freeMetatileRuns: [{ start: 3, length: 1 }]
    })

    expect(isMetatileSpare(measured, 515)).toBe(true)
    expect(isMetatileSpare(measured, 3)).toBeNull()
  })

  it('is null rather than false for the other half of the pair', () => {
    // The distinction matters: "not measured here" must never be shown as
    // "in use", because the whole point of the answer is deciding whether a
    // block is safe to overwrite.
    const measured = capacity({ metatileBase: 0, metatileCount: 512 })

    expect(isMetatileSpare(measured, 600)).toBeNull()
    expect(isMetatileSpare(measured, -1)).toBeNull()
  })

  it('is false everywhere when nothing is free', () => {
    const measured = capacity({ freeMetatileRuns: [] })

    expect(isMetatileSpare(measured, 0)).toBe(false)
  })
})

describe('freeTotal', () => {
  it('adds the runs up', () => {
    expect(freeTotal([{ length: 4 }, { length: 6 }])).toBe(10)
  })

  it('is zero for a full tileset', () => {
    expect(freeTotal([])).toBe(0)
  })
})

describe('isTileSpare', () => {
  it('uses the absolute tile ids reported for either half of the pair', () => {
    const measured = capacity({ freeTileRuns: [{ start: 640, length: 3 }] })
    expect(isTileSpare(measured, 639)).toBe(false)
    expect(isTileSpare(measured, 640)).toBe(true)
    expect(isTileSpare(measured, 642)).toBe(true)
    expect(isTileSpare(measured, 643)).toBe(false)
  })
})
