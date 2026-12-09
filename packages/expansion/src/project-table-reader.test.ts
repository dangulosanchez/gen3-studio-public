import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyDataTableWrite } from './data-table-write'
import { ProjectTableReader } from './project-table-reader'

/**
 * A project of four species, written here rather than copied from one.
 *
 * The real directory is 11 MB and every shape this reader has to get right
 * fits in forty lines: a plain number, a ternary on a build flag, a macro that
 * states two fields at once, a name the project defines elsewhere, a string
 * macro, a field one entry simply does not have, and a `TRUE`. Writing the
 * fixture rather than copying it also means these tests cannot reach the user's
 * checkout, which is the rule that has been broken three times.
 */
const SPECIES_FILE = 'src/data/pokemon/species_info/gen_1_families.h'

const SPECIES_SOURCE = `#include "constants/moves.h"

#define BULBASAUR_MISC_FLAGS 0

const struct SpeciesInfo gSpeciesInfoGen1[] =
{
    [SPECIES_BULBASAUR] =
    {
        .baseHP        = 45,
        .baseAttack    = 49,
        .baseDefense   = 49,
        .baseSpeed     = 45,
        .baseSpAttack  = 65,
        .baseSpDefense = 65,
        .types = MON_TYPES(TYPE_GRASS, TYPE_POISON),
        .catchRate = 45,
        .expYield = 64,
        .genderRatio = PERCENT_FEMALE(12.5),
        .eggCycles = 20,
        .friendship = STANDARD_FRIENDSHIP,
        .growthRate = GROWTH_MEDIUM_SLOW,
        .eggGroups = MON_EGG_GROUPS(EGG_GROUP_MONSTER, EGG_GROUP_GRASS),
        .abilities = { ABILITY_OVERGROW, ABILITY_NONE, ABILITY_CHLOROPHYLL },
        .bodyColor = BODY_COLOR_GREEN,
        .noFlip = TRUE,
        .speciesName = _("Bulbasaur"),
        .natDexNum = NATIONAL_DEX_BULBASAUR,
        .categoryName = _("Seed"),
        .height = 7,
        .weight = 69,
        .description = COMPOUND_STRING(
            "Bulbasaur can be seen napping in bright\\n"
            "sunlight. There is a seed on its back."),
    },

    [SPECIES_IVYSAUR] =
    {
        .baseHP        = 60,
        .baseAttack    = 62,
        .baseDefense   = 63,
        .baseSpeed     = 60,
        .baseSpAttack  = 80,
        .baseSpDefense = 80,
        .types = MON_TYPES(TYPE_GRASS, TYPE_POISON),
        .catchRate = 45,
        .expYield = 142,
        .genderRatio = PERCENT_FEMALE(12.5),
        .eggCycles = 20,
        .friendship = STANDARD_FRIENDSHIP,
        .growthRate = GROWTH_MEDIUM_SLOW,
        .eggGroups = MON_EGG_GROUPS(EGG_GROUP_MONSTER, EGG_GROUP_GRASS),
        .abilities = { ABILITY_OVERGROW, ABILITY_NONE, ABILITY_CHLOROPHYLL },
        .bodyColor = BODY_COLOR_GREEN,
        .speciesName = _("Ivysaur"),
        .natDexNum = NATIONAL_DEX_IVYSAUR,
        .categoryName = _("Seed"),
        .height = 10,
        .weight = 130,
    },

    [SPECIES_CHANSEY] =
    {
        .baseHP        = 250,
        .baseAttack    = 5,
        .baseDefense   = 5,
        .baseSpeed     = 50,
        .baseSpAttack  = P_UPDATED_STATS >= GEN_2 ? 35 : 105,
        .baseSpDefense = 105,
        .types = MON_TYPES(TYPE_NORMAL),
        .catchRate = 30,
        .expYield = 395,
        .genderRatio = PERCENT_FEMALE(100),
        .eggCycles = 40,
        .friendship = 140,
        .growthRate = GROWTH_FAST,
        .eggGroups = MON_EGG_GROUPS(EGG_GROUP_FAIRY),
        .abilities = { ABILITY_NATURAL_CURE, ABILITY_SERENE_GRACE },
        .bodyColor = BODY_COLOR_PINK,
        .speciesName = _("Chansey"),
        .natDexNum = NATIONAL_DEX_CHANSEY,
        .categoryName = _("Egg"),
        .height = 11,
        .weight = 346,
    },

    [SPECIES_KAKUNA] =
    {
        .baseHP        = 45,
        .baseAttack    = 25,
        .baseDefense   = 50,
        .baseSpeed     = 35,
        .baseSpAttack  = 25,
        .baseSpDefense = 25,
        .types = MON_TYPES(TYPE_BUG, TYPE_POISON),
        .catchRate = 120,
        .expYield = BULBASAUR_MISC_FLAGS,
        .genderRatio = PERCENT_FEMALE(50),
        .eggCycles = 15,
        .friendship = STANDARD_FRIENDSHIP,
        .growthRate = GROWTH_MEDIUM_FAST,
        .eggGroups = MON_EGG_GROUPS(EGG_GROUP_BUG),
        .abilities = { ABILITY_SHED_SKIN },
        .bodyColor = BODY_COLOR_YELLOW,
        .speciesName = _("Kakuna"),
        .natDexNum = NATIONAL_DEX_KAKUNA,
        .categoryName = _("Cocoon"),
        .height = 6,
        .weight = 100,
    },
};
`

/** One build flag, so `P_UPDATED_STATS` is a name the project defines. */
const CONFIG_SOURCE = `#ifndef GUARD_CONFIG_POKEMON_H
#define GUARD_CONFIG_POKEMON_H

#define P_UPDATED_STATS GEN_LATEST

#endif
`

/**
 * Three items, matched against the shapes a real `items.h` actually states —
 * measured from a live pokeemerald-expansion checkout, not invented: a plain
 * entry, one whose price is a config ternary the way `ITEM_POTION`'s really
 * is, and one whose `.importance` names a macro this file defines for itself,
 * the same trick `gen_1_families.h` uses for `BULBASAUR_MISC_FLAGS`.
 */
const ITEMS_FILE = 'src/data/items.h'

const ITEMS_SOURCE = `#define ITEM_MISC_FLAGS 1

const struct ItemInfo gItemsInfo[] =
{
    [ITEM_POKE_BALL] =
    {
        .name = ITEM_NAME("Poké Ball"),
        .price = 200,
        .description = COMPOUND_STRING(
            "A tool used for\\n"
            "catching wild\\n"
            "Pokémon."),
        .pocket = POCKET_POKE_BALLS,
        .type = ITEM_USE_BAG_MENU,
        .battleUsage = EFFECT_ITEM_THROW_BALL,
        .secondaryId = BALL_POKE,
    },

    [ITEM_POTION] =
    {
        .name = ITEM_NAME("Potion"),
        .price = (I_PRICE >= GEN_7) ? 200 : 300,
        .holdEffectParam = 20,
        .description = COMPOUND_STRING(
            "Restores the HP of\\n"
            "a Pokémon by\\n"
            "20 points."),
        .pocket = POCKET_ITEMS,
        .type = ITEM_USE_PARTY_MENU,
        .fieldUseFunc = ItemUseOutOfBattle_Medicine,
        .battleUsage = EFFECT_ITEM_RESTORE_HP,
    },

    [ITEM_TM_NORMAL] =
    {
        .name = ITEM_NAME("TM Normal"),
        .price = 3000,
        .pocket = POCKET_TM_HM,
        .type = ITEM_USE_BAG_MENU,
        .importance = ITEM_MISC_FLAGS,
    },
};
`

/**
 * Three moves, likewise matched to `moves_info.h`: a plain entry, one whose
 * `.power` is declared only inside a `#if`/`#elif`/`#else` ladder the way
 * `MOVE_TACKLE`'s really is (so it is undeclared to this reader, in a branch,
 * on every arm), and one whose `.priority` names a file-local macro.
 */
const MOVES_FILE = 'src/data/moves_info.h'

const MOVES_SOURCE = `#define MOVE_MISC_FLAGS 0

const struct MoveInfo gMovesInfo[] =
{
    [MOVE_POUND] =
    {
        .name = COMPOUND_STRING("Pound"),
        .description = COMPOUND_STRING(
            "Pounds the foe with\\n"
            "forelegs or tail."),
        .power = 40,
        .effect = EFFECT_HIT,
        .type = TYPE_NORMAL,
        .accuracy = 100,
        .pp = 35,
        .target = TARGET_SELECTED,
        .priority = 0,
        .battleAnimScript = gBattleAnimMove_Pound,
    },

    [MOVE_TACKLE] =
    {
        .name = COMPOUND_STRING("Tackle"),
        .description = COMPOUND_STRING(
            "Charges the foe with a full-\\n"
            "body tackle."),
    #if B_UPDATED_MOVE_DATA >= GEN_7
        .power = 40,
    #elif B_UPDATED_MOVE_DATA >= GEN_5
        .power = 50,
    #else
        .power = 35,
    #endif
        .effect = EFFECT_HIT,
        .type = TYPE_NORMAL,
        .accuracy = B_UPDATED_MOVE_DATA >= GEN_5 ? 100 : 95,
        .pp = 35,
        .target = TARGET_SELECTED,
        .priority = 0,
        .battleAnimScript = gBattleAnimMove_Tackle,
    },

    [MOVE_QUICK_ATTACK] =
    {
        .name = COMPOUND_STRING("Quick Attack"),
        .power = 40,
        .effect = EFFECT_HIT,
        .type = TYPE_NORMAL,
        .accuracy = 100,
        .pp = 30,
        .target = TARGET_SELECTED,
        .priority = MOVE_MISC_FLAGS,
        .battleAnimScript = gBattleAnimMove_QuickAttack,
    },
};
`

/**
 * Two abilities, declared in the opposite order their `constants/abilities.h`
 * enum gives them — deliberately, because species, items and moves never
 * needed to prove `numericId` is *resolved* rather than *counted* (their
 * fixtures happen to agree). `ABILITY_KEEN_EYE` is declared first here and is
 * 51 in the constants fixture below; a reader that counted would say 0.
 */
const ABILITIES_FILE = 'src/data/abilities.h'

const ABILITIES_SOURCE = `const struct AbilityInfo gAbilitiesInfo[ABILITIES_COUNT] =
{
    [ABILITY_KEEN_EYE] =
    {
        .name = _("Keen Eye"),
        .description = COMPOUND_STRING("Accuracy can't be lowered."),
        .aiRating = 1,
        .breakable = TRUE,
    },

    [ABILITY_NONE] =
    {
        .name = _("-------"),
        .description = COMPOUND_STRING("No Ability."),
        .aiRating = 0,
    },
};
`

const ABILITIES_CONSTANTS_SOURCE = `#ifndef GUARD_CONSTANTS_ABILITIES_H
#define GUARD_CONSTANTS_ABILITIES_H

enum __attribute__((packed)) Ability
{
    ABILITY_NONE = 0,
    ABILITY_STENCH = 1,
    ABILITY_KEEN_EYE = 51,
};

#endif
`

/**
 * Two types, with the trap `types_info.h` really has: `gTypeEffectivenessTable`
 * states `[TYPE_NORMAL]` and `[TYPE_STEEL]` first, as a positional row with no
 * `.field = value` statements, before `gTypesInfo` states them again as the
 * struct entries this reader actually wants. A reader that took the first
 * match of each key would read both types as declaring nothing at all — a
 * failure the fixture is written to catch, not merely to describe.
 *
 * `TYPE_STEEL` is also declared out of enum order here (see the abilities
 * fixture above for why that matters), and is 9 in the constants fixture
 * below rather than its file position of 1.
 */
const TYPES_FILE = 'src/data/types_info.h'

const TYPES_SOURCE = `const uq4_12_t gTypeEffectivenessTable[NUMBER_OF_MON_TYPES][NUMBER_OF_MON_TYPES] =
{
    [TYPE_NORMAL] = {______, ______, ______},
    [TYPE_STEEL]  = {______, ______, ______},
};

const struct TypeInfo gTypesInfo[NUMBER_OF_MON_TYPES] =
{
    [TYPE_NORMAL] =
    {
        .name = _("Normal"),
        .generic = _("a NORMAL move"),
        .damageCategory = DAMAGE_CATEGORY_PHYSICAL,
        .palette = 0,
    },

    [TYPE_STEEL] =
    {
        .name = _("Steel"),
        .generic = _("a STEEL move"),
        .damageCategory = DAMAGE_CATEGORY_PHYSICAL,
        .palette = 13,
    },
};
`

const TYPES_CONSTANTS_SOURCE = `#ifndef GUARD_CONSTANTS_POKEMON_H
#define GUARD_CONSTANTS_POKEMON_H

enum __attribute__((packed)) Type
{
    TYPE_NONE = 0,
    TYPE_NORMAL = 1,
    TYPE_STEEL = 9,
};

#endif
`

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gen3-project-tables-'))
  mkdirSync(join(root, 'src/data/pokemon/species_info'), { recursive: true })
  mkdirSync(join(root, 'src/data'), { recursive: true })
  mkdirSync(join(root, 'include/config'), { recursive: true })
  mkdirSync(join(root, 'include/constants'), { recursive: true })
  writeFileSync(join(root, SPECIES_FILE), SPECIES_SOURCE, 'utf8')
  writeFileSync(join(root, ITEMS_FILE), ITEMS_SOURCE, 'utf8')
  writeFileSync(join(root, MOVES_FILE), MOVES_SOURCE, 'utf8')
  writeFileSync(join(root, ABILITIES_FILE), ABILITIES_SOURCE, 'utf8')
  writeFileSync(join(root, TYPES_FILE), TYPES_SOURCE, 'utf8')
  writeFileSync(join(root, 'include/config/pokemon.h'), CONFIG_SOURCE, 'utf8')
  writeFileSync(join(root, 'include/constants/abilities.h'), ABILITIES_CONSTANTS_SOURCE, 'utf8')
  writeFileSync(join(root, 'include/constants/pokemon.h'), TYPES_CONSTANTS_SOURCE, 'utf8')
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

function reader(): ProjectTableReader {
  return new ProjectTableReader(root, 'species')
}

function fieldOf(
  entity: string,
  key: string
): ReturnType<ProjectTableReader['describeEntity']>[number] {
  const field = reader()
    .describeEntity(entity)
    .find((candidate) => candidate.key === key)
  if (!field) throw new Error(`No mapped field ${key}`)
  return field
}

function itemsReader(): ProjectTableReader {
  return new ProjectTableReader(root, 'items')
}

function movesReader(): ProjectTableReader {
  return new ProjectTableReader(root, 'moves')
}

function itemFieldOf(
  entity: string,
  key: string
): ReturnType<ProjectTableReader['describeEntity']>[number] {
  const field = itemsReader()
    .describeEntity(entity)
    .find((candidate) => candidate.key === key)
  if (!field) throw new Error(`No mapped field ${key}`)
  return field
}

function moveFieldOf(
  entity: string,
  key: string
): ReturnType<ProjectTableReader['describeEntity']>[number] {
  const field = movesReader()
    .describeEntity(entity)
    .find((candidate) => candidate.key === key)
  if (!field) throw new Error(`No mapped field ${key}`)
  return field
}

function abilitiesReader(): ProjectTableReader {
  return new ProjectTableReader(root, 'abilities')
}

function typesReader(): ProjectTableReader {
  return new ProjectTableReader(root, 'types')
}

function abilityFieldOf(
  entity: string,
  key: string
): ReturnType<ProjectTableReader['describeEntity']>[number] {
  const field = abilitiesReader()
    .describeEntity(entity)
    .find((candidate) => candidate.key === key)
  if (!field) throw new Error(`No mapped field ${key}`)
  return field
}

function typeFieldOf(
  entity: string,
  key: string
): ReturnType<ProjectTableReader['describeEntity']>[number] {
  const field = typesReader()
    .describeEntity(entity)
    .find((candidate) => candidate.key === key)
  if (!field) throw new Error(`No mapped field ${key}`)
  return field
}

describe('listing', () => {
  it('lists every species the project declares, by the name it states', () => {
    const page = reader().list({ search: '', offset: 0, limit: 100 })

    expect(page.total).toBe(4)
    expect(page.items.map((item) => item.label)).toEqual([
      'Bulbasaur',
      'Ivysaur',
      'Chansey',
      'Kakuna'
    ])
    expect(page.items[0].id).toBe('species:SPECIES_BULBASAUR')
  })

  it('searches the source text as well as the name, which is what the file is', () => {
    expect(reader().list({ search: 'chansey', offset: 0, limit: 10 }).total).toBe(1)
    expect(reader().list({ search: 'EGG_GROUP_FAIRY', offset: 0, limit: 10 }).total).toBe(1)
    expect(reader().list({ search: 'MON_TYPES(TYPE_GRASS', offset: 0, limit: 10 }).total).toBe(2)
  })

  it('pages without losing the total', () => {
    const page = reader().list({ search: '', offset: 2, limit: 1 })
    expect(page.total).toBe(4)
    expect(page.items).toHaveLength(1)
    expect(page.items[0].label).toBe('Chansey')
  })

  it("suffixes a collided name with the constant's own form, base form plain", () => {
    const formsRoot = mkdtempSync(join(tmpdir(), 'gen3-project-tables-forms-'))
    mkdirSync(join(formsRoot, 'src/data/pokemon/species_info'), { recursive: true })
    writeFileSync(
      join(formsRoot, SPECIES_FILE),
      `const struct SpeciesInfo gSpeciesInfoGen1[] =
{
    [SPECIES_VENUSAUR] =
    {
        .speciesName = _("Venusaur"),
    },

    [SPECIES_VENUSAUR_MEGA] =
    {
        .speciesName = _("Venusaur"),
    },

    [SPECIES_VENUSAUR_GMAX] =
    {
        .speciesName = _("Venusaur"),
    },

    [SPECIES_RATICATE] =
    {
        .speciesName = _("Raticate"),
    },

    [SPECIES_RATICATE_ALOLA] =
    {
        .speciesName = _("Raticate"),
    },
};
`,
      'utf8'
    )

    try {
      const page = new ProjectTableReader(formsRoot, 'species').list({
        search: '',
        offset: 0,
        limit: 100
      })
      expect(page.items.map((item) => item.label)).toEqual([
        'Venusaur',
        'Venusaur · Mega',
        'Venusaur · Gmax',
        'Raticate',
        'Raticate · Alola'
      ])
    } finally {
      rmSync(formsRoot, { recursive: true, force: true })
    }
  })
})

describe('reading an entry', () => {
  it('gives a plain number as a number', () => {
    const values = reader().readEntityById('species:SPECIES_BULBASAUR').values

    expect(values.hp).toBe(45)
    expect(values.attack).toBe(49)
    expect(values.height).toBe(7)
  })

  it('states all four sprite fields, blank when the fixture has no graphics', () => {
    const values = reader().readEntityById('species:SPECIES_BULBASAUR').values

    // The fixture writes no PNGs, so every sheet lookup throws inside
    // projectSpeciesPic and degrades to ''. What matters here is that the keys
    // are still present and the read does not fail: a species the project
    // declares through a macro behaves the same way in the real checkout.
    expect(values.frontSprite).toBe('')
    expect(values.backSprite).toBe('')
    expect(values.frontShinySprite).toBe('')
    expect(values.backShinySprite).toBe('')
  })

  it('gives an expression as its source text and never as a number', () => {
    const values = reader().readEntityById('species:SPECIES_BULBASAUR').values

    expect(values.type1Id).toBe('MON_TYPES(TYPE_GRASS, TYPE_POISON)')
    expect(values.genderRatio).toBe('PERCENT_FEMALE(12.5)')
    expect(values.friendship).toBe('STANDARD_FRIENDSHIP')
    expect(typeof values.genderRatio).toBe('string')
  })

  it('unwraps a string macro, because the text inside it is the value', () => {
    const values = reader().readEntityById('species:SPECIES_BULBASAUR').values

    expect(values.name).toBe('Bulbasaur')
    expect(values.category).toBe('Seed')
    expect(values.description).toBe(
      'Bulbasaur can be seen napping in bright sunlight. There is a seed on its back.'
    )
  })

  it('splits a macro into labels without offering either half for edit', () => {
    const values = reader().readEntityById('species:SPECIES_BULBASAUR').values

    expect(values.type1).toBe('TYPE_GRASS')
    expect(values.type2).toBe('TYPE_POISON')
    expect(values.ability1).toBe('ABILITY_OVERGROW')
    expect(values.eggGroup2).toBe('EGG_GROUP_GRASS')
  })

  it('repeats a single type rather than inventing a second one', () => {
    const values = reader().readEntityById('species:SPECIES_CHANSEY').values
    expect(values.type1).toBe('TYPE_NORMAL')
    expect(values.type2).toBe('TYPE_NORMAL')
  })

  it('says nothing at all for a field the entry does not state', () => {
    const field = fieldOf('species:SPECIES_BULBASAUR', 'evYieldHp')

    expect(field.value).toBe('')
    expect(field.editable).toBe(false)
    expect(field.reason).toContain('does not state .evYield_HP')
  })

  it('reads TRUE as a boolean and leaves an unstated flag alone', () => {
    expect(fieldOf('species:SPECIES_BULBASAUR', 'noFlip').value).toBe(true)
    expect(fieldOf('species:SPECIES_IVYSAUR', 'noFlip').value).toBe('')
  })

  it('refuses an entry this project does not declare', () => {
    expect(() => reader().readEntityById('species:SPECIES_MISSINGNO')).toThrow(
      /declares no SPECIES_MISSINGNO/
    )
  })
})

describe('what may be edited', () => {
  it('offers the fields most entries state plainly', () => {
    const writable = reader().availability().writableFields

    expect(writable).toContain('hp')
    expect(writable).toContain('specialAttack')
    expect(writable).toContain('catchRate')
    expect(writable).toContain('growthRateId')
    expect(writable).toContain('bodyColorId')
  })

  it('withholds a field that is a name on every entry', () => {
    const writable = reader().availability().writableFields

    // `natDexNum` is `NATIONAL_DEX_*` on all four and `friendship` is
    // `STANDARD_FRIENDSHIP` on three: an integer box cannot show either, and
    // replacing text nobody can see is not an edit anybody consented to.
    expect(writable).not.toContain('nationalDex')
    expect(writable).not.toContain('friendship')
  })

  it('withholds every field two of them read from one statement', () => {
    const writable = reader().availability().writableFields

    for (const key of ['type1Id', 'type2Id', 'ability1Id', 'eggGroup1Id', 'eggGroup2Id']) {
      expect(writable).not.toContain(key)
    }
  })

  it('withholds a name, because renaming replaces the whole statement', () => {
    expect(reader().availability().writableFields).not.toContain('name')
    expect(fieldOf('species:SPECIES_BULBASAUR', 'name').editable).toBe(false)
  })

  it('already offers height and weight, which are plain numbers on every entry', () => {
    const writable = reader().availability().writableFields
    expect(writable).toContain('height')
    expect(writable).toContain('weight')
    expect(fieldOf('species:SPECIES_BULBASAUR', 'height').editable).toBe(true)
    expect(fieldOf('species:SPECIES_BULBASAUR', 'weight').editable).toBe(true)
  })

  it('offers category and description, unlike a name nothing else in the file points at', () => {
    const writable = reader().availability().writableFields
    expect(writable).toContain('category')
    expect(writable).toContain('description')

    const category = fieldOf('species:SPECIES_BULBASAUR', 'category')
    expect(category.editable).toBe(true)
    expect(category.reason).toBe('')

    const description = fieldOf('species:SPECIES_BULBASAUR', 'description')
    expect(description.editable).toBe(true)
    expect(description.reason).toBe('')
  })

  it('names the expression in the reason it gives', () => {
    const field = fieldOf('species:SPECIES_BULBASAUR', 'genderRatio')

    expect(field.editable).toBe(false)
    expect(field.valueKind).toBe('expression')
    expect(field.reason).toContain('an expression the build evaluates, not a value')
    expect(field.reason).toContain('PERCENT_FEMALE(12.5)')
  })

  it('says a name the project defines is the build’s, not a value', () => {
    const field = fieldOf('species:SPECIES_KAKUNA', 'expYield')

    // `BULBASAUR_MISC_FLAGS` is defined at the head of this very file, which is
    // what `computed` means: every entry naming it shares the answer.
    expect(field.editable).toBe(false)
    expect(field.valueKind).toBe('computed')
    expect(field.reason).toContain('a name the project defines rather than a value')
  })

  it('refuses one entry’s ternary while the same field stays plain on the rest', () => {
    expect(fieldOf('species:SPECIES_BULBASAUR', 'specialAttack').editable).toBe(true)

    const chansey = fieldOf('species:SPECIES_CHANSEY', 'specialAttack')
    expect(chansey.editable).toBe(false)
    expect(chansey.value).toBe('P_UPDATED_STATS >= GEN_2 ? 35 : 105')
  })
})

describe('planning an edit', () => {
  const revisionOf = (entityId: string): string => reader().readEntityById(entityId).revision

  it('plans a one-line change and leaves the other sixty alone', () => {
    const plan = reader().planEntityUpdate({
      entityId: 'species:SPECIES_BULBASAUR',
      baseRevision: revisionOf('species:SPECIES_BULBASAUR'),
      changes: { hp: { before: 45, after: 46 } }
    })

    expect(plan.unchanged).toBe(false)
    expect(plan.changes).toEqual([
      { key: 'SPECIES_BULBASAUR', field: 'baseHP', before: '45', after: '46', line: 9 }
    ])

    const changedLines = plan.after
      .split('\n')
      .filter((line, index) => line !== plan.before.split('\n')[index])
    expect(changedLines).toEqual(['        .baseHP        = 46,'])
  })

  it('writes the change where the value already was', () => {
    const plan = reader().planEntityUpdate({
      entityId: 'species:SPECIES_BULBASAUR',
      baseRevision: revisionOf('species:SPECIES_BULBASAUR'),
      changes: { hp: { before: 45, after: 46 } }
    })
    applyDataTableWrite(plan)

    expect(readFileSync(join(root, SPECIES_FILE), 'utf8')).toContain('.baseHP        = 46,')
    expect(reader().readEntityById('species:SPECIES_BULBASAUR').values.hp).toBe(46)
  })

  it('plans several fields of one entry as one write', () => {
    const plan = reader().planEntityUpdate({
      entityId: 'species:SPECIES_BULBASAUR',
      baseRevision: revisionOf('species:SPECIES_BULBASAUR'),
      changes: {
        attack: { before: 49, after: 50 },
        growthRateId: { before: 'GROWTH_MEDIUM_SLOW', after: 'GROWTH_FAST' }
      }
    })
    applyDataTableWrite(plan)

    const values = reader().readEntityById('species:SPECIES_BULBASAUR').values
    expect(values.attack).toBe(50)
    expect(values.growthRateId).toBe('GROWTH_FAST')
    expect(values.hp).toBe(45)
  })

  it('plans and applies a category edit as the same _(...) macro', () => {
    const plan = reader().planEntityUpdate({
      entityId: 'species:SPECIES_BULBASAUR',
      baseRevision: revisionOf('species:SPECIES_BULBASAUR'),
      changes: { category: { before: 'Seed', after: 'Bulb' } }
    })
    applyDataTableWrite(plan)

    const written = readFileSync(join(root, SPECIES_FILE), 'utf8')
    expect(written).toContain('.categoryName = _("Bulb"),')
    expect(reader().readEntityById('species:SPECIES_BULBASAUR').values.category).toBe('Bulb')
    // Nothing else in Bulbasaur's entry moved.
    expect(written).toContain('.baseHP        = 45,')
  })

  it('rewraps a description edit as COMPOUND_STRING lines, and nothing else in the entry', () => {
    const before = readFileSync(join(root, SPECIES_FILE), 'utf8')
    const plan = reader().planEntityUpdate({
      entityId: 'species:SPECIES_BULBASAUR',
      baseRevision: revisionOf('species:SPECIES_BULBASAUR'),
      changes: {
        description: {
          before: 'Bulbasaur can be seen napping in bright sunlight. There is a seed on its back.',
          after: 'Bulbasaur can be seen resting in bright sunlight. There is a seed on its back.'
        }
      }
    })
    applyDataTableWrite(plan)

    const after = readFileSync(join(root, SPECIES_FILE), 'utf8')
    expect(after).toContain('.description = COMPOUND_STRING(')
    expect(reader().readEntityById('species:SPECIES_BULBASAUR').values.description).toBe(
      'Bulbasaur can be seen resting in bright sunlight. There is a seed on its back.'
    )

    // Every changed line sits inside the description; the rest of the file
    // is untouched — the same shape `working-in-parallel.md` asks a project
    // write to prove.
    const beforeLines = before.split('\n')
    const afterLines = after.split('\n')
    expect(afterLines.length).toBe(beforeLines.length)
    const changedLines = afterLines.filter((line, index) => line !== beforeLines[index])
    expect(changedLines.length).toBeGreaterThan(0)
    for (const line of changedLines) {
      expect(line.includes('"') || line.includes('COMPOUND_STRING')).toBe(true)
    }
  })

  it('rewrites a second species independently of the first', () => {
    const plan = reader().planEntityUpdate({
      entityId: 'species:SPECIES_CHANSEY',
      baseRevision: revisionOf('species:SPECIES_CHANSEY'),
      changes: { category: { before: 'Egg', after: 'Round' } }
    })
    applyDataTableWrite(plan)

    expect(readFileSync(join(root, SPECIES_FILE), 'utf8')).toContain('.categoryName = _("Round"),')
  })

  it('refuses to set a value over an expression', () => {
    expect(() =>
      reader().planEntityUpdate({
        entityId: 'species:SPECIES_BULBASAUR',
        baseRevision: revisionOf('species:SPECIES_BULBASAUR'),
        changes: { genderRatio: { before: 'PERCENT_FEMALE(12.5)', after: 50 } }
      })
    ).toThrow(/an expression the build evaluates, not a value/)
  })

  it('refuses to set one half of a macro that states two fields', () => {
    expect(() =>
      reader().planEntityUpdate({
        entityId: 'species:SPECIES_BULBASAUR',
        baseRevision: revisionOf('species:SPECIES_BULBASAUR'),
        changes: {
          type1Id: { before: 'MON_TYPES(TYPE_GRASS, TYPE_POISON)', after: 'TYPE_FIRE' }
        }
      })
    ).toThrow(/states more than one of this editor's fields in a single value/)
  })

  it('refuses a stale revision instead of writing over what changed', () => {
    const stale = revisionOf('species:SPECIES_BULBASAUR')
    applyDataTableWrite(
      reader().planEntityUpdate({
        entityId: 'species:SPECIES_BULBASAUR',
        baseRevision: stale,
        changes: { hp: { before: 45, after: 46 } }
      })
    )

    expect(() =>
      reader().planEntityUpdate({
        entityId: 'species:SPECIES_BULBASAUR',
        baseRevision: stale,
        changes: { hp: { before: 46, after: 47 } }
      })
    ).toThrow(/changed after it was loaded/)
  })

  it('refuses when the value it was told to expect is not what the file says', () => {
    expect(() =>
      reader().planEntityUpdate({
        entityId: 'species:SPECIES_BULBASAUR',
        baseRevision: revisionOf('species:SPECIES_BULBASAUR'),
        changes: { hp: { before: 44, after: 46 } }
      })
    ).toThrow(/changed after it was opened/)
  })

  it('re-reads the files after they change, rather than serving the parse it held', () => {
    const first = reader()
    expect(first.readEntityById('species:SPECIES_BULBASAUR').values.hp).toBe(45)

    writeFileSync(
      join(root, SPECIES_FILE),
      SPECIES_SOURCE.replace(
        '.baseHP        = 45,\n        .baseAttack    = 49',
        '.baseHP        = 99,\n        .baseAttack    = 49'
      ),
      'utf8'
    )

    expect(first.readEntityById('species:SPECIES_BULBASAUR').values.hp).toBe(99)
  })
})

describe('items table', () => {
  it('lists every item the project declares', () => {
    const page = itemsReader().list({ search: '', offset: 0, limit: 100 })

    expect(page.total).toBe(3)
    expect(page.items.map((item) => item.label)).toEqual(['Poké Ball', 'Potion', 'TM Normal'])
    expect(page.items[0].id).toBe('items:ITEM_POKE_BALL')
  })

  it('unwraps the name and description out of their string macros', () => {
    const values = itemsReader().readEntityById('items:ITEM_POTION').values

    expect(values.name).toBe('Potion')
    expect(values.description).toBe('Restores the HP of a Pokémon by 20 points.')
  })

  it('gives a plain field as a number and a symbol field as its identifier', () => {
    const values = itemsReader().readEntityById('items:ITEM_POKE_BALL').values

    expect(values.price).toBe(200)
    expect(values.pocket).toBe('POCKET_POKE_BALLS')
    expect(values.itemType).toBe('ITEM_USE_BAG_MENU')
    expect(values.secondaryId).toBe('BALL_POKE')
  })

  it("refuses Potion's price, which is a build-config ternary and not a number", () => {
    const field = itemFieldOf('items:ITEM_POTION', 'price')

    expect(field.editable).toBe(false)
    expect(field.valueKind).toBe('expression')
    expect(field.value).toBe('(I_PRICE >= GEN_7) ? 200 : 300')
    expect(field.reason).toContain('an expression the build evaluates, not a value')
  })

  it('still offers a box for parameter, the field this entry states plainly', () => {
    const field = itemFieldOf('items:ITEM_POTION', 'parameter')

    expect(field.editable).toBe(true)
    expect(field.value).toBe(20)
  })

  it("says a name the file defines for itself is the build's, not a value", () => {
    const field = itemFieldOf('items:ITEM_TM_NORMAL', 'importance')

    expect(field.editable).toBe(false)
    expect(field.valueKind).toBe('computed')
    expect(field.reason).toContain('a name the project defines rather than a value')
  })

  it('offers no box for registrability or battleUse, which this schema has no field for', () => {
    const values = itemsReader().readEntityById('items:ITEM_POKE_BALL').values

    expect(values.registrability).toBeUndefined()
    expect(values.battleUse).toBeUndefined()
    expect(itemsReader().availability().writableFields).not.toContain('registrability')
    expect(itemsReader().availability().writableFields).not.toContain('battleUse')
  })

  it('plans and applies a one-line change to a plain field', () => {
    const before = itemsReader().readEntityById('items:ITEM_POTION')
    const plan = itemsReader().planEntityUpdate({
      entityId: 'items:ITEM_POTION',
      baseRevision: before.revision,
      changes: { parameter: { before: 20, after: 25 } }
    })

    expect(plan.changes).toEqual([
      { key: 'ITEM_POTION', field: 'holdEffectParam', before: '20', after: '25', line: 23 }
    ])
    applyDataTableWrite(plan)

    expect(readFileSync(join(root, ITEMS_FILE), 'utf8')).toContain('.holdEffectParam = 25,')
    expect(itemsReader().readEntityById('items:ITEM_POTION').values.parameter).toBe(25)
  })

  it('refuses to set price over its ternary rather than deleting the config check', () => {
    expect(() =>
      itemsReader().planEntityUpdate({
        entityId: 'items:ITEM_POTION',
        baseRevision: itemsReader().readEntityById('items:ITEM_POTION').revision,
        changes: { price: { before: '(I_PRICE >= GEN_7) ? 200 : 300', after: 250 } }
      })
    ).toThrow(/an expression the build evaluates, not a value/)
  })
})

describe('moves table', () => {
  it('lists every move the project declares', () => {
    const page = movesReader().list({ search: '', offset: 0, limit: 100 })

    expect(page.total).toBe(3)
    expect(page.items.map((item) => item.label)).toEqual(['Pound', 'Tackle', 'Quick Attack'])
  })

  it('gives a plain move its power and type as expected', () => {
    const values = movesReader().readEntityById('moves:MOVE_POUND').values

    expect(values.power).toBe(40)
    expect(values.type).toBe('TYPE_NORMAL')
    expect(values.pp).toBe(35)
    expect(values.animation).toBe('gBattleAnimMove_Pound')
  })

  it("says Tackle's power belongs to no name this reader can address, because it sits inside a #if ladder", () => {
    const field = moveFieldOf('moves:MOVE_TACKLE', 'power')

    expect(field.editable).toBe(false)
    expect(field.value).toBe('')
    expect(field.reason).toContain('preprocessor branch')
  })

  it("refuses Tackle's accuracy, a gen-config ternary", () => {
    const field = moveFieldOf('moves:MOVE_TACKLE', 'accuracy')

    expect(field.editable).toBe(false)
    expect(field.valueKind).toBe('expression')
    expect(field.value).toBe('B_UPDATED_MOVE_DATA >= GEN_5 ? 100 : 95')
  })

  it("says Quick Attack's priority names a macro the file defines, not a value", () => {
    const field = moveFieldOf('moves:MOVE_QUICK_ATTACK', 'priority')

    expect(field.editable).toBe(false)
    expect(field.valueKind).toBe('computed')
  })

  it('still offers power for Pound, which states it plainly, even though Tackle cannot', () => {
    expect(moveFieldOf('moves:MOVE_POUND', 'power').editable).toBe(true)
    expect(movesReader().availability().writableFields).toContain('power')
  })

  it('offers no box for secondaryEffectChance or flags, which this struct has no single field for', () => {
    const values = movesReader().readEntityById('moves:MOVE_POUND').values

    expect(values.secondaryEffectChance).toBeUndefined()
    expect(values.flags).toBeUndefined()
  })

  it('plans and applies a one-line change to pp, leaving Tackle intact', () => {
    const before = movesReader().readEntityById('moves:MOVE_TACKLE')
    const plan = movesReader().planEntityUpdate({
      entityId: 'moves:MOVE_TACKLE',
      baseRevision: before.revision,
      changes: { pp: { before: 35, after: 10 } }
    })
    applyDataTableWrite(plan)

    expect(readFileSync(join(root, MOVES_FILE), 'utf8')).toContain('.pp = 10,')
    expect(movesReader().readEntityById('moves:MOVE_TACKLE').values.pp).toBe(10)
    // The branch-guarded power is untouched by an edit to a neighbouring field.
    expect(readFileSync(join(root, MOVES_FILE), 'utf8')).toContain('.power = 50,')
  })
})

describe('abilities table', () => {
  it('lists every ability the project declares, by the name it states', () => {
    const page = abilitiesReader().list({ search: '', offset: 0, limit: 100 })

    expect(page.total).toBe(2)
    expect(page.items.map((item) => item.label)).toEqual(['Keen Eye', '-------'])
    expect(page.items[0].id).toBe('abilities:ABILITY_KEEN_EYE')
  })

  it('carries the enum value as numericId, not the file position', () => {
    const page = abilitiesReader().list({ search: '', offset: 0, limit: 100 })

    // ABILITY_KEEN_EYE is declared first (index 0) but is 51 in the
    // constants fixture; a reader that counted instead of resolving would
    // report 0 here.
    const keenEye = page.items.find((item) => item.id === 'abilities:ABILITY_KEEN_EYE')
    expect(keenEye?.numericId).toBe(51)

    const none = page.items.find((item) => item.id === 'abilities:ABILITY_NONE')
    expect(none?.numericId).toBe(0)
  })

  it('unwraps the name and description out of their string macros', () => {
    const values = abilitiesReader().readEntityById('abilities:ABILITY_KEEN_EYE').values

    expect(values.name).toBe('Keen Eye')
    expect(values.description).toBe("Accuracy can't be lowered.")
  })

  it('refuses both name and description, because renaming replaces the whole statement', () => {
    expect(abilityFieldOf('abilities:ABILITY_KEEN_EYE', 'name').editable).toBe(false)
    expect(abilityFieldOf('abilities:ABILITY_KEEN_EYE', 'description').editable).toBe(false)
    expect(abilitiesReader().availability().writableFields).toEqual([])
  })

  it('offers no box for behavior, which struct AbilityInfo has no field for', () => {
    const values = abilitiesReader().readEntityById('abilities:ABILITY_KEEN_EYE').values

    expect(values.behavior).toBeUndefined()
  })

  it('refuses an ability this project does not declare', () => {
    expect(() => abilitiesReader().readEntityById('abilities:ABILITY_STENCH')).toThrow(
      /declares no ABILITY_STENCH/
    )
  })
})

describe('types table', () => {
  it('lists every type the project declares, without picking up the effectiveness table', () => {
    const page = typesReader().list({ search: '', offset: 0, limit: 100 })

    expect(page.total).toBe(2)
    expect(page.items.map((item) => item.label)).toEqual(['Normal', 'Steel'])
    expect(page.items[1].id).toBe('types:TYPE_STEEL')
  })

  it('carries the enum value as numericId, not the file position', () => {
    const page = typesReader().list({ search: '', offset: 0, limit: 100 })

    // TYPE_STEEL is declared second in gTypesInfo (index 1) but is 9 in the
    // constants fixture.
    const steel = page.items.find((item) => item.id === 'types:TYPE_STEEL')
    expect(steel?.numericId).toBe(9)
  })

  it("reads Steel's real gTypesInfo entry, not the effectiveness table's positional row", () => {
    const values = typesReader().readEntityById('types:TYPE_STEEL').values

    expect(values.name).toBe('Steel')
    expect(values.damageClass).toBe('DAMAGE_CATEGORY_PHYSICAL')
    expect(values.palette).toBe(13)
  })

  it('offers boxes for damageClass and palette, which gTypesInfo states plainly', () => {
    const writable = typesReader().availability().writableFields

    expect(writable).toContain('damageClass')
    expect(writable).toContain('palette')
    expect(typeFieldOf('types:TYPE_STEEL', 'palette').editable).toBe(true)
    expect(typeFieldOf('types:TYPE_STEEL', 'damageClass').editable).toBe(true)
  })

  it('refuses name, because renaming replaces the whole statement', () => {
    expect(typeFieldOf('types:TYPE_STEEL', 'name').editable).toBe(false)
    expect(typesReader().availability().writableFields).not.toContain('name')
  })

  it('offers no box for matchups or icon, which this schema has no single field for', () => {
    const values = typesReader().readEntityById('types:TYPE_STEEL').values

    expect(values.matchups).toBeUndefined()
    expect(values.icon).toBeUndefined()
  })

  it('plans and applies a one-line change to palette, leaving the effectiveness table intact', () => {
    const before = typesReader().readEntityById('types:TYPE_STEEL')
    const plan = typesReader().planEntityUpdate({
      entityId: 'types:TYPE_STEEL',
      baseRevision: before.revision,
      changes: { palette: { before: 13, after: 7 } }
    })

    expect(plan.changes).toEqual([
      { key: 'TYPE_STEEL', field: 'palette', before: '13', after: '7', line: 22 }
    ])
    applyDataTableWrite(plan)

    const after = readFileSync(join(root, TYPES_FILE), 'utf8')
    expect(after).toContain('.palette = 7,')
    expect(typesReader().readEntityById('types:TYPE_STEEL').values.palette).toBe(7)
    // The positional effectiveness table above gTypesInfo is untouched.
    expect(after).toContain('[TYPE_STEEL]  = {______, ______, ______},')
  })

  it('plans and applies a change to damageClass, a symbol field', () => {
    const before = typesReader().readEntityById('types:TYPE_NORMAL')
    const plan = typesReader().planEntityUpdate({
      entityId: 'types:TYPE_NORMAL',
      baseRevision: before.revision,
      changes: { damageClass: { before: 'DAMAGE_CATEGORY_PHYSICAL', after: 'DAMAGE_CATEGORY_SPECIAL' } }
    })
    applyDataTableWrite(plan)

    expect(typesReader().readEntityById('types:TYPE_NORMAL').values.damageClass).toBe(
      'DAMAGE_CATEGORY_SPECIAL'
    )
  })
})
