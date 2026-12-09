import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { resolveAnchoredOffsets } from './anchors'
import { listVoicegroups, readVoice, readVoicePreview } from './voicegroups'
import type { SongDetailsDefinition } from './songs'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('voicegroups', () => {
  let rom: RomImage
  let details: SongDetailsDefinition
  let route104Offset: number
  let route104Address: number

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const profile = resolveAnchoredOffsets(
      rom,
      EMERALD_US_TABLE_PROFILE,
      EMERALD_US_TABLE_PROFILE.anchors ?? {}
    ).value
    details = profile.songDetails!
    const group = listVoicegroups(rom, details).find((entry) => entry.songIds.includes(401))!
    route104Offset = group.offset
    route104Address = group.address
  })

  it('derives the voicegroups songs actually reference', () => {
    const groups = listVoicegroups(rom, details)

    // No table of voicegroups exists; the list is collected from song headers.
    expect(groups.length).toBeGreaterThan(150)
    expect(groups.every((group) => group.songIds.length > 0)).toBe(true)
    // Sorted by how many songs use them.
    expect(groups[0].songIds.length).toBeGreaterThanOrEqual(groups[1].songIds.length)
  })

  /**
   * Every slot of every voicegroup parses, because unused ones hold a repeated
   * placeholder. Counting readable slots would report 128 everywhere and mean
   * nothing, so the count is of *distinct* entries.
   */
  it('counts distinct instruments rather than readable slots', () => {
    const groups = listVoicegroups(rom, details)

    expect(groups.every((group) => group.voiceCount <= 128)).toBe(true)
    expect(groups.some((group) => group.voiceCount < 40)).toBe(true)
  })

  it('reads the parts of a voice nothing else surfaced', () => {
    // Route 104's trumpet is a key split: one voice spanning several samples.
    const trumpet = readVoice(rom, route104Offset, 56)
    expect(trumpet.kind).toBe('directSound')
    expect(trumpet.typeFlags).toContain('key split')
    expect(trumpet.sampleRate).toBeGreaterThan(1000)
    expect(trumpet.release).toBeGreaterThanOrEqual(0)

    // The programmable wave voice is the only place a waveform is visible.
    const wave = readVoice(rom, route104Offset, 81)
    expect(wave.kind).toBe('wave')
    expect(wave.waveTable).toHaveLength(32)
    expect(wave.waveTable?.every((step) => step >= 0 && step <= 15)).toBe(true)

    const noise = readVoice(rom, route104Offset, 127)
    expect(noise.kind).toBe('noise')
    expect(noise.waveTable).toBeNull()
  })

  it('renders an audible preview for a sampled voice', () => {
    const preview = readVoicePreview(rom, route104Address, 56)

    expect(preview).not.toBeNull()
    expect(preview?.notesRendered).toBe(4)
    expect(preview?.durationSeconds).toBeGreaterThan(1)
    expect(atob(preview!.wavBase64.slice(0, 8)).startsWith('RIFF')).toBe(true)
  })

  it('previews a CGB voice too, not only sampled ones', () => {
    const square = readVoicePreview(rom, route104Address, 80)

    expect(square).not.toBeNull()
    expect(square?.notesRendered).toBe(4)
  })
})
