import { describe, expect, it } from 'vitest'
import {
  anchorShift,
  describeBlockers,
  MapGrid,
  resizeBlockers,
  seamShift,
  type MapDescriptor
} from '@gen3/rom-maps'
import { mapsSharingLayout, resizeGrid } from './map-layout-resize'

/**
 * The pure half of the resize operation: cropping/padding a grid, and finding
 * who else reads the layout it belongs to. Neither needs a ROM.
 * `map-layout-resize.rom.test.ts` next door exercises `planMapLayoutResize`
 * itself against a real image, where the interesting questions are about
 * allocation, verification, and undo.
 */
describe('resizeGrid', () => {
  const grid = new MapGrid(2, 2, Uint16Array.from([1, 2, 3, 4]))

  it('preserves the overlapping region when growing', () => {
    const grown = resizeGrid(grid, 3, 3)

    expect(grown.raw(0, 0)).toBe(1)
    expect(grown.raw(1, 0)).toBe(2)
    expect(grown.raw(0, 1)).toBe(3)
    expect(grown.raw(1, 1)).toBe(4)
  })

  it('fills newly added cells with the given fill cell', () => {
    const grown = resizeGrid(grid, 3, 3, { metatileId: 5, collision: 1, elevation: 2 })

    expect(grown.get(2, 0)).toEqual({ metatileId: 5, collision: 1, elevation: 2 })
    expect(grown.get(0, 2)).toEqual({ metatileId: 5, collision: 1, elevation: 2 })
    expect(grown.get(2, 2)).toEqual({ metatileId: 5, collision: 1, elevation: 2 })
  })

  it('grows new cells from the edge beside them when no fill is named', () => {
    // Metatile 0 drew black in the user's tileset; the new column repeats the
    // old right-hand one instead (see grow-fill.ts).
    const grown = resizeGrid(grid, 3, 2)

    expect(grown.raw(2, 0)).toBe(2)
    expect(grown.raw(2, 1)).toBe(4)
  })

  it('drops the out-of-bounds region when shrinking', () => {
    const shrunk = resizeGrid(grid, 1, 1)

    expect(shrunk.cellCount).toBe(1)
    expect(shrunk.raw(0, 0)).toBe(1)
  })

  it('grows one axis and shrinks the other independently', () => {
    const resized = resizeGrid(grid, 3, 1)

    expect([resized.width, resized.height]).toEqual([3, 1])
    expect(resized.raw(0, 0)).toBe(1)
    expect(resized.raw(1, 0)).toBe(2)
    expect(resized.raw(2, 0)).toBe(2)
  })
})

function descriptor(overrides: {
  key: { group: number; number: number }
  layout: number
}): MapDescriptor {
  return {
    key: overrides.key,
    groupSymbol: `group_${overrides.key.group}`,
    headerAddress: 0x08010000 + overrides.key.group * 0x100 + overrides.key.number * 4,
    headerOffset: 0x10000 + overrides.key.group * 0x100 + overrides.key.number * 4,
    header: { layout: overrides.layout } as MapDescriptor['header']
  }
}

describe('mapsSharingLayout', () => {
  const layoutA = 0x08040000
  const layoutB = 0x08050000
  const maps = [
    descriptor({ key: { group: 0, number: 0 }, layout: layoutA }),
    descriptor({ key: { group: 0, number: 1 }, layout: layoutA }),
    descriptor({ key: { group: 1, number: 0 }, layout: layoutB })
  ]

  it('finds every map pointing at the same layout struct', () => {
    const consumers = mapsSharingLayout(maps, layoutA)

    expect(consumers.map((c) => c.id).sort()).toEqual(['0.0', '0.1'])
  })

  it('finds exactly one map when nothing else shares the layout', () => {
    expect(mapsSharingLayout(maps, layoutB)).toHaveLength(1)
  })

  it('finds nothing for a layout no map currently uses', () => {
    expect(mapsSharingLayout(maps, 0x08999999)).toEqual([])
  })
})

/**
 * The anchoring arithmetic both backends share: where the old corner lands,
 * how a connection's offset follows, and what a crop is refused for. The ROM
 * and the project each turn the answer into their own writes; if the answer
 * is wrong here it is wrong on both.
 */
describe('anchorShift', () => {
  const from = { width: 10, height: 8 }

  it('keeps the old corner at the origin for top-left, or for no anchor at all', () => {
    expect(anchorShift(undefined, from, { width: 13, height: 10 })).toEqual({ dx: 0, dy: 0 })
    expect(anchorShift('top-left', from, { width: 13, height: 10 })).toEqual({ dx: 0, dy: 0 })
  })

  it('puts every added row on top and column on the left for bottom-right', () => {
    expect(anchorShift('bottom-right', from, { width: 13, height: 10 })).toEqual({ dx: 3, dy: 2 })
  })

  it('moves only the axis an edge anchor leaves free', () => {
    expect(anchorShift('top', from, { width: 14, height: 11 })).toEqual({ dx: 2, dy: 0 })
    expect(anchorShift('left', from, { width: 14, height: 11 })).toEqual({ dx: 0, dy: 1 })
    expect(anchorShift('bottom', from, { width: 14, height: 11 })).toEqual({ dx: 2, dy: 3 })
    expect(anchorShift('right', from, { width: 14, height: 11 })).toEqual({ dx: 4, dy: 1 })
    expect(anchorShift('top-right', from, { width: 14, height: 11 })).toEqual({ dx: 4, dy: 0 })
    expect(anchorShift('bottom-left', from, { width: 14, height: 11 })).toEqual({ dx: 0, dy: 3 })
  })

  it('gives the odd row and column of a centred change to the bottom and right', () => {
    // Growing by 3: one on the left, two on the right.
    expect(anchorShift('center', from, { width: 13, height: 11 })).toEqual({ dx: 1, dy: 1 })
    // Cropping by 3: one off the left, two off the right.
    expect(anchorShift('center', from, { width: 7, height: 5 })).toEqual({ dx: -1, dy: -1 })
    // Cropping by 1 takes it all from the right, and says zero rather than -0.
    expect(Object.is(anchorShift('center', from, { width: 9, height: 7 }).dx, 0)).toBe(true)
  })

  it('crops from the side away from the anchor', () => {
    expect(anchorShift('bottom-right', from, { width: 6, height: 5 })).toEqual({ dx: -4, dy: -3 })
  })
})

describe('resizeGrid with a shift', () => {
  const grid = new MapGrid(2, 2, Uint16Array.from([1, 2, 3, 4]))
  const fill = { metatileId: 7, collision: 0, elevation: 0 }

  it('moves the old cells to where the anchor put them and fills the rest by the same rule', () => {
    const grown = resizeGrid(grid, 3, 4, fill, { dx: 1, dy: 2 })

    expect(grown.raw(1, 2)).toBe(1)
    expect(grown.raw(2, 2)).toBe(2)
    expect(grown.raw(1, 3)).toBe(3)
    expect(grown.raw(2, 3)).toBe(4)
    expect(grown.get(0, 0)).toEqual(fill)
    expect(grown.get(0, 3)).toEqual(fill)
  })

  it('drops what a negative shift pushes past the top-left edge', () => {
    const cropped = resizeGrid(grid, 1, 1, fill, { dx: -1, dy: -1 })

    expect(cropped.raw(0, 0)).toBe(4)
  })
})

describe('seamShift', () => {
  it('moves west and east offsets with rows, north and south with columns', () => {
    const shift = { dx: 3, dy: 2 }
    expect(seamShift('West', shift)).toBe(2)
    expect(seamShift('East', shift)).toBe(2)
    expect(seamShift('North', shift)).toBe(3)
    expect(seamShift('South', shift)).toBe(3)
  })
})

describe('resizeBlockers', () => {
  const from = { width: 10, height: 8 }

  it('names an event a crop would push off the map, and lets the rest through', () => {
    const blockers = resizeBlockers(
      from,
      { width: 8, height: 8 },
      { dx: -2, dy: 0 },
      [
        { name: 'person 0', x: 1, y: 3 },
        { name: 'warp 0', x: 5, y: 3 }
      ],
      []
    )

    expect(blockers).toEqual(['person 0 at 1, 3'])
    expect(describeBlockers(blockers)).toContain('person 0 at 1, 3')
  })

  it('refuses a heal point the same way as an event', () => {
    expect(
      resizeBlockers(
        from,
        { width: 10, height: 6 },
        { dx: 0, dy: 0 },
        [{ name: 'heal location 3', x: 4, y: 7 }],
        []
      )
    ).toEqual(['heal location 3 at 4, 7'])
  })

  it('does not refuse something that was already off the map', () => {
    expect(
      resizeBlockers(
        from,
        { width: 8, height: 8 },
        { dx: -2, dy: 0 },
        [{ name: 'person 4', x: -1, y: 3 }],
        []
      )
    ).toEqual([])
  })

  it('refuses a crop that leaves a neighbour touching no tile of its edge', () => {
    // An east neighbour 4 tall starting at row 5; cropping 4 rows off the
    // bottom leaves the map 4 tall, so rows 5–8 no longer meet it.
    const seam = { name: 'Route 118', edge: 'East' as const, offset: 5, neighbourLength: 4 }
    expect(resizeBlockers(from, { width: 10, height: 4 }, { dx: 0, dy: 0 }, [], [seam])).toEqual([
      'the east connection to Route 118'
    ])
    // Cropping two rows keeps one row of overlap, which is still a connection.
    expect(resizeBlockers(from, { width: 10, height: 6 }, { dx: 0, dy: 0 }, [], [seam])).toEqual([])
  })

  it('follows a seam that moves with the content rather than refusing it', () => {
    const seam = { name: 'Route 117', edge: 'West' as const, offset: 0, neighbourLength: 20 }
    expect(resizeBlockers(from, { width: 10, height: 12 }, { dx: 0, dy: 4 }, [], [seam])).toEqual(
      []
    )
  })
})
