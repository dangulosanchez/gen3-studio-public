import { playbackCaptureGate, playbackCaptureTick } from './song-editing'

export type PerformanceInputMode = 'off' | 'audition' | 'step' | 'record'

export interface PerformanceNoteInsertion {
  readonly track: number
  readonly localTick: number
  readonly key: number
  readonly velocity: number
  readonly gateTicks: number
}

export interface PerformancePlaybackCapture {
  readonly reportedTick: number
  readonly latencySeconds: number
  readonly tempoChanges: readonly {
    readonly tick: number
    readonly beatsPerMinute: number
  }[]
  readonly ticksPerBeat: number
  readonly gridTicks: number
  readonly loopTicks: number
  readonly loops: boolean
  readonly loopLandingTick: number | null
}

export interface PerformanceStepEntry {
  readonly cursorTick: number
  readonly fixedGateTicks: number
  readonly advanceTicks: number
  readonly loopTicks: number
  readonly loops: boolean
}

export interface PerformanceAuditionSink {
  readonly noteOn: (id: string, track: number, key: number, velocity: number) => Promise<boolean>
  readonly noteOff: (id: string) => void
}

export interface PerformanceInputPress {
  readonly sourceId: string
  readonly key: number
  readonly track: number
  readonly velocity: number
  readonly mode: PerformanceInputMode
  readonly playback: PerformancePlaybackCapture | null
  readonly step: PerformanceStepEntry
  readonly audition: PerformanceAuditionSink
  readonly insert: (note: PerformanceNoteInsertion) => void
  readonly moveCursor: (tick: number) => void
  readonly signalActivity?: () => void
  readonly reportError: (message: string) => void
  /**
   * When the key was struck, as a `performance.now()` time: an input event's
   * own stamp. The handler that calls `press` may run well after it.
   */
  readonly at?: number
}

export interface PerformanceInputSnapshot {
  readonly recentCount: number
  readonly heldSourceIds: readonly string[]
}

interface HeldPerformanceNote {
  readonly listenStartedAt: number | null
  /** When the key went down, and when its note-on was actually sent. */
  readonly pressedAt: number
  readonly soundingSince: number
  readonly id: string
  readonly sourceId: string
  readonly key: number
  readonly track: number
  readonly velocity: number
  readonly audition: PerformanceAuditionSink
  readonly insert: (note: PerformanceNoteInsertion) => void
  readonly moveCursor: (tick: number) => void
  readonly reportError: (message: string) => void
  readonly capture: HeldPlaybackCapture | null
}

/**
 * Keys struck this close together in Record are one chord.
 *
 * Each key is placed by its own moment, and a hand never lands a chord in
 * one: its notes arrive a few milliseconds apart. Placed one by one they fall
 * on neighbouring ticks (a flam), or either side of a grid step's midpoint
 * (half the chord a sixteenth late). So a chord's keys share the first one's
 * start. The window runs from that first key, not from key to key, so a fast
 * run cannot chain into one chord: 35 ms is shorter than a 32nd note at
 * 160 bpm.
 */
export const CHORD_WINDOW_MS = 35

interface HeldPlaybackCapture extends Omit<PerformancePlaybackCapture, 'gridTicks'> {
  readonly startTick: number
  readonly heardStartTick: number
}

/**
 * Timing-critical musical input, deliberately independent of React.
 *
 * Every input source eventually becomes a press/release pair here. Audition is
 * dispatched before subscribers are notified, so keyboard LEDs, inspectors and
 * other rendering work can never sit in front of sound. The score remains
 * authoritative: this controller emits normalized insertions to its existing
 * ordered queue rather than maintaining a second composition model.
 */
export interface RecentPerformanceNote {
  readonly track: number
  readonly key: number
  readonly velocity: number
  readonly startedAt: number
  readonly endedAt: number
}

export class PerformanceInputController {
  readonly #now: () => number
  #recent: RecentPerformanceNote[] = []
  constructor(now: () => number = () => performance.now()) {
    this.#now = now
  }
  recentNotes(): readonly RecentPerformanceNote[] {
    const cutoff = this.#now() - 30_000
    return this.#recent.filter((n) => n.startedAt >= cutoff)
  }
  clearRecent(): void {
    this.#recent = []
    this.#publish()
  }
  #remember(held: HeldPerformanceNote, endedAt: number): void {
    if (held.listenStartedAt === null) return
    this.#recent = [
      ...this.recentNotes(),
      {
        track: held.track,
        key: held.key,
        velocity: held.velocity,
        startedAt: held.listenStartedAt,
        endedAt
      }
    ]
      .filter((n) => n.startedAt >= this.#now() - 30_000)
      .slice(-256)
  }

  readonly #held = new Map<string, HeldPerformanceNote>()
  /** Note-offs held back so a late-handled key still sounds as long as it was held. */
  readonly #pendingOffs = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; off: () => void }
  >()
  readonly #listeners = new Set<() => void>()
  #stepChord: { request: PerformanceInputPress; sources: Set<string> } | null = null
  /** The Record chord the next key may join, by when and where it started. */
  #recordChord: {
    readonly pressedAt: number
    readonly track: number
    readonly capture: HeldPlaybackCapture
  } | null = null
  #sequence = 0
  #snapshot: PerformanceInputSnapshot = { heldSourceIds: [], recentCount: 0 }

  readonly getSnapshot = (): PerformanceInputSnapshot => this.#snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  press(request: PerformanceInputPress): boolean {
    if (request.mode === 'off' || this.#held.has(request.sourceId)) return false

    const id = `performance:${request.sourceId}:${++this.#sequence}`
    const now = this.#now()
    const pressedAt = Math.min(request.at ?? now, now)
    const capture =
      request.mode === 'record' && request.playback
        ? this.#joinRecordChord(
            this.#beginPlaybackCapture(request.playback),
            request.track,
            pressedAt
          )
        : null
    const held: HeldPerformanceNote = {
      listenStartedAt: request.mode === 'audition' ? pressedAt : null,
      pressedAt,
      soundingSince: now,
      id,
      sourceId: request.sourceId,
      key: request.key,
      track: request.track,
      velocity: request.velocity,
      audition: request.audition,
      insert: request.insert,
      moveCursor: request.moveCursor,
      reportError: request.reportError,
      capture
    }
    this.#held.set(request.sourceId, held)

    // The fast path is intentionally first. React learns that the key is held
    // only after the AudioWorklet has received its note-on message.
    try {
      void request.audition
        .noteOn(id, request.track, request.key, request.velocity)
        .then((started) => {
          const current = this.#held.get(request.sourceId)
          if (current?.id !== id) request.audition.noteOff(id)
          else if (!started)
            request.reportError('That instrument does not produce audio on this key')
        })
        .catch((cause: unknown) => request.reportError(errorMessage(cause)))
    } catch (cause) {
      request.reportError(errorMessage(cause))
    }

    this.#publish()
    request.signalActivity?.()

    if (request.mode === 'step' && !capture) this.#insertStoppedStep(request)
    return true
  }

  /**
   * Ends one physical hold. `at` is when the key came up, from its event.
   *
   * When the main thread was busy, a key's down and up can be handled one
   * after the other, and a note-off sent at once would cut the note to
   * nothing. Given `at`, the note-off waits until the note has sounded for as
   * long as the key was actually held. The written length never depends on
   * this: `reportedTick` is already the moment the key came up.
   */
  release(sourceId: string, reportedTick: number, at?: number): boolean {
    const held = this.#held.get(sourceId)
    if (!held) return false
    this.#held.delete(sourceId)
    const now = this.#now()
    const releasedAt = Math.min(at ?? now, now)
    this.#noteOff(held, releasedAt - held.pressedAt - (now - held.soundingSince))
    this.#remember(held, releasedAt)
    this.#publish()

    if (held.capture) this.#finishPlaybackCapture(held, reportedTick)
    this.#releaseStep(sourceId)
    return true
  }

  /** Ends every physical hold and records live captures at the same instant. */
  releaseAll(reportedTick: number): void {
    // Keys already up may still be sounding out their real length; a stop
    // or a lost focus ends those too.
    this.#flushPendingOffs()
    if (this.#held.size === 0) return
    const heldNotes = [...this.#held.values()]
    this.#held.clear()
    const now = this.#now()
    for (const held of heldNotes) {
      held.audition.noteOff(held.id)
      this.#remember(held, now)
    }
    this.#publish()
    for (const held of heldNotes) {
      if (held.capture) this.#finishPlaybackCapture(held, reportedTick)
      this.#releaseStep(held.sourceId)
    }
  }

  /** Emergency teardown: silence voices without creating edits during unmount. */
  dispose(): void {
    this.#flushPendingOffs()
    for (const held of this.#held.values()) held.audition.noteOff(held.id)
    this.#held.clear()
    this.#stepChord = null
    this.#recordChord = null
    this.#recent = []
    this.#snapshot = { heldSourceIds: [], recentCount: 0 }
  }

  #noteOff(held: HeldPerformanceNote, remainingMs: number): void {
    const off = (): void => held.audition.noteOff(held.id)
    if (!(remainingMs > 4)) {
      off()
      return
    }
    const timer = setTimeout(() => {
      this.#pendingOffs.delete(held.id)
      off()
    }, remainingMs)
    this.#pendingOffs.set(held.id, { timer, off })
  }

  #flushPendingOffs(): void {
    for (const { timer, off } of this.#pendingOffs.values()) {
      clearTimeout(timer)
      off()
    }
    this.#pendingOffs.clear()
  }

  /** A key struck within the chord window of the chord's first key starts with it. */
  #joinRecordChord(
    capture: HeldPlaybackCapture,
    track: number,
    pressedAt: number
  ): HeldPlaybackCapture {
    const chord = this.#recordChord
    if (chord && chord.track === track && pressedAt - chord.pressedAt <= CHORD_WINDOW_MS) {
      return {
        ...capture,
        startTick: chord.capture.startTick,
        heardStartTick: chord.capture.heardStartTick,
        reportedTick: chord.capture.reportedTick
      }
    }
    this.#recordChord = { pressedAt, track, capture }
    return capture
  }

  #beginPlaybackCapture(playback: PerformancePlaybackCapture): HeldPlaybackCapture {
    return {
      ...playback,
      startTick: playbackCaptureTick(
        playback.reportedTick,
        playback.latencySeconds,
        playback.tempoChanges,
        playback.ticksPerBeat,
        playback.gridTicks,
        playback.loopTicks,
        playback.loops,
        playback.loopLandingTick
      ),
      // Grid only places the attack. The physical hold remains unsnapped so a
      // staccato gesture cannot collapse merely because both edges share a cell.
      heardStartTick: playbackCaptureTick(
        playback.reportedTick,
        playback.latencySeconds,
        playback.tempoChanges,
        playback.ticksPerBeat,
        0,
        playback.loopTicks,
        playback.loops,
        playback.loopLandingTick
      )
    }
  }

  #finishPlaybackCapture(held: HeldPerformanceNote, reportedTick: number): void {
    const capture = held.capture
    if (!capture) return
    const endTick = playbackCaptureTick(
      reportedTick,
      capture.latencySeconds,
      capture.tempoChanges,
      capture.ticksPerBeat,
      0,
      capture.loopTicks,
      capture.loops,
      capture.loopLandingTick
    )
    const gateTicks = Math.min(
      Math.max(1, capture.loopTicks - capture.startTick),
      playbackCaptureGate(
        capture.heardStartTick,
        endTick,
        capture.loopTicks,
        capture.loops,
        capture.loopLandingTick,
        reportedTick < capture.reportedTick
      )
    )
    held.insert({
      track: held.track,
      localTick: capture.startTick,
      key: held.key,
      velocity: held.velocity,
      gateTicks
    })
    held.moveCursor(Math.min(capture.loopTicks, capture.startTick + gateTicks))
  }

  #insertStoppedStep(request: PerformanceInputPress): void {
    if (request.step.loops && request.step.cursorTick >= request.step.loopTicks) {
      request.reportError('The entry cursor is at the end of this score')
      return
    }
    this.#stepChord ??= { request, sources: new Set() }
    this.#stepChord.sources.add(request.sourceId)
    request.insert({
      track: request.track,
      localTick: this.#stepChord.request.step.cursorTick,
      key: request.key,
      velocity: request.velocity,
      gateTicks: request.step.fixedGateTicks
    })
  }

  #releaseStep(sourceId: string): void {
    const chord = this.#stepChord
    if (!chord || !chord.sources.delete(sourceId) || chord.sources.size > 0) return
    this.#stepChord = null
    const { request } = chord
    request.moveCursor(
      request.step.cursorTick +
        (request.step.advanceTicks > 0 ? request.step.advanceTicks : request.step.fixedGateTicks)
    )
  }

  #publish(): void {
    this.#snapshot = {
      heldSourceIds: [...this.#held.keys()],
      recentCount: this.recentNotes().length
    }
    for (const listener of this.#listeners) listener()
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
