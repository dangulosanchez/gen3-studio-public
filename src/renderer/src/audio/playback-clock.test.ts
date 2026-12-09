import { describe, expect, it } from 'vitest'
import { HARDWARE_TIME_SCALE } from '@gen3/rom-audio'
import { advancePlaybackTick } from './playback-clock'
// A second of audio is 1/HARDWARE_TIME_SCALE of a written second of score.
const real = 1 / HARDWARE_TIME_SCALE
const timing = {
  ticksPerBeat: 24,
  loopTicks: 96,
  loopStartTicks: 24,
  tempoChanges: [
    { tick: 0, beatsPerMinute: 120 },
    { tick: 48, beatsPerMinute: 60 }
  ]
}
describe('capture clock interpolation', () => {
  it('fills the time between reports without quantizing it to ticks', () => {
    expect(advancePlaybackTick(0, 0.01, timing, true, 1)).toBeCloseTo(0.48 * real)
    expect(advancePlaybackTick(0, 0.01, timing, true, 0.5)).toBeCloseTo(0.24 * real)
  })
  it('integrates through a tempo change', () => {
    // Half a second at 48 ticks a second, then the rest at 24.
    expect(advancePlaybackTick(24, 1, timing, true, 1)).toBeCloseTo(48 + (real - 0.5) * 24, 9)
  })
  it('wraps to the authored landing, including multiple passes', () => {
    expect(advancePlaybackTick(84, HARDWARE_TIME_SCALE, timing, true, 1)).toBeCloseTo(48, 9)
    expect(advancePlaybackTick(84, 6 * HARDWARE_TIME_SCALE, timing, true, 1)).toBeCloseTo(48, 9)
    expect(advancePlaybackTick(84, 1, timing, false, 1)).toBe(96)
  })
  it('runs at the console’s pace, 0.454% under the written tempo', () => {
    // Ten seconds at 120 BPM is 480 ticks as written; the game covers 477.8.
    const flat = { ...timing, loopTicks: 10_000, tempoChanges: [{ tick: 0, beatsPerMinute: 120 }] }
    expect(advancePlaybackTick(0, 10, flat, false, 1)).toBeCloseTo(477.82, 2)
  })
  it('does not rewind when the last rendered frame is ahead of the context', () => {
    expect(advancePlaybackTick(12, -0.002, timing, true, 1)).toBe(12)
  })
})
