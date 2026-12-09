import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProjectSpeciesTables, SpeciesTableError } from './learnsets'

/**
 * A four-file project, written here rather than copied from one.
 *
 * Everything this reader has to get right fits in a hundred lines: a shared
 * array, two generation files where only one compiles, a move id past the ROM's
 * `0x1ff`, an evolution with a `CONDITIONS(...)` tail, and one with a `#if`
 * inside the macro. Writing the fixture rather than copying it also means these
 * tests cannot reach the user's checkout, which is the rule that has been
 * broken three times.
 */
const CONFIG = `#define GEN_1 1
#define GEN_2 2
#define GEN_3 3
#define GEN_4 4
#define GEN_5 5
#define GEN_6 6
#define GEN_7 7
#define GEN_8 8
#define GEN_9 9
#define GEN_LATEST GEN_9
#define P_LVL_UP_LEARNSETS GEN_LATEST
#define P_GEN_4_CROSS_EVOS TRUE
`

const SPECIES_HEADER = `enum __attribute__((packed)) Species
{
    SPECIES_NONE = 0,
    SPECIES_BULBASAUR,
    SPECIES_IVYSAUR,
    SPECIES_PIKACHU,
    SPECIES_RAICHU,
    SPECIES_EEVEE,
    SPECIES_JOLTEON,
    SPECIES_LEAFEON,
};
`

const MOVES_HEADER = `enum __attribute__((packed)) Move
{
    MOVE_NONE,
    MOVE_POUND,
    MOVE_TACKLE,
    MOVE_GROWL,
    MOVE_VINE_WHIP,
    MOVE_THUNDER_SHOCK,
    MOVE_TERA_BLAST = 900,
};
`

const ITEMS_HEADER = `enum ItemId
{
    ITEM_NONE = 0,
    ITEM_THUNDER_STONE,
    ITEM_LEAF_STONE,
};
`

/** Trimmed to the one enum this reader reads out of `pokemon.h`. */
const POKEMON_HEADER = `enum EvolutionMethods {
    EVO_NONE,                   // Not an actual evolution.
    EVO_LEVEL,                  // Reaches the specified level
    EVO_TRADE,                  // Is traded
    EVO_ITEM,                   // An item is used on it
    EVO_SPIN                    // The player spins
};
`

const learnsetFile = (
  whip: string
): string => `#define LEVEL_UP_MOVE(lvl, moveLearned) {.move = moveLearned, .level = lvl}
#define LEVEL_UP_END {.move = LEVEL_UP_MOVE_END, .level = 0}

static const struct LevelUpMove sBulbasaurLevelUpLearnset[] = {
    LEVEL_UP_MOVE( 1, MOVE_TACKLE),
    LEVEL_UP_MOVE( 7, ${whip}),
    LEVEL_UP_MOVE(13, MOVE_TERA_BLAST),
    LEVEL_UP_END
};

static const struct LevelUpMove sPikachuLevelUpLearnset[] = {
    LEVEL_UP_MOVE( 1, MOVE_THUNDER_SHOCK),
    LEVEL_UP_END
};

static const struct LevelUpMove sEeveeLevelUpLearnset[] = {
    LEVEL_UP_MOVE( 1, MOVE_TACKLE),
    LEVEL_UP_END
};
`

const SPECIES_FILE = `#ifdef __INTELLISENSE__
const struct SpeciesInfo gSpeciesInfoGen1[] =
{
#endif

    [SPECIES_BULBASAUR] =
    {
        .baseHP = 45,
        .levelUpLearnset = sBulbasaurLevelUpLearnset,
        .evolutions = EVOLUTION({EVO_LEVEL, 16, SPECIES_IVYSAUR}),
    },

    [SPECIES_IVYSAUR] =
    {
        .baseHP = 60,
        .levelUpLearnset = sBulbasaurLevelUpLearnset,
    },

    [SPECIES_PIKACHU] =
    {
        .baseHP = 35,
        .levelUpLearnset = sPikachuLevelUpLearnset,
        .evolutions = EVOLUTION({EVO_ITEM, ITEM_THUNDER_STONE, SPECIES_RAICHU, CONDITIONS({IF_MIN_FRIENDSHIP, 220})}),
    },

    [SPECIES_EEVEE] =
    {
        .baseHP = 55,
        .levelUpLearnset = sEeveeLevelUpLearnset,
        .evolutions = EVOLUTION({EVO_ITEM, ITEM_THUNDER_STONE, SPECIES_JOLTEON}
                            #if P_GEN_4_CROSS_EVOS
                                ,{EVO_ITEM, ITEM_LEAF_STONE, SPECIES_LEAFEON}
                            #endif
                            ),
    },

#ifdef __INTELLISENSE__
};
#endif
`

const SPECIES_PATH = 'src/data/pokemon/species_info/gen_1_families.h'
const GEN_1 = 'src/data/pokemon/level_up_learnsets/gen_1.h'
const GEN_9 = 'src/data/pokemon/level_up_learnsets/gen_9.h'

function write(root: string, relative: string, text: string): void {
  mkdirSync(join(root, dirname(relative)), { recursive: true })
  writeFileSync(join(root, relative), text, 'utf8')
}

describe('ProjectSpeciesTables', () => {
  let root = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gen3-learnsets-'))
    write(root, 'include/config/general.h', CONFIG)
    write(root, 'include/constants/species.h', SPECIES_HEADER)
    write(root, 'include/constants/moves.h', MOVES_HEADER)
    write(root, 'include/constants/items.h', ITEMS_HEADER)
    write(root, 'include/constants/pokemon.h', POKEMON_HEADER)
    write(root, GEN_1, learnsetFile('MOVE_POUND'))
    write(root, GEN_9, learnsetFile('MOVE_VINE_WHIP'))
    write(root, SPECIES_PATH, SPECIES_FILE)
  })

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  const tables = (): ProjectSpeciesTables => new ProjectSpeciesTables(root)

  it('numbers a species by its constant, not by its place in the file', () => {
    expect(tables().speciesKey(1)).toBe('SPECIES_BULBASAUR')
    expect(tables().speciesKey(5)).toBe('SPECIES_EEVEE')
    expect(() => tables().speciesKey(400)).toThrow(SpeciesTableError)
  })

  it('reads the level-up rows of the file the build compiles', () => {
    const view = tables().learnset(1)
    expect(view.symbol).toBe('sBulbasaurLevelUpLearnset')
    // MOVE_VINE_WHIP, not MOVE_POUND: gen_9.h is the one `P_LVL_UP_LEARNSETS`
    // selects, and gen_1.h is dead text even for a Kanto species.
    expect(view.entries).toEqual([
      { level: 1, move: 2 },
      { level: 7, move: 4 },
      { level: 13, move: 900 }
    ])
  })

  it('hands back a move id past the contract`s 0x1ff rather than dropping it', () => {
    expect(tables().learnset(1).entries.at(-1)).toEqual({ level: 13, move: 900 })
  })

  it('names every species that points at the same array', () => {
    expect(tables().learnset(1).sharedWith).toEqual([
      { id: '1', describedBy: 'SPECIES_BULBASAUR' },
      { id: '2', describedBy: 'SPECIES_IVYSAUR' }
    ])
  })

  it('refuses to edit a shared array until the sharing is accepted', () => {
    expect(() => tables().planLearnsetEdit(1, [{ level: 1, move: 2 }], false)).toThrow(
      /also named by SPECIES_IVYSAUR/
    )
  })

  it('adds one row as one added line, in the compiled file only', () => {
    const view = tables().learnset(1)
    const plans = tables().planLearnsetEdit(
      1,
      [...view.entries, { level: 3, move: 3 }].sort((a, b) => a.level - b.level),
      true
    )

    expect(plans).toHaveLength(1)
    expect(plans[0].path).toBe(join(root, GEN_9))
    expect(added(plans[0].before, plans[0].after)).toEqual(['    LEVEL_UP_MOVE( 3, MOVE_GROWL),'])
    expect(readFileSync(join(root, GEN_1), 'utf8')).toBe(learnsetFile('MOVE_POUND'))
  })

  it('says nothing changed when the rows already read that way', () => {
    const view = tables().learnset(1)
    const plans = tables().planLearnsetEdit(1, view.entries, true)
    expect(plans[0].unchanged).toBe(true)
  })

  it('detaches by copying the array into every generation file and repointing', () => {
    const plans = tables().planLearnsetDetach(2)
    expect(plans.map((plan) => plan.path)).toEqual([
      join(root, GEN_1),
      join(root, GEN_9),
      join(root, SPECIES_PATH)
    ])
    for (const plan of plans.slice(0, 2)) {
      expect(plan.after).toContain('static const struct LevelUpMove sIvysaurLevelUpLearnset[] = {')
    }
    expect(plans[2].after).toContain('.levelUpLearnset = sIvysaurLevelUpLearnset')
    // Bulbasaur's own line is untouched: only Ivysaur's entry is repointed.
    expect(plans[2].after).toContain(
      '.levelUpLearnset = sBulbasaurLevelUpLearnset,\n        .evolutions'
    )
  })

  it('will not detach a species that already has its own array', () => {
    expect(() => tables().planLearnsetDetach(3)).toThrow(/already this species' own copy/)
  })

  it('reads the evolution methods from the header, in enum order', () => {
    expect(tables().methodLabels()).toEqual([
      'EVO_NONE',
      'EVO_LEVEL',
      'EVO_TRADE',
      'EVO_ITEM',
      'EVO_SPIN'
    ])
  })

  it('reads a slot as three numbers and pads to the ROM`s eight', () => {
    const view = tables().evolutions(1)
    expect(view.slotCount).toBe(8)
    expect(view.slots[0]).toEqual({ method: 1, parameter: 16, target: 2 })
    expect(view.slots.slice(1)).toEqual(
      Array.from({ length: 7 }, () => ({ method: 0, parameter: 0, target: 0 }))
    )
  })

  it('changes one slot as one changed line', () => {
    const view = tables().evolutions(1)
    const plans = tables().planEvolutionEdit(1, [
      { ...view.slots[0], parameter: 18 },
      ...view.slots.slice(1)
    ])
    expect(plans[0].path).toBe(join(root, SPECIES_PATH))
    expect(added(plans[0].before, plans[0].after)).toEqual([
      '        .evolutions = EVOLUTION({EVO_LEVEL, 18, SPECIES_IVYSAUR}),'
    ])
  })

  it('keeps a CONDITIONS tail the contract has no field for', () => {
    const view = tables().evolutions(3)
    const plans = tables().planEvolutionEdit(3, [
      { ...view.slots[0], target: 7 },
      ...view.slots.slice(1)
    ])
    expect(plans[0].after).toContain(
      '{EVO_ITEM, ITEM_THUNDER_STONE, SPECIES_LEAFEON, CONDITIONS({IF_MIN_FRIENDSHIP, 220})}'
    )
  })

  it('writes a changed item parameter back as its ITEM_ name', () => {
    const view = tables().evolutions(3)
    const plans = tables().planEvolutionEdit(3, [
      { ...view.slots[0], parameter: 2 },
      ...view.slots.slice(1)
    ])
    expect(plans[0].after).toContain('{EVO_ITEM, ITEM_LEAF_STONE, SPECIES_RAICHU')
  })

  it('adds a row where the list has no #if in it', () => {
    const view = tables().evolutions(1)
    const plans = tables().planEvolutionEdit(1, [
      view.slots[0],
      { method: 3, parameter: 1, target: 4 },
      ...view.slots.slice(2)
    ])
    expect(plans[0].after).toContain('{EVO_ITEM, ITEM_THUNDER_STONE, SPECIES_RAICHU}')
    expect(plans[0].after).toContain('{EVO_LEVEL, 16, SPECIES_IVYSAUR}')
  })

  it('removes the statement when every slot is emptied', () => {
    const plans = tables().planEvolutionEdit(
      1,
      Array.from({ length: 8 }, () => ({ method: 0, parameter: 0, target: 0 }))
    )
    expect(plans[0].after).toContain(
      '        .levelUpLearnset = sBulbasaurLevelUpLearnset,\n    },'
    )
  })

  it('changes a row inside a #if list, and refuses to add one', () => {
    const view = tables().evolutions(5)
    expect(view.slots.slice(0, 2)).toEqual([
      { method: 3, parameter: 1, target: 6 },
      { method: 3, parameter: 2, target: 7 }
    ])

    const changed = tables().planEvolutionEdit(5, [
      { ...view.slots[0], target: 7 },
      ...view.slots.slice(1)
    ])
    expect(changed[0].after).toContain('#if P_GEN_4_CROSS_EVOS')

    expect(() =>
      tables().planEvolutionEdit(5, [
        ...view.slots.slice(0, 2),
        { method: 1, parameter: 40, target: 4 },
        ...view.slots.slice(3)
      ])
    ).toThrow(/#if inside EVOLUTION/)
  })
})

/**
 * The lines `after` states where `before` did not, positionally.
 *
 * Not a set difference. `gen_9.h` holds 143,942 `LEVEL_UP_MOVE` lines and
 * plenty of species learn Growl at level 3, so a set difference reports an
 * inserted line as no change at all — which is the failure this helper was
 * written the second time to avoid.
 */
function added(before: string, after: string): string[] {
  const was = before.split('\n')
  const now = after.split('\n')

  let head = 0
  while (head < was.length && head < now.length && was[head] === now[head]) head += 1

  let tail = 0
  while (
    tail < was.length - head &&
    tail < now.length - head &&
    was[was.length - 1 - tail] === now[now.length - 1 - tail]
  ) {
    tail += 1
  }

  return now.slice(head, now.length - tail)
}

/* -------------------------------------------------------------------------- */
/* The real hack, when one is pointed at                                      */
/* -------------------------------------------------------------------------- */

const project = process.env.GEN3_EXPANSION_PROJECT

/**
 * What the fixture cannot prove: that these shapes are the shapes the hack has.
 *
 * Read-only against the checkout itself; the one write test copies the five
 * directories it needs into a temp project first, because a test that took the
 * default path has written into the user's hack three times.
 */
describe('ProjectSpeciesTables against a real project', () => {
  const enabled = Boolean(project && existsSync(project))
  const only = (name: string, body: () => void): void => {
    it(name, () => {
      if (!enabled) return
      body()
    })
  }

  only('reads more than ten level-up rows for Bulbasaur', () => {
    const view = new ProjectSpeciesTables(project as string).learnset(1)
    expect(view.symbol).toBe('sBulbasaurLevelUpLearnset')
    expect(view.entries.length).toBeGreaterThan(10)
  })

  // The level itself is not asserted: `GEN3_EXPANSION_PROJECT` is usually the
  // scratch copy the capture harness writes to, and that harness changes
  // Bulbasaur's evolution level on purpose. That it reads 16 on a pristine hack
  // is the harness's assertion, where it is checked against the diff.
  only('reads Bulbasaur as evolving into Ivysaur by level', () => {
    const tables = new ProjectSpeciesTables(project as string)
    const view = tables.evolutions(1)
    expect(view.methodLabels[view.slots[0].method]).toBe('EVO_LEVEL')
    expect(view.slots[0].target).toBe(tables.speciesId('SPECIES_IVYSAUR'))
    expect(view.slots[0].parameter).toBeGreaterThan(0)
  })

  only('gives Eevee every evolution row the file states', () => {
    const view = new ProjectSpeciesTables(project as string).evolutions(133)
    expect(view.slotCount).toBeGreaterThanOrEqual(8)
    expect(view.slots.filter((slot) => slot.target !== 0).length).toBe(view.slotCount)
  })

  only('adds a row to a copy of the hack and changes one line', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'gen3-learnsets-hack-'))
    try {
      for (const directory of ['include/config', 'include/constants', 'src/data/pokemon']) {
        cpSync(join(project as string, directory), join(scratch, directory), { recursive: true })
      }

      const tables = new ProjectSpeciesTables(scratch)
      const before = tables.learnset(1)
      const move = before.entries[0].move
      const plans = tables.planLearnsetEdit(
        1,
        [...before.entries, { level: 3, move }].sort((a, b) => a.level - b.level),
        true
      )
      expect(plans[0].path).toContain('level_up_learnsets')
      expect(added(plans[0].before, plans[0].after)).toEqual([
        expect.stringMatching(/^ {4}LEVEL_UP_MOVE\( 3, MOVE_\w+\),$/)
      ])
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
