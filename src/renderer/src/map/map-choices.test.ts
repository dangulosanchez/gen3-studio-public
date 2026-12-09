import { describe, expect, it } from 'vitest'
import type { MapSummary } from '@gen3/contracts'
import { matchingMaps, matchSummary, VISIBLE_MAP_RESULTS } from './map-choices'

function map(group: number, number: number, regionName: string): MapSummary {
  return {
    group,
    number,
    regionName,
    regionSectionId: 0,
    layoutId: 1,
    width: 20,
    height: 20,
    headerAddress: 0x300000,
    music: 0,
    weather: 0,
    mapType: 0,
    allowCycling: true,
    allowEscaping: true,
    allowRunning: true,
    showMapName: true,
    layoutSharedBy: 1
  }
}

const CATALOGUE = [
  map(0, 9, 'Littleroot Town'),
  map(0, 10, 'Oldale Town'),
  map(3, 1, 'Petalburg City'),
  map(3, 10, 'Petalburg Woods'),
  map(12, 4, 'Route 104'),
  map(12, 40, 'Route 110')
]

describe('finding one map among many', () => {
  it('reads the whole catalogue, however many are shown', () => {
    // The point of the whole exercise. Three pickers used to filter a list they
    // had already truncated, so a map past the cut simply did not exist.
    const many = Array.from({ length: 400 }, (_, at) => map(20, at, `Filler ${at}`))
    const haystack = [...many, map(31, 0, 'Sky Pillar')]
    expect(matchingMaps(haystack, 'sky').map((match) => match.map.regionName)).toEqual([
      'Sky Pillar'
    ])
  })

  it('finds a map by its key, exactly', () => {
    // `3.1` must reach 3.1 rather than burying it under 3.10 and 3.19.
    const found = matchingMaps(CATALOGUE, '3.1')
    expect(found[0]?.map.regionName).toBe('Petalburg City')
    expect(found.map((match) => match.map.regionName)).toContain('Petalburg Woods')
  })

  it('ranks a name that starts with the term above one that contains it', () => {
    const found = matchingMaps(CATALOGUE, 'petalburg')
    expect(found.map((match) => match.map.regionName)).toEqual([
      'Petalburg City',
      'Petalburg Woods'
    ])
  })

  it('reaches a whole group by its number', () => {
    const found = matchingMaps(CATALOGUE, '12')
    expect(found.map((match) => match.map.regionName)).toEqual(['Route 104', 'Route 110'])
  })

  it('searches group names when it is given them', () => {
    const found = matchingMaps(CATALOGUE, 'towns', [{ index: 0, label: 'Towns and cities' }])
    expect(found).toHaveLength(2)
    expect(found[0]?.groupLabel).toBe('Towns and cities')
  })

  it('names an unnamed map by its key rather than showing a blank row', () => {
    // 34 maps in vanilla have no region section name at all.
    expect(matchingMaps([map(24, 1, '')], 'map 24')[0]?.map.regionName).toBe('')
    expect(matchingMaps([map(24, 1, '')], '24.1')).toHaveLength(1)
  })

  it('offers everything when nothing is typed', () => {
    expect(matchingMaps(CATALOGUE, '   ')).toHaveLength(CATALOGUE.length)
  })

  describe('what it says about what it is not showing', () => {
    it('stays quiet when the whole match set is on screen', () => {
      expect(matchSummary(4, 4, 'route')).toBeNull()
    })

    it('counts the matches it has, not the ones it drew', () => {
      // A cap the reader is told about is a display decision. A silent one is a
      // lie about how many maps the ROM has.
      expect(matchSummary(47, VISIBLE_MAP_RESULTS, 'route')).toBe(
        'Showing 12 of 47 matches — keep typing to narrow it.'
      )
    })

    it('says how to search when nothing matched', () => {
      expect(matchSummary(0, 0, 'zzz')).toContain('No map matches “zzz”')
      expect(matchSummary(0, 0, 'zzz')).toContain('3.1')
    })
  })
})
