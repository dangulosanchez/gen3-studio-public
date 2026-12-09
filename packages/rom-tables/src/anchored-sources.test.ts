import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { RomTableReader, type EntityTableDefinition } from './index'

const BASELINE_OFFSET = 0x1000
const RELOCATED_OFFSET = 0x2000
const SITES = [0x40, 0x44, 0x48]

function definition(referenceSites?: readonly number[]): EntityTableDefinition {
  return {
    editorId: 'species',
    entityCount: 3,
    labelField: 'name',
    sources: [
      {
        id: 'names',
        symbol: 'gSpeciesNames',
        romOffset: BASELINE_OFFSET,
        ...(referenceSites ? { referenceSites } : {}),
        byteLength: 33,
        entryStride: 11,
        entryCount: 3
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
      }
    ],
    probes: []
  }
}

function writeName(bytes: Uint8Array, offset: number, value: string): void {
  const encoded = [...value].map((character) => {
    if (character === ' ') return 0x00
    const upper = character.charCodeAt(0)
    return upper >= 0x61 ? 0xd5 + upper - 0x61 : 0xbb + upper - 0x41
  })
  bytes.set([...encoded, 0xff], offset)
}

function buildRom(options: { relocate: boolean; staleAtBaseline?: boolean }): RomImage {
  const bytes = new Uint8Array(0x4000)
  const view = new DataView(bytes.buffer)
  const target = options.relocate ? RELOCATED_OFFSET : BASELINE_OFFSET

  for (const site of SITES) view.setUint32(site, (GBA_ROM_BASE + target) >>> 0, true)

  bytes.fill(0xff, BASELINE_OFFSET, BASELINE_OFFSET + 33)
  bytes.fill(0xff, RELOCATED_OFFSET, RELOCATED_OFFSET + 33)

  if (options.staleAtBaseline) {
    // Left behind by an expansion that copied the table elsewhere.
    for (const [index, name] of ['Aaa', 'OLDNAME', 'OLDTWO'].entries()) {
      writeName(bytes, BASELINE_OFFSET + index * 11, name)
    }
  }
  for (const [index, name] of ['Aaa', 'Newname', 'Newtwo'].entries()) {
    writeName(bytes, target + index * 11, name)
  }

  return RomImage.from(bytes)
}

describe('anchored table sources', () => {
  it('reads a relocated table by following its literal-pool sites', () => {
    const reader = new RomTableReader(buildRom({ relocate: true }), definition(SITES))

    expect(reader.relocations).toEqual(['gSpeciesNames'])
    expect(reader.readEntity(1).values.name).toBe('Newname')
  })

  it('prefers the anchored address over stale data left at the old one', () => {
    // An expansion that copies a table elsewhere often leaves the original
    // bytes in place. Those read as perfectly plausible names, so only the
    // anchor distinguishes live data from a leftover.
    const rom = buildRom({ relocate: true, staleAtBaseline: true })

    expect(new RomTableReader(rom, definition(SITES)).readEntity(1).values.name).toBe('Newname')
    expect(new RomTableReader(rom, definition()).readEntity(1).values.name).toBe('OLDNAME')
  })

  it('reports no relocation when the ROM still matches the reference build', () => {
    const reader = new RomTableReader(buildRom({ relocate: false }), definition(SITES))

    expect(reader.relocations).toEqual([])
    expect(reader.readEntity(1).values.name).toBe('Newname')
  })

  it('falls back to the reference offset for a source with no sites recorded', () => {
    const reader = new RomTableReader(buildRom({ relocate: false }), definition())

    expect(reader.readEntity(1).values.name).toBe('Newname')
  })
})

describe('plausibility', () => {
  it('accepts renamed content, which a vanilla-value probe would reject', () => {
    const reader = new RomTableReader(buildRom({ relocate: true }), definition(SITES))

    expect(reader.checkPlausibility()).toMatchObject({ plausible: true, checked: true })
  })

  it('rejects a table read from the wrong address', () => {
    const bytes = new Uint8Array(0x4000)
    const view = new DataView(bytes.buffer)
    for (const site of SITES) view.setUint32(site, (GBA_ROM_BASE + RELOCATED_OFFSET) >>> 0, true)
    // Arbitrary non-text bytes, the way a wrong address reads.
    for (let index = 0; index < 33; index += 1) bytes[RELOCATED_OFFSET + index] = 0x01 + index

    const plausibility = new RomTableReader(
      RomImage.from(bytes),
      definition(SITES)
    ).checkPlausibility()

    expect(plausibility.plausible).toBe(false)
    expect(plausibility.checked).toBe(true)
  })

  it('abstains when a table has no text label to judge', () => {
    const numeric: EntityTableDefinition = {
      ...definition(SITES),
      labelField: 'speciesId'
    }

    expect(
      new RomTableReader(buildRom({ relocate: true }), numeric).checkPlausibility()
    ).toMatchObject({ plausible: true, checked: false })
  })
})
