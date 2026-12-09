import { describe, expect, it } from 'vitest'
import type { BundleNote, SongBundle } from './bundle'
import { suggestCutFixes } from './cut-fixes'
import { Mp2kSynth } from './synth'

/** Two sampled tracks under a one-voice ceiling, plus a square on track 2. */
function bundle(notes: BundleNote[]): SongBundle {
  const sampled = {
    kind: 'sampled' as const,
    sampleIndex: 0,
    playbackRate: 8000,
    frequency: 0,
    duty: 0.5,
    waveTableIndex: -1,
    cgbChannel: -1,
    attack: 255,
    decay: 255,
    sustain: 255,
    release: 0
  }
  return {
    songId: 1,
    loopTicks: 384,
    loopStartTicks: 0,
    ticksPerBeat: 24,
    trackCount: 3,
    reverb: 0,
    tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
    controlChanges: [],
    // In time order, as a built bundle is: the synth walks them with one cursor.
    notes: [...notes].sort((a, b) => a.tick - b.tick),
    voices: [sampled, { ...sampled, kind: 'square1', cgbChannel: 0 }],
    samples: [{ data: new Int8Array(64).fill(60), sampleRate: 8000, loopStart: 0 }],
    waveTables: []
  } as SongBundle
}

const note = (eventId: string, track: number, tick: number, gateTicks: number, voiceRef = 0) => ({
  eventId,
  track,
  tick,
  gateTicks,
  velocity: 100,
  key: 60,
  voiceRef
})

describe('suggesting how to rescue a lost note', () => {
  it('ends the note holding the voice where the lost note starts', () => {
    const song = bundle([note('long', 0, 0, 96), note('lost', 1, 48, 24)])
    const options = { maxDirectSoundVoices: 1 }
    expect(Mp2kSynth.predictReplacements(song, options).some((e) => e.eventId === 'lost')).toBe(
      true
    )
    const fixes = suggestCutFixes(song, { eventId: 'lost', tick: 48 }, options).fixes
    expect(fixes).toEqual([
      {
        eventId: 'long',
        tick: 0,
        track: 0,
        gateTicks: 96,
        newGateTicks: 48,
        lostBefore: 1,
        lostAfter: 0
      }
    ])
  })

  it('looks only at notes on the channel the lost note needed', () => {
    // The square on track 2 is lost to the square on track 0; the sampled
    // note on track 1 is in the way of nothing.
    const song = bundle([
      note('square', 0, 0, 96, 1),
      note('sampled', 1, 0, 96),
      note('lost', 2, 48, 24, 1)
    ])
    const { fixes } = suggestCutFixes(
      song,
      { eventId: 'lost', tick: 48 },
      { maxDirectSoundVoices: 4 }
    )
    expect(fixes.map((fix) => fix.eventId)).toEqual(['square'])
  })

  it('skips overlapping notes the engine had already dropped', () => {
    // Eight earlier notes overlap the lost one on the same square; only the
    // first ever had the channel, and it ends last, so a search that tried
    // the soonest-ending six overlapping notes never reached it.
    const song = bundle([
      note('holder', 0, 0, 200, 1),
      ...Array.from({ length: 8 }, (_, i) => note(`dropped${i}`, 1, 8 + i, 120, 1)),
      note('lost', 2, 96, 24, 1)
    ])
    const { fixes } = suggestCutFixes(
      song,
      { eventId: 'lost', tick: 96 },
      { maxDirectSoundVoices: 4 }
    )
    expect(fixes.map((fix) => fix.eventId)).toEqual(['holder'])
  })

  it('says so when an earlier part starts on the same channel at the same moment', () => {
    const song = bundle([note('first', 0, 48, 96, 1), note('lost', 2, 48, 24, 1)])
    expect(
      suggestCutFixes(song, { eventId: 'lost', tick: 48 }, { maxDirectSoundVoices: 4 })
    ).toEqual({ fixes: [], diagnosis: { kind: 'sameStart', track: 0 } })
  })

  it('offers nothing for a note that is not lost', () => {
    const song = bundle([note('a', 0, 0, 24), note('b', 1, 48, 24)])
    expect(suggestCutFixes(song, { eventId: 'b', tick: 48 }, { maxDirectSoundVoices: 1 })).toEqual({
      fixes: [],
      diagnosis: null
    })
  })

  it('shortens every playing of a repeated command, as the edit would', () => {
    // The holder's command plays twice; its second playing then also ends
    // 48 ticks in, which rescues the second lost note too.
    const song = bundle([
      note('long', 0, 0, 96),
      note('long', 0, 192, 96),
      note('lost', 1, 48, 24),
      note('lost', 1, 240, 24)
    ])
    const [fix] = suggestCutFixes(
      song,
      { eventId: 'lost', tick: 48 },
      { maxDirectSoundVoices: 1 }
    ).fixes
    expect(fix).toMatchObject({ eventId: 'long', newGateTicks: 48, lostBefore: 2, lostAfter: 0 })
  })
})
