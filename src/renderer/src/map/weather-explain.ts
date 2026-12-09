import type { MapWeatherView } from '@gen3/contracts'

/**
 * What a map's weather actually is, from what its header asks for.
 *
 * The header is a request. On a hack with dynamic weather a Sunny town rolls a
 * daily weather like a Dynamic one, a selector resolves to something else, and
 * each map rolls for itself — so the panel says what the engine will do rather
 * than repeating the header's name. Rules mirror `SetSavedWeatherFromCurrMapHeader`
 * and `TranslateWeatherNum` in the project's `field_weather_effect.c`.
 */
export interface WeatherExplanation {
  readonly headline: string
  readonly details: readonly string[]
  /** The pool this map rolls from, when it rolls. */
  readonly pool: { readonly label: string; readonly weathers: readonly number[] } | null
}

export interface WeatherFacts {
  readonly weather: number
  readonly mapType: number | undefined
  readonly regionMapSectionId: number | undefined
  readonly regionLabel: string
  /** A weather choice's full label, `Name — what it does`. */
  readonly labelOf: (value: number) => string
}

const nameOf = (facts: WeatherFacts, value: number): string => facts.labelOf(value).split(' — ')[0]
const whatItDoes = (facts: WeatherFacts, value: number): string | null =>
  facts
    .labelOf(value)
    .split(' — ')[1]
    ?.replace(/^selector: /, '') ?? null

export function explainWeather(model: MapWeatherView, facts: WeatherFacts): WeatherExplanation {
  const dynamic = model.dynamic
  const name = nameOf(facts, facts.weather)
  // Route 119 and 120 call SetRoute119Weather/SetRoute120Weather on transition,
  // which replaces whatever the header or the roll chose before anyone sees it.
  const afterEntry =
    'The map’s own scripts can replace this while it loads, and setweather/doweather, weather triggers and story events can change it afterwards.'

  const eligibleType =
    dynamic !== null &&
    facts.mapType !== undefined &&
    dynamic.eligibleMapTypes.includes(facts.mapType)
  const isDynamic = dynamic !== null && facts.weather === dynamic.value
  const rollsInstead =
    dynamic !== null &&
    eligibleType &&
    !isDynamic &&
    dynamic.eligibleHeaderWeathers.includes(facts.weather)

  if (dynamic !== null && (isDynamic || rollsInstead)) {
    const regional = dynamic.pools?.regionalPools.find(
      (pool) => pool.regionMapSectionId === facts.regionMapSectionId
    )
    const pool = dynamic.pools
      ? regional
        ? { label: `${facts.regionLabel}'s own pool`, weathers: regional.weathers }
        : { label: 'the default pool', weathers: dynamic.pools.defaultPool }
      : null
    const details = [
      rollsInstead
        ? `On a town, city, route or ocean route the engine treats a ${name} header as dynamic, so ${name} does not mean ${facts.weather === 0 ? 'no weather' : 'clear skies'}. Setting FLAG_DYNAMIC_WEATHER_OFF makes it keep ${name}; a weather in VAR_WEATHER_OVERRIDE replaces the roll.`
        : eligibleType
          ? 'A weather in VAR_WEATHER_OVERRIDE replaces the roll. FLAG_DYNAMIC_WEATHER_OFF does not stop a Dynamic header rolling.'
          : 'This map type is not one VAR_WEATHER_OVERRIDE or FLAG_DYNAMIC_WEATHER_OFF applies to, so it always rolls.',
      'Each map rolls for itself: the roll hashes the day’s seed with this map’s group, number, layout and region section, so maps in the same region can show different weather on the same day.',
      pool === null ? `The pools could not be read: ${dynamic.note}` : null,
      afterEntry
    ].filter((line): line is string => line !== null)
    return {
      headline: pool
        ? `Rolls a weather every day from ${pool.label}.`
        : 'Rolls a weather every day from a pool.',
      details,
      pool
    }
  }

  const selector = model.selectors.includes(facts.weather)
  const note = whatItDoes(facts, facts.weather)
  const holds =
    dynamic !== null && dynamic.eligibleHeaderWeathers.includes(facts.weather) && !eligibleType
      ? `This map type does not take part in dynamic weather, so ${name} holds.`
      : null
  return {
    headline: selector
      ? `${name} is a selector: it ${note ?? 'resolves to another weather on entry'}.`
      : note
        ? `${name}: ${note}.`
        : `Loads as ${name}.`,
    details: [holds, afterEntry].filter((line): line is string => line !== null),
    pool: null
  }
}
