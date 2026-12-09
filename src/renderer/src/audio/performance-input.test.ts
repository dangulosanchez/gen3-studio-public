import { describe, expect, it, vi } from 'vitest'
import {
  PerformanceInputController,
  type PerformanceInputPress,
  type PerformanceNoteInsertion
} from './performance-input'

function fixture(overrides: Partial<PerformanceInputPress> = {}): {
  request: PerformanceInputPress
  order: string[]
  inserted: PerformanceNoteInsertion[]
  moved: number[]
  noteOff: ReturnType<typeof vi.fn>
  errors: string[]
} {
  const order: string[] = []
  const inserted: PerformanceNoteInsertion[] = []
  const moved: number[] = []
  const errors: string[] = []
  const noteOff = vi.fn((id: string) => order.push(`off:${id}`))
  return {
    order,
    inserted,
    moved,
    noteOff,
    errors,
    request: {
      sourceId: 'KeyA',
      key: 60,
      track: 2,
      velocity: 96,
      mode: 'audition',
      playback: null,
      step: {
        cursorTick: 12,
        fixedGateTicks: 6,
        advanceTicks: 6,
        loopTicks: 96,
        loops: true
      },
      audition: {
        noteOn: async (id) => {
          order.push(`on:${id}`)
          return true
        },
        noteOff
      },
      insert: (note) => inserted.push(note),
      moveCursor: (tick) => moved.push(tick),
      signalActivity: () => order.push('activity'),
      reportError: (message) => errors.push(message),
      ...overrides
    }
  }
}

describe('performance input controller', () => {
  it('puts audition on the wire before publishing visual state or activity', () => {
    const controller = new PerformanceInputController()
    const test = fixture()
    controller.subscribe(() => test.order.push('snapshot'))

    expect(controller.press(test.request)).toBe(true)
    expect(test.order.slice(0, 3)).toEqual(['on:performance:KeyA:1', 'snapshot', 'activity'])
    expect(controller.getSnapshot().heldSourceIds).toEqual(['KeyA'])
  })

  it('ignores key repeat and gives every later gesture a fresh voice identity', () => {
    const controller = new PerformanceInputController()
    const test = fixture()
    expect(controller.press(test.request)).toBe(true)
    expect(controller.press(test.request)).toBe(false)
    controller.release('KeyA', 0)
    expect(controller.press(test.request)).toBe(true)
    expect(test.order.filter((entry) => entry.startsWith('on:'))).toEqual([
      'on:performance:KeyA:1',
      'on:performance:KeyA:2'
    ])
  })

  it('writes stopped step entry immediately and advances on release', () => {
    const controller = new PerformanceInputController()
    const test = fixture({ mode: 'step' })
    controller.press(test.request)

    expect(test.inserted).toEqual([
      { track: 2, localTick: 12, key: 60, velocity: 96, gateTicks: 6 }
    ])
    expect(test.moved).toEqual([])
    controller.release('KeyA', 0)
    expect(test.moved).toEqual([18])
  })

  it('latches rolled chords to one cursor and advances only after the final release', () => {
    const controller = new PerformanceInputController()
    const test = fixture({ mode: 'step' })
    controller.press(test.request)
    controller.press({
      ...test.request,
      sourceId: 'KeyD',
      key: 64,
      step: { ...test.request.step, cursorTick: 18 }
    })
    controller.release('KeyA', 0)
    expect(test.moved).toEqual([])
    controller.press({ ...test.request, sourceId: 'KeyG', key: 67 })
    controller.release('KeyD', 0)
    controller.release('KeyG', 0)
    expect(test.inserted.map((note) => note.localTick)).toEqual([12, 12, 12])
    expect(test.moved).toEqual([18])
    controller.press({ ...test.request, step: { ...test.request.step, cursorTick: 18 } })
    expect(test.inserted.at(-1)?.localTick).toBe(18)
  })

  it('arms recording without writing notes while transport is stopped', () => {
    const controller = new PerformanceInputController()
    const test = fixture({ mode: 'record' })
    controller.press(test.request)
    controller.release('KeyA', 0)
    expect(test.order[0]).toContain('on:')
    expect(test.inserted).toEqual([])
    expect(test.moved).toEqual([])
  })

  it('keeps Step at the cursor even if a playing transport is supplied', () => {
    const controller = new PerformanceInputController()
    const test = fixture({
      mode: 'step',
      playback: {
        reportedTick: 72,
        latencySeconds: 0,
        tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
        ticksPerBeat: 24,
        gridTicks: 6,
        loopTicks: 96,
        loops: true,
        loopLandingTick: 0
      }
    })
    controller.press(test.request)
    controller.release('KeyA', 80)
    expect(test.inserted[0]).toMatchObject({ localTick: 12, gateTicks: 6 })
    expect(test.moved).toEqual([18])
  })

  it('keeps a short live hold unsnapped while snapping its attack', () => {
    const controller = new PerformanceInputController()
    const test = fixture({
      mode: 'record',
      playback: {
        reportedTick: 25,
        latencySeconds: 0,
        tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
        ticksPerBeat: 24,
        gridTicks: 6,
        loopTicks: 96,
        loops: true,
        loopLandingTick: 0
      }
    })
    controller.press(test.request)
    controller.release('KeyA', 27)

    expect(test.inserted).toEqual([
      { track: 2, localTick: 24, key: 60, velocity: 96, gateTicks: 2 }
    ])
    expect(test.moved).toEqual([26])
  })

  it('clamps a wrapped capture to the writable end of its score pass', () => {
    const controller = new PerformanceInputController()
    const test = fixture({
      mode: 'record',
      playback: {
        reportedTick: 90,
        latencySeconds: 0,
        tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
        ticksPerBeat: 24,
        gridTicks: 6,
        loopTicks: 96,
        loops: true,
        loopLandingTick: 0
      }
    })
    controller.press(test.request)
    controller.release('KeyA', 12)

    expect(test.inserted[0]).toMatchObject({ localTick: 90, gateTicks: 6 })
  })

  it('all-notes-off records active captures but dispose only silences them', () => {
    const capture = {
      reportedTick: 10,
      latencySeconds: 0,
      tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
      ticksPerBeat: 24,
      gridTicks: 0,
      loopTicks: 96,
      loops: true,
      loopLandingTick: 0
    }
    const controller = new PerformanceInputController()
    const first = fixture({ mode: 'record', playback: capture })
    controller.press(first.request)
    controller.releaseAll(14)
    expect(first.inserted[0]?.gateTicks).toBe(4)

    const second = fixture({ sourceId: 'KeyS', mode: 'record', playback: capture })
    controller.press(second.request)
    controller.dispose()
    expect(second.inserted).toEqual([])
    expect(second.noteOff).toHaveBeenCalledOnce()
  })

  it('turns a late asynchronous note-on back off after physical release', async () => {
    let finish!: (started: boolean) => void
    const test = fixture({
      audition: {
        noteOn: () =>
          new Promise<boolean>((resolve) => {
            finish = resolve
          }),
        noteOff: vi.fn()
      }
    })
    const controller = new PerformanceInputController()
    controller.press(test.request)
    controller.release('KeyA', 0)
    finish(true)
    await Promise.resolve()

    expect(test.request.audition.noteOff).toHaveBeenCalledTimes(2)
  })
})

it('keeps a bounded Listen-only history without recording Step or Record notes twice', () => {
  let now = 1000
  const input = new PerformanceInputController(() => now)
  const { request } = fixture()
  input.press(request)
  now = 1500
  input.release(request.sourceId, 0)
  expect(input.recentNotes()).toMatchObject([{ key: 60, startedAt: 1000, endedAt: 1500 }])
  input.press({ ...request, mode: 'step' })
  now = 2000
  input.release(request.sourceId, 0)
  expect(input.recentNotes()).toHaveLength(1)
  input.press({
    ...request,
    mode: 'record',
    playback: {
      reportedTick: 24,
      latencySeconds: 0,
      tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
      ticksPerBeat: 24,
      gridTicks: 6,
      loopTicks: 96,
      loops: true,
      loopLandingTick: 0
    }
  })
  now = 2500
  input.release(request.sourceId, 48)
  expect(input.recentNotes()).toHaveLength(1)
  now = 32000
  expect(input.recentNotes()).toHaveLength(0)
  for (let i = 0; i < 270; i++) {
    input.press(request)
    input.release(request.sourceId, 0)
  }
  expect(input.recentNotes()).toHaveLength(256)
  input.dispose()
  expect(input.recentNotes()).toHaveLength(0)
})

describe('keys handled late', () => {
  it('keeps a key sounding as long as it was held, though both edges were handled at once', () => {
    vi.useFakeTimers()
    try {
      let clock = 1_000
      const controller = new PerformanceInputController(() => clock)
      const test = fixture()
      // Struck at 900 and released at 1,000, but the main thread was busy and
      // ran both handlers at 1,000.
      controller.press({ ...test.request, at: 900 })
      controller.release('KeyA', 0, 1_000)
      expect(test.noteOff).not.toHaveBeenCalled()
      clock = 1_099
      vi.advanceTimersByTime(99)
      expect(test.noteOff).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(test.noteOff).toHaveBeenCalledWith('performance:KeyA:1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets go at once when the key was handled on time', () => {
    let clock = 1_000
    const controller = new PerformanceInputController(() => clock)
    const test = fixture()
    controller.press({ ...test.request, at: 1_000 })
    clock = 1_250
    controller.release('KeyA', 0, 1_249)
    expect(test.noteOff).toHaveBeenCalledTimes(1)
  })

  it('sends held-back note-offs at once when everything is released', () => {
    vi.useFakeTimers()
    try {
      const controller = new PerformanceInputController(() => 1_000)
      const test = fixture()
      controller.press({ ...test.request, at: 700 })
      controller.release('KeyA', 0, 1_000)
      expect(test.noteOff).not.toHaveBeenCalled()
      controller.releaseAll(0)
      expect(test.noteOff).toHaveBeenCalledTimes(1)
      vi.runAllTimers()
      expect(test.noteOff).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('remembers a Listen phrase by when its keys moved, not when they were handled', () => {
    let clock = 5_000
    const controller = new PerformanceInputController(() => clock)
    const test = fixture()
    controller.press({ ...test.request, at: 4_800 })
    clock = 5_400
    controller.release('KeyA', 0, 5_300)
    expect(controller.recentNotes()).toEqual([
      expect.objectContaining({ startedAt: 4_800, endedAt: 5_300 })
    ])
  })

  it('writes a recorded note from the ticks it was given, whenever the handler ran', () => {
    const controller = new PerformanceInputController(() => 2_000)
    const test = fixture({
      mode: 'record',
      playback: {
        reportedTick: 48,
        latencySeconds: 0,
        tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
        ticksPerBeat: 24,
        gridTicks: 0,
        loopTicks: 960,
        loops: true,
        loopLandingTick: 0
      }
    })
    controller.press({ ...test.request, at: 1_500 })
    controller.release('KeyA', 60, 1_750)
    expect(test.inserted).toEqual([
      expect.objectContaining({ localTick: 48, gateTicks: 12, key: 60 })
    ])
  })
})

describe('chords in Record', () => {
  // 120 bpm, 24 ticks a beat: 48 ticks a second. A sixteenth grid is 6 ticks.
  const playback = (reportedTick: number, gridTicks = 6): PerformanceInputPress['playback'] => ({
    reportedTick,
    latencySeconds: 0,
    tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
    ticksPerBeat: 24,
    gridTicks,
    loopTicks: 960,
    loops: true,
    loopLandingTick: 0
  })
  const strike = (
    controller: PerformanceInputController,
    sourceId: string,
    key: number,
    at: number,
    tick: number,
    inserted: PerformanceNoteInsertion[],
    gridTicks = 6
  ): void => {
    const test = fixture({ mode: 'record', sourceId, key, playback: playback(tick, gridTicks) })
    controller.press({ ...test.request, at, insert: (note) => inserted.push(note) })
  }

  it('keeps a chord together when its keys straddle the middle of a grid step', () => {
    const controller = new PerformanceInputController(() => 2_000)
    const inserted: PerformanceNoteInsertion[] = []
    // 2.9, 3.1 and 3.4 ticks: alone they would snap to 0, 6 and 6.
    strike(controller, 'KeyA', 60, 1_000, 2.9, inserted)
    strike(controller, 'KeyD', 64, 1_004, 3.1, inserted)
    strike(controller, 'KeyG', 67, 1_011, 3.4, inserted)
    controller.release('KeyA', 26.9, 1_500)
    controller.release('KeyD', 26.9, 1_500)
    controller.release('KeyG', 26.9, 1_500)
    expect(inserted.map((note) => note.localTick)).toEqual([0, 0, 0])
  })

  it('lands a chord on one tick with the grid off, each key its own length', () => {
    const controller = new PerformanceInputController(() => 2_000)
    const inserted: PerformanceNoteInsertion[] = []
    strike(controller, 'KeyA', 60, 1_000, 10.4, inserted, 0)
    strike(controller, 'KeyD', 64, 1_015, 11.1, inserted, 0)
    controller.release('KeyD', 20.6, 1_200)
    controller.release('KeyA', 34.6, 1_500)
    expect(inserted).toEqual([
      // Each ends where its own key came up: ticks 21 and 35.
      expect.objectContaining({ key: 64, localTick: 10, gateTicks: 11 }),
      expect.objectContaining({ key: 60, localTick: 10, gateTicks: 25 })
    ])
  })

  it('leaves notes struck further apart as separate onsets', () => {
    const controller = new PerformanceInputController(() => 2_000)
    const inserted: PerformanceNoteInsertion[] = []
    strike(controller, 'KeyA', 60, 1_000, 2.9, inserted)
    strike(controller, 'KeyD', 64, 1_050, 5.3, inserted)
    controller.release('KeyA', 20, 1_400)
    controller.release('KeyD', 20, 1_400)
    expect(inserted.map((note) => note.localTick)).toEqual([0, 6])
  })

  it('measures the window from the chord’s first key, so a run cannot chain', () => {
    const controller = new PerformanceInputController(() => 2_000)
    const inserted: PerformanceNoteInsertion[] = []
    strike(controller, 'KeyA', 60, 1_000, 10, inserted, 0)
    strike(controller, 'KeyS', 62, 1_030, 11.4, inserted, 0)
    strike(controller, 'KeyD', 64, 1_060, 12.9, inserted, 0)
    for (const key of ['KeyA', 'KeyS', 'KeyD']) controller.release(key, 30, 1_400)
    expect(inserted.map((note) => note.localTick)).toEqual([10, 10, 13])
  })
})
