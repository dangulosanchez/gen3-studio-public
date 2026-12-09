import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  ENCOUNTER_AREA_FIELDS,
  ENCOUNTER_SLOT_FIELDS,
  MAP_CONNECTION_FIELDS,
  MAP_HEADER_FIELDS
} from './map-fields'
import { MAP_HEADER_SIZE } from './map-header'
import { MAP_CONNECTION_SIZE } from './connections'
import { WILD_POKEMON_SIZE } from './encounters'
import { prepareRecordWrites, type FieldDefinition } from './record-write'
import { MapWriteError } from './map-write'

const RECORD = 0x100

function rom(bytes: Record<number, number> = {}): RomImage {
  const buffer = new Uint8Array(0x400)
  for (const [offset, value] of Object.entries(bytes)) buffer[Number(offset)] = value
  return RomImage.from(buffer)
}

function headerField(key: string): FieldDefinition {
  const found = MAP_HEADER_FIELDS.find((candidate) => candidate.key === key)
  if (!found) throw new Error(`No header field ${key}`)
  return found
}

describe('map header fields', () => {
  it('writes the default music as a complete little-endian song id', () => {
    const [write] = prepareRecordWrites(rom(), RECORD, [
      { field: headerField('music'), value: 526 }
    ])

    expect(write.offset).toBe(RECORD + 0x10)
    expect([...write.bytes]).toEqual([0x0e, 0x02])
  })

  it('sets one flag bit without disturbing its neighbours', () => {
    // 0x0D is cycling, running, and showMapName set; escaping clear.
    const source = rom({ [RECORD + 0x1a]: 0x0d })

    const [write] = prepareRecordWrites(source, RECORD, [
      { field: headerField('allowEscaping'), value: 1 }
    ])

    expect([...write.bytes]).toEqual([0x0f])
  })

  it('clears a flag bit', () => {
    const source = rom({ [RECORD + 0x1a]: 0x0d })

    const [write] = prepareRecordWrites(source, RECORD, [
      { field: headerField('allowCycling'), value: 0 }
    ])

    expect([...write.bytes]).toEqual([0x0c])
  })

  it('merges several flags into one byte, which a ChangeSet requires', () => {
    const source = rom({ [RECORD + 0x1a]: 0x00 })

    const writes = prepareRecordWrites(source, RECORD, [
      { field: headerField('allowCycling'), value: 1 },
      { field: headerField('allowRunning'), value: 1 },
      { field: headerField('showMapName'), value: 1 }
    ])

    expect(writes).toHaveLength(1)
    expect([...writes[0].bytes]).toEqual([0x0d])
  })

  it('preserves the unused high bits of the flag byte', () => {
    // No vanilla header sets bits 4-7, but an expanded base might.
    const source = rom({ [RECORD + 0x1a]: 0xa5 })

    const [write] = prepareRecordWrites(source, RECORD, [
      { field: headerField('allowEscaping'), value: 1 }
    ])

    expect([...write.bytes]).toEqual([0xa7])
  })

  it('refuses a flag value that is not zero or one', () => {
    expect(() =>
      prepareRecordWrites(rom(), RECORD, [{ field: headerField('showMapName'), value: 2 }])
    ).toThrow(MapWriteError)
  })

  it('never offers a pointer or the layout id', () => {
    const keys = MAP_HEADER_FIELDS.map((field) => field.key)

    // The four pointers are references. mapLayoutId is absent because the
    // header also holds the resolved pointer, and writing one without the
    // other leaves a header that disagrees with itself.
    expect(keys).not.toContain('layout')
    expect(keys).not.toContain('events')
    expect(keys).not.toContain('scripts')
    expect(keys).not.toContain('connections')
    expect(keys).not.toContain('layoutId')
  })
})

describe('field inventories stay inside their records', () => {
  it('keeps every offset within the record it belongs to', () => {
    for (const field of MAP_HEADER_FIELDS) expect(field.offset).toBeLessThan(MAP_HEADER_SIZE)
    for (const field of MAP_CONNECTION_FIELDS) {
      expect(field.offset).toBeLessThan(MAP_CONNECTION_SIZE)
    }
    for (const field of ENCOUNTER_SLOT_FIELDS) expect(field.offset).toBeLessThan(WILD_POKEMON_SIZE)
    for (const field of ENCOUNTER_AREA_FIELDS) expect(field.offset).toBeLessThan(8)
  })

  it('never offers a count or an array pointer on a connection', () => {
    const keys = MAP_CONNECTION_FIELDS.map((field) => field.key)

    // Both would grow or move the list.
    expect(keys).not.toContain('count')
    expect(keys).not.toContain('connections')
  })

  it('bounds encounter levels to what the game can hold', () => {
    const minLevel = ENCOUNTER_SLOT_FIELDS.find((field) => field.key === 'minLevel')!

    expect([minLevel.minimum, minLevel.maximum]).toEqual([1, 100])
    expect(() => prepareRecordWrites(rom(), RECORD, [{ field: minLevel, value: 101 }])).toThrow(
      MapWriteError
    )
  })
})
