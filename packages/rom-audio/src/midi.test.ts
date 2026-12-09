import { describe, expect, it } from 'vitest'
import { MidiReadError, midiTrackMix, readMidi, timingFit } from './midi'

/**
 * MIDI files, built byte by byte.
 *
 * Written by hand rather than fixtured because the interesting cases are the
 * malformed and the unusual ones — running status, a note-on standing in for a
 * note-off, a note left hanging at the end — and those are exactly what a
 * exported fixture would not contain.
 */

function varInt(value: number): number[] {
  const out = [value & 0x7f]
  let rest = value >> 7
  while (rest > 0) {
    out.unshift((rest & 0x7f) | 0x80)
    rest >>= 7
  }
  return out
}

function chunk(tag: string, body: number[]): number[] {
  const length = body.length
  return [
    ...[...tag].map((character) => character.charCodeAt(0)),
    (length >>> 24) & 0xff,
    (length >>> 16) & 0xff,
    (length >>> 8) & 0xff,
    length & 0xff,
    ...body
  ]
}

function midiOf(division: number, tracks: number[][]): Uint8Array {
  const header = chunk('MThd', [0, 1, 0, tracks.length, (division >> 8) & 0xff, division & 0xff])
  const body = tracks.flatMap((events) => chunk('MTrk', [...events, ...varInt(0), 0xff, 0x2f, 0]))
  return Uint8Array.from([...header, ...body])
}

/** A note that starts and stops, in the long-hand form. */
function note(delta: number, key: number, velocity: number, length: number): number[] {
  return [...varInt(delta), 0x90, key, velocity, ...varInt(length), 0x80, key, 0]
}

describe('reading a MIDI file', () => {
  it('refuses something that is not one', () => {
    expect(() => readMidi(Uint8Array.from([1, 2, 3, 4]))).toThrow(MidiReadError)
  })

  it('refuses SMPTE timing, which has no musical beat', () => {
    // The high bit set means frames per second, not divisions of a beat.
    expect(() => readMidi(midiOf(0xe278, [[]]))).toThrow(/SMPTE/)
  })

  it('reads a note as an onset and a length in beats', () => {
    const file = readMidi(midiOf(480, [note(0, 60, 100, 480)]))

    expect(file.ticksPerBeat).toBe(480)
    expect(file.tracks[0]!.notes).toEqual([
      { key: 60, beat: 0, beats: 1, velocity: 100, channel: 0 }
    ])
  })

  it('treats a note-on of zero velocity as a note-off', () => {
    // Which is how most files in the world are actually written.
    const events = [...varInt(0), 0x90, 64, 90, ...varInt(240), 0x90, 64, 0]
    const file = readMidi(midiOf(480, [events]))

    expect(file.tracks[0]!.notes).toEqual([
      { key: 64, beat: 0, beats: 0.5, velocity: 90, channel: 0 }
    ])
  })

  it('follows running status', () => {
    // A second note written with no status byte of its own.
    const events = [
      ...varInt(0),
      0x90,
      60,
      100,
      ...varInt(240),
      62,
      100,
      ...varInt(0),
      60,
      0,
      ...varInt(240),
      62,
      0
    ]
    const file = readMidi(midiOf(480, [events]))
    const notes = file.tracks[0]!.notes

    expect(notes).toHaveLength(2)
    expect(notes.map((entry) => entry.key)).toEqual([60, 62])
    expect(notes[1]!.beat).toBe(0.5)
  })

  it('keeps two channels playing the same key apart', () => {
    const events = [
      ...varInt(0),
      0x90,
      60,
      100,
      ...varInt(0),
      0x91,
      60,
      70,
      ...varInt(480),
      0x80,
      60,
      0,
      ...varInt(480),
      0x81,
      60,
      0
    ]
    const file = readMidi(midiOf(480, [events]))
    // Two channels in one chunk means two parts once split — see "splits a
    // single track's channels into separate parts" below.
    const notes = file.tracks.flatMap((track) => track.notes)

    expect(notes).toHaveLength(2)
    expect(notes.map((entry) => entry.channel).sort()).toEqual([0, 1])
    // Folding them together would have given one note the other's length.
    expect(notes.find((entry) => entry.channel === 0)!.beats).toBe(1)
    expect(notes.find((entry) => entry.channel === 1)!.beats).toBe(2)
  })

  it('splits a single track carrying several channels into one track per channel', () => {
    // Format 0 — and some elderly sequencers' format 1 — puts every instrument
    // in one chunk, told apart only by channel. Downstream, one program per
    // track is all the importer can act on, so this can't stay merged.
    const events = [
      ...varInt(0),
      0xc0,
      0, // channel 0: acoustic grand piano
      ...varInt(0),
      0x90,
      60,
      100,
      ...varInt(0),
      0xc1,
      56, // channel 1: trumpet
      ...varInt(0),
      0x91,
      67,
      90,
      ...varInt(240),
      0x80,
      60,
      0,
      ...varInt(0),
      0x81,
      67,
      0
    ]
    const file = readMidi(midiOf(480, [events]))

    expect(file.tracks).toHaveLength(2)
    expect(file.tracks.map((track) => track.channels)).toEqual([[0], [1]])
    expect(file.tracks.map((track) => track.programs)).toEqual([[0], [56]])
    expect(file.tracks[0]!.notes.map((entry) => entry.key)).toEqual([60])
    expect(file.tracks[1]!.notes.map((entry) => entry.key)).toEqual([67])
  })

  it('keeps mix controllers with the channel they belong to when splitting', () => {
    const events = [
      ...varInt(0),
      0xb0,
      7,
      70,
      ...varInt(0),
      0xb1,
      10,
      24,
      ...note(0, 60, 100, 240),
      ...varInt(0),
      0x91,
      67,
      90,
      ...varInt(240),
      0x81,
      67,
      0
    ]
    const file = readMidi(midiOf(480, [events]))

    expect(file.tracks).toHaveLength(2)
    expect(midiTrackMix(file.tracks[0]!)).toMatchObject({ volume: 70, pan: 0 })
    expect(midiTrackMix(file.tracks[1]!)).toMatchObject({ volume: 110, pan: -40 })
  })

  it('leaves a single-channel track alone', () => {
    const events = note(0, 60, 100, 240)
    const file = readMidi(midiOf(480, [events]))

    expect(file.tracks).toHaveLength(1)
    expect(file.tracks[0]!.channels).toEqual([0])
  })

  it('retains timed program changes in file order instead of sorting their values', () => {
    const events = [
      ...varInt(0),
      0xc0,
      87,
      ...note(0, 60, 100, 480),
      ...varInt(0),
      0xc0,
      17,
      ...note(0, 64, 90, 480)
    ]
    const track = readMidi(midiOf(480, [events])).tracks[0]!

    expect(track.programs).toEqual([87, 17])
    expect(track.programChanges).toEqual([
      { beat: 0, channel: 0, program: 87 },
      { beat: 1, channel: 0, program: 17 }
    ])
  })

  it('closes a note the file left hanging', () => {
    const events = [...varInt(0), 0x90, 60, 100, ...varInt(960), 0xff, 0x2f, 0]
    const notes = readMidi(midiOf(480, [events])).tracks[0]!.notes

    expect(notes).toHaveLength(1)
    expect(notes[0]!.beats).toBe(2)
  })

  it('reads tempo, metre and the track name', () => {
    const meta = [
      ...varInt(0),
      0xff,
      0x03,
      4,
      0x42,
      0x61,
      0x73,
      0x73,
      ...varInt(0),
      0xff,
      0x58,
      4,
      3,
      2,
      24,
      8,
      ...varInt(0),
      0xff,
      0x51,
      3,
      0x09,
      0x27,
      0xc0
    ]
    const file = readMidi(midiOf(480, [meta]))

    expect(file.tracks[0]!.name).toBe('Bass')
    expect(file.beatsPerBar).toBe(3)
    expect(file.tempoChanges[0]!.beatsPerMinute).toBeCloseTo(100, 5)
  })

  it('defaults to 120 BPM when the file never says', () => {
    expect(readMidi(midiOf(480, [[]])).tempoChanges).toEqual([{ beat: 0, beatsPerMinute: 120 }])
  })

  it('reads volume, pan and expression while skipping unsupported events safely', () => {
    const events = [
      ...varInt(0),
      0xb0,
      7,
      80,
      ...varInt(0),
      0xb0,
      10,
      104,
      ...varInt(480),
      0xb0,
      11,
      64,
      ...varInt(0),
      0xe0,
      0,
      64,
      ...varInt(0),
      0xb0,
      1,
      32,
      ...varInt(0),
      0xf0,
      2,
      0x7e,
      0xf7,
      ...varInt(0),
      0xc0,
      33,
      ...note(0, 60, 100, 480)
    ]
    const file = readMidi(midiOf(480, [events]))
    const track = file.tracks[0]!

    expect(track.notes).toHaveLength(1)
    expect(track.programs).toEqual([33])
    expect(track.mixChanges).toEqual([
      { beat: 0, channel: 0, kind: 'volume', value: 80 },
      { beat: 0, channel: 0, kind: 'pan', value: 104 },
      { beat: 1, channel: 0, kind: 'expression', value: 64 }
    ])
    expect(midiTrackMix(track)).toEqual({
      volume: 80,
      pan: 40,
      changes: [{ beat: 1, kind: 'volume', value: 40 }]
    })
    // The centred wheel is kept as a bend of nothing, not reported as lost.
    expect(track.pitchBends).toEqual([{ beat: 1, channel: 0, semitones: 0 }])
    expect(file.warnings).toEqual([
      '1 unsupported MIDI controller event was skipped. CC7 volume, CC10 pan and CC11 expression are preserved.'
    ])
  })

  it('reads marker and cue names, but not mid2agb loop instructions', () => {
    const meta = (delta: number, type: number, text: string): number[] => [
      ...varInt(delta),
      0xff,
      type,
      text.length,
      ...[...text].map((character) => character.charCodeAt(0))
    ]
    const file = readMidi(
      midiOf(480, [
        [...meta(0, 0x06, '['), ...meta(0, 0x06, 'Intro'), ...meta(960, 0x07, 'Verse')],
        note(0, 60, 100, 480)
      ])
    )
    expect(file.markers).toEqual([
      { beat: 0, text: 'Intro' },
      { beat: 2, text: 'Verse' }
    ])
  })

  it('reads pitch bends in semitones against the range each channel declares', () => {
    const wheel = (delta: number, channel: number, value: number): number[] => {
      const raw = value + 8192
      return [...varInt(delta), 0xe0 | channel, raw & 0x7f, raw >> 7]
    }
    const events = [
      // Channel 0 declares 24 semitones the standard way, as a guitar-tab export does.
      ...[...varInt(0), 0xb0, 101, 0, ...varInt(0), 0xb0, 100, 0, ...varInt(0), 0xb0, 6, 24],
      // Channel 1 declares 3 the way mid2agb reads it: controller 20 is `BENDR`.
      ...[...varInt(0), 0xb1, 20, 3],
      ...wheel(0, 0, 682),
      ...wheel(0, 1, 4096),
      // Channel 2 never says, so General MIDI's 2 applies.
      ...wheel(240, 2, -8192),
      // A channel only becomes a track by playing something.
      ...[0, 1, 2].flatMap((channel) => [...varInt(0), 0x90 | channel, 60, 100]),
      ...[0, 1, 2].flatMap((channel, at) => [...varInt(at === 0 ? 480 : 0), 0x80 | channel, 60, 0])
    ]
    const file = readMidi(midiOf(480, [events]))
    const byChannel = new Map(
      file.tracks.flatMap((track) => track.pitchBends.map((bend) => [bend.channel, bend]))
    )

    // 682 / 8192 of 24 semitones: the whole-step bend a tab export writes.
    expect(byChannel.get(0)!.semitones).toBeCloseTo(2, 2)
    expect(byChannel.get(1)!.semitones).toBeCloseTo(1.5, 6)
    expect(byChannel.get(2)).toEqual({ beat: 0.5, channel: 2, semitones: -2 })
    expect(file.warnings).toEqual([])
  })

  it('keeps what it can when a track is malformed, and says so', () => {
    // A delta with no event after it. Files from transcription tools are not
    // always tidy, and three minutes of music should not be lost to one byte.
    const broken = [...note(0, 60, 100, 480), ...varInt(240)]
    const file = readMidi(midiOf(480, [broken]))

    expect(file.tracks[0]!.notes).toHaveLength(1)
    expect(file.warnings).toHaveLength(1)
    expect(file.warnings[0]).toContain('stopped early')
  })

  it('reports the length of the longest track', () => {
    const file = readMidi(midiOf(480, [note(0, 60, 100, 480), note(480, 62, 100, 960)]))
    expect(file.lengthBeats).toBe(3)
  })
})

describe('how a part fits MP2K’s clock', () => {
  it('calls a file written in sixteenths exact', () => {
    // 480 ticks to the quarter divides into 24 exactly, which is why most files
    // convert without losing anything.
    const notes = [0, 0.25, 0.5, 0.75].map((beat) => ({
      key: 60,
      beat,
      beats: 0.25,
      velocity: 100
    }))
    const fit = timingFit(notes)

    expect(fit.exact).toBe(4)
    expect(fit.worstDriftTicks).toBe(0)
  })

  it('measures the drift of something played rather than written', () => {
    const notes = [{ key: 60, beat: 0.3123, beats: 0.25, velocity: 100 }]
    const fit = timingFit(notes)

    expect(fit.exact).toBe(0)
    expect(fit.worstDriftTicks).toBeGreaterThan(0.1)
  })

  it('counts notes too short for the engine to play', () => {
    // A 24-tick beat cannot express anything shorter than a 96th note.
    const notes = [{ key: 60, beat: 0, beats: 1 / 128, velocity: 100 }]
    expect(timingFit(notes).tooShort).toBe(1)
  })
})
