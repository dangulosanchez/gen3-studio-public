import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_IDENTITY } from '@gen3/rom-profiles'
import { applyConfiguredTableExtents, CONFIGURED_TABLE_EXTENT_OVERRIDES } from './extents'
import type { EntityTableDefinition, TableProfileDefinition } from './index'

const definition: EntityTableDefinition = {
  editorId: 'species',
  entityCount: 2,
  labelField: 'name',
  sources: [
    {
      id: 'names',
      symbol: 'gSpeciesNames',
      romOffset: 0x100,
      byteLength: 22,
      entryStride: 11,
      entryCount: 2
    },
    {
      id: 'info',
      symbol: 'gSpeciesInfo',
      romOffset: 0x200,
      byteLength: 56,
      entryStride: 28,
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
    }
  ],
  probes: []
}

const override = {
  id: 'fixture-expanded-species',
  description: 'Fixture override',
  match: {
    profileId: EMERALD_US_IDENTITY.id,
    gameCode: 'BPEE',
    revision: 0,
    minimumRomSize: 0x400,
    resolvedSources: { gSpeciesNames: 0x100, gSpeciesInfo: 0x200 }
  },
  extent: {
    entityCount: 3,
    sourceEntryCounts: { gSpeciesNames: 3, gSpeciesInfo: 3 }
  }
} as const

describe('configured table extents', () => {
  it('ships without image-specific extent overrides', () => {
    expect(CONFIGURED_TABLE_EXTENT_OVERRIDES).toEqual([])
  })

  it('expands every species-family view without mutating the reference profile', () => {
    const profile = tableProfile()
    const result = applyConfiguredTableExtents(buildRom(), profile, [override])

    expect(result.applied).toMatchObject({ id: override.id, entityCount: 3 })
    expect(result.value.tables.species.entityCount).toBe(3)
    expect(result.value.tables.evolutions.entityCount).toBe(3)
    expect(result.value.tables.species.sources).toMatchObject([
      { symbol: 'gSpeciesNames', entryCount: 3, byteLength: 33 },
      { symbol: 'gSpeciesInfo', entryCount: 3, byteLength: 84 }
    ])
    expect(profile.tables.species.entityCount).toBe(2)
  })

  it('does not apply a hack extent to a ROM with different resolved roots', () => {
    const profile = tableProfile()
    const mismatched = {
      ...override,
      match: { ...override.match, resolvedSources: { gSpeciesNames: 0x300 } }
    }

    expect(applyConfiguredTableExtents(buildRom(), profile, [mismatched])).toEqual({
      value: profile,
      applied: null
    })
  })
})

function tableProfile(): TableProfileDefinition {
  return {
    identity: EMERALD_US_IDENTITY,
    tables: {
      species: definition,
      evolutions: { ...definition, editorId: 'evolutions' }
    }
  }
}

function buildRom(): RomImage {
  const bytes = new Uint8Array(0x400)
  bytes.set([0x42, 0x50, 0x45, 0x45], 0xac)
  bytes[0xbc] = 0
  return RomImage.from(bytes)
}
