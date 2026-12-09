import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { objectSpriteSchema } from '@gen3/contracts'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { ExpansionDocumentSession } from './expansion-sessions'
import { projectFacingSprites, projectSpriteGallery, romSpriteGallery } from './object-sprite-gallery'

/**
 * The Graphics field's picture grid, from both kinds of document.
 *
 * Read-only on both sides, so a real project is opened in place. Neither
 * function writes; `ExpansionDocumentSession.open` reads.
 */

const romPath = process.env['GEN3_EMERALD_ROM']
const projectRoot = process.env['GEN3_EXPANSION_PROJECT']

describe.skipIf(!romPath)('the sprite gallery of a ROM', () => {
  it('pictures every vanilla graphics id, one south frame each', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const gallery = romSpriteGallery(rom, EMERALD_US_MAP_PROFILE)

    for (const sprite of gallery) expect(() => objectSpriteSchema.parse(sprite)).not.toThrow()
    const ids = gallery.map((sprite) => sprite.graphicsId)
    expect(new Set(ids).size).toBe(ids.length)
    // 239 declared; a handful of vanilla ids are unreadable placeholders.
    expect(ids.length).toBeGreaterThan(220)
    expect(ids.length).toBeLessThanOrEqual(239)
    expect(gallery.every((sprite) => sprite.facing === 'south')).toBe(true)
    // Named from the ROM's own table, so a chooser with no field of names still says who.
    expect(gallery.find((sprite) => sprite.graphicsId === 0)?.label).toBe('Brendan Normal')
  })
})

describe.skipIf(!projectRoot || !existsSync(projectRoot))('the sprite gallery of a project', () => {
  it('pictures the declared sprites and leaves out the runtime slots', () => {
    const session = ExpansionDocumentSession.open(projectRoot as string)
    const gallery = projectSpriteGallery(session)

    for (const sprite of gallery) expect(() => objectSpriteSchema.parse(sprite)).not.toThrow()
    const ids = gallery.map((sprite) => sprite.graphicsId)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBeGreaterThan(300)
    expect(ids.some((id) => session.sprites.isRuntimeId(id))).toBe(false)
    // Every picture is named by the project's own constant for its id — including
    // the ones this hack added past vanilla's 239, which no curated list knows.
    for (const sprite of gallery) {
      expect(sprite.label?.startsWith('OBJ_EVENT_GFX_')).toBe(true)
      // Pokémon are named by the OBJ_EVENT_GFX_SPECIES macro, which no registry entry holds.
      if (sprite.graphicsId & (1 << 14)) continue
      expect(session.symbols.values.get(sprite.label as string)).toBe(sprite.graphicsId)
    }
    expect(gallery.some((sprite) => sprite.graphicsId >= 239)).toBe(true)
  })

  // The defect this lane found: on a project the single-sprite read refused
  // the session, so a person given a new sprite drew as an unknown marker.
  it('reads one sprite from all four sides, as the canvas asks', () => {
    const session = ExpansionDocumentSession.open(projectRoot as string)
    const facings = projectFacingSprites(session, 7).map((sprite) => sprite.facing)
    expect(facings.sort()).toEqual(['east', 'north', 'south', 'west'])
  })
})
