import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { MP2K_TICKS_PER_BEAT } from './sequencer'
import { renderSong } from './mixer'
import { readSong } from './song'
import { sequenceSong } from './sequencer'
import { encodeWavFromInt16 } from './wav'

/**
 * Hoennification, revised step 3: instead of removing percussion outright,
 * replace the FRLG kit's busy pattern with sparse phrase-boundary accents —
 * Rustboro's light touch, not Lilycove's total absence (which depended on
 * rubato, now off the table). Uses only keys the original kit pattern
 * actually plays (C2, F2 — verified from the transcript, not guessed), at
 * the same phrase-arrival points the rubato work already found. Flat tempo,
 * step 2's bass, melody untouched.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const SONG_TABLE_OFFSET = 0x006b_49f0
const BASS_TRACK = 0
const BASS_VOICE = 35
const MAXIMUM_BASS_GATE = 8
const OLD_PERCUSSION_TRACKS = new Set([6, 7, 8])
// Verified against the transcript's own pitch-class counts (C2 93x, F2 9x) —
// not derived, since an unverified key on a percussion voice can silently
// resolve to an unmapped placeholder (see the trainer-theme crash-key bug).
const KICK = 36 // C2
const ACCENT = 41 // F2

/** beat, key, velocity — phrase starts get the kick, arrivals get the accent. */
const HITS: readonly [number, number, number][] = [
  [0, KICK, 76],
  [16.5, ACCENT, 88],
  [19, KICK, 74],
  [32.5, ACCENT, 88],
  [36, KICK, 74],
  [48.5, ACCENT, 96],
  [52.5, KICK, 78],
  [64.5, ACCENT, 90],
  [69, KICK, 74],
  [85, ACCENT, 94],
  [96.5, KICK, 78],
  [100.5, ACCENT, 92]
]

describe.skipIf(!romPath || !process.env['GEN3_SONG548_LIGHTPERC_OUT'])('song 548 light percussion', () => {
  it('renders before/after', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, 548)
    expect(summary.headerOffset).not.toBeNull()
    const song = sequenceSong(rom, summary.headerOffset!)
    const loopTicks = song.canonicalTicks ?? song.lengthTicks
    const seconds = loopTicks / MP2K_TICKS_PER_BEAT / (120 / 60) + 1

    const baseNotes = song.notes
      .filter((n) => n.startTick < loopTicks)
      .filter((n) => !OLD_PERCUSSION_TRACKS.has(n.track))
      .map((n) =>
        n.track === BASS_TRACK
          ? { ...n, voice: BASS_VOICE, gateTicks: Math.min(n.gateTicks, MAXIMUM_BASS_GATE) }
          : n
      )

    const noPercussion = { ...song, notes: baseNotes }
    const before = renderSong(rom, noPercussion, {
      maximumSeconds: seconds,
      interpolation: 'linear',
      loop: true
    })
    writeFileSync(
      process.env['GEN3_SONG548_LIGHTPERC_OUT']! + '-before.wav',
      encodeWavFromInt16(before.samples, { sampleRate: before.sampleRate, channels: before.channels })
    )

    const drumTrack = 6
    const accentNotes = HITS.map(([beat, key, velocity]) => ({
      track: drumTrack,
      startTick: Math.round(beat * MP2K_TICKS_PER_BEAT),
      gateTicks: 6,
      key,
      velocity,
      voice: 0,
      trackVolume: 127,
      pan: 0,
      tied: false,
      source: baseNotes[0].source
    }))
    const lightPercussion = { ...song, notes: [...baseNotes, ...accentNotes] }
    const after = renderSong(rom, lightPercussion, {
      maximumSeconds: seconds,
      interpolation: 'linear',
      loop: true
    })
    writeFileSync(
      process.env['GEN3_SONG548_LIGHTPERC_OUT']! + '-after.wav',
      encodeWavFromInt16(after.samples, { sampleRate: after.sampleRate, channels: after.channels })
    )

    console.log(`before: dropped=${before.notesDropped}`)
    console.log(`after:  dropped=${after.notesDropped}`)
    expect(after.notesDropped).toBe(0)
  })
})
