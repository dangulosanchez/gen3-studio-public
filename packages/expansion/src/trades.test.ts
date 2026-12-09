import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  listProjectTrades,
  planProjectTradeUpdate,
  projectTradeCount,
  readProjectTradeEntity,
  TradeWriteError
} from './trades'

/**
 * A fixture project's `trade.h`, small enough to hand-verify every field this
 * reader claims and every one it refuses. Two entries: one plain, and one
 * that exercises the sentinels (`MAIL_NONE`, a hex personality) a real hack's
 * file also carries.
 */
function write(root: string, relative: string, contents: string): void {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents, 'utf8')
}

function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'gen3-project-trades-'))

  write(
    root,
    'include/constants/species.h',
    `enum {
    SPECIES_NONE = 0,
    SPECIES_SEEDOT = 273,
    SPECIES_RALTS = 280,
    SPECIES_VOLBEAT = 314,
};
`
  )
  write(
    root,
    'include/constants/items.h',
    `enum {
    ITEM_NONE = 0,
    ITEM_CHESTO_BERRY = 178,
};
#define MAIL_NONE 0xFF
`
  )
  write(
    root,
    'include/constants/global.h',
    `enum Gender
{
    MALE,
    FEMALE,
    GENDER_COUNT,
};
`
  )
  write(
    root,
    'include/constants/trade.h',
    `enum InGameTradeID
{
    INGAME_TRADE_SEEDOT,
    INGAME_TRADE_PLUSLE,
};
`
  )
  write(
    root,
    'src/data/trade.h',
    `static const struct InGameTrade sIngameTrades[] =
{
    [INGAME_TRADE_SEEDOT] =
    {
        .nickname = _("DOTS"),
        .species = SPECIES_SEEDOT,
        .ivs = {5, 4, 5, 4, 4, 4},
        .abilityNum = 1,
        .otId = 38726,
        .conditions = {30, 5, 5, 5, 5},
        .personality = 0x84,
        .heldItem = ITEM_CHESTO_BERRY,
        .mailNum = -1,
        .otName = _("KOBE"),
        .otGender = MALE,
        .sheen = 10,
        .requestedSpecies = SPECIES_RALTS
    },
    [INGAME_TRADE_PLUSLE] =
    {
        .nickname = _("PLUSES"),
        .species = SPECIES_NONE,
        .ivs = {4, 4, 4, 5, 5, 4},
        .abilityNum = 0,
        .otId = 73996,
        .conditions = {5, 5, 30, 5, 5},
        .personality = 0x0000006F,
        .heldItem = ITEM_NONE,
        .mailNum = MAIL_NONE,
        .otName = _("ROMAN"),
        .otGender = FEMALE,
        .sheen = 10,
        .requestedSpecies = SPECIES_VOLBEAT
    },
};
`
  )

  return root
}

describe('listProjectTrades', () => {
  it('lists every entry with its resolved enum id', () => {
    const root = makeProject()
    expect(projectTradeCount(root)).toBe(2)

    const page = listProjectTrades(root, { search: '', offset: 0, limit: 10 })
    expect(page.total).toBe(2)
    expect(page.items[0]).toMatchObject({ id: 'trades:INGAME_TRADE_SEEDOT', label: 'DOTS', numericId: 0 })
    expect(page.items[1]).toMatchObject({ id: 'trades:INGAME_TRADE_PLUSLE', label: 'PLUSES', numericId: 1 })
  })

  it('searches by nickname', () => {
    const root = makeProject()
    const page = listProjectTrades(root, { search: 'dots', offset: 0, limit: 10 })
    expect(page.total).toBe(1)
    expect(page.items[0].id).toBe('trades:INGAME_TRADE_SEEDOT')
  })
})

describe('readProjectTradeEntity', () => {
  it('reads every field this reader can state, IVs and contest stats split from their arrays', () => {
    const root = makeProject()
    const entity = readProjectTradeEntity(root, 'trades:INGAME_TRADE_SEEDOT')

    expect(entity.values).toMatchObject({
      requestedSpecies: 280,
      offeredSpecies: 273,
      nickname: 'DOTS',
      heldItem: 178,
      otName: 'KOBE',
      otId: 38726,
      otGender: 0,
      abilitySlot: 1,
      personality: 0x84,
      sheen: 10,
      hpIv: 5,
      attackIv: 4,
      defenseIv: 5,
      speedIv: 4,
      specialAttackIv: 4,
      specialDefenseIv: 4,
      cool: 30,
      beauty: 5,
      cute: 5,
      smart: 5,
      tough: 5
    })
    // .mailNum = -1 is a plain literal, not the MAIL_NONE symbol.
    expect(entity.values.mailNumber).toBe(-1)
  })

  it('translates the MAIL_NONE symbol and FEMALE the same way the literal forms read', () => {
    const root = makeProject()
    const entity = readProjectTradeEntity(root, 'trades:INGAME_TRADE_PLUSLE')
    expect(entity.values.mailNumber).toBe(-1)
    expect(entity.values.otGender).toBe(1)
    expect(entity.values.personality).toBe(0x6f)
    // .heldItem = ITEM_NONE resolves to 0, which is a real, statable value —
    // it must not be dropped as if the field were absent.
    expect(entity.values.heldItem).toBe(0)
  })
})

describe('planProjectTradeUpdate', () => {
  it('writes a new nickname as the same _(...) macro the file already uses', () => {
    const root = makeProject()
    const entity = readProjectTradeEntity(root, 'trades:INGAME_TRADE_SEEDOT')

    const plan = planProjectTradeUpdate(root, {
      entityId: 'trades:INGAME_TRADE_SEEDOT',
      baseRevision: entity.revision,
      changes: { nickname: { before: 'DOTS', after: 'ACORN' } }
    })

    expect(plan.unchanged).toBe(false)
    expect(plan.before).toContain('.nickname = _("DOTS")')
    expect(plan.after).toContain('.nickname = _("ACORN")')
    // Nothing else in the file moves.
    expect(plan.after.replace('ACORN', 'DOTS')).toBe(plan.before)
  })

  it('writes a held item by resolving the new value back to a symbol', () => {
    const root = makeProject()
    const entity = readProjectTradeEntity(root, 'trades:INGAME_TRADE_PLUSLE')

    const plan = planProjectTradeUpdate(root, {
      entityId: 'trades:INGAME_TRADE_PLUSLE',
      baseRevision: entity.revision,
      changes: { heldItem: { before: 0, after: 178 } }
    })

    expect(plan.after).toContain('.heldItem = ITEM_CHESTO_BERRY')
  })

  it('refuses a value the project names no constant for, rather than guessing one', () => {
    const root = makeProject()
    const entity = readProjectTradeEntity(root, 'trades:INGAME_TRADE_SEEDOT')

    expect(() =>
      planProjectTradeUpdate(root, {
        entityId: 'trades:INGAME_TRADE_SEEDOT',
        baseRevision: entity.revision,
        changes: { heldItem: { before: 178, after: 9999 } }
      })
    ).toThrow(TradeWriteError)
  })

  it('refuses a field outside the writable set', () => {
    const root = makeProject()
    const entity = readProjectTradeEntity(root, 'trades:INGAME_TRADE_SEEDOT')

    expect(() =>
      planProjectTradeUpdate(root, {
        entityId: 'trades:INGAME_TRADE_SEEDOT',
        baseRevision: entity.revision,
        changes: { sheen: { before: 10, after: 20 } }
      })
    ).toThrow(/not a field this project reader writes/)
  })

  it('refuses a write against a stale revision', () => {
    const root = makeProject()
    expect(() =>
      planProjectTradeUpdate(root, {
        entityId: 'trades:INGAME_TRADE_SEEDOT',
        baseRevision: 'not-the-real-revision',
        changes: { nickname: { before: 'DOTS', after: 'ACORN' } }
      })
    ).toThrow(/changed after it was loaded/)
  })
})
