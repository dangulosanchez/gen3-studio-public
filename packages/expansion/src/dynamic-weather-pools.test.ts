import { describe, expect, it } from 'vitest'
import { formatDynamicWeatherPools, parseDynamicWeatherPools } from './dynamic-weather-pools'

describe('dynamic weather pools file', () => {
  it('round-trips its own shape and refuses to rewrite a hand-edited one', () => {
    const text = formatDynamicWeatherPools({
      defaultPool: ['WEATHER_SUNNY', 'WEATHER_WIND'],
      regionalPools: [{ regionMapSection: 'MAPSEC_ROUTE_119', weathers: ['WEATHER_HAIL'] }]
    })
    expect(parseDynamicWeatherPools(text)?.canonical).toBe(true)
    const edited = text.replace('    WEATHER_WIND,\n', '    WEATHER_WIND, // breezy\n')
    expect(parseDynamicWeatherPools(edited)?.canonical).toBe(false)
  })
})
