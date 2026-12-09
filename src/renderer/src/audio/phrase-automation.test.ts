import { expect, it } from 'vitest'
import { captureAutomation, pasteAutomation, type PhraseControl } from './phrase-automation'
const point = (tick: number, value: number, eventIndex = tick): PhraseControl => ({
  track: 0,
  tick,
  kind: 'volume',
  value,
  source: { blockOffset: 512, eventIndex }
})
it('captures carry-in state, controller defaults and exact end exclusion', () => {
  const copied = captureAutomation([point(0, 80), point(30, 50), point(96, 120)], [0], 24, 96)
  expect(copied.filter((p) => p.controller === 'volume')).toEqual([
    { track: 0, offsetTick: 0, controller: 'volume', value: 80 },
    { track: 0, offsetTick: 6, controller: 'volume', value: 50 }
  ])
  expect(copied.find((p) => p.controller === 'bend')?.value).toBe(64)
})
it('replaces destination points, restores held destination state and preserves other parts', () => {
  const phrase = {
    anchorTick: 0,
    spanTicks: 96,
    notes: [],
    controls: captureAutomation([point(0, 80)], [0], 0, 96)
  }
  const destination = [point(0, 110), point(210, 40), { ...point(220, 12), track: 1 }]
  const edits = pasteAutomation(phrase, destination, 192, 384)
  expect(edits.filter((e) => e.operation === 'deleteControl')).toEqual([
    { operation: 'deleteControl', source: destination[1].source }
  ])
  expect(edits).toContainEqual({
    operation: 'insertControl',
    track: 0,
    localTick: 288,
    controller: 'volume',
    value: 40
  })
  expect(edits).toContainEqual({
    operation: 'insertControl',
    track: 0,
    localTick: 192,
    controller: 'volume',
    value: 80
  })
})
it('keeps existing end-boundary commands and avoids inserting beyond the song', () => {
  const phrase = {
    anchorTick: 0,
    spanTicks: 96,
    notes: [],
    controls: [{ track: 0, offsetTick: 0, controller: 'volume' as const, value: 80 }]
  }
  expect(pasteAutomation(phrase, [point(288, 70)], 192, 384)).toHaveLength(1)
  expect(pasteAutomation(phrase, [], 192, 288)).toHaveLength(1)
})
it('rejects shared source commands that would alter another occurrence', () => {
  const phrase = {
    anchorTick: 0,
    spanTicks: 96,
    notes: [],
    controls: [{ track: 0, offsetTick: 0, controller: 'volume' as const, value: 80 }]
  }
  expect(() => pasteAutomation(phrase, [point(24, 100, 2), point(216, 100, 2)], 192, 384)).toThrow(
    'shared outside'
  )
})
