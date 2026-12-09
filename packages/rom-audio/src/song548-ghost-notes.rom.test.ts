import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { MP2K_TICKS_PER_BEAT } from './sequencer'
import { renderSong } from './mixer'
import { readSong } from './song'
import { sequenceSong } from './sequencer'
import { encodeWavFromInt16 } from './wav'

/**
 * Hoennification: original drums restored (the sparse-accent experiment is
 * off the table — the user prefers the OG kit). Step 5a: ghost-note doubling
 * on the main melody (track 1), Lilycove's exact technique — every note
 * shadowed by a quiet echo of itself an eighth-beat later at a third the
 * velocity. Bass (step 2) and flat tempo stay as approved; nothing else
 * touched, so this isolates ghost-note doubling as its own single variable.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const SONG_TABLE_OFFSET = 0x006b_49f0
const BASS_TRACK = 0
const BASS_VOICE = 35
const MAXIMUM_BASS_GATE = 8
const MELODY_TRACK = 1
/** Lilycove's own ratio: an eighth-beat later, a third the velocity. */
const GHOST_DELAY_TICKS = MP2K_TICKS_PER_BEAT / 8
const GHOST_VELOCITY_RATIO = 1 / 3

describe.skipIf(!romPath || !process.env['GEN3_SONG548_GHOST_OUT'])('song 548 ghost notes', () => {
  it('renders before/after', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, 548)
    expect(summary.headerOffset).not.toBeNull()
    const song = sequenceSong(rom, summary.headerOffset!)
    const loopTicks = song.canonicalTicks ?? song.lengthTicks
    const seconds = loopTicks / MP2K_TICKS_PER_BEAT / (120 / 60) + 1

    // Original drums (tracks 6/7/8) stay in — only the bass gets its step-2 treatment.
    const baseNotes = song.notes
      .filter((n) => n.startTick < loopTicks)
      .map((n) =>
        n.track === BASS_TRACK
          ? { ...n, voice: BASS_VOICE, gateTicks: Math.min(n.gateTicks, MAXIMUM_BASS_GATE) }
          : n
      )

    const before = { ...song, notes: baseNotes }
    const beforeRendered = renderSong(rom, before, {
      maximumSeconds: seconds,
      interpolation: 'linear',
      loop: true
    })
    writeFileSync(
      process.env['GEN3_SONG548_GHOST_OUT']! + '-before.wav',
      encodeWavFromInt16(beforeRendered.samples, {
        sampleRate: beforeRendered.sampleRate,
        channels: beforeRendered.channels
      })
    )

    const melody = baseNotes.filter((n) => n.track === MELODY_TRACK)
    const ghosts = melody.map((n) => ({
      ...n,
      startTick: n.startTick + GHOST_DELAY_TICKS,
      gateTicks: Math.max(1, n.gateTicks - GHOST_DELAY_TICKS),
      velocity: Math.max(1, Math.round(n.velocity * GHOST_VELOCITY_RATIO))
    }))
    const withGhosts = { ...song, notes: [...baseNotes, ...ghosts] }
    const afterRendered = renderSong(rom, withGhosts, {
      maximumSeconds: seconds,
      interpolation: 'linear',
      loop: true
    })
    writeFileSync(
      process.env['GEN3_SONG548_GHOST_OUT']! + '-after.wav',
      encodeWavFromInt16(afterRendered.samples, {
        sampleRate: afterRendered.sampleRate,
        channels: afterRendered.channels
      })
    )

    console.log(`before: dropped=${beforeRendered.notesDropped} stolen=${beforeRendered.notesStolen}`)
    console.log(`after:  dropped=${afterRendered.notesDropped} stolen=${afterRendered.notesStolen}`)
    expect(afterRendered.notesDropped).toBe(0)
  })
})
