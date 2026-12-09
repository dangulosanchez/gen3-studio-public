import type { RomImage } from '@gen3/rom-core'
import { readMapIndex, mapKeyToString, type MapIndexIssue, type MapKey } from './map-index'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import type { MapProfileDefinition } from './map-profile'
import { readRegionMapSections, sectionNameForMap } from './region-map'

/**
 * Everything a map tree needs about one map.
 *
 * Flat and serialisable on purpose: this crosses the process boundary, and the
 * renderer should be able to draw and search the whole tree without asking for
 * anything else.
 */
export interface MapSummary {
  readonly key: MapKey
  readonly groupSymbol: string
  /** What the game shows the player. Empty is a real answer for some maps. */
  readonly regionName: string
  readonly regionSectionId: number
  readonly layoutId: number
  readonly width: number
  readonly height: number
  readonly headerAddress: number | null
  readonly music: number
  readonly weather: number
  readonly mapType: number
  readonly allowCycling: boolean
  readonly allowEscaping: boolean
  readonly allowRunning: boolean
  readonly showMapName: boolean
  /** Maps sharing this layout. Above one, editing it changes all of them. */
  readonly layoutSharedBy: number
}

export interface MapGroupSummary {
  readonly index: number
  readonly symbol: string
  readonly label: string
  readonly mapCount: number
}

export interface MapSummaryList {
  readonly groups: readonly MapGroupSummary[]
  readonly maps: readonly MapSummary[]
  readonly issues: readonly MapIndexIssue[]
  readonly warnings: readonly MapIndexIssue[]
}

/** `gMapGroup_IndoorLittleroot` reads as `Indoor Littleroot`. */
export function formatMapGroupLabel(symbol: string): string {
  return symbol
    .replace(/^gMapGroup_/u, '')
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Za-z])(\d)/gu, '$1 $2')
}

/**
 * Reads every map once and joins in its layout size and region name.
 *
 * Done in a single pass so the tree can be built without a lookup per map, and
 * so the shared-layout count is computed where the whole index is in hand.
 */
export function summarizeMaps(rom: RomImage, profile: MapProfileDefinition): MapSummaryList {
  const index = readMapIndex(rom, profile)
  const layouts = readMapLayoutTable(rom, profile)
  const regions = readRegionMapSections(rom, profile)

  const sharedBy = new Map<number, number>()
  for (const descriptor of index.maps) {
    sharedBy.set(descriptor.header.layout, (sharedBy.get(descriptor.header.layout) ?? 0) + 1)
  }

  const maps = index.maps.map((descriptor): MapSummary => {
    const layout = layoutForMap(layouts, descriptor.header)
    return {
      key: descriptor.key,
      groupSymbol: descriptor.groupSymbol,
      regionName: sectionNameForMap(regions, descriptor.header) ?? '',
      regionSectionId: descriptor.header.regionMapSectionId,
      layoutId: descriptor.header.layoutId,
      width: layout?.width ?? 0,
      height: layout?.height ?? 0,
      headerAddress: descriptor.headerAddress,
      music: descriptor.header.music,
      weather: descriptor.header.weather,
      mapType: descriptor.header.mapType,
      allowCycling: descriptor.header.allowCycling,
      allowEscaping: descriptor.header.allowEscaping,
      allowRunning: descriptor.header.allowRunning,
      showMapName: descriptor.header.showMapName,
      layoutSharedBy: sharedBy.get(descriptor.header.layout) ?? 1
    }
  })

  return {
    groups: profile.mapGroups.map((group) => ({
      index: group.index,
      symbol: group.symbol,
      label: formatMapGroupLabel(group.symbol),
      mapCount: index.forGroup(group.index).length
    })),
    maps,
    issues: index.issues,
    warnings: [...index.warnings, ...layouts.issues, ...regions.issues]
  }
}

export { mapKeyToString }
