import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { readSong } from '@gen3/rom-audio'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { resolveAnchoredOffsets } from './anchors'
import { readSongAudio, songLabel, type SongDetailsDefinition } from './songs'

const romPath = process.env['GEN3_EMERALD_ROM']

function resolveSongDetails(rom: RomImage): SongDetailsDefinition {
  const resolved = resolveAnchoredOffsets(
    rom,
    EMERALD_US_TABLE_PROFILE,
    EMERALD_US_TABLE_PROFILE.anchors ?? {}
  ).value
  const details = resolved.songDetails
  if (!details) throw new Error('The Emerald profile defines no song details')
  return details
}

describe.skipIf(!romPath)('song names and rendering against a local ROM', () => {
  let rom: RomImage
  let details: SongDetailsDefinition

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    details = resolveSongDetails(rom)
  })

  /**
   * The alignment check that matters.
   *
   * pokeemerald's song_table.inc and the ROM's table are two independent
   * descriptions of the same 610 slots. If they agree on where the unplayable
   * slots are, the names line up with the songs; if they are off by even one,
   * every label in the app would name the wrong track.
   */
  it('aligns the name list with the ROM slot for slot', () => {
    expect(details.symbols).toHaveLength(details.slotCount)
    expect(details.tableOffset).toBe(0x006b_49f0)

    // Two dummy symbols exist: slot 0 is `mus_dummy` and the reserved middle
    // block is `dummy_song_header`. Both are unplayable.
    const dummyNames = new Set(['mus_dummy', 'dummy_song_header'])
    const namedDummies: number[] = []
    const unplayable: number[] = []
    for (let songId = 0; songId < details.slotCount; songId += 1) {
      if (dummyNames.has(details.symbols[songId])) namedDummies.push(songId)
      if (readSong(rom, details.tableOffset, songId).header === null) unplayable.push(songId)
    }

    expect(unplayable).toEqual(namedDummies)
    expect(namedDummies).toHaveLength(81)
  })

  it('names the songs it renders', () => {
    expect(details.symbols[0]).toBe('mus_dummy')
    expect(details.symbols[350]).toBe('mus_littleroot_test')
    expect(details.symbols[400]).toBe('mus_poke_center')
    expect(songLabel(details, 400)).toBe('Poke Center')
  })

  it('renders a playable WAV with its metadata', () => {
    const audio = readSongAudio(rom, details, 400, 5)

    expect(audio).not.toBeNull()
    expect(audio?.label).toBe('Poke Center')
    expect(audio?.trackCount).toBeGreaterThan(2)
    expect(audio?.beatsPerMinute).toBeGreaterThan(0)
    expect(audio?.notesRendered).toBeGreaterThan(0)
    // A real RIFF header, not an empty buffer.
    expect(atob(audio?.wavBase64.slice(0, 8) ?? '').startsWith('RIFF')).toBe(true)
  })

  it('renders a whole loop by default, not a fixed window', () => {
    // Route 104's loop is 88 beats, which runs past any thirty-second cap.
    const audio = readSongAudio(rom, details, 401)

    expect(audio).not.toBeNull()
    expect(audio!.loopSeconds).toBeGreaterThan(40)
    expect(audio!.durationSeconds).toBeGreaterThanOrEqual(audio!.loopSeconds)
    expect(audio!.truncated).toBe(false)
  })

  it('still honours an explicit length, and reports it as short', () => {
    const audio = readSongAudio(rom, details, 401, 5)

    expect(audio!.durationSeconds).toBeLessThan(8)
    expect(audio!.truncated).toBe(true)
  })

  it('renders with either interpolation mode', () => {
    const linear = readSongAudio(rom, details, 401, 4, 'linear')
    const hardware = readSongAudio(rom, details, 401, 4, 'hardware')

    expect(linear?.notesRendered).toBe(hardware?.notesRendered)
    // Same notes, different samples: truncation is audibly rougher than a lerp.
    expect(linear?.wavBase64).not.toBe(hardware?.wavBase64)
  })

  it('reports the reserved slots as having nothing to play', () => {
    expect(readSongAudio(rom, details, 0, 2)).toBeNull()
    expect(readSongAudio(rom, details, 300, 2)).toBeNull()
    expect(readSongAudio(rom, details, details.slotCount, 2)).toBeNull()
  })
})
