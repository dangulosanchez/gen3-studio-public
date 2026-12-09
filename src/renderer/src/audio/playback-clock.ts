import { HARDWARE_TIME_SCALE } from '@gen3/rom-audio'
interface Timing {
  readonly ticksPerBeat: number
  readonly loopTicks: number
  readonly loopStartTicks: number | null
  readonly tempoChanges: readonly { readonly tick: number; readonly beatsPerMinute: number }[]
}
/**
 * Advances through tempo segments in score time, including a nonzero loop landing.
 *
 * Real seconds run the score at the console's pace, `HARDWARE_TIME_SCALE`
 * slower than the written tempo (59.7275 engine frames a second, not 60), as
 * the synth now plays it.
 */
export function advancePlaybackTick(
  tick: number,
  seconds: number,
  timing: Timing,
  looping: boolean,
  speed: number
): number {
  const toSeconds = (target: number): number => {
    let previous = 0,
      elapsed = 0,
      bpm = timing.tempoChanges[0]?.beatsPerMinute ?? 150
    for (const change of timing.tempoChanges) {
      if (change.tick > target) break
      elapsed += ((change.tick - previous) * 60) / (bpm * timing.ticksPerBeat)
      previous = change.tick
      bpm = change.beatsPerMinute
    }
    return elapsed + ((target - previous) * 60) / (bpm * timing.ticksPerBeat)
  }
  const end = toSeconds(timing.loopTicks)
  let target = toSeconds(tick) + (Math.max(0, seconds) * speed) / HARDWARE_TIME_SCALE
  if (target >= end) {
    const landing = toSeconds(timing.loopStartTicks ?? 0)
    if (looping && end > landing) target = landing + ((target - end) % (end - landing))
    else return timing.loopTicks
  }
  let previous = 0,
    elapsed = 0,
    bpm = timing.tempoChanges[0]?.beatsPerMinute ?? 150
  for (const change of timing.tempoChanges) {
    const span = ((change.tick - previous) * 60) / (bpm * timing.ticksPerBeat)
    if (elapsed + span > target) break
    elapsed += span
    previous = change.tick
    bpm = change.beatsPerMinute
  }
  return previous + ((target - elapsed) * bpm * timing.ticksPerBeat) / 60
}
