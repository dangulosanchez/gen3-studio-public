import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { readSongTimeline } from './song-timeline'
import { readSongAuditionBundle } from './song-bundle'
import type { SongDetailsDefinition } from './songs'

/**
 * What the score view is told about a song's parts.
 *
 * Two things here exist for the editor rather than for the drawing. A part with
 * no notes still has to be listed, because that is where the next one gets
 * written — a track that never appeared could never be written into. And the
 * command that chooses a part's instrument has to be findable, or the picker
 * has nothing to point at.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const MUSIC_SONG = 350

/** Stated outright, as the other cartridge tests do, rather than resolved. */
const DETAILS: SongDetailsDefinition = {
  tableOffset: 0x006b_49f0,
  slotCount: 610,
  symbols: []
}

describe.runIf(romPath)('a song timeline for editing', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(readFileSync(romPath!))
  })

  function timelineOf(songId: number): NonNullable<ReturnType<typeof readSongTimeline>> {
    const timeline = readSongTimeline(rom, DETAILS, songId)
    expect(timeline).not.toBeNull()
    return timeline!
  }

  it('lists one entry per track the header declares', () => {
    const timeline = timelineOf(MUSIC_SONG)
    const numbers = timeline.tracks.map((track) => track.track)

    // Contiguous from zero: a gap would mean a track went missing.
    expect(numbers).toEqual(numbers.map((_, index) => index))
    expect(numbers.length).toBeGreaterThan(1)
  })

  it('gives every track somewhere to write a note', () => {
    for (const track of timelineOf(MUSIC_SONG).tracks) {
      expect(track.blockOffset).toBeGreaterThan(0)
    }
  })

  it('finds the command that chooses each part’s instrument', () => {
    const timeline = timelineOf(MUSIC_SONG)
    const playing = timeline.tracks.filter((track) => track.noteCount > 0)

    expect(playing.length).toBeGreaterThan(0)
    for (const track of playing) {
      // Every part that plays something selects an instrument to play it with.
      expect(track.voiceSource).not.toBeNull()
      expect(track.voiceSource!.blockOffset).toBe(track.blockOffset)
    }
  })

  it('reads a part’s instrument from its command, not from its notes', () => {
    // Which is what makes an empty part usable: it has an instrument to change
    // before it has a single note to infer one from.
    const timeline = timelineOf(MUSIC_SONG)
    for (const track of timeline.tracks) {
      if (!track.voiceSource) continue
      expect(track.voice).not.toBeNull()
      // For a part that plays, the command agrees with what is heard.
      if (track.noteCount > 0) expect(track.voices).toContain(track.voice)
    }
  })

  it('resolves a part across the keyboard without scheduling fake notes', () => {
    const bundle = readSongAuditionBundle(rom, DETAILS, MUSIC_SONG, 0)

    expect(bundle).not.toBeNull()
    expect(bundle!.notes).toEqual([])
    expect(bundle!.auditionVoices!.length).toBeGreaterThan(0)
    expect(bundle!.auditionVoices!.every((voice) => voice.track === 0)).toBe(true)
    expect(bundle!.samples.length + bundle!.waveTables.length).toBeGreaterThan(0)
  })

  it('carries each note back to the command that produced it', () => {
    const timeline = timelineOf(MUSIC_SONG)
    for (const note of timeline.notes.slice(0, 50)) {
      expect(note.source.eventIndex).toBeGreaterThanOrEqual(0)
      expect(Number.isFinite(note.source.blockOffset)).toBe(true)
    }
  })
})
