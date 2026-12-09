import { describe, expect, it } from 'vitest'
import { HARDWARE_TIME_SCALE } from '@gen3/rom-audio'
import { HeardClock, eventTime, heardAudioTime } from './heard-clock'

// 120 bpm at 24 ticks a beat: 48 ticks a second as written, and a hair under
// that at the console's 59.7275 frames a second, which is what is heard.
const tps = 48 / HARDWARE_TIME_SCALE
const timing = {
  ticksPerBeat: 24,
  loopTicks: 480,
  loopStartTicks: 96,
  tempoChanges: [{ tick: 0, beatsPerMinute: 120 }]
}

describe('what the listener is hearing', () => {
  it('uses the output timestamp, which already includes every buffer', () => {
    const context = {
      currentTime: 10.5,
      outputLatency: 0.2,
      getOutputTimestamp: () => ({ contextTime: 10.4, performanceTime: 5_000 })
    }
    expect(heardAudioTime(context, 5_010, 5_030)).toBeCloseTo(10.41, 9)
  })

  it('falls back to the render clock less the reported latency', () => {
    const context = { currentTime: 10.5, outputLatency: 0.03, baseLatency: 0.01 }
    expect(heardAudioTime(context, 5_000, 5_020)).toBeCloseTo(10.5 - 0.04 - 0.02, 9)
    const silent = {
      currentTime: 2,
      outputLatency: 0.05,
      getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 })
    }
    expect(heardAudioTime(silent, 100, 100)).toBeCloseTo(1.95, 9)
  })

  it('trusts an event’s own time only when it is plausible', () => {
    expect(eventTime(900, 1_000)).toBe(900)
    expect(eventTime(undefined, 1_000)).toBe(1_000)
    expect(eventTime(0, 1_000)).toBe(1_000)
    expect(eventTime(1_100, 1_000)).toBe(1_000)
    expect(eventTime(1_002, 1_000)).toBe(1_000)
    expect(eventTime(-5_000, 10_000)).toBe(10_000)
  })
})

describe('mapping a heard moment onto the score', () => {
  it('maps from the report before the moment, not the newest one', () => {
    const clock = new HeardClock()
    clock.record({ tick: 100, audioTime: 1.0 })
    clock.record({ tick: 101.6, audioTime: 1.0333 })
    // 20 ms after the first report and before the second.
    expect(clock.tickAt(1.02, timing, true, 1)?.tick).toBeCloseTo(100 + 0.02 * tps, 6)
    expect(clock.tickAt(1.05, timing, true, 1)?.tick).toBeCloseTo(101.6 + 0.0167 * tps, 6)
  })

  it('sees back across a loop wrap the listener has not heard yet', () => {
    const clock = new HeardClock()
    clock.record({ tick: 478, audioTime: 2.0 })
    clock.record({ tick: 97, audioTime: 2.05 })
    // Still hearing the end of the loop, though the worklet has wrapped.
    expect(clock.tickAt(2.03, timing, true, 1)?.tick).toBeCloseTo(478 + 0.03 * tps, 6)
    // Past the end, mapped from the same report, it lands after the landing.
    expect(clock.tickAt(2.045, timing, true, 1)?.tick).toBeCloseTo(
      96 + (478 + 0.045 * tps - 480),
      6
    )
    expect(clock.tickAt(2.06, timing, true, 1)?.tick).toBeCloseTo(97 + 0.01 * tps, 6)
  })

  it('reads a moment before playback as the start, and says how long before', () => {
    const clock = new HeardClock()
    clock.reset({ tick: 48, audioTime: 3.0 })
    expect(clock.tickAt(2.4, timing, true, 1)).toEqual({
      tick: 48,
      beforeStart: 0.6000000000000001
    })
    expect(clock.tickAt(3.5, timing, true, 1)?.tick).toBeCloseTo(48 + 0.5 * tps, 6)
  })

  it('starts over when the transport does', () => {
    const clock = new HeardClock()
    clock.record({ tick: 200, audioTime: 5 })
    clock.record({ tick: 10, audioTime: 1 })
    expect(clock.tickAt(1.5, timing, true, 1)?.tick).toBeCloseTo(10 + 0.5 * tps, 6)
    clock.reset(null)
    expect(clock.empty).toBe(true)
    expect(clock.tickAt(1.5, timing, true, 1)).toBeNull()
  })

  it('keeps about a second of history', () => {
    const clock = new HeardClock()
    for (let report = 0; report < 300; report += 1) {
      clock.record({ tick: report * 1.6, audioTime: report / 30 })
    }
    // Well inside the kept second; a moment older than that reads as its start.
    expect(clock.tickAt(299 / 30 - 0.5, timing, false, 1)?.beforeStart).toBe(0)
    expect(clock.tickAt(299 / 30 - 2, timing, false, 1)?.beforeStart).toBeGreaterThan(0)
  })
})
