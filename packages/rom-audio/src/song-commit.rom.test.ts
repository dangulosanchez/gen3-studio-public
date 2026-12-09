import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { renderSong } from './mixer'
import { readMidi, importedBendsOf, importedNotesOf, MIDI_DRUM_CHANNEL } from './midi'
import { readSong, SONG_ENTRY_SIZE } from './song'
import { sequenceSong } from './sequencer'
import { songLayoutLength, writeSongInto } from './song-write'
import type { ImportedPart } from './song-import'
import { encodeWavFromInt16 } from './wav'

/**
 * Writes a band MIDI into the cartridge as a real MP2K song and proves it.
 *
 * The full path a "save into ROM" must take: encode the parts, find free
 * space, lay the song down, repoint the table entry — then verify by reading
 * the song back *from the patched image* with the ordinary sequencer and
 * rendering it with the ordinary mixer. What this test hears is what the
 * cartridge will play.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const midiPath = process.env['GEN3_COMMIT_MIDI']

const SONG_TABLE_OFFSET = 0x006b_49f0
const GBA_ROM_BASE = 0x0800_0000
const REVERB_ENABLED = 0x80

function parseMap(value: string | undefined): Map<string, number> {
  return new Map(
    (value ?? '')
      .split(',')
      .filter(Boolean)
      .map((pair) => {
        const [name, number] = pair.split('=')
        return [name.trim(), Number(number)] as const
      })
  )
}

describe.skipIf(!romPath || !midiPath)('committing a song into the ROM', () => {
  it('writes, repoints, reads back and renders', () => {
    const bankSong = Number(process.env['GEN3_COMMIT_BANK'] ?? 483)
    const destination = Number(process.env['GEN3_COMMIT_DEST'] ?? 476)
    const loopBeats = Number(process.env['GEN3_COMMIT_LOOPBEATS'] ?? 0)
    const drumVoice = Number(process.env['GEN3_COMMIT_DRUM_VOICE'] ?? 0)
    const voiceMap = parseMap(process.env['GEN3_COMMIT_VOICES'])
    const panMap = parseMap(process.env['GEN3_COMMIT_PANS'])
    const volumeMap = parseMap(process.env['GEN3_COMMIT_VOLUMES'])

    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const bank = readSong(rom, SONG_TABLE_OFFSET, bankSong)
    expect(bank.header).not.toBeNull()

    const midi = readMidi(new Uint8Array(readFileSync(midiPath!)))
    const parts: ImportedPart[] = []
    for (const track of midi.tracks) {
      const notes = importedNotesOf(track)
      if (notes.length === 0) continue
      // An explicit mapping wins over the drum-channel default. A part written
      // on channel 10 is not necessarily a sampled kit — percussion moved to the
      // noise channel still lives there — and silently overriding the caller
      // once put a placeholder square on every hi-hat.
      const named = voiceMap.get(track.name)
      const isDrums = track.channels.includes(MIDI_DRUM_CHANNEL)
      parts.push({
        notes,
        voice: named ?? (isDrums ? drumVoice : (track.programs[0] ?? 0)),
        pan: panMap.get(track.name) ?? 0,
        bends: importedBendsOf(track),
        ...(volumeMap.has(track.name) ? { volume: volumeMap.get(track.name) } : {})
      })
    }
    // Emerald's BGM player allocates ten tracks; an eleventh would never sound.
    expect(parts.length).toBeLessThanOrEqual(10)

    const loopStartBeats = Number(process.env['GEN3_COMMIT_LOOPSTART'] ?? 0)
    const options = {
      voicegroup: bank.header!.voicegroup,
      beatsPerMinute: midi.tempoChanges[0]?.beatsPerMinute ?? 120,
      reverb: REVERB_ENABLED | Number(process.env['GEN3_COMMIT_REVERB'] ?? 50),
      ...(loopBeats > 0 ? { loopTicks: loopBeats * 24 } : {}),
      ...(loopStartBeats > 0 ? { loopStartTicks: loopStartBeats * 24 } : {})
    }

    // Free space: the untouched 0xFF run at the tail of the image — or, for
    // images whose tail is not clean (footers, non-FF padding), an explicit
    // offset the caller has verified sits inside a free run.
    const bytes = rom.exportBytes().slice()
    let tail = bytes.length
    while (tail > 0 && bytes[tail - 1] === 0xff) tail -= 1
    const explicit = process.env['GEN3_COMMIT_AT']
    const start = explicit ? Number(explicit) : (tail + 15) & ~15
    if (explicit) {
      expect(Number.isFinite(start) && start > 0).toBe(true)
    }
    const length = songLayoutLength(parts, options)
    expect(start + length).toBeLessThan(bytes.length)
    console.log(
      `free space at 0x${start.toString(16)}, song needs ${length} bytes ` +
        `(${((bytes.length - start) / 1024).toFixed(0)} KB available)`
    )

    const layout = writeSongInto(bytes, start, parts, options)
    expect(layout.shortenedNotes).toBe(0)

    const entry = SONG_TABLE_OFFSET + destination * SONG_ENTRY_SIZE
    const pointer = (layout.headerOffset + GBA_ROM_BASE) >>> 0
    bytes[entry] = pointer & 0xff
    bytes[entry + 1] = (pointer >>> 8) & 0xff
    bytes[entry + 2] = (pointer >>> 16) & 0xff
    bytes[entry + 3] = (pointer >>> 24) & 0xff

    // --- verification, from the patched image only ---
    const patched = RomImage.from(bytes)
    const written = readSong(patched, SONG_TABLE_OFFSET, destination)
    expect(written.header).not.toBeNull()
    expect(written.header!.voicegroup).toBe(bank.header!.voicegroup)
    expect(written.header!.trackCount).toBe(parts.length)

    const sequenced = sequenceSong(patched, written.headerOffset!)
    const wanted = parts.reduce((sum, part) => sum + part.notes.length, 0)
    const loopTicks = loopBeats > 0 ? loopBeats * 24 : null
    if (loopTicks !== null) expect(sequenced.canonicalTicks).toBe(loopTicks)
    if (loopStartBeats > 0) {
      // Two independent readings of the same jump: the tick the sequencer
      // resolves it to, and the bytes themselves — every track's closing GOTO
      // must point inside its own body, strictly past its start.
      expect(sequenced.trackLoops.length).toBe(parts.length)
      for (const trackLoop of sequenced.trackLoops) {
        expect(trackLoop.toTick).toBe(loopStartBeats * 24)
      }
      const GOTO = 0xb2
      layout.trackOffsets.forEach((trackStart, index) => {
        const next =
          index + 1 < layout.trackOffsets.length
            ? layout.trackOffsets[index + 1]
            : layout.headerOffset + layout.length
        const tail = next - 5
        expect(bytes[tail]).toBe(GOTO)
        const target =
          (bytes[tail + 1] | (bytes[tail + 2] << 8) | (bytes[tail + 3] << 16) | (bytes[tail + 4] << 24)) >>>
          0
        const targetOffset = target - GBA_ROM_BASE
        expect(targetOffset).toBeGreaterThan(trackStart)
        expect(targetOffset).toBeLessThan(next)
      })
      console.log(`mid-track loop verified on all ${layout.trackOffsets.length} tracks (lands at beat ${loopStartBeats})`)
    }
    const inLoop = sequenced.notes.filter(
      (note) => loopTicks === null || note.startTick < loopTicks
    )
    expect(inLoop.length).toBe(wanted)
    console.log(
      `read back: ${written.header!.trackCount} tracks, ${inLoop.length}/${wanted} notes, ` +
        `loop ${(sequenced.canonicalTicks ?? 0) / 24} beats`
    )

    const seconds = Number(process.env['GEN3_COMMIT_SECONDS'] ?? 137)
    // The ROM's own voice ceiling: Emerald asks for 5, and a ROM patched at the
    // `m4aSoundMode` call site (byte 0x2E0105) allows more. Rendering at the
    // wrong ceiling flatters the arrangement, so it is stated, not assumed.
    const maxVoices = Number(process.env['GEN3_MAX_VOICES'] ?? 5)
    const rendered = renderSong(patched, sequenced, {
      maximumSeconds: seconds,
      interpolation: 'linear',
      loop: true,
      maxDirectSoundVoices: maxVoices
    })
    console.log(`rendered at a ${maxVoices}-voice ceiling: ${rendered.notesStolen} steals`)
    expect(rendered.notesDropped).toBe(0)
    expect(rendered.durationSeconds).toBeGreaterThan(seconds - 1)

    const wavOut = process.env['GEN3_COMMIT_WAV']
    if (wavOut) {
      writeFileSync(
        wavOut,
        encodeWavFromInt16(rendered.samples, {
          sampleRate: rendered.sampleRate,
          channels: rendered.channels
        })
      )
      console.log(`wrote ${wavOut}`)
    }
    const romOut = process.env['GEN3_COMMIT_OUT']
    if (romOut) {
      writeFileSync(romOut, bytes)
      console.log(`wrote ${romOut}`)
    }
  })
})
