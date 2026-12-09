import { describe, expect, it } from 'vitest'
import { Mp2kSynth } from './synth'
import { GBA_FRAME_RATE } from './sequencer'
import type { SongBundle } from './bundle'

/** A one-track bundle holding a single looped sampled note. */
function bundleWithNote(overrides: Partial<SongBundle> = {}): SongBundle {
  const data = new Int8Array(64)
  for (let index = 0; index < data.length; index += 1) {
    data[index] = index < 32 ? 100 : -100
  }
  return {
    songId: 1,
    loopTicks: 96,
    loopStartTicks: 0,
    ticksPerBeat: 24,
    trackCount: 2,
    reverb: 0,
    tempoChanges: [{ tick: 0, beatsPerMinute: 150 }],
    controlChanges: [],
    notes: [
      { track: 0, tick: 0, gateTicks: 48, velocity: 127, voiceRef: 0 },
      { track: 1, tick: 0, gateTicks: 48, velocity: 127, voiceRef: 0 }
    ],
    voices: [
      {
        kind: 'sampled',
        sampleIndex: 0,
        playbackRate: 8000,
        frequency: 0,
        duty: 0.5,
        waveTableIndex: -1,
        cgbChannel: -1,
        attack: 255,
        decay: 255,
        sustain: 255,
        release: 128
      }
    ],
    samples: [{ data, sampleRate: 8000, loopStart: 0 }],
    waveTables: [],
    ...overrides
  }
}

function peakOf(synth: Mp2kSynth, frames = 4096): number {
  const output = new Float32Array(frames * 2)
  synth.pull(output, frames)
  let peak = 0
  for (const value of output) peak = Math.max(peak, Math.abs(value))
  return peak
}

describe('Mp2kSynth', () => {
  it('loops a composing range in the audio engine and restores the full score when cleared', () => {
    const synth = new Mp2kSynth(bundleWithNote(), { sampleRate: 600, loop: false })
    synth.setLoopRange({ start: 24, end: 48 })
    synth.seekToTick(24)
    for (let i = 0; i < 100; i++) {
      peakOf(synth, 30)
      expect(synth.positionTicks).toBeGreaterThanOrEqual(24)
      expect(synth.positionTicks).toBeLessThan(49)
    }
    synth.setLoopRange(null)
    peakOf(synth, 400)
    expect(synth.positionTicks).toBeGreaterThan(48)
    expect(() => synth.setLoopRange({ start: 48, end: 24 })).toThrow('Invalid')
  })
  it('A/B restores original audio after timing and velocity previews', () => {
    const bundle = bundleWithNote({
      notes: [{ track: 0, tick: 24, gateTicks: 12, velocity: 100, voiceRef: 0, eventId: 'snare' }]
    })
    const synth = new Mp2kSynth(bundle, { sampleRate: 600 })
    const original = new Float32Array(480)
    synth.seekToTick(24)
    synth.pull(original, 240)
    synth.setEventPatches([{ eventId: 'snare', deltaTicks: 6, velocity: 40 }])
    synth.seekToTick(24)
    const candidate = new Float32Array(480)
    synth.pull(candidate, 240)
    expect(candidate).not.toEqual(original)
    synth.setEventPatches([])
    synth.seekToTick(24)
    const restored = new Float32Array(480)
    synth.pull(restored, 240)
    expect(restored).toEqual(original)
  })
  it('adds a recorded note at the next loop, with no sound on the current pass', () => {
    const blank = bundleWithNote({ loopTicks: 24, notes: [] })
    const synth = new Mp2kSynth(blank, { sampleRate: 600, loop: true })
    expect(peakOf(synth, 120)).toBe(0)
    expect(synth.queueSchedule({ ...blank, notes: bundleWithNote().notes })).toBe(true)
    expect(peakOf(synth, 100)).toBe(0)
    expect(peakOf(synth, 200)).toBeGreaterThan(0.01)
  })

  it('keeps sounding samples untouched while the next schedule is waiting', () => {
    const bundle = bundleWithNote()
    const live = new Mp2kSynth(bundle, { sampleRate: 600, loop: true })
    const reference = new Mp2kSynth(bundle, { sampleRate: 600, loop: true })
    peakOf(live, 100)
    peakOf(reference, 100)
    expect(live.queueSchedule({ ...bundle, notes: [], samples: [] })).toBe(true)
    const actual = new Float32Array(400)
    const expected = new Float32Array(400)
    live.pull(actual, 200)
    reference.pull(expected, 200)
    expect(actual).toEqual(expected)
    expect(live.queueSchedule({ ...bundle, trackCount: 5 })).toBe(false)
  })

  it('coalesces pending schedules and applies the latest on seek', () => {
    const bundle = bundleWithNote()
    const synth = new Mp2kSynth(bundle, { sampleRate: 600, loop: true })
    synth.queueSchedule(bundle)
    synth.queueSchedule({ ...bundle, notes: [] })
    synth.seekToTick(0)
    expect(peakOf(synth, 100)).toBe(0)
  })

  it('produces audio for a bundle without touching a ROM', () => {
    expect(peakOf(new Mp2kSynth(bundleWithNote()))).toBeGreaterThan(0.01)
  })

  it('starts and releases a manually auditioned editor note', () => {
    const synth = new Mp2kSynth(
      bundleWithNote({
        notes: [],
        auditionVoices: [{ track: 0, key: 60, voiceRef: 0 }]
      }),
      { sampleRate: 600 }
    )

    expect(synth.auditionNoteOn('KeyA', 0, 60, 100)).toBe(true)
    expect(peakOf(synth, 300)).toBeGreaterThan(0.01)
    synth.auditionNoteOff('KeyA')
    synth.pull(new Float32Array(2_000 * 2), 2_000)
    expect(synth.trackLevels[0]).toBe(0)
  })

  it('refuses an audition key the bundle did not resolve', () => {
    const synth = new Mp2kSynth(bundleWithNote({ notes: [], auditionVoices: [] }))
    expect(synth.auditionNoteOn('KeyA', 0, 60, 100)).toBe(false)
  })

  it('fills any block size the caller asks for', () => {
    const synth = new Mp2kSynth(bundleWithNote())
    // 128 is what an AudioWorklet asks for, and is far smaller than one frame.
    const block = new Float32Array(128 * 2)
    let total = 0
    for (let call = 0; call < 40; call += 1) total += synth.pull(block, 128)
    expect(total).toBe(40 * 128)
  })

  /** The whole point of the rework: a pre-rendered file cannot do this. */
  it('silences a muted track and leaves the rest sounding', () => {
    const bothPeak = peakOf(new Mp2kSynth(bundleWithNote()))

    const oneMuted = new Mp2kSynth(bundleWithNote())
    oneMuted.setTrackMuted(0, true)
    const onePeak = peakOf(oneMuted)

    const allMuted = new Mp2kSynth(bundleWithNote())
    allMuted.setMutedTracks([0, 1])

    expect(onePeak).toBeGreaterThan(0.01)
    expect(onePeak).toBeLessThan(bothPeak)
    expect(peakOf(allMuted)).toBe(0)
  })

  it('solos, and clearing solo restores what was muted rather than unmuting it', () => {
    const synth = new Mp2kSynth(bundleWithNote())
    synth.setMutedTracks([0])
    const mutedPeak = peakOf(synth, 2048)

    const soloing = new Mp2kSynth(bundleWithNote())
    soloing.setMutedTracks([0])
    soloing.setSoloedTracks([0])
    // Solo overrides mute: track 0 is heard and track 1 is not.
    expect(peakOf(soloing, 2048)).toBeGreaterThan(0)

    const cleared = new Mp2kSynth(bundleWithNote())
    cleared.setMutedTracks([0])
    cleared.setSoloedTracks([0])
    cleared.setSoloedTracks([])
    // Back to the mute that was there before soloing.
    expect(peakOf(cleared, 2048)).toBeCloseTo(mutedPeak, 5)
  })

  it('suppresses every playing of one score command without muting its track', () => {
    const synth = new Mp2kSynth(
      bundleWithNote({
        notes: [
          {
            track: 0,
            tick: 0,
            gateTicks: 48,
            velocity: 127,
            voiceRef: 0,
            eventId: 'delete-me'
          },
          {
            track: 1,
            tick: 0,
            gateTicks: 48,
            velocity: 127,
            voiceRef: 0,
            eventId: 'keep-me'
          }
        ]
      })
    )
    synth.setSuppressedEvents(['delete-me'])
    synth.pull(new Float32Array(128 * 2), 128)

    expect(synth.trackLevels[0]).toBe(0)
    expect(synth.trackLevels[1]).toBeGreaterThan(0)
  })

  it('previews a timing edit before playback reaches the authoritative note', () => {
    const delayed = bundleWithNote({
      notes: [
        {
          track: 0,
          tick: 48,
          gateTicks: 24,
          velocity: 127,
          voiceRef: 0,
          eventId: 'move-me'
        }
      ]
    })
    const original = new Mp2kSynth(delayed)
    const patched = new Mp2kSynth(delayed)
    patched.setEventPatches([{ eventId: 'move-me', deltaTicks: -48 }])

    expect(peakOf(original, 2048)).toBe(0)
    expect(peakOf(patched, 2048)).toBeGreaterThan(0.01)
  })

  it('previews velocity and gate changes on a sounding command', () => {
    const note = bundleWithNote({
      notes: [
        {
          track: 0,
          tick: 0,
          gateTicks: 48,
          velocity: 127,
          voiceRef: 0,
          eventId: 'shape-me'
        }
      ]
    })
    const synth = new Mp2kSynth(note, { sampleRate: 600 })
    synth.pull(new Float32Array(40 * 2), 40)
    synth.setEventPatches([{ eventId: 'shape-me', velocity: 16, gateTicks: 1 }])
    synth.pull(new Float32Array(200 * 2), 200)

    expect(synth.trackLevels[0]).toBe(0)
  })

  /**
   * Percussion uses one-tick gates, and a release of zero. Counting the gate
   * down before the envelope ran made those notes release before they attacked,
   * which is silence — the hi-hats were missing entirely.
   */
  it('sounds a note that lasts a single frame', () => {
    const oneFrame = bundleWithNote({
      notes: [{ track: 0, tick: 0, gateTicks: 1, velocity: 127, voiceRef: 0 }],
      voices: [
        {
          kind: 'noise',
          sampleIndex: -1,
          playbackRate: 0,
          frequency: 4096,
          duty: 0.5,
          waveTableIndex: -1,
          cgbChannel: 3,
          attack: 0,
          decay: 1,
          sustain: 0,
          release: 0
        }
      ],
      tempoChanges: [{ tick: 0, beatsPerMinute: 128 }]
    })

    expect(peakOf(new Mp2kSynth(oneFrame), 4096)).toBeGreaterThan(0)
  })

  it('reports a level per track for metering', () => {
    const synth = new Mp2kSynth(bundleWithNote())
    synth.pull(new Float32Array(2048 * 2), 2048)

    expect(synth.trackLevels.length).toBe(2)
    expect(Math.max(...synth.trackLevels)).toBeGreaterThan(0)

    const silent = new Mp2kSynth(bundleWithNote())
    silent.setMutedTracks([0, 1])
    silent.pull(new Float32Array(2048 * 2), 2048)
    expect(Math.max(...silent.trackLevels)).toBe(0)
  })

  it('plays faster or slower without changing what is played', () => {
    const slow = new Mp2kSynth(bundleWithNote({ loopTicks: 480 }))
    slow.setSpeed(0.5)
    slow.pull(new Float32Array(8192 * 2), 8192)

    const fast = new Mp2kSynth(bundleWithNote({ loopTicks: 480 }))
    fast.setSpeed(2)
    fast.pull(new Float32Array(8192 * 2), 8192)

    // Same audio time, four times the score covered.
    expect(fast.positionTicks / slow.positionTicks).toBeCloseTo(4, 1)
  })

  it('reports its position in ticks as it plays', () => {
    const synth = new Mp2kSynth(bundleWithNote())
    expect(synth.positionTicks).toBe(0)
    synth.pull(new Float32Array(8192 * 2), 8192)
    expect(synth.positionTicks).toBeGreaterThan(0)
  })

  it('seeks, replaying controllers so the level is right on arrival', () => {
    const bundle = bundleWithNote({
      controlChanges: [{ track: 0, tick: 0, kind: 'volume', value: 0 }],
      loopTicks: 480
    })
    const synth = new Mp2kSynth(bundle)
    synth.seekToTick(240)

    expect(synth.positionTicks).toBe(240)
    // Volume was set to zero before the seek target, so arriving there must be
    // silent rather than defaulting back to full.
    expect(peakOf(synth, 2048)).toBe(0)
  })

  it('stops at the end unless asked to loop', () => {
    const once = new Mp2kSynth(bundleWithNote())
    once.pull(new Float32Array(200_000 * 2), 200_000)
    expect(once.finished).toBe(true)

    const looping = new Mp2kSynth(bundleWithNote(), { loop: true })
    looping.pull(new Float32Array(200_000 * 2), 200_000)
    expect(looping.finished).toBe(false)
  })
})

describe('predicting replacements without mixing', () => {
  // Dense enough to steal: a one-shot "drum" that frees its voice early, a
  // looped tone that holds on, staggered so held notes and tails both get cut.
  const dense = (): SongBundle => {
    const base = bundleWithNote()
    const oneShot = new Int8Array(300).map((_, i) => (i % 8 < 4 ? 90 : -90))
    return {
      ...base,
      trackCount: 4,
      loopTicks: 384,
      voices: [base.voices[0], { ...base.voices[0], sampleIndex: 1, release: 0 }],
      samples: [base.samples[0], { data: oneShot, sampleRate: 8000, loopStart: null }],
      notes: Array.from({ length: 40 }, (_, i) => ({
        track: i % 4,
        tick: i * 9,
        gateTicks: 12 + ((i * 7) % 30),
        velocity: 100,
        voiceRef: i % 3 === 0 ? 1 : 0,
        key: 60 + (i % 5),
        eventId: `n${i}`
      }))
    }
  }

  it('finds exactly the replacements playback makes', () => {
    const played = new Mp2kSynth(dense(), { maxDirectSoundVoices: 3 })
    played.pull(new Float32Array(400_000 * 2), 400_000)
    const predicted = Mp2kSynth.predictReplacements(dense(), { maxDirectSoundVoices: 3 })
    expect(played.voiceReplacements.length).toBeGreaterThan(5)
    expect(played.voiceReplacements.length).toBeLessThan(256)
    expect(predicted).toEqual(played.voiceReplacements)
  })

  it('lets a one-shot sample that has run out free its voice', () => {
    const bundle = dense()
    const roomy = Mp2kSynth.predictReplacements(bundle, { maxDirectSoundVoices: 3 })
    const looped = Mp2kSynth.predictReplacements(
      { ...bundle, samples: [bundle.samples[0], { ...bundle.samples[1], loopStart: 0 }] },
      { maxDirectSoundVoices: 3 }
    )
    expect(looped.length).toBeGreaterThan(roomy.length)
  })
})

describe('voice replacement diagnostics', () => {
  it('identifies victim and incoming notes without changing the voice budget', () => {
    const synth = new Mp2kSynth(
      bundleWithNote({
        notes: [
          { track: 1, tick: 0, gateTicks: 48, velocity: 127, voiceRef: 0, eventId: 'note-1' },
          { track: 0, tick: 0, gateTicks: 48, velocity: 127, voiceRef: 0, eventId: 'note-0' }
        ].sort((a, b) => b.track - a.track)
      }),
      { maxDirectSoundVoices: 1 }
    )
    peakOf(synth, 128)
    expect(synth.stolenVoices).toBe(1)
    expect(synth.voiceReplacements).toEqual([
      {
        tick: 0,
        track: 1,
        eventId: 'note-1',
        incomingTrack: 0,
        incomingEventId: 'note-0',
        releasing: false,
        audition: false,
        channel: -1
      }
    ])
    synth.clearVoiceReplacements()
    expect(synth.voiceReplacements).toEqual([])
    expect(synth.stolenVoices).toBe(1)
  })
  it('keeps the latest 256 events in order on long-running loops', () => {
    const notes = Array.from({ length: 300 }, (_, i) => ({
      track: 0,
      tick: 0,
      gateTicks: 48,
      velocity: 100,
      voiceRef: 0,
      eventId: `n${i}`
    }))
    const synth = new Mp2kSynth(bundleWithNote({ notes }), { maxDirectSoundVoices: 1 })
    peakOf(synth, 128)
    expect(synth.stolenVoices).toBe(299)
    expect(synth.voiceReplacements).toHaveLength(256)
    expect(synth.voiceReplacements[0].eventId).toBe('n43')
    expect(synth.voiceReplacements[255].incomingEventId).toBe('n299')
  })
  it('reports hardware-channel replacements separately', () => {
    const bundle = bundleWithNote()
    const synth = new Mp2kSynth({
      ...bundle,
      voices: bundle.voices.map((v) => ({ ...v, cgbChannel: 0 }))
    })
    peakOf(synth, 128)
    expect(synth.voiceReplacements[0].channel).toBe(0)
  })
})

describe("ply_note's channel rule", () => {
  // A sampled note with a long release, so a released voice is still sounding.
  const releasing = (notes: SongBundle['notes']): SongBundle =>
    bundleWithNote({
      trackCount: 3,
      loopTicks: 480,
      notes,
      voices: [{ ...bundleWithNote().voices[0], release: 250 }]
    })
  const note = (track: number, tick: number, gateTicks: number): SongBundle['notes'][number] => ({
    track,
    tick,
    gateTicks,
    velocity: 127,
    voiceRef: 0,
    eventId: `t${track}@${tick}`
  })
  const playTo = (synth: Mp2kSynth, ticks: number): void => {
    // 150 BPM at 24 ticks a beat is one tick per engine frame.
    for (let tick = 0; tick <= ticks; tick += 1) peakOf(synth, 32_768 / 60)
  }

  it('never lets a later track take a sounding voice from an earlier one: the new note is lost', () => {
    const synth = new Mp2kSynth(releasing([note(0, 0, 48), note(1, 0, 48)]), {
      maxDirectSoundVoices: 1
    })
    playTo(synth, 2)
    expect(synth.activeVoices.map((voice) => voice.track)).toEqual([0])
    expect(synth.voiceReplacements).toEqual([
      expect.objectContaining({ track: 1, eventId: 't1@0', incomingEventId: 't1@0' })
    ])
  })

  it('lets an earlier track take a sounding voice from a later one', () => {
    const synth = new Mp2kSynth(releasing([note(1, 0, 48), note(0, 4, 48)]), {
      maxDirectSoundVoices: 1
    })
    playTo(synth, 6)
    expect(synth.activeVoices.map((voice) => voice.track)).toEqual([0])
    expect(synth.voiceReplacements[0]).toMatchObject({ track: 1, incomingTrack: 0 })
  })

  it('takes a released voice first, and of those the latest track’s, not the oldest', () => {
    const synth = new Mp2kSynth(
      releasing([note(0, 0, 2), note(1, 1, 2), note(2, 1, 96), note(0, 8, 48)]),
      { maxDirectSoundVoices: 3 }
    )
    playTo(synth, 10)
    // Tracks 0 and 1 are both in their release; track 1's goes, though track 0's is older.
    expect(synth.voiceReplacements).toEqual([
      expect.objectContaining({ track: 1, releasing: true, incomingTrack: 0 })
    ])
  })

  describe('with PRIO', () => {
    const prio = (track: number, value: number): SongBundle['controlChanges'][number] => ({
      track,
      tick: 0,
      kind: 'priority',
      value
    })

    it('lets a later track of higher priority take a sounding voice', () => {
      const synth = new Mp2kSynth(
        { ...releasing([note(0, 0, 48), note(1, 0, 48)]), controlChanges: [prio(1, 5)] },
        { maxDirectSoundVoices: 1 }
      )
      playTo(synth, 2)
      expect(synth.activeVoices.map((voice) => voice.track)).toEqual([1])
    })

    it('never lets a lower priority take a sounding voice, earlier track or not', () => {
      const synth = new Mp2kSynth(
        { ...releasing([note(1, 0, 48), note(0, 4, 48)]), controlChanges: [prio(1, 5)] },
        { maxDirectSoundVoices: 1 }
      )
      playTo(synth, 6)
      expect(synth.activeVoices.map((voice) => voice.track)).toEqual([1])
      expect(synth.voiceReplacements).toEqual([
        expect.objectContaining({ track: 0, incomingTrack: 0 })
      ])
    })

    it('takes the lowest-priority released voice before a later track’s', () => {
      const synth = new Mp2kSynth(
        {
          ...releasing([note(0, 0, 2), note(1, 1, 2), note(2, 1, 96), note(0, 8, 48)]),
          controlChanges: [prio(1, 5)]
        },
        { maxDirectSoundVoices: 3 }
      )
      playTo(synth, 10)
      // Tracks 0 and 1 are both releasing; track 1 outranks, so track 0's goes.
      expect(synth.voiceReplacements).toEqual([
        expect.objectContaining({ track: 0, releasing: true, incomingTrack: 0 })
      ])
    })

    it('gives a PSG channel to a later track of higher priority', () => {
      const bundle = bundleWithNote()
      const synth = new Mp2kSynth({
        ...bundle,
        controlChanges: [prio(1, 5)],
        voices: bundle.voices.map((voice) => ({
          ...voice,
          kind: 'square' as const,
          cgbChannel: 1,
          frequency: 440,
          attack: 0,
          decay: 0,
          sustain: 15,
          release: 0
        }))
      })
      peakOf(synth, 128)
      expect(synth.activeVoices.map((voice) => voice.track)).toEqual([1])
    })
  })

  it('keeps a hardware channel for an earlier track still sounding', () => {
    const bundle = bundleWithNote()
    const synth = new Mp2kSynth({
      ...bundle,
      voices: bundle.voices.map((voice) => ({
        ...voice,
        kind: 'square' as const,
        cgbChannel: 1,
        frequency: 440,
        attack: 0,
        decay: 0,
        sustain: 15,
        release: 0
      }))
    })
    peakOf(synth, 128)
    expect(synth.activeVoices.map((voice) => voice.track)).toEqual([0])
  })
})

describe('panning, as TrkVolPitSet and CgbPan do it', () => {
  const sidePeaks = (bundle: SongBundle, pan: number): [number, number] => {
    const synth = new Mp2kSynth({
      ...bundle,
      notes: bundle.notes.slice(0, 1),
      controlChanges: [{ track: 0, tick: 0, kind: 'pan', value: pan }]
    })
    const output = new Float32Array(2048 * 2)
    synth.pull(output, 2048)
    let left = 0
    let right = 0
    for (let index = 0; index < output.length; index += 2) {
      left = Math.max(left, Math.abs(output[index]))
      right = Math.max(right, Math.abs(output[index + 1]))
    }
    return [left, right]
  }

  it('moves a sampled voice’s level to the near side, which reaches twice the centre', () => {
    const [centreLeft, centreRight] = sidePeaks(bundleWithNote(), 0)
    const [left, right] = sidePeaks(bundleWithNote(), -64)
    expect(centreLeft).toBeCloseTo(centreRight * (127 / 128), 5)
    expect(right).toBe(0)
    expect(left / centreRight).toBeCloseTo(255 / 128, 5)
  })

  it('plays everything in both speakers in Mono, the game’s default', () => {
    const one = { ...bundleWithNote(), notes: bundleWithNote().notes.slice(0, 1) }
    const panned = {
      ...one,
      controlChanges: [{ track: 0, tick: 0, kind: 'pan' as const, value: -64 }]
    }
    const peaks = (synth: Mp2kSynth): [number, number] => {
      const output = new Float32Array(2048 * 2)
      synth.pull(output, 2048)
      let left = 0
      let right = 0
      for (let index = 0; index < output.length; index += 2) {
        left = Math.max(left, Math.abs(output[index]))
        right = Math.max(right, Math.abs(output[index + 1]))
      }
      return [left, right]
    }
    const [centre] = peaks(new Mp2kSynth(one))
    const [left, right] = peaks(new Mp2kSynth(panned, { mono: true }))
    // Hard left in mono: (255/128 + 0) / 2 a side, a hair over the centre's 127/128.
    expect(right).toBeCloseTo(left, 6)
    expect(left / centre).toBeCloseTo(255 / 254, 5)

    const live = new Mp2kSynth(panned)
    expect(peaks(live)[1]).toBe(0)
    live.setOutputMode({ mono: true })
    peaks(live) // the rest of a frame mixed before the change
    const [liveLeft, liveRight] = peaks(live)
    expect(liveRight).toBeCloseTo(liveLeft, 6)
  })

  it('pans a drum by its kit entry on top of the track', () => {
    const [, centreRight] = sidePeaks(bundleWithNote(), 0)
    const drum = bundleWithNote({
      voices: [{ ...bundleWithNote().voices[0], rhythmPan: -128 }]
    })
    const [left, right] = sidePeaks(drum, 0)
    expect(right).toBe(0)
    expect(left / centreRight).toBeCloseTo(255 / 128, 5)
  })

  it('routes a PSG voice whole to one side or both, at the same level', () => {
    const bundle = bundleWithNote()
    const square = {
      ...bundle,
      voices: bundle.voices.map((voice) => ({
        ...voice,
        kind: 'square' as const,
        cgbChannel: 1,
        frequency: 440,
        attack: 0,
        decay: 0,
        sustain: 15,
        release: 0
      }))
    }
    const [centreLeft, centreRight] = sidePeaks(square, 0)
    expect(centreLeft).toBeCloseTo(centreRight, 6)
    // y = 40 keeps both sides; y = 42 is where the right is twice the left.
    expect(sidePeaks(square, 20)).toEqual([centreLeft, centreRight])
    expect(sidePeaks(square, 21)).toEqual([0, centreRight])
  })
})

describe('the LFO, a sequencer feature stepped per tick', () => {
  // A held square note whose pitch is read back as zero crossings per frame.
  const vibrato = (
    notes: SongBundle['notes'],
    controls: SongBundle['controlChanges'],
    beatsPerMinute: number
  ): number[] => {
    const bundle = bundleWithNote()
    const synth = new Mp2kSynth({
      ...bundle,
      loopTicks: 960,
      tempoChanges: [{ tick: 0, beatsPerMinute }],
      notes,
      controlChanges: controls,
      voices: [
        {
          ...bundle.voices[0],
          kind: 'square' as const,
          cgbChannel: 1,
          frequency: 440,
          attack: 0,
          decay: 0,
          sustain: 15,
          release: 0
        },
        // A sampled voice for other notes on the track.
        bundle.voices[0]
      ]
    })
    const frame = Math.round(32_768 / 60)
    const output = new Float32Array(frame * 2)
    const counts: number[] = []
    for (let index = 0; index < 48; index += 1) {
      synth.pull(output, frame)
      let crossings = 0
      for (let at = 2; at < output.length; at += 2) {
        if (output[at] > 0 !== output[at - 2] > 0) crossings += 1
      }
      counts.push(crossings)
    }
    return counts.slice(8)
  }
  const held = { track: 0, tick: 0, gateTicks: 900, velocity: 127, voiceRef: 0 }
  const depth = (track: number): SongBundle['controlChanges'] => [
    { track, tick: 0, kind: 'lfoSpeed', value: 64 },
    { track, tick: 0, kind: 'modulation', value: 127 }
  ]

  it('runs at the tempo: a quarter turn a tick is a turn every eight frames at 75 BPM', () => {
    const counts = vibrato([held], depth(0), 75)
    // Crossings per frame jitter by one with the wave's phase. Half a tick a
    // frame, so each LFO step is held for two frames and a turn takes eight;
    // a per-frame LFO would turn every four, with its peaks a frame wide.
    const high = (count: number): boolean => count >= 20
    for (let index = 1; index + 8 < counts.length; index += 1) {
      expect(Math.abs(counts[index + 8] - counts[index])).toBeLessThanOrEqual(1)
      if (high(counts[index])) expect(high(counts[index - 1]) || high(counts[index + 1])).toBe(true)
    }
    expect(counts.filter(high).length).toBe(counts.length / 4)
  })

  it('restarts its delay on every note of the track, so a busy track never wobbles', () => {
    const repeats = Array.from({ length: 30 }, (_, index) => ({
      track: 0,
      tick: 4 + index * 4,
      gateTicks: 2,
      // Silent: only their effect on the held note is being listened for.
      velocity: 0,
      voiceRef: 1
    }))
    const counts = vibrato(
      [held, ...repeats],
      [...depth(0), { track: 0, tick: 0, kind: 'lfoDelay', value: 6 }],
      150
    )
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
  })
})

it('distinguishes audition replacements and released envelopes', () => {
  const synth = new Mp2kSynth(
    bundleWithNote({ notes: [], auditionVoices: [{ track: 0, key: 60, voiceRef: 0 }] }),
    { maxDirectSoundVoices: 1 }
  )
  expect(synth.auditionNoteOn('a', 0, 60, 100)).toBe(true)
  synth.auditionNoteOff('a')
  synth.auditionNoteOn('b', 0, 60, 100)
  expect(synth.voiceReplacements[0]).toMatchObject({ audition: true, releasing: true })
})

describe('sounding voice feedback', () => {
  it('reports only surviving audible voices with their exact note identity', () => {
    const bundle = bundleWithNote()
    const synth = new Mp2kSynth(
      { ...bundle, notes: bundle.notes.map((n, i) => ({ ...n, key: 60 + i, eventId: `n${i}` })) },
      { maxDirectSoundVoices: 1 }
    )
    peakOf(synth, 128)
    // One channel, two tracks: the earlier track keeps it (see the m4a rule).
    expect(synth.activeVoices).toEqual([
      { eventId: 'n0', key: 60, tick: 0, track: 0, releasing: false }
    ])
    synth.setMutedTracks([0])
    expect(synth.activeVoices).toEqual([])
    synth.setSoloedTracks([0])
    expect(synth.activeVoices).toHaveLength(1)
    synth.setSoloedTracks([1])
    expect(synth.activeVoices).toEqual([])
    synth.setSoloedTracks([])
    synth.setMutedTracks([])
    synth.seekToTick(60)
    expect(synth.activeVoices).toEqual([])
  })
  it('keeps audition release tails visible until the envelope ends', () => {
    const synth = new Mp2kSynth(
      bundleWithNote({ notes: [], auditionVoices: [{ track: 0, key: 36, voiceRef: 0 }] })
    )
    synth.auditionNoteOn('pad', 0, 36, 100)
    peakOf(synth, 128)
    expect(synth.activeVoices[0]).toMatchObject({ key: 36, track: 0, releasing: false })
    synth.auditionNoteOff('pad')
    expect(synth.activeVoices[0]).toMatchObject({ key: 36, releasing: true })
    peakOf(synth, 48000)
    expect(synth.activeVoices).toEqual([])
  })
})

/**
 * The editor keyboard, driven the way the AudioWorklet drives it: 128 frames a
 * call at 48 kHz, which puts several calls inside each 800-sample engine frame.
 */
describe('playing the editor keyboard', () => {
  const QUANTUM = 128
  const keyboard = (overrides: Partial<SongBundle> = {}): SongBundle =>
    bundleWithNote({
      notes: [],
      trackCount: 1,
      auditionVoices: [48, 52, 55, 60, 64, 67].map((key) => ({ track: 0, key, voiceRef: 0 })),
      ...overrides
    })
  const square = {
    kind: 'square' as const,
    sampleIndex: -1,
    playbackRate: 0,
    frequency: 440,
    duty: 0.5,
    waveTableIndex: -1,
    cgbChannel: 1,
    attack: 0,
    decay: 0,
    sustain: 15,
    release: 2
  }
  const quantumPeak = (synth: Mp2kSynth): number => peakOf(synth, QUANTUM)
  const play = (synth: Mp2kSynth, seconds: number): number => {
    let quietest = Infinity
    for (let q = 0; q < (seconds * 48_000) / QUANTUM; q += 1) {
      quietest = Math.min(quietest, quantumPeak(synth))
    }
    return quietest
  }

  it('keeps a held key sounding past the end of the song it came from', () => {
    // A 96-tick song at 150 bpm lasts 1.6 s. As a transport it would loop
    // there, and looping clears every voice.
    const synth = new Mp2kSynth(keyboard(), { sampleRate: 48_000, loop: true, instrument: true })
    synth.auditionNoteOn('KeyA', 0, 60, 127)
    quantumPeak(synth)
    expect(play(synth, 4)).toBeGreaterThan(0.01)
    expect(synth.positionTicks).toBe(0)
  })

  it("keeps the song's opening mix and none of its later automation", () => {
    const synth = new Mp2kSynth(
      keyboard({
        loopTicks: 9_999,
        controlChanges: [
          { track: 0, tick: 0, kind: 'volume', value: 64 },
          { track: 0, tick: 24, kind: 'volume', value: 0 },
          { track: 0, tick: 48, kind: 'bend', value: 0x7f }
        ]
      }),
      { sampleRate: 48_000, instrument: true }
    )
    synth.auditionNoteOn('KeyA', 0, 60, 127)
    play(synth, 0.05)
    const opening = quantumPeak(synth)
    // Half volume, from the tick-0 controller, rather than the default 100.
    expect(opening).toBeGreaterThan(0.1)
    expect(opening).toBeLessThan(0.3)
    expect(play(synth, 2)).toBeCloseTo(opening, 2)
  })

  it('rests once silent, and the next key wakes it', () => {
    const synth = new Mp2kSynth(keyboard(), { sampleRate: 48_000, instrument: true })
    synth.auditionNoteOn('KeyA', 0, 60, 127)
    play(synth, 0.1)
    synth.auditionNoteOff('KeyA')
    play(synth, 1)
    expect(synth.finished).toBe(true)
    expect(synth.pull(new Float32Array(QUANTUM * 2), QUANTUM)).toBe(0)

    synth.auditionNoteOn('KeyS', 0, 64, 127)
    expect(synth.finished).toBe(false)
    expect(quantumPeak(synth)).toBeGreaterThan(0.01)
  })

  it('sounds a key pressed part-way through a frame at the next render quantum', () => {
    for (let quantaBefore = 1; quantaBefore <= 12; quantaBefore += 1) {
      const synth = new Mp2kSynth(keyboard(), { sampleRate: 48_000, instrument: true })
      synth.auditionNoteOn('warm', 0, 48, 1)
      for (let q = 0; q < quantaBefore; q += 1) quantumPeak(synth)
      synth.auditionNoteOff('warm')
      const before = quantumPeak(synth)
      synth.auditionNoteOn('KeyA', 0, 60, 127)
      expect(quantumPeak(synth)).toBeGreaterThan(before + 0.05)
    }
  })

  it('starts a release part-way through a frame at the next render quantum', () => {
    for (let quantaBefore = 20; quantaBefore <= 26; quantaBefore += 1) {
      const synth = new Mp2kSynth(keyboard(), { sampleRate: 48_000, instrument: true })
      synth.auditionNoteOn('KeyA', 0, 60, 127)
      let held = 0
      for (let q = 0; q < quantaBefore; q += 1) held = quantumPeak(synth)
      synth.auditionNoteOff('KeyA')
      // release 128/256: the level halves at the first step.
      expect(quantumPeak(synth)).toBeLessThan(held * 0.6)
    }
  })

  it('hands a monophonic channel back to a key that is still held', () => {
    const synth = new Mp2kSynth(keyboard({ voices: [square], samples: [] }), {
      sampleRate: 48_000,
      instrument: true
    })
    synth.auditionNoteOn('KeyA', 0, 60, 127)
    play(synth, 0.05)
    synth.auditionNoteOn('KeyS', 0, 64, 127)
    play(synth, 0.05)
    expect(synth.activeVoices.map((voice) => voice.key)).toEqual([64])

    expect(synth.auditionNoteOff('KeyS')).toBe(true)
    play(synth, 0.05)
    expect(synth.activeVoices).toEqual([expect.objectContaining({ key: 60, releasing: false })])

    expect(synth.auditionNoteOff('KeyA')).toBe(false)
    play(synth, 1)
    expect(synth.activeVoices).toEqual([])
  })

  it('does not hand the channel back to a key already let go', () => {
    const synth = new Mp2kSynth(keyboard({ voices: [square], samples: [] }), {
      sampleRate: 48_000,
      instrument: true
    })
    synth.auditionNoteOn('KeyA', 0, 60, 127)
    play(synth, 0.05)
    synth.auditionNoteOn('KeyS', 0, 64, 127)
    play(synth, 0.05)
    expect(synth.auditionNoteOff('KeyA')).toBe(false)
    expect(synth.auditionNoteOff('KeyS')).toBe(false)
    play(synth, 1)
    expect(synth.activeVoices).toEqual([])
  })

  it('returns to the most recent of several held keys', () => {
    const synth = new Mp2kSynth(keyboard({ voices: [square], samples: [] }), {
      sampleRate: 48_000,
      instrument: true
    })
    for (const [id, key] of [
      ['KeyA', 60],
      ['KeyS', 64],
      ['KeyD', 67]
    ] as const) {
      synth.auditionNoteOn(id, 0, key, 127)
      play(synth, 0.03)
    }
    synth.auditionNoteOff('KeyD')
    play(synth, 0.05)
    expect(synth.activeVoices.map((voice) => voice.key)).toEqual([64])
    synth.auditionNoteOff('KeyS')
    play(synth, 0.05)
    expect(synth.activeVoices.map((voice) => voice.key)).toEqual([60])
  })

  it('keeps every held key of a chord within the voices it is given', () => {
    const synth = new Mp2kSynth(keyboard(), {
      sampleRate: 48_000,
      instrument: true,
      maxDirectSoundVoices: 12
    })
    for (const [index, key] of [48, 52, 55, 60, 64, 67].entries()) {
      synth.auditionNoteOn(`k${index}`, 0, key, 100)
      quantumPeak(synth)
    }
    play(synth, 0.05)
    expect(synth.activeVoices.map((voice) => voice.key)).toEqual([48, 52, 55, 60, 64, 67])
    expect(synth.stolenVoices).toBe(0)
  })

  it('plays a score identically whatever size of slice is asked for', () => {
    const bundle = bundleWithNote({
      reverb: 40,
      notes: Array.from({ length: 24 }, (_, index) => ({
        track: index % 2,
        tick: index * 4,
        gateTicks: 3 + (index % 5),
        velocity: 60 + index,
        voiceRef: 0
      }))
    })
    const render = (slice: number): Float32Array => {
      const synth = new Mp2kSynth(bundle, { sampleRate: 48_000, loop: true })
      const total = 48_000 * 3
      const output = new Float32Array(total * 2)
      const block = new Float32Array(slice * 2)
      for (let at = 0; at < total; at += slice) {
        const take = Math.min(slice, total - at)
        synth.pull(block, take)
        output.set(block.subarray(0, take * 2), at * 2)
      }
      return output
    }
    const whole = render(48_000 * 3)
    expect(render(QUANTUM)).toEqual(whole)
    expect(render(77)).toEqual(whole)
  })
})

describe('the playhead a clock can anchor to', () => {
  it('loops like a GOTO: what is sounding carries into the repeat', () => {
    // A note held across the loop end; the repeat lands before it starts again.
    const synth = new Mp2kSynth(
      bundleWithNote({
        loopTicks: 12,
        notes: [{ track: 0, tick: 6, gateTicks: 48, velocity: 127, voiceRef: 0 }]
      }),
      { sampleRate: 48_000, loop: true }
    )
    const frame = new Float32Array(804 * 2)
    for (let index = 0; index < 12; index += 1) synth.pull(frame, 803)
    expect(synth.positionTicks).toBeLessThan(6)
    expect(synth.activeVoices).toHaveLength(1)
    synth.pull(frame, 803)
    expect(Math.max(...frame.map(Math.abs))).toBeGreaterThan(0)
  })

  it('plays a full-level centred voice at the game’s level, 4.8 dB under the old 0.5', () => {
    const quiet = peakOf(
      new Mp2kSynth(bundleWithNote({ notes: bundleWithNote().notes.slice(0, 1) }))
    )
    const old = peakOf(
      new Mp2kSynth(bundleWithNote({ notes: bundleWithNote().notes.slice(0, 1) }), { gain: 0.5 })
    )
    expect(20 * Math.log10(quiet / old)).toBeCloseTo(-4.8, 1)
  })

  it('echoes from the DMA ring: the reverb comes back six and seven frames late', () => {
    const frameEnergy = (voice: SongBundle['voices'][number]): number[] => {
      const synth = new Mp2kSynth(
        bundleWithNote({
          reverb: 100,
          notes: [{ track: 0, tick: 0, gateTicks: 1, velocity: 127, voiceRef: 0 }],
          voices: [{ ...voice, release: 0 }]
        }),
        { sampleRate: 6_000 }
      )
      const energies: number[] = []
      for (let frame = 0; frame < 12; frame += 1) {
        const output = new Float32Array(100 * 2)
        synth.pull(output, 100)
        energies.push(output.reduce((sum, value) => sum + value * value, 0))
      }
      return energies
    }
    const sampled = frameEnergy(bundleWithNote().voices[0])
    // Sounds in frame 0 only (a one-frame gate, no release); then nothing until
    // the ring comes round.
    expect(sampled[0]).toBeGreaterThan(0)
    for (let frame = 2; frame <= 5; frame += 1) expect(sampled[frame]).toBe(0)
    expect(sampled[6] + sampled[7]).toBeGreaterThan(0)

    const square = frameEnergy({
      ...bundleWithNote().voices[0],
      kind: 'square',
      cgbChannel: 1,
      frequency: 440,
      attack: 0,
      decay: 0,
      sustain: 15
    })
    // The PSG is not in the ring, so it has no echo at all.
    expect(square[0]).toBeGreaterThan(0)
    expect(square.slice(3).every((energy) => energy === 0)).toBe(true)
  })

  describe('hardware sound', () => {
    // One engine byte, in output units, at the default gain.
    const byte = 0.287 / ((13 * 128 * 127 * 127 * 128 * 255) / 2 ** 34)

    it('holds each of the engine’s 224 bytes a frame, as the FIFO does', () => {
      const synth = new Mp2kSynth(bundleWithNote(), { sampleRate: 48_000, hardware: true })
      const output = new Float32Array(803 * 2)
      synth.pull(output, 803)
      synth.pull(output, 803)
      let changes = 0
      for (let index = 2; index < output.length; index += 2) {
        if (output[index] !== output[index - 2]) changes += 1
        expect(Math.abs(output[index] / byte - Math.round(output[index] / byte))).toBeLessThan(1e-3)
      }
      expect(changes).toBeGreaterThan(0)
      expect(changes).toBeLessThanOrEqual(224)
    })

    it('wraps a byte that overflows, as the engine’s unclamped add does', () => {
      const loud = bundleWithNote({
        notes: [0, 1, 2, 3, 4].map((index) => ({
          track: 0,
          tick: 0,
          key: 60 + index,
          gateTicks: 48,
          velocity: 127,
          voiceRef: 0
        })),
        controlChanges: [
          { track: 0, tick: 0, kind: 'pan', value: -64 },
          { track: 0, tick: 0, kind: 'volume', value: 127 }
        ]
      })
      const peak = (hardware: boolean): number => {
        const synth = new Mp2kSynth(loud, { sampleRate: 48_000, hardware })
        const output = new Float32Array(4096 * 2)
        synth.pull(output, 4096)
        return Math.max(...output.map(Math.abs)) / byte
      }
      // Five full voices on one side are ±500 bytes' worth: clean, hundreds;
      // as the console mixes it, never past the byte.
      expect(peak(false)).toBeGreaterThan(300)
      expect(peak(true)).toBeLessThanOrEqual(128)
    })

    it('turns on and off while playing', () => {
      const synth = new Mp2kSynth(bundleWithNote(), { sampleRate: 48_000 })
      const output = new Float32Array(803 * 2)
      synth.pull(output, 803)
      synth.setOutputMode({ hardware: true })
      synth.pull(output, 803)
      synth.pull(output, 803)
      let changes = 0
      for (let index = 2; index < output.length; index += 2) {
        if (output[index] !== output[index - 2]) changes += 1
      }
      expect(changes).toBeLessThanOrEqual(224)
    })
  })

  describe('gates, counted in ticks', () => {
    it('hold a note to its tick across a tempo change', () => {
      // 48 ticks: 24 at one a frame, then 24 at half that, is 72 frames.
      // Converted to frames at the start tempo it would have been 48.
      const synth = new Mp2kSynth(
        bundleWithNote({
          loopTicks: 480,
          tempoChanges: [
            { tick: 0, beatsPerMinute: 150 },
            { tick: 24, beatsPerMinute: 75 }
          ],
          notes: [{ track: 0, tick: 0, gateTicks: 48, velocity: 127, voiceRef: 0 }]
        }),
        { sampleRate: 6_000 }
      )
      const frame = new Float32Array(101 * 2)
      const releasedAt = (): number => {
        for (let index = 1; index <= 100; index += 1) {
          synth.pull(frame, 100)
          if (synth.activeVoices[0]?.releasing) return index
        }
        return -1
      }
      expect(releasedAt()).toBeGreaterThanOrEqual(71)
    })

    it('silence a note whose gate runs out before it is ever mixed', () => {
      // 600 BPM is four ticks a frame: a one-tick note starts and ends inside
      // one frame, and the engine stops a channel that is told both at once.
      const synth = new Mp2kSynth(
        bundleWithNote({
          tempoChanges: [{ tick: 0, beatsPerMinute: 600 }],
          notes: [{ track: 0, tick: 1, gateTicks: 1, velocity: 127, voiceRef: 0 }],
          voices: [{ ...bundleWithNote().voices[0], release: 0 }]
        }),
        { sampleRate: 6_000 }
      )
      expect(peakOf(synth, 1000)).toBe(0)
    })
  })

  describe('PSG envelopes, as CgbSound runs them', () => {
    const square = (
      velocity: number,
      envelope: { attack: number; decay: number; sustain: number; release: number }
    ): Mp2kSynth => {
      const bundle = bundleWithNote()
      return new Mp2kSynth(
        {
          ...bundle,
          loopTicks: 480,
          notes: [{ track: 0, tick: 0, gateTicks: 400, velocity, voiceRef: 0 }],
          voices: [
            {
              ...bundle.voices[0],
              kind: 'square',
              cgbChannel: 1,
              frequency: 440,
              ...envelope
            }
          ]
        },
        { sampleRate: 6_000 }
      )
    }

    it('steps at the hardware’s 64 Hz from a goal of (left + right) / 16', () => {
      // Velocity 127 at the default volume 100 is a goal of 12; a decay of one
      // step a 64th of a second empties it in 13 frames, not the 15+ a 60 Hz,
      // 15-step envelope takes.
      const synth = square(127, { attack: 0, decay: 1, sustain: 0, release: 0 })
      const frames: number[] = []
      for (let frame = 0; frame < 16; frame += 1) {
        frames.push(peakOf(synth, 100))
      }
      expect(frames[10]).toBeGreaterThan(0)
      expect(frames.slice(13).every((peak) => peak === 0)).toBe(true)
    })

    it('sits 2.6 dB over the old PSG level, as fitted to the all-PSG MUS_WEATHER_GROUDON', () => {
      const bundle = bundleWithNote()
      const sampled = peakOf(new Mp2kSynth({ ...bundle, notes: bundle.notes.slice(0, 1) }), 600)
      const psg = peakOf(square(127, { attack: 0, decay: 0, sustain: 15, release: 0 }), 600)
      // Goal 12 of 15 at the default volume 100; the sampled note peaks at its
      // sample's 100/128, times volume 100/127 and the centre's 127/128.
      expect(psg / sampled).toBeCloseTo(
        ((0.517 * 12) / 15 / (100 / 128)) * (127 / 100) * (128 / 127),
        1
      )
    })

    it('rounds a quiet note’s volume down to whole steps, to nothing if it is quiet enough', () => {
      const audible = peakOf(square(20, { attack: 0, decay: 0, sustain: 15, release: 0 }), 600)
      const silent = peakOf(square(10, { attack: 0, decay: 0, sustain: 15, release: 0 }), 600)
      const full = peakOf(square(127, { attack: 0, decay: 0, sustain: 15, release: 0 }), 600)
      // Goals 1 and 12: one step is a twelfth of the full note.
      expect(audible / full).toBeCloseTo(1 / 12, 5)
      expect(silent).toBe(0)
    })
  })

  it('keeps the console’s clock: 59.7275 frames a second, not 60', () => {
    // 150 BPM is one tick a frame, so ten seconds is 597.275 ticks, not 600:
    // the game plays 0.454% under its written tempo and so must the synth.
    const synth = new Mp2kSynth(bundleWithNote({ loopTicks: 9_600 }), { sampleRate: 48_000 })
    synth.pull(new Float32Array(480_000 * 2), 480_000)
    expect(synth.playheadTicks).toBeCloseTo(597.275, 1)
  })

  it('names the tick at the last sample handed out, not the next frame’s start', () => {
    // 150 bpm × 24 ticks is one tick a frame, and a frame is 803.65 samples
    // at 48 kHz (whole samples, so within one sample of that).
    const synth = new Mp2kSynth(bundleWithNote({ loopTicks: 9_600 }), { sampleRate: 48_000 })
    const block = new Float32Array(128 * 2)
    for (let calls = 1; calls <= 40; calls += 1) {
      synth.pull(block, 128)
      const exact = (calls * 128 * GBA_FRAME_RATE) / 48_000
      expect(Math.abs(synth.playheadTicks - exact)).toBeLessThan(1.5 / 803)
      expect(synth.positionTicks).toBeGreaterThanOrEqual(synth.playheadTicks)
    }
  })

  it('lands where a loop or a seek puts it', () => {
    const synth = new Mp2kSynth(bundleWithNote({ loopTicks: 4, loopStartTicks: 0 }), {
      sampleRate: 48_000,
      loop: true
    })
    synth.seekToTick(2)
    expect(synth.playheadTicks).toBe(2)
    const block = new Float32Array(128 * 2)
    let previous = 2
    let wrapped = false
    for (let calls = 0; calls < 60; calls += 1) {
      synth.pull(block, 128)
      if (synth.playheadTicks < previous) wrapped = true
      expect(synth.playheadTicks).toBeLessThan(4)
      previous = synth.playheadTicks
    }
    expect(wrapped).toBe(true)
  })
})
