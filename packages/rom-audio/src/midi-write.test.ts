import { describe, expect, it } from 'vitest'
import { midiTrackMix, readMidi } from './midi'
import { midiExportLimitations, songToMidi, writeMidi } from './midi-write'
import { importedSongOfParts } from './song-import'
import { GBA_ROM_BASE } from '@gen3/rom-core'

/**
 * Writing MIDI, checked by reading it back.
 *
 * The reader is independent of the writer and already tested against real
 * files, so a round trip through it is a genuine check rather than two halves
 * of the same mistake agreeing with each other.
 */
describe('writing a MIDI file', () => {
  it('round-trips a note through the reader', () => {
    const bytes = writeMidi({
      beatsPerMinute: 100,
      tracks: [
        { name: 'Bass', channel: 0, notes: [{ key: 46, beat: 0, beats: 0.5, velocity: 80 }] }
      ]
    })
    const file = readMidi(bytes)

    expect(file.format).toBe(1)
    expect(file.ticksPerBeat).toBe(480)
    expect(file.tempoChanges[0]!.beatsPerMinute).toBeCloseTo(100, 3)
    // Track 0 is the conductor, so the music starts at track 1.
    expect(file.tracks[1]!.name).toBe('Bass')
    expect(file.tracks[1]!.notes).toEqual([
      { key: 46, beat: 0, beats: 0.5, velocity: 80, channel: 0 }
    ])
  })

  it('retains overlapping repeated drum hits on the same MIDI channel', () => {
    const notes = [
      { key: 38, beat: 0, beats: 0.25, velocity: 100 },
      { key: 38, beat: 0.125, beats: 0.25, velocity: 70 }
    ]
    const file = readMidi(
      writeMidi({ beatsPerMinute: 120, tracks: [{ name: 'Snare', channel: 9, notes }] })
    )
    expect(file.tracks[1].notes).toEqual(notes.map((n) => ({ ...n, channel: 9 })))
  })
  it('keeps several parts apart', () => {
    const bytes = writeMidi({
      beatsPerMinute: 120,
      tracks: [
        { name: 'Bass', channel: 0, notes: [{ key: 40, beat: 0, beats: 1, velocity: 90 }] },
        { name: 'Lead', channel: 1, notes: [{ key: 72, beat: 1, beats: 1, velocity: 70 }] }
      ]
    })
    const file = readMidi(bytes)

    expect(file.tracks).toHaveLength(3)
    expect(file.tracks[1]!.notes[0]!.key).toBe(40)
    expect(file.tracks[2]!.notes[0]!.key).toBe(72)
    expect(file.tracks[2]!.notes[0]!.channel).toBe(1)
  })

  it('lets a repeated key retrigger rather than swallowing itself', () => {
    // Two notes of the same pitch, back to back. If the second note-on were
    // written before the first note-off, a reader would pair them wrongly and
    // one note would vanish.
    const bytes = writeMidi({
      beatsPerMinute: 120,
      tracks: [
        {
          name: 'Repeat',
          channel: 0,
          notes: [
            { key: 60, beat: 0, beats: 1, velocity: 100 },
            { key: 60, beat: 1, beats: 1, velocity: 100 }
          ]
        }
      ]
    })
    const notes = readMidi(bytes).tracks[1]!.notes

    expect(notes).toHaveLength(2)
    expect(notes.map((note) => note.beat)).toEqual([0, 1])
  })

  it('writes the metre it was given', () => {
    const file = readMidi(writeMidi({ beatsPerMinute: 90, beatsPerBar: 3, tracks: [] }))
    expect(file.beatsPerBar).toBe(3)
  })

  it('round-trips programs, mix automation, and the complete tempo map', () => {
    const file = readMidi(
      writeMidi({
        beatsPerMinute: 100,
        tempoChanges: [
          { beat: 0, beatsPerMinute: 100 },
          { beat: 2, beatsPerMinute: 80 }
        ],
        tracks: [
          {
            name: 'Changing part',
            channel: 0,
            notes: [{ key: 60, beat: 0, beats: 4, velocity: 90 }],
            program: 33,
            volume: 80,
            pan: -20,
            programChanges: [{ beat: 1, program: 87 }],
            mixChanges: [
              { beat: 1, kind: 'volume', value: 60 },
              { beat: 2, kind: 'pan', value: 24 }
            ]
          }
        ]
      })
    )
    const track = file.tracks[1]!

    expect(file.tempoChanges.map((change) => change.beat)).toEqual([0, 2])
    expect(file.tempoChanges[0]!.beatsPerMinute).toBeCloseTo(100, 3)
    expect(file.tempoChanges[1]!.beatsPerMinute).toBeCloseTo(80, 3)
    expect(track.programs).toEqual([33, 87])
    expect(track.programChanges).toEqual([
      { beat: 0, channel: 0, program: 33 },
      { beat: 1, channel: 0, program: 87 }
    ])
    expect(midiTrackMix(track)).toEqual({
      volume: 80,
      pan: -20,
      changes: [
        { beat: 1, kind: 'volume', value: 60 },
        { beat: 2, kind: 'pan', value: 24 }
      ]
    })
  })

  it('gives a note that would round away at least one tick', () => {
    const bytes = writeMidi({
      beatsPerMinute: 120,
      tracks: [{ name: 'Tiny', channel: 0, notes: [{ key: 60, beat: 0, beats: 0, velocity: 90 }] }]
    })
    expect(readMidi(bytes).tracks[1]!.notes[0]!.beats).toBeGreaterThan(0)
  })

  it('survives a file with no notes at all', () => {
    const file = readMidi(writeMidi({ beatsPerMinute: 120, tracks: [] }))
    expect(file.tracks).toHaveLength(1)
    expect(file.lengthBeats).toBe(0)
  })
})

describe('exporting one of the engine’s songs', () => {
  const song = importedSongOfParts(
    [
      {
        notes: [
          { key: 45, beat: 0, beats: 0.5, velocity: 100 },
          { key: 50, beat: 1, beats: 0.5, velocity: 100 }
        ],
        voice: 35,
        volume: 80,
        pan: -20,
        mixChanges: [{ beat: 1, kind: 'pan' as const, value: 24 }]
      },
      { notes: [{ key: 72, beat: 0, beats: 2, velocity: 80 }], voice: 5, volume: 100 }
    ],
    { voicegroup: GBA_ROM_BASE, beatsPerMinute: 150 }
  )

  it('gives every part its own MIDI track', () => {
    const file = readMidi(songToMidi(song, 'Test'))

    // The conductor plus one per part.
    expect(file.tracks).toHaveLength(3)
    expect(file.tracks[1]!.notes.map((note) => note.key)).toEqual([45, 50])
    expect(file.tracks[2]!.notes.map((note) => note.key)).toEqual([72])
  })

  it('converts the engine’s 24-tick beat without losing anything', () => {
    const file = readMidi(songToMidi(song))
    const notes = file.tracks[1]!.notes

    expect(notes[0]).toMatchObject({ beat: 0, beats: 0.5 })
    expect(notes[1]).toMatchObject({ beat: 1, beats: 0.5 })
    expect(file.tempoChanges[0]!.beatsPerMinute).toBeCloseTo(150, 3)
  })

  it('exports the ROM voices and mix as ordinary MIDI state', () => {
    const file = readMidi(songToMidi(song))

    expect(file.tracks[1]!.programs).toEqual([35])
    expect(file.tracks[2]!.programs).toEqual([5])
    expect(midiTrackMix(file.tracks[1]!)).toEqual({
      volume: 80,
      pan: -20,
      changes: [{ beat: 1, kind: 'pan', value: 24 }]
    })
    expect(midiTrackMix(file.tracks[2]!)).toMatchObject({ volume: 100, pan: 0 })
  })

  it('keeps later MP2K voice and tempo changes in source order', () => {
    const changing = {
      ...song,
      notes: song.notes.map((note) =>
        note.track === 0 && note.startTick === 24 ? { ...note, voice: 87 } : note
      ),
      tempoChanges: [
        { tick: 0, beatsPerMinute: 150 },
        { tick: 24, beatsPerMinute: 120 }
      ]
    }
    const file = readMidi(songToMidi(changing))

    expect(file.tracks[1]!.programs).toEqual([35, 87])
    expect(file.tempoChanges[0]!.beatsPerMinute).toBeCloseTo(150, 3)
    expect(file.tempoChanges[1]!.beatsPerMinute).toBeCloseTo(120, 3)
  })

  it('keeps ordinary parts off the drum channel', () => {
    // Channel 9 makes every note a percussion hit in a General MIDI player, so
    // a tenth part has to skip over it rather than land on it.
    const many = importedSongOfParts(
      Array.from({ length: 12 }, (_, track) => ({
        notes: [{ key: 60 + track, beat: 0, beats: 1, velocity: 90 }],
        voice: track
      })),
      { voicegroup: GBA_ROM_BASE }
    )
    const channels = readMidi(songToMidi(many))
      .tracks.slice(1)
      .map((track) => track.channels[0])

    expect(channels).not.toContain(9)
    expect(new Set(channels).size).toBe(12)
  })

  it('refuses to hide channel-wide state sharing in a sixteenth melodic part', () => {
    const sixteen = importedSongOfParts(
      Array.from({ length: 16 }, (_, track) => ({
        notes: [{ key: 48 + track, beat: 0, beats: 1, velocity: 90 }],
        voice: track
      })),
      { voicegroup: GBA_ROM_BASE }
    )

    expect(() => songToMidi(sixteen)).toThrow(/at most 15 distinct non-drum parts/)
  })
})

it('reports actual expression and loop losses on general MIDI export', () => {
  const messages = midiExportLimitations({
    loops: true,
    controlChanges: [
      { track: 0, tick: 0, kind: 'volume', value: 100 },
      { track: 0, tick: 12, kind: 'bend', value: 72 },
      { track: 0, tick: 24, kind: 'modulation', value: 20 }
    ]
  }).join(' ')
  expect(messages).toContain('loop markers are not included')
  expect(messages).toContain('Native controller data not exported: modulation.')
  expect(messages).not.toContain('bend')
  expect(messages).not.toContain('not exported: volume')
})

it('exports pitch bends that read back at the same pitch, on the range the song stated', () => {
  const bends = [
    { beat: 0, semitones: 0 },
    { beat: 0.5, semitones: 3 },
    { beat: 1, semitones: 7.5 },
    { beat: 1.5, semitones: -12 },
    { beat: 2, semitones: 0 }
  ]
  const song = importedSongOfParts(
    [{ notes: [{ key: 60, beat: 0, beats: 2.5, velocity: 100 }], voice: 5, bends, bendRange: 12 }],
    { voicegroup: GBA_ROM_BASE, beatsPerMinute: 120 }
  )
  const bytes = songToMidi(song, 'Bent')
  const track = readMidi(bytes).tracks.find((candidate) => candidate.pitchBends.length > 0)!

  expect(track.pitchBends.map(({ beat, semitones }) => ({ beat, semitones }))).toEqual(bends)
  // Stated for mid2agb as well as by RPN: controller 20 is how it reads BENDR.
  const declares = (controller: number, value: number): boolean =>
    bytes.some(
      (byte, at) =>
        (byte & 0xf0) === 0xb0 && bytes[at + 1] === controller && bytes[at + 2] === value
    )
  expect(declares(20, 12)).toBe(true)
  expect(declares(6, 12)).toBe(true)
})
