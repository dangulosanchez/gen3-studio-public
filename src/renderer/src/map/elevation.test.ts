import { describe, expect, it } from 'vitest'
import {
  ELEVATION_MULTI_LEVEL,
  ELEVATION_SURF,
  ELEVATION_TRANSITION,
  behaviorLeadsAway,
  describeWaysIn,
  elevationHint,
  elevationName,
  findLevelRegions,
  isRealLevel,
  markWarpedRegions
} from './elevation'

/**
 * Grids are written as text so the shape being tested is visible.
 *
 * `#` is a wall, `.` is level 3 ground, `/` is a transition square, `~` is
 * water, `=` is a bridge, `L` is a ledge and `D` is a door, and a digit is
 * ground at that level.
 */
function grid(rows: readonly string[]): {
  readonly width: number
  readonly height: number
  readonly at: (index: number) => { collision: number; elevation: number; behavior: string }
} {
  const width = (rows[0] as string).length
  const flat = rows.join('')
  return {
    width,
    height: rows.length,
    at: (index: number) => {
      const glyph = flat[index] as string
      if (glyph === '#') return { collision: 1, elevation: 0, behavior: 'MB_NORMAL' }
      if (glyph === 'L') return { collision: 1, elevation: 0, behavior: 'MB_JUMP_SOUTH' }
      if (glyph === 'D') return { collision: 1, elevation: 0, behavior: 'MB_ANIMATED_DOOR' }
      if (glyph === '/')
        return { collision: 0, elevation: ELEVATION_TRANSITION, behavior: 'MB_NORMAL' }
      if (glyph === '~')
        return { collision: 0, elevation: ELEVATION_SURF, behavior: 'MB_POND_WATER' }
      if (glyph === '=')
        return { collision: 0, elevation: ELEVATION_MULTI_LEVEL, behavior: 'MB_NORMAL' }
      if (glyph === '.') return { collision: 0, elevation: 3, behavior: 'MB_NORMAL' }
      return { collision: 0, elevation: Number(glyph), behavior: 'MB_NORMAL' }
    }
  }
}

function regionsOf(rows: readonly string[]): ReturnType<typeof findLevelRegions> {
  const { width, height, at } = grid(rows)
  return findLevelRegions(width, height, at)
}

describe('naming the elevation values', () => {
  it('names the four the engine names, and numbers the rest', () => {
    expect(elevationName(ELEVATION_TRANSITION)).toBe('Transition')
    expect(elevationName(ELEVATION_SURF)).toBe('Water')
    expect(elevationName(3)).toBe('Ground')
    expect(elevationName(ELEVATION_MULTI_LEVEL)).toBe('Bridge')
    expect(elevationName(4)).toBe('Level 4')
  })

  it('says that Transition joins levels and Bridge does not', () => {
    // The distinction the tooltip used to have backwards, and the reason a
    // layered map gets built with no way up it.
    expect(elevationHint(ELEVATION_TRANSITION)).toMatch(/level-less/u)
    expect(elevationHint(ELEVATION_MULTI_LEVEL)).toMatch(/does not join levels/u)
  })

  it('counts only the values that are places', () => {
    expect(isRealLevel(3)).toBe(true)
    expect(isRealLevel(ELEVATION_SURF)).toBe(true)
    expect(isRealLevel(ELEVATION_TRANSITION)).toBe(false)
    expect(isRealLevel(ELEVATION_MULTI_LEVEL)).toBe(false)
  })
})

describe('grouping ground into areas', () => {
  it('splits two levels that touch into two areas', () => {
    const levels = regionsOf(['3344', '3344'])
    expect(levels.regions.filter((region) => region.cells.length > 0)).toHaveLength(2)
    expect(levels.levels).toEqual([3, 4])
  })

  it('keeps one level in one area even where it bends', () => {
    const levels = regionsOf(['33#', '.3#', '333'])
    expect(levels.regions).toHaveLength(1)
    expect(levels.regions[0]?.cells).toHaveLength(7)
  })

  it('walks through a bridge, because a bridge hands the walker back unchanged', () => {
    // Measured: stopping at bridges split 11 ordinary vanilla paths in half and
    // reported the halves without the ramp as cut off.
    const levels = regionsOf(['3=3'])
    expect(levels.regions).toHaveLength(1)
    expect(levels.regions[0]?.cells).toHaveLength(3)
  })

  it('gives a wall no area at all', () => {
    // A wall carries elevation 0. Treating it as transitional ground would join
    // every level on the map through the scenery between them.
    const levels = regionsOf(['3#4'])
    expect(levels.regions).toHaveLength(2)
    expect(levels.regionAt[1]).toBe(-1)
  })
})

describe('what leads onto an area', () => {
  it('reads a transition square as the way between two levels', () => {
    const levels = regionsOf(['#####', '#3/4#', '#####'])
    const three = levels.regions.find((region) => region.elevation === 3)
    expect(three?.ways.transition).toBe(true)
    expect(three?.sealed).toBe(false)
  })

  it('reads water as a way in, because you surf ashore', () => {
    // Measured: 53 vanilla areas are reached this way and nothing else.
    const levels = regionsOf(['#####', '#~~3#', '#####'])
    const shore = levels.regions.find((region) => region.elevation === 3)
    expect(shore?.ways.water).toBe(true)
    expect(shore?.sealed).toBe(false)
  })

  it('reads a ledge as a way in, since it crosses levels with no ramp', () => {
    const levels = regionsOf(['#####', '#4L3#', '#####'])
    const three = levels.regions.find((region) => region.elevation === 3)
    expect(three?.ways.ledge).toBe(true)
  })

  it('reads a door as a way in', () => {
    const levels = regionsOf(['#####', '#33D#', '#####'])
    expect(levels.regions[0]?.ways.exit).toBe(true)
  })

  it('reads the map edge as a way in, since most maps are walked into', () => {
    const levels = regionsOf(['333', '3#3', '333'])
    expect(levels.regions[0]?.ways.border).toBe(true)
    expect(levels.sealedCount).toBe(0)
  })

  it('never seals a ramp, which takes anyone standing beside it', () => {
    // The ramp is its own area, because its elevation differs from the ground
    // on either side. Asking it for a Transition neighbour is asking the wrong
    // question: it *is* the transition, and the squares it joins are its way
    // in. Reported every ramp in the game as unreachable until this was fixed.
    const levels = regionsOf(['#####', '#3/4#', '#####'])
    const ramp = levels.regions.find((region) => region.elevation === ELEVATION_TRANSITION)
    expect(ramp?.cells).toHaveLength(1)
    expect(ramp?.sealed).toBe(false)
    expect(levels.sealedCount).toBe(0)
  })

  it('seals a ramp that touches nothing walkable', () => {
    const levels = regionsOf(['###', '#/#', '###'])
    expect(levels.regions[0]?.sealed).toBe(true)
  })

  it('calls an area with none of them sealed', () => {
    const levels = regionsOf(['#####', '#333#', '#####'])
    expect(levels.regions[0]?.sealed).toBe(true)
    expect(levels.sealedCount).toBe(1)
    expect(describeWaysIn(levels.regions[0]!)).toMatch(/Nothing on this map leads here/u)
  })

  it('unseals an area a warp stands on, which no grid reading can find', () => {
    const rows = ['#####', '#333#', '#####']
    const before = regionsOf(rows)
    expect(before.sealedCount).toBe(1)

    const after = markWarpedRegions(before, 5, [{ x: 2, y: 1 }])
    expect(after.sealedCount).toBe(0)
    expect(after.regions[0]?.ways.warp).toBe(true)
    expect(describeWaysIn(after.regions[0]!)).toMatch(/warp standing on it/u)
  })

  it('leaves a warp outside every area alone', () => {
    const levels = markWarpedRegions(regionsOf(['#####', '#333#', '#####']), 5, [{ x: 0, y: 0 }])
    expect(levels.sealedCount).toBe(1)
  })
})

describe('behaviours that carry a walker off the grid', () => {
  it.each([
    ['MB_JUMP_SOUTH', true],
    ['MB_JUMP_EAST', true],
    ['MB_ANIMATED_DOOR', true],
    ['MB_UP_ESCALATOR', true],
    ['MB_STAIRS_OUTSIDE_ABANDONED_SHIP', true],
    ['MB_LADDER', true],
    ['MB_NORMAL', false],
    ['MB_TALL_GRASS', false],
    ['MB_POND_WATER', false]
  ])('%s', (name, expected) => {
    expect(behaviorLeadsAway(name)).toBe(expected)
  })
})
