import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { encodeGen3Text } from '@gen3/rom-text'
import {
  buildTextIndex,
  foldForSearch,
  measureStringStrictly,
  searchTextIndex,
  stringAt,
  type TextIndex
} from './text-index'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The ROM-wide string index.
 *
 * The addresses pinned here come from the reference build's own symbol table,
 * so a drift in the decoder, the plausibility rules, or the pointer scan shows
 * up as a named string that stopped being found rather than as a count that
 * moved.
 */
describe.skipIf(!romPath)('text index', () => {
  let rom: RomImage
  let index: TextIndex

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    index = buildTextIndex(rom)
  }, 120_000)

  it('finds the strings no script and no table row reaches', () => {
    // gText_Birch_BoyOrGirl. Nothing in the game's script data points here —
    // this is the main menu, which is why no editor could see it before.
    const boyOrGirl = stringAt(index, 0x2c_8bdd)
    expect(boyOrGirl?.text).toBe('Are you a boy?\nOr are you a girl?')

    // gText_Birch_Welcome, the first line of the speech.
    expect(stringAt(index, 0x2c_897b)?.text).toContain('Hi!')
  })

  it('finds battle text, which lives in its own table entirely', () => {
    const hits = searchTextIndex(index, 'super effective', { limit: 10 })
    expect(hits.some((hit) => hit.text === 'It’s super effective!')).toBe(true)
  })

  it('searches without caring about case or the ROM’s accents', () => {
    // The ROM holds "POKéMON LEAGUE"; nobody types the accent.
    const hits = searchTextIndex(index, 'pokemon league', { limit: 5 })
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]?.text).toContain('POKéMON LEAGUE')
    expect(foldForSearch('POKéMON’s “LEAGUE”')).toBe('pokemon\'s "league"')
  })

  it('rejects graphics that happen to decode as accented capitals', () => {
    // Every candidate offset is one some word in the ROM addresses, so the
    // decoder alone is not the filter — the core-character share is.
    const accented = index.strings.filter((entry) =>
      /^[ÀÁÂÇÈÉÊËÌÎÏÒÓÔŒÙÚÛÑß:]{6,}$/.test(entry.text)
    )
    expect(accented).toEqual([])
  })

  it('never indexes the header or the interrupt vectors', () => {
    expect(index.strings.every((entry) => entry.offset >= 0x200)).toBe(true)
    expect(measureStringStrictly(rom, 0x02)).toBeNull()
  })

  it('flags a string that begins inside another rather than dropping it', () => {
    const interior = index.strings.filter((entry) => entry.interior)
    expect(interior.length).toBeGreaterThan(0)

    // And they stay out of search results unless asked for.
    const visible = searchTextIndex(index, '', { limit: 100_000 })
    expect(visible.every((entry) => !entry.interior)).toBe(true)
  })

  it('separates aligned referrers from the unaligned windows it also counts', () => {
    const newGame = searchTextIndex(index, 'NEW GAME', { limit: 1 })[0]
    expect(newGame).toBeDefined()
    expect(newGame!.alignedReferrers).toBeGreaterThan(0)
    expect(newGame!.referrers).toBeGreaterThanOrEqual(newGame!.alignedReferrers)
  })

  it('carries an editable form that survives a round trip', () => {
    // The display form cannot: `decodeGen3TextForDisplay` renders 0xFA, 0xFB
    // and 0xFE all as newlines, and `encodeGen3Text` refuses a literal newline
    // rather than guess which was meant. An editor handed the display text
    // would refuse every multi-line string in the game, which is most of them.
    const multiline = index.strings.filter((entry) => entry.text.includes('\n')).slice(0, 200)
    expect(multiline.length).toBeGreaterThan(50)

    for (const entry of multiline) {
      const reencoded = encodeGen3Text(entry.source, { terminate: true })
      expect(Array.from(reencoded)).toEqual(
        Array.from(rom.readBytes(entry.offset, entry.byteLength))
      )
    }
  })

  it('refuses the display form, which is why the editable one exists', () => {
    const multiline = index.strings.find((entry) => entry.text.includes('\n'))
    expect(multiline).toBeDefined()
    expect(() => encodeGen3Text(multiline!.text, { terminate: true })).toThrow()
  })

  it('indexes the whole game in one pass, not one per string', () => {
    expect(index.strings.length).toBeGreaterThan(10_000)
    expect(index.candidates).toBeGreaterThan(index.strings.length)
  })
})
