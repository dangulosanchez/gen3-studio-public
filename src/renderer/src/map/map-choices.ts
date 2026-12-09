import type { MapSummary } from '@gen3/contracts'
import { mapKey, mapLabel } from './map-identity'

/**
 * Finding one map among 518.
 *
 * Kept apart from the control that draws it because the rule that matters is
 * arithmetic, not markup: **the search reads the whole catalogue and only the
 * display is capped.** The map editor used to do the opposite in three places —
 * `slice(0, 40)` before filtering, and a `<select>` holding the first 200 of
 * 518 — which quietly denied that the other maps existed.
 */

/** How many results a picker shows at once. The rest are counted, not hidden. */
export const VISIBLE_MAP_RESULTS = 12

/** All a picker needs of a group: which one it is, and what it is called. */
export interface NamedGroup {
  readonly index: number
  readonly label: string
}

export interface MapMatch {
  readonly map: MapSummary
  /** The group's name, when the caller knows the groups. */
  readonly groupLabel: string | null
}

/**
 * Every map matching `query`, best first.
 *
 * Matches a map's name, its `group.number` key, its group's number, and its
 * group's name — the four ways a mapper refers to a map. A name that *starts*
 * with the term outranks one that merely contains it, and an exact key beats
 * both, so typing `3.1` reaches map 3.1 rather than 3.10 through 3.19.
 */
export function matchingMaps(
  maps: readonly MapSummary[],
  query: string,
  groups: readonly NamedGroup[] = []
): readonly MapMatch[] {
  const groupNames = new Map(groups.map((group) => [group.index, group.label]))
  const decorate = (map: MapSummary): MapMatch => ({
    map,
    groupLabel: groupNames.get(map.group) ?? null
  })

  const term = query.trim().toLocaleLowerCase()
  if (term === '') return maps.map(decorate)

  const exact: MapSummary[] = []
  const starts: MapSummary[] = []
  const contains: MapSummary[] = []

  for (const map of maps) {
    const key = mapKey(map)
    const name = mapLabel(map).toLocaleLowerCase()
    const groupName = (groupNames.get(map.group) ?? '').toLocaleLowerCase()

    if (key === term || name === term) exact.push(map)
    else if (key.startsWith(term) || name.startsWith(term)) starts.push(map)
    else if (
      name.includes(term) ||
      groupName.includes(term) ||
      // A bare number reaches its whole group: `12` finds every map in 12.
      (/^\d+$/u.test(term) && map.group === Number(term))
    ) {
      contains.push(map)
    }
  }

  return [...exact, ...starts, ...contains].map(decorate)
}

/**
 * What a picker says beneath its results.
 *
 * A cap the reader is told about is a display decision; a cap they are not told
 * about is a lie about the ROM. So the count is always the whole match set.
 */
export function matchSummary(total: number, shown: number, query: string): string | null {
  if (total === 0) {
    return query.trim() === ''
      ? 'No maps to choose from.'
      : `No map matches “${query.trim()}”. Try a name, a group number, or a key like 3.1.`
  }
  if (total <= shown) return null
  return `Showing ${shown} of ${total} matches — keep typing to narrow it.`
}
