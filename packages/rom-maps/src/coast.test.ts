import { describe, expect, it } from 'vitest'
import { keptByArea, makeAutotiler } from './autotile'
import { coastStyle, learnCoast, planFillToSketch, seaLines, sketchShores } from './coast'

/** Water (0), grass (1) and a tree (2); `neighbours` empty, as a fresh tile sense reads. */
const tiles = [
  {
    id: 0,
    material: 0,
    role: 'interior',
    tree: '',
    tag: '',
    surf: true,
    uses: 100,
    walk: 0,
    collision: 0,
    elevation: 1,
    neighbours: []
  },
  {
    id: 1,
    material: 1,
    role: 'interior',
    tree: '',
    tag: '',
    uses: 100,
    walk: 1,
    collision: 0,
    elevation: 3,
    neighbours: []
  },
  {
    id: 2,
    material: 2,
    role: 'interior',
    tree: 'stack',
    tag: '',
    uses: 100,
    walk: 0,
    collision: 1,
    elevation: 3,
    neighbours: []
  }
]
const side = { tiles, pairs: { right: [], down: [], downRight: [], downLeft: [] } }
const W = 6
const H = 5
const grid = (rows: string[]): Uint16Array =>
  Uint16Array.from(rows.join('').split(''), (c) => Number(c) | (c === '0' ? 1 << 12 : 3 << 12))

describe('fill to the sketch', () => {
  const coast = learnCoast([side, null])
  const tiler = makeAutotiler({ materials: [{}, {}, {}], tiles })
  const fill = (cells: Uint16Array, at: number): ReturnType<typeof planFillToSketch> =>
    planFillToSketch({ width: W, height: H, cells, at, material: 1, tiler, coast })

  it('fills water an outline closes, and nothing past its ring', () => {
    const cells = grid(['000000', '011110', '010010', '011110', '000000'])
    const plan = fill(cells, 2 * W + 2)
    expect(plan && 'edits' in plan && plan.pocket.slice().sort()).toEqual([14, 15])
    if (!plan || !('edits' in plan)) return
    for (const e of plan.edits)
      expect(Math.abs((e.index % W) - 2.5) <= 2 && Math.abs(Math.floor(e.index / W) - 2) <= 1).toBe(
        true
      )
  })

  it('refuses the open sea', () => {
    const cells = grid(['000000', '011110', '010010', '011110', '000000'])
    expect(fill(cells, 0)).toEqual({
      refused: "This water isn't enclosed — close the outline first."
    })
  })

  it('leaves land alone', () => {
    expect(fill(grid(['111111', '111111', '111111', '111111', '111111']), 7)).toBeNull()
  })
})

describe('an area stroke keeps what is drawn inside it', () => {
  it('keeps its own material and anything blocked; paints plain ground', () => {
    const cells = grid(['111111', '122221', '121121', '122221', '111111'])
    const all = [...cells.keys()]
    const kept = keptByArea({ width: W, cells, painted: all, material: 1, tiles })
    // Painting grass: the grass is already grass, the trees are blocked.
    expect(kept.size).toBe(all.length)
    const sand = keptByArea({ width: W, cells, painted: all, material: 9, tiles })
    // Painting another material: the trees stay, the grass the trees ring
    // round stays, the open grass is painted.
    expect([...sand].sort((a, b) => a - b)).toEqual([7, 8, 9, 10, 13, 14, 15, 16, 19, 20, 21, 22])
  })

  it('paints the one square pointed at, whatever it holds', () => {
    const cells = grid(['222222', '222222', '222222', '222222', '222222'])
    expect(keptByArea({ width: W, cells, painted: [8], material: 1, tiles }).size).toBe(0)
  })
})

/** The fixture's blocks and a cliff face (3): blocked, its material a mountain's. */
const face = {
  id: 3,
  material: 3,
  role: 'bottom',
  tree: '',
  tag: '',
  uses: 100,
  walk: 0,
  collision: 1,
  elevation: 3,
  neighbours: []
}
const withFace = { tiles: [...tiles, face], pairs: side.pairs }
const at = (x: number, y: number, width = W): number => y * width + x

describe('what is a sketch and what is a sea', () => {
  const coast = learnCoast([withFace, null])

  it('reads an outline with nothing in it as a pocket, and a sea with an island as a sea', () => {
    // 9×7: a grass ring on the sea, empty inside: a pocket.
    const outline = Uint16Array.from(
      ['000000000', '011111110', '010000010', '010000010', '010000010', '011111110', '000000000']
        .join('')
        .split(''),
      (c) => Number(c)
    )
    const shores = sketchShores(coast, { width: 9, height: 7, cells: outline })
    expect(shores.has(at(1, 1, 9))).toBe(true)
    // The same ring with an island in it: the water inside is a sea, and the
    // island's shore and the ring's are finished coast.
    const sea = outline.slice()
    sea[at(4, 3, 9)] = 1
    expect(sketchShores(coast, { width: 9, height: 7, cells: sea }).size).toBe(0)
  })

  it('reads a cliff line laid on the open sea as a line still to be finished', () => {
    const cells = grid(['000000', '000000', '033330', '000000', '000000'])
    const lines = seaLines(coast, { width: W, height: H, cells })
    expect([...lines].sort((a, b) => a - b)).toEqual([13, 14, 15, 16])
    // The land north of it drawn: the faces have ground across their high
    // side and are judged again.
    const land = grid(['111111', '111111', '133331', '000000', '000000'])
    expect(seaLines(coast, { width: W, height: H, cells: land }).size).toBe(0)
  })
})

describe("the map's own coast style", () => {
  const coast = learnCoast([withFace, null])

  it('counts what the map puts beside the water, by which sides are wet', () => {
    // Grass shore on the north of an island, faces on the south.
    const cells = grid(['000000', '011110', '011110', '033330', '000000'])
    const style = coastStyle(coast, { width: W, height: H, cells })
    // N wet (bit 1): ground; S wet (bit 2): the face; W/E-wet corners too.
    expect(style.get(1)?.get(-12)).toBe(2)
    expect(style.get(2)?.get(3)).toBe(2)
    // Left out: the squares asked to be skipped.
    const skipped = coastStyle(coast, { width: W, height: H, cells }, new Set([at(2, 1), at(3, 1)]))
    expect(skipped.get(1)).toBeUndefined()
  })
})

describe("the map's own placements are left out with its joins", () => {
  it('a block only the edited map uses is not evidence', () => {
    const rare = { ...face, id: 4, uses: 6 }
    const sense = { tiles: [...tiles, face, rare], pairs: side.pairs }
    const own = grid(['000000', '000000', '000000', '000000', '000000'])
    for (let i = 0; i < 6; i += 1) own[i] = 4 | (1 << 10)
    expect(learnCoast([sense, null]).cliffs).toContain(4)
    expect(learnCoast([sense, null], { width: W, height: H, cells: own }).cliffs).not.toContain(4)
  })

  it('does not judge a join against a block the tile sense cannot name', () => {
    // A face with a block of the other tileset below it, a join the pairs
    // never hold: seen as often as the bar asks, so never rough for it.
    const other = { ...tiles[1], id: 600 }
    const coast = learnCoast([withFace, { tiles: [other], pairs: side.pairs }])
    expect(coast.seen(3, 1, 600)).toBeGreaterThanOrEqual(2)
    expect(coast.seen(3, 1, 1)).toBe(0)
  })
})
