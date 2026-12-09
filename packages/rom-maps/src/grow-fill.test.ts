import { describe, expect, it } from 'vitest'
import { commonestWalkable, growGrid } from './grow-fill'

/** Collision 1 in the cell word. */
const BLOCKED = 0x0400
const GRASS = 0x3001
const PATH = 0x3002
const TREE = BLOCKED | 0x0010

describe('growGrid', () => {
  // 3×2:  grass path tree
  //       grass grass grass
  const old = Uint16Array.from([GRASS, PATH, TREE, GRASS, GRASS, GRASS])

  it('repeats the edge a map grew from when it walks', () => {
    const grown = growGrid(old, 3, 2, 3, 4)
    // The two new rows repeat the old bottom row.
    expect([...grown.slice(6)]).toEqual([GRASS, GRASS, GRASS, GRASS, GRASS, GRASS])
  })

  it('takes the commonest walkable cell where the edge is blocked', () => {
    // Grown up by one (anchored bottom): the new top row repeats grass, path,
    // and — for the tree — the map's commonest walkable cell, grass.
    const grown = growGrid(old, 3, 2, 3, 3, { dx: 0, dy: 1 })
    expect([...grown.slice(0, 3)]).toEqual([GRASS, PATH, GRASS])
    expect([...grown.slice(3)]).toEqual([...old])
  })

  it('fills a new corner from the old corner', () => {
    const grown = growGrid(old, 3, 2, 4, 3)
    expect(grown[2 * 4 + 3]).toBe(GRASS) // (3, 2): the new corner, grown from (2, 1)
    expect(grown[3]).toBe(GRASS) // (3, 0): right of the tree, which is blocked
  })

  it('keeps everything when the size does not change', () => {
    expect([...growGrid(old, 3, 2, 3, 2)]).toEqual([...old])
  })

  it('falls back to the commonest cell when nothing walks', () => {
    expect(commonestWalkable(Uint16Array.from([TREE, TREE, BLOCKED]))).toBe(TREE)
  })
})
