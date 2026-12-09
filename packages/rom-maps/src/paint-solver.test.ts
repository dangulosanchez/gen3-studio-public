import { describe, expect, it } from 'vitest'
import { learn, line, pickClass, Stroke, type PaintMaps } from './paint-solver'
import { testPaintCatalog } from './paint-solver.fixture'

describe('paint solver', () => {
  it('reads a project material and ignores secondary metatiles', () => {
    expect(pickClass(1, [1], 0, 0, testPaintCatalog)).toBe('pond@0')
    expect(pickClass(1, [512], 0, 0, testPaintCatalog)).toBeNull()
  })

  it('does not learn from the layout under edit', () => {
    const maps: PaintMaps = new Map([
      ['EDITED', [2, 2, [1, 1, 1, 1]]],
      ['REFERENCE', [2, 2, [0, 0, 0, 0]]]
    ])
    const reference: PaintMaps = new Map([['REFERENCE', [2, 2, [0, 0, 0, 0]]]])
    expect(learn(maps, testPaintCatalog, 'EDITED')).toEqual(learn(reference, testPaintCatalog))
  })

  it('keeps the base grid when all painted cells are erased', () => {
    const base = [0, 0, 0, 0]
    const stroke = new Stroke(2, 2, base, new Map(), 'pond@0', testPaintCatalog)
    stroke.move(0, 0)
    expect(stroke.erase(0, 0)).toEqual(base)
  })

  it('includes both ends of a brush line', () => {
    expect([...line(0, 0, 2, 1)]).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [2, 1]
    ])
  })
})
