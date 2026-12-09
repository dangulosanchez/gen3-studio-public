import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { MP2K_TICKS_PER_BEAT } from './sequencer'
import { renderSong } from './mixer'
import { readSong } from './song'
import { sequenceSong } from './sequencer'
import { encodeWavFromInt16 } from './wav'

/**
 * Hoennification step 4: continuous tempo rubato, per Lilycove's idiom (14
 * changes across 84 beats there — roughly one every 6 beats). Built on step
 * 2's bass and step 3's percussion removal; only the tempo curve is new.
 *
 * The curve isn't arbitrary wobble — it eases into the melody's real phrase
 * arrivals (long held notes at beats 16.5/32.5/48.5/64.5, a climax near 85,
 * then a settling ritardando before the loop) and pushes forward out of them,
 * the way real rubato tracks phrase shape rather than jittering randomly.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const SONG_TABLE_OFFSET = 0x006b_49f0
const BASS_TRACK = 0
const BASS_VOICE = 35
const MAXIMUM_BASS_GATE = 8
const PERCUSSION_TRACKS = new Set([6, 7, 8])

/** beat -> BPM; ~15 events across the 104.5-beat loop, phrase-shaped. */
const RUBATO_BEATS: readonly [number, number][] = [
  [0, 120],
  [12, 116],
  [16.5, 108],
  [19, 124],
  [27, 118],
  [32.5, 108],
  [36, 124],
  [43, 116],
  [48.5, 106],
  [52.5, 126],
  [60, 116],
  [64.5, 108],
  [69, 122],
  [82, 124],
  [85, 110],
  [87.5, 118],
  [96.5, 108],
  [100.5, 98],
  [104.5, 120]
]

describe.skipIf(!romPath || !process.env['GEN3_SONG548_RUBATO_OUT'])('song 548 rubato', () => {
  it('renders before/after', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, 548)
    expect(summary.headerOffset).not.toBeNull()
    const song = sequenceSong(rom, summary.headerOffset!)
    const loopTicks = song.canonicalTicks ?? song.lengthTicks
    const seconds = loopTicks / MP2K_TICKS_PER_BEAT / (120 / 60) + 2

    const baseNotes = song.notes
      .filter((n) => n.startTick < loopTicks)
      .filter((n) => !PERCUSSION_TRACKS.has(n.track))
      .map((n) =>
        n.track === BASS_TRACK
          ? { ...n, voice: BASS_VOICE, gateTicks: Math.min(n.gateTicks, MAXIMUM_BASS_GATE) }
          : n
      )

    const flat = { ...song, notes: baseNotes }
    const before = renderSong(rom, flat, { maximumSeconds: seconds, interpolation: 'linear', loop: true })
    writeFileSync(
      process.env['GEN3_SONG548_RUBATO_OUT']! + '-before.wav',
      encodeWavFromInt16(before.samples, { sampleRate: before.sampleRate, channels: before.channels })
    )

    const rubato = {
      ...song,
      notes: baseNotes,
      tempoChanges: RUBATO_BEATS.map(([beat, bpm]) => ({
        tick: Math.round(beat * MP2K_TICKS_PER_BEAT),
        beatsPerMinute: bpm
      }))
    }
    const after = renderSong(rom, rubato, { maximumSeconds: seconds, interpolation: 'linear', loop: true })
    writeFileSync(
      process.env['GEN3_SONG548_RUBATO_OUT']! + '-after.wav',
      encodeWavFromInt16(after.samples, { sampleRate: after.sampleRate, channels: after.channels })
    )

    console.log(`before: ${before.durationSeconds.toFixed(1)}s dropped=${before.notesDropped}`)
    console.log(`after:  ${after.durationSeconds.toFixed(1)}s dropped=${after.notesDropped}`)
    expect(after.notesDropped).toBe(0)
  })
})
