import { describe, expect, it } from 'vitest'
import {
  compilePokeemeraldCutscene,
  parseCutsceneDocumentText,
  serializeCutsceneDocument
} from './cutscene-export'

const document = {
  version: 1 as const,
  title: 'Rival Arrival',
  map: { group: 1, number: 2, name: 'Town' },
  duration: 8,
  actors: [
    {
      id: 'rival',
      label: 'Rival',
      graphicsId: 7,
      localId: 3,
      x: 2,
      y: 2,
      direction: 'south' as const,
      visible: true
    }
  ],
  cues: [
    { id: 'move', kind: 'move' as const, actorId: 'rival', at: 1, duration: 2, toX: 4, toY: 1 },
    {
      id: 'line',
      kind: 'dialogue' as const,
      actorId: 'rival',
      at: 4,
      duration: 2,
      text: 'You made it!'
    },
    {
      id: 'move-again',
      kind: 'move' as const,
      actorId: 'rival',
      at: 6,
      duration: 1,
      toX: 3,
      toY: 1
    }
  ]
}

describe('cutscene export', () => {
  it('round-trips a bounded director document', () => {
    expect(parseCutsceneDocumentText(serializeCutsceneDocument(document))).toEqual(document)
  })

  it('emits readable pokeemerald movement and dialogue blocks', () => {
    const source = compilePokeemeraldCutscene({
      sessionId: crypto.randomUUID(),
      format: 'pokeemerald-script',
      document
    })
    expect(source).toContain('EventScript_RivalArrival::')
    expect(source).toContain('applymovement 3, EventScript_RivalArrival_Movement_1')
    expect(source).toContain('\twalk_right\n\twalk_right\n\twalk_up')
    expect(source).toContain('EventScript_RivalArrival_Movement_2:\n\twalk_left')
    expect(source).toContain('You made it!$')
  })

  it("spells the dialogue editor's escapes the way preproc reads them", () => {
    const source = compilePokeemeraldCutscene({
      sessionId: crypto.randomUUID(),
      format: 'pokeemerald-script',
      document: {
        ...document,
        cues: [
          {
            id: 'line',
            kind: 'dialogue' as const,
            actorId: 'rival',
            at: 4,
            duration: 2,
            text: 'Hey, {FD}{01}!{FE}Look{FA}"out"{FB}Bye\nNow'
          }
        ]
      }
    })
    expect(source).toContain('.string "Hey, {PLAYER}!\\nLook\\l\\"out\\"\\pBye\\lNow$"')
  })
})
