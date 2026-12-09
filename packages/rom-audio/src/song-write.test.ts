import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { sequenceSong } from './sequencer'
import { emptyPart, songLayoutLength, songToParts, writeSongInto } from './song-write'
import { importedSongOfParts, type ImportedPart } from './song-import'

/**
 * Laying out a song, checked by reading it back through the sequencer.
 *
 * The sequencer is the thing that will actually play these bytes, and it knows
 * nothing about how they got there — so asking it what it hears is the only
 * assertion worth making. Every test here writes, sequences, and compares
 * against the notes that went in.
 */
const VOICEGROUP = (GBA_ROM_BASE + 0x100) >>> 0

function imageWith(
  parts: readonly ImportedPart[],
  loopTicks?: number
): { rom: RomImage; layout: ReturnType<typeof writeSongInto> } {
  const bytes = new Uint8Array(0x4000)
  const layout = writeSongInto(bytes, 0x800, parts, {
    voicegroup: VOICEGROUP,
    beatsPerMinute: 150,
    loopTicks
  })
  return { rom: RomImage.from(bytes), layout }
}

const bass: ImportedPart = {
  voice: 35,
  notes: [
    { key: 45, beat: 0, beats: 0.5, velocity: 100 },
    { key: 46, beat: 1, beats: 0.5, velocity: 90 },
    { key: 50, beat: 2, beats: 1, velocity: 110 }
  ]
}

describe('writing a song into an image', () => {
  it('is read back as the notes it was given', () => {
    const { rom, layout } = imageWith([bass])
    const song = sequenceSong(rom, layout.headerOffset)

    expect(
      song.notes.slice(0, 3).map((note) => ({
        tick: note.startTick,
        key: note.key,
        velocity: note.velocity,
        gate: note.gateTicks
      }))
    ).toEqual([
      { tick: 0, key: 45, velocity: 100, gate: 12 },
      { tick: 24, key: 46, velocity: 90, gate: 12 },
      { tick: 48, key: 50, velocity: 110, gate: 24 }
    ])
  })

  it('names the voicegroup and the tempo it was told', () => {
    const { rom, layout } = imageWith([bass])
    const song = sequenceSong(rom, layout.headerOffset)

    expect(song.header.voicegroup >>> 0).toBe(VOICEGROUP)
    expect(song.tempoChanges[0]!.beatsPerMinute).toBe(150)
    expect(song.notes[0]!.voice).toBe(35)
  })

  it('gives every part a track of its own', () => {
    const lead: ImportedPart = {
      voice: 5,
      notes: [{ key: 72, beat: 0, beats: 1, velocity: 80 }]
    }
    const { rom, layout } = imageWith([bass, lead])
    const song = sequenceSong(rom, layout.headerOffset)

    expect(song.header.trackCount).toBe(2)
    expect(layout.trackOffsets).toHaveLength(2)
    expect(song.notes.filter((note) => note.track === 1).map((note) => note.key)).toContain(72)
  })

  it('writes a chord as notes with no wait between them', () => {
    // Which is how the engine's own music does it, and the reason a track can
    // be polyphonic at all.
    const chord: ImportedPart = {
      voice: 1,
      notes: [
        { key: 60, beat: 0, beats: 1, velocity: 90 },
        { key: 64, beat: 0, beats: 1, velocity: 90 },
        { key: 67, beat: 0, beats: 1, velocity: 90 }
      ]
    }
    const { rom, layout } = imageWith([chord])
    const sounding = sequenceSong(rom, layout.headerOffset).notes.filter(
      (note) => note.startTick === 0
    )

    expect(sounding.map((note) => note.key).sort((a, b) => a - b)).toEqual([60, 64, 67])
  })

  it('loops back to the top when asked', () => {
    const { rom, layout } = imageWith([bass], 96)
    const song = sequenceSong(rom, layout.headerOffset)

    expect(song.loops).toBe(true)
    expect(song.canonicalTicks).toBe(96)
    // A loop means the riff comes round again rather than the track stopping.
    expect(song.notes.length).toBeGreaterThan(3)
  })

  it('ends rather than loops when no loop point is given', () => {
    const { rom, layout } = imageWith([bass])
    expect(sequenceSong(rom, layout.headerOffset).loops).toBe(false)
  })

  it('applies a part’s transposition', () => {
    const { rom, layout } = imageWith([{ ...bass, transpose: -12 }])
    expect(sequenceSong(rom, layout.headerOffset).notes[0]!.key).toBe(33)
  })

  it('writes timed MIDI volume and pan changes as MP2K automation', () => {
    const automated: ImportedPart = {
      ...bass,
      volume: 80,
      pan: -30,
      mixChanges: [
        { beat: 1, kind: 'volume', value: 55 },
        { beat: 2, kind: 'pan', value: 24 }
      ]
    }
    const { rom, layout } = imageWith([automated])
    const song = sequenceSong(rom, layout.headerOffset)

    expect(song.controlChanges.slice(0, 4)).toEqual([
      {
        track: 0,
        tick: 0,
        kind: 'volume',
        value: 80,
        source: { blockOffset: 2060, eventIndex: 3 }
      },
      { track: 0, tick: 0, kind: 'pan', value: -30, source: { blockOffset: 2060, eventIndex: 4 } },
      {
        track: 0,
        tick: 24,
        kind: 'volume',
        value: 55,
        source: { blockOffset: 2060, eventIndex: 7 }
      },
      { track: 0, tick: 48, kind: 'pan', value: 24, source: { blockOffset: 2060, eventIndex: 10 } }
    ])
  })

  it('writes pitch bends as BENDR and BEND, exactly as the audition plays them', () => {
    const bent: ImportedPart = {
      ...bass,
      bends: [
        { beat: 0.5, semitones: 0 },
        { beat: 0.75, semitones: 1 },
        { beat: 1, semitones: 2 },
        { beat: 1.25, semitones: 2 },
        { beat: 1.5, semitones: 0 }
      ]
    }
    const { rom, layout } = imageWith([bent])
    const written = sequenceSong(rom, layout.headerOffset).controlChanges.filter(
      (change) => change.kind === 'bend' || change.kind === 'bendRange'
    )
    const auditioned = importedSongOfParts([bent], { voicegroup: VOICEGROUP }).controlChanges

    // A whole-step bend needs BENDR 3 (2 semitones is past +63/64 of 2), then
    // 1 and 2 semitones land on 64+21 and 64+43; the repeated 2 is dropped.
    const shape = (
      changes: readonly (typeof written)[number][]
    ): { tick: number; kind: string; value: number }[] =>
      changes.map(({ tick, kind, value }) => ({ tick, kind, value }))
    expect(shape(written)).toEqual([
      { tick: 0, kind: 'bendRange', value: 3 },
      { tick: 12, kind: 'bend', value: 64 },
      { tick: 18, kind: 'bend', value: 85 },
      { tick: 24, kind: 'bend', value: 107 },
      { tick: 36, kind: 'bend', value: 64 }
    ])
    expect(shape(auditioned)).toEqual(shape(written))
  })

  it('writes no bend commands for a part that never bends', () => {
    const { rom, layout } = imageWith([{ ...bass, bends: [{ beat: 0, semitones: 0 }] }])
    const kinds = sequenceSong(rom, layout.headerOffset).controlChanges.map((change) => change.kind)
    expect(kinds).not.toContain('bend')
    expect(kinds).not.toContain('bendRange')
  })

  it('keeps pitch bends when a scratch score is rebuilt', () => {
    const bent: ImportedPart = {
      ...bass,
      bends: [
        { beat: 0.5, semitones: 0 },
        { beat: 0.75, semitones: 1 },
        { beat: 1, semitones: 2 },
        { beat: 1.5, semitones: 0 }
      ]
    }
    const bendsOf = (rom: RomImage, offset: number): unknown[] =>
      sequenceSong(rom, offset)
        .controlChanges.filter((change) => change.kind === 'bend' || change.kind === 'bendRange')
        .map(({ tick, kind, value }) => ({ tick, kind, value }))
    const first = imageWith([bent])
    const rebuilt = imageWith(songToParts(sequenceSong(first.rom, first.layout.headerOffset)))

    expect(bendsOf(rebuilt.rom, rebuilt.layout.headerOffset)).toEqual(
      bendsOf(first.rom, first.layout.headerOffset)
    )
    expect(bendsOf(rebuilt.rom, rebuilt.layout.headerOffset)).toHaveLength(5)
  })

  it('keeps MP2K-only commands byte for byte when a score is rebuilt', () => {
    // Vibrato, tuning, the channel claim and pseudo-echo have no MIDI form, and a
    // rebuild once dropped every one of them. Vanilla music uses only some of
    // these inside tracks, so all eight are exercised here.
    const native: ImportedPart = {
      ...bass,
      nativeControls: [
        { beat: 0, kind: 'priority', value: 5 },
        { beat: 0, kind: 'modulationType', value: 1 },
        { beat: 0, kind: 'lfoSpeed', value: 40 },
        { beat: 0, kind: 'lfoDelay', value: 6 },
        { beat: 0.5, kind: 'modulation', value: 20 },
        { beat: 1, kind: 'tune', value: 0x48 },
        { beat: 1, kind: 'echoVolume', value: 12 },
        { beat: 1, kind: 'echoLength', value: 3 },
        { beat: 2, kind: 'modulation', value: 0 }
      ]
    }
    const nativeOf = (rom: RomImage, offset: number): unknown[] =>
      sequenceSong(rom, offset)
        .controlChanges.filter((change) => !['volume', 'pan'].includes(change.kind))
        .map(({ tick, kind, value }) => ({ tick, kind, value }))
        .sort((a, b) => a.tick - b.tick || a.kind.localeCompare(b.kind))
    const first = imageWith([native])
    const written = nativeOf(first.rom, first.layout.headerOffset)
    expect(written).toHaveLength(9)
    expect(written).toContainEqual({ tick: 0, kind: 'priority', value: 5 })
    expect(written).toContainEqual({ tick: 24, kind: 'echoLength', value: 3 })

    const rebuilt = imageWith(songToParts(sequenceSong(first.rom, first.layout.headerOffset)))
    expect(nativeOf(rebuilt.rom, rebuilt.layout.headerOffset)).toEqual(written)
    // The audition plays the same commands the ROM will.
    const auditioned = importedSongOfParts([native], { voicegroup: VOICEGROUP })
      .controlChanges.filter((change) => !['volume', 'pan'].includes(change.kind))
      .map(({ tick, kind, value }) => ({ tick, kind, value }))
      .sort((a, b) => a.tick - b.tick || a.kind.localeCompare(b.kind))
    expect(auditioned).toEqual(written)
  })

  it('keeps mix automation when a scratch score is rebuilt', () => {
    const automated: ImportedPart = {
      ...bass,
      volume: 80,
      mixChanges: [{ beat: 1, kind: 'volume', value: 55 }]
    }
    const first = imageWith([automated])
    const before = sequenceSong(first.rom, first.layout.headerOffset)
    const rebuilt = imageWith(songToParts(before))
    const after = sequenceSong(rebuilt.rom, rebuilt.layout.headerOffset)

    expect(after.controlChanges.slice(0, 2)).toEqual(before.controlChanges.slice(0, 2))
  })

  it('keeps the selected instrument on a silent part when a scratch score is rebuilt', () => {
    const first = imageWith([{ voice: 73, notes: [], volume: 90, pan: 12 }])
    const before = sequenceSong(first.rom, first.layout.headerOffset)
    const rebuiltParts = songToParts(before, first.rom)
    const rebuilt = imageWith(rebuiltParts)

    expect(rebuiltParts[0]?.voice).toBe(73)
    expect(rebuiltParts[0]?.volume).toBe(90)
    expect(rebuiltParts[0]?.pan).toBe(12)
    expect(sequenceSong(rebuilt.rom, rebuilt.layout.headerOffset).header.trackCount).toBe(1)
  })

  it('gives a completely blank score a real looping canvas', () => {
    const { rom, layout } = imageWith([emptyPart(5), emptyPart(35), emptyPart(73)], 96)
    const score = sequenceSong(rom, layout.headerOffset)

    expect(score.header.trackCount).toBe(3)
    expect(score.notes).toEqual([])
    expect(score.canonicalTicks).toBe(96)
    expect(score.trackLoops).toHaveLength(3)
  })

  it('writes notes too long for one command as a tie and end-of-tie', () => {
    const bytes = new Uint8Array(0x4000)
    const layout = writeSongInto(
      bytes,
      0x800,
      [{ voice: 0, notes: [{ key: 60, beat: 0, beats: 20, velocity: 90 }] }],
      { voicegroup: VOICEGROUP }
    )
    expect(layout.shortenedNotes).toBe(0)
    const song = sequenceSong(RomImage.from(bytes), layout.headerOffset)
    expect(song.notes[0]).toMatchObject({ gateTicks: 480, tied: true })
  })

  it('predicts its own length before writing', () => {
    const parts = [bass, { voice: 5, notes: [{ key: 72, beat: 0, beats: 1, velocity: 80 }] }]
    const options = { voicegroup: VOICEGROUP, beatsPerMinute: 150, loopTicks: 96 }
    const bytes = new Uint8Array(0x4000)

    const predicted = songLayoutLength(parts, options)
    const actual = writeSongInto(bytes, 0x800, parts, options).length

    expect(predicted).toBe(actual)
  })
})
