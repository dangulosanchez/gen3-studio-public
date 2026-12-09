import type { EdgeDirectionLabel } from './connections'

/**
 * Where a player can get to on a map, walking the way the engine walks.
 *
 * The check distinguishes land reachable on foot from land that requires Surf.
 *
 * It floods from where a player arrives — warps, the walkable squares of an
 * edge a connection leads in across, the heal square — by the rules in
 * `field_player_avatar.c` and `event_object_movement.c`:
 *
 * - a square with collision is impassable, as is a side an `MB_IMPASSABLE_*`
 *   behaviour closes, on the square left or the square entered;
 * - `IsElevationMismatchAt`: a walker of level e may enter a square of level
 *   l when e is 0, or l is 0 or 15, or l equals e;
 * - `ObjectEventUpdateElevation`: after a step the walker takes the new
 *   square's level, unless either square is 15 (a bridge), when it keeps its
 *   own. So stairs and ramps (0) join levels and bridges never do;
 * - an `MB_JUMP_*` square, entered in its direction, is a ledge: the player
 *   lands two squares on, whatever is there, and cannot come back that way;
 * - Surf, the second time round: from level 3 onto surfable water a mismatch
 *   stops (`IsPlayerFacingSurfableFishableWater`), and off it onto a level-3
 *   square a mismatch stops (`CanStopSurfing`). A waterfall is climbed only
 *   with Waterfall, so it is entered going south only.
 *
 * A Dive connection makes every diveable square an arrival, surfing; the sea
 * floor itself (an Emerge connection) is not judged.
 *
 * Not modelled, all of them ways *in* that this cannot see, so they read as
 * "can't be reached" rather than hiding a real problem: Waterfall, falling
 * through a cracked floor, gates a script opens, and the Mach and Acro
 * bike's slopes and rails. People, boulders, Cut trees and smashed rocks are
 * objects and never block here.
 */

/**
 * Below this many squares an area is not reported: a scrap of walkable
 * ground behind scenery, or a rock in the sea a surfer can stand on.
 *
 * Measured on retail Emerald (`map-reach.rom.test.ts`): 1,396 unreachable
 * areas over its 518 maps, 592 of them one square. With the sealed rule
 * below this number barely moves what is reported as can't-be-reached (21
 * areas from 2 squares up, 17 from 8, 16 from 16); it mostly decides Surf:
 * 206 areas need it from 1 square up, 79 from 8 (the islands of the sea
 * routes, meant to be surfed to), 54 from 16.
 */
export const REACH_MIN_AREA = 8

/**
 * An unreachable area walled in on every side — by blocked squares, water or
 * the map's edge, with no walkable ground beside it — is the inside of the
 * scenery unless it is this big: a mountain top, a fenced garden, the void
 * round a cave. An area that touches walkable ground and still cannot be
 * entered (no stairs, a ledge the wrong way) is the mistake worth showing.
 *
 * Without this rule retail reports 208 areas of 8 squares or more, 55 of
 * them on its routes and towns; with it at 100, 17, two of them outdoors.
 * At 50 it would be 39 (6 outdoors), at 150, 12 (1). See
 * `map-reach.rom.test.ts`.
 */
export const REACH_MIN_SEALED = 100

export interface ReachInput {
  readonly width: number
  readonly height: number
  /** Raw map cells: metatile id, collision << 10, elevation << 12. */
  readonly cells: Uint16Array
  /** The block's behaviour by the decomp's name (`MB_JUMP_SOUTH`), or '' when unknown. */
  readonly behaviorOf: (metatileId: number) => string
  /** Squares a player appears on without walking there: warps, the heal or respawn square. */
  readonly arrivals: readonly { readonly x: number; readonly y: number }[]
  /** The sides a connection leads in across. */
  readonly edges: readonly EdgeDirectionLabel[]
  /**
   * `surface` when a Dive connection leads under this map, so a player can
   * come up on its deep water; `underwater` when this map is the sea floor,
   * entered only by diving from squares it cannot see.
   */
  readonly dive?: 'surface' | 'underwater'
}

/** How a square is reached: not at all, on foot, or only with Surf. */
export const REACH_NONE = 0
export const REACH_FOOT = 1
export const REACH_SURF = 2

export interface ReachArea {
  readonly kind: 'surf' | 'none'
  /** Cell indices, ascending. */
  readonly cells: readonly number[]
  /** No walkable ground beside it: only blocked squares, water and the map's edge. */
  readonly sealed: boolean
}

export interface MapReach {
  /** Per cell: `REACH_NONE`, `REACH_FOOT` or `REACH_SURF`. */
  readonly reach: Uint8Array
  /** Nothing leads onto the map, so it was walked from its largest stretch of ground. */
  readonly fromLargestGround: boolean
  /**
   * Land a player cannot walk to, in areas of at least the minimum size,
   * largest first, sealed or not; `isReported` says which the editor shows.
   */
  readonly areas: readonly ReachArea[]
}

/** Surf starts only onto these (`MetatileBehavior_IsSurfableFishableWater`). */
const SURF_START = new Set([
  'MB_POND_WATER',
  'MB_OCEAN_WATER',
  'MB_INTERIOR_DEEP_WATER',
  'MB_DEEP_WATER',
  'MB_SOOTOPOLIS_DEEP_WATER',
  'MB_EASTWARD_CURRENT',
  'MB_WESTWARD_CURRENT',
  'MB_NORTHWARD_CURRENT',
  'MB_SOUTHWARD_CURRENT'
])
/** Water by `TILE_FLAG_SURFABLE`: never counted as land left unreached. */
const WATER = new Set([
  ...SURF_START,
  'MB_WATERFALL',
  'MB_NO_SURFACING',
  'MB_SEAWEED',
  'MB_SEAWEED_NO_SURFACING',
  'MB_WATER_DOOR',
  'MB_WATER_SOUTH_ARROW_WARP'
])

const DIVEABLE = new Set(['MB_INTERIOR_DEEP_WATER', 'MB_DEEP_WATER', 'MB_SOOTOPOLIS_DEEP_WATER'])

/** South, north, west, east — the engine's `DIR_*` order. */
const STEPS = [
  { dx: 0, dy: 1, name: 'SOUTH' },
  { dx: 0, dy: -1, name: 'NORTH' },
  { dx: -1, dy: 0, name: 'WEST' },
  { dx: 1, dy: 0, name: 'EAST' }
] as const

/** Which sides a behaviour closes (`MetatileBehavior_Is*Blocked`), as bits S N W E. */
function closedSides(behavior: string): number {
  switch (behavior) {
    case 'MB_IMPASSABLE_SOUTH':
      return 1
    case 'MB_IMPASSABLE_NORTH':
      return 2
    case 'MB_IMPASSABLE_WEST':
      return 4
    case 'MB_IMPASSABLE_EAST':
      return 8
    case 'MB_IMPASSABLE_SOUTHWEST':
      return 1 | 4
    case 'MB_IMPASSABLE_SOUTHEAST':
      return 1 | 8
    case 'MB_IMPASSABLE_NORTHWEST':
      return 2 | 4
    case 'MB_IMPASSABLE_NORTHEAST':
      return 2 | 8
    case 'MB_IMPASSABLE_SOUTH_AND_NORTH':
      return 1 | 2
    case 'MB_IMPASSABLE_WEST_AND_EAST':
    case 'MB_SECRET_BASE_BREAKABLE_DOOR':
      return 4 | 8
    default:
      return 0
  }
}

/** The side opposite each step: leaving south is entering from the north. */
const OPPOSITE = [1, 0, 3, 2]

export function findReach(input: ReachInput, minArea = REACH_MIN_AREA): MapReach {
  const { width, height, cells } = input
  const n = width * height
  const behaviors = new Map<number, string>()
  const behaviorAt = (i: number): string => {
    const id = cells[i] & 0x3ff
    let name = behaviors.get(id)
    if (name === undefined) behaviors.set(id, (name = input.behaviorOf(id)))
    return name
  }
  const collision = (i: number): number => (cells[i] >> 10) & 3
  const level = (i: number): number => cells[i] >> 12
  const water = (i: number): boolean => WATER.has(behaviorAt(i))
  const land = (i: number): boolean => collision(i) === 0 && !water(i)

  // Where a player stands on arrival. The engine refreshes a walker's level
  // from its square every frame, so an arrival takes the square's level — a
  // bridge's 15 leaves it level-less, as the spawn template's 0 does.
  const arrivalLevel = (i: number): number => (level(i) === 15 ? 0 : level(i))
  const seeds: { index: number; surfing: boolean }[] = []
  for (const { x, y } of input.arrivals)
    if (x >= 0 && y >= 0 && x < width && y < height)
      seeds.push({ index: y * width + x, surfing: false })
  const edge = (i: number): void => {
    // A connection is crossed walking or surfing, whichever the neighbour's
    // side of it is; a blocked edge square is not crossed at all.
    if (collision(i) === 0) seeds.push({ index: i, surfing: water(i) })
  }
  // Coming up from a dive, onto any square a dive could go down from
  // (`MetatileBehavior_IsDiveable`).
  if (input.dive === 'surface')
    for (let i = 0; i < n; i += 1)
      if (DIVEABLE.has(behaviorAt(i)) && collision(i) === 0) seeds.push({ index: i, surfing: true })
  for (const side of input.edges) {
    if (side === 'North' || side === 'South') {
      const y = side === 'North' ? 0 : height - 1
      for (let x = 0; x < width; x += 1) edge(y * width + x)
    } else {
      const x = side === 'West' ? 0 : width - 1
      for (let y = 0; y < height; y += 1) edge(y * width + x)
    }
  }

  /** One flood; state = cell × walker level × surfing. Returns the cells it stood on. */
  const flood = (surf: boolean): Uint8Array => {
    const seen = new Uint8Array(n * 32)
    const stood = new Uint8Array(n)
    const queue: number[] = []
    const visit = (i: number, e: number, surfing: boolean): void => {
      const state = i * 32 + e * 2 + (surfing ? 1 : 0)
      if (seen[state]) return
      seen[state] = 1
      stood[i] = 1
      queue.push(state)
    }
    for (const seed of seeds)
      if (surf || !seed.surfing) visit(seed.index, arrivalLevel(seed.index), seed.surfing)

    while (queue.length > 0) {
      const state = queue.pop() as number
      const here = state >> 5
      const e = (state >> 1) & 15
      const surfing = (state & 1) === 1
      const x = here % width
      const y = (here - x) / width
      const leaving = closedSides(behaviorAt(here))
      // After a step, the walker's level: the new square's, unless a bridge is
      // under either foot.
      const after = (to: number): number => (level(to) === 15 || level(here) === 15 ? e : level(to))

      for (let d = 0; d < 4; d += 1) {
        const { dx, dy, name } = STEPS[d]
        const tx = x + dx
        const ty = y + dy
        if (tx < 0 || ty < 0 || tx >= width || ty >= height) continue
        const to = ty * width + tx
        const behavior = behaviorAt(to)
        const impassable =
          collision(to) !== 0 ||
          (leaving & (1 << d)) !== 0 ||
          (closedSides(behavior) & (1 << OPPOSITE[d])) !== 0 ||
          (behavior === 'MB_WATERFALL' && name !== 'SOUTH')
        const l = level(to)
        const mismatch = !impassable && e !== 0 && l !== 0 && l !== 15 && l !== e

        if (mismatch && surfing && l === 3) {
          visit(to, after(to), false)
          continue
        }
        if (behavior === `MB_JUMP_${name}`) {
          const lx = tx + dx
          const ly = ty + dy
          if (lx >= 0 && ly >= 0 && lx < width && ly < height) {
            const land = ly * width + lx
            visit(land, level(land) === 15 || level(here) === 15 ? e : level(land), surfing)
          }
          continue
        }
        if (impassable) continue
        if (mismatch) {
          if (surf && !surfing && e === 3 && SURF_START.has(behavior)) visit(to, after(to), true)
          continue
        }
        visit(to, after(to), surfing)
      }
    }
    return stood
  }

  if (input.dive === 'underwater')
    return { reach: new Uint8Array(n).fill(REACH_FOOT), areas: [], fromLargestGround: false }
  // A map nothing leads onto yet — how a map being built edge-first starts
  // out, and how a room the game drops the player into by script always is —
  // is read from its largest stretch of level ground, which is where a
  // player is meant to be. Retail has 58 such maps.
  const fromLargestGround = seeds.length === 0
  if (fromLargestGround) {
    const start = largestGround(width, n, land, level)
    if (start < 0)
      return { reach: new Uint8Array(n).fill(REACH_FOOT), areas: [], fromLargestGround }
    seeds.push({ index: start, surfing: false })
  }

  const foot = flood(false)
  const withSurf = flood(true)
  const reach = new Uint8Array(n)
  for (let i = 0; i < n; i += 1)
    reach[i] = foot[i] ? REACH_FOOT : withSurf[i] ? REACH_SURF : REACH_NONE

  // Land left unwalked, grouped four-ways by how it is (not) reached. Water
  // is left out: a sea reached only by Surf is a sea.
  const grouped = new Uint8Array(n)
  const areas: ReachArea[] = []
  for (let start = 0; start < n; start += 1) {
    if (grouped[start] || reach[start] === REACH_FOOT || !land(start)) continue
    const kind = reach[start]
    const found: number[] = []
    const stack = [start]
    grouped[start] = 1
    let sealed = true
    while (stack.length > 0) {
      const i = stack.pop() as number
      found.push(i)
      const x = i % width
      for (const j of [i - width, i + width, x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1]) {
        if (j < 0 || j >= n || !land(j)) continue
        if (reach[j] !== kind) {
          if (reach[j] !== REACH_NONE) sealed = false
          continue
        }
        if (grouped[j]) continue
        grouped[j] = 1
        stack.push(j)
      }
    }
    if (found.length >= minArea)
      areas.push({
        kind: kind === REACH_SURF ? 'surf' : 'none',
        cells: found.sort((a, b) => a - b),
        sealed
      })
  }
  areas.sort((a, b) => b.cells.length - a.cells.length)
  return { reach, areas, fromLargestGround }
}

/** A square of the largest four-connected stretch of land on one level, or -1. */
function largestGround(
  width: number,
  n: number,
  land: (i: number) => boolean,
  level: (i: number) => number
): number {
  const seen = new Uint8Array(n)
  let best = -1
  let bestSize = 0
  for (let start = 0; start < n; start += 1) {
    if (seen[start] || !land(start)) continue
    seen[start] = 1
    const stack = [start]
    let size = 0
    while (stack.length > 0) {
      const i = stack.pop() as number
      size += 1
      const x = i % width
      for (const j of [i - width, i + width, x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1]) {
        if (j < 0 || j >= n || seen[j] || !land(j) || level(j) !== level(start)) continue
        seen[j] = 1
        stack.push(j)
      }
    }
    if (size > bestSize) {
      best = start
      bestSize = size
    }
  }
  return best
}

/**
 * Whether the editor shows an area: anything that needs Surf, and land
 * nothing reaches unless it is a small pocket sealed inside the scenery.
 */
export function isReported(area: ReachArea): boolean {
  return area.kind === 'surf' || !area.sealed || area.cells.length >= REACH_MIN_SEALED
}

/**
 * `after`'s areas that hold ground `before` walked to: what a change
 * (blocking the walkable trees and cliffs) would cut off.
 */
export function areasCutOff(before: MapReach, after: MapReach): ReachArea[] {
  // Every area, sealed or not: ground walked to before is ground meant.
  return after.areas.filter((area) => area.cells.some((i) => before.reach[i] === REACH_FOOT))
}
