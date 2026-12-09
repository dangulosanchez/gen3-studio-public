import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { resolveAnchoredOffsets } from './anchors'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { renderSpeciesFrontSprite, type SpeciesSpriteTables } from './species-sprite'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The standalone front-sprite renderer, against real sprite tables.
 *
 * Encounter rows use this rather than building a whole species entity, so it
 * has to produce the same picture on its own.
 *
 * The offsets are resolved through the anchor map first, exactly as the handler
 * does. Point `GEN3_EMERALD_ROM` at a hack that has relocated its graphics and
 * these still have to pass; reading the profile's raw offsets there returns 411
 * blanks.
 */
describe.skipIf(!romPath)('rendering a species front sprite', () => {
  let rom: RomImage
  let sprites: SpeciesSpriteTables

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const anchors = EMERALD_US_TABLE_PROFILE.anchors
    const resolved = anchors
      ? resolveAnchoredOffsets(rom, EMERALD_US_TABLE_PROFILE, anchors).value
      : EMERALD_US_TABLE_PROFILE
    sprites = resolved.speciesDetails!.sprites
  })

  it('renders Bulbasaur as a PNG data URL', () => {
    const image = renderSpeciesFrontSprite(rom, sprites, 1)

    expect(image.startsWith('data:image/png;base64,')).toBe(true)
    // A 64x64 four-bit sprite is never a handful of bytes once encoded.
    expect(image.length).toBeGreaterThan(500)
  })

  it('gives different species different pictures', () => {
    const bulbasaur = renderSpeciesFrontSprite(rom, sprites, 1)
    const pikachu = renderSpeciesFrontSprite(rom, sprites, 25)

    expect(pikachu).not.toBe(bulbasaur)
    expect(pikachu.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('renders every species an encounter table can name', () => {
    // Wild slots hold a raw u16, and a blank portrait in the middle of a list
    // is exactly the kind of thing that goes unnoticed.
    let blank = 0
    for (let species = 1; species <= 411; species += 1) {
      if (!renderSpeciesFrontSprite(rom, sprites, species)) blank += 1
    }

    expect(blank).toBe(0)
  })

  it('answers with an empty string rather than throwing on a bad id', () => {
    // Out of range for the pointer table entirely.
    expect(renderSpeciesFrontSprite(rom, sprites, 0xffff)).toBe('')
  })
})
