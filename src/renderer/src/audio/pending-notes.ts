/**
 * Notes played into the score that the score does not have yet.
 *
 * Step and Record queue each note and send them to the main process in
 * batches. Until a batch's reload arrives, the notes are drawn from here, by
 * a small layer of their own. They used to be spliced into the timeline
 * instead, which re-rendered the whole roll (and renumbered every later
 * note's key) once per note — in the middle of a take, while the next key
 * was waiting on the same thread.
 */
export interface PendingNote {
  readonly eventId: string
  readonly track: number
  readonly tick: number
  readonly ticks: number
  readonly key: number
  readonly velocity: number
}

export class PendingNotesStore {
  #notes: readonly PendingNote[] = []
  readonly #listeners = new Set<() => void>()

  readonly getSnapshot = (): readonly PendingNote[] => this.#notes

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  add(note: PendingNote): void {
    this.#notes = [...this.#notes, note]
    this.#publish()
  }

  /** Drops notes whose batch has reached the score, or failed to. */
  remove(eventIds: ReadonlySet<string>): void {
    if (eventIds.size === 0) return
    const next = this.#notes.filter((note) => !eventIds.has(note.eventId))
    if (next.length === this.#notes.length) return
    this.#notes = next
    this.#publish()
  }

  #publish(): void {
    for (const listener of this.#listeners) listener()
  }
}

/** The quiet a playing take needs before its queued notes are sent. */
export const TAKE_REST_MS = 1_200
/** How soon to look again while keys are held. */
export const HELD_RECHECK_MS = 100
/** Step entry and a stopped transport send almost at once. */
export const ENTRY_IDLE_MS = 180
/**
 * How long before a loop's end a playing take sends what it has, so the
 * notes reach the next pass: time for the edit and the queued schedule.
 */
export const LOOP_LEAD_SECONDS = 3

export interface TakeTiming {
  /** A Record take is running with the transport playing. */
  readonly playing: boolean
  /** Until the score loops, as heard; Infinity for a score that does not. */
  readonly secondsToLoopEnd: number
  /** This pass's notes were already sent on the approach to its end. */
  readonly leadAlreadySent: boolean
  /** Keys are down: the phrase is not over, whatever the clock says. */
  readonly keysHeld: boolean
}

/**
 * When to send queued notes.
 *
 * Sending a batch costs the main thread an edit, a reload and several
 * renders. While a take plays that waits for the player to rest, so it lands
 * between phrases rather than under the next key; failing a rest, it goes
 * once per pass, shortly before the loop wraps, so the notes are heard on the
 * next one. Nothing else interrupts a phrase. Stopping sends the rest.
 *
 * A held key is the middle of a phrase. The rest used to be counted from the
 * last key to come up, so a chord held longer than the rest had its batch
 * sent, and the score rebuilt, under the player's hands. While keys are down
 * this only says when to look again; letting go starts the rest afresh.
 */
export function pendingCommitDelay(take: TakeTiming): number {
  if (!take.playing) return ENTRY_IDLE_MS
  if (take.keysHeld) return HELD_RECHECK_MS
  const untilLead = (take.secondsToLoopEnd - LOOP_LEAD_SECONDS) * 1000
  if (untilLead > 0) return Math.min(TAKE_REST_MS, untilLead)
  return take.leadAlreadySent ? TAKE_REST_MS : 0
}
