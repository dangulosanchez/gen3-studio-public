import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  declarationOrderMatchesIds,
  planTrainerCreate,
  readTrainerDeclarationOrder,
  readTrainerReferences,
  readTrainerRoster,
  readTrainerVocabulary,
  renderTrainerBlock,
  suggestConstant,
  TrainerCreateError
} from './trainer-create'

/** The smallest project shaped like the real one. */
function fixture(options: { count?: number; max?: number } = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'gen3-trainer-create-'))
  mkdirSync(join(root, 'include', 'constants'), { recursive: true })
  mkdirSync(join(root, 'src', 'data'), { recursive: true })
  mkdirSync(join(root, 'data', 'maps', 'Route1'), { recursive: true })
  mkdirSync(join(root, 'data', 'maps', 'Route134'), { recursive: true })

  writeFileSync(
    join(root, 'include', 'constants', 'opponents.h'),
    [
      '#define TRAINER_NONE                          0',
      '#define TRAINER_SAWYER_1                      1',
      '#define TRAINER_AARON                         2',
      '',
      '// NOTE: flag space',
      `#define TRAINERS_COUNT_EMERALD     ${options.count ?? 3}`,
      `#define MAX_TRAINERS_COUNT_EMERALD ${options.max ?? 8}`,
      ''
    ].join('\n')
  )
  writeFileSync(
    join(root, 'src', 'data', 'trainers.party'),
    [
      '=== TRAINER_AARON ===',
      'Name: AARON',
      'Class: Dragon Tamer',
      'Pic: Dragon Tamer',
      'Gender: Male',
      'Music: Intense',
      'AI: Check Bad Move',
      '',
      'Bagon',
      'Level: 34',
      ''
    ].join('\n')
  )
  writeFileSync(
    join(root, 'data', 'maps', 'Route1', 'scripts.pory'),
    'script Route1_EventScript_Npc2 {\n    trainerbattle_single(TRAINER_AARON, format("hi"), format("bye"))\n}\n'
  )
  writeFileSync(
    join(root, 'data', 'maps', 'Route134', 'scripts.inc'),
    'Route134_EventScript_Aaron::\n\ttrainerbattle_single TRAINER_AARON, A, B\n'
  )
  return root
}

describe('reading what a project can offer', () => {
  it('reads the roster and the headroom the flag map allows', () => {
    const roster = readTrainerRoster(fixture())
    expect(roster.nextId).toBe(3)
    expect(roster.maxId).toBe(8)
    expect(roster.headroom).toBe(5)
    expect(roster.constants.get('TRAINER_AARON')).toBe(2)
  })

  it('harvests the vocabulary from the file trainerproc already parses', () => {
    // Not a list of everything the tool could take. A class this project does
    // not spell this way fails the *build*, minutes later, as a compiler error
    // with no path back to the picker that caused it.
    const vocabulary = readTrainerVocabulary(fixture())
    expect(vocabulary.classes).toContain('Dragon Tamer')
    expect(vocabulary.pics).toContain('Dragon Tamer')
    expect(vocabulary.species).toContain('Bagon')
    expect(vocabulary.music).toContain('Intense')
  })

  it('reports a record claimed only outside data/maps, which looked free', () => {
    // The one that bites. A rematch table, battle_setup.c or a Match Call entry
    // never puts a trainer on a second map, so a map-only count calls it unused
    // — and reclaiming it rewrites somebody who is still fought elsewhere.
    const root = fixture()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(
      join(root, 'src', 'battle_setup.c'),
      '    [REMATCH_SAWYER] = REMATCH(TRAINER_SAWYER_1, TRAINER_SAWYER_2, MAP_MT_CHIMNEY),\n'
    )
    writeFileSync(join(root, 'src', 'match_call.c'), '        .trainerId = TRAINER_SAWYER_1,\n')

    const sawyer = readTrainerReferences(root).get('TRAINER_SAWYER_1')
    expect(sawyer?.battledOn).toEqual([])
    expect(sawyer?.alsoIn).toEqual(['src/battle_setup.c', 'src/match_call.c'])
  })

  it('counts a battle once, not as a placement and a mention', () => {
    // Route1 both battles AARON and names him; reporting the file under both
    // would read as two claims on one placement.
    const aaron = readTrainerReferences(fixture()).get('TRAINER_AARON')
    expect(aaron?.battledOn).toContain('Route1')
    expect(aaron?.alsoIn).not.toContain('data/maps/Route1/scripts.pory')
  })

  it('ignores the generated .inc beside a .pory, which would double every map', () => {
    const aaron = readTrainerReferences(fixture()).get('TRAINER_AARON')
    // Route134 is .inc-only so it counts; Route1 has both and counts once.
    expect([...(aaron?.battledOn ?? [])]).toEqual(['Route1', 'Route134'])
  })

  it('reports where a record already battles, across both script spellings', () => {
    // The defeat flag comes from the id, so a record named by two maps shares
    // one flag: beat either NPC and both read as beaten.
    const references = readTrainerReferences(fixture())
    expect([...(references.get('TRAINER_AARON')?.battledOn ?? [])]).toEqual(['Route1', 'Route134'])
  })
})

describe('minting a trainer', () => {
  it('names it for the map and the person, so two Bens are two trainers', () => {
    const roster = readTrainerRoster(fixture())
    expect(suggestConstant(roster, 'Route1', 'Ben')).toBe('TRAINER_ROUTE1_BEN')
    expect(suggestConstant(roster, 'Route 1', 'Ben')).toBe('TRAINER_ROUTE_1_BEN')
  })

  it('steps aside from a name already taken', () => {
    const roster = readTrainerRoster(fixture())
    expect(suggestConstant(roster, '', 'Aaron')).toBe('TRAINER__AARON')
  })

  it('declares it, counts it, and gives it a party', () => {
    const root = fixture()
    const result = planTrainerCreate(root, {
      constant: 'TRAINER_ROUTE1_BEN',
      name: 'BEN',
      trainerClass: 'Dragon Tamer',
      pic: 'Dragon Tamer',
      party: [{ species: 'Bagon', level: 5 }]
    })
    expect(result.id).toBe(3)

    const constants = result.plans.find((plan) => plan.file.includes('opponents'))!
    expect(constants.after).toMatch(/#define TRAINER_ROUTE1_BEN\s+3/u)
    // Counted, or the record exists and the game never reads it.
    expect(constants.after).toMatch(/TRAINERS_COUNT_EMERALD\s+4/u)
    // In id order, not appended after the counts.
    expect(constants.after.indexOf('TRAINER_ROUTE1_BEN')).toBeLessThan(
      constants.after.indexOf('TRAINERS_COUNT_EMERALD')
    )

    const party = result.plans.find((plan) => plan.file.includes('trainers.party'))!
    expect(party.after).toContain('=== TRAINER_ROUTE1_BEN ===')
    expect(party.after).toContain('Name: BEN')
    expect(party.after).toContain('Bagon')
    // The file it was added to is left intact.
    expect(party.after.startsWith(party.before)).toBe(true)
  })

  it('never writes the generated header', () => {
    const root = fixture()
    const result = planTrainerCreate(root, {
      constant: 'TRAINER_X',
      name: 'X',
      trainerClass: 'Dragon Tamer',
      pic: 'Dragon Tamer',
      party: [{ species: 'Bagon', level: 5 }]
    })
    // `trainers.h` is trainerproc's output and git-ignored; writing it would be
    // overwritten by the next build at best.
    expect(result.plans.some((plan) => plan.file.endsWith('trainers.h'))).toBe(false)
  })

  it('refuses a class this project does not already spell that way', () => {
    const root = fixture()
    expect(() =>
      planTrainerCreate(root, {
        constant: 'TRAINER_X',
        name: 'X',
        trainerClass: 'Youngster',
        pic: 'Dragon Tamer',
        party: [{ species: 'Bagon', level: 5 }]
      })
    ).toThrow(TrainerCreateError)
  })

  it('refuses a name that is taken, rather than shadowing it', () => {
    expect(() =>
      planTrainerCreate(fixture(), {
        constant: 'TRAINER_AARON',
        name: 'AARON',
        trainerClass: 'Dragon Tamer',
        pic: 'Dragon Tamer',
        party: [{ species: 'Bagon', level: 5 }]
      })
    ).toThrow(/already exists/u)
  })

  it('refuses a trainer with no Pokémon, which cannot be battled', () => {
    expect(() =>
      planTrainerCreate(fixture(), {
        constant: 'TRAINER_X',
        name: 'X',
        trainerClass: 'Dragon Tamer',
        pic: 'Dragon Tamer',
        party: []
      })
    ).toThrow(/no Pokémon/u)
  })

  it('refuses at the ceiling, naming what raising it would cost', () => {
    // `flags.h` puts SYSTEM_FLAGS one past the trainer block, so a higher
    // ceiling renumbers every flag after it and invalidates existing saves.
    const root = fixture({ count: 8, max: 8 })
    expect(() =>
      planTrainerCreate(root, {
        constant: 'TRAINER_X',
        name: 'X',
        trainerClass: 'Dragon Tamer',
        pic: 'Dragon Tamer',
        party: [{ species: 'Bagon', level: 5 }]
      })
    ).toThrow(/SYSTEM_FLAGS/u)
  })

  it('writes a block the party format can read back', () => {
    const block = renderTrainerBlock({
      constant: 'TRAINER_X',
      name: 'BEN',
      trainerClass: 'Youngster',
      pic: 'Youngster',
      party: [{ species: 'Zigzagoon', level: 5 }]
    })
    // A blank line is required between the trainer and their Pokémon.
    expect(block).toMatch(
      /AI[^\n]*\n\nZigzagoon\nLevel: 5$|Pic: Youngster\nDouble Battle: No\n\nZigzagoon\nLevel: 5$/u
    )
  })

  it('leaves the source files untouched — a plan is not a write', () => {
    const root = fixture()
    const before = readFileSync(join(root, 'include', 'constants', 'opponents.h'), 'utf8')
    planTrainerCreate(root, {
      constant: 'TRAINER_X',
      name: 'X',
      trainerClass: 'Dragon Tamer',
      pic: 'Dragon Tamer',
      party: [{ species: 'Bagon', level: 5 }]
    })
    expect(readFileSync(join(root, 'include', 'constants', 'opponents.h'), 'utf8')).toBe(before)
  })
})

describe('which species may be chosen', () => {
  it('offers what the project declares, not only what a stock trainer carries', () => {
    // Harvesting from `trainers.party` alone was safe but too narrow: porting a
    // Youngster whose party has a Kricketot — a species this project has and no
    // stock trainer uses — was refused for a name the build accepts.
    const root = fixture()
    mkdirSync(join(root, 'src', 'data', 'pokemon', 'species_info'), { recursive: true })
    writeFileSync(
      join(root, 'src', 'data', 'pokemon', 'species_info', 'gen_4.h'),
      [
        '    [SPECIES_KRICKETOT] = {',
        '        .speciesName = _("Kricketot"),',
        '    },',
        '    [SPECIES_MR_MIME] = {',
        '        .speciesName = _("Mr. Mime"),',
        '    },',
        '    [SPECIES_NONE] = {',
        '        .speciesName = _("??????????"),',
        '    },'
      ].join('\n')
    )
    const species = readTrainerVocabulary(root).species
    expect(species).toContain('Kricketot')
    // The spellings a constant cannot be turned back into.
    expect(species).toContain('Mr. Mime')
    // Still whatever the party file already round-tripped.
    expect(species).toContain('Bagon')
    // The unused slots all share one placeholder; 600 of them would bury the rest.
    expect(species).not.toContain('??????????')
  })
})

describe('joining a catalogue row to a constant', () => {
  it('trusts the index when the file order matches the ids', () => {
    const root = fixture()
    const roster = readTrainerRoster(root)
    const order = readTrainerDeclarationOrder(root)
    expect(order).toEqual(['TRAINER_AARON'])
    // AARON is id 2 but is declared first, so this fixture does NOT match —
    // which is the point: the check has to be able to say no.
    expect(declarationOrderMatchesIds(roster, order)).toBe(false)
  })

  it('says yes when they line up', () => {
    const root = mkdtempSync(join(tmpdir(), 'gen3-order-'))
    mkdirSync(join(root, 'include', 'constants'), { recursive: true })
    mkdirSync(join(root, 'src', 'data'), { recursive: true })
    writeFileSync(
      join(root, 'include', 'constants', 'opponents.h'),
      [
        '#define TRAINER_NONE      0',
        '#define TRAINER_FIRST     1',
        '#define TRAINERS_COUNT_EMERALD     2',
        '#define MAX_TRAINERS_COUNT_EMERALD 8',
        ''
      ].join('\n')
    )
    writeFileSync(
      join(root, 'src', 'data', 'trainers.party'),
      '=== TRAINER_NONE ===\nName:\nPic: A\n\n=== TRAINER_FIRST ===\nName: F\nPic: A\n'
    )
    const roster = readTrainerRoster(root)
    expect(declarationOrderMatchesIds(roster, readTrainerDeclarationOrder(root))).toBe(true)
  })
})
