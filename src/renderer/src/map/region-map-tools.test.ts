import { describe, expect, it } from 'vitest'
import { allMatchingValueCells, connectedValueCells } from './region-map-tools'

describe('connectedValueCells', () => {
  it('fills matching neighbours without leaking through diagonals', () => {
    const cells = Uint8Array.from([1, 1, 2, 1, 2, 1, 2, 1, 1])

    expect(connectedValueCells(cells, 3, 3, 0, 0).sort((a, b) => a - b)).toEqual([0, 1, 3])
  })

  it('does not wrap across row edges', () => {
    const cells = Uint8Array.from([2, 1, 1, 2])

    expect(connectedValueCells(cells, 2, 2, 1, 0)).toEqual([1])
  })

  it('returns nothing outside the grid', () => {
    expect(connectedValueCells(Uint8Array.from([1]), 1, 1, -1, 0)).toEqual([])
  })
})

describe('allMatchingValueCells', () => {
  it('finds disconnected cells with the same value', () => {
    const cells = Uint8Array.from([3, 0, 3, 0, 3])

    expect(allMatchingValueCells(cells, 5, 1, 0, 0)).toEqual([0, 2, 4])
  })
})
