import { describe, expect, it } from 'vitest'
import { importWorkflowStages } from './music-import-workflow'

function statuses(...input: Parameters<typeof importWorkflowStages>): readonly string[] {
  return importWorkflowStages(...input).map((stage) => `${stage.id}:${stage.status}`)
}

describe('Import Music workflow', () => {
  it('starts by asking for one source file', () => {
    expect(
      statuses({
        hasMidi: false,
        hasScore: false,
        hasPreparedWrite: false,
        hasAppliedWrite: false
      })
    ).toEqual(['source:active', 'interpret:upcoming', 'edit:upcoming', 'write:upcoming'])
  })

  it('makes interpretation the only active stage once a MIDI is open', () => {
    expect(
      statuses({
        hasMidi: true,
        hasScore: false,
        hasPreparedWrite: false,
        hasAppliedWrite: false
      })
    ).toEqual(['source:complete', 'interpret:active', 'edit:upcoming', 'write:upcoming'])
  })

  it('moves from the authoritative score to its verified write', () => {
    expect(
      statuses({
        hasMidi: true,
        hasScore: true,
        hasPreparedWrite: false,
        hasAppliedWrite: false
      })
    ).toEqual(['source:complete', 'interpret:complete', 'edit:active', 'write:upcoming'])

    expect(
      statuses({
        hasMidi: true,
        hasScore: true,
        hasPreparedWrite: true,
        hasAppliedWrite: false
      })
    ).toEqual(['source:complete', 'interpret:complete', 'edit:complete', 'write:active'])
  })

  it('marks the workflow complete only after applying the verified bytes', () => {
    expect(
      statuses({
        hasMidi: true,
        hasScore: true,
        hasPreparedWrite: false,
        hasAppliedWrite: true
      })
    ).toEqual(['source:complete', 'interpret:complete', 'edit:complete', 'write:complete'])
  })
})
