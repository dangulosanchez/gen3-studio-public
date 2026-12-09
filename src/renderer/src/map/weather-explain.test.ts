import { describe, expect, it } from 'vitest'
import type { MapWeatherView } from '@gen3/contracts'
import { explainWeather, type WeatherFacts } from './weather-explain'

const LABELS: Record<number, string> = {
  0: 'None',
  2: 'Sunny',
  3: 'Rain',
  16: 'Route 119 cycle — selector: changes daily on Route 119’s 4-day cycle',
  19: 'Dynamic — selector: rolls one weather from a pool each day',
  20: 'Wind',
  21: 'Hail'
}
const TOWN = 1
const INDOOR = 8
const model: MapWeatherView = {
  selectors: [16, 19],
  effects: [],
  dynamic: {
    value: 19,
    eligibleHeaderWeathers: [0, 2, 19],
    eligibleMapTypes: [1, 2, 3, 6],
    pools: {
      defaultPool: [2, 3, 20, 21],
      regionalPools: [{ regionMapSectionId: 7, weathers: [20] }]
    },
    editable: true,
    note: ''
  }
}
const facts = (weather: number, mapType: number, section = 1): WeatherFacts => ({
  weather,
  mapType,
  regionMapSectionId: section,
  regionLabel: `section ${section}`,
  labelOf: (value) => LABELS[value] ?? String(value)
})

describe('explainWeather', () => {
  it('does not promise a Sunny town clear skies', () => {
    const explained = explainWeather(model, facts(2, TOWN))
    expect(explained.pool?.weathers).toEqual([2, 3, 20, 21])
    expect(explained.details[0]).toContain('does not mean clear skies')
    expect(explained.details[1]).toContain('maps in the same region can show different weather')
  })

  it('uses the region section’s own pool when it has one', () => {
    expect(explainWeather(model, facts(19, TOWN, 7)).pool).toEqual({
      label: "section 7's own pool",
      weathers: [20]
    })
  })

  it('keeps Sunny indoors and names selectors and concrete effects', () => {
    expect(explainWeather(model, facts(2, INDOOR)).details[0]).toContain('Sunny holds')
    expect(explainWeather(model, facts(16, TOWN)).headline).toBe(
      'Route 119 cycle is a selector: it changes daily on Route 119’s 4-day cycle.'
    )
    expect(explainWeather(model, facts(20, TOWN)).headline).toBe('Loads as Wind.')
  })
})
