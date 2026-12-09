import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { resolveAnchoredOffsets } from './anchors'
import { readSongAudio } from './songs'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The encounter-music mapping is the one piece of this feature that cannot be
 * read from the ROM: the engine resolves it in a switch statement, so the table
 * is transcribed from the decompilation. That makes it exactly the kind of claim
 * that needs a fixture — a transcription error would silently play the wrong
 * theme for a whole class of trainers.
 */
const EXPECTED_SYMBOLS = [
  'mus_encounter_male',
  'mus_encounter_female',
  'mus_encounter_girl',
  'mus_encounter_suspicious',
  'mus_encounter_intense',
  'mus_encounter_cool',
  'mus_encounter_aqua',
  'mus_encounter_magma',
  'mus_encounter_swimmer',
  'mus_encounter_twins',
  'mus_encounter_elite_four',
  'mus_encounter_hiker',
  'mus_encounter_interviewer',
  'mus_encounter_rich'
]

describe.skipIf(!romPath)('trainer encounter music', () => {
  let rom: RomImage
  let profile: typeof EMERALD_US_TABLE_PROFILE

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    profile = resolveAnchoredOffsets(
      rom,
      EMERALD_US_TABLE_PROFILE,
      EMERALD_US_TABLE_PROFILE.anchors ?? {}
    ).value
  })

  it('maps every encounter-music id to the song the engine names', () => {
    const songs = profile.songDetails
    const songIds = profile.trainerDetails?.encounterMusicSongIds
    expect(songs).toBeDefined()
    expect(songIds).toHaveLength(EXPECTED_SYMBOLS.length)

    songIds?.forEach((songId, index) => {
      expect(songs?.symbols[songId], `encounter music ${index}`).toBe(EXPECTED_SYMBOLS[index])
    })
  })

  it('has a label for every mapped id', () => {
    expect(profile.trainerDetails?.encounterMusicLabels).toHaveLength(EXPECTED_SYMBOLS.length)
  })

  it('renders playable audio for every encounter theme', () => {
    const songs = profile.songDetails
    for (const songId of profile.trainerDetails?.encounterMusicSongIds ?? []) {
      const audio = readSongAudio(rom, songs!, songId, 2)
      expect(audio, `song ${songId}`).not.toBeNull()
      expect(audio?.trackCount).toBeGreaterThan(1)
      expect(audio?.notesRendered).toBeGreaterThan(0)
    }
  })
})
