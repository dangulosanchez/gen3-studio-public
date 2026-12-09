import type { MapEventSummary, MapSummary } from '@gen3/contracts'

/** A map's group and number — its identity, and what every structure keys on. */
export interface MapRef {
  readonly group: number
  readonly number: number
}

export type SelectedEvent = { readonly kind: string; readonly index: number } | null

/** `0.9` — the stable key for a map, used for selection and navigation alike. */
export function mapKey(map: MapRef): string {
  return `${map.group}.${map.number}`
}

/**
 * A map's display label.
 *
 * A project map's own name wins (`SunsetCity` → "Sunset City"): the region
 * section is shared and goes stale when a map is renamed. A ROM has no map
 * names, so it falls back to the section name the game shows, then the key.
 */
export function mapLabel(map: MapSummary): string {
  if (map.name) return map.name.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  return map.regionName || `Map ${mapKey(map)}`
}

const squares = (count: number): string => `${count} ${count === 1 ? 'square' : 'squares'}`

/**
 * What the history calls a committed stroke: "Painted 34 squares on ROUTE 103",
 * or "Line of 12 squares on …" when one line was all it held. Named here, in
 * the renderer, because only the renderer saw the gesture; both backends file
 * the change under the name they are given.
 */
export function paintTitle(
  map: MapSummary,
  changed: number,
  line: number | null,
  permissionsOnly: boolean
): string {
  if (line !== null) return `Line of ${squares(line)} on ${mapLabel(map)}`
  return `${permissionsOnly ? 'Set permissions on' : 'Painted'} ${squares(changed)} on ${mapLabel(map)}`
}

/** What the history calls a Heights gesture: "Raised terrace on Example Route", "Added stairs on …". */
export function heightsTitle(
  map: MapSummary,
  gesture: 'raise' | 'lower' | 'add-stairs' | 'remove-stairs'
): string {
  const what = {
    raise: 'Raised terrace',
    lower: 'Lowered terrace',
    'add-stairs': 'Added stairs',
    'remove-stairs': 'Removed stairs'
  }[gesture]
  return `${what} on ${mapLabel(map)}`
}

/** "Tidied 12 squares on Example Town": a Tidy scrub, as the history names it. */
export function tidyTitle(map: MapSummary, count: number): string {
  return `Tidied ${squares(count)} on ${mapLabel(map)}`
}

/** "Blocked 1,234 squares on Example Route": the wall repair, as the history names it. */
export function blockedTitle(map: MapSummary, count: number): string {
  return `Blocked ${count.toLocaleString('en-US')} ${count === 1 ? 'square' : 'squares'} on ${mapLabel(map)}`
}

/** "Settled cliff side on Example Route": a Heights answer, as the history names it. */
export function settleTitle(map: MapSummary): string {
  return `Settled cliff side on ${mapLabel(map)}`
}

/** "Moved Youngster on …", or "Moved 3 events on …". */
export function moveTitle(map: MapSummary, labels: readonly string[]): string {
  const what = labels.length === 1 ? labels[0] : `${labels.length} events`
  return `Moved ${what} on ${mapLabel(map)}`
}

/** "Placed House 1 on …". */
export function placeTitle(map: MapSummary, building: string): string {
  return `Placed ${building} on ${mapLabel(map)}`
}

/** The warp this one leads to, on its destination map. */
export function warpArrival(event: MapEventSummary): NonNullable<SelectedEvent> {
  const index = event.fields.find((field) => field.key === 'destinationWarpId')?.value ?? 0
  return { kind: 'warp', index }
}

/**
 * Go through a warp: open where it leads with the arrival warp selected.
 *
 * Into the same map that is only a selection — navigating to the open map does
 * nothing, which is why "Go" on a warp across one room used to do nothing.
 */
export function followWarp(
  event: MapEventSummary,
  here: MapRef,
  onSelectEvent: (event: SelectedEvent) => void,
  onNavigate: (key: string, arrival?: SelectedEvent) => void
): void {
  if (!event.destination) return
  const key = mapKey(event.destination)
  if (key === mapKey(here)) onSelectEvent(warpArrival(event))
  else onNavigate(key, warpArrival(event))
}
