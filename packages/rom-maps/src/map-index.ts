import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import { decodeMapHeader, MAP_HEADER_SIZE, type MapHeader } from './map-header'
import { totalMapCount, type MapProfileDefinition, type RootTable } from './map-profile'
import { measureGroupExtents } from './group-extents'

/**
 * A map's identity.
 *
 * Never use a name as identity. Many maps share a region section name, and the
 * decomp symbol name is not present in the ROM at all.
 */
export interface MapKey {
  readonly group: number
  readonly number: number
}

export interface MapDescriptor {
  readonly key: MapKey
  readonly groupSymbol: string
  readonly headerAddress: GbaPointer
  readonly headerOffset: RomOffset
  readonly header: MapHeader
}

export interface MapIndexIssue {
  readonly root: string
  readonly detail: string
}

export function mapKeyToString(key: MapKey): string {
  return `${key.group}.${key.number}`
}

export interface LocatedRoot {
  readonly offset: RomOffset | null
  readonly issues: readonly MapIndexIssue[]
  readonly warnings: readonly MapIndexIssue[]
}

/**
 * Finds where a root table currently lives in this ROM.
 *
 * Reads the address out of the ROM's own literal pool rather than trusting a
 * hardcoded offset, so a hack that relocated the table still resolves. A
 * relocation is reported as a warning, because it is expected in a hack and
 * worth surfacing in diagnostics.
 */
export function locateRoot(rom: RomImage, root: RootTable): LocatedRoot {
  const resolution = resolveTableAnchor(rom, root)
  const issues = resolution.issues.map((issue) => ({ root: issue.symbol, detail: issue.detail }))
  const warnings = resolution.warnings.map((issue) => ({
    root: issue.symbol,
    detail: issue.detail
  }))

  if (!resolution.resolved) return { offset: null, issues, warnings }

  if (resolution.resolved.relocated) {
    warnings.push({
      root: root.symbol,
      detail: `Relocated to 0x${resolution.resolved.address.toString(16)} from 0x${root.baselineAddress.toString(16)}`
    })
  }

  return { offset: resolution.resolved.offset, issues, warnings }
}

export class MapIndex {
  readonly #byKey: ReadonlyMap<string, MapDescriptor>

  constructor(
    readonly maps: readonly MapDescriptor[],
    readonly groupsResolved: number,
    /** Structural failures. A non-empty list means the ROM is not this shape. */
    readonly issues: readonly MapIndexIssue[],
    /** Differences worth surfacing that do not stop the index being usable. */
    readonly warnings: readonly MapIndexIssue[] = []
  ) {
    this.#byKey = new Map(maps.map((map) => [mapKeyToString(map.key), map]))
  }

  get size(): number {
    return this.maps.length
  }

  get(key: MapKey): MapDescriptor | undefined {
    return this.#byKey.get(mapKeyToString(key))
  }

  forGroup(group: number): readonly MapDescriptor[] {
    return this.maps.filter((map) => map.key.group === group)
  }
}

/**
 * Walks the group table and decodes every map header a profile claims exists.
 *
 * This is the only traversal of the map header tree; `probeMapRoots` summarises
 * its result rather than walking again. It reports issues instead of throwing,
 * so a modified ROM yields diagnostics rather than losing the whole index.
 */
export function readMapIndex(rom: RomImage, profile: MapProfileDefinition): MapIndex {
  const issues: MapIndexIssue[] = []
  const warnings: MapIndexIssue[] = []
  const space = new GbaAddressSpace(rom.size)
  const { expectedRomSize } = profile.identity

  // Size is not a structural fact about where tables live. An expanded hack is
  // still Emerald-shaped, so a mismatch is reported without failing the read.
  // Whether the ROM may be *edited* is decided by identity, not by this.
  if (expectedRomSize !== null && rom.size !== expectedRomSize) {
    warnings.push({
      root: 'rom',
      detail: `Expected a ${expectedRomSize}-byte ROM but this image is ${rom.size} bytes`
    })
  }

  const readPointer = (offset: number): number | null => {
    if (offset < 0 || offset + 4 > rom.size) return null
    return rom.readU32LE(offset)
  }

  const located = locateRoot(rom, profile.roots.mapGroups)
  issues.push(...located.issues)
  warnings.push(...located.warnings)

  if (located.offset === null) return new MapIndex([], 0, issues, warnings)
  const groupsOffset = located.offset

  const maps: MapDescriptor[] = []
  let groupsResolved = 0

  /**
   * How long each group's array really is, measured from the ROM.
   *
   * The profile's counts describe the build it was written for. A hack that has
   * had a map added has one group longer than that, and reading the profile's
   * number would make the new map invisible to the tool that wrote it. Falls
   * back to the profile when the arrays are not packed — see
   * `measureGroupExtents`, which explains why packing is the evidence here.
   */
  const measured = measureGroupExtents(rom, profile)
  warnings.push(...measured.issues)
  const measuredCounts = new Map(measured.groups.map((group) => [group.index, group.count]))

  for (const group of profile.mapGroups) {
    const groupPointer = readPointer(groupsOffset + group.index * 4)
    const groupOffset = groupPointer === null ? null : space.tryToOffset(groupPointer)

    if (groupOffset === null) {
      issues.push({
        root: group.symbol,
        detail: `Group ${group.index} does not hold a pointer into this ROM`
      })
      continue
    }

    groupsResolved += 1

    const mapCount = measuredCounts.get(group.index) ?? group.mapCount
    for (let mapNumber = 0; mapNumber < mapCount; mapNumber += 1) {
      const key: MapKey = { group: group.index, number: mapNumber }
      const headerPointer = readPointer(groupOffset + mapNumber * 4)
      const headerOffset = headerPointer === null ? null : space.tryToOffset(headerPointer)

      if (headerOffset === null || headerPointer === null) {
        issues.push({
          root: group.symbol,
          detail: `Map ${mapKeyToString(key)} does not hold a pointer into this ROM`
        })
        continue
      }

      if (headerOffset + MAP_HEADER_SIZE > rom.size) {
        issues.push({
          root: group.symbol,
          detail: `Map ${mapKeyToString(key)} header runs past the end of the ROM`
        })
        continue
      }

      const header = decodeMapHeader(rom, headerOffset)

      // A real map always has a layout. Checking it separates an actual header
      // table from any region that merely looks like plausible pointers.
      if (space.tryToOffset(header.layout) === null) {
        issues.push({
          root: group.symbol,
          detail: `Map ${mapKeyToString(key)} has no resolvable layout pointer`
        })
        continue
      }

      maps.push({
        key,
        groupSymbol: group.symbol,
        headerAddress: headerPointer,
        headerOffset,
        header
      })
    }
  }

  return new MapIndex(maps, groupsResolved, issues, warnings)
}

/** How many map headers a profile expects the index to contain. */
export function expectedMapCount(profile: MapProfileDefinition): number {
  return totalMapCount(profile)
}
