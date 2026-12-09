import { describe, expect, it } from 'vitest'
import { expressionChanges, type ExpressionSettings } from './expression'
const defaults: ExpressionSettings = {
  velocityStart: 40,
  velocityEnd: 100,
  velocityRamp: false,
  quantizeStrength: 0,
  swing: 0,
  grid: 6,
  gate: 'original'
}
const notes = [
  { eventId: 'a', track: 0, tick: 0, ticks: 8, velocity: 80 },
  { eventId: 'b', track: 0, tick: 0, ticks: 8, velocity: 90 },
  { eventId: 'c', track: 0, tick: 12, ticks: 8, velocity: 80 },
  { eventId: 'd', track: 1, tick: 6, ticks: 1, velocity: 80 }
]
describe('expression preview', () => {
  it('leaves originals untouched until a transform is chosen', () => {
    const before = JSON.stringify(notes)
    expect(expressionChanges(notes, defaults).map((n) => n.velocity)).toEqual([80, 90, 80, 80])
    expect(JSON.stringify(notes)).toBe(before)
  })
  it('ramps by musical onset, with equal values for chords', () => {
    expect(
      expressionChanges(notes, { ...defaults, velocityRamp: true }).map((n) => n.velocity)
    ).toEqual([40, 40, 100, 70])
  })
  it('extends to the next selected onset on the same part, preserving the last gate', () => {
    expect(
      expressionChanges(notes, { ...defaults, gate: 'legato' }).map((n) => n.gateTicks)
    ).toEqual([12, 12, 8, 1])
    expect(
      expressionChanges(notes, { ...defaults, gate: 'staccato' }).map((n) => n.gateTicks)
    ).toEqual([4, 4, 4, 1])
  })
  it('keeps legato connected when quantize also moves the next onset', () => {
    const phrase = [
      { ...notes[0], tick: 1 },
      { ...notes[2], tick: 11 }
    ]
    const result = expressionChanges(phrase, { ...defaults, gate: 'legato', quantizeStrength: 100 })
    expect(result[0].gateTicks).toBe(12)
    expect(result[0].deltaTicks).toBe(-1)
    expect(result[1].deltaTicks).toBe(1)
  })

  it('applies quantize strength and delays offbeats for swing', () => {
    const offbeat = [{ ...notes[0], tick: 6 }]
    expect(
      expressionChanges(offbeat, { ...defaults, swing: 50, quantizeStrength: 100 })[0].deltaTicks
    ).toBe(3)
    expect(
      expressionChanges([{ ...notes[0], tick: 4 }], { ...defaults, quantizeStrength: 50 })[0]
        .deltaTicks
    ).toBe(1)
    expect(
      expressionChanges(offbeat, { ...defaults, grid: 0, swing: 50, quantizeStrength: 100 })[0]
        .deltaTicks
    ).toBe(0)
  })
})
