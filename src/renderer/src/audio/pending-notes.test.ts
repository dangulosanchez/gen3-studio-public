import { describe, expect, it } from 'vitest'
import {
  ENTRY_IDLE_MS,
  HELD_RECHECK_MS,
  LOOP_LEAD_SECONDS,
  PendingNotesStore,
  TAKE_REST_MS,
  pendingCommitDelay
} from './pending-notes'

const note = (eventId: string, tick = 0): Parameters<PendingNotesStore['add']>[0] => ({
  eventId,
  track: 0,
  tick,
  ticks: 6,
  key: 60,
  velocity: 100
})

describe('notes waiting to reach the score', () => {
  it('tells its one subscriber about each note, and nothing else re-renders', () => {
    const store = new PendingNotesStore()
    let published = 0
    store.subscribe(() => (published += 1))
    store.add(note('rapid:1'))
    store.add(note('rapid:2', 12))
    expect(store.getSnapshot().map((n) => n.eventId)).toEqual(['rapid:1', 'rapid:2'])
    expect(published).toBe(2)
  })

  it('drops a batch once it has reached the score, and stays quiet otherwise', () => {
    const store = new PendingNotesStore()
    store.add(note('rapid:1'))
    store.add(note('rapid:2'))
    const before = store.getSnapshot()
    let published = 0
    store.subscribe(() => (published += 1))
    store.remove(new Set(['rapid:9']))
    expect(store.getSnapshot()).toBe(before)
    store.remove(new Set(['rapid:1']))
    expect(store.getSnapshot().map((n) => n.eventId)).toEqual(['rapid:2'])
    expect(published).toBe(1)
  })
})

describe('when queued notes are sent', () => {
  const take = (overrides: Partial<Parameters<typeof pendingCommitDelay>[0]> = {}): number =>
    pendingCommitDelay({
      playing: true,
      secondsToLoopEnd: 60,
      leadAlreadySent: false,
      keysHeld: false,
      ...overrides
    })

  it('sends step entry and stopped input almost at once', () => {
    expect(take({ playing: false })).toBe(ENTRY_IDLE_MS)
    expect(take({ playing: false, secondsToLoopEnd: 0 })).toBe(ENTRY_IDLE_MS)
  })

  it('waits for a rest in a playing take, however long the take runs', () => {
    expect(take()).toBe(TAKE_REST_MS)
    expect(take({ secondsToLoopEnd: Number.POSITIVE_INFINITY })).toBe(TAKE_REST_MS)
  })

  it('never sends while keys are held, rest or loop lead alike', () => {
    // A chord held past the rest used to be sent, and the score rebuilt,
    // under the player's hands.
    expect(take({ keysHeld: true })).toBe(HELD_RECHECK_MS)
    expect(take({ keysHeld: true, secondsToLoopEnd: LOOP_LEAD_SECONDS - 1 })).toBe(HELD_RECHECK_MS)
    expect(take({ playing: false, keysHeld: true })).toBe(ENTRY_IDLE_MS)
  })

  it('sends once as the loop approaches, so the notes reach the next pass', () => {
    expect(take({ secondsToLoopEnd: LOOP_LEAD_SECONDS + 0.5 })).toBe(500)
    expect(take({ secondsToLoopEnd: LOOP_LEAD_SECONDS - 1 })).toBe(0)
    expect(take({ secondsToLoopEnd: LOOP_LEAD_SECONDS - 1, leadAlreadySent: true })).toBe(
      TAKE_REST_MS
    )
  })
})
