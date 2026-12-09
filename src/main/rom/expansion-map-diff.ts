import {
  EMERALD_US_MAP_PROFILE,
  isDynamicWarp,
  layoutForMap,
  mapKeyToString,
  readMapEvents,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  type MapDescriptor,
  type MapEventArrayKind,
  type MapEvents,
  type MapHeader,
  type MapIndex,
  type MapKey,
  type MapLayoutTable,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import type { RomImage } from '@gen3/rom-core'

/**
 * Which of a hack ROM's maps are the hack's own work.
 *
 * A migration into a source project takes its maps from upstream, so importing
 * a map that is byte-identical to retail Emerald adds a *duplicate* of
 * something the project already has under its proper name. The only maps worth
 * importing are the ones that differ — which makes "does this map differ from
 * stock, and in what" the question the whole migration turns on.
 *
 * Two facts shaped the comparison:
 *
 * - **Dimensions are not enough.** Most of the hack's rebuilt maps were resized
 *   and so are caught by a size check alone, but a map redrawn at its original
 *   size is invisible to one. The first pass at this compared only sizes — by
 *   reading grid cells off a property `readMapGrid` does not return, so every
 *   same-size comparison silently compared two empty arrays — and undercounted
 *   the hack's work. Cells are compared here, and the count of changed ones is
 *   reported so a caller can tell a redraw from a retouch.
 * - **Counts are not enough for events.** Two maps with the same number of
 *   differently-placed NPCs are not the same map, so events are compared on the
 *   bytes of each record. That includes script pointers, which is deliberate: an
 *   NPC that runs a different script is different work even standing still.
 */

/** The three independent signals a map can differ on. */
export type MapDiffSignal = 'grid' | 'events' | 'header'

export interface MapSize {
  readonly width: number
  readonly height: number
}

export interface GridComparison {
  readonly differs: boolean
  readonly hackSize: MapSize
  readonly stockSize: MapSize
  /** True when the layouts disagree on size, which makes cells incomparable. */
  readonly sizeDiffers: boolean
  /**
   * Cells whose 16-bit word differs, or null when the sizes do.
   *
   * The word carries collision and elevation alongside the metatile id, so a
   * cell that was made impassable counts as changed even though the tile drawn
   * there is the same one.
   */
  readonly changedCells: number | null
  /** Cells compared, or null when the sizes differ. */
  readonly cellCount: number | null
}

export interface EventCounts {
  readonly objects: number
  readonly warps: number
  readonly coordEvents: number
  readonly bgEvents: number
}

export interface EventComparison {
  readonly differs: boolean
  /** Which of the four arrays differ, by kind. */
  readonly changedKinds: readonly MapEventArrayKind[]
  readonly hackCounts: EventCounts
  readonly stockCounts: EventCounts
}

export interface HeaderComparison {
  readonly differs: boolean
  /** Names of the header fields that differ, in header order. */
  readonly changedFields: readonly string[]
}

export type MapDiffStatus = 'identical' | 'differs' | 'new' | 'unreadable'

export interface MapComparison {
  readonly key: MapKey
  readonly groupSymbol: string
  readonly status: MapDiffStatus
  /** Signals that differ. Empty unless the status is `differs`. */
  readonly signals: readonly MapDiffSignal[]
  /** Null when the map is new to the hack, or when a grid could not be read. */
  readonly grid: GridComparison | null
  readonly events: EventComparison | null
  readonly header: HeaderComparison | null
  /** Why the map could not be compared, when the status is `unreadable`. */
  readonly unreadable: string | null
}

export interface MapDiffTotals {
  readonly hackMaps: number
  readonly stockMaps: number
  readonly identical: number
  readonly differ: number
  /**
   * The four buckets `differ` splits into.
   *
   * They are cut by grid and events only: a map differing in its grid *and* its
   * header lands in `gridOnly`, because a header difference alongside a rebuilt
   * grid says nothing extra about how much importing the map needs. `headerOnly`
   * is therefore the count of maps whose *sole* difference is a header field.
   */
  readonly gridOnly: number
  readonly eventsOnly: number
  readonly headerOnly: number
  readonly gridAndEvents: number
  readonly newInHack: number
  readonly unreadable: number
}

export interface RomMapDiff {
  readonly maps: readonly MapComparison[]
  readonly byKey: ReadonlyMap<string, MapComparison>
  readonly totals: MapDiffTotals
}

const HEADER_FIELDS = [
  'music',
  'regionMapSectionId',
  'cave',
  'weather',
  'mapType',
  'allowCycling',
  'allowEscaping',
  'allowRunning',
  'showMapName',
  'battleType'
] as const satisfies readonly (keyof MapHeader)[]

function compareHeaders(hack: MapHeader, stock: MapHeader): HeaderComparison {
  const changedFields = HEADER_FIELDS.filter((field) => hack[field] !== stock[field])
  return { differs: changedFields.length > 0, changedFields }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * Whether one event array matches, record for record.
 *
 * Each record's own bytes are the comparison rather than a hand-picked set of
 * fields, so nothing is silently excluded — a movement range or a visibility
 * flag counts as much as a coordinate. An array withheld as untrustworthy in
 * one ROM and readable in the other counts as a difference; withheld in both
 * counts as a match, since neither can be said to hold anything.
 */
function eventArrayDiffers(
  kind: MapEventArrayKind,
  hack: MapEvents,
  stock: MapEvents,
  records: (events: MapEvents) => readonly { readonly raw: Uint8Array }[]
): boolean {
  const hackInvalid = hack.invalidKinds.has(kind)
  const stockInvalid = stock.invalidKinds.has(kind)
  if (hackInvalid || stockInvalid) return hackInvalid !== stockInvalid

  const left = records(hack)
  const right = records(stock)
  if (left.length !== right.length) return true
  return left.some((record, index) => !sameBytes(record.raw, right[index]?.raw ?? new Uint8Array()))
}

function eventCounts(events: MapEvents): EventCounts {
  return {
    objects: events.objects.length,
    warps: events.warps.length,
    coordEvents: events.coordEvents.length,
    bgEvents: events.bgEvents.length
  }
}

function compareEvents(hack: MapEvents, stock: MapEvents): EventComparison {
  const changedKinds: MapEventArrayKind[] = []
  if (eventArrayDiffers('objects', hack, stock, (events) => events.objects)) {
    changedKinds.push('objects')
  }
  if (eventArrayDiffers('warps', hack, stock, (events) => events.warps)) {
    changedKinds.push('warps')
  }
  if (eventArrayDiffers('coordEvents', hack, stock, (events) => events.coordEvents)) {
    changedKinds.push('coordEvents')
  }
  if (eventArrayDiffers('bgEvents', hack, stock, (events) => events.bgEvents)) {
    changedKinds.push('bgEvents')
  }

  return {
    differs: changedKinds.length > 0,
    changedKinds,
    hackCounts: eventCounts(hack),
    stockCounts: eventCounts(stock)
  }
}

interface GridOutcome {
  readonly comparison: GridComparison | null
  readonly unreadable: string | null
}

function compareGrids(
  hackRom: RomImage,
  hackLayouts: MapLayoutTable,
  hackMap: MapDescriptor,
  stockRom: RomImage,
  stockLayouts: MapLayoutTable,
  stockMap: MapDescriptor
): GridOutcome {
  // `layoutId` is one-based; `layoutForMap` is the only place that conversion
  // is allowed to live, because doing it at a call site loads a neighbouring
  // map's layout instead of failing.
  const hackLayout = layoutForMap(hackLayouts, hackMap.header)
  const stockLayout = layoutForMap(stockLayouts, stockMap.header)
  if (!hackLayout || !stockLayout) {
    const which = !hackLayout && !stockLayout ? 'Neither ROM' : !hackLayout ? 'The hack' : 'Stock'
    return {
      comparison: null,
      unreadable: `${which} resolves no layout for id ${hackMap.header.layoutId}`
    }
  }

  const hackSize: MapSize = { width: hackLayout.width, height: hackLayout.height }
  const stockSize: MapSize = { width: stockLayout.width, height: stockLayout.height }

  if (hackSize.width !== stockSize.width || hackSize.height !== stockSize.height) {
    return {
      comparison: {
        differs: true,
        hackSize,
        stockSize,
        sizeDiffers: true,
        changedCells: null,
        cellCount: null
      },
      unreadable: null
    }
  }

  const hackGrid = readMapGrid(hackRom, hackLayout)
  const stockGrid = readMapGrid(stockRom, stockLayout)
  if (!hackGrid.grid || !stockGrid.grid) {
    const issues = [...hackGrid.issues, ...stockGrid.issues].map((issue) => issue.detail)
    return { comparison: null, unreadable: issues.join('; ') || 'Grid could not be read' }
  }

  const hackCells = hackGrid.grid.cells
  const stockCells = stockGrid.grid.cells
  let changedCells = 0
  for (let index = 0; index < hackCells.length; index += 1) {
    if (hackCells[index] !== stockCells[index]) changedCells += 1
  }

  return {
    comparison: {
      differs: changedCells > 0,
      hackSize,
      stockSize,
      sizeDiffers: false,
      changedCells,
      cellCount: hackCells.length
    },
    unreadable: null
  }
}

function compareOne(
  hackRom: RomImage,
  hackLayouts: MapLayoutTable,
  hackMap: MapDescriptor,
  stockRom: RomImage,
  stockLayouts: MapLayoutTable,
  stockMap: MapDescriptor | undefined
): MapComparison {
  const base = { key: hackMap.key, groupSymbol: hackMap.groupSymbol }

  if (!stockMap) {
    return {
      ...base,
      status: 'new',
      signals: [],
      grid: null,
      events: null,
      header: null,
      unreadable: null
    }
  }

  const grid = compareGrids(hackRom, hackLayouts, hackMap, stockRom, stockLayouts, stockMap)
  if (!grid.comparison) {
    return {
      ...base,
      status: 'unreadable',
      signals: [],
      grid: null,
      events: null,
      header: null,
      unreadable: grid.unreadable
    }
  }

  // `readMapEvents` takes a ROM and a *header*. Handing it a map profile as the
  // second argument type-checks nowhere but is easy to write from muscle memory
  // beside the other readers, and yields "Event header does not address this
  // ROM" for every map — which reads like a broken image rather than a slip.
  const events = compareEvents(
    readMapEvents(hackRom, hackMap.header),
    readMapEvents(stockRom, stockMap.header)
  )
  const header = compareHeaders(hackMap.header, stockMap.header)

  const signals: MapDiffSignal[] = []
  if (grid.comparison.differs) signals.push('grid')
  if (events.differs) signals.push('events')
  if (header.differs) signals.push('header')

  return {
    ...base,
    status: signals.length === 0 ? 'identical' : 'differs',
    signals,
    grid: grid.comparison,
    events,
    header,
    unreadable: null
  }
}

function tally(maps: readonly MapComparison[], hackMaps: number, stockMaps: number): MapDiffTotals {
  let identical = 0
  let gridOnly = 0
  let eventsOnly = 0
  let headerOnly = 0
  let gridAndEvents = 0
  let newInHack = 0
  let unreadable = 0

  for (const map of maps) {
    if (map.status === 'new') {
      newInHack += 1
      continue
    }
    if (map.status === 'unreadable') {
      unreadable += 1
      continue
    }
    if (map.status === 'identical') {
      identical += 1
      continue
    }

    const grid = map.signals.includes('grid')
    const events = map.signals.includes('events')
    if (grid && events) gridAndEvents += 1
    else if (grid) gridOnly += 1
    else if (events) eventsOnly += 1
    else headerOnly += 1
  }

  return {
    hackMaps,
    stockMaps,
    identical,
    differ: gridOnly + eventsOnly + headerOnly + gridAndEvents,
    gridOnly,
    eventsOnly,
    headerOnly,
    gridAndEvents,
    newInHack,
    unreadable
  }
}

/**
 * Classifies every map in the hack ROM against the same slot in a stock ROM.
 *
 * Maps are matched by `(group, number)`, which is the only identity a ROM
 * carries — it stores no map names, only region map section ids, and an
 * interior inherits its town's. So a hack that rebuilt Slateport in slot 0.1 is
 * compared against retail Slateport, which is exactly the comparison wanted:
 * the slot the project already has is the slot an import would land in.
 */
export function compareRomMaps(
  hackRom: RomImage,
  stockRom: RomImage,
  profile: MapProfileDefinition = EMERALD_US_MAP_PROFILE
): RomMapDiff {
  const hackIndex = readMapIndex(hackRom, profile)
  const stockIndex = readMapIndex(stockRom, profile)
  const hackLayouts = readMapLayoutTable(hackRom, profile)
  const stockLayouts = readMapLayoutTable(stockRom, profile)

  const maps = hackIndex.maps.map((hackMap) =>
    compareOne(hackRom, hackLayouts, hackMap, stockRom, stockLayouts, stockIndex.get(hackMap.key))
  )

  return {
    maps,
    byKey: new Map(maps.map((map) => [mapKeyToString(map.key), map])),
    totals: tally(maps, hackIndex.maps.length, stockIndex.maps.length)
  }
}

/** Maps the hack has that the stock ROM has no slot for at all. */
export function mapsOnlyInHack(diff: RomMapDiff): readonly MapKey[] {
  return diff.maps.filter((map) => map.status === 'new').map((map) => map.key)
}

/** How a warp destination stands relative to the project being migrated into. */
export type WarpDestinationStatus =
  /** Already in the set the caller named — no import, no relink. */
  | 'in-set'
  /** Stock, so the project already has it from upstream: relink only. */
  | 'identical'
  /** The hack rebuilt it: import over the map the project already has. */
  | 'differs'
  /** No retail counterpart, or unreadable: import as a new map. */
  | 'new'
  | 'unreadable'
  /** The hack's own index has no such map, so the warp leads nowhere. */
  | 'absent'

export interface WarpDestination {
  readonly key: MapKey
  readonly status: WarpDestinationStatus
  /** How many warps in the named set point here. */
  readonly warps: number
}

export interface WarpDestinationTally {
  readonly maps: number
  readonly warps: number
}

export interface WarpDestinationSplit {
  /** Every warp on the named maps, dynamic ones included. */
  readonly totalWarps: number
  /** Warps whose destination the engine picks at runtime; they name no map. */
  readonly dynamicWarps: number
  readonly destinations: readonly WarpDestination[]
  readonly inSet: WarpDestinationTally
  readonly identical: WarpDestinationTally
  readonly differs: WarpDestinationTally
  readonly newMaps: WarpDestinationTally
  readonly unreadable: WarpDestinationTally
  readonly absent: WarpDestinationTally
}

function tallyDestinations(
  destinations: readonly WarpDestination[],
  status: WarpDestinationStatus
): WarpDestinationTally {
  const matching = destinations.filter((destination) => destination.status === status)
  return {
    maps: matching.length,
    warps: matching.reduce((sum, destination) => sum + destination.warps, 0)
  }
}

/**
 * Where a set of already-imported maps' doors lead, and what each one needs.
 *
 * This is the number that decides how much of a migration is left. A warp out
 * of an imported map leads nowhere until its destination is in the project too
 * — but a destination that is *identical to retail* is already there under its
 * upstream name and needs only relinking, while one the hack rebuilt has to be
 * imported over the project's copy. Splitting them is the difference between
 * "import 115 maps" and "import 55".
 *
 * Destinations inside the named set are counted separately rather than dropped:
 * they are doors that already work, and a caller checking its arithmetic needs
 * them to reach the total.
 */
export function splitWarpDestinations(
  hackRom: RomImage,
  diff: RomMapDiff,
  from: readonly MapKey[],
  profile: MapProfileDefinition = EMERALD_US_MAP_PROFILE
): WarpDestinationSplit {
  const index: MapIndex = readMapIndex(hackRom, profile)
  const inSet = new Set(from.map(mapKeyToString))

  let totalWarps = 0
  let dynamicWarps = 0
  const counts = new Map<string, { readonly key: MapKey; warps: number }>()

  for (const key of from) {
    const descriptor = index.get(key)
    if (!descriptor) continue

    for (const warp of readMapEvents(hackRom, descriptor.header).warps) {
      totalWarps += 1
      // A dynamic warp stores 0x7F for group, map and warp id: the engine fills
      // the destination in at runtime. It is valid data, not a dangling link.
      if (isDynamicWarp(warp)) {
        dynamicWarps += 1
        continue
      }

      const name = mapKeyToString(warp.destination)
      const existing = counts.get(name)
      if (existing) existing.warps += 1
      else counts.set(name, { key: warp.destination, warps: 1 })
    }
  }

  const destinations: WarpDestination[] = [...counts.entries()].map(([name, entry]) => {
    if (inSet.has(name)) return { key: entry.key, status: 'in-set', warps: entry.warps }

    const comparison = diff.byKey.get(name)
    if (!comparison) return { key: entry.key, status: 'absent', warps: entry.warps }
    if (comparison.status === 'new') return { key: entry.key, status: 'new', warps: entry.warps }
    if (comparison.status === 'unreadable') {
      return { key: entry.key, status: 'unreadable', warps: entry.warps }
    }
    return {
      key: entry.key,
      status: comparison.status === 'identical' ? 'identical' : 'differs',
      warps: entry.warps
    }
  })

  return {
    totalWarps,
    dynamicWarps,
    destinations,
    inSet: tallyDestinations(destinations, 'in-set'),
    identical: tallyDestinations(destinations, 'identical'),
    differs: tallyDestinations(destinations, 'differs'),
    newMaps: tallyDestinations(destinations, 'new'),
    unreadable: tallyDestinations(destinations, 'unreadable'),
    absent: tallyDestinations(destinations, 'absent')
  }
}
