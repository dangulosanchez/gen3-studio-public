import type { MapRender } from '@gen3/contracts'
import { describe, expect, it } from 'vitest'
import {
  spoken,
  createCutsceneDocument,
  playbackAt,
  validateCutscene,
  type CutsceneDocument
} from './model'

function scene(): CutsceneDocument {
  return {
    version: 1,
    title: 'Arrival',
    map: { group: 0, number: 1, name: 'Town' },
    duration: 8,
    actors: [
      {
        id: 'hero',
        label: 'Hero',
        graphicsId: 1,
        localId: 1,
        x: 2,
        y: 3,
        direction: 'south',
        visible: true
      }
    ],
    cues: [
      { id: 'move', kind: 'move', actorId: 'hero', at: 1, duration: 2, toX: 6, toY: 3 },
      { id: 'face', kind: 'face', actorId: 'hero', at: 4, direction: 'north' },
      { id: 'line', kind: 'dialogue', actorId: 'hero', at: 4, duration: 2, text: 'Hello.' },
      { id: 'music', kind: 'music', at: 0.5, songId: 12 }
    ]
  }
}

describe('cutscene model', () => {
  it('interpolates movement and applies later facing, dialogue and music', () => {
    expect(playbackAt(scene(), 2).actors[0]).toMatchObject({
      x: 4,
      y: 3,
      direction: 'east',
      moving: true
    })
    expect(playbackAt(scene(), 4.5)).toMatchObject({
      actors: [{ x: 6, y: 3, direction: 'north', moving: false }],
      dialogue: { text: 'Hello.' },
      songId: 12
    })
  })

  it('diagnoses impossible timing, positions and missing actors', () => {
    const broken: CutsceneDocument = {
      ...scene(),
      duration: 2,
      cues: [
        { id: 'a', kind: 'move', actorId: 'missing', at: 1, duration: 2, toX: 100, toY: 3 },
        { id: 'b', kind: 'dialogue', actorId: null, at: 0, duration: 1, text: '' }
      ]
    }
    const messages = validateCutscene(broken, 10, 10).map((entry) => entry.message)
    expect(messages).toContain('Cue falls outside the scene duration.')
    expect(messages).toContain('Cue refers to an actor that no longer exists.')
    expect(messages).toContain('Movement ends outside the map.')
    expect(messages).toContain('Dialogue cannot be empty.')
  })

  it('seeds actors from real object events', () => {
    const render = {
      group: 2,
      number: 3,
      events: [
        {
          kind: 'object',
          index: 0,
          x: 4,
          y: 5,
          elevation: 0,
          label: '#7',
          detail: '',
          graphicsId: 9,
          fields: [
            { key: 'localId', label: 'Local ID', value: 7, minimum: 1, maximum: 255, note: null }
          ],
          destination: null,
          script: null
        }
      ]
    } as unknown as MapRender
    expect(createCutsceneDocument(render).actors[0]).toMatchObject({
      id: 'object-7',
      graphicsId: 9,
      localId: 7,
      x: 4,
      y: 5
    })
  })
})

describe('spoken', () => {
  it('reads a cue the way the player does, and leaves text it cannot encode alone', () => {
    expect(spoken('Morning, {FD}{01}!{FE}Ready?')).toBe('Morning, PLAYER!\nReady?')
    expect(spoken('Bad {Z')).toBe('Bad {Z')
  })
})
