import { describe, expect, it } from 'vitest'
import {
  clearCliffs,
  inferHeights,
  learnHeights,
  planHeights,
  planStairs,
  settleSide,
  type HeightBlock
} from './heights'
import type { SenseGrid } from './tile-sense'

/**
 * A toy tileset and a document of maps that draw one hill the Gen 3 way —
 * rim on top, faces down the sides, a south face with stairs — so the
 * rule, the inference and the planner can be checked without a ROM.
 */
const GRASS = 1
const TREE = 2
const [FACE, BL, BR, LEFT, RIGHT, TOP, TL, TR] = [10, 11, 12, 13, 14, 15, 16, 17]
const [STAIR_L, STAIR_R] = [20, 21]

const block = (id: number, material: number, role: string, walk: number): HeightBlock => ({
  id,
  material,
  role,
  walk,
  uses: 20,
  collision: walk > 0.5 ? 0 : 1,
  elevation: 3,
  tag: ''
})
const TILES: HeightBlock[] = [
  block(GRASS, 0, 'interior', 1),
  block(TREE, 1, 'interior', 0),
  block(FACE, 2, 'bottom', 0),
  block(BL, 2, 'corner-bl', 0),
  block(BR, 2, 'corner-br', 0),
  block(LEFT, 2, 'left', 0),
  block(RIGHT, 2, 'right', 0),
  block(TOP, 2, 'top', 0),
  block(TL, 2, 'corner-tl', 0),
  block(TR, 2, 'corner-tr', 0),
  block(STAIR_L, 3, 'strip-h', 1),
  block(STAIR_R, 3, 'strip-h', 1)
]

const W = 20
const H = 14
const cell = (id: number): number => id | ((id === GRASS || id >= 20 ? 0 : 1) << 10) | (3 << 12)
const field = (): Uint16Array => new Uint16Array(W * H).fill(cell(GRASS))
const at = (x: number, y: number): number => y * W + x

/** A hill over x0..x1, y0..y1, drawn with every piece, stairs in its south face. */
function drawHill(cells: Uint16Array, x0: number, y0: number, x1: number, y1: number): void {
  for (let x = x0; x <= x1; x += 1) {
    cells[at(x, y0)] = cell(x === x0 ? TL : x === x1 ? TR : TOP)
    cells[at(x, y1)] = cell(x === x0 ? BL : x === x1 ? BR : FACE)
  }
  for (let y = y0 + 1; y < y1; y += 1) {
    cells[at(x0, y)] = cell(LEFT)
    cells[at(x1, y)] = cell(RIGHT)
  }
  cells[at(8, y1)] = cell(STAIR_L)
  cells[at(9, y1)] = cell(STAIR_R)
}

const documentMaps = (): SenseGrid[] =>
  Array.from({ length: 10 }, () => {
    const cells = field()
    drawHill(cells, 4, 3, 13, 9)
    return { width: W, height: H, cells }
  })

const sense = learnHeights({ tiles: TILES, grids: documentMaps() })
const hillLevels = (x0 = 4, y0 = 3, x1 = 13, y1 = 9): Int16Array => {
  const levels = new Int16Array(W * H)
  for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) levels[at(x, y)] = 1
  return levels
}
const apply = (cells: Uint16Array, edits: { index: number; metatileId: number; collision: number; elevation: number }[]): Uint16Array => {
  const out = cells.slice()
  for (const e of edits) out[e.index] = e.metatileId | (e.collision << 10) | (e.elevation << 12)
  return out
}

describe('Heights', () => {
  it('learns the cliff and the stairs from the maps, not from ids', () => {
    expect([...sense.cliff].sort((a, b) => a - b)).toEqual([10, 11, 12, 13, 14, 15, 16, 17])
    expect([...sense.stairs].sort((a, b) => a - b)).toEqual([STAIR_L, STAIR_R])
    expect(sense.stairsWidth).toBe(2)
  })

  it('reads a hill as one level above the field, cliff on the high side', () => {
    const map = documentMaps()[0]
    const read = inferHeights(map, sense)
    expect(read.ambiguities).toEqual([])
    expect([...read.levels]).toEqual([...hillLevels()])
    expect(read.cliff[at(4, 3)]).toBe(1)
    expect(read.stairs[at(8, 9)]).toBe(1)
  })

  it('draws the same hill on an empty field, and reads it back', () => {
    const empty = { width: W, height: H, cells: field() }
    const plan = planHeights(empty, sense, hillLevels())
    expect(plan.problems).toEqual([])
    const drawn = apply(empty.cells, plan.edits)
    const want = documentMaps()[0].cells
    // Everything but the stairs, which levels alone do not ask for.
    for (let i = 0; i < W * H; i += 1)
      if (i !== at(8, 9) && i !== at(9, 9)) expect(drawn[i] & 0x3ff).toBe(want[i] & 0x3ff)
    // Walls only: cliff pieces collision 1, the field untouched at level 3.
    for (const e of plan.edits) expect([e.collision, e.elevation]).toEqual([1, 3])
    expect([...inferHeights({ ...empty, cells: drawn }, sense).levels]).toEqual([...hillLevels()])
  })

  it('makes no edit when the levels did not change', () => {
    const map = documentMaps()[0]
    expect(planHeights(map, sense, inferHeights(map, sense).levels).edits).toEqual([])
  })

  it('redraws only near what changed, and a receding cliff leaves ground', () => {
    const map = documentMaps()[0]
    // Pull the hill's east side in by three columns.
    const levels = hillLevels(4, 3, 10, 9)
    const changed = [...Array(W * H).keys()].filter((i) => levels[i] !== hillLevels()[i])
    const plan = planHeights(map, sense, levels, changed)
    for (const e of plan.edits) {
      const x = e.index % W
      expect(x).toBeGreaterThanOrEqual(11 - 3)
    }
    const drawn = apply(map.cells, plan.edits)
    expect(drawn[at(13, 5)] & 0x3ff).toBe(GRASS)
    expect((drawn[at(13, 5)] >> 10) & 3).toBe(0)
    expect(drawn[at(10, 5)] & 0x3ff).toBe(RIGHT)
    expect(drawn[at(10, 3)] & 0x3ff).toBe(TR)
    // The west side was never in reach.
    expect(drawn[at(4, 5)]).toBe(map.cells[at(4, 5)])
  })

  it('adds stairs across a south face and takes them away again', () => {
    const empty = { width: W, height: H, cells: field() }
    const hill = apply(empty.cells, planHeights(empty, sense, hillLevels()).edits)
    const added = planStairs({ ...empty, cells: hill }, sense, hillLevels(), at(8, 9))
    expect(added.problems).toEqual([])
    const withStairs = apply(hill, added.edits)
    expect([withStairs[at(8, 9)] & 0x3ff, withStairs[at(9, 9)] & 0x3ff]).toEqual([STAIR_L, STAIR_R])
    expect((withStairs[at(8, 9)] >> 10) & 3).toBe(0)
    const removed = planStairs({ ...empty, cells: withStairs }, sense, hillLevels(), at(9, 9))
    expect([...apply(withStairs, removed.edits)].map((c) => c & 0x3ff)).toEqual([...hill].map((c) => c & 0x3ff))
    // A corner is no place for stairs.
    expect(planStairs({ ...empty, cells: hill }, sense, hillLevels(), at(4, 3)).problems[0]?.kind).toBe(
      'no-stairs-here'
    )
  })

  it('keeps trees: a level change behind a forest draws no cliff into it', () => {
    const cells = field()
    for (let y = 0; y < H; y += 1) for (let x = 14; x < W; x += 1) cells[at(x, y)] = cell(TREE)
    const levels = hillLevels(4, 3, 19, 9)
    const plan = planHeights({ width: W, height: H, cells }, sense, levels)
    for (const e of plan.edits) expect(e.index % W).toBeLessThan(14)
  })

  it('clears every cliff square to the ground beside it', () => {
    const map = documentMaps()[0]
    const cleared = clearCliffs(map, sense, inferHeights(map, sense).levels)
    for (let i = 0; i < W * H; i += 1) expect(sense.cliff.has(cleared[i] & 0x3ff)).toBe(false)
    expect(cleared[at(4, 3)] & 0x3ff).toBe(GRASS)
  })

  it('takes a person\'s answer over the pieces: a band whose ends the ground walks round', () => {
    // A south face across most of the field; the ground goes round its east
    // end, so the pieces alone cannot make its sides two terraces.
    const cells = field()
    for (let x = 0; x < 14; x += 1) cells[at(x, 7)] = cell(FACE)
    const map = { width: W, height: H, cells }
    const before = inferHeights(map, sense)
    expect(before.levels[at(3, 3)]).toBe(before.levels[at(3, 11)])
    const answers = settleSide([], 5, 7, 'N')
    const after = inferHeights(map, sense, answers)
    expect(after.levels[at(3, 3)] - after.levels[at(3, 11)]).toBe(1)
    // Answering again replaces the earlier answer for that square.
    expect(settleSide(answers, 5, 7, 'S')).toEqual([{ x: 5, y: 7, high: 'S' }])
    const flipped = inferHeights(map, sense, settleSide(answers, 5, 7, 'S'))
    expect(flipped.levels[at(3, 11)] - flipped.levels[at(3, 3)]).toBe(1)
  })
})
