import { expect, it } from 'vitest'
import { recoverPerformance } from './retrospective'
it('preserves chord spacing and release lengths at the chosen tempo', () => {
  const notes = [
    { track: 0, key: 60, velocity: 80, startedAt: 1000, endedAt: 1500 },
    { track: 0, key: 64, velocity: 90, startedAt: 1000, endedAt: 1250 },
    { track: 1, key: 48, velocity: 100, startedAt: 1500, endedAt: 2000 }
  ]
  expect(recoverPerformance(notes, 96, 120, 24).map((n) => [n.localTick, n.gateTicks])).toEqual([
    [96, 24],
    [96, 12],
    [120, 24]
  ])
})
