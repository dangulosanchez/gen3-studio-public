import { describe, expect, it } from 'vitest'
import { encodeMapCell } from '@gen3/rom-maps'
import {
  fieldOf,
  floodFill,
  constrainLine,
  lineCells,
  lineStroke,
  walkLine,
  matchingCells,
  squareCorner,
  patternFootprint,
  patternFromRegion,
  patternFromSheet,
  rectangleCells,
  restrictPattern,
  singlePattern,
  tilePattern
} from './tools'
import { sheetLayout } from './sheet-layout'

/**
 * The grid arithmetic behind fill and rectangle.
 *
 * Pure on purpose: these are the two tools whose behaviour is easy to get
 * subtly wrong — a fill that leaks diagonally, or a rectangle that only works
 * when dragged down and to the right — and neither needs a DOM to check.
 */

/** Builds a grid from rows of metatile ids. */
function grid(rows: readonly (readonly number[])[]): {
  cells: Uint16Array
  width: number
  height: number
} {
  const height = rows.length
  const width = rows[0].length
  const cells = new Uint16Array(width * height)

  rows.forEach((row, y) =>
    row.forEach((metatileId, x) => {
      cells[y * width + x] = encodeMapCell({ metatileId, collision: 0, elevation: 0 })
    })
  )

  return { cells, width, height }
}

describe('floodFill', () => {
  it('spreads across matching neighbours', () => {
    const { cells, width, height } = grid([
      [1, 1, 2],
      [1, 1, 2],
      [2, 2, 2]
    ])

    const filled = floodFill(cells, width, height, 0, 0, 'metatileId')

    expect(filled.sort((a, b) => a - b)).toEqual([0, 1, 3, 4])
  })

  it('does not leak through diagonals', () => {
    // Two regions of 1 touching only at a corner. Four-connected fill must
    // reach one of them, not both.
    const { cells, width, height } = grid([
      [1, 2],
      [2, 1]
    ])

    expect(floodFill(cells, width, height, 0, 0, 'metatileId')).toEqual([0])
  })

  it('stops at the map edge rather than wrapping to the next row', () => {
    // Index arithmetic makes the last cell of a row adjacent to the first of
    // the next one; a fill that trusted the index would join them.
    const { cells, width, height } = grid([
      [1, 1],
      [1, 1]
    ])
    cells[1] = encodeMapCell({ metatileId: 9, collision: 0, elevation: 0 })

    const filled = floodFill(cells, width, height, 0, 0, 'metatileId')

    expect(filled.sort((a, b) => a - b)).toEqual([0, 2, 3])
  })

  it('fills the whole map when every cell matches', () => {
    const { cells, width, height } = grid([
      [4, 4, 4],
      [4, 4, 4]
    ])

    expect(floodFill(cells, width, height, 1, 1, 'metatileId')).toHaveLength(6)
  })

  it('matches on collision without caring which metatiles are underneath', () => {
    // Filling permissions over mixed art is the whole point: "make this whole
    // ledge impassable" should not depend on the tiles that drew it.
    const width = 3
    const cells = Uint16Array.from([
      encodeMapCell({ metatileId: 1, collision: 1, elevation: 0 }),
      encodeMapCell({ metatileId: 2, collision: 1, elevation: 0 }),
      encodeMapCell({ metatileId: 3, collision: 0, elevation: 0 })
    ])

    expect(floodFill(cells, width, 1, 0, 0, 'collision')).toEqual([0, 1])
  })

  it('returns nothing for a start outside the map', () => {
    const { cells, width, height } = grid([[1]])

    expect(floodFill(cells, width, height, 5, 0, 'metatileId')).toEqual([])
    expect(floodFill(cells, width, height, 0, -1, 'metatileId')).toEqual([])
  })

  it('visits every cell at most once on a uniform grid', () => {
    // The seen-set is what keeps this linear; without it a large open area
    // re-queues cells exponentially.
    const width = 40
    const height = 40
    const cells = new Uint16Array(width * height)

    const filled = floodFill(cells, width, height, 0, 0, 'metatileId')

    expect(filled).toHaveLength(width * height)
    expect(new Set(filled).size).toBe(filled.length)
  })
})

describe('rectangleCells', () => {
  it('covers the block between two corners', () => {
    expect(rectangleCells(4, 4, 1, 1, 2, 2).sort((a, b) => a - b)).toEqual([5, 6, 9, 10])
  })

  it('works dragged in any direction', () => {
    const downRight = rectangleCells(4, 4, 1, 1, 2, 2).sort((a, b) => a - b)

    expect(rectangleCells(4, 4, 2, 2, 1, 1).sort((a, b) => a - b)).toEqual(downRight)
    expect(rectangleCells(4, 4, 2, 1, 1, 2).sort((a, b) => a - b)).toEqual(downRight)
    expect(rectangleCells(4, 4, 1, 2, 2, 1).sort((a, b) => a - b)).toEqual(downRight)
  })

  it('is one cell when both corners are the same', () => {
    expect(rectangleCells(4, 4, 2, 3, 2, 3)).toEqual([14])
  })

  it('clamps to the map instead of running off it', () => {
    // A drag that leaves the canvas must not produce out-of-range indices.
    expect(rectangleCells(3, 3, 1, 1, 99, 99).sort((a, b) => a - b)).toEqual([4, 5, 7, 8])
    expect(rectangleCells(3, 3, -5, -5, 0, 0)).toEqual([0])
  })

  it('is empty when the rectangle misses the map entirely', () => {
    expect(rectangleCells(3, 3, 5, 5, 9, 9)).toEqual([])
  })
})

describe('fieldOf', () => {
  it('reads each packed field out of a cell', () => {
    const raw = encodeMapCell({ metatileId: 0x123, collision: 2, elevation: 9 })

    expect(fieldOf(raw, 'metatileId')).toBe(0x123)
    expect(fieldOf(raw, 'collision')).toBe(2)
    expect(fieldOf(raw, 'elevation')).toBe(9)
  })
})

describe('patternFromRegion', () => {
  it('lifts whole cells, not just metatile ids', () => {
    // A copied cliff has to bring its collision and elevation, or the stamp
    // looks right and walks wrong.
    const width = 2
    const cells = Uint16Array.from([
      encodeMapCell({ metatileId: 1, collision: 1, elevation: 3 }),
      encodeMapCell({ metatileId: 2, collision: 0, elevation: 0 }),
      encodeMapCell({ metatileId: 3, collision: 2, elevation: 5 }),
      encodeMapCell({ metatileId: 4, collision: 0, elevation: 0 })
    ])

    const pattern = patternFromRegion(cells, width, 2, 0, 0, 0, 1)!

    expect([pattern.width, pattern.height]).toEqual([1, 2])
    expect(pattern.cells[0]).toEqual({ metatileId: 1, collision: 1, elevation: 3 })
    expect(pattern.cells[1]).toEqual({ metatileId: 3, collision: 2, elevation: 5 })
  })

  it('works dragged in any direction', () => {
    const cells = Uint16Array.from([0, 1, 2, 3])
    const forward = patternFromRegion(cells, 2, 2, 0, 0, 1, 1)!
    const backward = patternFromRegion(cells, 2, 2, 1, 1, 0, 0)!

    expect(backward.cells).toEqual(forward.cells)
  })

  it('clamps a selection that runs off the map', () => {
    const cells = Uint16Array.from([
      0,
      0,
      0,
      encodeMapCell({ metatileId: 7, collision: 0, elevation: 0 })
    ])

    const pattern = patternFromRegion(cells, 2, 2, 1, 1, 99, 99)!

    expect([pattern.width, pattern.height]).toEqual([1, 1])
    expect(pattern.cells[0].metatileId).toBe(7)
  })

  it('is null when the selection misses the map entirely', () => {
    expect(patternFromRegion(Uint16Array.from([0]), 1, 1, 5, 5, 9, 9)).toBeNull()
  })
})

describe('patternFromSheet', () => {
  const eight = sheetLayout(8, 64, 64)

  it('takes a rectangle in the sheet, not a run of ids', () => {
    // Ids 0..3 in an 8-wide sheet are one row; the 2x2 block at the top-left is
    // 0, 1, 8, 9. A range would have given 0..9, which is a different shape and
    // the wrong one.
    const pattern = patternFromSheet(eight, 0, 9)!

    expect([pattern.width, pattern.height]).toEqual([2, 2])
    expect(pattern.cells.map((cell) => cell.metatileId)).toEqual([0, 1, 8, 9])
  })

  it('works dragged in any direction', () => {
    const forward = patternFromSheet(eight, 0, 9)!
    const backward = patternFromSheet(eight, 9, 0)!

    expect(backward.cells).toEqual(forward.cells)
  })

  it('leaves cells with no block empty rather than shrinking', () => {
    // A 10-block sheet 8 wide has a ragged second row. Dragging across it must
    // stay a rectangle, and the two blocks that do not exist must paint nothing
    // rather than paint block 10 and 11.
    const pattern = patternFromSheet(sheetLayout(8, 10, 10), 8, 3)!

    expect([pattern.width, pattern.height]).toEqual([4, 2])
    expect(pattern.cells).toEqual([
      { metatileId: 0 },
      { metatileId: 1 },
      { metatileId: 2 },
      { metatileId: 3 },
      { metatileId: 8 },
      { metatileId: 9 },
      {},
      {}
    ])
  })

  it('is one block when the drag never left its cell', () => {
    const pattern = patternFromSheet(eight, 17, 17)!

    expect([pattern.width, pattern.height]).toEqual([1, 1])
    expect(pattern.cells).toEqual([{ metatileId: 17 }])
  })

  it('gives the same pattern inside a strip of a wide sheet as at eight columns', () => {
    // 512 primary blocks at 24 columns are three strips of 22 rows (176 ids
    // each): 200..209 sits in the second strip, 400..409 in the third, and
    // 520..537 in the secondary's first.
    const wide = sheetLayout(24, 512, 656)
    const narrow = sheetLayout(8, 512, 656)
    for (const [from, to] of [
      [200, 209],
      [400, 409],
      [520, 537]
    ]) {
      expect(patternFromSheet(wide, from, to)).not.toBeNull()
      expect(patternFromSheet(wide, from, to)).toEqual(patternFromSheet(narrow, from, to))
    }
  })

  it('refuses a rectangle that spans two strips', () => {
    // At 16 columns the primary's first strip holds ids 0..255 and its second
    // 256..511, so id 7 (end of the first strip's top row) sits beside 256.
    const wide = sheetLayout(16, 512, 656)
    expect(patternFromSheet(wide, 7, 256)).toBeNull()
  })
})

describe('tilePattern', () => {
  const checker: Parameters<typeof tilePattern>[0] = {
    width: 2,
    height: 2,
    cells: [{ metatileId: 10 }, { metatileId: 11 }, { metatileId: 12 }, { metatileId: 13 }]
  }

  it('stamps once when given exactly its own footprint', () => {
    // This is what the brush does, and it is why there is no separate paste: a
    // stamp is a tiling over one tile's worth of cells.
    const footprint = patternFootprint(checker, 4, 4, 1, 1)
    const placed = tilePattern(checker, footprint, 4, 1, 1)

    expect(placed).toEqual([
      { index: 5, value: { metatileId: 10 } },
      { index: 6, value: { metatileId: 11 } },
      { index: 9, value: { metatileId: 12 } },
      { index: 10, value: { metatileId: 13 } }
    ])
  })

  it('repeats across a region larger than itself', () => {
    const region = rectangleCells(4, 4, 0, 0, 3, 1)
    const placed = tilePattern(checker, region, 4, 0, 0)

    expect(placed.map((entry) => entry.value.metatileId)).toEqual([10, 11, 10, 11, 12, 13, 12, 13])
  })

  it('wraps correctly for cells left of and above the origin', () => {
    // A fill anchored at the map origin still has to answer for cells at
    // negative offsets from a rectangle's corner; a plain `%` would go negative
    // and index out of the pattern.
    const placed = tilePattern(checker, [0, 1, 4, 5], 4, 3, 3)

    expect(placed.every((entry) => entry.value.metatileId !== undefined)).toBe(true)
  })

  it('gives the same answer for the same cell regardless of which cells came with it', () => {
    // The property that makes fill coherent: a cell's value depends on the
    // origin and its own position, never on the shape of the region.
    const whole = tilePattern(checker, rectangleCells(4, 4, 0, 0, 3, 3), 4, 0, 0)
    const one = tilePattern(checker, [9], 4, 0, 0)

    expect(one[0].value).toEqual(whole.find((entry) => entry.index === 9)!.value)
  })
})

describe('patternFootprint', () => {
  const pattern = { width: 2, height: 2, cells: [{}, {}, {}, {}] }

  it('drops the part that runs off the edge rather than wrapping', () => {
    // Index arithmetic would happily wrap a stamp at the right edge onto the
    // next row, writing cells nowhere near where the user clicked.
    expect(patternFootprint(pattern, 2, 2, 1, 1)).toEqual([3])
  })

  it('produces no index outside the grid, wherever it is dropped', () => {
    for (let y = -3; y < 6; y += 1) {
      for (let x = -3; x < 6; x += 1) {
        for (const index of patternFootprint(pattern, 3, 3, x, y)) {
          expect(index).toBeGreaterThanOrEqual(0)
          expect(index).toBeLessThan(9)
        }
      }
    }
  })

  it('covers nothing when dropped entirely off the map', () => {
    expect(patternFootprint(pattern, 2, 2, 9, 9)).toEqual([])
  })
})

describe('restrictPattern', () => {
  it('keeps only the field the mode edits', () => {
    // Stamping a copied region in Permissions must not repaint the art beneath
    // it — the user asked to change how it walks, not how it looks.
    const pattern = singlePattern({ metatileId: 5, collision: 1, elevation: 3 })

    expect(restrictPattern(pattern, 'collision').cells[0]).toEqual({ collision: 1 })
    expect(restrictPattern(pattern, 'metatileId').cells[0]).toEqual({ metatileId: 5 })
  })

  it('leaves a cell empty when it has nothing for that field', () => {
    const pattern = singlePattern({ metatileId: 5 })

    expect(restrictPattern(pattern, 'elevation').cells[0]).toEqual({})
  })

  it('keeps the shape', () => {
    const pattern = patternFromSheet(sheetLayout(8, 64, 64), 0, 9)!

    const restricted = restrictPattern(pattern, 'metatileId')

    expect([restricted.width, restricted.height]).toEqual([2, 2])
    expect(restricted.cells).toHaveLength(4)
  })
})

describe('lineCells', () => {
  it('walks a straight row without gaps', () => {
    expect(lineCells(5, 5, 0, 2, 4, 2)).toEqual([10, 11, 12, 13, 14])
  })

  it('walks a column', () => {
    expect(lineCells(3, 3, 1, 0, 1, 2)).toEqual([1, 4, 7])
  })

  it('is unbroken on a diagonal', () => {
    // The reason this is Bresenham and not two nested loops: every step must be
    // adjacent to the last, or a painted line has holes in it.
    const cells = lineCells(4, 4, 0, 0, 3, 3)

    expect(cells).toEqual([0, 5, 10, 15])
  })

  it('is one cell when both ends are the same', () => {
    expect(lineCells(4, 4, 2, 2, 2, 2)).toEqual([10])
  })

  it('is the same set drawn in either direction', () => {
    const forward = [...lineCells(9, 9, 1, 2, 7, 5)].sort((a, b) => a - b)
    const backward = [...lineCells(9, 9, 7, 5, 1, 2)].sort((a, b) => a - b)

    expect(backward).toEqual(forward)
  })

  it('drops the part that leaves the map rather than wrapping', () => {
    // The line still has to be walked to its end to stay straight; only the
    // cells outside are dropped.
    for (const index of lineCells(3, 3, 0, 0, 9, 1)) {
      expect(index).toBeGreaterThanOrEqual(0)
      expect(index).toBeLessThan(9)
    }
  })

  it('never repeats a cell', () => {
    const cells = lineCells(20, 20, 0, 0, 19, 7)

    expect(new Set(cells).size).toBe(cells.length)
  })
})

describe('matchingCells', () => {
  it('reaches cells a flood fill cannot', () => {
    // Two regions of 1 with a 2 between them. This is the whole difference
    // between the two fills, so it is the first thing asserted.
    const { cells, width, height } = grid([[1, 2, 1]])

    expect(matchingCells(cells, width, height, 0, 0, 'metatileId')).toEqual([0, 2])
    expect(floodFill(cells, width, height, 0, 0, 'metatileId')).toEqual([0])
  })

  it('matches on the field asked for, not on the whole cell', () => {
    const cells = Uint16Array.from([
      encodeMapCell({ metatileId: 1, collision: 1, elevation: 0 }),
      encodeMapCell({ metatileId: 9, collision: 1, elevation: 0 }),
      encodeMapCell({ metatileId: 3, collision: 0, elevation: 0 })
    ])

    expect(matchingCells(cells, 3, 1, 0, 0, 'collision')).toEqual([0, 1])
  })

  it('includes the cell it was asked about', () => {
    const { cells, width, height } = grid([[4, 5]])

    expect(matchingCells(cells, width, height, 1, 0, 'metatileId')).toContain(1)
  })

  it('returns nothing for a start outside the map', () => {
    const { cells, width, height } = grid([[1]])

    expect(matchingCells(cells, width, height, 4, 0, 'metatileId')).toEqual([])
  })
})

describe('squareCorner', () => {
  it('takes the longer axis so the square covers the whole gesture', () => {
    expect(squareCorner(20, 20, 2, 2, 9, 4)).toEqual({ x: 9, y: 9 })
  })

  it('works in every diagonal direction', () => {
    expect(squareCorner(20, 20, 10, 10, 6, 8)).toEqual({ x: 6, y: 6 })
    expect(squareCorner(20, 20, 10, 10, 13, 7)).toEqual({ x: 13, y: 7 })
  })

  it('clamps to the map rather than running off it', () => {
    // Near an edge the result stops being square, which is correct: a square
    // that left the map would be one the user could not see.
    expect(squareCorner(5, 5, 3, 3, 9, 4)).toEqual({ x: 4, y: 4 })
  })

  it('is the origin when the drag has not moved', () => {
    expect(squareCorner(9, 9, 4, 4, 4, 4)).toEqual({ x: 4, y: 4 })
  })
})

describe('walkLine', () => {
  /** Every consecutive pair shares a side: no corner-only step a walker could not follow. */
  const sideToSide = (cells: readonly number[], width: number): boolean =>
    cells.every((cell, i) => {
      if (i === 0) return true
      const before = cells[i - 1]
      const dx = Math.abs((cell % width) - (before % width))
      const dy = Math.abs(Math.floor(cell / width) - Math.floor(before / width))
      return dx + dy === 1
    })

  it('includes both ends and every square between, on any slope', () => {
    for (const [toX, toY] of [
      [9, 0],
      [0, 9],
      [9, 9],
      [9, 3],
      [2, 9],
      [0, 0]
    ]) {
      const cells = walkLine(10, 10, 0, 0, toX, toY)
      expect(cells[0]).toBe(0)
      expect(cells.at(-1)).toBe(toY * 10 + toX)
      // A four-connected walk is exactly |dx| + |dy| steps.
      expect(cells).toHaveLength(toX + toY + 1)
      expect(sideToSide(cells, 10)).toBe(true)
    }
  })

  it('staircases a 45° diagonal', () => {
    expect(walkLine(4, 4, 0, 0, 2, 2)).toEqual([0, 4, 5, 9, 10])
  })

  it('is the same set drawn in either direction', () => {
    const forward = [...walkLine(12, 12, 1, 9, 10, 2)].sort((a, b) => a - b)
    const backward = [...walkLine(12, 12, 10, 2, 1, 9)].sort((a, b) => a - b)
    expect(backward).toEqual(forward)
  })

  it('separates the two sides of a diagonal wall for a four-way walker', () => {
    // Wall from corner to corner; flood the walkable rest from the top right.
    const size = 8
    const wall = new Set(walkLine(size, size, 0, 0, size - 1, size - 1))
    const seen = new Set<number>([size - 1])
    const queue = [size - 1]
    while (queue.length) {
      const at = queue.pop() as number
      const x = at % size
      const y = Math.floor(at / size)
      for (const [nx, ny] of [
        [x + 1, y],
        [x - 1, y],
        [x, y + 1],
        [x, y - 1]
      ]) {
        const next = ny * size + nx
        if (nx < 0 || ny < 0 || nx >= size || ny >= size || wall.has(next) || seen.has(next))
          continue
        seen.add(next)
        queue.push(next)
      }
    }
    expect(seen.has((size - 1) * size)).toBe(false)
  })

  it('drops squares off the map', () => {
    expect(walkLine(3, 3, -2, 1, 2, 1)).toEqual([3, 4, 5])
  })
})

describe('constrainLine', () => {
  it('snaps near-horizontal and near-vertical to the axis', () => {
    expect(constrainLine(20, 20, 5, 5, 15, 7)).toEqual({ x: 15, y: 5 })
    expect(constrainLine(20, 20, 5, 5, 4, 0)).toEqual({ x: 5, y: 0 })
  })

  it('snaps in-between to 45°, at the longer span', () => {
    expect(constrainLine(20, 20, 5, 5, 11, 9)).toEqual({ x: 11, y: 11 })
    expect(constrainLine(20, 20, 5, 5, 1, 0)).toEqual({ x: 0, y: 0 })
  })

  it('stays 45° when the map edge cuts the diagonal short', () => {
    expect(constrainLine(10, 10, 6, 2, 0, 9)).toEqual({ x: 0, y: 8 })
    expect(constrainLine(10, 10, 6, 2, 9, 9)).toEqual({ x: 9, y: 5 })
  })
})

describe('lineStroke', () => {
  it('is walkLine for a single block', () => {
    expect(lineStroke(10, 10, 1, 1, { x: 1, y: 2 }, { x: 7, y: 5 })).toEqual(
      [...walkLine(10, 10, 1, 2, 7, 5)].sort((a, b) => a - b)
    )
  })

  it('steps a stamp along by its own size, and the end is covered', () => {
    // 2x2 from (0,0) to (5,0): stamps at x = 0, 2, 4 — whole, never overlapping.
    expect(lineStroke(8, 4, 2, 2, { x: 0, y: 0 }, { x: 5, y: 0 })).toEqual([
      0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13
    ])
  })

  it('steps leftward on the grid anchored at the start', () => {
    // 2-wide from x=5 to x=2: stamps at 5 (5,6), 3 (3,4) and 1 (1,2) to reach 2.
    expect(lineStroke(8, 1, 2, 1, { x: 5, y: 0 }, { x: 2, y: 0 })).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('places whole stamps that tile from the start', () => {
    const stamp = {
      width: 2,
      height: 2,
      cells: [{ metatileId: 1 }, { metatileId: 2 }, { metatileId: 3 }, { metatileId: 4 }]
    }
    const covered = lineStroke(10, 10, 2, 2, { x: 1, y: 1 }, { x: 6, y: 4 })
    const placed = new Map(
      tilePattern(stamp, covered, 10, 1, 1).map(({ index, value }) => [index, value.metatileId])
    )
    // Four whole stamps on the coarse staircase (0,0) (1,0) (1,1) (2,1).
    expect(covered).toHaveLength(16)
    for (const [x, y] of [
      [1, 1],
      [3, 1],
      [3, 3],
      [5, 3]
    ]) {
      expect(placed.get(y * 10 + x)).toBe(1)
      expect(placed.get(y * 10 + x + 1)).toBe(2)
      expect(placed.get((y + 1) * 10 + x)).toBe(3)
      expect(placed.get((y + 1) * 10 + x + 1)).toBe(4)
    }
  })
})
