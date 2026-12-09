/**
 * Overlay vocabulary shared by the canvas and its legend.
 *
 * Kept out of the component files so fast refresh keeps working: a module that
 * exports both components and constants cannot be hot-reloaded safely.
 */

export type MapViewMode = 'map' | 'collision' | 'elevation' | 'levels' | 'terrain' | 'sense'

/**
 * True for the views whose gestures write elevation.
 *
 * Levels is a reading of the elevation layer rather than a layer of its own, so
 * painting while it is up writes elevation exactly as the Elevation view does —
 * which is the point: you paint a ramp and watch two regions become one.
 */
export function paintsElevation(view: MapViewMode): boolean {
  return view === 'elevation' || view === 'levels'
}

/**
 * True for the view whose gestures write collision *and* elevation together.
 *
 * Terrain is the only one: the other views each own a single field, which is
 * how making a square water came to be three operations across two modes.
 */
export function paintsTerrain(view: MapViewMode): boolean {
  return view === 'terrain'
}

export interface HoveredCell {
  readonly x: number
  readonly y: number
  readonly raw: number
}

/**
 * Collision is two bits with no documented names beyond 0 meaning passable, so
 * the legend shows raw values and the colours only need to be distinguishable.
 */
export const COLLISION_COLORS = ['transparent', '#e0524a', '#e0a04a', '#a262e0'] as const

/**
 * Elevation is four bits.
 *
 * A hue ramp separates the levels without implying meanings the profile has not
 * confirmed. Notable values are named in the legend instead.
 */
export function elevationColor(elevation: number): string {
  return `hsl(${(elevation * 23) % 360} 85% 55%)`
}

/**
 * One colour per connected region, so two separate areas that happen to sit at
 * the same elevation read as two areas.
 *
 * The golden angle keeps consecutive regions far apart in hue without a palette
 * to run out of, and regions are numbered in reading order, so neighbours on
 * screen are rarely neighbours in the sequence.
 */
export function regionColor(index: number): string {
  return `hsl(${(index * 137.508) % 360} 72% 55%)`
}

/**
 * One colour per event kind, used by both the canvas markers and the list, so
 * a marker and its row are recognisably the same thing.
 */
export const EVENT_COLORS: Readonly<Record<string, string>> = {
  object: '#f2c94c',
  warp: '#4ab8e0',
  coord: '#bb6bd9',
  background: '#6fcf97'
}

export const EVENT_LABELS: Readonly<Record<string, string>> = {
  object: 'People',
  warp: 'Warps',
  coord: 'Triggers',
  background: 'Signs & items'
}

/**
 * What Stairs draws over the art, in any view. (The terraces view that drew
 * levels and contours is hidden; `heightsTerraces` and `heightsWash` are kept
 * for it.)
 */
export interface HeightsOverlay {
  /** Squares the last gesture could not draw well. */
  readonly outline: ReadonlySet<number>
  /** Squares just made stairs, lit for a moment. */
  readonly highlight: ReadonlySet<number>
  /** Where stairs would go if the hovered cliff were clicked. */
  readonly ghost: ReadonlySet<number>
}

/**
 * Each square's terrace, counted up from the lowest. A terrace is a level
 * someone can stand on — some walkable ground lies at it — so the middle of
 * a stacked cliff, whose squares sit at in-between levels, gets no shade and
 * no contour of its own. Any other square takes the terrace at or below it:
 * a cliff face reads as the ground at its foot, and the contour runs along
 * its rim. A terrace just raised is a terrace however small.
 */
export function heightsTerraces(
  levels: readonly number[],
  cliff: readonly number[],
  keeper: readonly number[]
): { steps: number[]; count: number } {
  const ground = new Set<number>()
  for (let i = 0; i < levels.length; i += 1) if (!cliff[i] && !keeper[i]) ground.add(levels[i])
  const terraces = ground.size ? [...ground] : [...new Set(levels)]
  terraces.sort((x, y) => x - y)
  const steps = levels.map((level) => {
    let step = 0
    while (step + 1 < terraces.length && terraces[step + 1] <= level) step += 1
    return step
  })
  return { steps, count: terraces.length }
}

/**
 * The wash over terrace `step` of `count`: one hue deepening with height, the
 * lowest clear and the highest still light enough that the art is the
 * picture.
 */
export function heightsWash(step: number, count: number): string {
  const per = Math.min(0.09, Math.max(0.05, 0.36 / Math.max(1, count - 1)))
  return `rgba(14, 18, 52, ${(per * step).toFixed(3)})`
}
