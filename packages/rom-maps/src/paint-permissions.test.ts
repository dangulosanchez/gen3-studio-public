import { describe, expect, it } from 'vitest'
import { encodeMapCell } from './map-grid'
import { planPaintPermissions, walkableWalls, type PermissionEvidence } from './paint-permissions'
import { isWallPiece } from './tile-sense'

// Retail's numbers are in `paint-permissions.rom.test.ts`; these need no ROM.
const EVIDENCE: Record<number, PermissionEvidence> = {
  1: { walk: 1, collision: 0 }, // ground
  2: { walk: 0.97, collision: 0, surf: true }, // water
  3: { walk: 0.01, collision: 1 }, // tree
  4: { walk: 0.6, collision: 1 }, // a judgement call
  5: { walk: 0.36, collision: 1, wall: true } // a cliff face one map walks through
}
const W = 4
const grid = (elevation: number): Uint16Array =>
  new Uint16Array(W * 3).fill(encodeMapCell({ metatileId: 1, collision: 0, elevation }))
const paint = (cells: Uint16Array, indices: number[], metatileId: number): number[][] =>
  planPaintPermissions({
    width: W,
    height: 3,
    cells,
    painted: indices.map((index) => ({ index, metatileId })),
    evidenceOf: (id) => EVIDENCE[id]
  }).map(({ collision, elevation }) => [collision, elevation])

describe('planPaintPermissions', () => {
  it('blocks trees, surfs water, and leaves judgement calls and unknown blocks alone', () => {
    expect(paint(grid(4), [5], 3)).toEqual([[1, 4]])
    expect(paint(grid(4), [5], 2)).toEqual([[0, 1]])
    expect(paint(grid(4), [5], 4)).toEqual([[0, 4]])
    expect(paint(grid(4), [5], 99)).toEqual([[0, 4]])
  })

  it('levels ground laid over a wall from its neighbours, inwards', () => {
    const cells = grid(5)
    for (const i of [1, 2, 5, 6])
      cells[i] = encodeMapCell({ metatileId: 3, collision: 1, elevation: 0 })
    expect(paint(cells, [1, 2, 5, 6], 1)).toEqual([
      [0, 5],
      [0, 5],
      [0, 5],
      [0, 5]
    ])
  })

  it('keeps a walkable square’s own level, staircase and bridge included', () => {
    const cells = grid(3)
    cells[5] = encodeMapCell({ metatileId: 1, collision: 0, elevation: 0 })
    cells[6] = encodeMapCell({ metatileId: 1, collision: 0, elevation: 15 })
    expect(paint(cells, [5, 6], 1)).toEqual([
      [0, 0],
      [0, 15]
    ])
  })

  it('falls back to the map’s commonest level when nothing walkable is beside it', () => {
    const cells = new Uint16Array(W * 3).fill(
      encodeMapCell({ metatileId: 2, collision: 0, elevation: 1 })
    )
    cells[11] = encodeMapCell({ metatileId: 1, collision: 0, elevation: 6 })
    expect(paint(cells, [0], 1)).toEqual([[0, 6]])
  })

  it('blocks a tree or cliff piece however walkable the maps made it', () => {
    expect(paint(grid(3), [5], 5)).toEqual([[1, 3]])
  })
})

describe('walkableWalls', () => {
  it('finds wall pieces left walkable, and never touches blocked ground', () => {
    const cells = grid(3)
    cells[0] = encodeMapCell({ metatileId: 5, collision: 0, elevation: 3 }) // walked through
    cells[1] = encodeMapCell({ metatileId: 5, collision: 1, elevation: 3 }) // already blocked
    cells[2] = encodeMapCell({ metatileId: 1, collision: 1, elevation: 3 }) // an invisible wall
    cells[3] = encodeMapCell({ metatileId: 5, collision: 0, elevation: 0 })
    expect(walkableWalls(cells, (id) => EVIDENCE[id]?.wall)).toEqual([0, 3])
  })
})

describe('isWallPiece', () => {
  // Verified material indices: 1 Mountain and cliff, 3 Small trees, 4 Big trees.
  const row = (
    material: number,
    tree = '',
    tag = ''
  ): { material: number; tree: string; tag: string } => ({ material, tree, tag })
  it('walls are the tree itself and a mountain’s faces, sides, rims and corners', () => {
    expect(isWallPiece(0x1d4, row(4, 'stack'), false)).toBe(true)
    expect(isWallPiece(0xc6, row(3, 'stack'), false)).toBe(true)
    expect(isWallPiece(0x1e4, row(4, 'trunk'), false)).toBe(true)
    expect(isWallPiece(0x79, row(1), false)).toBe(true)
    expect(isWallPiece(0x7c, row(1), false)).toBe(true)
    expect(isWallPiece(0x69, row(1), false)).toBe(true)
  })
  it('not a plateau top, a canopy walked or surfed under, a ledge, or rock in the sea', () => {
    expect(isWallPiece(0x71, row(1), false)).toBe(false)
    expect(isWallPiece(0x1ce, row(4, 'canopy-walk'), false)).toBe(false)
    expect(isWallPiece(0x1f6, row(4, 'canopy-surf'), true)).toBe(false)
    expect(isWallPiece(0x8f, row(1, '', 'ledge, jump south'), false)).toBe(false)
    expect(isWallPiece(0x172, row(1), true)).toBe(false)
    expect(isWallPiece(0x170, row(2), false)).toBe(false)
  })
})
