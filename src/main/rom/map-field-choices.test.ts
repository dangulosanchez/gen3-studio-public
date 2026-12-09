import { describe, expect, it } from 'vitest'
import { MUS_NONE, MUS_SPLIT_BY_POSITION } from '@gen3/rom-maps'
import { choicesFor } from './map-field-choices'

describe('map field choices', () => {
  it('combines map-music sentinels with songs decoded from the open ROM', () => {
    expect(
      choicesFor('music', {
        songs: [
          { value: 360, label: 'Route 118' },
          { value: 405, label: 'Littleroot Town' }
        ]
      })
    ).toEqual([
      { value: MUS_NONE, label: 'None — keep whatever is already playing' },
      { value: MUS_SPLIT_BY_POSITION, label: 'Route 118 — choose by player position' },
      { value: 360, label: 'Route 118' },
      { value: 405, label: 'Littleroot Town' }
    ])
  })

  it('still exposes special values without a song profile', () => {
    expect(choicesFor('music')).toHaveLength(2)
  })

  it('uses region-section names decoded from the open ROM', () => {
    const sections = [
      { value: 0, label: 'Littleroot Town' },
      { value: 1, label: 'Oldale Town' }
    ]
    expect(choicesFor('regionMapSectionId', { regionSections: sections })).toEqual(sections)
    expect(choicesFor('regionMapSectionId')).toBeUndefined()
  })
})
