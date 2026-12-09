import { describe, expect, it } from 'vitest'
import type { MapProblem } from '@gen3/contracts'
import { groupMapProblems, problemMatchesQuery } from './map-problem-groups'

function problem(overrides: Partial<MapProblem> = {}): MapProblem {
  return {
    id: 'problem:0.1',
    severity: 'error',
    code: 'script-table-malformed',
    title: 'Level-script table cannot be followed safely',
    detail: 'Table 0x08123456 contains unsupported entry type 255.',
    subject: 'scripts',
    index: null,
    map: { group: 0, number: 1, name: 'First map' },
    ...overrides
  }
}

describe('map problem presentation', () => {
  it('folds maps that consume the same malformed payload into one root', () => {
    const grouped = groupMapProblems([
      problem(),
      problem({ id: 'problem:0.2', map: { group: 0, number: 2, name: 'Second map' } })
    ])

    expect(grouped).toHaveLength(1)
    expect(grouped[0]!.occurrences).toHaveLength(2)
  })

  it('does not merge independent records just because their wording matches', () => {
    const grouped = groupMapProblems([
      problem({ code: 'connection-one-way' }),
      problem({ id: 'problem:0.2', code: 'connection-one-way' })
    ])

    expect(grouped).toHaveLength(2)
  })

  it('searches names, map keys, diagnostic codes, and prose', () => {
    const finding = problem()
    expect(problemMatchesQuery(finding, 'first map')).toBe(true)
    expect(problemMatchesQuery(finding, '0.1')).toBe(true)
    expect(problemMatchesQuery(finding, 'script-table')).toBe(true)
    expect(problemMatchesQuery(finding, 'unsupported')).toBe(true)
    expect(problemMatchesQuery(finding, 'warp')).toBe(false)
  })
})
