import type { RomImage } from '@gen3/rom-core'
import { locateRoot } from './map-index'
import type { MapProfileDefinition } from './map-profile'

/**
 * Which way a person on a map is looking.
 *
 * The canvas drew every person facing south, because the sprite reader asked
 * for frame 0 and frame 0 is the south-facing frame. Measured against the
 * hack, that is wrong for **1,071 of its 2,993 people** — 375 should face
 * north, 363 east, 333 west.
 *
 * Facing is not a rendering choice. It comes from the object's movement type
 * through a table in the ROM, and then from the sprite's own animation table,
 * which is how the game does it:
 *
 * ```c
 * objectEvent->previousMovementDirection = gInitialMovementTypeFacingDirections[template->movementType];
 * // ...
 * return sFaceDirectionAnimNums[direction];   // south 0, north 1, west 2, east 3
 * ```
 *
 * Both are read rather than transcribed, so a hack that redefines a movement
 * type or gives a sprite an unusual animation table gets the truth.
 */

export type Facing = 'south' | 'north' | 'west' | 'east'

/** `DIR_*` as the ROM stores them. Zero is `DIR_NONE`, which faces south. */
const DIRECTION_FACING: Readonly<Record<number, Facing>> = {
  0: 'south',
  1: 'south',
  2: 'north',
  3: 'west',
  4: 'east'
}

/**
 * The animation each facing plays, from `sFaceDirectionAnimNums`.
 *
 * An index into the sprite's own animation table, not a frame number. 134 of
 * the 135 turnable sprites the maps use resolve to frames 0/1/2/2-flipped, and
 * one does not — which is the reason to go through the table at all.
 */
export const FACE_ANIMATION: Readonly<Record<Facing, number>> = {
  south: 0,
  north: 1,
  west: 2,
  east: 3
}

export const FACINGS: readonly Facing[] = ['south', 'north', 'west', 'east']

export interface InitialFacingTable {
  /** One facing per movement type, in movement-type order. */
  readonly facings: readonly Facing[]
  readonly offset: number
}

/**
 * The movement-type table, read from this ROM.
 *
 * Null when the profile cannot place it, which leaves callers to fall back to
 * south rather than to a table that might not be there.
 */
export function readInitialFacings(
  rom: RomImage,
  profile: MapProfileDefinition
): InitialFacingTable | null {
  const root = profile.roots.initialFacingByMovementType
  const located = locateRoot(rom, root)
  if (located.offset === null) return null

  const count = root.entryCount ?? root.byteLength ?? 0
  if (count <= 0 || located.offset + count > rom.size) return null

  const facings: Facing[] = []
  for (let at = 0; at < count; at += 1) {
    const direction = rom.readU8(located.offset + at)
    const facing = DIRECTION_FACING[direction]
    // A byte outside DIR_NONE..DIR_EAST is not a direction. The table is not
    // the shape this profile describes, so nothing here is trustworthy.
    if (facing === undefined) return null
    facings.push(facing)
  }

  return { facings, offset: located.offset }
}

/**
 * Which way this movement type looks, or south when it is past the table.
 *
 * Past the table is a real case: five objects in the hack hold movement type
 * 177 or 255, all of them on one corrupt header. The game would index out of
 * bounds there; the editor shows a direction and lets the problem be seen
 * rather than refusing to draw the map.
 */
export function facingForMovementType(
  table: InitialFacingTable | null,
  movementType: number
): Facing {
  if (!table) return 'south'
  return table.facings[movementType] ?? 'south'
}

/**
 * Which movement types the wander box applies to.
 *
 * A range is only meaningful for a person who moves. 1,294 objects in a stock
 * Emerald store a non-zero range and only 311 have a movement type that
 * consults it — the rest are standing still with a leftover number beside
 * them, and drawing a box around each of those would be a thousand lies.
 *
 * Empty when the profile cannot place the table, which callers read as "no
 * movement type is known to wander" rather than guessing.
 */
export function readMovementTypesWithRange(
  rom: RomImage,
  profile: MapProfileDefinition
): readonly boolean[] {
  const root = profile.roots.movementTypeHasRange
  const located = locateRoot(rom, root)
  if (located.offset === null) return []

  const count = root.entryCount ?? root.byteLength ?? 0
  if (count <= 0 || located.offset + count > rom.size) return []

  const flags: boolean[] = []
  for (let at = 0; at < count; at += 1) {
    const value = rom.readU8(located.offset + at)
    // A boolean table holding something that is not 0 or 1 is not this table.
    if (value > 1) return []
    flags.push(value === 1)
  }
  return flags
}
