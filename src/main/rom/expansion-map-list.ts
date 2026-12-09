import type { MapList, MapSummary } from '@gen3/contracts'
import { resolveValue } from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * The map list, from a project.
 *
 * Fills the same `MapList` the binary backend produces, so the map drawer and
 * the group tree need no change to show a project. The fields that carry over
 * unchanged are most of them; the three that need saying are below.
 *
 * **`headerAddress` is null.** A project's maps have no address — the compiler
 * decides where they land. The contract now allows null for exactly this, and
 * nothing in the renderer reads the field: all twelve of its uses are inside
 * the binary backend's own repointing code.
 *
 * **`regionName` comes from the section symbol, not from region-map text.**
 * `MAPSEC_LITTLEROOT_TOWN` becomes "Littleroot Town" by convention here. The
 * real name lives in the region map's own string table, which is a separate
 * domain and a later chunk; a symbol-derived name is honest, obviously
 * derived, and better than an empty column.
 *
 * **`layoutSharedBy` is counted across the project.** Editing a layout reaches
 * every map that names it, and that warning has to be as true here as on a
 * ROM — arguably more, since a project makes layout sharing easy to create.
 */
export function listMapsForExpansion(session: ExpansionDocumentSession): MapList {
  const groups = session.groups
  const layouts = session.layouts

  // One pass to count layout users, so the per-map field below is not O(n²).
  const layoutUsers = new Map<string, number>()
  for (const name of groups.positions.keys()) {
    const layout = session.map(name).layout
    if (layout !== '') layoutUsers.set(layout, (layoutUsers.get(layout) ?? 0) + 1)
  }

  const maps: MapSummary[] = []
  const issues: MapList['issues'] = []
  const warnings: MapList['warnings'] = []

  for (const [name, position] of groups.positions) {
    const map = session.map(name)
    const layout = layouts.byId.get(map.layout)

    if (map.layout === '') {
      issues.push({ root: name, detail: 'names no layout' })
    } else if (!layout) {
      issues.push({
        root: name,
        detail: `names layout ${map.layout}, which is not in layouts.json`
      })
    }

    if (map.sharedEventsMap !== null) {
      warnings.push({
        root: name,
        detail: `shares its events with ${map.sharedEventsMap}`
      })
    }

    maps.push({
      group: position.group,
      number: position.number,
      regionName: labelFromSection(map.regionMapSection),
      name,
      regionSectionId: resolveValue(session.symbols, map.regionMapSection) ?? 0,
      layoutId: layout ? layouts.layouts.indexOf(layout) : 0,
      width: layout?.width ?? 0,
      height: layout?.height ?? 0,
      headerAddress: null,
      music: resolveValue(session.symbols, map.music) ?? 0,
      weather: resolveValue(session.symbols, map.weather) ?? 0,
      mapType: resolveValue(session.symbols, map.mapType) ?? 0,
      allowCycling: map.allowCycling,
      allowEscaping: map.allowEscaping,
      allowRunning: map.allowRunning,
      showMapName: map.showMapName,
      layoutSharedBy: layoutUsers.get(map.layout) ?? 1
    })
  }

  // Directories with no group entry build nothing and are invisible in the
  // game. Expansion ships several on purpose, so this is a note, not an error —
  // but a silent one would have somebody hunt for a map that cannot be reached.
  const orphans = session.mapNames().filter((name) => !groups.positions.has(name))
  for (const orphan of orphans) {
    warnings.push({
      root: orphan,
      detail: 'has a map.json but is not listed in map_groups.json, so it is not built'
    })
  }

  return {
    status: 'ready',
    reason: '',
    profileId: `expansion-${session.version.major}.${session.version.minor}.${session.version.patch}`,
    groups: groups.groupOrder.map((symbol, index) => ({
      index,
      symbol,
      label: labelFromGroupSymbol(symbol),
      mapCount: groups.groups[index]?.length ?? 0
    })),
    maps,
    issues,
    warnings
  }
}

/** `MAPSEC_LITTLEROOT_TOWN` to `Littleroot Town`. */
function labelFromSection(symbol: string): string {
  if (!symbol.startsWith('MAPSEC_')) return symbol
  return titleCase(symbol.slice('MAPSEC_'.length))
}

/** `gMapGroup_TownsAndRoutes` to `Towns And Routes`. */
function labelFromGroupSymbol(symbol: string): string {
  const bare = symbol.replace(/^gMapGroup_/, '')
  return bare.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
}

function titleCase(screaming: string): string {
  return screaming
    .toLowerCase()
    .split('_')
    .filter((part) => part !== '')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}
