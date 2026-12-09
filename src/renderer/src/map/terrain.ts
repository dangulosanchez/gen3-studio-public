import {
  ELEVATION_MULTI_LEVEL,
  ELEVATION_SURF,
  ELEVATION_TRANSITION,
  behaviorLeadsAway
} from './elevation'

/**
 * What a square *is*, from the three things that decide it together.
 *
 * A Gen 3 square is a block, a collision bit and an elevation, and the editor
 * has always shown them as three separate controls because that is how they are
 * stored. They are not three separate decisions. "Water" is a surfable block
 * *and* collision 0 *and* elevation 1, and getting two of the three right gives
 * you water you cannot enter.
 *
 * The block cannot be trusted to imply the rest. Measured across the user's
 * hack, `MB_NORMAL` covers 235,248 squares: **73.1% walls, 15.2% walkable
 * ground, 6.2% ramps**. So the art palette says nothing about walkability, and
 * any tool that infers one from the other is guessing.
 *
 * What *is* reliable is the elevation, because the engine defines it:
 * `ELEVATION_SURF` is 1, `ELEVATION_TRANSITION` is 0, `ELEVATION_MULTI_LEVEL`
 * is 15. Those are rules. Everything below reads the pair the engine defines
 * and uses the behaviour only to tell two elevation-0 squares apart.
 */

export type TerrainKind =
  'water' | 'shore' | 'ramp' | 'ground' | 'upper' | 'bridge' | 'ledge' | 'wall'

export interface TerrainCell {
  readonly collision: number
  readonly elevation: number
  /** `metatileBehaviorName` of the block, or '' when it cannot be read. */
  readonly behavior: string
}

interface TerrainMeaning {
  readonly label: string
  readonly color: string
  readonly hint: string
}

/**
 * Colours chosen so the four things a person confuses are never neighbours on
 * the wheel: water, shore, ramp and bridge all live at elevation 0 or 1 and all
 * look like "the edge of the water" on the art.
 */
export const TERRAIN: Readonly<Record<TerrainKind, TerrainMeaning>> = {
  water: {
    label: 'Water',
    color: '#2f6fd0',
    hint: 'Surfable. Elevation 1 is what makes it water; the block only makes it look wet.'
  },
  shore: {
    label: 'Shore',
    color: '#4fc4d8',
    hint:
      'A surfable block at the transition elevation — where surfing starts and ends. Nearly a ' +
      'third of pond water in this project is this, and it is the part people leave out.'
  },
  ramp: {
    label: 'Transition',
    color: '#e0a04a',
    // Named for what it is rather than what it is usually for. Every ramp,
    // staircase and doorway is made of this — but so is most indoor floor,
    // because with one level in the room the level stops mattering. Measured on
    // the user's hack: 28,806 squares, against 147 that are actually doors. A
    // legend that called all of them "Ramp" would be wrong 99% of the time.
    hint:
      'Walkable and level-less: stepping here lets the walker reach any level next, which is how ' +
      'a ramp, staircase or doorway joins two levels. Also used for whole floors where there is ' +
      'only one level and it does not matter.'
  },
  ground: {
    label: 'Ground',
    color: '#5fbf6a',
    hint: 'Ordinary walkable ground at the default level.'
  },
  upper: {
    label: 'Upper level',
    color: '#b07fd8',
    hint: 'Walkable ground on a level of its own. It needs a ramp somewhere or nothing reaches it.'
  },
  bridge: {
    label: 'Bridge',
    color: '#d86fa8',
    hint: 'Takes any level and hands the walker back unchanged, so two paths cross without meeting.'
  },
  ledge: {
    label: 'Ledge',
    color: '#e0d24a',
    hint: 'Hopped one way only. It crosses levels with no ramp, which is why it is not a wall.'
  },
  wall: {
    label: 'Wall',
    color: '#8c93a3',
    hint: 'Nothing can stand here. Its elevation is almost always 0 and means nothing.'
  }
}

/**
 * What one square is.
 *
 * Ledges are tested before walls because they are *stored* as walls — collision
 * is set, and the hop is the behaviour's doing — so a collision-first reading
 * would bury the one impassable thing that is also a route.
 */
export function terrainOf(cell: TerrainCell): TerrainKind {
  if (cell.behavior.startsWith('MB_JUMP_')) return 'ledge'
  if (cell.collision !== 0) return 'wall'
  if (cell.elevation === ELEVATION_SURF) return 'water'
  if (cell.elevation === ELEVATION_MULTI_LEVEL) return 'bridge'
  if (cell.elevation === ELEVATION_TRANSITION) {
    // Two very different squares share elevation 0. A surfable block here is the
    // water's edge; anything else is a ramp. A door or stairway is a ramp too —
    // it is walkable, level-less, and leads somewhere.
    return isSurfable(cell.behavior) ? 'shore' : 'ramp'
  }
  return cell.elevation === DEFAULT_GROUND ? 'ground' : 'upper'
}

const DEFAULT_GROUND = 3

/**
 * Blocks the player can surf on.
 *
 * Named rather than pattern-matched where the name lies, in both directions.
 * `MB_SHALLOW_WATER` and `MB_SEAWEED` read as water and are not — measured at
 * 81.5% and 100% ordinary ground elevation, because they are waded through, not
 * surfed. And `MB_NO_SURFACING` and `MB_SEAWEED_NO_SURFACING` are the floor of
 * a dive map, which is the *opposite* of surfable: measured at 100% and 99.1%
 * walking elevation. Their own names say so, and listing them here reported 710
 * squares of one shipped sea floor as mistakes.
 */
const SURFABLE = new Set([
  'MB_POND_WATER',
  'MB_INTERIOR_DEEP_WATER',
  'MB_DEEP_WATER',
  'MB_WATERFALL',
  'MB_SOOTOPOLIS_DEEP_WATER',
  'MB_OCEAN_WATER',
  'MB_EASTWARD_CURRENT',
  'MB_WESTWARD_CURRENT',
  'MB_NORTHWARD_CURRENT',
  'MB_SOUTHWARD_CURRENT',
  'MB_WATER_DOOR',
  'MB_WATER_SOUTH_ARROW_WARP',
  'MB_DEEP_SOUTH_WARP'
])

export function isSurfable(behavior: string): boolean {
  return SURFABLE.has(behavior)
}

/** The behaviours a Water or Shore brush should offer, for the block filter. */
export const SURFABLE_BEHAVIORS: readonly string[] = [...SURFABLE]

/**
 * What a terrain brush writes.
 *
 * `metatileId` is deliberately absent. The brush sets the two fields the engine
 * defines and leaves the art to the block palette, because there is no single
 * right block for "ground" and pretending otherwise would overwrite the map's
 * appearance every time somebody fixed its walkability.
 */
export interface TerrainBrush {
  readonly kind: TerrainKind
  readonly collision: number
  readonly elevation: number
  /** Behaviours the block palette should narrow to, or null to leave it alone. */
  readonly behaviors: readonly string[] | null
}

export const TERRAIN_BRUSHES: readonly TerrainBrush[] = [
  { kind: 'ground', collision: 0, elevation: DEFAULT_GROUND, behaviors: null },
  { kind: 'wall', collision: 1, elevation: ELEVATION_TRANSITION, behaviors: null },
  { kind: 'water', collision: 0, elevation: ELEVATION_SURF, behaviors: SURFABLE_BEHAVIORS },
  { kind: 'shore', collision: 0, elevation: ELEVATION_TRANSITION, behaviors: SURFABLE_BEHAVIORS },
  // Paints the same pair as Shore; they differ only in which blocks the palette
  // offers, which is the whole difference between a slope and a water's edge.
  { kind: 'ramp', collision: 0, elevation: ELEVATION_TRANSITION, behaviors: null },
  { kind: 'upper', collision: 0, elevation: 4, behaviors: null },
  { kind: 'bridge', collision: 0, elevation: ELEVATION_MULTI_LEVEL, behaviors: null }
]

/**
 * True when a square already matches what this brush would write.
 *
 * Used to report a brush as the current one rather than to refuse a paint: a
 * person re-painting Ground over ground is not making a mistake, and a stroke
 * that changes nothing is already dropped by the pending-edit set.
 */
export function matchesBrush(cell: TerrainCell, brush: TerrainBrush): boolean {
  return cell.collision === brush.collision && cell.elevation === brush.elevation
}

/** A door or stairway is a way off the map, worth naming in the readout. */
export function leadsAway(behavior: string): boolean {
  return behaviorLeadsAway(behavior)
}

/**
 * A square whose block and permission disagree, and how.
 *
 * The brushes write collision and elevation and deliberately leave the art
 * alone, which is right — there is no single correct block for "ground". The
 * cost is that painting Water onto grass makes a square the player swims on
 * that still looks like a field, and nothing about it is visibly wrong.
 *
 * So the view says so. Both are rare enough in finished work to be signal
 * rather than noise: measured across the user's hack, 992 squares on 28 maps
 * carry surf elevation on a block nobody can surf, and 646 on 25 maps put a
 * surfable block at a walking level — 0.38% of the map between them.
 *
 * That number is only trustworthy because the surfable set is right. An earlier
 * draft included `MB_NO_SURFACING`, whose name says the opposite, and reported
 * 710 squares of one shipped sea floor as mistakes. A check that fires on
 * finished work teaches people to ignore it.
 *
 * Null for the overwhelming majority, including every square whose block cannot
 * be read: an unknown behaviour is not evidence of a mistake.
 */
export function terrainMismatch(cell: TerrainCell): string | null {
  if (cell.behavior === '') return null
  if (cell.collision !== 0) return null

  if (cell.elevation === ELEVATION_SURF && !isSurfable(cell.behavior)) {
    return `Surf level on ${cell.behavior}, which cannot be surfed — the player would swim across it.`
  }
  if (
    isSurfable(cell.behavior) &&
    cell.elevation !== ELEVATION_SURF &&
    cell.elevation !== ELEVATION_TRANSITION
  ) {
    return `${cell.behavior} at a walking level — the player would walk on the water.`
  }
  return null
}

export interface TerrainSummary {
  /** How many squares of each kind. */
  readonly counts: ReadonlyMap<TerrainKind, number>
  /** Cell indices whose block and permission disagree, in reading order. */
  readonly mismatched: readonly number[]
}

/**
 * What the whole map is made of, and where it argues with itself.
 *
 * Computed once for the canvas and the legend together. They disagreed once
 * before, on a different feature, because each derived its own answer — the
 * canvas grouped cells as they would be and a panel counted them as they were,
 * and a gesture in flight made the two say different things.
 */
export function summariseTerrain(
  width: number,
  height: number,
  at: (index: number) => TerrainCell
): TerrainSummary {
  const counts = new Map<TerrainKind, number>()
  const mismatched: number[] = []
  for (let index = 0; index < width * height; index += 1) {
    const cell = at(index)
    const kind = terrainOf(cell)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
    if (terrainMismatch(cell) !== null) mismatched.push(index)
  }
  return { counts, mismatched }
}
