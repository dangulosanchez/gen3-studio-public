import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { readTrainerAssets, readTrainerFieldChoices } from './trainer-editor-assets'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('trainer editor assets from a real ROM', () => {
  let rom: RomImage
  const sources = {
    trainerDetails: EMERALD_US_TABLE_PROFILE.trainerDetails,
    itemDetails: EMERALD_US_TABLE_PROFILE.itemDetails,
    speciesSprites: EMERALD_US_TABLE_PROFILE.speciesDetails?.sprites
  }

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('renders a picture for a species the record does not contain', () => {
    // The point of the channel: Gardevoir is reachable by id alone, without
    // opening any trainer that happens to own one.
    const assets = readTrainerAssets(rom, sources, {
      speciesIds: [1, 394],
      itemIds: [13, 139],
      portraitIds: [0, 32]
    })
    expect(assets.species.map((entry) => entry.id)).toEqual([1, 394])
    for (const entry of [...assets.species, ...assets.items, ...assets.portraits]) {
      expect(entry.image, `graphic ${entry.id}`).toMatch(/^data:image\/png;base64,/u)
    }
    // Two different species must not render the same picture — a stale-cache
    // bug would pass every other assertion here.
    expect(assets.species[0]?.image).not.toBe(assets.species[1]?.image)
  })

  it('collapses duplicates and keeps request order', () => {
    const assets = readTrainerAssets(rom, sources, {
      speciesIds: [74, 74, 320, 74],
      itemIds: [],
      portraitIds: []
    })
    expect(assets.species.map((entry) => entry.id)).toEqual([74, 320])
  })

  it('answers with a blank image rather than failing on an unreadable id', () => {
    const assets = readTrainerAssets(rom, sources, {
      speciesIds: [0xffff],
      itemIds: [0xffff],
      portraitIds: [0xffff]
    })
    expect(assets.species[0]?.image).toBe('')
    expect(assets.items[0]?.image).toBe('')
    expect(assets.portraits[0]?.image).toBe('')
  })

  it('names every trainer class and encounter-music id in range', () => {
    const choices = readTrainerFieldChoices(rom, EMERALD_US_TABLE_PROFILE.trainerDetails!)
    expect(choices.classes.length).toBe(
      EMERALD_US_TABLE_PROFILE.trainerDetails!.classNames.entryCount
    )
    expect(choices.classes[32]).toEqual({ value: 32, label: 'LEADER' })
    // Six classes are spelled with the PKMN ligature glyphs; a picker that
    // showed the codec's {53}{54} escapes would be unreadable.
    expect(choices.classes[50]).toEqual({ value: 50, label: 'PKMN TRAINER' })
    expect(choices.classes.some((choice) => choice.label.includes('{'))).toBe(false)
    expect(choices.encounterMusic.length).toBeGreaterThan(0)
    // Every id in range stays representable, so a picker can always show what
    // the ROM actually holds.
    expect(choices.classes.every((choice) => choice.label.length > 0)).toBe(true)
    expect(choices.classes.map((choice) => choice.value)).toEqual(
      choices.classes.map((_, index) => index)
    )
  })

  it('names the AI bits and measures the portrait table', () => {
    const choices = readTrainerFieldChoices(rom, EMERALD_US_TABLE_PROFILE.trainerDetails!)

    // battle_ai.h: ten low bits plus three high ones.
    expect(choices.aiFlags).toHaveLength(13)
    expect(choices.aiFlags[0]).toEqual({ value: 0, label: 'Check bad move' })
    // Distinct from the trainer's own doubleBattle flag, which the same panel
    // also shows — identical labels beside each other would read as a bug.
    expect(choices.aiFlags[7]).toEqual({ value: 7, label: 'Double-battle tactics' })
    expect(choices.aiFlags.at(-1)).toEqual({ value: 31, label: 'First battle' })

    // Measured from the gap between the graphics and palette tables, not
    // assumed. TRAINER_PIC_RS_MAY is 92, so 93 is the whole table — and id 93
    // renders blank, which is what makes the boundary checkable.
    expect(choices.portraitCount).toBe(93)
    const portraits = EMERALD_US_TABLE_PROFILE.trainerDetails!.portraits
    const rendered = readTrainerAssets(
      rom,
      { trainerDetails: EMERALD_US_TABLE_PROFILE.trainerDetails },
      {
        speciesIds: [],
        itemIds: [],
        portraitIds: Array.from({ length: choices.portraitCount + 1 }, (_, id) => id)
      }
    ).portraits
    expect(rendered.filter((entry) => entry.image === '')).toEqual([
      { id: choices.portraitCount, image: '' }
    ])
    expect(portraits.tableStride).toBe(8)
  })
})
