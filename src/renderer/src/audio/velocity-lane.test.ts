import { expect, it } from 'vitest'
import { paintVelocity } from './velocity-lane'
const notes = [
  { eventId: 'a', tick: 0, velocity: 80, key: 60 },
  { eventId: 'b', tick: 12, velocity: 80, key: 64 },
  { eventId: 'c', tick: 12, velocity: 80, key: 67 },
  { eventId: 'd', tick: 24, velocity: 80, key: 72 }
]
it('paints a temporal ramp, including every note at a chord onset', () => {
  expect(paintVelocity(notes, { tick: 0, value: 40 }, { tick: 24, value: 100 }, 0)).toEqual({
    a: 40,
    b: 70,
    c: 70,
    d: 100
  })
})
it('supports reverse strokes, bounded values and untouched notes outside the stroke', () => {
  expect(paintVelocity(notes, { tick: 24, value: 100 }, { tick: 12, value: 40 }, 0)).toEqual({
    b: 40,
    c: 40,
    d: 100
  })
  expect(paintVelocity(notes, { tick: 0, value: 0 }, { tick: 0, value: 200 }, 1)).toEqual({
    a: 127
  })
})
