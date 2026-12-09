import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { buildSongBundle, type BundleVoice, type SongBundle } from './bundle'
import { renderSong } from './mixer'
import { readMidi, importedBendsOf, importedNotesOf, MIDI_DRUM_CHANNEL } from './midi'
import { readSong } from './song'
import { sequenceSong } from './sequencer'
import { importedSongOfParts, type ImportedPart } from './song-import'
import { Mp2kSynth } from './synth'
import { resolveVoice } from './voicegroup'
import { readToneData, TONE_TYPE_PERCUSSION, TONE_TYPE_KEY_SPLIT } from './tone-data'
import { encodeWavFromInt16 } from './wav'

/**
 * Renders a multi-track band MIDI through a cartridge song's voicegroup.
 *
 * Ad-hoc listening harness: GEN3_BAND_MIDI names the file, GEN3_BAND_SONG the
 * reference song whose voicegroup supplies the instruments, GEN3_BAND_OUT the
 * WAV to write. Program changes in the MIDI are taken as voicegroup indices.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const midiPath = process.env['GEN3_BAND_MIDI']

const SONG_TABLE_OFFSET = 0x006b_49f0
const REFERENCE_SONG = Number(process.env['GEN3_BAND_SONG'] ?? 403)

describe.skipIf(!romPath)('band render', () => {
  const loadRom = (): RomImage => RomImage.from(new Uint8Array(readFileSync(romPath!)))

  it.skipIf(!process.env['GEN3_BAND_PROBE'])('probes the reference voicegroup', () => {
    const rom = loadRom()
    const summary = readSong(rom, SONG_TABLE_OFFSET, REFERENCE_SONG)
    expect(summary.headerOffset).not.toBeNull()
    const voicegroup = summary.header!.voicegroup
    console.log(`song ${REFERENCE_SONG} voicegroup 0x${voicegroup.toString(16)}`)

    const sequenced = sequenceSong(rom, summary.headerOffset!)
    const byTrack = new Map<number, { voices: Set<number>; low: number; high: number }>()
    for (const note of sequenced.notes) {
      const entry = byTrack.get(note.track) ?? { voices: new Set<number>(), low: 127, high: 0 }
      entry.voices.add(note.voice)
      entry.low = Math.min(entry.low, note.key)
      entry.high = Math.max(entry.high, note.key)
      byTrack.set(note.track, entry)
    }
    for (const [track, entry] of [...byTrack].sort((a, b) => a[0] - b[0])) {
      console.log(`  track ${track}: voices ${[...entry.voices].join(',')} keys ${entry.low}-${entry.high}`)
    }

    const voicegroupOffset = voicegroup - 0x08000000
    for (let voice = 0; voice < 128; voice++) {
      const tone = readToneData(rom, voicegroupOffset + voice * 12)
      const kind =
        (tone.type & TONE_TYPE_PERCUSSION) !== 0
          ? 'percussion'
          : (tone.type & TONE_TYPE_KEY_SPLIT) !== 0
            ? 'keysplit'
            : `type ${tone.type}`
      const resolved = resolveVoice(rom, voicegroupOffset, voice, 60)
      if (resolved) console.log(`  voice ${voice}: ${kind}`)
    }
  })

  it.skipIf(!midiPath)('renders the band through the cartridge instruments', () => {
    const midi = readMidi(new Uint8Array(readFileSync(midiPath!)))
    const rom = loadRom()
    const summary = readSong(rom, SONG_TABLE_OFFSET, REFERENCE_SONG)
    const voicegroup = summary.header!.voicegroup

    const drumVoice = Number(process.env['GEN3_BAND_DRUM_VOICE'] ?? 127)
    // "Bass=60,Lead=73,Rhythm=48" — voicegroup slots by track name; program
    // numbers in the MIDI are GM roles, not slots, so unmapped tracks fall
    // back to them only as a last resort.
    const voiceMap = new Map<string, number>(
      (process.env['GEN3_BAND_VOICES'] ?? '')
        .split(',')
        .filter(Boolean)
        .map((pair) => {
          const [name, voice] = pair.split('=')
          return [name.trim(), Number(voice)] as const
        })
    )
    // "Inner=40,Hook=-40" — stereo placement by track name, MP2K range -64..63.
    const panMap = new Map<string, number>(
      (process.env['GEN3_BAND_PANS'] ?? '')
        .split(',')
        .filter(Boolean)
        .map((pair) => {
          const [name, pan] = pair.split('=')
          return [name.trim(), Number(pan)] as const
        })
    )
    const volumeMap = new Map<string, number>(
      (process.env['GEN3_BAND_VOLUMES'] ?? '')
        .split(',')
        .filter(Boolean)
        .map((pair) => {
          const [name, volume] = pair.split('=')
          return [name.trim(), Number(volume)] as const
        })
    )
    const parts: ImportedPart[] = []
    for (const track of midi.tracks) {
      const notes = importedNotesOf(track)
      if (notes.length === 0) continue
      // An explicit mapping wins over the drum-channel default: percussion moved
      // onto the noise channel still sits on channel 10, and overriding the
      // caller silently once put a placeholder square on every hi-hat.
      const isDrums = track.channels.includes(MIDI_DRUM_CHANNEL)
      const voice =
        voiceMap.get(track.name) ?? (isDrums ? drumVoice : (track.programs[0] ?? 0))
      const pan = panMap.get(track.name) ?? 0
      const volume = volumeMap.get(track.name)
      parts.push({
        notes,
        voice,
        pan,
        bends: importedBendsOf(track),
        ...(volume === undefined ? {} : { volume })
      })
      console.log(
        `${(track.name || '(unnamed)').padEnd(8)} -> voice ${voice}` +
          `${pan !== 0 ? ` pan ${pan}` : ''} (${notes.length} notes${isDrums ? ', drums' : ''})`
      )
    }

    const beatsPerMinute = midi.tempoChanges[0]?.beatsPerMinute ?? 120
    const song = importedSongOfParts(parts, {
      voicegroup,
      beatsPerMinute,
      reverb: Number(process.env['GEN3_BAND_REVERB'] ?? 50),
      // A looping song must restart on the bar line, not at the last note's end.
      ...(process.env['GEN3_BAND_LOOPBEATS']
        ? { loopBeats: Number(process.env['GEN3_BAND_LOOPBEATS']) }
        : {})
    })

    const seconds = Number(
      process.env['GEN3_BAND_SECONDS'] ?? song.lengthTicks / 24 / (beatsPerMinute / 60) + 2
    )
    const maxVoices = Number(process.env['GEN3_MAX_VOICES'] ?? 5)
    // Gain was only wired into the local-samples path, so a bank whose sampled
    // instruments are hotter than another's could only be compared by clipping.
    const gain = process.env['GEN3_BAND_GAIN']
    const rendered = renderSong(rom, song, {
      maximumSeconds: seconds,
      interpolation: 'linear',
      loop: process.env['GEN3_BAND_LOOP'] === '1',
      maxDirectSoundVoices: maxVoices,
      ...(gain ? { gain: Number(gain) } : {})
    })
    console.log(
      `rendered ${rendered.durationSeconds.toFixed(1)}s at a ${maxVoices}-voice ceiling,` +
        ` dropped ${rendered.notesDropped}, stolen ${rendered.notesStolen}`
    )
    expect(rendered.durationSeconds).toBeGreaterThan(1)

    const target = process.env['GEN3_BAND_OUT'] ?? midiPath!.replace(/\.mid$/, '-render.wav')
    writeFileSync(
      target,
      encodeWavFromInt16(rendered.samples, {
        sampleRate: rendered.sampleRate,
        channels: rendered.channels
      })
    )
    console.log(`wrote ${target}`)
  })

  /**
   * The same band, but with outside samples standing in for chosen parts.
   *
   * The audition path for new instruments: samples that do not exist in the
   * cartridge yet — a distorted guitar, a picked bass — are played through the
   * same synth, envelopes and 8-bit format the cartridge imposes. What survives
   * this render is worth writing into the ROM; what doesn't never had a chance.
   *
   * GEN3_BAND_LOCAL points at a directory holding `manifest.json` (per part:
   * key zones with root key, rate, loop points) and signed 8-bit `.pcm` files.
   * Parts named in the manifest replace their ROM instrument; the rest keep it.
   */
  it.skipIf(!midiPath || !process.env['GEN3_BAND_LOCAL'])(
    'renders the band with local samples for chosen parts',
    () => {
      const localDir = process.env['GEN3_BAND_LOCAL']!
      interface Zone {
        readonly file: string
        readonly keyLow: number
        readonly keyHigh: number
        readonly root: number
        readonly correction: number
        readonly sampleRate: number
        readonly loopStart: number
        readonly loopEnd: number
      }
      const manifest = JSON.parse(readFileSync(join(localDir, 'manifest.json'), 'utf8')) as Record<
        string,
        readonly Zone[]
      >
      // MP2K envelope bytes per part; the sample carries the tone, the
      // envelope carries the articulation.
      const ADSR: Record<string, readonly [number, number, number, number]> = {
        lead: [255, 0, 255, 165],
        rhythm: [255, 240, 0, 80],
        bass: [255, 250, 0, 180]
      }

      const midi = readMidi(new Uint8Array(readFileSync(midiPath!)))
      const rom = loadRom()
      const summary = readSong(rom, SONG_TABLE_OFFSET, REFERENCE_SONG)

      const drumVoice = Number(process.env['GEN3_BAND_DRUM_VOICE'] ?? 0)
      const voiceMap = new Map<string, number>(
        (process.env['GEN3_BAND_VOICES'] ?? '')
          .split(',')
          .filter(Boolean)
          .map((pair) => {
            const [name, voice] = pair.split('=')
            return [name.trim(), Number(voice)] as const
          })
      )
      const parts: ImportedPart[] = []
      /** Which manifest part, if any, replaces each MP2K track's instrument. */
      const localPartOfTrack = new Map<number, string>()
      for (const track of midi.tracks) {
        const notes = importedNotesOf(track)
        if (notes.length === 0) continue
        const isDrums = track.channels.includes(MIDI_DRUM_CHANNEL)
        const local = !isDrums && manifest[track.name.toLowerCase()] ? track.name.toLowerCase() : null
        if (local) localPartOfTrack.set(parts.length, local)
        parts.push({
          notes,
          voice: isDrums ? drumVoice : (voiceMap.get(track.name) ?? track.programs[0] ?? 0),
          bends: importedBendsOf(track)
        })
        console.log(
          `${(track.name || '(unnamed)').padEnd(8)} -> ${local ? `local ${local}` : `voice ${parts[parts.length - 1].voice}`}`
        )
      }

      const beatsPerMinute =
        Number(process.env['GEN3_BAND_BPM'] ?? 0) ||
        (midi.tempoChanges[0]?.beatsPerMinute ?? 120)
      const sequenced = importedSongOfParts(parts, {
        voicegroup: summary.header!.voicegroup,
        beatsPerMinute
      })

      const built = buildSongBundle(rom, sequenced, 0, false)

      // The bundle's notes carry no key, so recover each one's key by walking
      // the sequenced notes in the same order the bundler consumed them.
      const samples = [...built.samples]
      const voices = [...built.voices]
      const sampleIndexByFile = new Map<string, number>()
      const voiceRefByZoneKey = new Map<string, number>()
      let cursor = 0
      const notes = built.notes.map((note) => {
        while (
          cursor < sequenced.notes.length &&
          (sequenced.notes[cursor].track !== note.track ||
            sequenced.notes[cursor].startTick !== note.tick)
        ) {
          cursor += 1
        }
        const scheduled = sequenced.notes[cursor]
        expect(scheduled).toBeDefined()
        cursor += 1

        const part = localPartOfTrack.get(note.track)
        if (!part) return note
        const zone = manifest[part].find(
          (candidate) => scheduled.key >= candidate.keyLow && scheduled.key <= candidate.keyHigh
        )
        if (!zone) return note

        const zoneKey = `${part}:${zone.file}:${scheduled.key}`
        let voiceRef = voiceRefByZoneKey.get(zoneKey)
        if (voiceRef === undefined) {
          let sampleIndex = sampleIndexByFile.get(zone.file)
          if (sampleIndex === undefined) {
            const bytes = readFileSync(join(localDir, zone.file))
            // GBA loops run from loopStart to the end of the data, so the
            // sample is cut at the soundfont's loop end.
            const cut = zone.loopEnd > zone.loopStart ? zone.loopEnd : bytes.length
            sampleIndex = samples.length
            samples.push({
              data: new Int8Array(bytes.buffer, bytes.byteOffset, cut),
              sampleRate: zone.sampleRate,
              loopStart: zone.loopEnd > zone.loopStart ? zone.loopStart : null
            })
            sampleIndexByFile.set(zone.file, sampleIndex)
          }
          const semitones = scheduled.key - zone.root + zone.correction / 100
          const [attack, decay, sustain, release] = ADSR[part] ?? [255, 0, 255, 165]
          const voice: BundleVoice = {
            kind: 'sampled',
            sampleIndex,
            playbackRate: zone.sampleRate * Math.pow(2, semitones / 12),
            frequency: 0,
            duty: 0.5,
            waveTableIndex: -1,
            cgbChannel: -1,
            attack,
            decay,
            sustain,
            release
          }
          voiceRef = voices.length
          voices.push(voice)
          voiceRefByZoneKey.set(zoneKey, voiceRef)
        }
        return { ...note, voiceRef }
      })

      const bundle: SongBundle = { ...built, notes, voices, samples }

      const sampleRate = 32_768
      const synth = new Mp2kSynth(bundle, {
        sampleRate,
        interpolation: 'linear',
        ...(process.env['GEN3_BAND_GAIN'] ? { gain: Number(process.env['GEN3_BAND_GAIN']) } : {})
      })
      const seconds =
        Number(process.env['GEN3_BAND_SECONDS'] ?? 0) ||
        sequenced.lengthTicks / 24 / (beatsPerMinute / 60) + 2
      const maximumFrames = Math.ceil(seconds * sampleRate)
      const chunkFrames = Math.max(1, Math.round(sampleRate / 60))
      const chunks: Float32Array[] = []
      let produced = 0
      while (produced < maximumFrames && !synth.finished) {
        const wanted = Math.min(chunkFrames, maximumFrames - produced)
        const chunk = new Float32Array(wanted * 2)
        const written = synth.pull(chunk, wanted)
        if (written === 0) break
        chunks.push(written === wanted ? chunk : chunk.subarray(0, written * 2))
        produced += written
      }
      const interleaved = new Int16Array(produced * 2)
      let at = 0
      for (const chunk of chunks) {
        for (let index = 0; index < chunk.length; index += 1) {
          interleaved[at] = Math.max(-32768, Math.min(32767, Math.round(chunk[index] * 32767)))
          at += 1
        }
      }
      expect(produced).toBeGreaterThan(sampleRate)

      const target = process.env['GEN3_BAND_OUT'] ?? midiPath!.replace(/\.mid$/, '-local.wav')
      writeFileSync(target, encodeWavFromInt16(interleaved, { sampleRate, channels: 2 }))
      console.log(`wrote ${target} (${(produced / sampleRate).toFixed(1)}s)`)
    }
  )
})
