import { describe, expect, it } from 'vitest'
import {
  appendScriptEntry,
  removeScriptEntry,
  MAX_SCRIPT_ENTRIES,
  scriptEntryExpectsConditions,
  scriptTableLength
} from './map-script-table'
import { MapScriptType } from './map-scripts'

/**
 * Growing a map's script table.
 *
 * The table has no length field — the terminator is the length — so every
 * mistake here is a table that reads one entry too far or stops one short, and
 * both look plausible.
 */

/** A table of `types`, terminated. */
function tableOf(types: readonly number[], pointer = 0x08123456): Uint8Array {
  const bytes = new Uint8Array(types.length * 5 + 1)
  const view = new DataView(bytes.buffer)
  types.forEach((type, index) => {
    bytes[index * 5] = type
    view.setUint32(index * 5 + 1, pointer + index, true)
  })
  return bytes
}

describe('scriptTableLength', () => {
  it('measures a table by walking to its terminator', () => {
    const bytes = tableOf([1, 3])

    expect(scriptTableLength((at) => bytes[at], 0)).toBe(11)
  })

  it('measures an empty table as its terminator alone', () => {
    const bytes = tableOf([])

    expect(scriptTableLength((at) => bytes[at], 0)).toBe(1)
  })

  it('measures from an offset, not only from zero', () => {
    const bytes = new Uint8Array([0xff, 0xff, ...tableOf([5])])

    expect(scriptTableLength((at) => bytes[at], 2)).toBe(6)
  })

  it('refuses a table with no terminator rather than truncating it', () => {
    // Keeping the first N entries of a runaway table and writing that back
    // would destroy whatever followed it.
    const runaway = new Uint8Array(1024).fill(1)

    expect(() => scriptTableLength((at) => runaway[at], 0)).toThrow(/no terminator/u)
  })
})

describe('appendScriptEntry', () => {
  it('puts the new entry before the terminator and re-terminates', () => {
    const grown = appendScriptEntry(tableOf([1]), MapScriptType.OnTransition, 0x08aabbcc)

    expect(grown.index).toBe(1)
    expect(grown.bytes.length).toBe(11)
    expect(grown.bytes[5]).toBe(MapScriptType.OnTransition)
    expect(new DataView(grown.bytes.buffer).getUint32(6, true)).toBe(0x08aabbcc)
    expect(grown.bytes[10]).toBe(0)
  })

  it('leaves the existing entries byte-identical', () => {
    const existing = tableOf([1, 3, 5])

    const grown = appendScriptEntry(existing, MapScriptType.OnResume, 0x08000100)

    expect([...grown.bytes.subarray(0, existing.length - 1)]).toEqual([
      ...existing.subarray(0, existing.length - 1)
    ])
  })

  it('grows a table that had no entries at all', () => {
    const grown = appendScriptEntry(tableOf([]), MapScriptType.OnLoad, 0x08000200)

    expect(grown.index).toBe(0)
    expect(grown.bytes.length).toBe(6)
    expect(grown.bytes[0]).toBe(MapScriptType.OnLoad)
    expect(grown.bytes[5]).toBe(0)
  })

  it('appends rather than inserting, because order is execution order', () => {
    const grown = appendScriptEntry(tableOf([1, 3]), MapScriptType.OnResume, 0x08000300)

    expect(grown.bytes[0]).toBe(1)
    expect(grown.bytes[5]).toBe(3)
    expect(grown.bytes[10]).toBe(MapScriptType.OnResume)
  })

  it('refuses type zero, which is the terminator', () => {
    expect(() => appendScriptEntry(tableOf([1]), 0, 0x08000000)).toThrow(/terminator/u)
  })

  it('refuses a table that is not entries plus a terminator', () => {
    expect(() => appendScriptEntry(new Uint8Array(4), 1, 0)).toThrow(/whole number/u)
    expect(() => appendScriptEntry(new Uint8Array(0), 1, 0)).toThrow(/at least its terminator/u)
  })

  it('refuses to grow past the bound it will still read back', () => {
    const full = tableOf(Array.from({ length: MAX_SCRIPT_ENTRIES }, () => 1))

    expect(() => appendScriptEntry(full, 1, 0)).toThrow(/more than 32/u)
  })

  it('round-trips: the grown table measures one entry longer', () => {
    const grown = appendScriptEntry(tableOf([1, 3]), MapScriptType.OnResume, 0x08000400)

    expect(scriptTableLength((at) => grown.bytes[at], 0)).toBe(grown.bytes.length)
  })
})

describe('scriptEntryExpectsConditions', () => {
  it('names the two types whose pointer is a condition table, not a script', () => {
    // Pointing one of these at a plain script would run bytes that are not a
    // condition table, so anything offering types has to know.
    expect(scriptEntryExpectsConditions(MapScriptType.OnFrameTable)).toBe(true)
    expect(scriptEntryExpectsConditions(MapScriptType.OnWarpIntoMapTable)).toBe(true)
    expect(scriptEntryExpectsConditions(MapScriptType.OnLoad)).toBe(false)
    expect(scriptEntryExpectsConditions(MapScriptType.OnTransition)).toBe(false)
  })
})

describe('removeScriptEntry', () => {
  it('takes an entry out and keeps the terminator', () => {
    const shrunk = removeScriptEntry(tableOf([1, 3, 5]), 1)

    expect(shrunk.bytes.length).toBe(11)
    expect(shrunk.bytes[0]).toBe(1)
    expect(shrunk.bytes[5]).toBe(5)
    expect(shrunk.bytes[10]).toBe(0)
  })

  it('reports what the removed entry pointed at, so it can be named as orphaned', () => {
    const shrunk = removeScriptEntry(tableOf([1, 3], 0x08abcd00), 1)

    expect(shrunk.removed.type).toBe(3)
    expect(shrunk.removed.pointer).toBe(0x08abcd01)
  })

  it('empties a table of one', () => {
    const shrunk = removeScriptEntry(tableOf([1]), 0)

    expect(shrunk.bytes.length).toBe(1)
    expect(shrunk.bytes[0]).toBe(0)
  })

  it('round-trips with append', () => {
    const existing = tableOf([1, 3])
    const grown = appendScriptEntry(existing, MapScriptType.OnResume, 0x08001100)

    expect([...removeScriptEntry(grown.bytes, grown.index).bytes]).toEqual([...existing])
  })

  it('refuses an index the table does not have', () => {
    expect(() => removeScriptEntry(tableOf([1]), 1)).toThrow(/no level script 1/u)
    expect(() => removeScriptEntry(tableOf([1]), -1)).toThrow(/no level script/u)
  })
})
