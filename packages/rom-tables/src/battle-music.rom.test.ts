import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { resolveAnchoredOffsets } from './anchors'
import { readSongAudio } from './songs'
import { RomTableReader } from './index'
import { TrainerTableReader } from './trainers'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Battle music is derived, not stored: `GetBattleBGM` switches on the trainer's
 * class. That makes the mapping a transcription from the decompilation, and a
 * transcription is exactly what needs a fixture — a wrong class id would send a
 * whole category of trainers to the wrong theme, silently.
 */
describe.skipIf(!romPath)('trainer battle music', () => {
  let rom: RomImage
  let profile: typeof EMERALD_US_TABLE_PROFILE
  let reader: TrainerTableReader

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    profile = resolveAnchoredOffsets(
      rom,
      EMERALD_US_TABLE_PROFILE,
      EMERALD_US_TABLE_PROFILE.anchors ?? {}
    ).value
    reader = new TrainerTableReader(
      rom,
      new RomTableReader(rom, profile.tables.trainers),
      profile.trainerDetails!
    )
  })

  const songFor = (trainerId: number): { song: number; label: string; name: string } => {
    const entity = reader.readEntityById(`trainers:${trainerId}`)
    return {
      song: Number(entity.values.battleMusicSongId),
      label: String(entity.values.battleMusic),
      name: String(entity.values.name)
    }
  }

  it('maps every special class to the song the engine names', () => {
    const music = profile.trainerDetails?.battleMusic
    expect(music).toBeDefined()
    expect(music?.fallback.songId).toBe(476) // mus_vs_trainer

    const symbols = profile.songDetails!.symbols
    expect(symbols[476]).toBe('mus_vs_trainer')
    expect(symbols[475]).toBe('mus_vs_aqua_magma')
    expect(symbols[483]).toBe('mus_vs_aqua_magma_leader')
    expect(symbols[477]).toBe('mus_vs_gym_leader')
    expect(symbols[478]).toBe('mus_vs_champion')
    expect(symbols[481]).toBe('mus_vs_rival')
    expect(symbols[482]).toBe('mus_vs_elite_four')
    expect(symbols[471]).toBe('mus_vs_frontier_brain')
  })

  it('gives every trainer in the table a resolvable battle song', () => {
    const total = profile.tables.trainers.entityCount
    const seen = new Set<number>()
    for (let trainerId = 1; trainerId < total; trainerId += 1) {
      const { song } = songFor(trainerId)
      expect(song, `trainer ${trainerId}`).toBeGreaterThanOrEqual(0)
      seen.add(song)
    }
    // A real table exercises more than just the fallback theme.
    expect(seen.size).toBeGreaterThan(4)
  })

  it('sends gym leaders, the champion and the Elite Four to their own themes', () => {
    const byLabel = new Map<string, number>()
    for (let trainerId = 1; trainerId < profile.tables.trainers.entityCount; trainerId += 1) {
      const { label } = songFor(trainerId)
      byLabel.set(label, (byLabel.get(label) ?? 0) + 1)
    }

    expect(byLabel.get('Gym Leader') ?? 0).toBeGreaterThan(0)
    expect(byLabel.get('Champion') ?? 0).toBeGreaterThan(0)
    expect(byLabel.get('Elite Four') ?? 0).toBeGreaterThan(0)
    expect(byLabel.get('Team Aqua / Magma') ?? 0).toBeGreaterThan(0)
    // Most trainers are ordinary.
    expect(byLabel.get('Trainer battle') ?? 0).toBeGreaterThan(500)
  })

  it('sends Wally to the ordinary theme despite his rival class', () => {
    const rivals: { name: string; label: string }[] = []
    for (let trainerId = 1; trainerId < profile.tables.trainers.entityCount; trainerId += 1) {
      const entity = reader.readEntityById(`trainers:${trainerId}`)
      if (Number(entity.values.classId) !== 0x32) continue
      rivals.push({ name: String(entity.values.name), label: String(entity.values.battleMusic) })
    }

    expect(rivals.length).toBeGreaterThan(0)
    for (const rival of rivals) {
      const expected = rival.name.trim().toUpperCase() === 'WALLY' ? 'Trainer battle' : 'Rival'
      expect(rival.label, `rival ${rival.name}`).toBe(expected)
    }
    // The exception only means something if Wally is actually in the table.
    expect(rivals.some((rival) => rival.name.trim().toUpperCase() === 'WALLY')).toBe(true)
  })

  it('renders playable audio for every distinct battle theme', () => {
    const music = profile.trainerDetails!.battleMusic!
    const songIds = new Set([
      music.fallback.songId,
      ...Object.values(music.byClassId).map((rule) => rule.songId),
      ...music.nameExceptions.map((rule) => rule.songId)
    ])

    for (const songId of songIds) {
      const audio = readSongAudio(rom, profile.songDetails!, songId, 2)
      expect(audio, `song ${songId}`).not.toBeNull()
      expect(audio?.notesRendered).toBeGreaterThan(0)
    }
  })
})
