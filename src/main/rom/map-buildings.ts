import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type {
  BuildingCatalogue,
  BuildingPlacePreview,
  BuildingPlaceRequest,
  MapTileSense
} from '@gen3/contracts'
import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage } from '@gen3/rom-core'
import {
  doorwayIn,
  fitsPair,
  findBuildings,
  WARP_BEHAVIOR,
  layoutForMap,
  metatileBehaviorName,
  planBuildingPlacement,
  prepareCellWrites,
  cellWriteBytes,
  readMapEvents,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  readMetatile,
  readTilesetPair,
  type BuildingDoor,
  type BuildingGrid,
  type BuildingTemplate,
  type MapDescriptor,
  type MapLayout,
  type MapProfileDefinition,
  type PlacementPlan
} from '@gen3/rom-maps'
import {
  mapIdFor,
  planEmit,
  planGroupMembership,
  planLayoutEntry,
  planLayoutPaint,
  planMapCreate as planProjectMapCreate,
  planMapWrite,
  planScriptInclude,
  resolveValue,
  type EmitFile,
  type ExpansionMap,
  type LayoutRecord
} from '@gen3/expansion'
import type { RomDocumentSession } from './document-sessions'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { planMapCreate } from './map-create'
import { planMapEventAdd } from './map-event-add'
import { readMapTileSense, readMapTileSenseForExpansion } from './map-tile-sense'
import { isPayloadRefusal } from './owned-payload'
import type { TextEditContext } from './read-script'

/**
 * Dropping a building onto a map, wired: the cells cleared and stamped, a path
 * to the door, the warp on it, and — by default — a private copy of the
 * interior whose way out leads back to this door. One change set on a ROM, one
 * batch of file writes on a project, so one undo takes all of it back.
 *
 * The catalogue and the cell plan are the same pure code for both documents
 * (`buildings.ts`, `building-place.ts`); this module gathers each backend's
 * evidence and writes each backend's way, through the planners New Map and
 * Add event already use. Nothing here is a second implementation of either.
 */

/** Map types a visitor walks around outside in: a door on one is a building's. */
const ROM_OUTDOOR_TYPES = new Set([1, 2, 3, 6])
const PROJECT_OUTDOOR_TYPES = new Set([
  'MAP_TYPE_TOWN',
  'MAP_TYPE_CITY',
  'MAP_TYPE_ROUTE',
  'MAP_TYPE_OCEAN_ROUTE'
])
const DOOR = /^MB_(NON_)?ANIMATED_DOOR$/

/** What a placement preview says beyond the change itself. */
export type PlacementSummary = Pick<
  BuildingPlacePreview,
  'door' | 'joined' | 'cellsChanged' | 'interior' | 'notes'
>

const hex = (pointer: number): string => `0x${pointer.toString(16)}`

/* ----------------------------------------------------------------- corpus */

const romCatalogues = new WeakMap<RomImage, BuildingTemplate[]>()

/** Every building a ROM draws. Held per image: an applied edit is a new image. */
export function romBuildings(rom: RomImage, profile: MapProfileDefinition): BuildingTemplate[] {
  const held = romCatalogues.get(rom)
  if (held) return held
  const index = readMapIndex(rom, profile)
  const table = readMapLayoutTable(rom, profile)
  const grids: BuildingGrid[] = []
  for (const layout of table.layouts) {
    if (!layout) continue
    const grid = readMapGrid(rom, layout).grid
    if (!grid) continue
    grids.push({
      layoutKey: hex(layout.map),
      primary: hex(layout.primaryTileset),
      secondary: hex(layout.secondaryTileset),
      width: grid.width,
      height: grid.height,
      cells: grid.cells
    })
  }
  const names = new Map(index.maps.map((m) => [`${m.key.group}.${m.key.number}`, m]))
  const doors: BuildingDoor[] = []
  for (const map of index.maps) {
    if (!ROM_OUTDOOR_TYPES.has(map.header.mapType)) continue
    const layout = layoutForMap(table, map.header)
    const grid = layout ? readMapGrid(rom, layout).grid : null
    if (!layout || !grid) continue
    const behaviour = romBehaviour(rom, profile, layout)
    for (const warp of readMapEvents(rom, map.header).warps) {
      const cell = grid.get(warp.x, warp.y)
      if (!cell || !DOOR.test(behaviour(cell.metatileId))) continue
      const destination = names.get(`${warp.destination.group}.${warp.destination.number}`)
      if (!destination) continue
      doors.push({
        layoutKey: hex(layout.map),
        map: { ...map.key, name: `map ${map.key.group}.${map.key.number}` },
        x: warp.x,
        y: warp.y,
        elevation: warp.elevation,
        // A ROM names no maps; the catalogue falls back to a size.
        destination: { ...warp.destination, name: '', warpId: warp.destinationWarpId }
      })
    }
  }
  const found = findBuildings(grids, doors)
  romCatalogues.set(rom, found)
  return found
}

/** A ROM layout's block id → its behaviour's `MB_` name. */
function romBehaviour(
  rom: RomImage,
  profile: MapProfileDefinition,
  layout: MapLayout
): (id: number) => string {
  const pair = readTilesetPair(rom, layout, profile)
  const split = profile.tileset.metatilesInPrimary
  return (id) => {
    const graphics = id < split ? pair.primary : pair.secondary
    const metatile = graphics ? readMetatile(rom, graphics, id < split ? id : id - split) : null
    return metatile ? metatileBehaviorName(metatile.attributes.behavior) : ''
  }
}

/** A project tileset pair's block id → its behaviour's `MB_` name. */
function projectBehaviour(
  session: ExpansionDocumentSession,
  behaviors: ReadonlyMap<number, string>,
  pair: { readonly primary: string; readonly secondary: string }
): (id: number) => string {
  return (id) => {
    const symbol = id < 512 ? pair.primary : pair.secondary
    const data = symbol ? session.tileset(symbol) : null
    const local = id < 512 ? id : id - 512
    if (!data || local >= data.metatileCount) return ''
    return behaviors.get(data.attributes[local * 2]) ?? ''
  }
}

/** Every building a project draws, read through the session's own readers. */
export function projectBuildings(session: ExpansionDocumentSession): BuildingTemplate[] {
  const grids: BuildingGrid[] = []
  const layouts = new Map<string, BuildingGrid>()
  for (const layout of session.layouts.layouts) {
    try {
      const grid = session.layoutGrid(layout)
      const entry = {
        layoutKey: layout.id,
        primary: layout.primaryTileset,
        secondary: layout.secondaryTileset,
        width: grid.width,
        height: grid.height,
        cells: grid.cells
      }
      grids.push(entry)
      layouts.set(layout.id, entry)
    } catch {
      // A blockdata file that disagrees with its size is missing evidence.
    }
  }
  const behaviors = behaviourNames(session)
  const behaviourOf = (grid: BuildingGrid, id: number): string =>
    projectBehaviour(session, behaviors, grid)(id)
  const doors: BuildingDoor[] = []
  for (const name of session.groups.groups.flat()) {
    const map = session.map(name)
    if (!PROJECT_OUTDOOR_TYPES.has(map.mapType)) continue
    const grid = layouts.get(map.layout)
    if (!grid) continue
    const position = session.groups.positions.get(name)!
    for (const warp of map.warpEvents) {
      const x = Number(warp.x)
      const y = Number(warp.y)
      if (!(x >= 0 && y >= 0 && x < grid.width && y < grid.height)) continue
      if (!DOOR.test(behaviourOf(grid, grid.cells[y * grid.width + x] & 0x3ff))) continue
      const destName = session.mapIds.get(String(warp.dest_map))
      const destination = destName ? session.groups.positions.get(destName) : undefined
      if (!destName || !destination) continue
      doors.push({
        layoutKey: grid.layoutKey,
        map: { ...position, name },
        x,
        y,
        elevation: Number(warp.elevation) || 0,
        destination: { ...destination, name: destName, warpId: Number(warp.dest_warp_id) || 0 }
      })
    }
  }
  return findBuildings(grids, doors)
}

/** Behaviour value → `MB_` name, from the project's own header. */
function behaviourNames(session: ExpansionDocumentSession): Map<number, string> {
  const names = new Map<number, string>()
  for (const [symbol, value] of session.symbols.values)
    if (symbol.startsWith('MB_') && !names.has(value)) names.set(value, symbol)
  return names
}

/* ---------------------------------------------------------------- doors */

/**
 * Which door blocks a project animates: `sDoorAnimGraphicsTable` rows, as
 * `tileset:metatile`. Expansion matches a row by block number *and* tileset,
 * so a door on an imported tileset with no row of its own warps the player
 * without opening (`docs/architecture/expansion-loose-ends.md` §17). Null when
 * the table cannot be read, which is "unknown", not "no".
 */
export function projectAnimatedDoors(rootPath: string): Set<string> | null {
  const doorFile = join(rootPath, 'src/field_door.c')
  if (!existsSync(doorFile)) return null
  const labels = new Map<string, number>()
  const labelFile = join(rootPath, 'include/constants/metatile_labels.h')
  if (existsSync(labelFile))
    for (const m of readFileSync(labelFile, 'utf8').matchAll(
      /#define\s+(METATILE_\w+)\s+(0x[0-9a-fA-F]+|\d+)/g
    ))
      labels.set(m[1], Number(m[2]))
  const source = readFileSync(doorFile, 'utf8')
  const table = /sDoorAnimGraphicsTable\[\]\s*=\s*\{([\s\S]*?)\n\};/.exec(source)
  if (!table) return null
  const found = new Set<string>()
  for (const row of table[1].matchAll(/\.metatileNum\s*=\s*(\w+)[\s\S]*?\.tileset\s*=\s*&(\w+)/g)) {
    const value = /^(0x[0-9a-fA-F]+|\d+)$/.test(row[1]) ? Number(row[1]) : labels.get(row[1])
    if (value !== undefined) found.add(`${row[2]}:${value}`)
  }
  return found
}

function doorAnimates(
  template: BuildingTemplate,
  pair: { primary: string; secondary: string },
  animated: Set<string> | null
): boolean | null {
  if (!animated) return null
  const id = template.cells[template.door.y * template.width + template.door.x] & 0x3ff
  const tileset = id < 512 ? pair.primary : pair.secondary
  return animated.has(`${tileset}:${id}`)
}

/* ------------------------------------------------------------ catalogue */

function toCatalogue(
  all: readonly BuildingTemplate[],
  pair: { primary: string; secondary: string },
  animated: Set<string> | null | undefined
): BuildingCatalogue {
  return {
    documentTotal: all.reduce((n, t) => n + t.instances.length, 0),
    buildings: all
      .filter((t) => fitsPair(t, pair.primary, pair.secondary))
      .map((t) => ({
        key: t.key,
        name: t.name,
        width: t.width,
        height: t.height,
        cells: [...t.cells],
        door: { x: t.door.x, y: t.door.y },
        count: t.instances.length,
        examples: [...new Set(t.instances.map((i) => i.map.name))].slice(0, 3),
        interior: { group: t.interior.group, number: t.interior.number, name: t.interior.name },
        doorAnimates: animated === undefined ? null : doorAnimates(t, pair, animated)
      }))
  }
}

function romPair(
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): { descriptor: MapDescriptor; layout: MapLayout; pair: { primary: string; secondary: string } } {
  const descriptor = readMapIndex(rom, profile).get({ group, number })
  if (!descriptor) throw new Error(`Map ${group}.${number} is not in this ROM`)
  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  if (!layout) throw new Error('This map has no resolvable layout')
  return {
    descriptor,
    layout,
    pair: { primary: hex(layout.primaryTileset), secondary: hex(layout.secondaryTileset) }
  }
}

export function readRomBuildingCatalogue(
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): BuildingCatalogue {
  const { pair } = romPair(rom, profile, group, number)
  return toCatalogue(romBuildings(rom, profile), pair, undefined)
}

function projectPair(
  session: ExpansionDocumentSession,
  group: number,
  number: number
): {
  name: string
  map: ExpansionMap
  layout: LayoutRecord
  pair: { primary: string; secondary: string }
} {
  const name = session.groups.groups[group]?.[number]
  if (!name) throw new Error(`Map ${group}.${number} is not in this project`)
  const map = session.map(name)
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) throw new Error(`${name} names a layout this project does not have`)
  return {
    name,
    map,
    layout,
    pair: { primary: layout.primaryTileset, secondary: layout.secondaryTileset }
  }
}

export function readProjectBuildingCatalogue(
  session: ExpansionDocumentSession,
  group: number,
  number: number
): BuildingCatalogue {
  const { pair } = projectPair(session, group, number)
  return toCatalogue(projectBuildings(session), pair, projectAnimatedDoors(session.rootPath))
}

/* -------------------------------------------------------------- placing */

function requireTemplate(
  all: readonly BuildingTemplate[],
  key: string,
  pair: { primary: string; secondary: string }
): BuildingTemplate {
  const template = all.find((t) => t.key === key)
  if (!template) throw new Error('That building is no longer in this document’s catalogue.')
  if (!fitsPair(template, pair.primary, pair.secondary)) {
    throw new Error(
      `${template.name} is drawn with other tilesets (${template.primary} / ${template.secondary}); ` +
        `this map loads ${pair.primary} / ${pair.secondary}, where its blocks would be other pictures.`
    )
  }
  return template
}

function plan(
  sense: MapTileSense,
  grid: { width: number; height: number; cells: Uint16Array },
  template: BuildingTemplate,
  request: BuildingPlaceRequest,
  occupied: { x: number; y: number; what: string }[]
): PlacementPlan {
  const outcome = planBuildingPlacement({
    ...grid,
    template,
    x: request.x,
    y: request.y,
    occupied,
    sense
  })
  if ('refusal' in outcome) throw new Error(outcome.refusal)
  return outcome.plan
}

/**
 * Two images' difference as one change set, preconditioned on the first.
 *
 * Each step was planned against the one before — the warp against the painted
 * map, the new map against the added warp — so the allocator never offers one
 * room twice. Their patches overlap (New Map rewrites the destination of the
 * warp Add event just wrote), so they cannot be concatenated; the bytes that
 * differ at the end are the change, whatever order wrote them.
 */
export function diffChangeSet(before: RomImage, after: RomImage, title: string): ChangeSet {
  const a = before.readBytes(0, before.size)
  const b = after.readBytes(0, after.size)
  const builder = new ChangeSetBuilder(before, title)
  // Runs a few bytes apart are one patch: a record rewritten in place.
  const GAP = 8
  for (let i = 0; i < b.length;) {
    if (a[i] === b[i]) {
      i += 1
      continue
    }
    let last = i
    for (let j = i + 1; j < b.length && j - last <= GAP; j += 1) if (a[j] !== b[j]) last = j
    builder.patch(i, b.slice(i, last + 1), title)
    i = last + 1
  }
  return builder.build()
}

export function previewRomBuildingPlace(
  session: RomDocumentSession,
  profile: MapProfileDefinition,
  request: BuildingPlaceRequest,
  contextFor: (image: RomImage) => TextEditContext
): {
  preview: PlacementSummary
  changeSet: ChangeSet
  released: { start: number; length: number; why: string }[]
} {
  const rom = session.image
  const key = { group: request.group, number: request.number }
  const { descriptor, layout, pair } = romPair(rom, profile, request.group, request.number)
  const template = requireTemplate(romBuildings(rom, profile), request.building, pair)

  const index = readMapIndex(rom, profile)
  if (index.maps.filter((m) => m.header.layout === descriptor.header.layout).length > 1) {
    throw new Error(
      'This map’s layout is shared with another map, so a building painted here would appear ' +
        'there too. Give it its own layout first (Layout → Detach).'
    )
  }
  const grid = readMapGrid(rom, layout).grid
  if (!grid) throw new Error('This map’s grid could not be read')
  const events = readMapEvents(rom, descriptor.header)
  const occupied = [
    ...events.objects.map((e, i) => ({ x: e.x, y: e.y, what: `person ${i}` })),
    ...events.warps.map((e, i) => ({ x: e.x, y: e.y, what: `warp ${i}` })),
    ...events.coordEvents.map((e, i) => ({ x: e.x, y: e.y, what: `trigger ${i}` })),
    ...events.bgEvents.map((e, i) => ({ x: e.x, y: e.y, what: `sign or item ${i}` }))
  ]
  const placed = plan(
    readMapTileSense(rom, profile, request.group, request.number),
    grid,
    template,
    request,
    occupied
  )

  // 1. The cells.
  const pairGraphics = readTilesetPair(rom, layout, profile)
  const metatileCount =
    profile.tileset.metatilesInPrimary + (pairGraphics.secondary?.metatileCount ?? 0)
  const writes = prepareCellWrites(
    rom,
    { pointer: layout.map, width: layout.width, height: layout.height },
    placed.edits.map((e) => ({
      x: e.index % grid.width,
      y: Math.floor(e.index / grid.width),
      metatileId: e.metatileId,
      collision: e.collision,
      elevation: e.elevation
    })),
    metatileCount
  )
  const paint = new ChangeSetBuilder(rom, 'cells')
  for (const write of writes) paint.patch(write.offset, cellWriteBytes(write), write.reason)
  const painted = applyChangeSet(rom, paint.build())

  // 2. The warp on the door, aimed at the original interior for now: Add
  // event refuses a destination that does not exist yet, and New Map below
  // re-aims it at the copy in the same change.
  const warpIndex = events.warps.length
  const warpOutcome = planMapEventAdd(
    painted,
    profile,
    {
      key,
      kind: 'warp',
      values: {
        x: placed.door.x,
        y: placed.door.y,
        elevation: template.door.elevation,
        destinationWarpId: template.interior.warpId,
        destinationNumber: template.interior.number,
        destinationGroup: template.interior.group
      },
      policy: 'exclusive'
    },
    contextFor(painted)
  )
  if (isPayloadRefusal(warpOutcome)) throw new Error(warpOutcome.refusal.detail)
  let final = applyChangeSet(painted, warpOutcome.plan.changeSet)

  // 3. The interior, a private copy whose way out is this door.
  let interior = { ...template.interior, created: false }
  let released: { start: number; length: number; why: string }[] = []
  if (request.makeInterior) {
    const context = contextFor(final)
    const donor = readMapIndex(final, profile).get(template.interior)!
    const donorLayout = layoutForMap(readMapLayoutTable(final, profile), donor.header)
    const donorGrid = donorLayout ? readMapGrid(final, donorLayout).grid : null
    const doorway =
      readMapEvents(final, donor.header).warps[template.interior.warpId] ??
      readMapEvents(final, donor.header).warps[0]
    const behaviour = donorLayout ? romBehaviour(final, profile, donorLayout) : null
    const arrival =
      behaviour && donorGrid && doorway
        ? {
            ...doorwayIn(donorGrid, (id) => WARP_BEHAVIOR.test(behaviour(id)), doorway),
            elevation: doorway.elevation
          }
        : undefined
    const made = planMapCreate(
      final,
      profile,
      {
        group: template.interior.group,
        layout: {
          kind: 'copy',
          from: { group: template.interior.group, number: template.interior.number }
        },
        reachableFrom: { key, warpIndex },
        arrival
      },
      {
        survey: context.survey,
        claimed: context.claimed,
        pointerScan: context.pointerScan,
        minOffset: context.minOffset
      }
    )
    final = applyChangeSet(final, made.changeSet)
    released = [...made.released]
    interior = {
      group: made.key.group,
      number: made.key.number,
      name: `map ${made.key.group}.${made.key.number}`,
      warpId: 0,
      created: true
    }
  }

  // Read back through the ordinary readers before anything is staged.
  const after = readMapIndex(final, profile)
  const warp = readMapEvents(final, after.get(key)!.header).warps[warpIndex]
  if (
    !warp ||
    warp.x !== placed.door.x ||
    warp.y !== placed.door.y ||
    warp.destination.group !== interior.group ||
    warp.destination.number !== interior.number
  ) {
    throw new Error('Verification failed: the door’s warp does not read back where it was put.')
  }
  if (request.makeInterior) {
    const back = readMapEvents(final, after.get(interior)!.header).warps[0]
    if (!back || back.destination.group !== key.group || back.destination.number !== key.number) {
      throw new Error('Verification failed: the new interior’s way out does not lead back here.')
    }
  }

  const changeSet = diffChangeSet(
    rom,
    final,
    request.title ?? `Place ${template.name} on map ${key.group}.${key.number}`
  )
  return {
    changeSet,
    released,
    preview: {
      door: placed.door,
      joined: placed.joined,
      cellsChanged: placed.edits.length,
      interior: {
        group: interior.group,
        number: interior.number,
        name: interior.name,
        created: interior.created
      },
      notes: notesFor(placed, request.makeInterior, null)
    }
  }
}

function notesFor(placed: PlacementPlan, made: boolean, animates: boolean | null): string[] {
  const notes: string[] = []
  if (placed.joined === 'front-only')
    notes.push(
      'Nothing walkable is near enough to join the door to; only the square in front of it was cleared.'
    )
  if (!made) notes.push('The door leads into the original interior, whose way out goes back there.')
  if (animates === false)
    notes.push(
      'This door has no row in sDoorAnimGraphicsTable for its tileset, so it will warp without ' +
        'opening on screen — as it already does where it was copied from.'
    )
  return notes
}

export function previewProjectBuildingPlace(
  session: ExpansionDocumentSession,
  request: BuildingPlaceRequest
): BuildingPlacePreview {
  const { name, map, layout, pair } = projectPair(session, request.group, request.number)
  const template = requireTemplate(projectBuildings(session), request.building, pair)
  if (map.sharedEventsMap) {
    throw new Error(
      `${name} borrows its events from ${map.sharedEventsMap}; place the building there`
    )
  }
  const sharing = [...session.groups.positions.keys()].filter(
    (other) => session.map(other).layout === layout.id
  )
  if (sharing.length > 1) {
    throw new Error(
      `${layout.id} is shared by ${sharing.length} maps, so a building painted here would appear ` +
        'on all of them. Give this map its own layout first.'
    )
  }
  const grid = session.layoutGrid(layout)
  const where = (e: Record<string, unknown>): { x: number; y: number } => ({
    x: Number(e.x),
    y: Number(e.y)
  })
  const occupied = [
    ...map.objectEvents.map((e, i) => ({ ...where(e), what: `person ${i}` })),
    ...map.warpEvents.map((e, i) => ({ ...where(e), what: `warp ${i}` })),
    ...map.coordEvents.map((e, i) => ({ ...where(e), what: `trigger ${i}` })),
    ...map.bgEvents.map((e, i) => ({ ...where(e), what: `sign or item ${i}` }))
  ]
  const placed = plan(
    readMapTileSenseForExpansion(session, request.group, request.number),
    grid,
    template,
    request,
    occupied
  )

  const files: EmitFile[] = []
  const summaries = new Map<string, string>()

  // 1. The cells, through the painter every stroke uses.
  const paint = planLayoutPaint(
    session.rootPath,
    layout,
    grid,
    placed.edits.map((e) => ({
      x: e.index % grid.width,
      y: Math.floor(e.index / grid.width),
      metatileId: e.metatileId,
      collision: e.collision,
      elevation: e.elevation
    }))
  )
  files.push({ path: layout.blockdataPath, contents: paint.after, mode: 'rewrite' })
  summaries.set(layout.blockdataPath, `${placed.edits.length} cells: cleared, building, path`)

  // 2. The interior, named after this map and the building, never colliding.
  const interiorDonor = session.groups.groups[template.interior.group]?.[template.interior.number]
  if (!interiorDonor) throw new Error(`${template.interior.name} is no longer in this project`)
  const donor = session.map(interiorDonor)
  let interiorName = interiorDonor
  let interiorPosition = { group: template.interior.group, number: template.interior.number }
  if (request.makeInterior) {
    // The catalogue's name less the size and ordinal it may carry to tell two
    // groups apart: "House 1 4×4 (2)" makes Route101_House1, not House1442.
    const plain = template.name
      .replace(/(\s+\d+×\d+)?(\s+\(\d+\))?$/, '')
      .normalize('NFD')
      .replace(/[^A-Za-z0-9]+/g, '')
    const stem = `${name}_${plain || 'Building'}`
    interiorName = stem
    for (let n = 2; nameTaken(session, interiorName); n += 1) interiorName = `${stem}${n}`
    const groupName = session.groups.groupOrder[template.interior.group]!
    const donorLayout = session.layouts.byId.get(donor.layout)
    if (!donorLayout) throw new Error(`${interiorDonor} names a layout this project does not have`)
    const warp = donor.warpEvents[template.interior.warpId] ?? donor.warpEvents[0]
    const behaviour = projectBehaviour(session, behaviourNames(session), {
      primary: donorLayout.primaryTileset,
      secondary: donorLayout.secondaryTileset
    })
    const doorway = warp
      ? doorwayIn(session.layoutGrid(donorLayout), (id) => WARP_BEHAVIOR.test(behaviour(id)), {
          x: Number(warp.x),
          y: Number(warp.y)
        })
      : null
    const created = planProjectMapCreate(session.rootPath, {
      directory: interiorName,
      groupName,
      music: donor.music,
      header: {
        region: donor.region,
        requiresFlash: donor.requiresFlash,
        weather: donor.weather,
        mapType: donor.mapType,
        allowCycling: donor.allowCycling,
        allowEscaping: donor.allowEscaping,
        allowRunning: donor.allowRunning,
        showMapName: donor.showMapName,
        battleScene: donor.battleScene
      },
      exit: {
        x: doorway ? Number(doorway.x) : Math.floor(donorLayout.width / 2),
        y: doorway ? Number(doorway.y) : Math.floor(donorLayout.height / 2),
        elevation: warp ? Number(warp.elevation) : 3,
        destMap: map.id,
        destWarpId: map.warpEvents.length
      },
      // The donor's place on the region map: a section id is a byte, and the
      // hack already declares 253 of them (see previewProjectMapCreate).
      regionMapSection: donor.regionMapSection,
      layout: {
        kind: 'copy',
        from: {
          id: donorLayout.id,
          name: donorLayout.name,
          width: donorLayout.width,
          height: donorLayout.height,
          primaryTileset: donorLayout.primaryTileset,
          secondaryTileset: donorLayout.secondaryTileset,
          blockdataPath: donorLayout.blockdataPath,
          borderPath: donorLayout.borderPath
        }
      }
    })
    files.push(...created.files)
    files.push(...planGroupMembership(session.rootPath, groupName, interiorName))
    if (created.layoutIsPrivate) {
      files.push(
        ...planLayoutEntry(session.rootPath, {
          id: created.layoutId,
          directory: interiorName,
          width: created.width,
          height: created.height,
          primaryTileset: donorLayout.primaryTileset,
          secondaryTileset: donorLayout.secondaryTileset,
          copyOf: donorLayout.id
        })
      )
    }
    files.push(...planScriptInclude(session.rootPath, interiorName))
    interiorPosition = {
      group: template.interior.group,
      number: session.groups.groups[template.interior.group]?.length ?? 0
    }
  }

  // 3. The warp on the door, in the shape this file already writes them.
  const destMap = request.makeInterior ? mapIdFor(interiorName) : donor.id
  const destWarp = request.makeInterior ? 0 : template.interior.warpId
  const textual = typeof map.warpEvents[0]?.dest_warp_id === 'string'
  const warpWrite = planMapWrite(map, {
    reason: `Add a door warp to ${destMap}`,
    apply: (document) => {
      const warps = Array.isArray(document.warp_events)
        ? (document.warp_events as Record<string, unknown>[])
        : []
      warps.push({
        x: placed.door.x,
        y: placed.door.y,
        elevation: template.door.elevation,
        dest_map: destMap,
        dest_warp_id: textual ? String(destWarp) : destWarp
      })
      document.warp_events = warps
    }
  })
  const mapPath = relative(session.rootPath, warpWrite.path)
  files.push({ path: mapPath, contents: warpWrite.after, mode: 'rewrite' })
  summaries.set(mapPath, warpWrite.reason)

  const title = request.title ?? `Place ${template.name} on ${name}`
  const emit = planEmit(session.rootPath, title, files)
  const id = randomUUID()
  session.stage(id, emit)
  const animated = projectAnimatedDoors(session.rootPath)
  return {
    id,
    title,
    changedByteCount: files.reduce(
      (n, f) => n + (typeof f.contents === 'string' ? f.contents.length : f.contents.length),
      0
    ),
    canApply: true,
    blockedReason: null,
    patches: [],
    files: files.map((file) => ({
      path: file.path,
      summary:
        summaries.get(file.path) ??
        (file.mode === 'rewrite' ? `${interiorName} registered` : 'new file'),
      byteDelta: typeof file.contents === 'string' ? file.contents.length : file.contents.length
    })),
    door: placed.door,
    joined: placed.joined,
    cellsChanged: placed.edits.length,
    interior: {
      ...interiorPosition,
      name: interiorName,
      created: request.makeInterior
    },
    notes: notesFor(placed, request.makeInterior, doorAnimates(template, pair, animated))
  }
}

function nameTaken(session: ExpansionDocumentSession, directory: string): boolean {
  return (
    session.groups.positions.has(directory) ||
    resolveValue(session.symbols, mapIdFor(directory)) !== null ||
    existsSync(join(session.rootPath, 'data/maps', directory))
  )
}
