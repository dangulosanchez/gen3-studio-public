import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import {
  TONE_DATA_SIZE,
  TONE_TYPE_CGB_MASK,
  TONE_TYPE_FIXED_FREQUENCY,
  TONE_TYPE_KEY_SPLIT,
  TONE_TYPE_PERCUSSION,
  TONE_TYPE_REVERSED,
  readToneData,
  resolveVoice
} from '@gen3/rom-audio'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import {
  EMERALD_US_VOICEGROUPS,
  voicegroupEntryName,
  voicegroupName,
  voicegroupNamingAt
} from './profiles/emerald-us-voicegroups'
import { resolveAnchoredOffsets } from './anchors'
import { listVoicegroups, readVoice } from './voicegroups'
import type { SongDetailsDefinition } from './songs'

const romPath = process.env['GEN3_EMERALD_ROM']

/** Littleroot Town. Its bank is the worked example the mapping is judged on. */
const LITTLEROOT_SONG_ID = 350
const LITTLEROOT_VOICEGROUP = 0x0867d528

type ExpectedKind = 'percussion' | 'keySplit' | 'square1' | 'square2' | 'wave' | 'noise' | 'sampled'

/**
 * What a name claims the entry is, so the ROM can be asked whether it agrees.
 *
 * The point of the exercise is that a name is checkable: "Flute" claims a
 * sampled voice, "Square 2 (50% duty)" claims CGB channel two, and a bank
 * mapped to the wrong address would disagree within a handful of entries.
 */
function kindClaimedBy(name: string): ExpectedKind {
  if (name.endsWith('drum kit')) return 'percussion'
  if (name.includes('(key split)')) return 'keySplit'
  if (name.startsWith('Square 1')) return 'square1'
  if (name.startsWith('Square 2')) return 'square2'
  if (name.startsWith('Programmable wave')) return 'wave'
  if (name === 'Noise') return 'noise'
  return 'sampled'
}

function kindOfType(type: number): ExpectedKind | 'unsupported' {
  if ((type & TONE_TYPE_PERCUSSION) !== 0) return 'percussion'
  if ((type & TONE_TYPE_KEY_SPLIT) !== 0) return 'keySplit'
  const cgb = type & TONE_TYPE_CGB_MASK
  if (cgb === 0) return 'sampled'
  if (cgb === 1) return 'square1'
  if (cgb === 2) return 'square2'
  if (cgb === 3) return 'wave'
  if (cgb === 4) return 'noise'
  return 'unsupported'
}

describe.runIf(romPath)('voicegroup names', () => {
  let rom: RomImage
  let details: SongDetailsDefinition

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    details = resolveAnchoredOffsets(
      rom,
      EMERALD_US_TABLE_PROFILE,
      EMERALD_US_TABLE_PROFILE.anchors ?? {}
    ).value.songDetails as SongDetailsDefinition
  })

  it('names every voicegroup a song selects', () => {
    const groups = listVoicegroups(rom, details)
    const unnamed = groups.filter((group) => voicegroupNamingAt(group.address) === null)

    expect(groups).toHaveLength(176)
    // Ambiguity would have shown up as a voicegroup left without a name. None is.
    expect(unnamed).toEqual([])
  })

  /**
   * Addresses have to be distinct or the lookup silently answers for a
   * neighbour. Drum kits make this worth asserting rather than assuming: their
   * symbol sits a whole octave of entries before their data.
   */
  it('gives every voicegroup its own address', () => {
    const addresses = new Set(EMERALD_US_VOICEGROUPS.map((group) => group.address))

    expect(EMERALD_US_VOICEGROUPS.length).toBe(195)
    expect(addresses.size).toBe(EMERALD_US_VOICEGROUPS.length)
  })

  /**
   * The whole mapping, entry by entry, against the ROM's own type bytes.
   *
   * This is the test that would fail if the region had been located one
   * voicegroup out: names and bytes would part company almost immediately.
   */
  it('agrees with the ROM about what each of the 20594 entries is', () => {
    const disagreements: string[] = []
    let checked = 0

    for (const group of EMERALD_US_VOICEGROUPS) {
      const offset = group.address - GBA_ROM_BASE
      for (let index = 0; index < group.entries.length; index += 1) {
        const voice = group.firstVoice + index
        const tone = readToneData(rom, offset + voice * TONE_DATA_SIZE)
        const name = group.entries[index]
        checked += 1

        if (kindOfType(tone.type) !== kindClaimedBy(name)) {
          disagreements.push(
            `${group.symbol}[${voice}] is named "${name}" but type 0x${tone.type.toString(16)}`
          )
          continue
        }
        if (kindClaimedBy(name) !== 'sampled') continue

        // Two flags only a sampled voice carries, and both change how it plays.
        const fixed = (tone.type & TONE_TYPE_FIXED_FREQUENCY) !== 0
        const reversed = (tone.type & TONE_TYPE_REVERSED) !== 0
        if (fixed !== name.includes('fixed pitch')) {
          disagreements.push(`${group.symbol}[${voice}] "${name}" fixed-pitch flag is ${fixed}`)
        }
        if (reversed !== name.includes('reversed')) {
          disagreements.push(`${group.symbol}[${voice}] "${name}" reversed flag is ${reversed}`)
        }
      }
    }

    expect(checked).toBe(20594)
    expect(disagreements).toEqual([])
  })

  /**
   * Every nested voicegroup a name promises is really reachable.
   *
   * A key split or a percussion entry is a pointer, so "Strings (key split)" is
   * a claim about where that pointer leads. `resolveVoice` follows it the way
   * the mixer does.
   */
  it('resolves every key split and percussion entry through its indirection', () => {
    const failures: string[] = []
    let indirections = 0

    for (const group of EMERALD_US_VOICEGROUPS) {
      const offset = group.address - GBA_ROM_BASE
      for (let index = 0; index < group.entries.length; index += 1) {
        const claimed = kindClaimedBy(group.entries[index])
        if (claimed !== 'keySplit' && claimed !== 'percussion') continue

        indirections += 1
        const voice = group.firstVoice + index
        const resolved = resolveVoice(rom, offset, voice, 60)
        if (!resolved) {
          failures.push(`${group.symbol}[${voice}] does not resolve`)
        } else if (resolved.indirection !== claimed) {
          failures.push(`${group.symbol}[${voice}] resolved as ${resolved.indirection}`)
        }
      }
    }

    expect(indirections).toBe(588)
    expect(failures).toEqual([])
  })

  describe('Littleroot Town', () => {
    let offset: number

    beforeAll(() => {
      const group = listVoicegroups(rom, details).find((entry) =>
        entry.songIds.includes(LITTLEROOT_SONG_ID)
      )
      expect(group?.address).toBe(LITTLEROOT_VOICEGROUP)
      offset = group!.offset
    })

    it('is the bank pokeemerald calls littleroot_test', () => {
      expect(voicegroupName(LITTLEROOT_VOICEGROUP)).toBe('Littleroot Test')
      expect(voicegroupNamingAt(LITTLEROOT_VOICEGROUP)?.symbol).toBe('littleroot_test')
    })

    it('calls voice 0 a drum kit and voice 1 a key split, as the ROM does', () => {
      expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP, 0)).toBe('R/S drum kit')
      expect(readVoice(rom, offset, 0).typeFlags).toContain('percussion')

      expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP, 1)).toBe('Piano (key split)')
      expect(readVoice(rom, offset, 1).typeFlags).toContain('key split')

      expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP, 48)).toBe('Strings (key split)')
      expect(readVoice(rom, offset, 48).typeFlags).toContain('key split')
    })

    it('puts the chip voices on the channels the ROM puts them on', () => {
      expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP, 4)).toBe('Square 2 (50% duty)')
      expect(readVoice(rom, offset, 4).kind).toBe('square2')

      expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP, 5)).toBe('Square 1 (50% duty)')
      expect(readVoice(rom, offset, 5).kind).toBe('square1')
    })

    /**
     * The measurement this mapping was most at risk of contradicting.
     *
     * Voice 35 is played across keys 34 to 60 — a bass line by shape alone. If
     * the names said it was anything else, the mapping would be wrong, and no
     * amount of matching bytes elsewhere would rescue it.
     */
    it('calls voice 35 a bass, which is what the song plays it as', () => {
      const name = voicegroupEntryName(LITTLEROOT_VOICEGROUP, 35)

      expect(name).toBe('Fretless bass')
      expect(name).toMatch(/bass/iu)

      const voice = readVoice(rom, offset, 35)
      expect(voice.kind).toBe('directSound')
      expect(voice.typeFlags).toEqual([])
      expect(voice.sampleRate).toBeGreaterThan(0)
    })

    /**
     * Its drum kit is a real kit, keyed by MIDI note.
     *
     * The song strikes key 54 and nothing else, and 54 is the kit's tambourine
     * — which is only answerable because a kit's entries are indexed from its
     * `firstVoice` rather than from zero.
     */
    it('reaches the tambourine the song actually strikes', () => {
      // The kit is wherever voice 0's pointer leads; the name is not consulted.
      const kit = voicegroupNamingAt(rom.readU32LE(offset + 4) >>> 0)

      expect(kit?.symbol).toBe('rs_drumset')
      expect(kit?.firstVoice).toBe(36)
      expect(voicegroupEntryName(kit!.address, 36)).toBe('Kick drum (fixed pitch)')
      expect(voicegroupEntryName(kit!.address, 54)).toBe('Tambourine (fixed pitch)')

      // And that is the entry the mixer picks for a note on key 54.
      const struck = resolveVoice(rom, offset, 0, 54)
      expect(struck?.indirection).toBe('percussion')
      expect(struck?.toneOffset).toBe(kit!.address - GBA_ROM_BASE + 54 * TONE_DATA_SIZE)
    })
  })

  /**
   * Where the flute is.
   *
   * The instrument that started this: findable by name now, in 78 of the 195
   * banks, always at entry 73 of the ones that carry it.
   */
  it('finds the flute, at entry 73 of Route 101 among others', () => {
    const withFlute = EMERALD_US_VOICEGROUPS.filter((group) => group.entries.includes('Flute'))

    expect(withFlute.length).toBeGreaterThanOrEqual(70)
    expect(voicegroupEntryName(0x08677528, 73)).toBe('Flute')
    expect(voicegroupName(0x08677528)).toBe('Route101')

    const route101 = voicegroupNamingAt(0x08677528)!
    const flute = readVoice(rom, route101.address - GBA_ROM_BASE, 73)
    expect(flute.kind).toBe('directSound')
    expect(flute.sampleRate).toBeGreaterThan(0)
    expect(flute.sampleCount).toBeGreaterThan(0)

    // Every bank that claims one claims it in the same slot, which is what makes
    // "entry 73 is the flute" a usable default rather than a coincidence.
    expect(withFlute.every((group) => group.entries[73] === 'Flute')).toBe(true)
  })

  /**
   * A voicegroup ends where pokeemerald says it ends.
   *
   * MP2K would happily index past it into the next bank's bytes, so a name for
   * such an index would be a name for somebody else's instrument.
   */
  it('refuses to name an index past the end of a bank', () => {
    const littleroot = voicegroupNamingAt(LITTLEROOT_VOICEGROUP)!

    expect(littleroot.entries).toHaveLength(84)
    expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP, 83)).not.toBeNull()
    expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP, 84)).toBeNull()
    expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP, 127)).toBeNull()

    // A drum kit runs out at the bottom as well as at the top.
    const kit = EMERALD_US_VOICEGROUPS.find((group) => group.symbol === 'rs_drumset')!
    expect(voicegroupEntryName(kit.address, 0)).toBeNull()
    expect(voicegroupEntryName(kit.address, 35)).toBeNull()
    expect(voicegroupEntryName(kit.address, 36)).not.toBeNull()
  })

  it('says nothing about an address that is not a voicegroup', () => {
    expect(voicegroupNamingAt(0x08000000)).toBeNull()
    expect(voicegroupName(LITTLEROOT_VOICEGROUP + 12)).toBeNull()
    expect(voicegroupEntryName(LITTLEROOT_VOICEGROUP + 12, 0)).toBeNull()
  })
})
