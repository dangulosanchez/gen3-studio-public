import { expect, it } from 'vitest'
import { fillDrumRow, shiftDrumRow, grooveDrumRow, drumStepTick } from './drum-pattern'
it('fills a sixteenth row and truncates the final gate to a partial bar', () => {
  expect(fillDrumRow(42, 96, 96, 6, 80)).toHaveLength(16)
  expect(fillDrumRow(42, 96, 10, 6, 80)).toEqual([
    { key: 42, tick: 96, velocity: 80, ticks: 6 },
    { key: 42, tick: 102, velocity: 80, ticks: 4 }
  ])
})
it('shifts across bar boundaries while preserving off-grid timing and velocity', () => {
  expect(shiftDrumRow([{ key: 42, tick: 187, velocity: 65, ticks: 3 }], 96, 96, 6)).toEqual([
    { key: 42, tick: 97, velocity: 65, ticks: 3 }
  ])
  expect(shiftDrumRow([{ key: 42, tick: 97, velocity: 65, ticks: 3 }], 96, 96, -6)[0].tick).toBe(
    187
  )
})

it('swings straight offbeats while preserving off-grid notes, gates and silent hits', () => {
  const hits = [
    { key: 42, tick: 96, velocity: 80, ticks: 2 },
    { key: 42, tick: 102, velocity: 80, ticks: 3 },
    { key: 42, tick: 109, velocity: 70, ticks: 2 },
    { key: 42, tick: 114, velocity: 0, ticks: 2 }
  ]
  const result = grooveDrumRow(hits, 96, 192, 6, 75, 0, 1)
  expect(result.map((n) => n.tick)).toEqual([96, 105, 109, 117])
  expect(result.map((n) => n.ticks)).toEqual([2, 3, 2, 2])
  expect(result.map((n) => n.velocity)).toEqual([80, 80, 70, 0])
  expect(drumStepTick(105, 96, 6, 192)).toBe(102)
  expect(hits[1].tick).toBe(102)
})
it('bounds repeatable strength variation and avoids colliding with deliberate off-grid hits', () => {
  const hits = [
    { key: 42, tick: 6, velocity: 125, ticks: 4 },
    { key: 42, tick: 9, velocity: 2, ticks: 4 }
  ]
  const result = grooveDrumRow(hits, 0, 96, 6, 75, 30, 123)
  expect(result.map((n) => n.tick)).toEqual([6, 9])
  expect(result).toEqual(grooveDrumRow(hits, 0, 96, 6, 75, 30, 123))
  expect(result.every((n) => n.velocity >= 1 && n.velocity <= 127)).toBe(true)
})
