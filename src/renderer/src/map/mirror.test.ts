import { describe, expect, it } from 'vitest'
import { decodeMetatileAttributes, decodeTilemapEntry, type Metatile } from '@gen3/rom-maps'
import { buildTwinTable, mirrorPattern } from './mirror'
import type { PaintPattern } from './tools'

/**
 * Twins found from pixels, on a six-block tileset small enough to reason about.
 *
 * Each 8×8 tile is drawn from a function of (x, y) to a palette index, so a
 * test reads as the picture it makes rather than as packed nibbles.
 */

type Picture = (x: number, y: number) => number

const TILES: readonly Picture[] = [
  () => 0, // 0: empty — transparent on the top layer
  (x) => (x < 4 ? 1 : 2), // 1: red left, green right
  () => 1, // 2: solid red
  (_x, y) => (y < 4 ? 1 : 2), // 3: red top, green bottom
  (x) => (x < 4 ? 2 : 1), // 4: tile 1's pixels, stored already flipped
  (x, y) => (x === 0 && y === 0 ? 2 : 0) // 5: one green dot, the rest clear
]

function tiles(): Uint8Array {
  const bytes = new Uint8Array(TILES.length * 32)
  TILES.forEach((picture, tile) => {
    for (let pixel = 0; pixel < 64; pixel += 1) {
      const index = picture(pixel % 8, Math.floor(pixel / 8))
      bytes[tile * 32 + (pixel >> 1)] |= pixel & 1 ? index << 4 : index
    }
  })
  return bytes
}

function palettes(): Uint8Array {
  const bytes = new Uint8Array(6 * 32)
  const colors = [0x0000, 0x001f, 0x03e0] // black, red, green
  colors.forEach((color, index) => {
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = color >> 8
  })
  return bytes
}

/** A block: four bottom-layer tiles (raw tilemap words), and optionally four on top. */
function block(index: number, bottom: readonly number[], top = [0, 0, 0, 0]): Metatile {
  return {
    index,
    entries: [...bottom, ...top].map(decodeTilemapEntry),
    attributes: decodeMetatileAttributes(0)
  }
}

const FLIP_H = 0x0400

const BLOCKS: readonly Metatile[] = [
  block(0, [2, 2, 2, 2]), // symmetric both ways
  block(1, [1, 1, 1, 1]), // stripes facing one way
  block(2, [1 | FLIP_H, 1 | FLIP_H, 1 | FLIP_H, 1 | FLIP_H]), // and the other, by flip bit
  block(3, [3, 3, 3, 3]), // symmetric left-right, not top-bottom
  block(4, [4, 4, 4, 4]), // block 2's picture built from different tiles
  block(5, [2, 2, 2, 2], [5, 0, 0, 0]) // symmetric underneath, a dot on top
]

const table = buildTwinTable(
  BLOCKS.length,
  (id) => BLOCKS[id] ?? null,
  { primary: { tiles: tiles(), palettes: palettes() }, secondary: null },
  { tilesInPrimary: 512, palettesInPrimary: 6 }
)

describe('buildTwinTable', () => {
  it('pairs a block with the block that draws its reflection', () => {
    expect(table.horizontal[1]).toBe(2)
    expect(table.horizontal[2]).toBe(1)
  })

  it('makes a symmetric block its own twin', () => {
    expect(table.horizontal[0]).toBe(0)
    expect(table.vertical[0]).toBe(0)
    expect(table.horizontal[3]).toBe(3)
  })

  it('compares pixels, not tilemap entries, and prefers the lowest id', () => {
    // Blocks 2 and 4 draw the same picture from different tiles; both are
    // block 1's mirror, and 2 is the lower.
    expect(table.horizontal[4]).toBe(1)
    expect(table.horizontal[1]).toBe(2)
  })

  it('prefers a lookalike that also behaves like the original', () => {
    // Blocks 2 and 4 both draw block 1's mirror. Give 1 and 4 a door's
    // behavior: the twin must be 4, not the lower-numbered plain block 2, or a
    // mirrored door would stop warping.
    const door = decodeMetatileAttributes(0x69)
    const withDoors = BLOCKS.map((one) =>
      one.index === 1 || one.index === 4 ? { ...one, attributes: door } : one
    )
    const behaving = buildTwinTable(
      withDoors.length,
      (id) => withDoors[id] ?? null,
      { primary: { tiles: tiles(), palettes: palettes() }, secondary: null },
      { tilesInPrimary: 512, palettesInPrimary: 6 }
    )
    expect(behaving.horizontal[1]).toBe(4)
    // And with no lookalike that matches, the lowest id still answers.
    expect(behaving.horizontal[4]).toBe(1)
  })

  it('reads the top layer too', () => {
    // Underneath, block 5 is solid red and symmetric; the dot on top is not.
    expect(table.horizontal[5]).toBe(-1)
    expect(table.vertical[5]).toBe(-1)
  })

  it('says when no block draws the reflection', () => {
    expect(table.vertical[3]).toBe(-1)
  })

  it('treats vertical stripes as their own top-bottom mirror', () => {
    expect(table.vertical[1]).toBe(1)
  })
})

describe('mirrorPattern', () => {
  const stamp: PaintPattern = {
    width: 3,
    height: 2,
    cells: [
      { metatileId: 1, collision: 1, elevation: 3 },
      { metatileId: 0, collision: 0, elevation: 3 },
      {},
      { metatileId: 2, collision: 0, elevation: 4 },
      { metatileId: 0, collision: 1, elevation: 4 },
      { metatileId: 4, collision: 0, elevation: 4 }
    ]
  }

  it('reverses each row, swaps every block for its twin, and keeps each cell’s fields', () => {
    const mirrored = mirrorPattern(stamp, 'horizontal', table)
    expect(mirrored).toEqual({
      ok: true,
      pattern: {
        width: 3,
        height: 2,
        cells: [
          {},
          { metatileId: 0, collision: 0, elevation: 3 },
          { metatileId: 2, collision: 1, elevation: 3 },
          { metatileId: 1, collision: 0, elevation: 4 },
          { metatileId: 0, collision: 1, elevation: 4 },
          { metatileId: 1, collision: 0, elevation: 4 }
        ]
      }
    })
  })

  it('reverses the rows top to bottom', () => {
    const mirrored = mirrorPattern(stamp, 'vertical', table)
    expect(mirrored.ok && mirrored.pattern.cells.map((cell) => cell.metatileId)).toEqual([
      table.vertical[2],
      0,
      table.vertical[4],
      1,
      0,
      undefined
    ])
  })

  it('refuses the whole stamp when any block has no twin, and counts them', () => {
    const cliff: PaintPattern = {
      width: 2,
      height: 2,
      cells: [{ metatileId: 3 }, { metatileId: 0 }, { metatileId: 5 }, { metatileId: 3 }]
    }
    expect(mirrorPattern(cliff, 'vertical', table)).toEqual({ ok: false, missing: 3, blocks: 4 })
  })
})
