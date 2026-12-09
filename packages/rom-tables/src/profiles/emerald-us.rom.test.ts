import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  ItemTableReader,
  RomTableReader,
  SpeciesTableReader,
  TrainerTableReader,
  TypeTableReader
} from '../index'
import { EMERALD_US_TABLE_PROFILE } from './emerald-us'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('Emerald US data editors against a local ROM', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('passes every structural probe for every live CRUD table', () => {
    for (const definition of Object.values(EMERALD_US_TABLE_PROFILE.tables)) {
      const reader = new RomTableReader(rom, definition)
      expect(
        reader.runProbes().every((probe) => probe.passed),
        definition.editorId
      ).toBe(true)
    }
  })

  it('composes Bulbasaur tables, text, compatibility, and sprites', () => {
    const base = new RomTableReader(rom, EMERALD_US_TABLE_PROFILE.tables.species)
    const reader = new SpeciesTableReader(
      rom,
      base,
      EMERALD_US_TABLE_PROFILE.speciesDetails!,
      EMERALD_US_TABLE_PROFILE.typeGraphics
    )
    const values = reader.readEntityById('species:1').values

    expect(values).toMatchObject({
      speciesId: 1,
      nationalDex: 1,
      name: 'BULBASAUR',
      hp: 45,
      type1: '#12 · GRASS',
      type2: '#3 · POISON',
      commonItem: '#0 · None',
      rareItem: '#0 · None',
      noFlip: false,
      category: 'SEED',
      height: 7,
      weight: 69
    })
    expect(values.description).toContain('There is a seed on its back.')
    expect(values.evolutionRules).toContain('Slot 1: Level · parameter 16 → #2 · IVYSAUR')
    expect(values.levelUpMoves).toContain('Lv. 1: #33 · TACKLE')
    expect(values.machineMoves).toContain('TM06 · #92 · TOXIC')
    expect(values.frontSprite).toMatch(/^data:image\/png;base64,/u)
    expect(values.backShinySprite).toMatch(/^data:image\/png;base64,/u)
    expect(values.type1Icon).toMatch(/^data:image\/png;base64,/u)
    expect(values.evolution1Name).toBe('#2 · IVYSAUR')
    expect(values.evolution1Condition).toBe('Reach level 16')
    expect(values).toMatchObject({
      evolutionFamilySpeciesCount: 3,
      evolutionFamilyRelationshipCount: 2,
      evolutionPathCount: 1,
      evolutionPath1NodeCount: 3,
      evolutionPath1Node1Name: '#1 · BULBASAUR',
      evolutionPath1Node2Name: '#2 · IVYSAUR',
      evolutionPath1Node3Name: '#3 · VENUSAUR',
      evolutionPath1Step1Condition: 'Reach level 16',
      evolutionPath1Step1Editable: true,
      evolutionPath1Step2Condition: 'Reach level 32',
      evolutionPath1Step2Editable: false
    })

    const ivysaur = reader.readEntityById('species:2').values
    expect(ivysaur).toMatchObject({
      evolutionPath1Node1Name: '#1 · BULBASAUR',
      evolutionPath1Node2Name: '#2 · IVYSAUR',
      evolutionPath1Node3Name: '#3 · VENUSAUR',
      evolutionPath1Step1Editable: false,
      evolutionPath1Step2Editable: true
    })

    const eevee = reader.readEntityById('species:133').values
    expect(eevee).toMatchObject({
      evolutionFamilySpeciesCount: 6,
      evolutionFamilyRelationshipCount: 5,
      evolutionPathCount: 5
    })
    expect(
      Array.from({ length: 5 }, (_, offset) =>
        String(eevee[`evolutionPath${offset + 1}Node2Name`])
      ).sort()
    ).toEqual([
      '#134 · VAPOREON',
      '#135 · JOLTEON',
      '#136 · FLAREON',
      '#196 · ESPEON',
      '#197 · UMBREON'
    ])
  })

  it('reads the standalone legacy editors from their profile tables', () => {
    const expected = [
      ['types', 'types:0', 'name', 'NORMAL'],
      ['abilities', 'abilities:1', 'name', 'STENCH'],
      ['moves', 'moves:1', 'name', 'POUND'],
      ['items', 'items:1', 'name', 'MASTER BALL'],
      ['trainers', 'trainers:1', 'name', 'SAWYER'],
      ['trades', 'trades:0', 'nickname', 'DOTS']
    ] as const

    for (const [editorId, entityId, fieldKey, value] of expected) {
      const reader = new RomTableReader(rom, EMERALD_US_TABLE_PROFILE.tables[editorId])
      expect(reader.readEntityById(entityId).values[fieldKey]).toBe(value)
    }
  })

  it('reuses the species engine for the standalone evolution, learnset, dex, and asset views', () => {
    for (const editorId of ['evolutions', 'learnsets', 'pokedex', 'pokemon-assets']) {
      const base = new RomTableReader(rom, EMERALD_US_TABLE_PROFILE.tables[editorId])
      const reader = new SpeciesTableReader(
        rom,
        base,
        EMERALD_US_TABLE_PROFILE.speciesDetails!,
        EMERALD_US_TABLE_PROFILE.typeGraphics
      )
      const entity = reader.readEntityById(`${editorId}:1`)

      expect(entity.values.species, editorId).toBe('#1 · BULBASAUR')
      expect(entity.values.evolutionRules, editorId).toContain(
        'Slot 1: Level · parameter 16 → #2 · IVYSAUR'
      )
    }
  })

  it('decodes exact item icons, descriptions, and summary-screen type graphics', () => {
    const itemReader = new ItemTableReader(
      rom,
      new RomTableReader(rom, EMERALD_US_TABLE_PROFILE.tables.items),
      EMERALD_US_TABLE_PROFILE.itemDetails!
    )
    const masterBall = itemReader.readEntityById('items:1').values
    expect(masterBall.icon).toMatch(/^data:image\/png;base64,/u)
    expect(masterBall.description).toContain('best BALL')
    expect(masterBall.pocketName).toBe('Poké Balls')

    // Item 273 is spelled with the POKEBLOCK ligature glyphs. The list label
    // expands them; the field value stays lossless, because that one is
    // written back through `encodeGen3Text`.
    const itemList = new RomTableReader(rom, EMERALD_US_TABLE_PROFILE.tables.items)
    const pokeblockCase = itemList
      .list({ search: '', offset: 0, limit: Number.MAX_SAFE_INTEGER })
      .items.find((item) => item.id === 'items:273')
    expect(pokeblockCase?.label).toBe('POKEBLOCK CASE')
    expect(itemList.readEntityById('items:273').values.name).toBe('{55}{56}{57}{58}{59} CASE')
    // And the expansion is searchable, not just displayed.
    expect(
      itemList.list({ search: 'pokeblock', offset: 0, limit: 10 }).items.map((item) => item.id)
    ).toContain('items:273')

    const typeReader = new TypeTableReader(
      rom,
      new RomTableReader(rom, EMERALD_US_TABLE_PROFILE.tables.types),
      EMERALD_US_TABLE_PROFILE.typeGraphics!
    )
    expect(typeReader.readEntityById('types:0').values.icon).toMatch(/^data:image\/png;base64,/u)
  })

  it('resolves trainer portraits and every party record layout from ROM data', () => {
    const reader = new TrainerTableReader(
      rom,
      new RomTableReader(rom, EMERALD_US_TABLE_PROFILE.tables.trainers),
      EMERALD_US_TABLE_PROFILE.trainerDetails!
    )
    const roxanne = reader.readEntityById('trainers:265').values

    expect(roxanne).toMatchObject({
      name: 'ROXANNE',
      class: '#32 · LEADER',
      gender: 'Female',
      partySize: 3,
      partyFormat: 'Custom moves · held items',
      party1Level: 12,
      party1Species: '#74 · GEODUDE',
      party3Species: '#320 · NOSEPASS',
      party3HeldItem: '#139 · ORAN BERRY'
    })
    expect(roxanne.sprite).toMatch(/^data:image\/png;base64,/u)
    expect(roxanne.party1Sprite).toMatch(/^data:image\/png;base64,/u)
    expect(roxanne.party1Moves).toContain('#33 · TACKLE')
    expect(roxanne.trainerItems).toEqual(['#13 · POTION', '#13 · POTION'])

    const sawyer = reader.readEntityById('trainers:1').values
    expect(sawyer).toMatchObject({
      partyFormat: 'Default moves · no held items',
      party1Species: '#74 · GEODUDE',
      party1HeldItem: 'None',
      party1Moves: []
    })

    const cindy = reader.readEntityById('trainers:114').values
    expect(cindy).toMatchObject({
      partyFormat: 'Default moves · held items',
      party1Level: 7,
      party1Species: '#288 · ZIGZAGOON',
      party1HeldItem: '#110 · NUGGET',
      party1Moves: []
    })

    const wally = reader.readEntityById('trainers:519').values
    expect(wally).toMatchObject({
      partyFormat: 'Custom moves · no held items',
      party1Level: 44,
      party1Species: '#359 · ALTARIA',
      party1HeldItem: 'None'
    })
    expect(wally.party1Moves).toContain('#332 · AERIAL ACE')
  })

  /**
   * Slot 1 sits at the start of the party regardless of record size, so every
   * assertion on it passes even when the stride is wrong. Only the slots after
   * it prove the reader walks the party correctly, and the two formats with no
   * held item are the ones whose padding is easy to mistake for absence.
   */
  it('reads every party slot, not just the first, for all four record layouts', () => {
    const reader = new TrainerTableReader(
      rom,
      new RomTableReader(rom, EMERALD_US_TABLE_PROFILE.tables.trainers),
      EMERALD_US_TABLE_PROFILE.trainerDetails!
    )

    // Custom moves, no held items: Wally's five-mon Victory Road team.
    const wally = reader.readEntityById('trainers:519').values
    expect(wally).toMatchObject({
      partySize: 5,
      party2Level: 43,
      party2Species: '#316 · DELCATTY',
      party3Level: 44,
      party3Species: '#363 · ROSELIA',
      party4Level: 41,
      party4Species: '#82 · MAGNETON',
      party5Level: 45,
      party5Species: '#394 · GARDEVOIR'
    })
    expect(wally.party5Moves).toContain('#94 · PSYCHIC')

    // Default moves, no held items: the layout that regressed to level 0.
    expect(reader.readEntityById('trainers:3').values).toMatchObject({
      partyFormat: 'Default moves · no held items',
      partySize: 2,
      party1Level: 31,
      party1Species: '#41 · ZUBAT',
      party2Level: 31,
      party2Species: '#330 · CARVANHA'
    })

    // Custom moves with held items: Roxanne's Nosepass closes the party.
    expect(reader.readEntityById('trainers:265').values).toMatchObject({
      party2Level: 12,
      party3Level: 15,
      party3HeldItem: '#139 · ORAN BERRY'
    })

    // Reward money is derived from the last member's level, so a mis-walked
    // party silently zeroes it too.
    expect(reader.readEntityById('trainers:519').values.money).toBeGreaterThan(0)
  })
})
