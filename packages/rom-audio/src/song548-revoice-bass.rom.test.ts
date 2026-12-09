import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { MP2K_TICKS_PER_BEAT } from './sequencer'
import { renderSong } from './mixer'
import { readSong } from './song'
import { sequenceSong } from './sequencer'
import { encodeWavFromInt16 } from './wav'

/**
 * Hoennification step 2: re-voice Azalea Town's bass (track 0) from the bare
 * square it currently uses onto the fretless bass already sitting unused in
 * this song's own voicegroup (voice 35), with the short/detached articulation
 * the real (corrected) Route 104 bass actually has. Every other track is left
 * untouched — a genuine single-variable A/B.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const SONG_TABLE_OFFSET = 0x006b_49f0
const BASS_TRACK = 0
const BASS_VOICE = 35
/** Route 104's real (corrected) bass gate is ~8 ticks — about a third of a beat. */
const MAXIMUM_GATE = 8

describe.skipIf(!romPath || !process.env['GEN3_SONG548_BASS_OUT'])('song 548 bass re-voice', () => {
  it('renders before/after', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, 548)
    expect(summary.headerOffset).not.toBeNull()
    const song = sequenceSong(rom, summary.headerOffset!)
    const loopTicks = song.canonicalTicks ?? song.lengthTicks

    const oneLoop = { ...song, notes: song.notes.filter((n) => n.startTick < loopTicks) }

    const before = renderSong(rom, oneLoop, {
      maximumSeconds: loopTicks / MP2K_TICKS_PER_BEAT / (120 / 60) + 1,
      interpolation: 'linear',
      loop: true
    })
    writeFileSync(
      process.env['GEN3_SONG548_BASS_OUT']! + '-before.wav',
      encodeWavFromInt16(before.samples, { sampleRate: before.sampleRate, channels: before.channels })
    )

    const revoiced = {
      ...oneLoop,
      notes: oneLoop.notes.map((n) =>
        n.track === BASS_TRACK
          ? { ...n, voice: BASS_VOICE, gateTicks: Math.min(n.gateTicks, MAXIMUM_GATE) }
          : n
      )
    }
    const after = renderSong(rom, revoiced, {
      maximumSeconds: loopTicks / MP2K_TICKS_PER_BEAT / (120 / 60) + 1,
      interpolation: 'linear',
      loop: true
    })
    writeFileSync(
      process.env['GEN3_SONG548_BASS_OUT']! + '-after.wav',
      encodeWavFromInt16(after.samples, { sampleRate: after.sampleRate, channels: after.channels })
    )

    console.log(`before: dropped=${before.notesDropped} stolen=${before.notesStolen}`)
    console.log(`after:  dropped=${after.notesDropped} stolen=${after.notesStolen}`)
    expect(after.notesDropped).toBe(0)
  })
})
