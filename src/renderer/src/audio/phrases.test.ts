import { expect, it } from 'vitest'
import { phraseClipboard } from './phrases'
import { clipboardInsertions } from './song-editing'
const notes = [
  { track: 0, tick: 30, ticks: 12, key: 60, velocity: 90 },
  { track: 1, tick: 90, ticks: 24, key: 48, velocity: 80 },
  { track: 0, tick: 96, ticks: 6, key: 62, velocity: 90 }
]
it('preserves leading rests, exact bar span and note tails', () => {
  const phrase = phraseClipboard(notes, 24, 96, null)!
  expect(phrase.spanTicks).toBe(72)
  expect(phrase.notes.map((n) => n.offsetTick)).toEqual([6, 66])
  expect(clipboardInsertions(phrase, 192).map((n) => [n.localTick, n.gateTicks])).toEqual([
    [198, 12],
    [258, 24]
  ])
})
it('captures only the chosen part and excludes end-boundary onsets', () => {
  expect(phraseClipboard(notes, 24, 96, 0)?.notes).toHaveLength(1)
  expect(phraseClipboard(notes, 0, 24, null)).toBeNull()
  expect(phraseClipboard(notes, 96, 24, null)).toBeNull()
})
