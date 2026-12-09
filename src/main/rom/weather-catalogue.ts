import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { loadSymbolRegistry } from '@gen3/expansion'
import type { NamedValue } from './map-constant-names'

/**
 * Weather names for both map editors, from the `weather.h` that defines them.
 *
 * Weather ids are not a fixed vocabulary. Vanilla `#define`s the Route 119 and
 * 123 cycles as 20 and 21; expansion turned the list into an enum, which moved
 * them to 16 and 17, and a hack may append its own — this one put Wind and Hail
 * at 20 and 21. The ROM editor's hand-written table named a Wind map "Route119
 * cycle" for exactly that reason. So both editors build their list here: from
 * the open project's registry, from the project a ROM was built in, or from
 * vanilla's header when there is neither.
 *
 * Coordinate weather triggers are a second numbering (`COORD_EVENT_WEATHER_*`:
 * Wind is 12 there, and 20 is still the Route 119 cycle), so they get their own
 * list and the two are never mixed.
 */

export interface WeatherChoice extends NamedValue {
  readonly symbol: string
  /**
   * `effect` is drawn as itself. A `selector` is resolved to some other weather
   * when the map loads, and `not-drawn` is a value the field has no effect for.
   * Only effects belong in a dynamic pool, which hands its pick over unresolved.
   */
  readonly kind: 'effect' | 'selector' | 'not-drawn'
}

export interface WeatherCatalogue {
  /** Map header, `setweather` and `VAR_WEATHER_OVERRIDE` values. */
  readonly header: readonly WeatherChoice[]
  /** `COORD_EVENT_WEATHER_*`, what a weather trigger on the map holds. */
  readonly coord: readonly WeatherChoice[]
}

/** What each selector turns into. Mirrors `TranslateWeatherNum` and `DoCurrentWeather`. */
const SELECTORS: Readonly<Record<string, string>> = {
  WEATHER_DYNAMIC: 'rolls one weather from a pool each day',
  WEATHER_ROUTE119_CYCLE: 'changes daily on Route 119’s 4-day cycle',
  WEATHER_ROUTE123_CYCLE: 'changes daily on Route 123’s 4-day cycle',
  WEATHER_ABNORMAL: 'alternates downpour and drought',
  COORD_EVENT_WEATHER_ROUTE119_CYCLE: 'changes daily on Route 119’s 4-day cycle',
  COORD_EVENT_WEATHER_ROUTE123_CYCLE: 'changes daily on Route 123’s 4-day cycle'
}

/** In the enum for battle's sake; the field has no effect that draws it. */
const NOT_DRAWN: Readonly<Record<string, string>> = {
  WEATHER_FOG: 'battle aggregate of both fogs, draws nothing on the field'
}

function friendly(name: string): string {
  const words = name
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/([a-z])(\d)/g, '$1 $2')
  return words[0].toUpperCase() + words.slice(1)
}

function choices(values: ReadonlyMap<string, number>, prefix: string): WeatherChoice[] {
  // First spelling per value wins, as everywhere else a picker reads a header.
  const byValue = new Map<number, string>()
  for (const [name, value] of values) {
    // `WEATHER_COUNT` is the enum's length, not a weather the engine knows.
    if (!name.startsWith(prefix) || name === `${prefix}COUNT`) continue
    if (!byValue.has(value)) byValue.set(value, name)
  }
  return [...byValue]
    .sort((a, b) => a[0] - b[0])
    .map(([value, symbol]) => {
      const base = friendly(symbol.slice(prefix.length))
      const selector = SELECTORS[symbol]
      const note = NOT_DRAWN[symbol]
      const label = selector ? `${base} — selector: ${selector}` : note ? `${base} — ${note}` : base
      const kind = selector ? 'selector' : note ? 'not-drawn' : 'effect'
      return { value, label, symbol, kind } as const
    })
}

export function weatherCatalogue(values: ReadonlyMap<string, number>): WeatherCatalogue {
  return { header: choices(values, 'WEATHER_'), coord: choices(values, 'COORD_EVENT_WEATHER_') }
}

/** `pokeemerald`'s own `include/constants/weather.h`, for a ROM no project claims. */
export const VANILLA_WEATHER: WeatherCatalogue = weatherCatalogue(
  new Map<string, number>([
    ['WEATHER_NONE', 0],
    ['WEATHER_SUNNY_CLOUDS', 1],
    ['WEATHER_SUNNY', 2],
    ['WEATHER_RAIN', 3],
    ['WEATHER_SNOW', 4],
    ['WEATHER_RAIN_THUNDERSTORM', 5],
    ['WEATHER_FOG_HORIZONTAL', 6],
    ['WEATHER_VOLCANIC_ASH', 7],
    ['WEATHER_SANDSTORM', 8],
    ['WEATHER_FOG_DIAGONAL', 9],
    ['WEATHER_UNDERWATER', 10],
    ['WEATHER_SHADE', 11],
    ['WEATHER_DROUGHT', 12],
    ['WEATHER_DOWNPOUR', 13],
    ['WEATHER_UNDERWATER_BUBBLES', 14],
    ['WEATHER_ABNORMAL', 15],
    ['WEATHER_ROUTE119_CYCLE', 20],
    ['WEATHER_ROUTE123_CYCLE', 21],
    ['COORD_EVENT_WEATHER_SUNNY_CLOUDS', 1],
    ['COORD_EVENT_WEATHER_SUNNY', 2],
    ['COORD_EVENT_WEATHER_RAIN', 3],
    ['COORD_EVENT_WEATHER_SNOW', 4],
    ['COORD_EVENT_WEATHER_RAIN_THUNDERSTORM', 5],
    ['COORD_EVENT_WEATHER_FOG_HORIZONTAL', 6],
    ['COORD_EVENT_WEATHER_FOG_DIAGONAL', 7],
    ['COORD_EVENT_WEATHER_VOLCANIC_ASH', 8],
    ['COORD_EVENT_WEATHER_SANDSTORM', 9],
    ['COORD_EVENT_WEATHER_SHADE', 10],
    ['COORD_EVENT_WEATHER_DROUGHT', 11],
    ['COORD_EVENT_WEATHER_ROUTE119_CYCLE', 20],
    ['COORD_EVENT_WEATHER_ROUTE123_CYCLE', 21]
  ])
)

const WEATHER_HEADER = join('include', 'constants', 'weather.h')

/**
 * The project a ROM was built in: the nearest folder above it with a `weather.h`.
 *
 * A decomp builds `pokeemerald.gba` in its own root, so the ROM the user plays
 * sits beside the header that numbers its weather. A ROM anywhere else is
 * vanilla-shaped as far as this can tell.
 */
export function projectRootForRom(romPath: string): string | null {
  let dir = dirname(resolve(romPath))
  for (let depth = 0; depth < 3; depth += 1) {
    if (existsSync(join(dir, WEATHER_HEADER))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/** The weather a ROM's map editor offers. */
export function romWeatherCatalogue(romPath: string): WeatherCatalogue {
  const root = projectRootForRom(romPath)
  if (root === null) return VANILLA_WEATHER
  return weatherCatalogue(loadSymbolRegistry(root, { headers: ['weather.h'] }).values)
}
