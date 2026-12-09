/**
 * What the sixteen elevation values mean, and which parts of a map they join.
 *
 * The engine names four of them in `global.fieldmap.h` — `ELEVATION_TRANSITION`
 * 0, `ELEVATION_SURF` 1, `ELEVATION_DEFAULT` 3, `ELEVATION_MULTI_LEVEL` 15 —
 * and the editor showed bare numbers, so the two that behave unlike the rest
 * looked like the rest.
 *
 * Two rules decide everything, and the second is the one that gets forgotten:
 *
 * - **May I step there?** Blocked when the walker's level differs from the
 *   tile's, unless the walker is 0, or the tile is 0 or 15.
 * - **What does stepping do to me?** `ObjectEventUpdateElevation` assigns the
 *   tile's elevation — *except* on 15, where it returns early and leaves the
 *   walker as they were.
 *
 * So 0 **changes** you: a ramp makes you level-less, which is exactly what lets
 * you step onto a different level at the far end. 15 **accepts** you and leaves
 * you alone, which is what lets two paths cross without meeting. Only 0 joins
 * levels; 15 never does.
 */

export const ELEVATION_TRANSITION = 0
export const ELEVATION_SURF = 1
export const ELEVATION_DEFAULT = 3
export const ELEVATION_MULTI_LEVEL = 15

interface ElevationMeaning {
  readonly name: string
  readonly hint: string
}

const NAMED: Readonly<Record<number, ElevationMeaning>> = {
  [ELEVATION_TRANSITION]: {
    name: 'Transition',
    hint:
      'Anyone may step here, and doing so makes them level-less so they can step onto any level ' +
      'next. Ramps and staircases carry it — and so does every impassable square.'
  },
  [ELEVATION_SURF]: {
    name: 'Water',
    hint: 'Surfable water. A walker on land cannot step in, which is what keeps them out of the sea.'
  },
  [ELEVATION_DEFAULT]: {
    name: 'Ground',
    hint: 'Ordinary walkable ground — the level almost everything is on.'
  },
  [ELEVATION_MULTI_LEVEL]: {
    name: 'Bridge',
    hint:
      'Anyone may step here and keeps the level they arrived with, so two paths can cross without ' +
      'meeting. It does not join levels: use Transition for that.'
  }
}

/** A short name for the picker, or `Level N` for the plain numbered ones. */
export function elevationName(value: number): string {
  return NAMED[value]?.name ?? `Level ${value}`
}

export function elevationHint(value: number): string {
  return (
    NAMED[value]?.hint ??
    `A level of its own. A walker on it may only step onto ${value}, a Transition square, or a Bridge.`
  )
}

/** True for the values that are a *place*, rather than a rule about places. */
export function isRealLevel(value: number): boolean {
  return value !== ELEVATION_TRANSITION && value !== ELEVATION_MULTI_LEVEL
}

/**
 * A block whose behaviour carries the walker somewhere the grid does not show.
 *
 * Ledges are the big one: `MB_JUMP_SOUTH` and its four siblings drop the player
 * onto whatever is past them, level and all, with no transition square anywhere
 * near. Doors, stairs and warp pads are the other kind — they end the map.
 * Measured against a clean Emerald: a ledge is the only way onto 36 areas and a
 * door or stairway the only way onto 31, all of them walked into every
 * playthrough.
 */
export function behaviorLeadsAway(name: string): boolean {
  return (
    name.startsWith('MB_JUMP_') ||
    name.includes('DOOR') ||
    name.includes('WARP') ||
    name.includes('STAIRS') ||
    name.includes('ESCALATOR') ||
    name.includes('LADDER')
  )
}

/** How a walker can get onto a region. Every one of these was measured. */
export interface WaysIn {
  /** A ramp or staircase square touches it. */
  readonly transition: boolean
  /** Water touches it, so it can be surfed to. */
  readonly water: boolean
  /** A ledge on its edge, which crosses levels in one direction. */
  readonly ledge: boolean
  /** A door, stairwell or warp pad on it or beside it. */
  readonly exit: boolean
  /** A warp event stands on it. */
  readonly warp: boolean
  /** It reaches the map's edge, where a connection can lead in. */
  readonly border: boolean
}

export interface LevelRegion {
  readonly index: number
  readonly elevation: number
  /** Cell indices, so the canvas can paint them without recomputing. */
  readonly cells: readonly number[]
  readonly ways: WaysIn
  /** True when none of the ways in apply: nothing in the grid leads here. */
  readonly sealed: boolean
}

/**
 * How often `sealed` fires on a shipped game, so nobody mistakes it for a fault
 * detector.
 *
 * Measured over a clean Emerald: 1,047 of 4,285 areas across 518 maps, 714 of
 * them one or two squares — scraps of walkable ground behind scenery that no
 * player will ever stand on and no author ever meant them to. Only 43 are
 * twenty squares or more. It is worth *seeing* where they are, which is why the
 * canvas strikes them through; it is not worth being warned about, which is why
 * nothing here raises a problem.
 */
export const SEALED_IN_VANILLA = 1047

export interface LevelMap {
  readonly regions: readonly LevelRegion[]
  /** Region index per cell, or -1 on a square nothing can stand on. */
  readonly regionAt: Int32Array
  /** The distinct real levels present, ascending. A map with one is flat. */
  readonly levels: readonly number[]
  /** How many regions nothing in the grid leads to. */
  readonly sealedCount: number
}

/** What the region walk needs to know about one square. */
export interface LevelCell {
  readonly collision: number
  readonly elevation: number
  /** `metatileBehaviorName` of the block, or '' when it cannot be read. */
  readonly behavior: string
}

const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
] as const

/**
 * Walkable ground grouped into the areas a walker can cross without changing
 * level, and what leads into each.
 *
 * Four-neighbour, because the game does not move diagonally. Blocked squares
 * belong to no region: their elevation is almost always 0, and treating a wall
 * as transitional ground would join every level on the map through the scenery
 * between them.
 *
 * Bridges are walked *through* rather than stopped at. A bridge square takes
 * every level and hands the walker back unchanged, so a level-3 path that
 * crosses one is a single region — stopping there split 52 ordinary vanilla
 * paths into halves, and the halves without the ramp looked cut off.
 */
export function findLevelRegions(
  width: number,
  height: number,
  at: (index: number) => LevelCell
): LevelMap {
  const regionAt = new Int32Array(width * height).fill(-1)
  const regions: LevelRegion[] = []
  const levels = new Set<number>()

  for (let start = 0; start < width * height; start += 1) {
    if (regionAt[start] !== -1) continue
    const cell = at(start)
    if (cell.collision !== 0) continue

    const elevation = cell.elevation
    if (isRealLevel(elevation) && elevation !== ELEVATION_SURF) levels.add(elevation)

    const index = regions.length
    const cells: number[] = []
    const queue = [start]
    regionAt[start] = index
    const ways = {
      transition: false,
      water: false,
      ledge: false,
      exit: false,
      warp: false,
      border: false
    }

    while (queue.length > 0) {
      const here = queue.pop() as number
      cells.push(here)
      const x = here % width
      const y = Math.floor(here / width)
      // The map's edge is a way in: most maps are entered by walking across a
      // connection, with no ramp and no warp involved anywhere.
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) ways.border = true
      if (behaviorLeadsAway(at(here).behavior)) ways.exit = true

      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        const next = ny * width + nx
        const neighbour = at(next)

        // A ledge or a door on the far side of a wall is still the way here:
        // these are read before collision, because a ledge is impassable from
        // the side you land on.
        if (behaviorLeadsAway(neighbour.behavior)) {
          if (neighbour.behavior.startsWith('MB_JUMP_')) ways.ledge = true
          else ways.exit = true
        }
        if (neighbour.collision !== 0) continue

        // A Transition or Bridge square takes anyone who is standing next to
        // it, so any walkable neighbour is a way on. Without this the ramps —
        // the very squares that join the levels — were the ones reported as
        // having nothing leading to them.
        if (!isRealLevel(elevation) || neighbour.elevation === ELEVATION_TRANSITION) {
          ways.transition = true
        }
        // A shore is a crossing in both directions: you surf off the land, and
        // you land off the water. Counting it only from the land side left the
        // sea itself — 601 squares of it on one vanilla map — with no way in.
        // It is the only way onto 249 areas.
        if (
          elevation !== neighbour.elevation &&
          (elevation === ELEVATION_SURF || neighbour.elevation === ELEVATION_SURF)
        ) {
          ways.water = true
        }

        const sameArea =
          neighbour.elevation === elevation || neighbour.elevation === ELEVATION_MULTI_LEVEL
        if (!sameArea || regionAt[next] !== -1) continue
        regionAt[next] = index
        queue.push(next)
      }
    }

    const sealed = !ways.transition && !ways.water && !ways.ledge && !ways.exit && !ways.border
    regions.push({ index, elevation, cells, ways, sealed })
  }

  return {
    regions,
    regionAt,
    levels: [...levels].sort((a, b) => a - b),
    sealedCount: regions.filter((region) => region.sealed).length
  }
}

/**
 * Marks the regions a warp event stands on, which no amount of grid reading
 * can find: a warp is an event, not a square.
 */
export function markWarpedRegions(
  levels: LevelMap,
  width: number,
  warps: readonly { readonly x: number; readonly y: number }[]
): LevelMap {
  const warped = new Set<number>()
  for (const warp of warps) {
    const region = levels.regionAt[warp.y * width + warp.x]
    if (region !== undefined && region >= 0) warped.add(region)
  }
  if (warped.size === 0) return levels

  const regions = levels.regions.map((region) =>
    warped.has(region.index)
      ? { ...region, ways: { ...region.ways, warp: true }, sealed: false }
      : region
  )
  return { ...levels, regions, sealedCount: regions.filter((r) => r.sealed).length }
}

/** A sentence naming what leads onto a region, for the inspector. */
export function describeWaysIn(region: LevelRegion): string {
  if (region.sealed) {
    return 'Nothing on this map leads here — no ramp, ledge, door, warp, water or map edge touches it.'
  }
  const ways: string[] = []
  if (region.ways.transition) ways.push('a Transition square')
  if (region.ways.warp) ways.push('a warp standing on it')
  if (region.ways.exit) ways.push('a door or stairway')
  if (region.ways.ledge) ways.push('a ledge')
  if (region.ways.water) ways.push('water beside it')
  if (region.ways.border) ways.push('the map edge')
  return `Reached by ${ways.join(', ')}.`
}
