import type { RomImage } from '@gen3/rom-core'
import extentConfig from './profiles/table-extent-overrides.json'
import type { EntityTableDefinition, TableProfileDefinition } from './index'

export interface TableExtentOverride {
  readonly id: string
  readonly description: string
  readonly match: {
    readonly profileId: string
    readonly gameCode: string
    readonly revision: number
    readonly minimumRomSize: number
    readonly resolvedSources: Readonly<Record<string, number>>
  }
  readonly extent: {
    readonly entityCount: number
    readonly sourceEntryCounts: Readonly<Record<string, number>>
  }
}

export interface AppliedTableExtentOverride {
  readonly id: string
  readonly description: string
  readonly entityCount: number
}

export interface TableExtentOverrideResult {
  readonly value: TableProfileDefinition
  readonly applied: AppliedTableExtentOverride | null
}

export const CONFIGURED_TABLE_EXTENT_OVERRIDES: readonly TableExtentOverride[] =
  parseExtentConfig(extentConfig)

/**
 * Applies a ROM-specific table extent after pointer anchors have been resolved.
 *
 * Matching uses the resolved source roots rather than a ROM hash. An edited
 * Save As copy therefore keeps the override as long as it retains the same
 * table layout, while vanilla Emerald cannot accidentally inherit a hack's
 * expanded count.
 */
export function applyConfiguredTableExtents(
  rom: RomImage,
  profile: TableProfileDefinition,
  overrides: readonly TableExtentOverride[] = CONFIGURED_TABLE_EXTENT_OVERRIDES
): TableExtentOverrideResult {
  const matches = overrides.filter((override) => overrideMatches(rom, profile, override))
  if (matches.length === 0) return { value: profile, applied: null }
  if (matches.length > 1) {
    throw new Error(
      `Multiple table extent overrides match this ROM: ${matches.map((match) => match.id).join(', ')}`
    )
  }

  const override = matches[0]
  const tables = Object.fromEntries(
    Object.entries(profile.tables).map(([editorId, definition]) => [
      editorId,
      applyExtentToDefinition(rom, definition, override)
    ])
  )

  const speciesNamesCount = override.extent.sourceEntryCounts['gSpeciesNames']
  const trainerDetails =
    profile.trainerDetails && speciesNamesCount !== undefined
      ? {
          ...profile.trainerDetails,
          lookups: {
            ...profile.trainerDetails.lookups,
            species: {
              ...profile.trainerDetails.lookups.species,
              entryCount: speciesNamesCount
            }
          }
        }
      : profile.trainerDetails

  return {
    value: { ...profile, tables, trainerDetails },
    applied: {
      id: override.id,
      description: override.description,
      entityCount: override.extent.entityCount
    }
  }
}

function overrideMatches(
  rom: RomImage,
  profile: TableProfileDefinition,
  override: TableExtentOverride
): boolean {
  if (profile.identity.id !== override.match.profileId) return false
  if (rom.size < override.match.minimumRomSize) return false
  if (readAscii(rom, 0xac, 4) !== override.match.gameCode) return false
  if (rom.readU8(0xbc) !== override.match.revision) return false

  const sources = Object.values(profile.tables).flatMap((definition) => definition.sources)
  return Object.entries(override.match.resolvedSources).every(([symbol, expectedOffset]) =>
    sources.some((source) => source.symbol === symbol && source.romOffset === expectedOffset)
  )
}

function applyExtentToDefinition(
  rom: RomImage,
  definition: EntityTableDefinition,
  override: TableExtentOverride
): EntityTableDefinition {
  const configuredSymbols = Object.keys(override.extent.sourceEntryCounts)
  const isTargetFamily = configuredSymbols.every((symbol) =>
    definition.sources.some((source) => source.symbol === symbol)
  )
  if (!isTargetFamily) return definition

  const sources = definition.sources.map((source) => {
    const entryCount = override.extent.sourceEntryCounts[source.symbol]
    if (entryCount === undefined) return source
    const byteLength = entryCount * source.entryStride
    rom.readBytes(source.romOffset, byteLength)
    return { ...source, entryCount, byteLength }
  })

  if (sources.some((source) => source.entryCount < override.extent.entityCount)) {
    throw new Error(`Extent override ${override.id} leaves a species source shorter than its table`)
  }
  return { ...definition, entityCount: override.extent.entityCount, sources }
}

function readAscii(rom: RomImage, offset: number, length: number): string {
  return String.fromCharCode(...rom.readBytes(offset, length))
}

function parseExtentConfig(value: unknown): readonly TableExtentOverride[] {
  const root = requireRecord(value, 'table extent config')
  if (root['schemaVersion'] !== 1) throw new Error('Unsupported table extent config schema')
  if (!Array.isArray(root['overrides'])) throw new Error('Table extent config needs overrides')
  return root['overrides'].map((entry, index) => parseOverride(entry, index))
}

function parseOverride(value: unknown, index: number): TableExtentOverride {
  const entry = requireRecord(value, `table extent override ${index}`)
  const match = requireRecord(entry['match'], `table extent override ${index} match`)
  const extent = requireRecord(entry['extent'], `table extent override ${index} extent`)
  const entityCount = requirePositiveInteger(extent['entityCount'], 'entityCount')
  const sourceEntryCounts = parseNumberRecord(extent['sourceEntryCounts'], 'sourceEntryCounts')
  if (Object.values(sourceEntryCounts).some((count) => count < entityCount)) {
    throw new Error(`Table extent override ${index} contains a source shorter than entityCount`)
  }

  return {
    id: requireString(entry['id'], 'id'),
    description: requireString(entry['description'], 'description'),
    match: {
      profileId: requireString(match['profileId'], 'profileId'),
      gameCode: requireString(match['gameCode'], 'gameCode'),
      revision: requireNonnegativeInteger(match['revision'], 'revision'),
      minimumRomSize: requirePositiveInteger(match['minimumRomSize'], 'minimumRomSize'),
      resolvedSources: parseNumberRecord(match['resolvedSources'], 'resolvedSources')
    },
    extent: { entityCount, sourceEntryCounts }
  }
}

function parseNumberRecord(value: unknown, label: string): Readonly<Record<string, number>> {
  const record = requireRecord(value, label)
  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [key, requirePositiveInteger(entry, label)])
  )
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} must be a string`)
  return value
}

function requireNonnegativeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < 0) {
    throw new Error(`${label} must be a non-negative integer`)
  }
  return value
}

function requirePositiveInteger(value: unknown, label: string): number {
  const parsed = requireNonnegativeInteger(value, label)
  if (parsed === 0) throw new Error(`${label} must be positive`)
  return parsed
}
