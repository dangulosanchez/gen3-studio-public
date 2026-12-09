import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { renderSong } from './mixer'
import { readMidi, importedNotesOf, MIDI_DRUM_CHANNEL } from './midi'
import { readSong } from './song'
import { importedSongOfParts, type ImportedPart } from './song-import'

/**
 * Measures every track of an arrangement in isolation, so a mix pass can be done
 * by measurement rather than by ear-guessing.
 *
 * Each track is rendered ALONE and with pan CENTRED — panning moves energy off the
 * mono sum, so two stems compared at different pans are not comparable. The figure
 * reported is gated active RMS: 100 ms frames, keeping only frames whose peak clears
 * 5% of that stem's own peak, so a sparse track is not diluted by its own silence.
 *
 * One-off harness. Env: GEN3_MIX_MIDI, GEN3_MIX_SONG, GEN3_MIX_VOICES, and
 * GEN3_MIX_DRUM_VOICE / GEN3_MIX_GAIN / GEN3_MIX_SECONDS / GEN3_MAX_VOICES.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const midiPath = process.env['GEN3_MIX_MIDI']
const SONG_TABLE_OFFSET = 0x006b_49f0

describe.skipIf(!romPath || !midiPath)('mix measure', () => {
  it('measures each track solo, pans centred', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const reference = readSong(rom, SONG_TABLE_OFFSET, Number(process.env['GEN3_MIX_SONG'] ?? 403))
    const voicegroup = reference.header!.voicegroup

    const voiceMap = new Map<string, number>(
      (process.env['GEN3_MIX_VOICES'] ?? '')
        .split(',')
        .filter(Boolean)
        .map((pair) => {
          const [name, voice] = pair.split('=')
          return [name.trim(), Number(voice)] as const
        })
    )
    const drumVoice = Number(process.env['GEN3_MIX_DRUM_VOICE'] ?? 0)
    const gain = process.env['GEN3_MIX_GAIN']
    const maxVoices = Number(process.env['GEN3_MAX_VOICES'] ?? 5)
    const midi = readMidi(new Uint8Array(readFileSync(midiPath!)))
    const beatsPerMinute = midi.tempoChanges[0]?.beatsPerMinute ?? 120
    const seconds = Number(process.env['GEN3_MIX_SECONDS'] ?? 65)

    /** Gated active RMS over 100 ms frames, ignoring frames below 5% of this stem's peak. */
    const activeRms = (samples: Int16Array, channels: number, sampleRate: number): number => {
      const frame = Math.floor(sampleRate * 0.1) * channels
      let peak = 0
      for (const s of samples) peak = Math.max(peak, Math.abs(s))
      if (peak === 0) return 0
      const floor = peak * 0.05
      let sum = 0
      let counted = 0
      for (let i = 0; i + frame <= samples.length; i += frame) {
        let framePeak = 0
        let square = 0
        for (let j = i; j < i + frame; j++) {
          const v = samples[j]!
          framePeak = Math.max(framePeak, Math.abs(v))
          square += v * v
        }
        if (framePeak > floor) {
          sum += Math.sqrt(square / frame)
          counted++
        }
      }
      return counted === 0 ? 0 : sum / counted
    }

    const rows: Array<{ name: string; rms: number; notes: number }> = []
    for (const track of midi.tracks) {
      const notes = importedNotesOf(track)
      if (notes.length === 0 || !track.name) continue
      const isDrums = track.channels.includes(MIDI_DRUM_CHANNEL)
      const voice = voiceMap.get(track.name) ?? (isDrums ? drumVoice : (track.programs[0] ?? 0))
      // pan 0 on purpose — see the note above
      const parts: ImportedPart[] = [{ notes, voice, pan: 0 }]
      const song = importedSongOfParts(parts, { voicegroup, beatsPerMinute, reverb: 50 })
      const out = renderSong(rom, song, {
        maximumSeconds: seconds,
        interpolation: 'linear',
        maxDirectSoundVoices: maxVoices,
        ...(gain ? { gain: Number(gain) } : {})
      })
      rows.push({
        name: track.name,
        rms: activeRms(out.samples, out.channels, out.sampleRate),
        notes: notes.length
      })
    }

    rows.sort((a, b) => b.rms - a.rms)
    const top = rows[0]!.rms
    console.log('MIXMEASURE track,notes,rms,relative')
    for (const r of rows) {
      console.log(`MIXMEASURE ${r.name},${r.notes},${r.rms.toFixed(1)},${(r.rms / top).toFixed(3)}`)
    }
    expect(rows.length).toBeGreaterThan(0)
  })
})
