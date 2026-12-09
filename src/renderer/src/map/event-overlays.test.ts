import { describe, expect, it } from 'vitest'
import type { MapEventSummary } from '@gen3/contracts'
import { fieldValue, sightLines, wanderBox } from './event-overlays'

/** MOVEMENT_TYPE_WANDER_AROUND is 2; FACE_DOWN, which never moves, is 8. */
const HAS_RANGE: readonly boolean[] = [false, false, true, true, true, true, true, false, false]

function person(fields: Record<string, number>, at = { x: 10, y: 10 }): MapEventSummary {
  return {
    kind: 'object',
    x: at.x,
    y: at.y,
    elevation: 3,
    label: 'Boy',
    detail: '',
    graphicsId: 7,
    facing: 'south',
    secondary: '',
    icon: '',
    index: 0,
    destination: null,
    script: 0,
    fields: Object.entries(fields).map(([key, value]) => ({
      key,
      label: key,
      value,
      minimum: 0,
      maximum: 255,
      note: null
    }))
  } as MapEventSummary
}

const nothingBlocks = (): boolean => false

describe('where a person wanders', () => {
  it('is centred on them, not anchored at a corner', () => {
    // `initial ± range` on each axis: a range of 2 is five tiles across.
    const box = wanderBox(
      person({ movementType: 2, movementRangeX: 2, movementRangeY: 1 }),
      null,
      HAS_RANGE
    )
    expect(box).toEqual({ left: 8, top: 9, right: 12, bottom: 11 })
  })

  it('reads a stored zero as one tile, the way the spawn path does', () => {
    // SpawnObjectEvent promotes 0 to 1 for movement types that have a range.
    // 7 objects in a stock Emerald rely on this.
    const box = wanderBox(
      person({ movementType: 2, movementRangeX: 0, movementRangeY: 0 }),
      null,
      HAS_RANGE
    )
    expect(box).toEqual({ left: 9, top: 9, right: 11, bottom: 11 })
  })

  it('draws nothing for somebody who does not move', () => {
    // The important one. 1,294 objects carry a non-zero range while only 311
    // have a movement type that consults it; a box around each of the rest
    // would be a thousand lies.
    expect(
      wanderBox(person({ movementType: 8, movementRangeX: 3, movementRangeY: 3 }), null, HAS_RANGE)
    ).toBeNull()
  })

  it('follows the form before it is applied', () => {
    const stored = person({ movementType: 8, movementRangeX: 2, movementRangeY: 2 })
    expect(wanderBox(stored, { movementType: 2 }, HAS_RANGE)).toEqual({
      left: 8,
      top: 8,
      right: 12,
      bottom: 12
    })
  })

  it('says nothing when the table could not be read', () => {
    expect(wanderBox(person({ movementType: 2, movementRangeX: 2 }), null, [])).toBeNull()
  })
})

describe('where a trainer is watching', () => {
  it('looks the way they face, one tile wide, never their own tile', () => {
    const [line] = sightLines(
      person({ trainerType: 1, trainerRangeOrBerryTreeId: 3 }),
      null,
      nothingBlocks
    )
    expect(line.facing).toBe('south')
    expect(line.tiles).toEqual([
      { x: 10, y: 11 },
      { x: 10, y: 12 },
      { x: 10, y: 13 }
    ])
    expect(line.blocked).toBe(false)
  })

  it('looks every way when the type says so', () => {
    // TRAINER_TYPE_SEE_ALL_DIRECTIONS and TRAINER_TYPE_BURIED both check all
    // four; vanilla has ten buried trainers and no see-all ones.
    const lines = sightLines(
      person({ trainerType: 3, trainerRangeOrBerryTreeId: 1 }),
      null,
      nothingBlocks
    )
    expect(lines.map((line) => line.facing).sort()).toEqual(['east', 'north', 'south', 'west'])
    expect(lines.every((line) => line.tiles.length === 1)).toBe(true)
  })

  it('stops at the first thing in the way, and says it stopped', () => {
    // A range of 5 into a wall two tiles away is a trainer who sees two tiles.
    // Being told that is the reason to draw this at all.
    const [line] = sightLines(
      person({ trainerType: 1, trainerRangeOrBerryTreeId: 5 }),
      null,
      (_x, y) => y === 13
    )
    expect(line.tiles).toEqual([
      { x: 10, y: 11 },
      { x: 10, y: 12 }
    ])
    expect(line.blocked).toBe(true)
  })

  it('draws nothing for somebody who is not a trainer', () => {
    expect(
      sightLines(person({ trainerType: 0, trainerRangeOrBerryTreeId: 4 }), null, nothingBlocks)
    ).toEqual([])
  })

  it('draws nothing for a trainer who sees no distance', () => {
    // 22 trainers in a stock Emerald have range 0 and notice nobody.
    expect(
      sightLines(person({ trainerType: 1, trainerRangeOrBerryTreeId: 0 }), null, nothingBlocks)
    ).toEqual([])
  })

  it('follows the drafted facing, so turning a trainer moves their line', () => {
    const trainer = {
      ...person({ trainerType: 1, trainerRangeOrBerryTreeId: 2 }),
      facing: 'east' as const
    }
    const [line] = sightLines(trainer, null, nothingBlocks)
    expect(line.tiles).toEqual([
      { x: 11, y: 10 },
      { x: 12, y: 10 }
    ])
  })
})

describe('reading a field', () => {
  it('prefers the form over the ROM', () => {
    const event = person({ trainerType: 1 })
    expect(fieldValue(event, 'trainerType', null)).toBe(1)
    expect(fieldValue(event, 'trainerType', { trainerType: 3 })).toBe(3)
  })

  it('is zero for a field the event does not have', () => {
    expect(fieldValue(person({}), 'trainerType', null)).toBe(0)
  })
})
