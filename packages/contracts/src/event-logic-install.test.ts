import { describe, expect, it } from 'vitest'
import {
  cutsceneInstallRequestSchema,
  trainerEventLogicInstallRequestSchema,
  trainerPartyEditRequestSchema
} from './index'

const valid = {
  sessionId: 'd3ee60ef-e9f0-4857-9a91-7d64785ff1d5',
  group: 0,
  number: 16,
  eventIndex: 2,
  expectedScriptPointer: 0x08200000,
  trainerId: 265,
  introText: "Let's battle!",
  defeatText: 'You win.',
  afterText: 'I will train harder.',
  sightRange: 4
}

describe('trainer event logic install contract', () => {
  it('accepts only the bounded v1 recipe', () => {
    expect(trainerEventLogicInstallRequestSchema.parse(valid)).toEqual(valid)
  })

  it('rejects empty dialogue and out-of-range sight behavior', () => {
    expect(() =>
      trainerEventLogicInstallRequestSchema.parse({
        ...valid,
        defeatText: '   '
      })
    ).toThrow()
    expect(() =>
      trainerEventLogicInstallRequestSchema.parse({
        ...valid,
        sightRange: 16
      })
    ).toThrow()
  })
})

describe('cutscene install contract', () => {
  const scene = {
    sessionId: valid.sessionId,
    eventIndex: 2,
    expectedScriptPointer: 0x0820_0000,
    document: {
      version: 1 as const,
      title: 'The rival arrives',
      map: { group: 0, number: 16, name: 'Rustboro City' },
      duration: 4,
      actors: [
        {
          id: 'rival',
          label: 'Rival',
          graphicsId: 1,
          localId: 3,
          x: 4,
          y: 5,
          direction: 'south' as const,
          visible: true
        }
      ],
      cues: [
        {
          id: 'arrival',
          kind: 'move' as const,
          at: 0,
          actorId: 'rival',
          duration: 1,
          toX: 6,
          toY: 5
        }
      ]
    }
  }

  it('accepts a bounded Director document attached to one existing event', () => {
    expect(cutsceneInstallRequestSchema.parse(scene)).toEqual(scene)
  })

  it('rejects stale pointer values outside the unsigned address domain', () => {
    expect(() =>
      cutsceneInstallRequestSchema.parse({ ...scene, expectedScriptPointer: -1 })
    ).toThrow()
  })
})

describe('trainer party edit contract', () => {
  const party = {
    sessionId: valid.sessionId,
    trainerId: 265,
    expectedPartyPointer: 0x0830_0000,
    expectedPartyFlags: 3,
    expectedPartySize: 1,
    hasCustomMoves: true,
    hasHeldItems: true,
    members: [
      {
        iv: 31,
        level: 42,
        speciesId: 25,
        heldItemId: 13,
        moveIds: [1, 2, 3, 4]
      }
    ]
  }

  it('accepts one to six complete party members', () => {
    expect(trainerPartyEditRequestSchema.parse(party)).toEqual(party)
  })

  it('rejects empty or oversized parties and malformed move arrays', () => {
    expect(() => trainerPartyEditRequestSchema.parse({ ...party, members: [] })).toThrow()
    expect(() =>
      trainerPartyEditRequestSchema.parse({ ...party, members: Array(7).fill(party.members[0]) })
    ).toThrow()
    expect(() =>
      trainerPartyEditRequestSchema.parse({
        ...party,
        members: [{ ...party.members[0], moveIds: [1, 2, 3] }]
      })
    ).toThrow()
    expect(() =>
      trainerPartyEditRequestSchema.parse({
        ...party,
        members: [{ ...party.members[0], iv: 256 }]
      })
    ).toThrow()
  })
})
