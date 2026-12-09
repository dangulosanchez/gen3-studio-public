import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { makeAutotiler, planMaterialPaint } from './autotile'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { encodeMapCell, readMapGrid } from './map-grid'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { readMapIndex } from './map-index'
import { readTilesetPair } from './map-image'
import { learnTileSense, tilesetFingerprint } from './tile-sense'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The material brush before the tile-level step (main at 3941b75, measured by
 * these same tests): % of squares back as the block Game Freak drew.
 */
const RECONSTRUCTION_BEFORE = new Map<string, number>([
  ['overall', 74.1],
  ['Open ocean', 94.2],
  ['Mountain and cliff', 46.7],
  ['Ground details', 84.5],
  ['Small trees (dense forest)', 56.1],
  ['Big trees', 39.1],
  ['Shallows', 81.7],
  ['Ocean rocks and currents', 95.7],
  ['Sand path', 93.7],
  ['Tall grass', 95.2],
  ['Beach and shoreline', 91.4],
  ['Deep water', 80.9],
  ['Long grass and puddles', 86.7],
  ['Pale stone ground', 72.4],
  ['Pond and its banks', 90.7],
  ['Town grass', 96.9],
  ['White walls', 90.6],
  ['Pokémon Center and Mart', 46.8],
  ['Waterfall', 89],
  ['Stairs', 98],
  ['Dirt patches', 68.3],
  ['Red-roof houses', 69.7],
  ['Gym and large buildings', 42.9],
  ['Acro Bike rails', 80.2],
  ['Not in the verified table', 90.5],
  ['Planters', 73.1]
])
/** What the brush measures now, less half a point, for the materials it was rebuilt for. */
const RECONSTRUCTION_FLOOR = new Map<string, number>([
  ['overall', 83.2],
  ['Big trees', 86.2],
  ['Small trees (dense forest)', 66.8],
  ['Mountain and cliff', 58.9]
])
const HOLES_BEFORE = new Map<string, number>([
  ['overall', 75.2],
  ['Open ocean', 99.7],
  ['Mountain and cliff', 45.2],
  ['Small trees (dense forest)', 40.2],
  ['Big trees', 25.8],
  ['Ground details', 73.1],
  ['Beach and shoreline', 98.1],
  ['Deep water', 100],
  ['Pond and its banks', 100],
  ['Waterfall', 100]
])
const HOLES_FLOOR = new Map<string, number>([
  ['overall', 84.5],
  ['Big trees', 87.5],
  ['Small trees (dense forest)', 92.8],
  ['Mountain and cliff', 57.4]
])

describe.skipIf(!romPath)('the material brush on retail Emerald', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
  const profile = EMERALD_US_MAP_PROFILE
  const layouts = readMapLayoutTable(rom, profile).layouts.filter((l) => l !== null)
  const outdoor = layouts.find(
    (l) => (readTilesetPair(rom, l, profile).primary?.metatileCount ?? 0) >= 256
  )!
  const primary = readTilesetPair(rom, outdoor, profile).primary!
  const bytes = (at: number, n: number): Uint8Array => rom.readBytes(at - 0x08000000, n)
  const sense = learnTileSense({
    grids: layouts
      .filter((l) => l.primaryTileset === outdoor.primaryTileset)
      .map((l) => readMapGrid(rom, l).grid)
      .filter((g) => g !== null)
      .map((g) => ({ width: g.width, height: g.height, cells: g.cells })),
    first: 0,
    count: 512,
    fingerprint: tilesetFingerprint(
      bytes(primary.tileset.metatiles, 512 * 16),
      bytes(primary.tileset.metatileAttributes, 512 * 2)
    ),
    behaviorName: () => ''
  })
  const tiler = makeAutotiler(sense)
  const sand = sense.materials.findIndex((m) => m.name === 'Sand path')
  const grassBlock = 1
  const grass = tiler.materialOf(grassBlock)

  // A 10×8 field of plain grass.
  const W = 10
  const H = 8
  const field = (): Uint16Array =>
    new Uint16Array(W * H).fill(
      encodeMapCell({ metatileId: grassBlock, collision: 0, elevation: 3 })
    )
  const rect = (x0: number, y0: number, w: number, h: number): number[] => {
    const out: number[] = []
    for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) out.push(y * W + x)
    return out
  }
  const apply = (cells: Uint16Array, edits: ReturnType<typeof planMaterialPaint>): Uint16Array => {
    const next = cells.slice()
    for (const e of edits)
      next[e.index] = encodeMapCell({
        metatileId: e.metatileId,
        collision: e.collision,
        elevation: e.elevation
      })
    return next
  }
  const blockAt = (cells: Uint16Array, x: number, y: number): number => cells[y * W + x] & 0x3ff

  type Plan = typeof planMaterialPaint
  const outdoorGrids = layouts
    .filter((l) => l.primaryTileset === outdoor.primaryTileset)
    .map((l) => readMapGrid(rom, l).grid)
    .filter((g) => g !== null)

  /**
   * Reconstruction: on every retail outdoor map, each material in turn has all
   * its squares thrown away and painted again in one stroke, the rest of the
   * map left as it is — what a mapper repainting that whole material would
   * get. Counts, per material, the squares that come back as the block Game
   * Freak drew: [right, of].
   */
  const reconstruct = (plan: Plan, brush: typeof tiler): Map<number, [number, number]> => {
    const score = new Map<number, [number, number]>()
    for (const grid of outdoorGrids) {
      const byMaterial = new Map<number, number[]>()
      grid.cells.forEach((cell, i) => {
        const m = brush.materialOf(cell & 0x3ff)
        if (m >= 0) byMaterial.set(m, [...(byMaterial.get(m) ?? []), i])
      })
      for (const [material, painted] of byMaterial) {
        const { width, height, cells } = grid
        const got = new Map(
          plan({ width, height, cells, painted, material, tiler: brush }).map((e) => [
            e.index,
            e.metatileId
          ])
        )
        const s = score.get(material) ?? [0, 0]
        for (const i of painted) {
          s[1] += 1
          if (got.get(i) === (cells[i] & 0x3ff)) s[0] += 1
        }
        score.set(material, s)
      }
    }
    return score
  }

  /**
   * Holes: every 6×6 square of a map that is all one material is cleared to
   * grass and painted back as a fresh stroke, the material round it left as
   * it is — mending a forest or a hillside. Scores the 36 squares.
   */
  const holes = (plan: Plan, brush: typeof tiler): Map<number, [number, number]> => {
    const score = new Map<number, [number, number]>()
    for (const grid of outdoorGrids) {
      const { width, height } = grid
      for (let y0 = 1; y0 + 7 <= height; y0 += 6)
        for (let x0 = 1; x0 + 7 <= width; x0 += 6) {
          const square: number[] = []
          for (let y = y0; y < y0 + 6; y += 1)
            for (let x = x0; x < x0 + 6; x += 1) square.push(y * width + x)
          const material = brush.materialOf(grid.cells[square[0]] & 0x3ff)
          if (
            material < 0 ||
            square.some((i) => brush.materialOf(grid.cells[i] & 0x3ff) !== material)
          )
            continue
          const cells = grid.cells.slice()
          for (const i of square)
            cells[i] = encodeMapCell({ metatileId: grassBlock, collision: 0, elevation: 3 })
          const got = new Map(
            plan({ width, height, cells, painted: square, material, tiler: brush }).map((e) => [
              e.index,
              e.metatileId
            ])
          )
          const s = score.get(material) ?? [0, 0]
          for (const i of square) {
            s[1] += 1
            if (got.get(i) === (grid.cells[i] & 0x3ff)) s[0] += 1
          }
          score.set(material, s)
        }
    }
    return score
  }

  const table = (score: Map<number, [number, number]>): Map<string, number> => {
    const out = new Map<string, number>()
    let hit = 0
    let all = 0
    for (const [m, [h, n]] of [...score].sort((a, b) => b[1][1] - a[1][1])) {
      hit += h
      all += n
      out.set(sense.materials[m].name, Math.round((1000 * h) / n) / 10)
    }
    return new Map([['overall', Math.round((1000 * hit) / all) / 10], ...out])
  }
  const show = (
    title: string,
    before: ReadonlyMap<string, number>,
    after: Map<string, number>
  ): void =>
    console.log(
      `${title}\n` +
        [...after]
          .map(
            ([name, v]) => `${name.padEnd(28)} ${String(before.get(name) ?? '').padStart(5)} → ${v}`
          )
          .join('\n')
    )

  it('reconstructs retail maps block for block', () => {
    const after = table(reconstruct(planMaterialPaint, tiler))
    show('reconstruction, % block for block (before → after)', RECONSTRUCTION_BEFORE, after)
    for (const [name, was] of RECONSTRUCTION_BEFORE)
      expect(after.get(name), name).toBeGreaterThanOrEqual(was - 1)
    for (const [name, floor] of RECONSTRUCTION_FLOOR)
      expect(after.get(name), name).toBeGreaterThanOrEqual(floor)
  })

  it('mends holes in forests and hillsides in step with what is round them', () => {
    const after = table(holes(planMaterialPaint, tiler))
    show('holes, % block for block (before → after)', HOLES_BEFORE, after)
    for (const [name, was] of HOLES_BEFORE)
      expect(after.get(name), name).toBeGreaterThanOrEqual(was - 1)
    for (const [name, floor] of HOLES_FLOOR)
      expect(after.get(name), name).toBeGreaterThanOrEqual(floor)
  })

  /**
   * Forest repaint: every connected forest of big trees (eight squares or
   * more) on every retail outdoor map is cleared to grass and painted back as
   * one fresh stroke — the forest a mapper draws, with the map round it as
   * Game Freak left it. Counts the squares back as Game Freak's block, and the
   * squares the stroke wrote outside the forest (trees grown onto the grass
   * round it, or onto a house wall: the latter is what this caught).
   *
   * Before (main at 47f8c33): 70.5% back, 833 written outside.
   */
  it('paints a whole retail forest back from its outline', () => {
    const trees = sense.materials.findIndex((m) => m.name === 'Big trees')
    let right = 0
    let all = 0
    let outside = 0
    for (const grid of outdoorGrids) {
      const { width, height } = grid
      const seen = new Set<number>()
      for (let s = 0; s < grid.cells.length; s += 1) {
        if (seen.has(s) || tiler.materialOf(grid.cells[s] & 0x3ff) !== trees) continue
        const forest: number[] = []
        const queue = [s]
        seen.add(s)
        while (queue.length) {
          const i = queue.pop()!
          forest.push(i)
          const x = i % width
          for (const j of [i - width, i + width, x ? i - 1 : -1, x < width - 1 ? i + 1 : -1])
            if (
              j >= 0 &&
              j < grid.cells.length &&
              !seen.has(j) &&
              tiler.materialOf(grid.cells[j] & 0x3ff) === trees
            ) {
              seen.add(j)
              queue.push(j)
            }
        }
        if (forest.length < 8) continue
        const cells = grid.cells.slice()
        for (const i of forest)
          cells[i] = encodeMapCell({ metatileId: grassBlock, collision: 0, elevation: 3 })
        const edits = planMaterialPaint({
          width,
          height,
          cells,
          painted: forest,
          material: trees,
          tiler
        })
        const got = new Map(edits.map((e) => [e.index, e.metatileId]))
        const inside = new Set(forest)
        for (const i of forest) if (got.get(i) === (grid.cells[i] & 0x3ff)) right += 1
        all += forest.length
        outside += edits.filter(
          (e) => !inside.has(e.index) && e.metatileId !== (grid.cells[e.index] & 0x3ff)
        ).length
      }
    }
    const share = Math.round((1000 * right) / all) / 10
    console.log(
      `forest repaint: ${share}% of ${all} squares back (was 70.5), ${outside} written outside (was 833)`
    )
    expect(share).toBeGreaterThanOrEqual(76.5)
    expect(outside).toBeLessThanOrEqual(382)
  })

  /**
   * How high mountains and small trees could go. For every square, the block
   * Game Freak drew most often given its eight neighbours' materials and the
   * blocks across its four sides that are not its own material — the most a
   * rule reading exactly that could score, fitted to the very maps it is
   * scored on, so a generous ceiling. The brush reads that and more (the
   * blocks it paints beside each other), and still sits under it, because a
   * hill's inner terraces and the two ways of drawing a small tree are not in
   * what surrounds the square.
   */
  it('sits near the ceiling of what surrounds a square can tell', () => {
    const best = new Map<string, Map<number, number>>()
    const cellsOf = new Map<number, number>()
    for (const grid of outdoorGrids) {
      const { width, height, cells } = grid
      for (let y = 0; y < height; y += 1)
        for (let x = 0; x < width; x += 1) {
          const b = cells[y * width + x] & 0x3ff
          const m = tiler.materialOf(b)
          if (m < 0) continue
          cellsOf.set(m, (cellsOf.get(m) ?? 0) + 1)
          const key = [
            m,
            ...[
              [0, -1],
              [0, 1],
              [-1, 0],
              [1, 0],
              [-1, -1],
              [1, -1],
              [-1, 1],
              [1, 1]
            ].map(([dx, dy], k) => {
              const nx = x + dx
              const ny = y + dy
              if (nx < 0 || ny < 0 || nx >= width || ny >= height) return 'x'
              const n = cells[ny * width + nx] & 0x3ff
              const nm = tiler.materialOf(n)
              return k < 4 && nm !== m ? `${nm}:${n}` : String(nm)
            })
          ].join(',')
          const t = best.get(key) ?? new Map<number, number>()
          t.set(b, (t.get(b) ?? 0) + 1)
          best.set(key, t)
        }
    }
    const ceiling = new Map<number, number>()
    for (const [key, t] of best) {
      const m = Number(key.split(',')[0])
      ceiling.set(m, (ceiling.get(m) ?? 0) + Math.max(...t.values()))
    }
    const brush = table(reconstruct(planMaterialPaint, tiler))
    for (const name of ['Mountain and cliff', 'Small trees (dense forest)']) {
      const m = sense.materials.findIndex((x) => x.name === name)
      const top = Math.round((1000 * ceiling.get(m)!) / cellsOf.get(m)!) / 10
      console.log(`${name}: brush ${brush.get(name)}%, ceiling ${top}%`)
      expect(brush.get(name)!).toBeGreaterThan(top - 6)
    }
  })

  /** Paints `rows` ('#' painted) of `name` onto a 16×12 grass field. */
  const paintShape = (name: string, rows: readonly string[]): Uint16Array => {
    const width = 16
    const cells = new Uint16Array(width * 12).fill(
      encodeMapCell({ metatileId: grassBlock, collision: 0, elevation: 3 })
    )
    const painted: number[] = []
    rows.forEach((r, y) => [...r].forEach((c, x) => c === '#' && painted.push(y * width + x)))
    const material = sense.materials.findIndex((m) => m.name === name)
    for (const e of planMaterialPaint({ width, height: 12, cells, painted, material, tiler }))
      cells[e.index] = e.metatileId
    return cells
  }
  const BLOB = [
    '................',
    '....######......',
    '...########.....',
    '..##########....',
    '..###########...',
    '..###########...',
    '...#########....',
    '....#######.....',
    '......###.......'
  ]
  const ELL = [
    '................',
    '..####..........',
    '..####..........',
    '..####..........',
    '..####..........',
    '..##########....',
    '..##########....',
    '..##########....'
  ]

  it('paints a forest in whole trees: every left half has its right half beside it', () => {
    const trees = sense.materials.findIndex((m) => m.name === 'Big trees')
    for (const shape of [BLOB, ELL]) {
      const cells = paintShape('Big trees', shape)
      for (let i = 0; i < cells.length; i += 1) {
        const id = cells[i] & 0x3ff
        if (tiler.materialOf(id) !== trees) continue
        const half = tiler.half(id)
        expect(half, `block ${id} at ${i}`).not.toBeNull()
        const partner = cells[half === 0 ? i + 1 : i - 1] & 0x3ff
        expect(tiler.half(partner), `partner of ${id} at ${i}`).toBe(half === 0 ? 1 : 0)
      }
      // Trunks only under a crown with a trunk (468/469), never under 476/477.
      for (let i = 16; i < cells.length; i += 1)
        if ([484, 485, 486, 487].includes(cells[i] & 0x3ff))
          expect([468, 469, 470, 471]).toContain(cells[i - 16] & 0x3ff)
    }
  })

  it('paints a hill as one plateau: one rim along the top, one face along the bottom', () => {
    const cells = paintShape('Mountain and cliff', ELL)
    const at = (x: number, y: number): number => cells[y * 16 + x] & 0x3ff
    // The top edge of both arms is one block, the inside bend aside.
    const rim = at(3, 1)
    expect([at(4, 1), at(7, 5), at(8, 5), at(9, 5), at(10, 5)]).toEqual([rim, rim, rim, rim, rim])
    // The bottom edge is one face block, and the inside is plain plateau.
    const face = at(3, 7)
    for (let x = 3; x < 11; x += 1) expect(at(x, 7)).toBe(face)
    const top = at(3, 2)
    for (const [x, y] of [
      [4, 3],
      [3, 6],
      [6, 6],
      [10, 6]
    ])
      expect(at(x, y)).toBe(top)
  })

  it('lays the sand path nine-slice round a painted rectangle', () => {
    const cells = apply(
      field(),
      planMaterialPaint({
        width: W,
        height: H,
        cells: field(),
        painted: rect(2, 2, 5, 4),
        material: sand,
        tiler
      })
    )
    expect([blockAt(cells, 2, 2), blockAt(cells, 4, 2), blockAt(cells, 6, 2)]).toEqual([
      280, 281, 282
    ])
    expect([blockAt(cells, 2, 3), blockAt(cells, 4, 3), blockAt(cells, 6, 3)]).toEqual([
      288, 289, 290
    ])
    expect([blockAt(cells, 2, 5), blockAt(cells, 4, 5), blockAt(cells, 6, 5)]).toEqual([
      296, 297, 298
    ])
    // The grass round it is left alone: the path's edges carry the border.
    expect(blockAt(cells, 1, 1)).toBe(grassBlock)
    expect(blockAt(cells, 7, 6)).toBe(grassBlock)
  })

  it('settles a stroke painted one square at a time, as a brush drag does', () => {
    let cells = field()
    for (const i of rect(2, 2, 5, 4))
      cells = apply(
        cells,
        planMaterialPaint({ width: W, height: H, cells, painted: [i], material: sand, tiler })
      )
    expect([blockAt(cells, 2, 2), blockAt(cells, 4, 2), blockAt(cells, 6, 2)]).toEqual([
      280, 281, 282
    ])
    expect([blockAt(cells, 2, 3), blockAt(cells, 4, 3), blockAt(cells, 6, 3)]).toEqual([
      288, 289, 290
    ])
    expect([blockAt(cells, 2, 5), blockAt(cells, 4, 5), blockAt(cells, 6, 5)]).toEqual([
      296, 297, 298
    ])
  })

  it('leaves the art round a stroke on a real map alone: Route 101 keeps its ledge', () => {
    const table = readMapLayoutTable(rom, profile)
    const route101 = layoutForMap(
      table,
      readMapIndex(rom, profile).get({ group: 0, number: 16 })!.header
    )!
    const grid = readMapGrid(rom, route101).grid!
    const painted: number[] = []
    for (let y = 2; y < 6; y += 1) for (let x = 6; x < 11; x += 1) painted.push(y * grid.width + x)
    const edits = planMaterialPaint({
      width: grid.width,
      height: grid.height,
      cells: grid.cells,
      painted,
      material: sand,
      tiler
    })
    // Every edit is inside the stroke; the ledge row under it (y = 6) is untouched.
    expect(edits.filter((e) => !painted.includes(e.index))).toEqual([])
  })

  it('re-edges the path when grass is painted back over its bottom row', () => {
    const path = apply(
      field(),
      planMaterialPaint({
        width: W,
        height: H,
        cells: field(),
        painted: rect(2, 2, 5, 4),
        material: sand,
        tiler
      })
    )
    const cut = apply(
      path,
      planMaterialPaint({
        width: W,
        height: H,
        cells: path,
        painted: rect(2, 5, 5, 1),
        material: grass,
        tiler
      })
    )
    expect(blockAt(cut, 4, 5)).toBe(grassBlock)
    expect([blockAt(cut, 2, 4), blockAt(cut, 4, 4), blockAt(cut, 6, 4)]).toEqual([296, 297, 298])
  })
})
