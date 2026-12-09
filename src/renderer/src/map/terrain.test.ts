import { describe, expect, it } from 'vitest'
import {
  TERRAIN,
  TERRAIN_BRUSHES,
  isSurfable,
  matchesBrush,
  terrainMismatch,
  terrainOf
} from './terrain'

const cell = (
  collision: number,
  elevation: number,
  behavior = 'MB_NORMAL'
): Parameters<typeof terrainOf>[0] => ({
  collision,
  elevation,
  behavior
})

describe('what a square is', () => {
  it('calls elevation 1 water, whatever the block looks like', () => {
    // The engine's rule, not a convention: elevation 1 is ELEVATION_SURF.
    expect(terrainOf(cell(0, 1))).toBe('water')
    expect(terrainOf(cell(0, 1, 'MB_OCEAN_WATER'))).toBe('water')
  })

  it('separates the water edge from a ramp, which share elevation 0', () => {
    // 31.5% of this project's pond water sits at elevation 0 — the band where
    // surfing starts and ends. It is not a ramp and it is not open water, and
    // leaving it out is why hand-built ponds cannot be entered.
    expect(terrainOf(cell(0, 0, 'MB_POND_WATER'))).toBe('shore')
    expect(terrainOf(cell(0, 0, 'MB_NORMAL'))).toBe('ramp')
  })

  it('does not call a waded puddle water', () => {
    // MB_SHALLOW_WATER reads as water and is 81.5% ordinary ground elevation;
    // MB_SEAWEED is 100%. Matching on the word would put both in the wrong place.
    expect(isSurfable('MB_SHALLOW_WATER')).toBe(false)
    expect(isSurfable('MB_SEAWEED')).toBe(false)
    expect(isSurfable('MB_OCEAN_WATER')).toBe(true)
    expect(terrainOf(cell(0, 3, 'MB_SHALLOW_WATER'))).toBe('ground')
  })

  it('reads a ledge before a wall, because a ledge is stored as one', () => {
    // Collision is set on a ledge; the hop is the behaviour's doing. A
    // collision-first reading would bury the one impassable thing that is a route.
    expect(terrainOf(cell(1, 0, 'MB_JUMP_SOUTH'))).toBe('ledge')
    expect(terrainOf(cell(1, 0, 'MB_NORMAL'))).toBe('wall')
  })

  it('tells the default level from a level of its own', () => {
    expect(terrainOf(cell(0, 3))).toBe('ground')
    expect(terrainOf(cell(0, 4))).toBe('upper')
    expect(terrainOf(cell(0, 7))).toBe('upper')
  })

  it('reads 15 as a bridge, which keeps the walker on the level they had', () => {
    expect(terrainOf(cell(0, 15))).toBe('bridge')
  })

  it('names every kind it can return', () => {
    const kinds = new Set(
      [0, 1].flatMap((collision) =>
        Array.from({ length: 16 }, (_, elevation) => terrainOf(cell(collision, elevation)))
      )
    )
    kinds.add('ledge')
    kinds.add('shore')
    for (const kind of kinds) expect(TERRAIN[kind]?.label).toBeTruthy()
  })
})

describe('the brushes', () => {
  it('writes the pair the engine defines and leaves the art alone', () => {
    // No brush sets a metatile: there is no single right block for "ground", and
    // overwriting the art every time somebody fixed walkability would be worse
    // than the problem.
    for (const brush of TERRAIN_BRUSHES) {
      expect(brush).not.toHaveProperty('metatileId')
      expect(
        terrainOf(
          cell(
            brush.collision,
            brush.elevation,
            brush.kind === 'water' || brush.kind === 'shore' ? 'MB_OCEAN_WATER' : 'MB_NORMAL'
          )
        )
      ).toBe(brush.kind)
    }
  })

  it('narrows the palette only where the block has to match', () => {
    const byKind = new Map(TERRAIN_BRUSHES.map((brush) => [brush.kind, brush]))
    expect(byKind.get('water')?.behaviors).toContain('MB_OCEAN_WATER')
    expect(byKind.get('shore')?.behaviors).toContain('MB_POND_WATER')
    // Ground, wall, ramp and bridge are made of anything.
    expect(byKind.get('ground')?.behaviors).toBeNull()
    expect(byKind.get('wall')?.behaviors).toBeNull()
  })

  it('recognises a square that already matches', () => {
    const ground = TERRAIN_BRUSHES.find((brush) => brush.kind === 'ground')!
    expect(matchesBrush(cell(0, 3), ground)).toBe(true)
    expect(matchesBrush(cell(1, 0), ground)).toBe(false)
  })
})

describe('when the block and the permission disagree', () => {
  it('catches water painted onto a block nobody can surf', () => {
    // The hazard the brushes create: they write the pair and leave the art, so
    // Water over grass is a field the player swims across and nothing looks wrong.
    expect(terrainMismatch(cell(0, 1, 'MB_NORMAL'))).toMatch(/cannot be surfed/u)
    expect(terrainMismatch(cell(0, 1, 'MB_OCEAN_WATER'))).toBeNull()
  })

  it('catches a water block left at a walking level', () => {
    expect(terrainMismatch(cell(0, 3, 'MB_OCEAN_WATER'))).toMatch(/walk on the water/u)
    // Elevation 0 is the shore band, which is where surfing starts. Not a fault.
    expect(terrainMismatch(cell(0, 0, 'MB_OCEAN_WATER'))).toBeNull()
  })

  it('says nothing about a wall, whose elevation means nothing', () => {
    expect(terrainMismatch(cell(1, 1, 'MB_NORMAL'))).toBeNull()
  })

  it('says nothing about a block it could not read', () => {
    // An unknown behaviour is not evidence of a mistake, and this project has
    // 60,086 squares whose block the reader cannot name.
    expect(terrainMismatch(cell(0, 1, ''))).toBeNull()
  })

  it('stays quiet on ordinary ground and waded water', () => {
    expect(terrainMismatch(cell(0, 3, 'MB_NORMAL'))).toBeNull()
    expect(terrainMismatch(cell(0, 3, 'MB_SHALLOW_WATER'))).toBeNull()
  })

  it('stays quiet on a dive map floor, whose name says it is not surfable', () => {
    // MB_NO_SURFACING reads as water and is the opposite: the floor of a dive
    // map, walked at a normal level. Calling it surfable reported 710 squares
    // of one shipped sea floor as mistakes.
    expect(isSurfable('MB_NO_SURFACING')).toBe(false)
    expect(isSurfable('MB_SEAWEED_NO_SURFACING')).toBe(false)
    expect(terrainMismatch(cell(0, 3, 'MB_NO_SURFACING'))).toBeNull()
    expect(terrainMismatch(cell(0, 3, 'MB_SEAWEED_NO_SURFACING'))).toBeNull()
  })
})
