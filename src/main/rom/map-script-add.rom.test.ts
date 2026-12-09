import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  MapScriptType,
  readMapEvents,
  readMapIndex,
  readMapScripts,
  type MapScriptTable
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { planMapScriptAdd } from './map-script-add'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Adding a level script, against a real ROM.
 *
 * The table has no length field — a zero byte ends it — so the failures worth
 * catching are a table that reads one entry too far, one too few, or loses the
 * order it executes in.
 */
describe.skipIf(!romPath)('adding a level script', () => {
  let rom: RomImage
  let options: OwnedPayloadOptions

  function optionsFor(image: RomImage): OwnedPayloadOptions {
    const claimed = collectClaimedSpans(image, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(image)

    return {
      claimed,
      scriptOperandOffsets: collectScriptOperandOffsets(image, {
        mapProfile: EMERALD_US_MAP_PROFILE
      }).offsets,
      pointerScan,
      survey: surveyFreeSpace(image, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  }

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    options = optionsFor(rom)
  })

  const LITTLEROOT = { group: 0, number: 9 }

  /** A script the game itself uses, so the entry points at something real. */
  function anyScript(image: RomImage): number {
    const descriptor = readMapIndex(image, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!
    return readMapEvents(image, descriptor.header).objects[0].script
  }

  function scriptsOf(image: RomImage): MapScriptTable {
    const descriptor = readMapIndex(image, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!
    return readMapScripts(image, descriptor.header)
  }

  it('adds an entry the ordinary reader sees', () => {
    const before = scriptsOf(rom)
    const pointer = anyScript(rom)

    const outcome = planMapScriptAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, type: MapScriptType.OnResume, pointer, policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    const after = scriptsOf(applyChangeSet(rom, outcome.plan.changeSet))
    expect(after.entries.length).toBe(before.entries.length + 1)

    const added = after.entries[after.entries.length - 1]
    expect(added.type).toBe(MapScriptType.OnResume)
    expect(added.script).toBe(pointer)
    expect(after.issues).toEqual([])
  })

  it('keeps the existing entries in the order they execute in', () => {
    const before = scriptsOf(rom)

    const outcome = planMapScriptAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: LITTLEROOT,
        type: MapScriptType.OnDiveWarp,
        pointer: anyScript(rom),
        policy: 'exclusive'
      },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const after = scriptsOf(applyChangeSet(rom, outcome.plan.changeSet))
    before.entries.forEach((entry, at) => {
      expect(after.entries[at].type).toBe(entry.type)
      expect(after.entries[at].script).toBe(entry.script)
    })
  })

  it('leaves the map otherwise untouched', () => {
    // One pointer in the header moves. Everything else the header names —
    // layout, events, connections — must be exactly as it was.
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!
    const outcome = planMapScriptAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: LITTLEROOT,
        type: MapScriptType.OnResume,
        pointer: anyScript(rom),
        policy: 'exclusive'
      },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const applied = applyChangeSet(rom, outcome.plan.changeSet)
    const after = readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!

    expect(after.header.layout).toBe(descriptor.header.layout)
    expect(after.header.events).toBe(descriptor.header.events)
    expect(after.header.connections).toBe(descriptor.header.connections)
    expect(after.header.scripts).not.toBe(descriptor.header.scripts)
  })

  it('refuses the two types whose pointer is a condition table', () => {
    // Pointing one of these at a plain script would run bytes that are not a
    // condition table, which is a crash rather than a wrong result.
    for (const type of [MapScriptType.OnFrameTable, MapScriptType.OnWarpIntoMapTable]) {
      const outcome = planMapScriptAdd(
        rom,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, type, pointer: anyScript(rom), policy: 'exclusive' },
        options
      )

      expect(isPayloadRefusal(outcome)).toBe(true)
      if (!isPayloadRefusal(outcome)) continue
      expect(outcome.refusal.detail).toMatch(/condition/u)
    }
  })

  it('refuses type zero, which would truncate the table', () => {
    const outcome = planMapScriptAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, type: 0, pointer: anyScript(rom), policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
  })

  it('adds to a map that had no level scripts at all', () => {
    // Most maps have an empty table — one byte holding zero. Growing that is
    // the common case, not the edge one.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const empty = index.maps.find(
      (descriptor) => readMapScripts(rom, descriptor.header).entries.length === 0
    )
    expect(empty).toBeDefined()

    const outcome = planMapScriptAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: empty!.key,
        type: MapScriptType.OnLoad,
        pointer: anyScript(rom),
        policy: 'exclusive'
      },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const applied = applyChangeSet(rom, outcome.plan.changeSet)
    const after = readMapScripts(
      applied,
      readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(empty!.key)!.header
    )

    expect(after.entries.length).toBe(1)
    expect(after.entries[0].type).toBe(MapScriptType.OnLoad)
  })

  it('refuses a type the map already has, because only the first would run', () => {
    // MapHeaderGetScriptTable walks the table and returns on the first matching
    // type, so a second entry of the same type is dead bytes that look like a
    // working trigger. Verified against src/script.c in the decomp.
    const existing = scriptsOf(rom).entries[0]
    expect(existing).toBeDefined()

    const outcome = planMapScriptAdd(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: LITTLEROOT, type: existing.type, pointer: anyScript(rom), policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.detail).toMatch(/only the first/u)
  })

  it('adds twice in a row, each seeing the last', () => {
    let image = rom
    for (const type of [MapScriptType.OnLoad, MapScriptType.OnResume]) {
      const outcome = planMapScriptAdd(
        image,
        EMERALD_US_MAP_PROFILE,
        { key: LITTLEROOT, type, pointer: anyScript(image), policy: 'exclusive' },
        optionsFor(image)
      )
      if (isPayloadRefusal(outcome)) throw new Error(`${type}: ${outcome.refusal.detail}`)
      image = applyChangeSet(image, outcome.plan.changeSet)
    }

    const after = scriptsOf(image)
    expect(after.entries.length).toBe(scriptsOf(rom).entries.length + 2)
    expect(after.issues).toEqual([])
  })
})
