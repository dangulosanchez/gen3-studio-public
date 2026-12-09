import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emitBlockData, emitJson, type EmitFile } from './emit'
import { PATHS } from './format-profile'

/**
 * Making a map that never existed anywhere.
 *
 * Unlike an import there is no ROM to be faithful to, so the hard part is not
 * translation — it is that **a map is six registrations and only one of them is
 * the map file**. Miss any of the other five and the result is a directory that
 * builds nothing and appears nowhere, which looks exactly like the tool having
 * silently failed.
 *
 * The list, and what each one's absence gives you:
 *
 * | Missing | Symptom |
 * | --- | --- |
 * | `map_groups.json` | builds nothing, appears nowhere |
 * | `layouts.json` | `LAYOUT_*` undefined |
 * | `region_map_sections.json`, for a new section | `MAPSEC_*` undefined |
 * | an empty `scripts.inc` | `<Map>_MapScripts` undefined |
 * | a line in `data/event_scripts.s` | `<Map>_MapScripts` undefined *again* |
 *
 * That last one is the one that costs an afternoon, and it is shared with the
 * import for exactly that reason — see `planScriptInclude`.
 */

export class MapCreateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MapCreateError'
  }
}

export interface NewMapLayout {
  /** `Share` points at an existing layout; the other two make one. */
  readonly kind: 'share' | 'copy' | 'blank'
  /** The layout being shared, copied, or borrowed from for tilesets and border. */
  readonly from: {
    readonly id: string
    readonly name: string
    readonly width: number
    readonly height: number
    readonly primaryTileset: string
    readonly secondaryTileset: string
    readonly blockdataPath: string
    readonly borderPath: string
  }
  /** For `blank`, the size to make. Ignored otherwise. */
  readonly width?: number
  readonly height?: number
  /**
   * What a blank map is filled with. Left out, it is the source layout's most
   * common cell — see `mostCommonCell`.
   */
  readonly fillMetatileId?: number
}

/**
 * The header a new map takes from the map it is based on.
 *
 * A new map is nearly always another one of something — a house beside the
 * houses, a route after a route — so its weather, type and rules are the
 * donor's, as they are when a ROM map is added. Left out, the map gets the
 * neutral defaults below, which suit a route and nothing else.
 */
export interface NewMapHeader {
  /** `REGION_HOENN`, where the donor states one; omitted when it does not. */
  readonly region: string | null
  readonly requiresFlash: boolean
  readonly weather: string
  readonly mapType: string
  readonly allowCycling: boolean
  readonly allowEscaping: boolean
  readonly allowRunning: boolean
  readonly showMapName: boolean
  readonly battleScene: string
}

/**
 * The one warp a new map is given: the way back out to the map whose warp now
 * leads in. Its position is the arrival tile, in the new map's coordinates.
 */
export interface NewMapExit {
  readonly x: number
  readonly y: number
  readonly elevation: number
  /** `MAP_LITTLEROOT_TOWN` — the map the player came from. */
  readonly destMap: string
  /** Which of that map's warps the player steps back out of. */
  readonly destWarpId: number
}

export interface NewMap {
  /** `SunsetHarbour` — the directory, and the stem of every name it mints. */
  readonly directory: string
  /** The `gMapGroup_*` array it joins. */
  readonly groupName: string
  readonly layout: NewMapLayout
  /**
   * `MUS_ROUTE101`. Never empty: `mapjson` refuses an empty field rather than
   * defaulting it, so every map states its song even when the song is silence.
   */
  readonly music: string
  /** `MAPSEC_ROUTE101`, existing or new. */
  readonly regionMapSection: string
  readonly header?: NewMapHeader
  /** A warp back out, when an existing warp is being sent here. */
  readonly exit?: NewMapExit
}

export interface MapCreatePlan {
  readonly files: readonly EmitFile[]
  readonly id: string
  readonly layoutId: string
  /** False when the map shares an existing layout rather than getting its own. */
  readonly layoutIsPrivate: boolean
  readonly width: number
  readonly height: number
  readonly notes: readonly string[]
  /**
   * Where the exit landed, after being kept inside the map. A donor's doorway
   * can fall outside a smaller blank grid, and the size the author asked for
   * matters more than the tile the donor happened to use, so it is clamped.
   */
  readonly exit: { readonly x: number; readonly y: number } | null
  /** True when the player would arrive on a tile they cannot stand on. */
  readonly exitIsBlocked: boolean
}

/** `SunsetHarbour` → `MAP_SUNSET_HARBOUR`. */
export function mapIdFor(directory: string): string {
  return `MAP_${screaming(directory)}`
}

export function layoutIdFor(directory: string): string {
  return `LAYOUT_${screaming(directory)}`
}

function screaming(directory: string): string {
  return directory
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toUpperCase()
}

/**
 * Everything a new map needs, as files, writing none of them.
 *
 * Refuses rather than adapting when a name is taken. A create is an act of
 * authoring — the person typed the name — so silently making `SunsetHarbour_2`
 * would be answering a question they did not ask. That is the opposite of the
 * import, where a collision is discovered rather than chosen and a minted
 * alternative is the only way to proceed.
 */
export function planMapCreate(rootPath: string, request: NewMap): MapCreatePlan {
  // Checked here rather than trusted from the caller, because the symptom of
  // getting it wrong is a build that fails on this one map after compiling
  // everything else — `mapjson` refuses an empty field and says which.
  for (const [field, value] of [
    ['music', request.music],
    ['region_map_section', request.regionMapSection],
    ['group', request.groupName]
  ] as const) {
    if (value.trim() === '') throw new MapCreateError(`A new map needs a ${field}`)
  }

  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(request.directory)) {
    throw new MapCreateError(
      `"${request.directory}" cannot be a map directory; use letters, digits and underscores, starting with a letter`
    )
  }

  const files: EmitFile[] = []
  const notes: string[] = []
  const id = mapIdFor(request.directory)
  const shared = request.layout.kind === 'share'
  const layoutId = shared ? request.layout.from.id : layoutIdFor(request.directory)

  const width = shared
    ? request.layout.from.width
    : ((request.layout.kind === 'blank' ? request.layout.width : request.layout.from.width) ?? 0)
  const height = shared
    ? request.layout.from.height
    : ((request.layout.kind === 'blank' ? request.layout.height : request.layout.from.height) ?? 0)

  if (width < 1 || height < 1) {
    throw new MapCreateError(`${width}x${height} is not a size a map can have`)
  }

  // --- what the grid holds ---------------------------------------------------
  // Decided before the map file, because the exit's tile is read from it.
  const source = request.layout
  const donorCells = (): Uint16Array =>
    readCells(join(rootPath, source.from.blockdataPath), source.from.width * source.from.height)
  let cells: Uint16Array
  if (shared) {
    cells = donorCells()
  } else if (source.kind === 'copy') {
    const existing = donorCells()
    cells = new Uint16Array(width * height)
    // Copied by coordinate, not by index, for the same reason a resize is:
    // the source may be a different width, and a straight copy would shear it.
    for (let y = 0; y < Math.min(height, source.from.height); y += 1) {
      for (let x = 0; x < Math.min(width, source.from.width); x += 1) {
        cells[y * width + x] = existing[y * source.from.width + x] ?? 0
      }
    }
  } else {
    cells = new Uint16Array(width * height)
    cells.fill(
      source.fillMetatileId === undefined
        ? mostCommonCell(donorCells())
        : source.fillMetatileId & 0x03ff
    )
  }

  let exit: { x: number; y: number } | null = null
  const warpEvents: Record<string, unknown>[] = []
  if (request.exit) {
    exit = {
      x: Math.max(0, Math.min(request.exit.x, width - 1)),
      y: Math.max(0, Math.min(request.exit.y, height - 1))
    }
    // `dest_warp_id` as a string, which is how porymap writes it and how
    // every warp in the project already reads.
    warpEvents.push({
      x: exit.x,
      y: exit.y,
      elevation: request.exit.elevation,
      dest_map: request.exit.destMap,
      dest_warp_id: String(request.exit.destWarpId)
    })
  }
  // Collision is the cell's bits 10-11; anything but 0 stops the player.
  const exitIsBlocked = exit !== null && (((cells[exit.y * width + exit.x] ?? 0) >> 10) & 3) !== 0

  // --- the map itself -------------------------------------------------------
  // Keys in porymap's order, `region` only where the donor states one, so the
  // file reads like its neighbours and porymap rewriting it changes nothing.
  const header = request.header
  files.push({
    path: `${PATHS.mapDirectory}/${request.directory}/map.json`,
    contents: emitJson({
      id,
      name: request.directory,
      layout: layoutId,
      music: request.music,
      ...(header?.region ? { region: header.region } : {}),
      region_map_section: request.regionMapSection,
      requires_flash: header?.requiresFlash ?? false,
      weather: header?.weather ?? 'WEATHER_NONE',
      map_type: header?.mapType ?? 'MAP_TYPE_ROUTE',
      allow_cycling: header?.allowCycling ?? true,
      allow_escaping: header?.allowEscaping ?? false,
      allow_running: header?.allowRunning ?? true,
      show_map_name: header?.showMapName ?? true,
      battle_scene: header?.battleScene ?? 'MAP_BATTLE_SCENE_NORMAL',
      connections: [],
      object_events: [],
      warp_events: warpEvents,
      coord_events: [],
      bg_events: []
    })
  })

  // Every map header points at a scripts symbol, so a map with no scripts still
  // needs the table. An empty one is the honest content.
  files.push({
    path: `${PATHS.mapDirectory}/${request.directory}/scripts.inc`,
    contents: `${request.directory}_MapScripts::\n\t.byte 0\n`
  })

  // --- its layout -----------------------------------------------------------
  if (!shared) {
    files.push({
      path: `data/layouts/${request.directory}/map.bin`,
      contents: emitBlockData(cells)
    })
    // The border is borrowed whole. It is 2x2 and about what the edge of the
    // world looks like, which is a property of the tilesets rather than of this
    // map — so copying the source's is right, and generating a blank one would
    // give a new map a black frame nobody asked for.
    files.push({
      path: `data/layouts/${request.directory}/border.bin`,
      contents: new Uint8Array(readFileSync(join(rootPath, source.from.borderPath)))
    })
  } else {
    notes.push(
      `Shares ${request.layout.from.id}; painting this map changes every map on that layout`
    )
  }

  return {
    files,
    id,
    layoutId,
    layoutIsPrivate: !shared,
    width,
    height,
    notes,
    exit,
    exitIsBlocked
  }
}

/** A layout's `map.bin` as cells, short files read as zero past their end. */
function readCells(path: string, count: number): Uint16Array {
  const bytes = new Uint8Array(readFileSync(path))
  const cells = new Uint16Array(count)
  for (let index = 0; index < count && index * 2 + 1 < bytes.length; index += 1) {
    cells[index] = bytes[index * 2] | (bytes[index * 2 + 1] << 8)
  }
  return cells
}

/**
 * What an empty map is made of: the source layout's most common cell.
 *
 * The same answer the ROM backend gives, for the same reason. Metatile 0 is
 * the obvious fill and the wrong one — in Emerald's primary tilesets it is
 * void, so a "blank" map would be a black rectangle nobody can stand on. The
 * most common cell is whatever the donor is mostly made of, grass for a route
 * and floorboards for a house, with its collision and elevation carried along.
 */
function mostCommonCell(cells: Uint16Array): number {
  const counts = new Map<number, number>()
  for (const cell of cells) counts.set(cell, (counts.get(cell) ?? 0) + 1)
  let best = cells[0] ?? 0
  let seen = -1
  for (const [cell, count] of counts) {
    if (count > seen) {
      best = cell
      seen = count
    }
  }
  return best
}

/* --------------------------------------------------- the five registrations */

/**
 * The line in `event_scripts.s` that assembles a map's scripts.
 *
 * Shared by creating a map and importing one, because the knowledge in it cost
 * two builds to find and is invisible in the result. The file **ends with a
 * long `.if IS_FRLG` block**, so a line appended after the final `.include`
 * lands inside it and assembles only for FireRed. The file looks right, the
 * include is plainly there, and the symbol is still undefined.
 *
 * Only counting conditional depth explains it, which is why this is a function
 * and not a regex somebody re-derives at the next call site.
 */
export function planScriptInclude(rootPath: string, directory: string): EmitFile[] {
  const path = 'data/event_scripts.s'
  const source = readFileSync(join(rootPath, path), 'utf8')
  const wanted = `\t.include "data/maps/${directory}/scripts.inc"`
  if (source.includes(wanted.trim())) return []

  const lines = source.split('\n')
  let depth = 0
  let last = -1

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (/^\s*\.(if|ifdef|ifndef)\b/.test(line)) depth += 1
    else if (/^\s*\.endif\b/.test(line)) depth = Math.max(0, depth - 1)
    else if (depth === 0 && /^\s*\.include\s+"data\/maps\/[^"]+\/scripts\.inc"/.test(line)) {
      last = index
    }
  }
  if (last < 0) return []

  lines.splice(last + 1, 0, wanted)
  return [{ path, contents: lines.join('\n'), mode: 'rewrite' }]
}

/** Adds a directory to a map group, or reports that it was already there. */
export function planGroupMembership(
  rootPath: string,
  groupName: string,
  directory: string
): EmitFile[] {
  const path = `${PATHS.mapDirectory}/map_groups.json`
  const document = JSON.parse(readFileSync(join(rootPath, path), 'utf8')) as Record<string, unknown>

  const members = document[groupName]
  if (!Array.isArray(members)) {
    throw new MapCreateError(`map_groups.json has no member list for ${groupName}`)
  }
  if (members.includes(directory)) return []

  members.push(directory)
  return [{ path, contents: emitJson(document), mode: 'rewrite' }]
}

/**
 * The `layouts.json` entry a private layout needs.
 *
 * Refuses when the id is taken by a *different* layout — the failure that left
 * sixteen imported routes pointing at FireRed's block data was exactly this,
 * silently skipped instead of refused.
 *
 * `copyOf` names the layout this one copies. Its entry's other fields come
 * along — a border that is not 2x2, FireRed's `layout_version` — because its
 * `border.bin` is copied whole, and a 4x4 border declared 2x2 reads as garbage.
 */
export function planLayoutEntry(
  rootPath: string,
  entry: {
    readonly id: string
    readonly directory: string
    readonly width: number
    readonly height: number
    readonly primaryTileset: string
    readonly secondaryTileset: string
    readonly copyOf?: string
  }
): EmitFile[] {
  const path = 'data/layouts/layouts.json'
  const document = JSON.parse(readFileSync(join(rootPath, path), 'utf8')) as {
    layouts?: Record<string, unknown>[]
  }
  const declared = document.layouts
  if (!Array.isArray(declared)) throw new MapCreateError('layouts.json has no layouts array')

  const blockdata = `data/layouts/${entry.directory}/map.bin`
  const existing = declared.find((candidate) => candidate.id === entry.id)
  if (existing) {
    if (String(existing.blockdata_filepath) === blockdata) return []
    throw new MapCreateError(
      `${entry.id} is already declared, pointing at ${String(existing.blockdata_filepath)}`
    )
  }

  const template = declared.find((candidate) => candidate.id === entry.copyOf) ?? {}
  const fresh = {
    id: entry.id,
    name: `${entry.directory}_Layout`,
    width: entry.width,
    height: entry.height,
    border_width: template.border_width ?? 2,
    border_height: template.border_height ?? 2,
    primary_tileset: entry.primaryTileset,
    secondary_tileset: entry.secondaryTileset,
    border_filepath: `data/layouts/${entry.directory}/border.bin`,
    blockdata_filepath: blockdata
  }
  // Fresh keys first and winning, the template's extra keys after them.
  declared.push({ ...fresh, ...template, ...fresh })

  return [{ path, contents: emitJson(document), mode: 'rewrite' }]
}

/**
 * A region-map section, when the project has none by that name.
 *
 * **With no rectangle at all**, which is legal — eleven of upstream's own
 * sections omit one — and is the only way to say "nobody has placed this yet".
 *
 * The earlier version wrote `0,0 1x1`, and that reads back as an *authored*
 * position in the map's top-left corner. `RegionMapSectionRecord` draws the
 * distinction for exactly this reason: an omitted rectangle means no place on
 * the map, and a written one means somebody chose the top-left. Thirty-six
 * imported maps claiming the same real square looked like a placement bug
 * rather than like work outstanding.
 */
export function planRegionSection(rootPath: string, symbol: string, label: string): EmitFile[] {
  const path = 'src/data/region_map/region_map_sections.json'
  const document = JSON.parse(readFileSync(join(rootPath, path), 'utf8')) as Record<string, unknown>
  const sections = document.map_sections
  if (!Array.isArray(sections)) return []
  if (sections.some((entry) => (entry as Record<string, unknown>).id === symbol)) return []

  // Before MAPSEC_NONE, which the engine treats as the end of the real
  // sections — appending after it would put one past the terminator.
  const terminator = sections.findIndex(
    (entry) => (entry as Record<string, unknown>).id === 'MAPSEC_NONE'
  )
  const entry = { id: symbol, name: label }
  if (terminator >= 0) sections.splice(terminator, 0, entry)
  else sections.push(entry)

  return [{ path, contents: emitJson(document), mode: 'rewrite' }]
}
