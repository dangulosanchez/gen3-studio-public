import { advancePlaybackTick } from './playback-clock'

/** A worklet report: the score tick at the end of a block, and that block's context time. */
export interface ClockAnchor {
  readonly tick: number
  readonly audioTime: number
}

export interface ClockTiming {
  readonly ticksPerBeat: number
  readonly loopTicks: number
  readonly loopStartTicks: number | null
  readonly tempoChanges: readonly { readonly tick: number; readonly beatsPerMinute: number }[]
}

/** What `AudioContext` offers for telling when a sample reaches the speakers. */
export interface OutputClock {
  readonly currentTime: number
  readonly outputLatency?: number
  readonly baseLatency?: number
  getOutputTimestamp?(): { contextTime?: number; performanceTime?: number }
}

/** How much history is kept: comfortably more than any output latency. */
const ANCHOR_HISTORY_SECONDS = 1

/**
 * The context time a listener is hearing at `at`, a `performance.now()` time.
 *
 * `getOutputTimestamp` says which sample the device was playing at a known
 * moment, which already accounts for every buffer between the synthesiser and
 * the speakers. Without it, the render clock less the reported latency is the
 * best estimate. Either way the answer is about the event's own moment, so a
 * handler that runs late still lands the note where it was played.
 */
export function heardAudioTime(context: OutputClock, at: number, now: number): number {
  const stamp = context.getOutputTimestamp?.()
  if (
    stamp &&
    typeof stamp.contextTime === 'number' &&
    typeof stamp.performanceTime === 'number' &&
    stamp.performanceTime > 0
  ) {
    return stamp.contextTime + (at - stamp.performanceTime) / 1000
  }
  const latency = (context.outputLatency || 0) + (context.baseLatency || 0)
  return context.currentTime - latency - (now - at) / 1000
}

/**
 * An input event's own time, when the browser gives a believable one.
 *
 * Key and MIDI events carry the moment they happened; the handler can run
 * much later if the main thread was busy. A missing, future or implausibly
 * old stamp falls back to now.
 */
export function eventTime(stamp: number | undefined, now: number): number {
  if (stamp === undefined || !Number.isFinite(stamp) || stamp <= 0) return now
  if (stamp > now + 5 || now - stamp > 2_000) return now
  return Math.min(stamp, now)
}

/**
 * Maps a heard moment onto the score, from the worklet's recent reports.
 *
 * What is heard always trails the newest report by the output latency, so
 * mapping forward from that report alone would need negative time and could
 * not see back across a loop wrap. Keeping a second of reports and mapping
 * forward from the last one at or before the heard moment handles both. A
 * moment before the first report — the count-in, or the first few
 * milliseconds after Play — reads as the start, with how long before it.
 */
export class HeardClock {
  #anchors: ClockAnchor[] = []

  /** Starts over from one known point, or from nothing. */
  reset(anchor: ClockAnchor | null): void {
    this.#anchors = anchor ? [anchor] : []
  }

  record(anchor: ClockAnchor): void {
    const last = this.#anchors.at(-1)
    // A report from before the current history is from a superseded
    // transport (or an estimate the worklet has since corrected); restart.
    if (last && anchor.audioTime < last.audioTime) this.#anchors = []
    this.#anchors.push(anchor)
    const oldest = anchor.audioTime - ANCHOR_HISTORY_SECONDS
    let drop = 0
    while (drop < this.#anchors.length - 1 && this.#anchors[drop + 1].audioTime <= oldest) drop += 1
    if (drop > 0) this.#anchors.splice(0, drop)
  }

  get empty(): boolean {
    return this.#anchors.length === 0
  }

  tickAt(
    audioTime: number,
    timing: ClockTiming,
    looping: boolean,
    speed: number
  ): { readonly tick: number; readonly beforeStart: number } | null {
    const first = this.#anchors[0]
    if (!first) return null
    let anchor: ClockAnchor | null = null
    for (let index = this.#anchors.length - 1; index >= 0; index -= 1) {
      if (this.#anchors[index].audioTime <= audioTime) {
        anchor = this.#anchors[index]
        break
      }
    }
    if (!anchor) return { tick: first.tick, beforeStart: first.audioTime - audioTime }
    return {
      tick: advancePlaybackTick(anchor.tick, audioTime - anchor.audioTime, timing, looping, speed),
      beforeStart: 0
    }
  }
}
