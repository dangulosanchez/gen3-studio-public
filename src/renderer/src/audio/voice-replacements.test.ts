import { expect, it } from 'vitest'
import { replacementLocations } from './voice-replacements'
import type { VoiceReplacement } from '@gen3/rom-audio'

it('groups actual cuts by bar and victim part, retaining both score notes for navigation', () => {
  const event: VoiceReplacement = {
    tick: 100,
    track: 2,
    incomingTrack: 3,
    eventId: 'chord',
    incomingEventId: 'snare',
    releasing: false,
    audition: false,
    channel: -1
  }
  const result = replacementLocations(
    [
      event,
      { ...event, tick: 120, releasing: true },
      { ...event, tick: 192 },
      { ...event, audition: true }
    ],
    96
  )
  expect(result).toHaveLength(2)
  expect(result[0]).toMatchObject({ bar: 2, track: 2, tick: 100, held: 1, tails: 1 })
  expect([...result[0].noteIds]).toEqual(['chord', 'snare'])
  expect(result[1].bar).toBe(3)
  expect(replacementLocations([event], 72)[0].bar).toBe(2)
})
