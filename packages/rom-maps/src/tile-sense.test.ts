import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { encodeMapCell } from './map-grid'
import {
  behaviorTag,
  learnTileSense,
  mergeSplitMaterials,
  roleFromShares,
  tilesetFingerprint,
  type SenseGrid,
  type SenseTile
} from './tile-sense'
import { EMERALD_GENERAL_FINGERPRINT, EMERALD_GENERAL_TILES } from './tile-sense-emerald'

// A 9-slice "path" (ids 10..18, laid out like a numpad) on a "grass" field (id 1)
// that also holds solid tree lines (id 40) and water (id 50), so the grass's
// border is shared out the way it is on a real route.
const SLICE = [
  [10, 11, 12],
  [13, 14, 15],
  [16, 17, 18]
]
function field(
  width: number,
  height: number,
  rects: [number, number, number, number][]
): SenseGrid {
  const ids = new Array(width * height).fill(1)
  const solid = new Set<number>()
  for (let x = 0; x < width; x += 1) {
    ids[x] = 40
    ids[(height - 1) * width + x] = 50
    solid.add(x)
  }
  for (let y = 0; y < height; y += 1) {
    ids[y * width] = 40
    ids[y * width + width - 1] = 50
    solid.add(y * width)
  }
  for (const [x0, y0, w, h] of rects) {
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const row = y === 0 ? 0 : y === h - 1 ? 2 : 1
        const col = x === 0 ? 0 : x === w - 1 ? 2 : 1
        ids[(y0 + y) * width + x0 + x] = SLICE[row][col]
      }
    }
  }
  return {
    width,
    height,
    cells: Uint16Array.from(ids, (id, i) =>
      encodeMapCell({ metatileId: id, collision: solid.has(i) || id === 50 ? 1 : 0, elevation: 3 })
    )
  }
}

describe('roleFromShares', () => {
  it('reads one open side as an edge and two as a corner', () => {
    expect(roleFromShares([0.1, 1, 1, 1, 1, 1, 1, 1])).toBe('top')
    expect(roleFromShares([0.1, 1, 0.1, 1, 0, 1, 1, 1])).toBe('corner-tl')
    expect(roleFromShares([0, 0, 1, 1, 1, 1, 1, 1])).toBe('strip-h')
  })
  it('finds an inside corner from a single open diagonal', () => {
    expect(roleFromShares([1, 1, 1, 1, 0.1, 1, 1, 1])).toBe('inner-tl')
  })
  it('calls a background with no clearly open side the inside of its material', () => {
    // Plain grass: every side is 40-60% grass, the rest spread over many things.
    expect(roleFromShares([0.5, 0.55, 0.45, 0.6, 0.5, 0.5, 0.5, 0.5])).toBe('interior')
  })
})

describe('behaviorTag', () => {
  it('names what a player can do', () => {
    expect(behaviorTag('MB_JUMP_WEST')).toBe('ledge, jump west')
    expect(behaviorTag('MB_JUMP_SOUTHWEST')).toBe('ledge corner, not jumpable')
    expect(behaviorTag('MB_HORIZONTAL_RAIL')).toBe('Acro Bike rail')
    expect(behaviorTag('MB_MUDDY_SLOPE')).toBe('Mach Bike slope')
    expect(behaviorTag('MB_NORMAL')).toBe('')
  })
})

describe('learnTileSense', () => {
  const grids = [
    field(30, 20, [
      [2, 2, 6, 4],
      [12, 3, 8, 5],
      [3, 10, 5, 7],
      [20, 11, 7, 6]
    ]),
    field(24, 24, [
      [1, 1, 10, 3],
      [5, 8, 4, 9],
      [14, 14, 8, 8]
    ])
  ]
  const sense = learnTileSense({
    grids,
    first: 0,
    count: 512,
    fingerprint: 0,
    behaviorName: () => ''
  })
  const tile = (id: number): SenseTile => sense.tiles.find((t) => t.id === id)!

  it('separates the path from the field it is painted on', () => {
    expect(sense.source).toBe('learned')
    expect(tile(14).material).not.toBe(tile(1).material)
    for (const id of [11, 13, 17]) expect(tile(id).material).toBe(tile(14).material)
  })

  it('reads the edges and the fill of the path from placement alone', () => {
    expect(tile(11).role).toBe('top')
    expect(tile(13).role).toBe('left')
    expect(tile(14).role).toBe('interior')
    expect(tile(17).role).toBe('bottom')
    // Not asserted: corners and the far column. A corner touches the outside on
    // five of its eight sides, so placement alone often files it with the
    // outside; on retail this is the main gap left in learning mode (see
    // tile-sense.rom.test.ts), and it needs the art to settle.
  })

  it('counts uses and walkability per block', () => {
    expect(tile(1).walk).toBe(1)
    expect(sense.cellsRead).toBe(30 * 20 + 24 * 24)
  })
})

describe('mergeSplitMaterials', () => {
  // Blocks 0-1 and 2-3 are the left and right halves of one solid material:
  // each half's main neighbour is the other. Blocks 4-5 are walkable water
  // beside the right half, and blocks 6-7 more water elsewhere.
  const count = 8
  const right = new Float64Array(count * count)
  const down = new Float64Array(count * count)
  const link = (a: number, b: number, w: number): number => (right[a * count + b] = w)
  link(0, 2, 30)
  link(1, 3, 30) // left half, then right half
  link(3, 4, 10) // right half, then water
  link(4, 6, 30)
  link(5, 7, 30) // water, then water
  const freq = Float64Array.from([30, 30, 30, 30, 30, 30, 30, 30])
  const walk = Float64Array.from([0, 0, 0, 0, 30, 30, 30, 30])
  const groups = new Map([
    [0, 0],
    [1, 0],
    [2, 1],
    [3, 1],
    [4, 2],
    [5, 2],
    [6, 3],
    [7, 3]
  ])

  it('joins two halves of one material and leaves a different neighbour alone', () => {
    const merged = mergeSplitMaterials(groups, count, right, down, freq, walk, 0.25)
    expect(merged.get(2)).toBe(merged.get(0))
    expect(merged.get(4)).not.toBe(merged.get(2))
  })

  it('never merges a background that is mostly one block', () => {
    const grassy = Float64Array.from([300, 1, 30, 30, 30, 30, 30, 30])
    const merged = mergeSplitMaterials(groups, count, right, down, grassy, walk, 0.25)
    expect(merged.get(2)).not.toBe(merged.get(0))
  })
})

describe('the verified table', () => {
  it('keeps the calls the repo owner made', () => {
    const row = (id: number): (typeof EMERALD_GENERAL_TILES)[number] =>
      EMERALD_GENERAL_TILES.find((r) => r[0] === id)!
    expect(row(191)[2]).toBe('top')
    expect(row(239)[2]).toBe('right')
    expect(row(416)[2]).toBe('bottom')
    expect(row(479)[3]).toBe('stack')
    expect(row(262)[4]).toBe('ledge, jump west, bottom end')
    expect(row(232)[4]).toMatch(/Mach Bike slope/)
  })

  // The fingerprint has to match what both backends compute from real bytes.
  const general = join(__dirname, '../../../../pokeemerald-reference/data/tilesets/primary/general')
  it.skipIf(!existsSync(general))('matches the retail gTileset_General bytes', () => {
    const fp = tilesetFingerprint(
      readFileSync(join(general, 'metatiles.bin')),
      readFileSync(join(general, 'metatile_attributes.bin'))
    )
    expect(fp).toBe(EMERALD_GENERAL_FINGERPRINT)
  })
})
