import type { Facing, MapEventSummary } from '@gen3/contracts'

/**
 * What a person on the map actually does, drawn where they stand.
 *
 * Two things a mapper needs to see and cannot: how far somebody wanders, and
 * how far a trainer can see. Both are numbers in a form today, which means
 * placing a trainer so they notice the player at the right moment is done by
 * arithmetic and playtesting.
 *
 * The geometry lives here, apart from the canvas that paints it, because it is
 * engine behaviour rather than decoration and it is worth testing on its own.
 * Every rule below is read from `event_object_movement.c` and `trainer_see.c`.
 */

export interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** A field's value as the form holds it, falling back to what the ROM has. */
export function fieldValue(
  event: MapEventSummary,
  key: string,
  drafted: Readonly<Record<string, number>> | null
): number {
  const draftedValue = drafted?.[key]
  if (draftedValue !== undefined) return draftedValue
  return event.fields.find((field) => field.key === key)?.value ?? 0
}

/**
 * Where a person may wander, or null when they stay put.
 *
 * `IsCoordOutsideObjectEventMovementRange` tests `initial ± range` on each
 * axis, so the box is `(2·rangeX + 1) × (2·rangeY + 1)` tiles centred on where
 * the person is placed — not a corner-anchored rectangle.
 *
 * Two rules that are easy to get backwards:
 *
 * - **Zero is not "cannot move".** The engine guards each axis with
 *   `if (range.rangeX != 0)`, so a zero range means *unbounded* on that axis.
 *   But `SpawnObjectEvent` promotes a zero to one for movement types that have
 *   a range, so for anybody who actually wanders, 0 behaves as 1.
 * - **A range only means something to a mover.** 1,294 objects in a stock
 *   Emerald carry a non-zero range while 311 have a movement type that reads
 *   it. The rest are standing still next to a leftover number.
 */
export function wanderBox(
  event: MapEventSummary,
  drafted: Readonly<Record<string, number>> | null,
  movementTypesWithRange: readonly boolean[]
): Box | null {
  if (event.kind !== 'object') return null

  const movementType = fieldValue(event, 'movementType', drafted)
  if (!movementTypesWithRange[movementType]) return null

  // The promotion the spawn path performs, reproduced rather than guessed at.
  const rangeX = Math.max(fieldValue(event, 'movementRangeX', drafted), 1)
  const rangeY = Math.max(fieldValue(event, 'movementRangeY', drafted), 1)

  return {
    left: event.x - rangeX,
    top: event.y - rangeY,
    right: event.x + rangeX,
    bottom: event.y + rangeY
  }
}

/** One tile a trainer can see, in order of distance. */
export interface SightLine {
  readonly facing: Facing
  readonly tiles: readonly { readonly x: number; readonly y: number }[]
  /** True when something impassable cut the line short of its range. */
  readonly blocked: boolean
}

const STEP: Readonly<Record<Facing, { readonly x: number; readonly y: number }>> = {
  south: { x: 0, y: 1 },
  north: { x: 0, y: -1 },
  west: { x: -1, y: 0 },
  east: { x: 1, y: 0 }
}

/** `TRAINER_TYPE_*`: 1 looks where it faces, 2 and 3 look every way. */
const SEES_EVERY_WAY = new Set([2, 3])

/**
 * Where a trainer is watching, or nothing when they are not a trainer.
 *
 * `GetTrainerApproachDistance*` compares along one axis with the other equal,
 * from one tile away out to `range` inclusive — so the line is a single tile
 * wide and never includes the trainer's own tile. A normal trainer looks only
 * the way they face; a see-all-directions or buried trainer checks all four.
 *
 * `CheckPathBetweenTrainerAndPlayer` then walks the intervening tiles and gives
 * up at the first collision, which is why `blocked` exists: a range of 5 into a
 * wall two tiles away is a trainer who sees two tiles, and being told that is
 * the whole point of drawing this.
 */
export function sightLines(
  event: MapEventSummary,
  drafted: Readonly<Record<string, number>> | null,
  blocks: (x: number, y: number) => boolean
): readonly SightLine[] {
  if (event.kind !== 'object') return []

  const trainerType = fieldValue(event, 'trainerType', drafted)
  if (trainerType === 0) return []

  const range = fieldValue(event, 'trainerRangeOrBerryTreeId', drafted)
  if (range <= 0) return []

  const facings: readonly Facing[] = SEES_EVERY_WAY.has(trainerType)
    ? ['south', 'north', 'west', 'east']
    : [event.facing ?? 'south']

  return facings.map((facing) => {
    const step = STEP[facing]
    const tiles: { x: number; y: number }[] = []
    let blocked = false

    for (let distance = 1; distance <= range; distance += 1) {
      const x = event.x + step.x * distance
      const y = event.y + step.y * distance
      // The blocking tile is not seen, and nothing behind it is either.
      if (blocks(x, y)) {
        blocked = true
        break
      }
      tiles.push({ x, y })
    }

    return { facing, tiles, blocked }
  })
}
