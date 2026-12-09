import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBerryIdOrder, readFirmnessLabels, readProjectFlavourTables } from './flavours'

interface FixtureOptions {
  /** `GEN_3` unless a test wants to prove the toggle is actually read. */
  readonly yieldRate?: string
  readonly growthRate?: string
  readonly sixStages?: string
  /** Extra berry blocks, appended to the two the fixture always writes. */
  readonly extraBerries?: string
}

/**
 * The smallest project shaped like the real one.
 *
 * Every shape here is one the user's project actually uses and one the reader
 * would get wrong if it guessed: the list macro instead of an explicit enum,
 * the `.info` nesting, a configuration-dependent yield, a nature stated as two
 * stats, and a berry whose `.info` omits half its fields.
 */
function fixture(options: FixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'gen3-flavours-'))
  mkdirSync(join(root, 'include', 'constants'), { recursive: true })
  mkdirSync(join(root, 'include', 'config'), { recursive: true })
  mkdirSync(join(root, 'src'), { recursive: true })

  writeFileSync(join(root, 'include', 'global.berry.h'), '#define BERRY_NAME_LENGTH 6\n')

  writeFileSync(
    join(root, 'include', 'config', 'general.h'),
    ['#define GEN_3 2', '#define GEN_4 3', '#define GEN_6 5', '#define GEN_7 6', ''].join('\n')
  )
  writeFileSync(
    join(root, 'include', 'config', 'overworld.h'),
    [
      '#define GEN_6_XY GEN_6',
      '#define GEN_6_ORAS GEN_7 + 1',
      `#define OW_BERRY_GROWTH_RATE ${options.growthRate ?? 'GEN_3'}  // how long a plant takes`,
      `#define OW_BERRY_YIELD_RATE  ${options.yieldRate ?? 'GEN_3'}  // how many it gives`,
      `#define OW_BERRY_SIX_STAGES  ${options.sixStages ?? 'FALSE'}`,
      ''
    ].join('\n')
  )

  writeFileSync(
    join(root, 'include', 'constants', 'berries.h'),
    ['#define FOREACH_BERRY(F) \\', '    F(CHERI) \\', '    F(CHESTO)', ''].join('\n')
  )
  writeFileSync(
    join(root, 'include', 'constants', 'items.h'),
    [
      'enum BerryId',
      '{',
      '    BERRY_ID_NONE,',
      '    FOREACH_BERRY(UNPACK_BERRY_ID)',
      '    BERRY_ID_ENGIMA_E_READER,',
      '    NUM_BERRIES = BERRY_ID_ENGIMA_E_READER,',
      '};',
      ''
    ].join('\n')
  )
  writeFileSync(
    join(root, 'include', 'constants', 'berry.h'),
    [
      'enum BerryFirmness',
      '{',
      '    BERRY_FIRMNESS_UNKNOWN,',
      '    BERRY_FIRMNESS_VERY_SOFT,',
      '    BERRY_FIRMNESS_SOFT,',
      '    BERRY_FIRMNESS_SUPER_HARD,',
      '};',
      ''
    ].join('\n')
  )
  writeFileSync(
    join(root, 'include', 'constants', 'pokemon.h'),
    [
      '#define NATURE_HARDY  0',
      '#define NATURE_LONELY 1',
      'enum __attribute__((packed)) Stat',
      '{',
      '    STAT_HP,',
      '    STAT_ATK,',
      '    STAT_DEF,',
      '    STAT_SPEED,',
      '    STAT_SPATK,',
      '    STAT_SPDEF,',
      '};',
      ''
    ].join('\n')
  )

  writeFileSync(
    join(root, 'src', 'berry.c'),
    [
      '#define GROWTH_DURATION(g3, g4, xy, oras) OW_BERRY_GROWTH_RATE == GEN_3 ? g3 : OW_BERRY_GROWTH_RATE == GEN_4 ? g4 : OW_BERRY_GROWTH_RATE == GEN_6_XY ? xy : oras',
      '#define YIELD_RATE(g3, g4, xy, oras) OW_BERRY_YIELD_RATE == GEN_3 ? g3 : OW_BERRY_YIELD_RATE == GEN_4 ? g4 : OW_BERRY_YIELD_RATE == GEN_6_XY ? xy : oras',
      '',
      'const struct Berry gBerries[NUM_BERRIES + 1] =',
      '{',
      '    [BERRY_ID_NONE] = {',
      '        .info = {',
      '            .name = _("?????"),',
      '        },',
      '    },',
      '    [BERRY_ID_CHERI] =',
      '    {',
      '        .info = {',
      '            .name = _("Cheri"),',
      '            .firmness = BERRY_FIRMNESS_SOFT,',
      '            .size = 20,',
      '            .maxYield = YIELD_RATE(3, 5, 15, 20),',
      '            .minYield = YIELD_RATE(2, 2, 4, 4),',
      '            .growthDuration = GROWTH_DURATION(12, 12, 18, 24),',
      '            .spicy = 10,',
      '            .dry = 0,',
      '            .sweet = 0,',
      '            .bitter = 0,',
      '            .sour = 0,',
      '            .smoothness = 25,',
      '        },',
      '        .naturalGiftPower = 80,',
      '    },',
      '    [BERRY_ID_CHESTO] =',
      '    {',
      '        .info = {',
      '            .name = _("Chesto"),',
      '            .firmness = BERRY_FIRMNESS_SUPER_HARD,',
      '            .size = 80,',
      '            .dry = 10,',
      '        },',
      '    },',
      options.extraBerries ?? '',
      '};',
      ''
    ].join('\n')
  )

  writeFileSync(
    join(root, 'src', 'pokemon.c'),
    [
      'const struct NatureInfo gNaturesInfo[NUM_NATURES] =',
      '{',
      '    [NATURE_HARDY] =',
      '    {',
      '        .name = COMPOUND_STRING("Hardy"),',
      '        .statUp = STAT_ATK,',
      '        .statDown = STAT_ATK,',
      '    },',
      '    [NATURE_LONELY] =',
      '    {',
      '        .name = COMPOUND_STRING("Lonely"),',
      '        .statUp = STAT_ATK,',
      '        .statDown = STAT_DEF,',
      '    },',
      '};',
      ''
    ].join('\n')
  )

  return root
}

describe('readBerryIdOrder', () => {
  it('numbers the list macro from the enum that expands it', () => {
    const order = readBerryIdOrder(fixture())
    expect(order.get('BERRY_ID_NONE')).toBe(0)
    expect(order.get('BERRY_ID_CHERI')).toBe(1)
    expect(order.get('BERRY_ID_CHESTO')).toBe(2)
  })

  it('numbers the slot declared after the list, which shares its comma', () => {
    // `FOREACH_BERRY(UNPACK_BERRY_ID)` carries its own commas and so has none
    // after it. A reader that treats the whole part as the macro loses the
    // E-Reader berry, and `gBerries` states one.
    expect(readBerryIdOrder(fixture()).get('BERRY_ID_ENGIMA_E_READER')).toBe(3)
  })

  it('does not count NUM_BERRIES, which is another name for the slot above it', () => {
    expect(readBerryIdOrder(fixture()).has('NUM_BERRIES')).toBe(false)
  })

  it('is empty rather than wrong when the enum is not there', () => {
    expect(readBerryIdOrder(mkdtempSync(join(tmpdir(), 'gen3-flavours-empty-'))).size).toBe(0)
  })
})

describe('readFirmnessLabels', () => {
  it('reads the words from the project enum, not from a list of its own', () => {
    expect(readFirmnessLabels(fixture())).toEqual(['Unknown', 'Very soft', 'Soft', 'Super hard'])
  })
})

describe('readProjectFlavourTables', () => {
  it('reads a berry through its .info nesting', () => {
    const cheri = readProjectFlavourTables(fixture()).berries.find(
      (berry) => berry.constant === 'BERRY_ID_CHERI'
    )
    expect(cheri).toMatchObject({
      id: 1,
      name: 'Cheri',
      firmness: 2,
      firmnessName: 'Soft',
      size: 20,
      spicy: 10,
      smoothness: 25,
      unresolved: []
    })
  })

  it('leaves out BERRY_ID_NONE, which is the sentinel and not a berry', () => {
    const berries = readProjectFlavourTables(fixture()).berries
    expect(berries.map((berry) => berry.constant)).not.toContain('BERRY_ID_NONE')
  })

  it('reads zero for a field the initialiser omits, as C does', () => {
    // Chesto states no flavours but `.dry`, and no yields at all. Those are
    // zero in the compiled table, and reporting them as unreadable would cry
    // wolf on half the file.
    const chesto = readProjectFlavourTables(fixture()).berries.find(
      (berry) => berry.constant === 'BERRY_ID_CHESTO'
    )
    expect(chesto).toMatchObject({ dry: 10, spicy: 0, maxYield: 0, unresolved: [] })
  })

  it('picks the yield the open configuration compiles, not the first argument', () => {
    const gen3 = readProjectFlavourTables(fixture()).berries[0]
    const oras = readProjectFlavourTables(fixture({ yieldRate: 'GEN_6_ORAS' })).berries[0]
    const xy = readProjectFlavourTables(fixture({ yieldRate: 'GEN_6_XY' })).berries[0]
    expect([gen3.maxYield, xy.maxYield, oras.maxYield]).toEqual([3, 15, 20])
  })

  it('picks the growth duration the open configuration compiles', () => {
    expect(readProjectFlavourTables(fixture()).berries[0].growthDuration).toBe(12)
    expect(
      readProjectFlavourTables(fixture({ growthRate: 'GEN_6_XY' })).berries[0].growthDuration
    ).toBe(18)
  })

  it('reports how many stages a plant passes through rather than dividing by them', () => {
    expect(readProjectFlavourTables(fixture()).growthStages).toBe(4)
    expect(readProjectFlavourTables(fixture({ sixStages: 'TRUE' })).growthStages).toBe(6)
  })

  it('reads the name capacity the project declares, not the ROM struct', () => {
    expect(readProjectFlavourTables(fixture()).nameCapacity).toBe(7)
  })

  it('turns a pair of stats into the five-column row the editor draws', () => {
    const natures = readProjectFlavourTables(fixture()).natures
    expect(natures.map((nature) => nature.name)).toEqual(['Hardy', 'Lonely'])
    // The same stat up and down is how expansion writes a neutral nature.
    expect(natures[0].modifiers).toEqual([0, 0, 0, 0, 0])
    expect(natures[1].modifiers).toEqual([1, -1, 0, 0, 0])
  })

  describe('a declaration it cannot parse', () => {
    const unreadable = [
      '    [BERRY_ID_ENGIMA_E_READER] =',
      '    {',
      '        .info = {',
      '            .name = _("Enigma"),',
      '            .firmness = BERRY_FIRMNESS_SOFT,',
      '            .size = SOME_MACRO_THIS_READER_HAS_NEVER_SEEN(4) + 1,',
      '            .spicy = 40,',
      '        },',
      '    },'
    ].join('\n')

    it('says what the field reads instead of showing a number the file does not state', () => {
      const berry = readProjectFlavourTables(fixture({ extraBerries: unreadable })).berries.find(
        (entry) => entry.constant === 'BERRY_ID_ENGIMA_E_READER'
      )
      expect(berry?.unresolved).toEqual([
        { field: 'size', text: 'SOME_MACRO_THIS_READER_HAS_NEVER_SEEN(4) + 1' }
      ])
    })

    it('keeps every other field of that berry', () => {
      const berry = readProjectFlavourTables(fixture({ extraBerries: unreadable })).berries.find(
        (entry) => entry.constant === 'BERRY_ID_ENGIMA_E_READER'
      )
      expect(berry).toMatchObject({ name: 'Enigma', firmness: 2, spicy: 40, size: 0 })
    })

    it('still reads the berries around it', () => {
      const berries = readProjectFlavourTables(fixture({ extraBerries: unreadable })).berries
      expect(berries.map((berry) => berry.name)).toEqual(['Cheri', 'Chesto', 'Enigma'])
    })
  })

  it('reports a missing source file rather than throwing', () => {
    const root = mkdtempSync(join(tmpdir(), 'gen3-flavours-bare-'))
    const tables = readProjectFlavourTables(root)
    expect(tables.berries).toEqual([])
    expect(tables.natures).toEqual([])
    expect(tables.issues.join('\n')).toContain(join('src', 'berry.c'))
    expect(tables.issues.join('\n')).toContain(join('src', 'pokemon.c'))
  })

  it('names a berry the enum does not declare instead of numbering it silently', () => {
    const root = fixture({
      extraBerries: [
        '    [BERRY_ID_INVENTED] =',
        '    {',
        '        .info = { .name = _("Made"), .spicy = 1, },',
        '    },'
      ].join('\n')
    })
    expect(readProjectFlavourTables(root).issues.join('\n')).toContain('BERRY_ID_INVENTED')
  })
})
