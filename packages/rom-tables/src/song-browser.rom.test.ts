import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { resolveAnchoredOffsets } from './anchors'
import { RomTableReader } from './index'
import { SongTableReader, songCategory } from './song-browser'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The browser exists so that audio stops being reachable only through whatever
 * happens to reference it. These assertions are about coverage: every slot
 * listed, every category represented, and the reserved slots reported as
 * reserved rather than quietly omitted.
 */
describe.skipIf(!romPath)('song browser', () => {
  let rom: RomImage
  let reader: SongTableReader

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const profile = resolveAnchoredOffsets(
      rom,
      EMERALD_US_TABLE_PROFILE,
      EMERALD_US_TABLE_PROFILE.anchors ?? {}
    ).value
    reader = new SongTableReader(
      rom,
      new RomTableReader(rom, profile.tables.songs),
      profile.songDetails!
    )
  })

  it('lists every slot in the table', () => {
    const page = reader.list({ search: '', offset: 0, limit: 1000 })

    expect(page.total).toBe(610)
    expect(page.items).toHaveLength(610)
  })

  it('categorises slots by what they are for', () => {
    const page = reader.list({ search: '', offset: 0, limit: 1000 })
    const counts = new Map<string, number>()
    for (const item of page.items) {
      const badge = item.badges?.[0] ?? '?'
      counts.set(badge, (counts.get(badge) ?? 0) + 1)
    }

    // From pokeemerald's song_table.inc: 210 `mus_` symbols, 269 `se_`, 51
    // `ph_`, 80 `dummy_song_header`. `mus_dummy` is a reserved slot despite its
    // prefix, which is why music is 209 and reserved is 81.
    expect(counts.get('Music')).toBe(209)
    expect(counts.get('Sound effect')).toBe(269)
    expect(counts.get('Phoneme')).toBe(51)
    expect(counts.get('Unused')).toBe(81)
    expect(209 + 269 + 51 + 81).toBe(610)
  })

  it('reaches the sound effects and fanfares nothing else links to', () => {
    const page = reader.list({ search: '', offset: 0, limit: 1000 })
    const labels = new Set(page.items.map((item) => item.label))

    // A move effect, a fanfare, and a victory theme: none of these are
    // reachable from a map header, a trainer, or a species.
    expect(labels.has('M Thunderbolt')).toBe(true)
    expect(labels.has('Level Up')).toBe(true)
    expect(labels.has('Obtain Badge')).toBe(true)
    expect(labels.has('Victory Gym Leader')).toBe(true)
  })

  it('searches by name, symbol, category and id', () => {
    // The base table can only match fields the ROM stores, and a song slot
    // stores no text, so search has to be done by the reader itself.
    const byName = reader.list({ search: 'thunderbolt', offset: 0, limit: 10 })
    expect(byName.total).toBe(2)
    expect(byName.items.map((item) => item.label)).toEqual(['M Thunderbolt', 'M Thunderbolt2'])

    const bySymbol = reader.list({ search: 'mus_route104', offset: 0, limit: 10 })
    expect(bySymbol.items[0]?.id).toBe('songs:401')

    const byId = reader.list({ search: '401', offset: 0, limit: 10 })
    expect(byId.items.some((item) => item.id === 'songs:401')).toBe(true)

    const byCategory = reader.list({ search: 'phoneme', offset: 0, limit: 5 })
    expect(byCategory.total).toBe(51)
  })

  it('pages without losing the filter', () => {
    const first = reader.list({ search: 'encounter', offset: 0, limit: 3 })
    const second = reader.list({ search: 'encounter', offset: 3, limit: 3 })

    expect(first.total).toBe(second.total)
    expect(first.items).toHaveLength(3)
    expect(first.items[0]?.id).not.toBe(second.items[0]?.id)
  })

  it('describes a music slot with its real structure', () => {
    const entity = reader.readEntityById('songs:401')

    expect(entity.values.symbol).toBe('mus_route104')
    expect(entity.values.category).toBe('Music')
    expect(entity.values.playable).toBe(true)
    expect(entity.values.songAudioId).toBe(401)
    expect(entity.values.trackCount).toBe(10)
    expect(entity.values.tempo).toBe(128)
    expect(Number(entity.values.loopBeats)).toBeCloseTo(88, 0)
    expect(Number(entity.values.noteCount)).toBeGreaterThan(500)
  })

  it('reports a reserved slot as unplayable instead of hiding it', () => {
    const entity = reader.readEntityById('songs:300')

    expect(entity.values.category).toBe('Unused')
    expect(entity.values.playable).toBe(false)
    expect(entity.values.songAudioId).toBe(-1)
    expect(entity.values.trackCount).toBe(0)
  })

  it('classifies symbols by prefix', () => {
    expect(songCategory('mus_route104')).toBe('Music')
    expect(songCategory('se_m_thunderbolt')).toBe('Sound effect')
    expect(songCategory('ph_nurse_solo')).toBe('Phoneme')
    expect(songCategory('dummy_song_header')).toBe('Unused')
    expect(songCategory('mus_dummy')).toBe('Unused')
    expect(songCategory(undefined)).toBe('Unused')
  })
})
