import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { readSong, readSongHeader } from './song'
import { sequenceSong } from './sequencer'
import { resolveVoice, transposeEffect } from './voicegroup'
import { SongEditSession } from './song-edit'

/**
 * What transposing a note actually does, measured across the soundtrack.
 *
 * The claim worth testing is that this distinction is real and common: if
 * percussion did not turn up in quantity, warning about it would be noise. The
 * numbers here are what justify putting the guard in front of the user.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

const SONG_TABLE_OFFSET = 0x006b_49f0
const MUSIC_SONG = 350
const SONG_TABLE_SLOTS = 610

describe.runIf(romPath)('what a note key means across Emerald', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(readFileSync(romPath!))
  })

  it('finds notes whose key picks an instrument rather than a pitch', () => {
    const effects = { pitch: 0, instrument: 0, silent: 0, unknown: 0 }
    const addressSpace = new GbaAddressSpace(rom.size)

    for (let songId = MUSIC_SONG; songId < SONG_TABLE_SLOTS; songId += 1) {
      const song = readSong(rom, SONG_TABLE_OFFSET, songId)
      if (!song.header || song.headerOffset === null) continue

      const voicegroup = addressSpace.tryToOffset(song.header.voicegroup)
      if (voicegroup === null) continue

      const sequenced = sequenceSong(rom, song.headerOffset)
      const loop = sequenced.canonicalTicks ?? sequenced.lengthTicks
      // One sample per (voice, key) pair is enough and keeps the run quick.
      const seen = new Set<string>()
      for (const note of sequenced.notes) {
        if (note.startTick >= loop) continue
        const cacheKey = `${note.voice}:${note.key}`
        if (seen.has(cacheKey)) continue
        seen.add(cacheKey)
        effects[transposeEffect(rom, voicegroup, note.voice, note.key, 1)] += 1
      }
    }

    // Percussion is not a curiosity here: a large minority of distinct notes
    // change instrument rather than pitch when moved by a semitone.
    expect(effects.instrument).toBeGreaterThan(100)
    expect(effects.pitch).toBeGreaterThan(effects.instrument)
  })

  it('reports a drum note as percussion and a melodic note as pitch', () => {
    const addressSpace = new GbaAddressSpace(rom.size)
    let percussion = 0
    let plain = 0

    for (let songId = MUSIC_SONG; songId < MUSIC_SONG + 40; songId += 1) {
      const song = readSong(rom, SONG_TABLE_OFFSET, songId)
      if (!song.header || song.headerOffset === null) continue
      const voicegroup = addressSpace.tryToOffset(song.header.voicegroup)
      if (voicegroup === null) continue

      const sequenced = sequenceSong(rom, song.headerOffset)
      for (const note of sequenced.notes.slice(0, 400)) {
        const resolved = resolveVoice(rom, voicegroup, note.voice, note.key)
        if (!resolved) continue
        if (resolved.indirection === 'percussion') percussion += 1
        if (resolved.indirection === 'none') plain += 1
      }
    }

    expect(percussion).toBeGreaterThan(0)
    expect(plain).toBeGreaterThan(0)
  })

  it('gives a percussion note a different instrument one semitone up', () => {
    const addressSpace = new GbaAddressSpace(rom.size)
    const song = readSong(rom, SONG_TABLE_OFFSET, MUSIC_SONG)
    const voicegroup = addressSpace.tryToOffset(readSongHeader(rom, song.headerOffset!).voicegroup)!

    const sequenced = sequenceSong(rom, song.headerOffset!)
    const drum = sequenced.notes.find(
      (note) => resolveVoice(rom, voicegroup, note.voice, note.key)?.indirection === 'percussion'
    )
    expect(drum).toBeDefined()

    const from = resolveVoice(rom, voicegroup, drum!.voice, drum!.key)!
    const to = resolveVoice(rom, voicegroup, drum!.voice, drum!.key + 1)!
    // The whole point of the guard: the entry that plays is a different one.
    expect(to.toneOffset).not.toBe(from.toneOffset)
    expect(transposeEffect(rom, voicegroup, drum!.voice, drum!.key, 1)).toBe('instrument')
  })

  it('reports how widely an edit would reach', () => {
    // Emerald never shares a pattern between tracks — bodies are laid inline,
    // so a block belongs to one track. The reach that actually matters is
    // repetition: a body called eighteen times means one edit is heard
    // nineteen ways, and that is what the warning is for. A hack may still
    // share across tracks, so the count is reported rather than assumed away.
    let crossTrack = 0
    let repeatedlyCalled = 0

    for (let songId = MUSIC_SONG; songId < SONG_TABLE_SLOTS; songId += 1) {
      const song = readSong(rom, SONG_TABLE_OFFSET, songId)
      if (!song.header || song.headerOffset === null) continue

      const session = new SongEditSession(rom, song.headerOffset)
      for (const block of session.blocks.values()) {
        if (session.tracksReaching(block.offset).length > 1) crossTrack += 1
        if (block.referrers.length > 1) repeatedlyCalled += 1
      }
    }

    expect(crossTrack).toBe(0)
    expect(repeatedlyCalled).toBeGreaterThan(0)
  })

  it('says a track head is reached by exactly its own track', () => {
    const song = readSong(rom, SONG_TABLE_OFFSET, MUSIC_SONG)
    const session = new SongEditSession(rom, song.headerOffset!)

    for (const block of session.blocks.values()) {
      if (block.trackIndex === null) continue
      expect(session.tracksReaching(block.offset)).toContain(block.trackIndex)
    }
  })
})

/**
 * What an instrument bank offers, and what a default should pick.
 *
 * The import screen used to start every part on instrument 0. In Littleroot's
 * bank that is a drum kit, so a MIDI track named "Piano" arrived as percussion
 * — which is the sort of thing a musician quite reasonably reads as the tool
 * being broken. These are the facts a sensible default depends on.
 */
describe.runIf(romPath)('choosing an instrument from a bank', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(readFileSync(romPath!))
  })

  it('finds that entry 0 of Littleroot’s bank is not pitched', () => {
    const song = readSong(rom, SONG_TABLE_OFFSET, MUSIC_SONG)
    const voicegroup = new GbaAddressSpace(rom.size).tryToOffset(song.header!.voicegroup)!

    const resolved = resolveVoice(rom, voicegroup, 0, 60)
    expect(resolved).not.toBeNull()
    expect(resolved!.indirection).toBe('percussion')
    // Which is exactly why defaulting to it turned a melody into drums.
    expect(transposeEffect(rom, voicegroup, 0, 60, 1)).toBe('instrument')
  })

  it('finds a pitched instrument the song itself uses, for the default to land on', () => {
    const song = readSong(rom, SONG_TABLE_OFFSET, MUSIC_SONG)
    const voicegroup = new GbaAddressSpace(rom.size).tryToOffset(song.header!.voicegroup)!
    const used = new Set(sequenceSong(rom, song.headerOffset!).notes.map((note) => note.voice))

    const pitched = [...used].filter((voice) => {
      const resolved = resolveVoice(rom, voicegroup, voice, 60)
      return resolved !== null && resolved.indirection !== 'percussion' && !resolved.fixedFrequency
    })

    expect(pitched.length).toBeGreaterThan(0)
    expect(pitched).not.toContain(0)
  })

  it('sees a bank where most entries are unreadable padding', () => {
    // A voicegroup has no length field, so walking all 128 slots is how its
    // real extent is found: the entries past the end simply do not resolve.
    const song = readSong(rom, SONG_TABLE_OFFSET, MUSIC_SONG)
    const voicegroup = new GbaAddressSpace(rom.size).tryToOffset(song.header!.voicegroup)!

    let readable = 0
    for (let voice = 0; voice < 128; voice += 1) {
      if (resolveVoice(rom, voicegroup, voice, 60)) readable += 1
    }
    expect(readable).toBeGreaterThan(8)
  })
})
