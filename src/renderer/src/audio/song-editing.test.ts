import { describe, expect, it } from 'vitest'
import type { SongTimelineResult } from '@gen3/contracts'
import {
  COMPUTER_KEY_SEMITONES,
  LENGTH_CHOICES,
  barAndBeat,
  changeNoteSelection,
  clipboardInsertions,
  computerKeyboardPitch,
  duplicateTick,
  emptyScoreSelection,
  heardTick,
  joinScoreSelections,
  channelClashes,
  dragResult,
  gridLines,
  notesInMarquee,
  noteIntersectsTickWindow,
  insertTimelineNotes,
  patchTimelineNotes,
  playbackCaptureGate,
  playbackCaptureTick,
  retainEventSelection,
  retainScoreSelection,
  selectionForTrack,
  scoreClipboardOf,
  scrollLeftAfterZoom,
  selectedEventNotes,
  sameSource,
  snapTick,
  quantiseTick,
  summarizeSelection,
  trackFocusNoteRole,
  tickWindowForViewport
} from './song-editing'

describe('computer-keyboard pitches', () => {
  it('lays A through K across one chromatic octave', () => {
    expect(computerKeyboardPitch('KeyA', 4)).toBe(60)
    expect(computerKeyboardPitch('KeyW', 4)).toBe(61)
    expect(computerKeyboardPitch('KeyJ', 4)).toBe(71)
    expect(computerKeyboardPitch('KeyK', 4)).toBe(72)
    expect(Object.keys(COMPUTER_KEY_SEMITONES)).toHaveLength(13)
  })

  it('ignores non-musical keys and clamps the octave before resolving a pitch', () => {
    expect(computerKeyboardPitch('Space', 4)).toBeNull()
    expect(computerKeyboardPitch('KeyA', -20)).toBe(12)
    expect(computerKeyboardPitch('KeyK', 20)).toBe(120)
  })
})

describe('focused-track editing', () => {
  const timeline = timelineWith(
    [
      { track: 0, kind: 'lead' },
      { track: 1, kind: 'bass' }
    ],
    [
      { track: 0, tick: 0, ticks: 6 },
      { track: 1, tick: 12, ticks: 6 }
    ]
  )

  it('keeps selection on the focused part instead of clearing everything', () => {
    const selected = changeNoteSelection(
      emptyScoreSelection(),
      ['event-0-0', 'event-1-12'],
      timeline.notes,
      'replace'
    )
    expect(selectionForTrack(selected, timeline.notes, 1)).toEqual({
      noteEventIds: ['event-1-12'],
      trackIds: [1],
      timeRange: null
    })
  })

  it('keeps other parts as non-editable context unless focused-only is requested', () => {
    expect(trackFocusNoteRole(1, null, true)).toBe('active')
    expect(trackFocusNoteRole(1, 1, true)).toBe('active')
    expect(trackFocusNoteRole(0, 1, true)).toBe('context')
    expect(trackFocusNoteRole(0, 1, false)).toBe('hidden')
  })
})

describe('quantising part of the way', () => {
  it('lands on the line at full strength and moves part of the way below it', () => {
    expect(quantiseTick(10, 12, 1)).toBe(12)
    expect(quantiseTick(16, 12, 0.5)).toBe(14)
    expect(quantiseTick(4, 12, 0.5)).toBe(2)
    expect(quantiseTick(16, 12, 0)).toBe(16)
  })
})

describe('snapping to a grid', () => {
  it('leaves a tick alone when the grid is off', () => {
    expect(snapTick(37, 0)).toBe(37)
  })

  it('rounds to the nearest line rather than always down', () => {
    expect(snapTick(11, 12)).toBe(12)
    expect(snapTick(5, 12)).toBe(0)
  })

  it('handles the divisions a 24-tick beat exists for', () => {
    // Triplets are the reason the beat is 24 and not 16 or 32.
    expect(snapTick(9, 8)).toBe(8)
    expect(snapTick(17, 8)).toBe(16)
    expect(snapTick(5, 4)).toBe(4)
  })

  it('never snaps before the start of the song', () => {
    expect(snapTick(-30, 12)).toBe(0)
  })
})

describe('bar and beat lines', () => {
  it('puts a bar line every four beats in common time', () => {
    const { bars, beats } = gridLines(24 * 8, 24, 4)
    expect(bars).toEqual([0, 96, 192])
    expect(beats).toEqual([24, 48, 72, 120, 144, 168])
  })

  it('follows a three-beat bar when told to', () => {
    // A waltz drawn in four would be worse than not drawing bars at all.
    const { bars } = gridLines(24 * 6, 24, 3)
    expect(bars).toEqual([0, 72, 144])
  })

  it('counts bars and beats from one, as musicians do', () => {
    expect(barAndBeat(0, 24, 4)).toEqual({ bar: 1, beat: 1 })
    expect(barAndBeat(24, 24, 4)).toEqual({ bar: 1, beat: 2 })
    expect(barAndBeat(96, 24, 4)).toEqual({ bar: 2, beat: 1 })
    expect(barAndBeat(96 + 48, 24, 4)).toEqual({ bar: 2, beat: 3 })
  })

  it('returns nothing for an empty song rather than dividing by zero', () => {
    expect(gridLines(0, 24, 4)).toEqual({ bars: [], beats: [] })
    expect(gridLines(240, 0, 4)).toEqual({ bars: [], beats: [] })
  })
})

/** A timeline with just enough shape for the channel analysis. */
function timelineWith(
  tracks: { track: number; kind: string }[],
  notes: { track: number; tick: number; ticks: number }[]
): SongTimelineResult {
  return {
    status: 'ready',
    reason: '',
    songId: 1,
    loopTicks: 96,
    loopSeconds: 2,
    reverb: 40,
    ticksPerBeat: 24,
    lowKey: 40,
    highKey: 80,
    tempoChanges: [],
    tracks: tracks.map((track) => ({
      track: track.track,
      kind: track.kind,
      noteCount: 1,
      density: 1,
      lowKey: 40,
      highKey: 80,
      meanKey: 60,
      voices: []
    })),
    notes: notes.map((note) => ({
      ...note,
      key: 60,
      velocity: 100,
      voice: 0,
      eventId: `event-${note.track}-${note.tick}`,
      source: { blockOffset: 0, eventIndex: 0 }
    })),
    controls: []
  } as unknown as SongTimelineResult
}

describe('optimistic note patches', () => {
  it('removes every rendered playing of one pattern command', () => {
    const timeline = timelineWith(
      [{ track: 0, kind: 'square1' }],
      [
        { track: 0, tick: 0, ticks: 12 },
        { track: 0, tick: 24, ticks: 12 },
        { track: 0, tick: 48, ticks: 12 }
      ]
    )
    const repeated = {
      ...timeline,
      notes: timeline.notes.map((note, index) => ({
        ...note,
        eventId: index < 2 ? 'pattern-note' : 'other-note'
      }))
    }

    const patched = patchTimelineNotes(repeated, [{ eventId: 'pattern-note', remove: true }])

    expect(patched.notes.map((note) => note.eventId)).toEqual(['other-note'])
  })

  it('can preview timing, pitch, velocity and length through the same path', () => {
    const timeline = timelineWith(
      [{ track: 0, kind: 'square1' }],
      [{ track: 0, tick: 12, ticks: 12 }]
    )
    const eventId = timeline.notes[0]!.eventId

    const patched = patchTimelineNotes(timeline, [
      { eventId, deltaTicks: 6, key: 72 },
      { eventId, velocity: 80, ticks: 24 }
    ])

    expect(patched.notes[0]).toMatchObject({ tick: 18, key: 72, velocity: 80, ticks: 24 })
  })

  it('shows inserted notes before they have a ROM command address', () => {
    const timeline = timelineWith(
      [{ track: 0, kind: 'square1' }],
      [{ track: 0, tick: 12, ticks: 12 }]
    )
    const inserted = insertTimelineNotes(timeline, [
      { eventId: 'optimistic:1:0', track: 0, tick: 6, ticks: 24, key: 64, velocity: 80 }
    ])

    expect(inserted.notes[0]).toMatchObject({
      eventId: 'optimistic:1:0',
      tick: 6,
      ticks: 24,
      key: 64,
      velocity: 80,
      source: { blockOffset: -1, eventIndex: 0 }
    })
    expect(inserted.notes).toHaveLength(2)
  })
})

describe('warning about hardware channels', () => {
  it('says nothing when every channel plays one note at a time', () => {
    const timeline = timelineWith(
      [{ track: 0, kind: 'square1' }],
      [
        { track: 0, tick: 0, ticks: 12 },
        { track: 0, tick: 24, ticks: 12 }
      ]
    )
    expect(channelClashes(timeline)).toEqual([])
  })

  it('catches two notes stacked on one square channel', () => {
    // A square channel is a single oscillator: this is not a chord, it is one
    // note cutting the other off.
    const timeline = timelineWith(
      [{ track: 0, kind: 'square1' }],
      [
        { track: 0, tick: 0, ticks: 24 },
        { track: 0, tick: 6, ticks: 24 }
      ]
    )
    const [clash] = channelClashes(timeline)
    expect(clash).toMatchObject({ channel: 'square1', worst: 2, capacity: 1, atTick: 6 })
  })

  it('counts sampled voices against the ROM’s own budget when it is known', () => {
    // Three parts already sounding, then a three-note chord on a fourth.
    const timeline = timelineWith(
      [0, 1, 2, 3].map((track) => ({ track, kind: 'directSound' })),
      [
        { track: 0, tick: 0, ticks: 96 },
        { track: 1, tick: 0, ticks: 96 },
        { track: 2, tick: 0, ticks: 96 },
        { track: 3, tick: 24, ticks: 24 },
        { track: 3, tick: 24, ticks: 24 },
        { track: 3, tick: 24, ticks: 24 }
      ]
    )
    expect(channelClashes(timeline)).toEqual([])
    expect(channelClashes(timeline, 5)).toEqual([
      expect.objectContaining({ channel: 'directSound', worst: 6, capacity: 5, atTick: 24 })
    ])
    expect(channelClashes(timeline, null)).toEqual([])
  })

  it('finds the same worst moment as comparing every note with every other', () => {
    // The sweep replaced an all-pairs count that cost a long song 20 ms per
    // recorded batch; it must name the same place, count and parts.
    let seed = 7
    const random = (limit: number): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % limit
    }
    const kinds = ['directSound', 'directSound', 'square1', 'wave']
    for (let round = 0; round < 40; round++) {
      const notes = Array.from({ length: 60 }, () => ({
        track: random(4),
        tick: random(24) * 4,
        ticks: random(30)
      }))
      const timeline = timelineWith(
        kinds.map((kind, track) => ({ track, kind })),
        notes
      )
      const reference = ['directSound', 'square1', 'wave'].flatMap((channel) => {
        const own = notes
          .filter((note) => kinds[note.track] === channel)
          .map((note) => ({ ...note, end: note.tick + note.ticks }))
          .sort((a, b) => a.tick - b.tick)
        let worst = 0
        let atTick = 0
        let tracks: number[] = []
        for (const note of own) {
          const together = own.filter((o) => o.tick <= note.tick && o.end > note.tick)
          if (together.length > worst) {
            worst = together.length
            atTick = note.tick
            tracks = [...new Set(together.map((o) => o.track))].sort((a, b) => a - b)
          }
        }
        const capacity = channel === 'directSound' ? 3 : 1
        return worst > capacity ? [{ channel, worst, capacity, atTick, tracks }] : []
      })
      const sorted = (list: readonly { worst: number; channel: string }[]): unknown =>
        [...list].sort((a, b) => b.worst - a.worst || a.channel.localeCompare(b.channel))
      expect(sorted(channelClashes(timeline, 3))).toEqual(sorted(reference))
    }
  })

  it('catches two tracks fighting over the same channel', () => {
    const timeline = timelineWith(
      [
        { track: 0, kind: 'wave' },
        { track: 3, kind: 'wave' }
      ],
      [
        { track: 0, tick: 0, ticks: 24 },
        { track: 3, tick: 12, ticks: 24 }
      ]
    )
    const [clash] = channelClashes(timeline)
    expect(clash.channel).toBe('wave')
    expect(clash.tracks).toEqual([0, 3])
  })

  it('lets sampled voices stack, since they are mixed in software', () => {
    const notes = Array.from({ length: 8 }, (_, index) => ({
      track: index,
      tick: 0,
      ticks: 24
    }))
    const timeline = timelineWith(
      notes.map((note) => ({ track: note.track, kind: 'directSound' })),
      notes
    )
    expect(channelClashes(timeline)).toEqual([])
  })

  it('still complains past the twelve voices the mixer has', () => {
    const notes = Array.from({ length: 14 }, (_, index) => ({
      track: index,
      tick: 0,
      ticks: 24
    }))
    const timeline = timelineWith(
      notes.map((note) => ({ track: note.track, kind: 'directSound' })),
      notes
    )
    expect(channelClashes(timeline)[0]).toMatchObject({ worst: 14, capacity: 12 })
  })
})

describe('turning a drag into an edit', () => {
  it('moves a note by the distance dragged, snapped to the grid', () => {
    // Half a beat right at a zoom of 0.5 is 24 pixels.
    expect(dragResult(0, 60, 24, 0, 0.5, 7, 12)).toEqual({ tick: 48, key: 60 })
  })

  it('snaps where the note lands, not how far it travelled', () => {
    // Starting off the grid, a short drag should tidy the note onto it rather
    // than carry the original offset along.
    expect(dragResult(5, 60, 2, 0, 1, 7, 12).tick).toBe(12)
  })

  it('transposes by whole rows and clamps to the keyboard', () => {
    expect(dragResult(0, 60, 0, -21, 1, 7, 0).key).toBe(63)
    expect(dragResult(0, 2, 0, 70, 1, 7, 0).key).toBe(0)
    expect(dragResult(0, 125, 0, -70, 1, 7, 0).key).toBe(127)
  })

  it('never drags a note before the start of the song', () => {
    expect(dragResult(0, 60, -400, 0, 0.5, 7, 12).tick).toBe(0)
  })
})

describe('selection inspection and viewport zoom', () => {
  it('reports exact values and mixed values without hiding the selection span', () => {
    expect(
      summarizeSelection([
        { track: 2, tick: 24, ticks: 12, key: 60, velocity: 90 },
        { track: 3, tick: 36, ticks: 12, key: 64, velocity: 90 }
      ])
    ).toEqual({
      count: 2,
      tracks: [2, 3],
      key: null,
      tick: null,
      ticks: 12,
      velocity: 90,
      earliestTick: 24,
      latestEndTick: 48
    })
  })

  it('keeps the tick under the pointer fixed when zoom changes', () => {
    // Tick 200 is 50 px into a viewport currently scrolled to x=50 at 0.5 px/tick.
    expect(scrollLeftAfterZoom(50, 50, 0.5, 1)).toBe(150)
  })

  it('buffers and quantizes a bounded score window around the viewport', () => {
    const first = tickWindowForViewport(2_000, 1_000, 0.5, 20_000)
    const nearby = tickWindowForViewport(2_100, 1_000, 0.5, 20_000)
    const jumped = tickWindowForViewport(4_000, 1_000, 0.5, 20_000)

    expect(first).toEqual({ startTick: 2_000, endTick: 9_000 })
    expect(nearby).toEqual(first)
    expect(jumped.startTick).toBeGreaterThan(first.startTick)
    expect(noteIntersectsTickWindow({ tick: 1_990, ticks: 24 }, first)).toBe(true)
    expect(noteIntersectsTickWindow({ tick: 1_000, ticks: 24 }, first)).toBe(false)
  })
})

describe('comparing note addresses', () => {
  it('matches only the same command', () => {
    expect(sameSource({ blockOffset: 4, eventIndex: 2 }, { blockOffset: 4, eventIndex: 2 })).toBe(
      true
    )
    expect(sameSource({ blockOffset: 4, eventIndex: 2 }, { blockOffset: 4, eventIndex: 3 })).toBe(
      false
    )
    expect(sameSource(null, { blockOffset: 4, eventIndex: 2 })).toBe(false)
  })
})

describe('keeping command selection stable', () => {
  it('edits a repeated pattern command only once', () => {
    const timeline = timelineWith(
      [{ track: 0, kind: 'directSound' }],
      [
        { track: 0, tick: 0, ticks: 12 },
        { track: 0, tick: 24, ticks: 12 },
        { track: 0, tick: 48, ticks: 12 }
      ]
    )
    if (timeline.status !== 'ready') throw new Error('fixture is not ready')
    const notes = timeline.notes.map((note) => ({ ...note, eventId: 'shared-pattern-note' }))

    expect(selectedEventNotes(notes, new Set(['shared-pattern-note']))).toHaveLength(1)
  })

  it('survives source renumbering and drops only deleted identities', () => {
    const timeline = timelineWith(
      [{ track: 0, kind: 'directSound' }],
      [
        { track: 0, tick: 0, ticks: 12 },
        { track: 0, tick: 24, ticks: 12 }
      ]
    )
    if (timeline.status !== 'ready') throw new Error('fixture is not ready')
    const [first, second] = timeline.notes
    const reloaded = [
      { ...first!, source: { blockOffset: 99, eventIndex: 8 } },
      { ...second!, source: { blockOffset: 99, eventIndex: 12 } }
    ]

    expect(retainEventSelection([first!.eventId, second!.eventId], reloaded)).toEqual([
      first!.eventId,
      second!.eventId
    ])
    expect(retainEventSelection([first!.eventId, second!.eventId], [second!])).toEqual([
      second!.eventId
    ])
  })

  it('carries notes, tracks and a time range as one editor-domain value', () => {
    const timeline = timelineWith(
      [
        { track: 0, kind: 'directSound' },
        { track: 2, kind: 'directSound' }
      ],
      [
        { track: 0, tick: 0, ticks: 12 },
        { track: 2, tick: 24, ticks: 12 }
      ]
    )
    if (timeline.status !== 'ready') throw new Error('fixture is not ready')
    const [first, second] = timeline.notes
    const selected = changeNoteSelection(
      emptyScoreSelection(),
      [first!.eventId, second!.eventId],
      timeline.notes,
      'replace',
      { startTick: 0, endTick: 36 }
    )

    expect(selected).toEqual({
      noteEventIds: [first!.eventId, second!.eventId],
      trackIds: [0, 2],
      timeRange: { startTick: 0, endTick: 36 }
    })
    expect(retainScoreSelection(selected, [second!])).toEqual({
      noteEventIds: [second!.eventId],
      trackIds: [2],
      timeRange: { startTick: 0, endTick: 36 }
    })
  })

  it('adds and subtracts notes without replacing the rest of the selection', () => {
    const timeline = timelineWith(
      [{ track: 0, kind: 'directSound' }],
      [
        { track: 0, tick: 0, ticks: 12 },
        { track: 0, tick: 24, ticks: 12 }
      ]
    )
    if (timeline.status !== 'ready') throw new Error('fixture is not ready')
    const [first, second] = timeline.notes
    const one = changeNoteSelection(emptyScoreSelection(), [first!.eventId], timeline.notes, 'add')
    const two = changeNoteSelection(one, [second!.eventId], timeline.notes, 'add')
    const subtracted = changeNoteSelection(two, [first!.eventId], timeline.notes, 'subtract')

    expect(two.noteEventIds).toEqual([first!.eventId, second!.eventId])
    expect(subtracted.noteEventIds).toEqual([second!.eventId])
  })
})

describe('marquee selection', () => {
  it('selects intersecting visible notes and collapses repeated command identities', () => {
    const timeline = timelineWith(
      [
        { track: 0, kind: 'directSound' },
        { track: 1, kind: 'directSound' }
      ],
      [
        { track: 0, tick: 0, ticks: 24 },
        { track: 0, tick: 48, ticks: 12 },
        { track: 1, tick: 12, ticks: 24 }
      ]
    )
    if (timeline.status !== 'ready') throw new Error('fixture is not ready')
    const notes = timeline.notes.map((note, index) =>
      index < 2 ? { ...note, eventId: 'repeated' } : note
    )

    expect(
      notesInMarquee(notes, { startTick: 6, endTick: 54, lowKey: 59, highKey: 61 }, new Set([0]))
    ).toEqual(['repeated'])
    expect(
      notesInMarquee(notes, { startTick: 6, endTick: 54, lowKey: 59, highKey: 61 }, new Set([1]))
    ).toEqual([notes[2]!.eventId])
  })
})

describe('score clipboard', () => {
  it('preserves musical relationships and pastes at an absolute tick', () => {
    const clipboard = scoreClipboardOf([
      { track: 2, tick: 24, ticks: 12, key: 64, velocity: 90 },
      { track: 0, tick: 36, ticks: 24, key: 60, velocity: 75 }
    ])!

    expect(clipboard).toMatchObject({ anchorTick: 24, spanTicks: 36 })
    expect(clipboardInsertions(clipboard, 96)).toEqual([
      { track: 2, localTick: 96, gateTicks: 12, key: 64, velocity: 90 },
      { track: 0, localTick: 108, gateTicks: 24, key: 60, velocity: 75 }
    ])
  })

  it('duplicates after the phrase on the next complete grid span', () => {
    const clipboard = scoreClipboardOf([{ track: 0, tick: 10, ticks: 13, key: 60, velocity: 90 }])!
    expect(duplicateTick(clipboard, 6)).toBe(28)
    expect(duplicateTick(clipboard, 0)).toBe(23)
  })
})

describe('placing the playhead against what is heard', () => {
  it('pulls the line back by the output latency', () => {
    // 150 BPM at 24 ticks a beat is 60 ticks a second as written, 59.73 at the
    // console's pace, so 20 ms is 1.19 ticks.
    expect(heardTick(100, 0.02, 150, 24)).toBeCloseTo(100 - 0.02 * 59.7275, 4)
  })

  it('corrects further at a faster tempo, for the same delay', () => {
    // The same latency costs more musical time when the music moves quicker.
    const slow = 100 - heardTick(100, 0.05, 75, 24)
    const fast = 100 - heardTick(100, 0.05, 300, 24)
    expect(fast).toBeCloseTo(slow * 4, 6)
  })

  it('leaves the position alone when there is no latency to correct', () => {
    expect(heardTick(42, 0, 150, 24)).toBe(42)
  })

  it('never reports a position before the start of the song', () => {
    // Which is what a large buffer does to the first moments of playback.
    expect(heardTick(2, 0.5, 150, 24)).toBe(0)
  })

  it('ignores a nonsense tempo rather than dividing by it', () => {
    expect(heardTick(50, 0.1, 0, 24)).toBeLessThan(50)
    expect(Number.isFinite(heardTick(50, 0.1, 0, 0))).toBe(true)
  })
})

describe('capturing computer-keyboard notes against playback', () => {
  it('latency-corrects and snaps note-on to the nearest grid line', () => {
    expect(
      playbackCaptureTick(25, 0.02, [{ tick: 0, beatsPerMinute: 125 }], 24, 6, 96, true, 0)
    ).toBe(24)
  })

  it('uses the tempo currently in force for latency correction', () => {
    const changes = [
      { tick: 0, beatsPerMinute: 60 },
      { tick: 48, beatsPerMinute: 240 }
    ]
    expect(playbackCaptureTick(60, 0.125, changes, 24, 0, 96, true, 0)).toBe(48)
  })

  it('keeps one-shot capture inside the score and wraps a looping score', () => {
    expect(playbackCaptureTick(96, 0, [], 24, 6, 96, false, null)).toBe(95)
    expect(playbackCaptureTick(96, 0, [], 24, 6, 96, true, 24)).toBe(24)
  })

  it('turns key-up into gate length, including a loop wrap', () => {
    expect(playbackCaptureGate(24, 42, 96, true, 0, false)).toBe(18)
    expect(playbackCaptureGate(90, 12, 96, true, 0, true)).toBe(18)
    expect(playbackCaptureGate(90, 24, 96, true, 24, true)).toBe(6)
    expect(playbackCaptureGate(24, 24, 96, true, 0, false)).toBe(1)
  })

  it('quantises the attack without quantising away a staccato hold', () => {
    const changes = [{ tick: 0, beatsPerMinute: 120 }]
    const writtenStart = playbackCaptureTick(25, 0, changes, 24, 6, 96, true, 0)
    const heardStart = playbackCaptureTick(25, 0, changes, 24, 0, 96, true, 0)
    const heardEnd = playbackCaptureTick(27, 0, changes, 24, 0, 96, true, 0)

    expect(writtenStart).toBe(24)
    expect(playbackCaptureGate(heardStart, heardEnd, 96, true, 0, false)).toBe(2)
  })
})

describe('the note lengths on offer', () => {
  it('covers the divisions a bar is usually written in', () => {
    const labels = LENGTH_CHOICES.map((choice) => choice.label)
    expect(labels).toContain('1/4')
    expect(labels).toContain('1/8')
    expect(labels).toContain('1 bar')
  })

  it('states every length in beats, ascending', () => {
    const beats = LENGTH_CHOICES.map((choice) => choice.beats)
    expect([...beats].sort((left, right) => left - right)).toEqual(beats)
    expect(beats.every((value) => value > 0)).toBe(true)
  })

  it('converts to whole ticks on the engine’s clock', () => {
    // A length that did not land on a tick would be silently rounded, which is
    // how a dotted eighth turns into something that is not one.
    for (const choice of LENGTH_CHOICES) {
      const ticks = choice.beats * 24
      expect(ticks).toBe(Math.round(ticks))
    }
  })

  it('offers the dotted lengths, which a plain halving cannot reach', () => {
    expect(LENGTH_CHOICES.map((choice) => choice.beats)).toContain(0.75)
    expect(LENGTH_CHOICES.map((choice) => choice.beats)).toContain(1.5)
  })
})

describe('a take gathered into one selection', () => {
  it('keeps every note and part, and spans both ranges', () => {
    const first = {
      noteEventIds: ['a', 'b'],
      trackIds: [2],
      timeRange: { startTick: 96, endTick: 120 }
    }
    const second = {
      noteEventIds: ['b', 'c'],
      trackIds: [0, 2],
      timeRange: { startTick: 24, endTick: 48 }
    }
    expect(joinScoreSelections(first, second)).toEqual({
      noteEventIds: ['a', 'b', 'c'],
      trackIds: [0, 2],
      timeRange: { startTick: 24, endTick: 120 }
    })
    expect(joinScoreSelections(null, second)).toBe(second)
    expect(joinScoreSelections(first, null)).toBe(first)
    expect(joinScoreSelections(null, null)).toBeNull()
  })
})
