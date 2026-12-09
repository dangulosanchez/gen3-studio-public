import { projectWrites } from '../project-build/coordination'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  isDynamicWarp,
  layoutForMap,
  readMapBorder,
  readMapEvents,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  readTilesetPair,
  type MapDescriptor,
  type MapLayout
} from '@gen3/rom-maps'
import {
  emitBlockData,
  emitJson,
  listMapNames,
  planEmit,
  resolveValue,
  serializeMapJson,
  writeEmit,
  writeLegacyMap,
  type EmitFile,
  type EmitReport,
  type ExpansionMap,
  type LayoutRecord,
  type LegacyMap
} from '@gen3/expansion'
import { planMapImport, type ImportPlan } from './expansion-import'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Writing a ROM's version of a map *over* the project map that already has its
 * name.
 *
 * The importer beside this mints a name for every map it brings in, because a
 * ROM carries no map names — only region-map section ids, and an interior
 * inherits its town's. That is right for a map the project does not have and
 * wrong for one it does: importing this hack's 55 rebuilt interiors that way
 * would produce `ExampleTown_2` through `ExampleTown_20` sitting beside the
 * upstream `PetalburgCity_Gym` they are versions of.
 *
 * So this operation changes only what the ROM actually knows: **the layout's
 * size and block data, its border, and the four event arrays.** The directory,
 * the `MAP_*` constant, the `LAYOUT_*` id, the entry in `map_groups.json`, the
 * region map section and every header field stay exactly as the project has
 * them. Anything here that renamed something would be a bug, not a trade-off.
 *
 * **It is built on `planMapImport` rather than beside it.** Reading the ROM
 * map, resolving and de-duplicating tilesets, translating graphics ids,
 * movement types, hidden-item flags and sign facings are all solved there and
 * solved once; a second copy would drift. What this does is take that plan and
 * redirect it — the files that belong to a minted map are dropped, the layout
 * and map document are written at the paths the *project's* map already
 * declares, and the ledger is corrected to say that ROM `8.1` is the project's
 * own `PetalburgCity_Gym` rather than a new map.
 *
 * The sharp edge is that **a project layout can be named by many maps.**
 * `LAYOUT_POKEMON_CENTER_2F` is shared by seventeen of them, so writing a
 * 24x66 grid into it would resize every Pokémon Center in Hoenn. That is
 * detected and refused by name, and only an explicit `onSharedLayout:
 * 'overwrite'` gets past it.
 *
 * The second edge was found by building rather than by reading: **`map.json`'s
 * object events define the `LOCALID_*` constants `scripts.inc` uses.** Twenty of
 * those fifty-five maps declare ids their own scripts reference, and replacing
 * the array without carrying them across breaks the link with an error that
 * names a symbol rather than the operation that removed it. See
 * `carryLocalIds`.
 */

export interface MapUpdateRequest {
  /** The ROM map's group, as `readMapIndex` numbers them. */
  readonly group: number
  readonly number: number
  /** The project map directory to write over, such as `PetalburgCity_Gym`. */
  readonly target: string
  /**
   * What to do when other project maps name the target's layout.
   *
   * `refuse` — the default, and the only safe answer without a person in the
   * loop. `overwrite` resizes the layout knowing every map that shares it moves
   * with it.
   */
  readonly onSharedLayout?: 'refuse' | 'overwrite'
  /**
   * What to do with the `LOCALID_*` declarations the project map carries.
   *
   * `keep` — the default — moves each onto the imported object at the same
   * index, which is what keeps `scripts.inc` linking. `drop` removes them, for a
   * caller who is rewriting the scripts anyway and wants the link error rather
   * than a slot name pointing at a stranger.
   */
  readonly onLocalIds?: 'keep' | 'drop'
}

export interface MapUpdateSize {
  readonly width: number
  readonly height: number
}

export interface MapUpdatePlan {
  readonly files: readonly EmitFile[]
  /** The project map directory, unchanged by definition — echoed so a caller can log it. */
  readonly target: string
  /** `MAP_PETALBURG_CITY_GYM`, as the project already had it. */
  readonly mapId: string
  /** `LAYOUT_PETALBURG_CITY_GYM`, likewise. */
  readonly layoutId: string
  readonly sizeBefore: MapUpdateSize
  readonly sizeAfter: MapUpdateSize
  /** Other project maps naming this layout. Non-empty only under `onSharedLayout: 'overwrite'`. */
  readonly sharedLayoutWith: readonly string[]
  /** What the layout will name after this, and whether that is a change. */
  readonly tilesets: MapUpdateTilesets
  readonly warps: MapUpdateWarps
  /**
   * Script labels the project map referenced and this update drops.
   *
   * The ROM's scripts are compiled pointers with no labels to convert, so every
   * event lands with `script: "0x0"`. `scripts.inc` is deliberately not touched
   * — it is the project's own work — which leaves these labels defined and
   * unreferenced. That builds; it is also the honest record of what a person
   * still has to reattach by hand.
   */
  readonly orphanedScripts: readonly string[]
  /** Which of the project map's `LOCALID_*` declarations survived, and which did not. */
  readonly localIds: MapUpdateLocalIds
  /**
   * Header fields where the ROM disagrees with the project, reported not applied.
   *
   * A header field is a decision the project made under its own name — music,
   * weather, whether the map shows its name — and this operation is about the
   * map's contents. Listing them lets a person change the ones they meant to.
   */
  readonly headerDifferences: readonly string[]
  readonly ledger: LegacyMap
  readonly notes: readonly string[]
  /**
   * The underlying import's own notes, kept separate because some do not apply.
   *
   * Its remarks about minting a name, adding a map group entry, adding a
   * MAPSEC or writing `MAP_UNDEFINED` warps describe files this operation
   * discards. Its remarks about unnamed sprites, unnamed constants and tileset
   * animation describe content that does come across.
   */
  readonly importNotes: readonly string[]
}

export interface MapUpdateTilesets {
  readonly primary: string
  readonly secondary: string
  /** True when the layout is being repointed away from the tilesets it named. */
  readonly replaced: boolean
}

export interface MapUpdateWarps {
  readonly total: number
  /** Resolved through the migration ledger — a map an import minted. */
  readonly byLedger: number
  /** Resolved as the project's own map at the same `(group, number)`. */
  readonly byPosition: number
  /** `24.7` style keys for destinations nothing could name; written `MAP_UNDEFINED`. */
  readonly unresolved: readonly string[]
}

export class MapUpdateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MapUpdateError'
  }
}

/**
 * Plans writing a ROM map over a named project map, writing nothing.
 *
 * The ledger comes back changed rather than saved, exactly as the import does,
 * so a caller that decides against the plan has not recorded a correspondence
 * for an update that never happened.
 */
export function planMapUpdate(
  rom: RomImage,
  romPath: string,
  session: ExpansionDocumentSession,
  request: MapUpdateRequest
): MapUpdatePlan {
  const { group, number, target } = request
  const notes: string[] = []

  const projectMap = readTarget(session, target)
  const layout = layoutOf(session, projectMap)
  const shared = otherMapsUsing(session, projectMap)

  // The refusal names them because "this layout is shared" is not actionable
  // and "these seventeen Pokémon Centers would all become 24x66" is.
  if (shared.length > 0 && (request.onSharedLayout ?? 'refuse') === 'refuse') {
    throw new MapUpdateError(
      `${target} draws on ${projectMap.layout}, which ${shared.length} other ` +
        `map${shared.length === 1 ? '' : 's'} also name${shared.length === 1 ? 's' : ''}: ` +
        `${shared.join(', ')}. Writing the ROM's grid into it would resize every one of them. ` +
        `Pass onSharedLayout: 'overwrite' to do that deliberately.`
    )
  }
  if (shared.length > 0) {
    notes.push(
      `${projectMap.layout} is shared; ${shared.join(', ')} are resized with ${target} because ` +
        `onSharedLayout was 'overwrite'`
    )
  }

  // A map that borrows another's events declares none of its own, so writing
  // event arrays into it changes nothing the game reads — and adding them
  // would silently detach the sharing.
  if (projectMap.sharedEventsMap !== null) {
    throw new MapUpdateError(
      `${target} takes its events from ${projectMap.sharedEventsMap} rather than declaring its ` +
        `own, so events written here would not be the ones the game loads. Update ` +
        `${projectMap.sharedEventsMap} instead, or detach the sharing first.`
    )
  }

  const profile = EMERALD_US_MAP_PROFILE
  const descriptor = romMap(rom, profile, group, number)
  const romLayout = romLayoutOf(rom, profile, descriptor, group, number)

  const grid = readMapGrid(rom, romLayout).grid
  if (!grid) {
    throw new MapUpdateError(`The grid of ROM map ${group}.${number} could not be read`)
  }
  const border = readMapBorder(rom, romLayout, profile).grid
  if (!border)
    notes.push("This map's border could not be read from the ROM; a blank one was written")

  // The import does the ROM reading, the tileset de-duplication and every
  // number-to-name translation. Its files are then sorted into the ones this
  // operation keeps and the ones that belong to a map being minted.
  // Named after the map that will actually exist. Without this the tileset is
  // minted from the map the import invents and then discards, and the layout is
  // left pointing at a symbol nothing defines — six of them across a 59-map
  // batch, surfacing only as undefined references at link time.
  const imported = planMapImport(rom, romPath, session, group, number, { tilesetBase: target })
  const document = importedMapDocument(imported, target)

  const tilesets = chooseTilesets(rom, profile, romLayout, layout, imported, session, notes)

  // Corrected before the warps are resolved, not after. The import has just
  // minted a name for this very map, and a map's warps overwhelmingly lead back
  // into itself — twenty-four of Petalburg Gym's thirty do. Resolving against
  // the import's own ledger sent every one of them to a suffixed map constant, a map
  // that does not exist and was never going to.
  const ledger = correctedLedger(
    imported.ledger,
    group,
    number,
    descriptor.header.layoutId,
    projectMap,
    layout,
    tilesets,
    notes
  )

  const warps = resolveWarps(rom, session, ledger, descriptor, target, group, number, notes)
  applyWarpDestinations(document, warps.destinations)

  const merged = mergedDocument(projectMap, document)
  const localIds = carryLocalIds(projectMap, merged, request.onLocalIds ?? 'keep')
  if (localIds.dropped.length > 0) {
    notes.push(
      `${localIds.dropped.join(', ')} had no object to land on; data/maps/${target}/scripts.inc ` +
        `references them, so the project will not link until those scripts are dealt with`
    )
  }
  if (localIds.kept.length > 0) {
    notes.push(
      `${localIds.kept.join(', ')} kept their object index so scripts.inc still links; the ` +
        `scripts that use them now address whoever the ROM put at that index`
    )
  }

  const files: EmitFile[] = [
    {
      path: layout.blockdataPath,
      contents: emitBlockData(grid.cells),
      mode: 'rewrite'
    },
    {
      path: layout.borderPath,
      // A 2x2 of metatile zero is what a border with nothing in it is, and it
      // keeps `border.bin` agreeing with the size declared below.
      contents: emitBlockData(border ? border.cells : new Uint16Array(4)),
      mode: 'rewrite'
    },
    layoutIndexFile(session, layout, grid.width, grid.height, border, tilesets),
    {
      path: `data/maps/${target}/map.json`,
      contents: serializeMapJson(merged),
      mode: 'rewrite'
    },
    ...tilesets.files
  ]

  return {
    files,
    target,
    mapId: projectMap.id,
    layoutId: layout.id,
    sizeBefore: { width: layout.width, height: layout.height },
    sizeAfter: { width: grid.width, height: grid.height },
    sharedLayoutWith: shared,
    tilesets: {
      primary: tilesets.primary,
      secondary: tilesets.secondary,
      replaced: tilesets.replaced
    },
    warps: {
      total: warps.destinations.length,
      byLedger: warps.byLedger,
      byPosition: warps.byPosition,
      unresolved: warps.unresolved
    },
    orphanedScripts: orphanedScripts(projectMap),
    localIds,
    headerDifferences: headerDifferences(session, projectMap, descriptor),
    ledger,
    notes: [...new Set(notes)],
    importNotes: imported.notes
  }
}

/**
 * Writes a planned update, and records what it minted.
 *
 * The ledger write is not bookkeeping — it carries state a batch depends on.
 * Each plan re-reads it, and a tileset already recorded is reused by symbol
 * rather than minted and written again. Take the write away and every map in a
 * batch mints the same name afresh, the second one finds the symbol taken,
 * emits no files, and the build fails at link time on a `gTileset_*` nothing
 * defines. I removed it once on the theory that an update mints no name; the
 * scratch build failed on `gTileset_ExampleTown_2Secondary` and put it back.
 *
 * What the ledger genuinely lacks is a note of *which project* it describes.
 * It lives beside the ROM, so two projects importing from one image share it —
 * which is how a batch against a scratch copy grew it from 36 entries to 106
 * and left the real project's next run skipping tilesets it still needed. That
 * is guarded in `legacy-map.ts` now rather than here.
 */
export function commitMapUpdate(
  romPath: string,
  session: ExpansionDocumentSession,
  plan: MapUpdatePlan,
  options: { readonly overwrite?: boolean } = {}
): EmitReport {
  return projectWrites.writeSync(session.rootPath, 'commitMapUpdate', () => {
    // Captured before the write, because `planEmit` reads what each destination
    // holds — which for an update is the project's own content, not emptiness.
    // That is what makes this undoable at all: nearly every file here already
    // exists and is being replaced.
    const undoable = planEmit(session.rootPath, `Update ${plan.target} from the ROM`, plan.files)

    const report = writeEmit(session.rootPath, plan.files, options)
    writeLegacyMap(romPath, plan.ledger, session.rootPath)

    session.record(undoable)
    session.invalidate()
    return report
  })
}

function readTarget(session: ExpansionDocumentSession, target: string): ExpansionMap {
  if (!session.groups.positions.has(target)) {
    throw new MapUpdateError(
      `${target} is not listed in data/maps/map_groups.json, so it is not a map this project ` +
        `builds. Import creates a new map; this operation only writes over one that exists.`
    )
  }

  try {
    return session.map(target)
  } catch (cause) {
    throw new MapUpdateError(`${target} could not be read: ${(cause as Error).message}`)
  }
}

function layoutOf(session: ExpansionDocumentSession, map: ExpansionMap): LayoutRecord {
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) {
    throw new MapUpdateError(
      `${map.name} names layout ${map.layout || '(nothing)'}, which data/layouts/layouts.json ` +
        `does not declare, so there is nothing to write the ROM's grid into`
    )
  }
  if (layout.blockdataPath === '' || layout.borderPath === '') {
    throw new MapUpdateError(
      `${layout.id} declares no ${layout.blockdataPath === '' ? 'blockdata_filepath' : 'border_filepath'}, ` +
        `so this update has no file to write`
    )
  }
  return layout
}

/**
 * Every other map that would move if this layout were resized.
 *
 * Read through the session for maps `map_groups.json` lists, because those are
 * cached and a batch of updates asks this question once per map. Directories
 * with no group entry are read straight off disk: they build nothing, but a
 * layout they name is still a layout somebody is keeping, and reporting them
 * costs one read each on a set that is normally tiny.
 */
function otherMapsUsing(session: ExpansionDocumentSession, map: ExpansionMap): string[] {
  const users: string[] = []

  for (const name of session.groups.positions.keys()) {
    if (name === map.name) continue
    try {
      if (session.map(name).layout === map.layout) users.push(name)
    } catch {
      // A listed map with no readable map.json is a project problem reported
      // where the map is opened, not a reason to abandon this check.
    }
  }

  for (const name of listMapNames(session.rootPath)) {
    if (name === map.name || session.groups.positions.has(name)) continue
    try {
      const raw = JSON.parse(
        readFileSync(join(session.rootPath, 'data/maps', name, 'map.json'), 'utf8')
      ) as { layout?: unknown }
      if (raw.layout === map.layout) users.push(name)
    } catch {
      continue
    }
  }

  return users
}

function romMap(
  rom: RomImage,
  profile: typeof EMERALD_US_MAP_PROFILE,
  group: number,
  number: number
): MapDescriptor {
  const descriptor = readMapIndex(rom, profile).maps.find(
    (candidate) => candidate.key.group === group && candidate.key.number === number
  )
  if (!descriptor) throw new MapUpdateError(`The ROM has no map at ${group}.${number}`)
  return descriptor
}

function romLayoutOf(
  rom: RomImage,
  profile: typeof EMERALD_US_MAP_PROFILE,
  descriptor: MapDescriptor,
  group: number,
  number: number
): MapLayout {
  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  if (!layout) {
    throw new MapUpdateError(
      `ROM map ${group}.${number} names layout ${descriptor.header.layoutId}, which the ROM does not have`
    )
  }
  return layout
}

/** The `map.json` the import produced, as a mutable document. */
function importedMapDocument(plan: ImportPlan, target: string): Record<string, unknown> {
  const file = plan.files.find((candidate) => candidate.path.endsWith('/map.json'))
  if (!file || typeof file.contents !== 'string') {
    throw new MapUpdateError(
      `The import of the ROM map produced no map.json to write over ${target}`
    )
  }
  return JSON.parse(file.contents) as Record<string, unknown>
}

/**
 * The project's map document with only its four event arrays replaced.
 *
 * Built from the parsed document rather than from the typed view, so fields no
 * reader models — `region`, `floor_number`, the clone-object trio, whatever
 * expansion adds next — survive, and so does the key order Porymap wrote, which
 * is what keeps the diff readable.
 */
function mergedDocument(
  map: ExpansionMap,
  imported: Record<string, unknown>
): Record<string, unknown> {
  const document = JSON.parse(JSON.stringify(map.raw)) as Record<string, unknown>

  for (const key of ['object_events', 'warp_events', 'coord_events', 'bg_events'] as const) {
    document[key] = imported[key] ?? []
  }

  return document
}

export interface MapUpdateLocalIds {
  /** `LOCALID_PETALBURG_GYM_NORMAN` declarations carried onto the imported objects. */
  readonly kept: readonly string[]
  /** Declarations with no imported object to sit on; `scripts.inc` will not link. */
  readonly dropped: readonly string[]
}

/**
 * The `LOCALID_*` declarations, carried across or reported as lost.
 *
 * Found by building. `mapjson` emits `#define LOCALID_PETALBURG_GYM_NORMAN 1`
 * for every object event that declares a `local_id`, and the map's own
 * `scripts.inc` — which this operation must not touch — references them. Replace
 * the object array without them and the link fails on three undefined symbols
 * per map, for twenty of the fifty-five maps this operation is for.
 *
 * A `local_id` is a name the project gave to a *slot*, not a claim about who
 * stands in it, so carrying it to the object at the same index is preserving a
 * declaration rather than inventing one — and it is the only thing that keeps
 * the project linking while scripts remain unsolved. It is reported either way:
 * the scripts that use these ids will now address whichever person the ROM put
 * at that index.
 */
function carryLocalIds(
  map: ExpansionMap,
  document: Record<string, unknown>,
  mode: 'keep' | 'drop'
): MapUpdateLocalIds {
  const kept: string[] = []
  const dropped: string[] = []

  const objects = document.object_events
  const imported = Array.isArray(objects) ? objects : []

  map.objectEvents.forEach((original, index) => {
    const id = original.local_id
    if (typeof id !== 'string' || id === '') return

    const landing = imported[index] as Record<string, unknown> | undefined
    if (mode === 'drop' || !landing) {
      dropped.push(id)
      return
    }

    // Rebuilt rather than assigned, so `local_id` stays the first key the way
    // the project's own object events are written.
    imported[index] = { local_id: id, ...landing }
    kept.push(id)
  })

  return { kept, dropped }
}

/**
 * The layout's entry in `layouts.json`, resized in place.
 *
 * Re-read from disk and mutated rather than rebuilt, for the same reason the
 * map document is: the entry may carry fields this tool does not model, and
 * `layouts.json` holds every other layout in the project. Only the fields the
 * ROM actually determines are touched.
 */
function layoutIndexFile(
  session: ExpansionDocumentSession,
  layout: LayoutRecord,
  width: number,
  height: number,
  border: { readonly width: number; readonly height: number } | null,
  tilesets: TilesetChoice
): EmitFile {
  const path = 'data/layouts/layouts.json'
  const index = JSON.parse(readFileSync(join(session.rootPath, path), 'utf8')) as Record<
    string,
    unknown
  >

  const declared = index.layouts
  if (!Array.isArray(declared)) throw new MapUpdateError(`${path} has no layouts array`)

  const entry = declared.find(
    (candidate) =>
      typeof candidate === 'object' &&
      candidate !== null &&
      (candidate as Record<string, unknown>).id === layout.id
  ) as Record<string, unknown> | undefined

  if (!entry) {
    throw new MapUpdateError(
      `${layout.id} is named by ${layout.name} but has no entry in ${path}, so there is nothing to resize`
    )
  }

  entry.width = width
  entry.height = height
  if (border) {
    entry.border_width = border.width
    entry.border_height = border.height
  }
  entry.primary_tileset = tilesets.primary
  entry.secondary_tileset = tilesets.secondary

  return { path, contents: emitJson(index), mode: 'rewrite' }
}

interface TilesetChoice {
  readonly primary: string
  readonly secondary: string
  /** True when the layout is repointed at tilesets the import brought in. */
  readonly replaced: boolean
  /** Tileset assets and declarations to write; empty when the project's own are kept. */
  readonly files: readonly EmitFile[]
  /** ROM tileset address to the symbol that will draw it, for the ledger. */
  readonly byAddress: ReadonlyMap<string, string>
}

/**
 * Which tilesets draw the imported grid: the project's, or the ROM's.
 *
 * A metatile id only means something against a tileset, so the grid has to be
 * drawn with the tables it was authored against. When the ROM's metatile tables
 * match the ones the project's layout already names, those tables *are* the
 * ones it was authored against and nothing needs importing — which is the
 * common case here, because a hack that rebuilt an interior usually rebuilt it
 * out of stock `gTileset_Building` blocks. Keeping them avoids minting a
 * `gTileset_ExampleTown_7` beside a perfectly good `gTileset_Building`, which is
 * the same naming mess this whole operation exists to avoid.
 *
 * Decided for the pair together rather than per role. The ROM's grid was
 * authored against both tilesets at once, and the primary's metatile count is
 * what makes an id land in the secondary — so accepting one side's tables while
 * replacing the other's is a state neither side ever had.
 */
function chooseTilesets(
  rom: RomImage,
  profile: typeof EMERALD_US_MAP_PROFILE,
  romLayout: MapLayout,
  layout: LayoutRecord,
  imported: ImportPlan,
  session: ExpansionDocumentSession,
  notes: string[]
): TilesetChoice {
  const pair = readTilesetPair(rom, romLayout, profile)
  const byAddress = new Map<string, string>()

  const roles = [
    { role: 'primary' as const, graphics: pair.primary, symbol: layout.primaryTileset },
    { role: 'secondary' as const, graphics: pair.secondary, symbol: layout.secondaryTileset }
  ]

  const matches = roles.every(({ graphics, symbol }) => {
    if (!graphics) return false
    return sameMetatiles(rom, graphics, session, symbol)
  })

  if (matches) {
    for (const { graphics, symbol } of roles) {
      if (graphics) byAddress.set(`0x${graphics.tileset.address.toString(16)}`, symbol)
    }
    return {
      primary: layout.primaryTileset,
      secondary: layout.secondaryTileset,
      replaced: false,
      files: [],
      byAddress
    }
  }

  // The tables differ, so the hack edited a tileset — or the layout was drawn
  // with a different one than the project's map names. Either way the imported
  // tables are the only ones the grid's ids are true against.
  const importedNames = roles.map(({ graphics }) =>
    graphics ? (imported.ledger.tilesets[`0x${graphics.tileset.address.toString(16)}`] ?? '') : ''
  )

  // The import names a tileset after the map directory it minted, and this
  // operation throws that directory away — which puts the name back in the pool
  // for the next map whose region-map section is the same town. Two ROM
  // tilesets then claim one symbol, the import's own collision check waves it
  // through because the ledger says the name is already ours, and the write
  // fails on nineteen files that are already there. Caught here, before
  // anything is planned, because an EmitCollisionError about `.pal` files says
  // nothing about the cause.
  for (const [index, { role, graphics }] of roles.entries()) {
    const symbol = importedNames[index]
    if (!graphics || symbol === '') continue
    const address = `0x${graphics.tileset.address.toString(16)}`
    const heldBy = Object.entries(imported.ledger.tilesets).find(
      ([key, held]) => held === symbol && key !== address
    )
    if (!heldBy) continue
    throw new MapUpdateError(
      `${symbol} is already this project's name for the ROM tileset at ${heldBy[0]}, and this ` +
        `map's ${role} tileset at ${address} is a different one. Importing it under that name ` +
        `would overwrite the first. The import mints tileset names from the map name it would ` +
        `have created, which an update discards; give this map's tileset a name of its own first.`
    )
  }

  for (const [index, { graphics }] of roles.entries()) {
    if (graphics && importedNames[index] !== '') {
      byAddress.set(`0x${graphics.tileset.address.toString(16)}`, importedNames[index])
    }
  }

  notes.push(
    `The ROM's metatiles differ from ${layout.primaryTileset || '(none)'} / ` +
      `${layout.secondaryTileset || '(none)'}, so ${layout.id} is repointed at ` +
      `${importedNames[0] || '(none)'} / ${importedNames[1] || '(none)'}, imported from the ROM`
  )

  return {
    primary: importedNames[0] || layout.primaryTileset,
    secondary: importedNames[1] || layout.secondaryTileset,
    replaced: true,
    // Everything the import wrote for tilesets: the four asset kinds under
    // `data/tilesets/`, and the three headers that make them a symbol a layout
    // can name. Nothing else it planned belongs to an update.
    files: imported.files.filter(
      (file) => file.path.startsWith('data/tilesets/') || file.path.startsWith('src/data/tilesets/')
    ),
    byAddress
  }
}

/**
 * Whether a ROM tileset's metatile tables are the project tileset's.
 *
 * Compared as a prefix, because a project tileset may declare more metatiles
 * than the ROM's does and the ids the ROM's grid uses still mean the same
 * blocks. More metatiles in the ROM than in the project is a mismatch: those
 * ids would draw nothing.
 */
function sameMetatiles(
  rom: RomImage,
  graphics: {
    readonly tileset: { readonly metatiles: number; readonly metatileAttributes: number }
    readonly metatileCount: number
  },
  session: ExpansionDocumentSession,
  symbol: string
): boolean {
  const project = session.tileset(symbol)
  if (!project) return false
  if (graphics.metatileCount > project.metatileCount) return false

  const metatiles = readAt(rom, graphics.tileset.metatiles, graphics.metatileCount * 16)
  const attributes = readAt(rom, graphics.tileset.metatileAttributes, graphics.metatileCount * 2)
  if (!metatiles || !attributes) return false

  return startsWith(project.metatiles, metatiles) && startsWith(project.attributes, attributes)
}

function startsWith(haystack: Uint8Array, prefix: Uint8Array): boolean {
  if (haystack.length < prefix.length) return false
  for (let index = 0; index < prefix.length; index += 1) {
    if (haystack[index] !== prefix[index]) return false
  }
  return true
}

/** Bytes at a GBA pointer, or null when it does not land inside this ROM. */
function readAt(rom: RomImage, pointer: number, length: number): Uint8Array | null {
  const offset = new GbaAddressSpace(rom.size).tryToOffset(pointer)
  if (offset === null || offset + length > rom.size) return null
  return rom.readBytes(offset, length)
}

interface WarpResolution {
  /** One per warp, in the ROM's order; null means nothing could name it. */
  readonly destinations: readonly (string | null)[]
  readonly byLedger: number
  readonly byPosition: number
  readonly unresolved: readonly string[]
}

/**
 * Where each warp goes, in names this project actually has.
 *
 * The import can only resolve a destination the ledger names, which on a
 * project holding all of Hoenn from upstream means nearly every door comes back
 * `MAP_UNDEFINED` — the one thing an update must not do, because the door being
 * broken is usually why the map is being updated at all.
 *
 * Two routes, in order. The ledger first: it records what an import actually
 * minted, including the `_2` a collision forced. Then position — a binary hack
 * is built on retail Emerald and this project on the same map list, so the
 * ROM's `(group, number)` addresses the same map as
 * `map_groups.json`'s `group_order[group][number]`.
 *
 * **Position is only trusted when this update's own pair corroborates it.** The
 * caller is asserting that ROM `(group, number)` is the project's `target`; if
 * the project puts `target` somewhere else, that assumption is already false
 * here and there is no reason to believe it about anywhere else.
 */
function resolveWarps(
  rom: RomImage,
  session: ExpansionDocumentSession,
  ledger: LegacyMap,
  descriptor: MapDescriptor,
  target: string,
  group: number,
  number: number,
  notes: string[]
): WarpResolution {
  const position = session.groups.positions.get(target)
  const aligned = position?.group === group && position.number === number
  if (!aligned) {
    notes.push(
      `The project puts ${target} at ${position?.group ?? '?'}.${position?.number ?? '?'}, not at ` +
        `${group}.${number}, so warp destinations were resolved only through the migration ledger`
    )
  }

  const destinations: (string | null)[] = []
  const unresolved = new Set<string>()
  let byLedger = 0
  let byPosition = 0

  for (const warp of readMapEvents(rom, descriptor.header).warps) {
    if (isDynamicWarp(warp)) {
      destinations.push('MAP_DYNAMIC')
      continue
    }

    const key = `${warp.destination.group}.${warp.destination.number}`
    const known = ledger.maps[key]
    if (known) {
      byLedger += 1
      destinations.push(known.id)
      continue
    }

    const found = aligned
      ? projectMapAt(session, warp.destination.group, warp.destination.number)
      : null
    if (found) {
      byPosition += 1
      destinations.push(found)
      continue
    }

    unresolved.add(key)
    destinations.push(null)
  }

  if (unresolved.size > 0) {
    notes.push(
      `${unresolved.size} warp destination${unresolved.size === 1 ? '' : 's'} ` +
        `(${[...unresolved].join(', ')}) name no map this project has and were written as ` +
        `MAP_UNDEFINED`
    )
  }

  return { destinations, byLedger, byPosition, unresolved: [...unresolved] }
}

/** `MAP_PETALBURG_CITY_GYM` for the map the project lists at `(group, number)`. */
function projectMapAt(
  session: ExpansionDocumentSession,
  group: number,
  number: number
): string | null {
  const directory = session.groups.groups[group]?.[number]
  if (directory === undefined) return null
  try {
    return session.map(directory).id
  } catch {
    return null
  }
}

/**
 * Puts the resolved destinations into the imported document's warps.
 *
 * By index rather than by rewriting the array, because everything else about a
 * warp — its position, its elevation, which warp on the far map it arrives at —
 * came from the ROM through the import and was never in doubt. Only the name of
 * the far map is this function's business.
 */
function applyWarpDestinations(
  document: Record<string, unknown>,
  destinations: readonly (string | null)[]
): void {
  const warps = document.warp_events
  if (!Array.isArray(warps)) return

  destinations.forEach((destination, index) => {
    const warp = warps[index] as Record<string, unknown> | undefined
    if (!warp) return
    warp.dest_map = destination ?? 'MAP_UNDEFINED'
  })
}

/**
 * The ledger, saying this ROM map is the project's existing map.
 *
 * The import minted a name and recorded it; that name is discarded along with
 * the files it belonged to, so the entry has to be corrected or the next
 * operation to read the ledger will resolve warps into this map to a directory
 * that does not exist.
 */
function correctedLedger(
  ledger: LegacyMap,
  group: number,
  number: number,
  romLayoutId: number,
  map: ExpansionMap,
  layout: LayoutRecord,
  tilesets: TilesetChoice,
  notes: string[]
): LegacyMap {
  const key = `${group}.${number}`
  const previous = ledger.maps[key]
  if (previous && previous.directory !== map.name) {
    notes.push(
      `ROM map ${key} was previously imported as ${previous.directory}; the ledger now names ` +
        `${map.name}, and ${previous.directory} is left on disk for you to remove`
    )
  }

  const layoutKey = String(romLayoutId)
  const layouts = { ...ledger.layouts }
  const heldBy = layouts[layoutKey]
  if (heldBy === undefined) {
    layouts[layoutKey] = layoutDirectoryOf(layout)
  } else if (heldBy !== layoutDirectoryOf(layout)) {
    // Left alone deliberately. That entry records where an earlier import put
    // this ROM layout's grid, and repointing it would make that import's own
    // files unfindable.
    notes.push(
      `The ledger already maps ROM layout ${layoutKey} to ${heldBy}; it was left there, and ` +
        `${layout.id} was written from the ROM regardless`
    )
  }

  return {
    ...ledger,
    maps: {
      ...ledger.maps,
      [key]: { id: map.id, directory: map.name, layoutId: layout.id }
    },
    layouts,
    tilesets: { ...ledger.tilesets, ...Object.fromEntries(tilesets.byAddress) }
  }
}

/** `data/layouts/PetalburgCity_Gym/map.bin` → `PetalburgCity_Gym`. */
function layoutDirectoryOf(layout: LayoutRecord): string {
  const parts = layout.blockdataPath.split('/')
  return parts.length >= 2 ? parts[parts.length - 2] : layout.id
}

/** Script labels the project map referenced, before its events were replaced. */
function orphanedScripts(map: ExpansionMap): string[] {
  const labels = new Set<string>()

  for (const event of [...map.objectEvents, ...map.coordEvents, ...map.bgEvents]) {
    const script = event.script
    if (typeof script !== 'string') continue
    if (script === '' || script === '0x0' || script === 'NULL' || script === '0') continue
    labels.add(script)
  }

  return [...labels].sort()
}

/**
 * Header fields where the ROM and the project disagree.
 *
 * Resolved through the project's own registry, so the comparison is between two
 * numbers rather than between a number and a name that might mean anything. A
 * project constant the registry cannot resolve is skipped rather than reported
 * as a difference — that is a fact about the registry, not about the map.
 */
function headerDifferences(
  session: ExpansionDocumentSession,
  map: ExpansionMap,
  descriptor: MapDescriptor
): string[] {
  const header = descriptor.header
  const differences: string[] = []

  const numeric = [
    { field: 'music', theirs: map.music, romValue: header.music },
    { field: 'weather', theirs: map.weather, romValue: header.weather },
    { field: 'map_type', theirs: map.mapType, romValue: header.mapType },
    { field: 'battle_scene', theirs: map.battleScene, romValue: header.battleType }
  ]

  for (const { field, theirs, romValue } of numeric) {
    const held = resolveValue(session.symbols, theirs)
    if (held === null || held === romValue) continue
    differences.push(`${field}: project has ${theirs} (${held}), the ROM has ${romValue}`)
  }

  const flags = [
    { field: 'requires_flash', theirs: map.requiresFlash, romValue: header.cave !== 0 },
    { field: 'allow_cycling', theirs: map.allowCycling, romValue: header.allowCycling === true },
    { field: 'allow_escaping', theirs: map.allowEscaping, romValue: header.allowEscaping === true },
    { field: 'allow_running', theirs: map.allowRunning, romValue: header.allowRunning === true },
    { field: 'show_map_name', theirs: map.showMapName, romValue: header.showMapName === true }
  ]

  for (const { field, theirs, romValue } of flags) {
    if (theirs === romValue) continue
    differences.push(`${field}: project has ${String(theirs)}, the ROM has ${String(romValue)}`)
  }

  return differences
}
