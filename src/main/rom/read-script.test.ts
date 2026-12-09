import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage, type RomOffset } from '@gen3/rom-core'
import { StdScript } from '@gen3/rom-scripts'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { createDocumentSession } from './document-sessions'
import {
  invalidateResolver,
  readScriptBlockCommandsForSession,
  readScriptForSession,
  readScriptNameTablesForSession
} from './read-script'

/**
 * `commandOffset`/`operandKey` are what a scalar operand edit needs from the
 * wire view: which command an argument's value came from, and under what
 * operand key there — present on every argument now, idiom-collapsed or
 * raw. Built the same way `script-operand-edit.test.ts` builds a synthetic
 * image — this package boundary does not reach into `rom-scripts`' internal
 * test fixtures.
 */
const ROM_SIZE = 0x1000

class SyntheticScriptImage {
  readonly bytes = new Uint8Array(ROM_SIZE)

  write(offset: RomOffset, values: readonly number[]): this {
    this.bytes.set(values, offset)
    return this
  }

  build(): RomImage {
    return RomImage.from(this.bytes)
  }
}

function u16le(value: number): readonly number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

function pointerTo(offset: RomOffset): readonly number[] {
  const value = (GBA_ROM_BASE + offset) >>> 0
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
}

const ENTRY_POINTER = (GBA_ROM_BASE + 0x100) >>> 0

describe('readScriptForSession — commandOffset/operandKey', () => {
  it("names a raw command's own offset and operand key", () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x29, ...u16le(0x862), 0x02]) // setflag 0x862; end
      .build()
    const session = createDocumentSession('synthetic.gba', rom.exportBytes())

    const view = readScriptForSession(session, ENTRY_POINTER, null)
    if (view.status !== 'ready') throw new Error(view.reason)

    const setflag = view.blocks[0]?.statements.find((s) => s.mnemonic === 'setflag')
    const flagArg = setflag?.args.find((a) => a.key === 'flag')
    expect(flagArg?.commandOffset).toBe(0x100)
    expect(flagArg?.operandKey).toBe('flag')
  })

  it('names each underlying command for an idiom-collapsed statement', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [
        0x0f,
        0x00,
        ...pointerTo(0x300), // loadword 0, @0x300  (offset 0x100, 6 bytes)
        0x09,
        StdScript.MsgboxNpc, // callstd MSGBOX_NPC   (offset 0x106, 2 bytes)
        0x02 // end
      ])
      .write(0x300, [0xff]) // empty text, terminator only
      .build()
    const session = createDocumentSession('synthetic.gba', rom.exportBytes())

    const view = readScriptForSession(session, ENTRY_POINTER, null)
    if (view.status !== 'ready') throw new Error(view.reason)

    const msgbox = view.blocks[0]?.statements.find((s) => s.mnemonic === 'msgbox')
    expect(msgbox?.idiom).toBe('msgbox')
    expect(msgbox?.commandCount).toBe(2)

    // The two args trace back to two different commands — this is exactly
    // what makes editing an idiom argument unambiguous.
    const textArg = msgbox?.args.find((a) => a.key === 'text')
    expect(textArg?.commandOffset).toBe(0x100)
    expect(textArg?.operandKey).toBe('value')

    const typeArg = msgbox?.args.find((a) => a.key === 'type')
    expect(typeArg?.commandOffset).toBe(0x106)
    expect(typeArg?.operandKey).toBe('function')
  })
})

describe('readScriptForSession — project names', () => {
  /** A flag id well outside the vanilla registry's range (max is 0x4004). */
  const CUSTOM_FLAG = 0x9000

  function flagScript(): RomImage {
    return new SyntheticScriptImage()
      .write(0x100, [0x29, ...u16le(CUSTOM_FLAG), 0x02]) // setflag CUSTOM_FLAG; end
      .build()
  }

  it('resolves a project-named flag even with no table profile', () => {
    // Regression pin: `resolverFor` used to bail out to `{}` whenever there
    // was no table profile, which silently dropped flag/variable/special
    // resolution too — none of the three has ever needed a table profile.
    const session = createDocumentSession('synthetic.gba', flagScript().exportBytes())
    session.setProjectName('flag', CUSTOM_FLAG, 'FLAG_EXAMPLE_THING')

    const view = readScriptForSession(session, ENTRY_POINTER, null)
    if (view.status !== 'ready') throw new Error(view.reason)

    const flagArg = view.blocks[0]?.statements[0]?.args.find((a) => a.key === 'flag')
    expect(flagArg?.text).toBe('FLAG_EXAMPLE_THING')
    expect(flagArg?.resolved).toBe(true)
  })

  it('falls back to an honest placeholder once the override is cleared', () => {
    const session = createDocumentSession('synthetic.gba', flagScript().exportBytes())
    session.setProjectName('flag', CUSTOM_FLAG, 'FLAG_EXAMPLE_THING')
    session.setProjectName('flag', CUSTOM_FLAG, null)

    const view = readScriptForSession(session, ENTRY_POINTER, null)
    if (view.status !== 'ready') throw new Error(view.reason)

    const flagArg = view.blocks[0]?.statements[0]?.args.find((a) => a.key === 'flag')
    expect(flagArg?.resolved).toBe(false)
    expect(flagArg?.text).toContain('9000')
  })

  it('picks up a new name only after invalidateResolver, since the resolver is cached per image', () => {
    const session = createDocumentSession('synthetic.gba', flagScript().exportBytes())

    const before = readScriptForSession(session, ENTRY_POINTER, null)
    if (before.status !== 'ready') throw new Error(before.reason)
    expect(before.blocks[0]?.statements[0]?.args[0]?.resolved).toBe(false)

    session.setProjectName('flag', CUSTOM_FLAG, 'FLAG_NOW_NAMED')
    const stillCached = readScriptForSession(session, ENTRY_POINTER, null)
    if (stillCached.status !== 'ready') throw new Error(stillCached.reason)
    expect(stillCached.blocks[0]?.statements[0]?.args[0]?.resolved).toBe(false)

    invalidateResolver(session)
    const after = readScriptForSession(session, ENTRY_POINTER, null)
    if (after.status !== 'ready') throw new Error(after.reason)
    expect(after.blocks[0]?.statements[0]?.args[0]?.text).toBe('FLAG_NOW_NAMED')
  })
})

describe('readScriptNameTablesForSession', () => {
  const emptyRom = (): RomImage => new SyntheticScriptImage().build()

  it('returns vanilla names, inverted, with no sidecar overrides', () => {
    const session = createDocumentSession('synthetic.gba', emptyRom().exportBytes())

    const tables = readScriptNameTablesForSession(session, null)

    // Every vanilla flag/variable name resolves back to its own id — the
    // exact inverse of the forward FLAG_NAMES/VARIABLE_NAMES registries.
    for (const [name, id] of Object.entries(tables.flags)) {
      expect(tables.flags[name]).toBe(id)
    }
    expect(Object.keys(tables.flags).length).toBeGreaterThan(0)
    expect(Object.keys(tables.variables).length).toBeGreaterThan(0)
  })

  it("a hack's own renamed flag resolves to its id through the sidecar merge", () => {
    const session = createDocumentSession('synthetic.gba', emptyRom().exportBytes())
    session.setProjectName('flag', 0x9000, 'FLAG_EXAMPLE_THING')

    const tables = readScriptNameTablesForSession(session, null)

    expect(tables.flags['FLAG_EXAMPLE_THING']).toBe(0x9000)
  })

  it("a hack's own renamed variable resolves to its id through the sidecar merge", () => {
    const session = createDocumentSession('synthetic.gba', emptyRom().exportBytes())
    session.setProjectName('variable', 0x9001, 'VAR_EXAMPLE_THING')

    const tables = readScriptNameTablesForSession(session, null)

    expect(tables.variables['VAR_EXAMPLE_THING']).toBe(0x9001)
  })

  it('an override replacing a vanilla name no longer exposes the old name for that id', () => {
    // mergedNames overwrites, it doesn't add a second entry — the same
    // "a project's own names win" rule the read side already relies on.
    const session = createDocumentSession('synthetic.gba', emptyRom().exportBytes())
    const [firstVanillaName] = Object.keys(readScriptNameTablesForSession(session, null).flags)
    const firstVanillaId = readScriptNameTablesForSession(session, null).flags[firstVanillaName]

    session.setProjectName('flag', firstVanillaId, 'FLAG_RENAMED')
    const tables = readScriptNameTablesForSession(session, null)

    expect(tables.flags['FLAG_RENAMED']).toBe(firstVanillaId)
    expect(tables.flags[firstVanillaName]).toBeUndefined()
  })

  it('with no table profile, entity tables are empty but specials still resolve', () => {
    // Specials come from a registry, not a ROM table — the one entity
    // domain that works even on a ROM with no recognized profile.
    const session = createDocumentSession('synthetic.gba', emptyRom().exportBytes())
    const tables = readScriptNameTablesForSession(session, null)

    expect(Object.keys(tables.items)).toHaveLength(0)
    expect(Object.keys(tables.species)).toHaveLength(0)
    expect(Object.keys(tables.moves)).toHaveLength(0)
    expect(Object.keys(tables.trainers)).toHaveLength(0)
    expect(Object.keys(tables.specials).length).toBeGreaterThan(0)
  })
})

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('entity identifiers against a clean Emerald', () => {
  it('synthesizes pret-style identifiers from the real tables, unique-only', () => {
    const session = createDocumentSession(
      'emerald.gba',
      new Uint8Array(readFileSync(romPath as string))
    )
    const tables = readScriptNameTablesForSession(session, EMERALD_US_TABLE_PROFILE)

    expect(tables.items['ITEM_POTION']).toBe(13)
    // A display name with a space becomes one underscore.
    expect(tables.items['ITEM_ORAN_BERRY']).toBeTypeOf('number')
    expect(tables.species['SPECIES_TREECKO']).toBeTypeOf('number')
    expect(tables.moves['MOVE_POUND']).toBe(1)
    // The vanilla item table's `????????` placeholder rows synthesize to
    // nothing, and duplicated names drop out entirely rather than picking
    // an arbitrary id.
    for (const name of Object.keys(tables.items)) {
      expect(name).toMatch(/^ITEM_[A-Z0-9_]+$/)
    }
  })
})

describe('readScriptBlockCommandsForSession', () => {
  it('reports a pure-data block as eligible, with its raw commands', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x29, ...u16le(0x900), 0x02]) // setflag 0x900; end
      .build()
    const session = createDocumentSession('synthetic.gba', rom.exportBytes())

    const view = readScriptBlockCommandsForSession(session, ENTRY_POINTER, 0x100)

    expect(view.status).toBe('ready')
    expect(view.eligible).toBe(true)
    expect(view.ineligibleReason).toBeNull()
    expect(view.byteLength).toBe(4)
    expect(view.commands).toEqual([
      { mnemonic: 'setflag', operands: [0x900] },
      { mnemonic: 'end', operands: [] }
    ])
    // The script's own starting block — never ineligible for a resize on
    // this account, whatever else is true about it.
    expect(view.resizeEligible).toBe(true)
    expect(view.resizeIneligibleReason).toBeNull()
  })

  it('reports an interior block reached only by falling through as resize-ineligible', () => {
    // call @0x110 (continues); goto @0x113 (ends the entry block). @0x110:
    // setflag (continues, 3 B) falls straight through into @0x113 — which
    // is independently a block only because the entry's own goto targets
    // it too. @0x113 is what's under test: locally, it falls through from
    // @0x110, the one thing a same-length edit needs no ownership check
    // for but a resize can't safely repoint.
    const rom = new SyntheticScriptImage()
      .write(0x100, [0x04, ...pointerTo(0x110), 0x05, ...pointerTo(0x113)])
      .write(0x110, [0x29, ...u16le(0x900)])
      .write(0x113, [0x02])
      .build()
    const session = createDocumentSession('synthetic.gba', rom.exportBytes())

    const view = readScriptBlockCommandsForSession(session, ENTRY_POINTER, 0x113)

    expect(view.status).toBe('ready')
    expect(view.resizeEligible).toBe(false)
    expect(view.resizeIneligibleReason).toContain('falling through')
  })

  it('reports a block with a pointer-carrying command as ineligible', () => {
    const rom = new SyntheticScriptImage()
      .write(0x100, [
        0x0f,
        0x00,
        ...pointerTo(0x300), // loadword 0, @0x300
        0x09,
        StdScript.MsgboxNpc, // callstd MSGBOX_NPC
        0x02 // end
      ])
      .write(0x300, [0xff])
      .build()
    const session = createDocumentSession('synthetic.gba', rom.exportBytes())

    const view = readScriptBlockCommandsForSession(session, ENTRY_POINTER, 0x100)

    expect(view.eligible).toBe(false)
    expect(view.ineligibleReason).toContain('loadword')
    // Still readable, even ineligible — the UI can show why, not just refuse.
    expect(view.commands.map((c) => c.mnemonic)).toEqual(['loadword', 'callstd', 'end'])
  })

  it('reports unavailable for an offset that names no block', () => {
    const rom = new SyntheticScriptImage().write(0x100, [0x29, ...u16le(0x900), 0x02]).build()
    const session = createDocumentSession('synthetic.gba', rom.exportBytes())

    const view = readScriptBlockCommandsForSession(session, ENTRY_POINTER, 0x200)

    expect(view.status).toBe('unavailable')
    expect(view.reason).toContain('No block at')
  })
})
