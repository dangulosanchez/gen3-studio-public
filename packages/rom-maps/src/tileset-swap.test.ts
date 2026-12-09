import { describe, expect, it } from 'vitest'
import { MapGrid } from './map-grid'
import { analyseTilesetSwap } from './tileset-swap'

/**
 * The arithmetic that decides whether re-tiling breaks a map.
 *
 * Pure, so it is tested without a ROM. The split is the whole subtlety: a
 * metatile id is not an index into a tileset, it is an index into the pair,
 * and the secondary's local index is the id minus the split.
 */

/** A grid whose cells hold exactly the given metatile ids. */
function gridOf(ids: readonly number[], width = ids.length): MapGrid {
  const height = Math.ceil(ids.length / width)
  const cells = new Uint16Array(width * height)
  ids.forEach((id, at) => {
    cells[at] = id & 0x03ff
  })
  return new MapGrid(width, height, cells)
}

const SPLIT = 512

describe('measuring a tileset swap', () => {
  it('splits cells between the two tilesets at the profile boundary', () => {
    const analysis = analyseTilesetSwap(gridOf([0, 1, 511, 512, 513]), {
      primaryMetatiles: 512,
      secondaryMetatiles: 512,
      metatilesInPrimary: SPLIT
    })

    expect(analysis.cells).toBe(5)
    expect(analysis.primaryCells).toBe(3)
    expect(analysis.secondaryCells).toBe(2)
    // 511 is the last primary metatile; 512 is the *first* secondary one.
    expect(analysis.highestPrimaryLocal).toBe(511)
    expect(analysis.highestSecondaryLocal).toBe(1)
    expect(analysis.unavailable).toEqual([])
  })

  it('reports ids the proposed secondary cannot reach', () => {
    // A secondary supplying 100 metatiles answers ids 512-611 and no others.
    const analysis = analyseTilesetSwap(gridOf([512, 611, 612, 612, 700]), {
      primaryMetatiles: 512,
      secondaryMetatiles: 100,
      metatilesInPrimary: SPLIT
    })

    expect(analysis.unavailableCells).toBe(3)
    // Worst first, so the summary leads with what matters.
    expect(analysis.unavailable.map((entry) => entry.metatileId)).toEqual([612, 700])
    expect(analysis.unavailable[0]).toMatchObject({
      metatileId: 612,
      slot: 'secondary',
      localIndex: 100,
      cells: 2
    })
  })

  it('reports ids the proposed primary cannot reach', () => {
    const analysis = analyseTilesetSwap(gridOf([0, 300, 400]), {
      primaryMetatiles: 320,
      secondaryMetatiles: 512,
      metatilesInPrimary: SPLIT
    })

    expect(analysis.unavailable).toHaveLength(1)
    expect(analysis.unavailable[0]).toMatchObject({ metatileId: 400, slot: 'primary', cells: 1 })
  })

  it('names a place to go and look, not just a count', () => {
    // A number with nowhere to look is a worry rather than a finding.
    const analysis = analyseTilesetSwap(gridOf([0, 0, 0, 0, 900, 0], 3), {
      primaryMetatiles: 512,
      secondaryMetatiles: 8,
      metatilesInPrimary: SPLIT
    })

    expect(analysis.unavailable[0]).toMatchObject({ firstX: 1, firstY: 1 })
  })

  it('counts each distinct id once however many cells paint it', () => {
    const analysis = analyseTilesetSwap(gridOf([7, 7, 7, 7, 600, 600]), {
      primaryMetatiles: 512,
      secondaryMetatiles: 512,
      metatilesInPrimary: SPLIT
    })

    expect(analysis.distinctPrimary).toBe(1)
    expect(analysis.distinctSecondary).toBe(1)
    expect(analysis.primaryCells).toBe(4)
    expect(analysis.secondaryCells).toBe(2)
  })

  it('finds nothing wrong when the tilesets are exactly as large as needed', () => {
    // The boundary that an off-by-one would get wrong in either direction.
    const analysis = analyseTilesetSwap(gridOf([511, 512]), {
      primaryMetatiles: 512,
      secondaryMetatiles: 1,
      metatilesInPrimary: SPLIT
    })

    expect(analysis.unavailable).toEqual([])
  })
})
