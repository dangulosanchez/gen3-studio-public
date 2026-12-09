import { describe, expect, it } from 'vitest'
import { applyChangeSet, ChangeSetBuilder } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import type { EntityTableDefinition, TableProfileDefinition } from './index'
import {
  RomTableReader,
  mergeInPlaceFieldUpdates,
  TableDefinitionError,
  TableProbeError,
  TableProfileRegistry
} from './index'

const definition: EntityTableDefinition = {
  editorId: 'species',
  entityCount: 2,
  labelField: 'name',
  sources: [
    {
      id: 'names',
      symbol: 'gSpeciesNames',
      romOffset: 0x20,
      byteLength: 22,
      entryStride: 11,
      entryCount: 2
    },
    {
      id: 'info',
      symbol: 'gSpeciesInfo',
      romOffset: 0x40,
      byteLength: 8,
      entryStride: 4,
      entryCount: 2
    }
  ],
  fields: [
    { key: 'speciesId', label: 'Species ID', kind: 'index' },
    {
      key: 'name',
      label: 'Name',
      kind: 'fixed-text',
      sourceId: 'names',
      offset: 0,
      length: 11,
      codec: 'gen3-western'
    },
    { key: 'hp', label: 'HP', kind: 'u8', sourceId: 'info', offset: 0 },
    { key: 'item', label: 'Item', kind: 'u16le', sourceId: 'info', offset: 1 },
    {
      key: 'color',
      label: 'Color',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 3,
      storage: 'u8',
      mask: 0x7f,
      shift: 0
    },
    {
      key: 'accent',
      label: 'Accent',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 3,
      storage: 'u8',
      mask: 0x80,
      shift: 7
    }
  ],
  probes: [
    {
      id: 'species-1-name',
      description: 'First species name',
      entityIndex: 1,
      fieldKey: 'name',
      expected: 'BULBASAUR'
    },
    {
      id: 'species-1-hp',
      description: 'First species HP',
      entityIndex: 1,
      fieldKey: 'hp',
      expected: 45
    }
  ]
}

describe('profile-driven ROM tables', () => {
  it('joins sources, runs probes, pages results, and creates stable revisions', () => {
    const bytes = createFixture()
    const reader = new RomTableReader(RomImage.from(bytes), definition)

    expect(reader.runProbes().every((probe) => probe.passed)).toBe(true)
    expect(reader.readEntity(1)).toEqual({
      id: 'species:1',
      revision: expect.stringMatching(/^fnv1a32:/u),
      values: {
        speciesId: 1,
        name: 'BULBASAUR',
        hp: 45,
        item: 0x1234,
        color: 5,
        accent: 1
      }
    })
    expect(reader.list({ search: 'bulb', offset: 0, limit: 25 })).toEqual({
      items: [{ id: 'species:1', label: 'BULBASAUR', description: '#1' }],
      total: 1
    })
  })

  it('does not impose an arbitrary maximum on list requests', () => {
    const reader = new RomTableReader(RomImage.from(createFixture()), definition)

    expect(reader.list({ search: '', offset: 0, limit: 10_000 })).toMatchObject({
      total: 2,
      items: [{ id: 'species:0' }, { id: 'species:1' }]
    })
  })

  it('blocks a table when structural probes do not match the selected profile', () => {
    const bytes = createFixture()
    bytes[0x40 + 4] = 99
    const reader = new RomTableReader(RomImage.from(bytes), definition)

    expect(() => reader.assertProbes()).toThrow(TableProbeError)
  })

  it('rejects invalid definitions before they can read arbitrary ranges', () => {
    const invalid = {
      ...definition,
      fields: [
        ...definition.fields,
        { key: 'bad', label: 'Bad', kind: 'u32le', sourceId: 'info', offset: 2 } as const
      ]
    }

    expect(() => new RomTableReader(RomImage.from(createFixture()), invalid)).toThrow(
      TableDefinitionError
    )
  })

  it('resolves profiles by identity id', () => {
    // A ROM that shares Emerald's game code, such as a relocated hack, is a
    // separate identity. Separating the two is the identity registry's job, so
    // this only has to look up the answer it was given.
    const emerald = tableProfile('emerald-us-1.0')
    const relocatedHack = tableProfile('emerald-us-relocated-hack')
    const registry = new TableProfileRegistry([emerald, relocatedHack])

    expect(registry.get('emerald-us-relocated-hack')).toBe(relocatedHack)
    expect(registry.get('emerald-us-1.0')).toBe(emerald)
    expect(registry.get('firered-us-1.0')).toBeUndefined()
  })

  it('rejects two table profiles claiming the same identity', () => {
    expect(
      () =>
        new TableProfileRegistry([tableProfile('emerald-us-1.0'), tableProfile('emerald-us-1.0')])
    ).toThrow(TableDefinitionError)
  })

  it('rejects non-canonical entity IDs', () => {
    const reader = new RomTableReader(RomImage.from(createFixture()), definition)

    expect(() => reader.readEntityById('species:01')).toThrow(/canonical/u)
    expect(() => reader.readEntityById('items:1')).toThrow(/another editor/u)
  })

  it('prepares a one-byte in-place update that round-trips through the reader', () => {
    const image = RomImage.from(createFixture())
    const reader = new RomTableReader(image, definition)
    const update = reader.prepareInPlaceFieldUpdate('species:1', 'hp', 62)

    expect(update).toMatchObject({ sourceId: 'info', offset: 0x44, bytes: Uint8Array.of(62) })
    const changeSet = new ChangeSetBuilder(image, 'Update base HP')
      .patch(update.offset, update.bytes, update.reason)
      .build()
    const changed = applyChangeSet(image, changeSet)

    expect(new RomTableReader(changed, definition).readEntityById('species:1').values.hp).toBe(62)
    expect([...changed.readBytes(0x45, 3)]).toEqual([0x34, 0x12, 0x85])
  })

  it('encodes fixed-width Gen III text without changing the record width', () => {
    const image = RomImage.from(createFixture())
    const reader = new RomTableReader(image, definition)
    const update = reader.prepareInPlaceFieldUpdate('species:1', 'name', 'IVYSAUR')

    expect(update).toMatchObject({
      sourceId: 'names',
      offset: 0x2b,
      bytes: Uint8Array.from([0xc3, 0xd0, 0xd3, 0xcd, 0xbb, 0xcf, 0xcc, 0xff, 0xff, 0xff, 0xff])
    })
    expect(update.affectedMask).toEqual(new Uint8Array(11).fill(0xff))

    const changed = applyChangeSet(
      image,
      new ChangeSetBuilder(image, 'Rename species')
        .patch(update.offset, update.bytes, update.reason)
        .build()
    )
    expect(new RomTableReader(changed, definition).readEntityById('species:1').values.name).toBe(
      'IVYSAUR'
    )
    expect(() => reader.prepareInPlaceFieldUpdate('species:1', 'name', 'ELEVENCHARS')).toThrow(
      /field holds 11/u
    )
  })

  it('preserves bits outside a bitfield and rejects values outside the field range', () => {
    const reader = new RomTableReader(RomImage.from(createFixture()), definition)

    expect(reader.prepareInPlaceFieldUpdate('species:1', 'color', 7).bytes).toEqual(
      Uint8Array.of(0x87)
    )
    expect(reader.prepareInPlaceFieldUpdate('species:1', 'color', 7).affectedMask).toEqual(
      Uint8Array.of(0x7f)
    )
    expect(reader.prepareInPlaceFieldUpdate('species:1', 'accent', 0).affectedMask).toEqual(
      Uint8Array.of(0x80)
    )
    expect(() => reader.prepareInPlaceFieldUpdate('species:1', 'color', 0x80)).toThrow(
      /between 0 and 127/u
    )
    expect(() => reader.prepareInPlaceFieldUpdate('species:1', 'hp', 256)).toThrow(
      /between 0 and 255/u
    )
  })

  it('merges simultaneous bitfield edits without losing either change', () => {
    const image = RomImage.from(createFixture())
    const reader = new RomTableReader(image, definition)
    const updates = [
      reader.prepareInPlaceFieldUpdate('species:1', 'color', 7),
      reader.prepareInPlaceFieldUpdate('species:1', 'accent', 0)
    ]
    const patches = mergeInPlaceFieldUpdates(image, updates)

    expect(patches).toEqual([
      { offset: 0x47, bytes: Uint8Array.of(0x07), reason: 'Update color, accent' }
    ])
    const changeSet = new ChangeSetBuilder(image, 'Update packed fields')
      .patch(patches[0].offset, patches[0].bytes, patches[0].reason)
      .build()
    expect(
      new RomTableReader(applyChangeSet(image, changeSet), definition).readEntityById('species:1')
        .values
    ).toMatchObject({ color: 7, accent: 0 })
  })
})

function tableProfile(identityId: string): TableProfileDefinition {
  return {
    identity: {
      id: identityId,
      name: identityId,
      gameCode: 'BPEE',
      revision: 0,
      sha1: null,
      expectedRomSize: null,
      provenance: null
    },
    tables: { species: definition }
  }
}

function createFixture(): Uint8Array {
  const bytes = new Uint8Array(0x80)
  bytes.fill(0xff, 0x20, 0x20 + 22)
  bytes.set([0xbc, 0xcf, 0xc6, 0xbc, 0xbb, 0xcd, 0xbb, 0xcf, 0xcc, 0xff], 0x20 + 11)
  bytes.set([45, 0x34, 0x12, 0x85], 0x40 + 4)
  return bytes
}
