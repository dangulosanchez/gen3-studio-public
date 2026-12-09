import { describe, expect, it } from 'vitest'
import { cellOfId, idAtCell, paletteColumns, sheetLayout } from './sheet-layout'

/** Retail Emerald's general primary over Littleroot's secondary. */
const PRIMARY = 512
const TOTAL = 656

describe('sheetLayout', () => {
  it('round-trips every id at every width', () => {
    for (const columns of [4, 5, 8, 16, 24, 32]) {
      const layout = sheetLayout(columns, PRIMARY, TOTAL)
      const seen = new Set<string>()
      for (let id = 0; id < TOTAL; id += 1) {
        const cell = cellOfId(layout, id)!
        expect(cell.column).toBeLessThan(columns)
        expect(cell.row).toBeLessThan(layout.rows)
        expect(idAtCell(layout, cell.column, cell.row)).toBe(id)
        seen.add(`${cell.column},${cell.row}`)
      }
      expect(seen.size).toBe(TOTAL)
    }
  })

  it('keeps each strip eight wide, so a block sits directly above the one eight ids on', () => {
    // The point of strips: a drawing's next row is the next row on screen.
    const layout = sheetLayout(24, PRIMARY, TOTAL)
    for (let id = 0; id < TOTAL - 8; id += 1) {
      const here = cellOfId(layout, id)!
      const below = cellOfId(layout, id + 8)!
      const sameStrip = Math.floor(here.column / 8) === Math.floor(below.column / 8)
      const sameBand = id < PRIMARY === id + 8 < PRIMARY
      if (sameStrip && sameBand) expect(below).toEqual({ column: here.column, row: here.row + 1 })
    }
    expect(cellOfId(layout, 8)).toEqual({ column: 0, row: 1 })
  })

  it('cuts the primary into strips of contiguous rows and puts the secondary below', () => {
    const layout = sheetLayout(16, PRIMARY, TOTAL)
    // 64 primary rows in two strips of 32: 0..255 on the left, 256..511 right.
    expect(cellOfId(layout, 255)).toEqual({ column: 7, row: 31 })
    expect(cellOfId(layout, 256)).toEqual({ column: 8, row: 0 })
    expect(cellOfId(layout, 511)).toEqual({ column: 15, row: 31 })
    // The secondary's 18 rows in two strips of 9, under a line at row 32.
    expect(layout.boundaryRow).toBe(32)
    expect(cellOfId(layout, 512)).toEqual({ column: 0, row: 32 })
    expect(cellOfId(layout, 512 + 72)).toEqual({ column: 8, row: 32 })
    expect(layout.rows).toBe(41)
  })

  it('has no block in the cells a ragged strip leaves empty', () => {
    // 10 secondary blocks at 16 columns: 2 lines, one per strip; the second
    // strip's line holds only ids 16 and 17.
    const layout = sheetLayout(16, 8, 18)
    expect(idAtCell(layout, 8, 1)).toBe(16)
    expect(idAtCell(layout, 10, 1)).toBeNull()
    expect(idAtCell(layout, 16, 0)).toBeNull()
  })

  it('is the plain left-to-right sheet below eight columns', () => {
    const layout = sheetLayout(6, PRIMARY, TOTAL)
    expect(cellOfId(layout, 13)).toEqual({ column: 1, row: 2 })
    expect(layout.boundaryRow).toBe(Math.floor(PRIMARY / 6))
  })
})

describe('paletteColumns', () => {
  it('snaps to whole strips from eight up, and passes narrower widths through', () => {
    expect(paletteColumns(12, 32)).toBe(8)
    expect(paletteColumns(17, 32)).toBe(16)
    expect(paletteColumns(40, 32)).toBe(32)
    expect(paletteColumns(6, 32)).toBe(6)
  })
})
