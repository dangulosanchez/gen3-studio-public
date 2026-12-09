import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProjectSpeciesForms, SpeciesFormsError } from './forms'

/**
 * A two-species project, matched to the real `form_species_tables.h` and
 * `form_change_tables.h` shape rather than the simplified one a first read of
 * the task might suggest: guarded rows inside an otherwise-plain table, a
 * `FAINT`/`END_BATTLE` pair with no item, and the real terminator —
 * `{FORM_CHANGE_TERMINATOR}`, not `{FORM_CHANGE_END}`, which this project does
 * not declare.
 */
const SPECIES_HEADER = `enum __attribute__((packed)) Species
{
    SPECIES_NONE,
    SPECIES_BULBASAUR,
    SPECIES_IVYSAUR,
    SPECIES_VENUSAUR,
    SPECIES_VENUSAUR_MEGA,
    SPECIES_VENUSAUR_GMAX,
};
`

const ITEMS_HEADER = `#define ITEM_NONE 0
#define ITEM_VENUSAURITE 1
`

const FORM_CHANGE_TYPES_HEADER = `enum FormChanges
{
    FORM_CHANGE_TERMINATOR,
    FORM_CHANGE_ITEM_HOLD,
    FORM_CHANGE_FAINT,
    FORM_CHANGE_END_BATTLE,
    FORM_CHANGE_BATTLE_MEGA_EVOLUTION_ITEM,
    FORM_CHANGE_BATTLE_GIGANTAMAX,
};
`

const SPECIES_PATH = 'src/data/pokemon/species_info/gen_1_families.h'
const SPECIES_FILE = `const struct SpeciesInfo gSpeciesInfo[] =
{
    [SPECIES_IVYSAUR] =
    {
        .baseHP = 60,
        .speciesName = _("Ivysaur"),
    },

    [SPECIES_VENUSAUR] =
    {
        .baseHP = 80,
        .speciesName = _("Venusaur"),
        .formSpeciesIdTable = sVenusaurFormSpeciesIdTable,
        .formChangeTable = sVenusaurFormChangeTable,
    },
};
`

const FORM_SPECIES_PATH = 'src/data/pokemon/form_species_tables.h'
const FORM_SPECIES_FILE = `#if P_FAMILY_BULBASAUR
static const u16 sVenusaurFormSpeciesIdTable[] = {
    SPECIES_VENUSAUR,
#if P_MEGA_EVOLUTIONS
    SPECIES_VENUSAUR_MEGA,
#endif
#if P_GIGANTAMAX_FORMS
    SPECIES_VENUSAUR_GMAX,
#endif
    FORM_SPECIES_END,
};
#endif //P_FAMILY_BULBASAUR
`

const FORM_CHANGE_PATH = 'src/data/pokemon/form_change_tables.h'
const FORM_CHANGE_FILE = `#if P_FAMILY_BULBASAUR
static const struct FormChange sVenusaurFormChangeTable[] =
{
#if P_MEGA_EVOLUTIONS
    {FORM_CHANGE_BATTLE_MEGA_EVOLUTION_ITEM,    SPECIES_VENUSAUR_MEGA, ITEM_VENUSAURITE},
#endif
#if P_GIGANTAMAX_FORMS
    {FORM_CHANGE_BATTLE_GIGANTAMAX,             SPECIES_VENUSAUR_GMAX},
#endif
    {FORM_CHANGE_FAINT,                         SPECIES_VENUSAUR},
    {FORM_CHANGE_END_BATTLE,                    SPECIES_VENUSAUR},
    {FORM_CHANGE_TERMINATOR},
};
#endif //P_FAMILY_BULBASAUR
`

function write(root: string, relative: string, text: string): void {
  mkdirSync(join(root, dirname(relative)), { recursive: true })
  writeFileSync(join(root, relative), text, 'utf8')
}

/** Lines two texts do not share, in the order the second states them. */
function added(before: string, after: string): string[] {
  const from = new Set(before.split('\n'))
  return after.split('\n').filter((line) => !from.has(line))
}

function removed(before: string, after: string): string[] {
  const into = new Set(after.split('\n'))
  return before.split('\n').filter((line) => !into.has(line))
}

describe('ProjectSpeciesForms', () => {
  let root = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gen3-forms-'))
    write(root, 'include/constants/species.h', SPECIES_HEADER)
    write(root, 'include/constants/items.h', ITEMS_HEADER)
    write(root, 'include/constants/moves.h', '#define MOVE_NONE 0\n')
    write(root, 'include/constants/form_change_types.h', FORM_CHANGE_TYPES_HEADER)
    write(root, SPECIES_PATH, SPECIES_FILE)
    write(root, FORM_SPECIES_PATH, FORM_SPECIES_FILE)
    write(root, FORM_CHANGE_PATH, FORM_CHANGE_FILE)
  })

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  const forms = (): ProjectSpeciesForms => new ProjectSpeciesForms(root)

  it('lists the FORM_CHANGE_* methods in enum order, without the terminator', () => {
    expect(forms().methodOptions()).toEqual([
      'FORM_CHANGE_ITEM_HOLD',
      'FORM_CHANGE_FAINT',
      'FORM_CHANGE_END_BATTLE',
      'FORM_CHANGE_BATTLE_MEGA_EVOLUTION_ITEM',
      'FORM_CHANGE_BATTLE_GIGANTAMAX'
    ])
  })

  it('reads three form species and four form changes for Venusaur', () => {
    const view = forms().forms(3)
    expect(view.formSpeciesSymbol).toBe('sVenusaurFormSpeciesIdTable')
    expect(view.formSpecies).toEqual([3, 4, 5])
    expect(view.formChangeSymbol).toBe('sVenusaurFormChangeTable')
    expect(view.formChanges).toEqual([
      { method: 'FORM_CHANGE_BATTLE_MEGA_EVOLUTION_ITEM', targetSpecies: 4, param1: 1 },
      { method: 'FORM_CHANGE_BATTLE_GIGANTAMAX', targetSpecies: 5 },
      { method: 'FORM_CHANGE_FAINT', targetSpecies: 3 },
      { method: 'FORM_CHANGE_END_BATTLE', targetSpecies: 3 }
    ])
  })

  it('reads an empty card for a species with neither table', () => {
    const view = forms().forms(2)
    expect(view.formSpeciesSymbol).toBeNull()
    expect(view.formSpecies).toEqual([])
    expect(view.formChangeSymbol).toBeNull()
    expect(view.formChanges).toEqual([])
  })

  it('refuses the single-table edit on a species with no table yet, and says to use planFormsEdit', () => {
    expect(() => forms().planFormSpeciesEdit(2, [2])).toThrow(/planFormsEdit/)
    expect(() => forms().planFormChangesEdit(2, [{ method: 'FORM_CHANGE_FAINT', targetSpecies: 2 }])).toThrow(
      /planFormsEdit/
    )
  })

  it('removes the Gigantamax row as exactly one line, leaving its #if/#endif standing', () => {
    const plans = forms().planFormSpeciesEdit(3, [3, 4])
    expect(plans).toHaveLength(1)
    const { before, after } = plans[0]
    expect(removed(before, after)).toEqual(['    SPECIES_VENUSAUR_GMAX,'])
    expect(added(before, after)).toEqual([])
    // The now-empty guard is left exactly as it was.
    expect(after).toContain('#if P_GIGANTAMAX_FORMS\n#endif')
    expect(after).toContain('SPECIES_VENUSAUR,\n#if P_MEGA_EVOLUTIONS\n    SPECIES_VENUSAUR_MEGA,')
  })

  it('adds a species as one appended line before the sentinel', () => {
    const before = forms().forms(3).formSpecies
    const plans = forms().planFormSpeciesEdit(3, [...before, 2])
    expect(added(plans[0].before, plans[0].after)).toEqual(['    SPECIES_IVYSAUR,'])
    expect(plans[0].after).toContain('    SPECIES_IVYSAUR,\n    FORM_SPECIES_END,')
  })

  it('says nothing changed when the id table already reads that way', () => {
    const plans = forms().planFormSpeciesEdit(3, forms().forms(3).formSpecies)
    expect(plans[0].unchanged).toBe(true)
  })

  it('removes the Gigantamax change row as one line, keeping the mega row intact', () => {
    const view = forms().forms(3)
    const wanted = view.formChanges.filter((row) => row.method !== 'FORM_CHANGE_BATTLE_GIGANTAMAX')
    const plans = forms().planFormChangesEdit(3, wanted)
    expect(plans).toHaveLength(1)
    const { before, after } = plans[0]
    expect(removed(before, after)).toEqual([
      '    {FORM_CHANGE_BATTLE_GIGANTAMAX,             SPECIES_VENUSAUR_GMAX},'
    ])
    expect(after).toContain(
      '{FORM_CHANGE_BATTLE_MEGA_EVOLUTION_ITEM,    SPECIES_VENUSAUR_MEGA, ITEM_VENUSAURITE}'
    )
  })

  it('splices a same-length change in place, leaving every other row untouched', () => {
    const view = forms().forms(3)
    const wanted = view.formChanges.map((row) =>
      row.method === 'FORM_CHANGE_BATTLE_MEGA_EVOLUTION_ITEM' ? { ...row, param1: 'ITEM_NONE' } : row
    )
    const plans = forms().planFormChangesEdit(3, wanted)
    expect(plans[0].after).toContain(
      '{FORM_CHANGE_BATTLE_MEGA_EVOLUTION_ITEM, SPECIES_VENUSAUR_MEGA, ITEM_NONE}'
    )
    expect(plans[0].after).toContain('{FORM_CHANGE_BATTLE_GIGANTAMAX,             SPECIES_VENUSAUR_GMAX}')
  })

  it('refuses to edit a shared table without saying so is a guess', () => {
    write(
      root,
      SPECIES_PATH,
      SPECIES_FILE.replace(
        '[SPECIES_IVYSAUR] =\n    {\n        .baseHP = 60,\n        .speciesName = _("Ivysaur"),\n    },',
        '[SPECIES_IVYSAUR] =\n    {\n        .baseHP = 60,\n        .speciesName = _("Ivysaur"),\n        ' +
          '.formSpeciesIdTable = sVenusaurFormSpeciesIdTable,\n    },'
      )
    )
    expect(() => forms().planFormSpeciesEdit(3, [3])).toThrow(/also named by SPECIES_IVYSAUR/)
  })

  it('creates both tables and points the species at them, for a species with neither yet', () => {
    const plans = forms().planFormsEdit(2, [2, 3], [])
    expect(plans).toHaveLength(3)

    const speciesPlan = plans.find((plan) => plan.path.endsWith(FORM_SPECIES_PATH))
    expect(speciesPlan?.after).toContain('static const u16 sIvysaurFormSpeciesIdTable[] = {')
    expect(speciesPlan?.after).toContain('    SPECIES_IVYSAUR,\n    SPECIES_VENUSAUR,\n    FORM_SPECIES_END,')

    const changePlan = plans.find((plan) => plan.path.endsWith(FORM_CHANGE_PATH))
    expect(changePlan?.after).toContain('static const struct FormChange sIvysaurFormChangeTable[] =')
    expect(changePlan?.after).toContain('{FORM_CHANGE_TERMINATOR}')

    const entryPlan = plans.find((plan) => plan.path.endsWith(SPECIES_PATH))
    expect(entryPlan?.after).toContain('.formSpeciesIdTable = sIvysaurFormSpeciesIdTable,')
    expect(entryPlan?.after).toContain('.formChangeTable = sIvysaurFormChangeTable,')
  })

  it('refuses a species this project does not declare', () => {
    expect(() => forms().forms(400)).toThrow(SpeciesFormsError)
  })

  it('rewrites the touched file on disk when applied', () => {
    const plans = forms().planFormSpeciesEdit(3, [3, 4])
    writeFileSync(plans[0].path, plans[0].after, 'utf8')
    expect(readFileSync(join(root, FORM_SPECIES_PATH), 'utf8')).not.toContain('SPECIES_VENUSAUR_GMAX')
    expect(readFileSync(join(root, FORM_SPECIES_PATH), 'utf8')).toContain('SPECIES_VENUSAUR_MEGA')
  })
})
