import { describe, expect, it } from 'vitest'
import type { MapTileSense } from '@gen3/contracts'
import { encodeMapCell, makeAutotiler } from '@gen3/rom-maps'
import { describeSense, fixShapeEdits, senseLegend, senseLookup } from './tile-sense-view'

const sense: MapTileSense = {
  primary: {
    key: 'gTileset_General',
    source: 'verified',
    inherited: 3,
    pairs: { right: [], down: [] },
    materials: [
      { name: 'Mountain and cliff', color: '#9a5b2a' },
      { name: 'Small trees (dense forest)', color: '#166534' }
    ],
    tiles: [
      {
        id: 105,
        material: 0,
        role: 'top',
        tree: '',
        tag: '',
        uses: 261,
        walk: 0.07,
        collision: 0,
        elevation: 3,
        neighbours: []
      },
      {
        id: 14,
        material: 1,
        role: 'top',
        tree: 'canopy-walk',
        tag: '',
        uses: 892,
        walk: 0.94,
        collision: 0,
        elevation: 3,
        neighbours: []
      },
      {
        id: 133,
        material: 0,
        role: 'interior',
        tree: '',
        tag: 'ledge, jump west',
        uses: 88,
        walk: 0,
        collision: 1,
        elevation: 0,
        neighbours: []
      }
    ],
    mapsRead: 238,
    cellsRead: 136477
  },
  secondary: {
    key: 'gTileset_Petalburg',
    source: 'learned',
    inherited: 0,
    pairs: { right: [], down: [] },
    materials: [{ name: 'Group 1', color: '#2563eb' }],
    tiles: [
      {
        id: 520,
        material: 0,
        role: 'interior',
        tree: '',
        tag: '',
        uses: 40,
        walk: 1,
        collision: 0,
        elevation: 3,
        neighbours: []
      }
    ],
    mapsRead: 3,
    cellsRead: 900
  }
}

describe('the Understanding view', () => {
  const lookup = senseLookup(sense)

  it('says what a tile is, its job, and what a player can do there', () => {
    expect(describeSense(lookup(105)!)).toBe('Mountain and cliff · top edge')
    expect(describeSense(lookup(14)!)).toBe('Small trees (dense forest) · treetop you walk behind')
    expect(describeSense(lookup(133)!)).toBe('Mountain and cliff · inside · ledge, jump west')
  })

  it('marks answers that were learned rather than verified', () => {
    expect(describeSense(lookup(520)!)).toBe('Group 1 · inside · learned')
  })

  it('knows nothing about a block no map paints', () => {
    expect(lookup(7)).toBeNull()
    expect(senseLookup(null)(105)).toBeNull()
  })

  it('lists the materials a map paints, most squares first', () => {
    const cell = (id: number): number =>
      encodeMapCell({ metatileId: id, collision: 0, elevation: 3 })
    const cells = Uint16Array.from([cell(14), cell(14), cell(105), cell(7)])
    expect(senseLegend(lookup, cells).map((e) => [e.name, e.cells])).toEqual([
      ['Small trees (dense forest)', 2],
      ['Mountain and cliff', 1]
    ])
  })
})

describe('Fix shapes', () => {
  it('does nothing with nothing drawn: it never reworks the whole map', () => {
    const cell = (id: number): number =>
      encodeMapCell({ metatileId: id, collision: 1, elevation: 0 })
    const cells = Uint16Array.from([cell(105), cell(105), cell(105), cell(105)])
    const brush = {
      side: 'primary' as const,
      index: 0,
      name: 'Mountain and cliff',
      color: '#9a5b2a'
    }
    const tiler = makeAutotiler(sense.primary!)
    expect(fixShapeEdits(sense, brush, tiler, 2, 2, cells, new Set())).toEqual([])
  })
})
