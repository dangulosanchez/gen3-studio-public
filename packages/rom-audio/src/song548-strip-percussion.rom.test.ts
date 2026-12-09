import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { MP2K_TICKS_PER_BEAT } from './sequencer'
import { renderSong } from './mixer'
import { readSong } from './song'
import { sequenceSong } from './sequencer'
import { encodeWavFromInt16 } from './wav'

/**
 * Hoennification step 3: drop the percussion entirely (FRLG kit + both noise
 * tracks), per Lilycove's idiom — a gentle town theme with no percussion of
 * any kind. Built on step 2's approved bass re-voice, so this is the only new
 * variable versus what was already heard and liked.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const SONG_TABLE_OFFSET = 0x006b_49f0
const BASS_TRACK = 0
const BASS_VOICE = 35
const MAXIMUM_BASS_GATE = 8
const PERCUSSION_TRACKS = new Set([6, 7, 8])

describe.skipIf(!romPath || !process.env['GEN3_SONG548_PERC_OUT'])('song 548 strip percussion', () => {
  it('renders before/after', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, 548)
    expect(summary.headerOffset).not.toBeNull()
    const song = sequenceSong(rom, summary.headerOffset!)
    const loopTicks = song.canonicalTicks ?? song.lengthTicks
    const seconds = loopTicks / MP2K_TICKS_PER_BEAT / (120 / 60) + 1

    const withRevoicedBass = {
      ...song,
      notes: song.notes
        .filter((n) => n.startTick < loopTicks)
        .map((n) =>
          n.track === BASS_TRACK
            ? { ...n, voice: BASS_VOICE, gateTicks: Math.min(n.gateTicks, MAXIMUM_BASS_GATE) }
            : n
        )
    }

    const before = renderSong(rom, withRevoicedBass, {
      maximumSeconds: seconds,
      interpolation: 'linear',
      loop: true
    })
    writeFileSync(
      process.env['GEN3_SONG548_PERC_OUT']! + '-before.wav',
      encodeWavFromInt16(before.samples, { sampleRate: before.sampleRate, channels: before.channels })
    )

    const noPercussion = {
      ...withRevoicedBass,
      notes: withRevoicedBass.notes.filter((n) => !PERCUSSION_TRACKS.has(n.track))
    }
    const after = renderSong(rom, noPercussion, {
      maximumSeconds: seconds,
      interpolation: 'linear',
      loop: true
    })
    writeFileSync(
      process.env['GEN3_SONG548_PERC_OUT']! + '-after.wav',
      encodeWavFromInt16(after.samples, { sampleRate: after.sampleRate, channels: after.channels })
    )

    console.log(`before: dropped=${before.notesDropped} stolen=${before.notesStolen}`)
    console.log(`after:  dropped=${after.notesDropped} stolen=${after.notesStolen}`)
    expect(after.notesDropped).toBe(0)
  })
})
