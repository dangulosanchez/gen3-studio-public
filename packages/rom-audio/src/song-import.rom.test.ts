import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { buildSongBundle } from './bundle'
import { renderSong } from './mixer'
import { sequenceSong } from './sequencer'
import { readSong } from './song'
import { cleanImportedPart, importedSong, type ImportedNote } from './song-import'
import { encodeWavFromInt16 } from './wav'

/**
 * Playing an outside part through the cartridge's own instruments.
 *
 * Opt-in, like the other ROM tests: it needs a real Emerald image, a MIDI to
 * import, and somewhere to write the result.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const midiPath = process.env['GEN3_IMPORT_MIDI']
const outputDirectory = process.env['GEN3_IMPORT_OUT']

const SONG_TABLE_OFFSET = 0x006b_49f0
/** Reference themes whose bass line the import is meant to sit beside. */
const REFERENCE_SONG = Number(process.env['GEN3_IMPORT_SONG'] ?? 399)

/** Enough of a Standard MIDI File to recover notes. */
function readMidiNotes(bytes: Buffer): { notes: ImportedNote[]; beatsPerMinute: number } {
  let position = 8
  const u32 = (): number => {
    const value = bytes.readUInt32BE(position)
    position += 4
    return value
  }
  const u16 = (): number => {
    const value = bytes.readUInt16BE(position)
    position += 2
    return value
  }
  const u8 = (): number => bytes[position++]
  const variable = (): number => {
    let value = 0
    for (;;) {
      const byte = u8()
      value = (value << 7) | (byte & 0x7f)
      if ((byte & 0x80) === 0) return value
    }
  }

  u16()
  u16()
  const division = u16()

  const notes: ImportedNote[] = []
  let beatsPerMinute = 120

  while (position < bytes.length && bytes.subarray(position, position + 4).toString() === 'MTrk') {
    position += 4
    const end = position + u32()
    let time = 0
    let running = 0
    const open = new Map<number, { time: number; velocity: number }>()

    while (position < end) {
      time += variable()
      let status = bytes[position]
      if (status & 0x80) {
        position += 1
        running = status
      } else {
        status = running
      }

      if (status === 0xff) {
        const type = u8()
        const length = variable()
        if (type === 0x51) {
          const microseconds =
            (bytes[position] << 16) | (bytes[position + 1] << 8) | bytes[position + 2]
          beatsPerMinute = 60_000_000 / microseconds
        }
        position += length
      } else if (status === 0xf0 || status === 0xf7) {
        position += variable()
      } else {
        const kind = status & 0xf0
        const first = u8()
        const second = kind === 0xc0 || kind === 0xd0 ? 0 : u8()
        if (kind === 0x90 && second > 0) open.set(first, { time, velocity: second })
        else if (kind === 0x80 || (kind === 0x90 && second === 0)) {
          const started = open.get(first)
          if (started) {
            notes.push({
              key: first,
              beat: started.time / division,
              beats: (time - started.time) / division,
              velocity: started.velocity
            })
            open.delete(first)
          }
        }
      }
    }
    position = end
  }

  return { notes, beatsPerMinute }
}

describe.skipIf(!romPath || !midiPath)('importing an outside part', () => {
  // Loaded per test rather than at describe scope: the body of a skipped
  // describe still runs, and reading a ROM that was never supplied throws.
  const loadRom = (): RomImage => RomImage.from(new Uint8Array(readFileSync(romPath!)))

  it('reports which voice carries each reference track', () => {
    const rom = loadRom()
    const summary = readSong(rom, SONG_TABLE_OFFSET, REFERENCE_SONG)
    expect(summary.headerOffset).not.toBeNull()
    const sequenced = sequenceSong(rom, summary.headerOffset!)

    const byTrack = new Map<
      number,
      { voices: Set<number>; low: number; high: number; count: number }
    >()
    for (const note of sequenced.notes) {
      const entry = byTrack.get(note.track) ?? {
        voices: new Set<number>(),
        low: 127,
        high: 0,
        count: 0
      }
      entry.voices.add(note.voice)
      entry.low = Math.min(entry.low, note.key)
      entry.high = Math.max(entry.high, note.key)
      entry.count += 1
      byTrack.set(note.track, entry)
    }

    console.log(`song ${REFERENCE_SONG} voicegroup 0x${summary.header!.voicegroup.toString(16)}`)
    for (const [track, entry] of [...byTrack].sort((a, b) => a[0] - b[0])) {
      console.log(
        `  track ${track}: voices ${[...entry.voices].join(',')} keys ${entry.low}-${entry.high} (${entry.count} notes)`
      )
    }
  })

  it.skipIf(!outputDirectory)('exports a keyboard bundle for a standalone editor', () => {
    // One note per key, ascending, so the exported `voiceRefs[i]` is the voice
    // for `LOWEST_KEY + i`. The bundle drops the keys it played and keeps only
    // the resolved voices and samples, which is everything a synth needs.
    const LOWEST_KEY = 33
    const HIGHEST_KEY = 50
    const keys = Array.from({ length: HIGHEST_KEY - LOWEST_KEY + 1 }, (_, i) => LOWEST_KEY + i)
    const rom = loadRom()

    const instruments = [
      { label: 'Fretless bass', song: 399, voice: 38 },
      { label: 'Tuba', song: 401, voice: 58 },
      { label: 'Synth bass', song: 401, voice: 47 },
      { label: 'Pizzicato', song: 408, voice: 48 }
    ].map(({ label, song: songId, voice }) => {
      const summary = readSong(rom, SONG_TABLE_OFFSET, songId)
      const scale = importedSong(
        keys.map((key, index) => ({ key, beat: index, beats: 0.5, velocity: 100 })),
        { voicegroup: summary.header!.voicegroup, voice }
      )
      const bundle = buildSongBundle(rom, scale, songId, false)
      expect(bundle.notes).toHaveLength(keys.length)

      return {
        label,
        lowestKey: LOWEST_KEY,
        voiceRefs: bundle.notes.map((note) => note.voiceRef),
        voices: bundle.voices,
        samples: bundle.samples.map((sample) => ({
          pcmBase64: Buffer.from(
            sample.data.buffer,
            sample.data.byteOffset,
            sample.data.length
          ).toString('base64'),
          sampleRate: sample.sampleRate,
          loopStart: sample.loopStart
        })),
        waveTables: bundle.waveTables.map((table) => Buffer.from(table).toString('base64'))
      }
    })

    for (const instrument of instruments) {
      expect(instrument.voiceRefs.every((ref) => ref >= 0)).toBe(true)
    }

    const target = `${outputDirectory}/keyboard-bundles.json`
    writeFileSync(target, JSON.stringify({ ticksPerBeat: 24, instruments }))
    console.log(
      `wrote ${target}:`,
      instruments
        .map((i) => `${i.label} ${i.voices.length} voices / ${i.samples.length} samples`)
        .join(', ')
    )
  })

  it.skipIf(!process.env['GEN3_IMPORT_SCORE'])('renders a hand-written score', () => {
    // A score authored directly, rather than recovered from audio. This is the
    // path that matters once the transcription has been shown to be unreliable:
    // the notes come from the tab, so nothing has to be guessed back out.
    const score = JSON.parse(readFileSync(process.env['GEN3_IMPORT_SCORE']!, 'utf8')) as {
      name: string
      beatsPerMinute: number
      notes: ImportedNote[]
    }

    const rom = loadRom()
    const summary = readSong(rom, SONG_TABLE_OFFSET, REFERENCE_SONG)
    const voice = Number(process.env['GEN3_IMPORT_VOICE'] ?? 38)

    const song = importedSong(score.notes, {
      voicegroup: summary.header!.voicegroup,
      voice,
      beatsPerMinute: score.beatsPerMinute
    })
    const rendered = renderSong(rom, song, {
      maximumSeconds: Number(process.env['GEN3_IMPORT_SECONDS'] ?? 40),
      interpolation: 'linear'
    })

    console.log(
      `${score.name}: ${score.notes.length} notes ->`,
      `${rendered.durationSeconds.toFixed(1)}s, dropped ${rendered.notesDropped}`
    )
    expect(rendered.notesDropped).toBe(0)

    if (outputDirectory) {
      const wav = encodeWavFromInt16(rendered.samples, {
        sampleRate: rendered.sampleRate,
        channels: rendered.channels
      })
      writeFileSync(`${outputDirectory}/${score.name}.wav`, wav)
    }
  })

  it('renders the imported part through the cartridge instruments', () => {
    const { notes: raw, beatsPerMinute } = readMidiNotes(readFileSync(midiPath!))

    // The pitch classes the bass tab uses, and nothing else: A Bb C D F G.
    const report = cleanImportedPart(raw, {
      pitchClasses: [9, 10, 0, 2, 5, 7],
      lowestKey: 33,
      highestKey: 50,
      shortestBeats: 1 / 8,
      quantiseBeats: 1 / 4,
      untilBeat: Number(process.env['GEN3_IMPORT_BEATS'] ?? 32)
    })

    console.log(
      `midi ${raw.length} notes at ${beatsPerMinute.toFixed(1)} BPM -> ${report.kept} kept`,
      `(harmonic ${report.droppedAsHarmonic}, out of scale ${report.droppedOutOfScale},`,
      `short ${report.droppedTooShort}, out of range ${report.droppedOutOfRange},`,
      `shortened ${report.shortenedForOverlap})`
    )
    expect(report.kept).toBeGreaterThan(0)

    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
    console.log(
      'line:',
      report.notes
        .map((note) => `${names[note.key % 12]}${Math.floor(note.key / 12) - 1}`)
        .join(' ')
    )

    const rom = loadRom()
    const summary = readSong(rom, SONG_TABLE_OFFSET, REFERENCE_SONG)
    const voicegroup = summary.header!.voicegroup
    const voice = Number(process.env['GEN3_IMPORT_VOICE'] ?? 38)

    const song = importedSong(report.notes, {
      voicegroup,
      voice,
      beatsPerMinute
    })
    const rendered = renderSong(rom, song, {
      maximumSeconds: 40,
      interpolation: 'linear'
    })

    console.log(
      `rendered ${rendered.durationSeconds.toFixed(1)}s`,
      `notes ${rendered.notesRendered} dropped ${rendered.notesDropped} stolen ${rendered.notesStolen}`
    )
    expect(rendered.notesDropped).toBe(0)
    expect(rendered.durationSeconds).toBeGreaterThan(1)

    if (outputDirectory) {
      const wav = encodeWavFromInt16(rendered.samples, {
        sampleRate: rendered.sampleRate,
        channels: rendered.channels
      })
      const target = `${outputDirectory}/import-song${REFERENCE_SONG}-voice${voice}.wav`
      writeFileSync(target, wav)
      console.log(`wrote ${target}`)
    }

    // The loop has to be one traversal of the material, not the whole take.
    expect(song.canonicalTicks).toBeLessThanOrEqual(song.horizonTicks)
  })
})
