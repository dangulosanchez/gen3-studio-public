import { describe, expect, it } from 'vitest'
import { MP2K_TICKS_PER_BEAT } from './sequencer'
import { GBA_ROM_BASE } from '@gen3/rom-core'
import {
  cleanImportedPart,
  importedSong,
  importedSongOfParts,
  quantiseImportedNotes,
  type ImportedNote
} from './song-import'

const note = (key: number, beat: number, beats = 0.5, velocity = 100): ImportedNote => ({
  key,
  beat,
  beats,
  velocity
})

describe('cleanImportedPart', () => {
  it('can quantise a chord without making the part monophonic', () => {
    const notes = quantiseImportedNotes([note(60, 0.11), note(64, 0.12)], 0.25)

    expect(notes.map((entry) => entry.beat)).toEqual([0, 0])
    expect(notes).toHaveLength(2)
  })

  it('drops the upper note of a simultaneous octave pair', () => {
    // What an audio transcriber produces when it hears a harmonic as a note.
    const report = cleanImportedPart([note(34, 0), note(46, 0)])

    expect(report.droppedAsHarmonic).toBe(1)
    expect(report.notes.map((kept) => kept.key)).toEqual([34])
  })

  it('keeps an octave pair that is far enough apart to be played', () => {
    const report = cleanImportedPart([note(34, 0), note(46, 2)])

    expect(report.droppedAsHarmonic).toBe(0)
    expect(report.notes).toHaveLength(2)
  })

  it('removes pitches outside the declared scale', () => {
    // A Bb C D F G: E is not in the piece, so an E is a detection error.
    const report = cleanImportedPart([note(33, 0), note(28, 1)], {
      pitchClasses: [9, 10, 0, 2, 5, 7]
    })

    expect(report.droppedOutOfScale).toBe(1)
    expect(report.notes.map((kept) => kept.key)).toEqual([33])
  })

  it('removes notes outside the part’s range', () => {
    const report = cleanImportedPart([note(33, 0), note(65, 1)], {
      lowestKey: 33,
      highestKey: 50
    })

    expect(report.droppedOutOfRange).toBe(1)
    expect(report.notes.map((kept) => kept.key)).toEqual([33])
  })

  it('shortens a note that runs into the next one', () => {
    const report = cleanImportedPart([note(33, 0, 2), note(34, 0.5)])

    expect(report.shortenedForOverlap).toBe(1)
    expect(report.notes[0].beats).toBe(0.5)
    expect(report.notes[0].beat + report.notes[0].beats).toBe(report.notes[1].beat)
  })

  it('leaves no overlap after quantising pushes notes together', () => {
    // Quantising is itself capable of creating an overlap, so monophony has to
    // be enforced after it rather than before.
    const report = cleanImportedPart([note(33, 0.05, 0.4), note(34, 0.3, 0.4)], {
      quantiseBeats: 0.25
    })

    for (let index = 1; index < report.notes.length; index += 1) {
      const previous = report.notes[index - 1]
      expect(previous.beat + previous.beats).toBeLessThanOrEqual(report.notes[index].beat)
    }
  })

  it('keeps only what starts before the window ends', () => {
    const report = cleanImportedPart([note(33, 0), note(34, 31.5), note(36, 40)], {
      untilBeat: 32
    })

    expect(report.kept).toBe(2)
  })
})

describe('importedSong', () => {
  const song = importedSong([note(33, 0, 1), note(34, 1, 1)], {
    voicegroup: 0x0868_0ab0,
    voice: 38,
    beatsPerMinute: 140
  })

  it('places notes on the engine’s tick grid', () => {
    expect(song.notes.map((scheduled) => scheduled.startTick)).toEqual([0, MP2K_TICKS_PER_BEAT])
    expect(song.notes.every((scheduled) => scheduled.gateTicks === MP2K_TICKS_PER_BEAT)).toBe(true)
  })

  it('loops over the material rather than the trailing silence', () => {
    expect(song.canonicalTicks).toBe(2 * MP2K_TICKS_PER_BEAT)
    expect(song.lengthTicks).toBeGreaterThan(song.canonicalTicks!)
  })

  it('honours an explicit loop length', () => {
    const looped = importedSong([note(33, 0, 1), note(34, 1, 1)], {
      voicegroup: 0x0868_0ab0,
      voice: 38,
      loopBeats: 1
    })

    expect(looped.canonicalTicks).toBe(MP2K_TICKS_PER_BEAT)
  })

  it('carries the tempo and voicegroup through to the header', () => {
    expect(song.tempoChanges).toEqual([{ tick: 0, beatsPerMinute: 140 }])
    expect(song.header.voicegroup).toBe(0x0868_0ab0)
    expect(song.header.trackCount).toBe(1)
  })
})

/**
 * Several imported parts as one song.
 *
 * A real piece is eight or ten parts, and hearing them one at a time says
 * nothing about whether they work together. What matters here is that each part
 * becomes its own track — because that is what decides which hardware channel
 * plays it, and therefore what the engine can and cannot sound at once.
 */
describe('importing several parts at once', () => {
  const bass: ImportedNote[] = [
    { key: 45, beat: 0, beats: 0.5, velocity: 100 },
    { key: 46, beat: 1, beats: 0.5, velocity: 100 }
  ]
  const lead: ImportedNote[] = [
    { key: 72, beat: 0, beats: 1, velocity: 90 },
    { key: 74, beat: 2, beats: 1, velocity: 90 }
  ]

  it('gives every part a track of its own', () => {
    const song = importedSongOfParts(
      [
        { notes: bass, voice: 35 },
        { notes: lead, voice: 5 }
      ],
      { voicegroup: GBA_ROM_BASE, beatsPerMinute: 100 }
    )

    expect(song.trackCount).toBe(2)
    expect(song.header.tracks).toHaveLength(2)
    expect(new Set(song.notes.map((note) => note.track))).toEqual(new Set([0, 1]))
    expect(song.notes.filter((note) => note.track === 0).every((note) => note.voice === 35)).toBe(
      true
    )
  })

  it('converts beats to the engine’s 24-tick clock', () => {
    const song = importedSongOfParts([{ notes: bass, voice: 0 }], { voicegroup: GBA_ROM_BASE })

    expect(song.notes[0]!.startTick).toBe(0)
    expect(song.notes[1]!.startTick).toBe(24)
    expect(song.notes[0]!.gateTicks).toBe(12)
  })

  it('shifts a part by whole octaves without touching the others', () => {
    const song = importedSongOfParts(
      [
        { notes: bass, voice: 0, transpose: -12 },
        { notes: lead, voice: 1 }
      ],
      { voicegroup: GBA_ROM_BASE }
    )

    expect(song.notes.filter((note) => note.track === 0).map((note) => note.key)).toEqual([33, 34])
    expect(song.notes.filter((note) => note.track === 1).map((note) => note.key)).toEqual([72, 74])
  })

  it('keeps notes in time order across parts', () => {
    // The bundler and the synth both walk notes forwards; a part appended out
    // of order would be heard late or not at all.
    const song = importedSongOfParts(
      [
        { notes: lead, voice: 0 },
        { notes: bass, voice: 1 }
      ],
      { voicegroup: GBA_ROM_BASE }
    )
    const ticks = song.notes.map((note) => note.startTick)

    expect([...ticks].sort((left, right) => left - right)).toEqual(ticks)
  })

  it('loops over the whole piece unless told otherwise', () => {
    const song = importedSongOfParts([{ notes: lead, voice: 0 }], {
      voicegroup: GBA_ROM_BASE,
      loopBeats: 4
    })

    expect(song.loops).toBe(true)
    expect(song.canonicalTicks).toBe(96)
    expect(song.trackLoops).toEqual([{ track: 0, atTick: 96, toTick: 0 }])
  })

  it('represents a zero loop length as a one-shot preview', () => {
    const song = importedSongOfParts([{ notes: lead, voice: 0 }], {
      voicegroup: GBA_ROM_BASE,
      loopBeats: 0
    })

    expect(song.loops).toBe(false)
    expect(song.canonicalTicks).toBeNull()
    expect(song.trackLoops).toEqual([])
  })

  it('carries per-part volume and pan onto every note', () => {
    const song = importedSongOfParts([{ notes: bass, voice: 0, volume: 80, pan: -30 }], {
      voicegroup: GBA_ROM_BASE
    })

    expect(song.notes.every((note) => note.trackVolume === 80 && note.pan === -30)).toBe(true)
  })

  it('keeps timed MIDI mix changes in the engine preview', () => {
    const song = importedSongOfParts(
      [
        {
          notes: bass,
          voice: 0,
          volume: 80,
          pan: -30,
          mixChanges: [
            { beat: 1, kind: 'volume', value: 55 },
            { beat: 2, kind: 'pan', value: 24 }
          ]
        }
      ],
      { voicegroup: GBA_ROM_BASE }
    )

    expect(song.controlChanges).toEqual([
      { track: 0, tick: 0, kind: 'volume', value: 80 },
      { track: 0, tick: 0, kind: 'pan', value: -30 },
      { track: 0, tick: MP2K_TICKS_PER_BEAT, kind: 'volume', value: 55 },
      { track: 0, tick: MP2K_TICKS_PER_BEAT * 2, kind: 'pan', value: 24 }
    ])
  })
})
