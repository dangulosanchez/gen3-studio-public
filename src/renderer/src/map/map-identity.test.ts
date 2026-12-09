import { describe, expect, it } from 'vitest'
import type { MapSummary } from '@gen3/contracts'
import { blockedTitle, moveTitle, paintTitle, placeTitle } from './map-identity'

const route = { group: 0, number: 18, regionName: 'Route 103' } as MapSummary
const unnamed = { group: 3, number: 4, regionName: '' } as MapSummary

describe('history titles', () => {
  it('names a paint by squares and map', () => {
    expect(paintTitle(route, 34, null, false)).toBe('Painted 34 squares on Route 103')
    expect(paintTitle(route, 1, null, false)).toBe('Painted 1 square on Route 103')
    expect(paintTitle(unnamed, 2, null, true)).toBe('Set permissions on 2 squares on Map 3.4')
  })

  it('names a lone line as a line', () => {
    expect(paintTitle(route, 9, 12, false)).toBe('Line of 12 squares on Route 103')
  })

  it('names moves and placements by what moved or was placed', () => {
    expect(moveTitle(route, ['Youngster'])).toBe('Moved Youngster on Route 103')
    expect(moveTitle(route, ['Youngster', 'Warp 0'])).toBe('Moved 2 events on Route 103')
    expect(placeTitle(route, 'House 1')).toBe('Placed House 1 on Route 103')
  })

  it('names the wall repair', () => {
    expect(blockedTitle({ regionName: 'Example Route', group: 0, number: 101 } as never, 1234)).toBe(
      'Blocked 1,234 squares on Example Route'
    )
  })
})
