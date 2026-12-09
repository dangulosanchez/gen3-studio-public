import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  isConditionalScriptType,
  mapScriptTypeLabel,
  MapScriptType,
  readMapScripts
} from './map-scripts'
import type { MapHeader } from './map-header'

/**
 * Reading a map's script hooks.
 *
 * Two things here are easy to get wrong and impossible to see afterwards: the
 * five-byte entry leaves its pointer **unaligned**, so a reader that assumed
 * four-byte alignment gets garbage on alternating entries; and two of the seven
 * types point at a table of conditions rather than at a script, so treating
 * their pointer as code would present a table address as something to run.
 */

const ROM_SIZE = 0x800
const TABLE = 0x100
const CONDITIONS = 0x200

function pointer(offset: number): number {
  return 0x08000000 + offset
}

interface Entry {
  readonly type: number
  readonly pointer: number
}

/** A ROM with a script table, and optionally a condition table it points at. */
function build(
  entries: readonly Entry[],
  conditions: readonly { variable: number; value: number; script: number }[] = [],
  options: { terminate?: boolean; terminateConditions?: boolean } = {}
): { rom: RomImage; header: MapHeader } {
  const bytes = new Uint8Array(ROM_SIZE)
  const view = new DataView(bytes.buffer)

  entries.forEach((entry, index) => {
    const at = TABLE + index * 5
    bytes[at] = entry.type
    // Deliberately unaligned: the pointer starts one byte into a five-byte
    // record, so every second entry lands off a four-byte boundary.
    view.setUint32(at + 1, entry.pointer, true)
  })
  if (options.terminate !== false) bytes[TABLE + entries.length * 5] = 0

  conditions.forEach((condition, index) => {
    const at = CONDITIONS + index * 8
    view.setUint16(at, condition.variable, true)
    view.setUint16(at + 2, condition.value, true)
    view.setUint32(at + 4, condition.script, true)
  })
  if (options.terminateConditions !== false) {
    view.setUint16(CONDITIONS + conditions.length * 8, 0, true)
  }

  return { rom: RomImage.from(bytes), header: { scripts: pointer(TABLE) } as MapHeader }
}

describe('reading the script table', () => {
  it('reads an unaligned pointer out of every entry', () => {
    const { rom, header } = build([
      { type: MapScriptType.OnLoad, pointer: pointer(0x300) },
      { type: MapScriptType.OnTransition, pointer: pointer(0x301) },
      { type: MapScriptType.OnResume, pointer: pointer(0x302) }
    ])

    const { entries } = readMapScripts(rom, header)

    expect(entries.map((entry) => entry.script)).toEqual([
      pointer(0x300),
      pointer(0x301),
      pointer(0x302)
    ])
  })

  it('stops at a zero type byte', () => {
    const { rom, header } = build([{ type: MapScriptType.OnLoad, pointer: pointer(0x300) }])

    expect(readMapScripts(rom, header).entries).toHaveLength(1)
  })

  it('reads nothing from a map with no script table', () => {
    const bytes = new Uint8Array(ROM_SIZE)
    const header = { scripts: 0 } as MapHeader

    expect(readMapScripts(RomImage.from(bytes), header)).toEqual({ entries: [], issues: [] })
  })

  it('reports a non-null script table that does not address the ROM', () => {
    const bytes = new Uint8Array(ROM_SIZE)
    const header = { scripts: pointer(ROM_SIZE + 4) } as MapHeader

    const result = readMapScripts(RomImage.from(bytes), header)

    expect(result.entries).toEqual([])
    expect(result.issues[0].detail).toContain('Level-script table')
  })

  it('labels every documented type, and says so for one it does not know', () => {
    expect(mapScriptTypeLabel(MapScriptType.OnLoad)).toBe('On load')
    expect(mapScriptTypeLabel(MapScriptType.OnDiveWarp)).toBe('On dive warp')
    expect(mapScriptTypeLabel(99)).toBe('Type 99')
  })

  it('reports a table that never terminates rather than reading forever', () => {
    const entries = Array.from({ length: 40 }, () => ({
      type: MapScriptType.OnLoad,
      pointer: pointer(0x300)
    }))
    const { rom, header } = build(entries, [], { terminate: false })

    const result = readMapScripts(rom, header)

    expect(result.issues.some((issue) => issue.detail.includes('did not terminate'))).toBe(true)
  })

  it('stops at an unsupported type without decoding the following bytes as entries', () => {
    const { rom, header } = build([
      { type: MapScriptType.OnLoad, pointer: pointer(0x300) },
      { type: 255, pointer: 0xaaaaaaaa },
      { type: MapScriptType.OnResume, pointer: pointer(0x302) }
    ])

    const result = readMapScripts(rom, header)

    expect(result.entries).toHaveLength(1)
    expect(result.entries[0].type).toBe(MapScriptType.OnLoad)
    expect(result.issues[0].detail).toContain('unsupported entry type 255')
  })
})

describe('conditional script types', () => {
  it('knows which two types point at a condition table', () => {
    expect(isConditionalScriptType(MapScriptType.OnFrameTable)).toBe(true)
    expect(isConditionalScriptType(MapScriptType.OnWarpIntoMapTable)).toBe(true)
    expect(isConditionalScriptType(MapScriptType.OnLoad)).toBe(false)
    expect(isConditionalScriptType(MapScriptType.OnTransition)).toBe(false)
  })

  it('reads the variable tests behind a conditional entry', () => {
    const { rom, header } = build(
      [{ type: MapScriptType.OnFrameTable, pointer: pointer(CONDITIONS) }],
      [
        { variable: 0x4001, value: 1, script: pointer(0x400) },
        { variable: 0x4002, value: 2, script: pointer(0x401) }
      ]
    )

    const [entry] = readMapScripts(rom, header).entries

    expect(entry.conditions).toEqual([
      { variable: 0x4001, value: 1, script: pointer(0x400) },
      { variable: 0x4002, value: 2, script: pointer(0x401) }
    ])
  })

  it('leaves the script null for a conditional entry, since the pointer is a table', () => {
    // Presenting a condition-table address as a script would invite following
    // it as code.
    const { rom, header } = build(
      [{ type: MapScriptType.OnWarpIntoMapTable, pointer: pointer(CONDITIONS) }],
      [{ variable: 0x4001, value: 1, script: pointer(0x400) }]
    )

    expect(readMapScripts(rom, header).entries[0].script).toBeNull()
  })

  it('keeps the pointer as the script for an unconditional entry', () => {
    const { rom, header } = build([{ type: MapScriptType.OnLoad, pointer: pointer(CONDITIONS) }])

    const [entry] = readMapScripts(rom, header).entries

    expect(entry.script).toBe(pointer(CONDITIONS))
    expect(entry.conditions).toEqual([])
  })

  it('ends a condition table at a zero variable', () => {
    const { rom, header } = build(
      [{ type: MapScriptType.OnFrameTable, pointer: pointer(CONDITIONS) }],
      [{ variable: 0x4001, value: 1, script: pointer(0x400) }]
    )

    expect(readMapScripts(rom, header).entries[0].conditions).toHaveLength(1)
  })

  it('reports a condition table that does not address this ROM', () => {
    const { rom, header } = build([{ type: MapScriptType.OnFrameTable, pointer: 0 }])

    const result = readMapScripts(rom, header)

    expect(result.entries[0].conditions).toEqual([])
    expect(result.issues.some((issue) => issue.root === 'mapScripts')).toBe(true)
  })

  it('costs one entry, not the whole table, when a condition table is bad', () => {
    const { rom, header } = build(
      [
        { type: MapScriptType.OnFrameTable, pointer: 0 },
        { type: MapScriptType.OnLoad, pointer: pointer(0x300) }
      ],
      []
    )

    const { entries } = readMapScripts(rom, header)

    expect(entries).toHaveLength(2)
    expect(entries[1].script).toBe(pointer(0x300))
  })

  it('rejects a corrupt condition payload while preserving later map-script entries', () => {
    const { rom, header } = build(
      [
        { type: MapScriptType.OnFrameTable, pointer: pointer(CONDITIONS) },
        { type: MapScriptType.OnLoad, pointer: pointer(0x300) }
      ],
      [{ variable: 0x4001, value: 1, script: 0 }]
    )

    const result = readMapScripts(rom, header)

    expect(result.entries).toHaveLength(2)
    expect(result.entries[0].conditions).toEqual([])
    expect(result.entries[1].script).toBe(pointer(0x300))
    expect(result.issues[0].detail).toContain('Condition 1 script pointer')
  })
})
