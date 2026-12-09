import { describe, expect, it } from 'vitest'
import { mapRecordSemanticProblem } from './map-record-validation'

const context = {
  mapExists: (group: number, number: number): boolean => group === 1 && number === 2,
  regionSectionCount: 213
}

describe('mapRecordSemanticProblem', () => {
  it('rejects region-section ids beyond the live table', () => {
    expect(
      mapRecordSemanticProblem({ record: 'header' }, { regionMapSectionId: 213 }, context)
    ).toContain('outside')
    expect(
      mapRecordSemanticProblem({ record: 'header' }, { regionMapSectionId: 212 }, context)
    ).toBeNull()
  })

  it('rejects invalid connection directions and missing maps', () => {
    expect(
      mapRecordSemanticProblem(
        { record: 'connection', index: 0 },
        { direction: 0, group: 1, number: 2 },
        context
      )
    ).toContain('direction')
    expect(
      mapRecordSemanticProblem(
        { record: 'connection', index: 0 },
        { direction: 4, group: 9, number: 9 },
        context
      )
    ).toContain('does not exist')
    expect(
      mapRecordSemanticProblem(
        { record: 'connection', index: 0 },
        { direction: 4, group: 1, number: 2 },
        context
      )
    ).toBeNull()
  })

  it('rejects encounter ranges whose minimum exceeds their maximum', () => {
    expect(
      mapRecordSemanticProblem(
        { record: 'encounter-slot', area: 'land', slot: 0 },
        { minLevel: 12, maxLevel: 8 },
        context
      )
    ).toContain('minimum level')
    expect(
      mapRecordSemanticProblem(
        { record: 'encounter-slot', area: 'land', slot: 0 },
        { minLevel: 8, maxLevel: 12 },
        context
      )
    ).toBeNull()
  })
})
