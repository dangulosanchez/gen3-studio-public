import { encodeRgbaPngDataUrl } from '@gen3/gba-graphics'
import type {
  ConnectedMapPayload,
  EventFieldSummary,
  Facing,
  MapEventSummary,
  MapRender,
  MapThumbnail,
  TilesetCapacity,
  TilesetPayload
} from '@gen3/contracts'
import { ConnectionDirection, edgeDirectionLabel } from '@gen3/rom-maps'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  encounterAreasForMap,
  projectItemIcon,
  projectSpeciesFrontPic,
  readSpeciesDisplayNames,
  speciesDisplayName,
  renderLayout,
  resolveValue,
  type ExpansionMap,
  type ObjectSpriteFrame,
  type TilesetData,
  parseAsmMapScriptEntries,
  parseMapScriptEntries,
  readMapScriptFile,
  describePoryscriptInstall,
  loadSymbolRegistry,
  MAP_SCRIPT_HEADERS,
  projectScriptSummary,
  speciesGraphicsName,
  spriteLabel,
  type PoryMapScriptEntry,
  type ScriptSummary
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { MOVEMENT_TYPE_NAMES } from './map-constant-names'
import { weatherCatalogue, type WeatherCatalogue } from './weather-catalogue'

/**
 * A project's map, in the payload the canvas already draws.
 *
 * Every piece of this exists by now — the grid, the tilesets, the events, the
 * sprites. What this module does is assemble them into `MapRender` without the
 * renderer learning that a second backend exists.
 *
 * Two fields have no source-project equivalent and are handled honestly
 * rather than faked:
 *
 * - **`script` pointers are null.** A project's scripts are labels, not
 *   addresses, and there is no number to give. The label travels in the event's
 *   `secondary` text instead, so a person can still see which script runs.
 * - **`icon` is empty.** Hidden-item icons come from the item table, which is a
 *   later domain.
 *
 * Everything else is real.
 */

const METATILES_IN_PRIMARY = 512
const TILES_IN_PRIMARY = 512
const PALETTES_IN_PRIMARY = 6

/** How map JSON spells a direction, against the numbers the canvas draws with. */
const DIRECTIONS: Readonly<Record<string, ConnectionDirection>> = {
  down: ConnectionDirection.South,
  up: ConnectionDirection.North,
  left: ConnectionDirection.West,
  right: ConnectionDirection.East,
  dive: ConnectionDirection.Dive,
  emerge: ConnectionDirection.Emerge
}

export function readMapRenderForExpansion(
  session: ExpansionDocumentSession,
  group: number,
  number_: number
): MapRender {
  const name = session.groups.groups[group]?.[number_]
  if (!name) return unavailable(group, number_, `No map at group ${group}, number ${number_}`)

  const map = session.map(name)
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) {
    return unavailable(group, number_, `${name} names layout ${map.layout}, which does not exist`)
  }

  const grid = session.layoutGrid(layout)
  const border = session.layoutBorder(layout)
  const primary = session.tileset(layout.primaryTileset)
  const secondary = session.tileset(layout.secondaryTileset)
  const shared = (symbol: string): number => session.mapsPerTileset.get(symbol) ?? 0

  // A map that shares another's events shows the owner's, or it looks empty and
  // invites somebody to "fix" it by adding events — which detaches the sharing.
  const eventOwner = map.sharedEventsMap ? session.map(map.sharedEventsMap) : map

  const { events, sprites, issues } = readEvents(session, eventOwner)

  return {
    status: 'ready',
    reason: '',
    group,
    number: number_,
    width: grid.width,
    height: grid.height,
    cellsBase64: base64(grid.cells),
    border: {
      width: border.width,
      height: border.height,
      cellsBase64: base64(border.cells)
    },
    primary: tilesetPayload(primary, false, layout.primaryTileset, shared(layout.primaryTileset)),
    secondary: tilesetPayload(
      secondary,
      true,
      layout.secondaryTileset,
      shared(layout.secondaryTileset)
    ),
    tilesInPrimary: TILES_IN_PRIMARY,
    metatilesInPrimary: METATILES_IN_PRIMARY,
    palettesInPrimary: PALETTES_IN_PRIMARY,
    connections: connections(session, map),
    headerFields: headerFields(session, map),
    events,
    objectSprites: sprites,
    facingByMovementType: facingByMovementType(session),
    movementTypeHasRange: movementTypeHasRange(),
    // Keyed on the map's own id, not the events owner's: a map that borrows
    // another's events still has its own encounter row, or none.
    encounters: encounterAreasForMap(
      session.encounters,
      map.id,
      session.encounterSymbols,
      speciesLook(session.rootPath)
    ),
    scripts: mapScripts(session, map),
    canAuthorScripts: describePoryscriptInstall(session.rootPath).complete,
    layoutName: layout.id,
    canReassignLayout: false,
    neighbours: neighbours(session, map),
    issues
  }
}

function unavailable(group: number, number_: number, reason: string): MapRender {
  return {
    status: 'unavailable',
    reason,
    group,
    number: number_,
    width: 0,
    height: 0,
    cellsBase64: '',
    border: { width: 0, height: 0, cellsBase64: '' },
    primary: null,
    secondary: null,
    tilesInPrimary: TILES_IN_PRIMARY,
    metatilesInPrimary: METATILES_IN_PRIMARY,
    palettesInPrimary: PALETTES_IN_PRIMARY,
    connections: [],
    headerFields: [],
    events: [],
    objectSprites: [],
    facingByMovementType: [],
    movementTypeHasRange: [],
    encounters: [],
    scripts: [],
    canAuthorScripts: false,
    layoutName: '',
    canReassignLayout: false,
    neighbours: [],
    issues: [{ root: `${group}.${number_}`, detail: reason }]
  }
}

/**
 * Every event on the map, plus one sprite per graphics id and facing in use.
 *
 * Sprites are gathered here rather than separately because the set the canvas
 * needs is exactly the set the events reference, and walking the events twice
 * to answer the same question invites the two answers to disagree.
 */
function readEvents(
  session: ExpansionDocumentSession,
  map: ExpansionMap
): {
  events: MapEventSummary[]
  sprites: MapRender['objectSprites']
  issues: MapRender['issues']
} {
  const events: MapEventSummary[] = []
  const issues: MapRender['issues'] = []
  const frames = new Map<string, ObjectSpriteFrame>()

  // Choices are cached per prefix for the duration of one render; the
  // registry can differ between sessions, so the cache never outlives one.
  registryChoices.clear()
  map.objectEvents.forEach((raw, index) => {
    const graphicsId = resolveValue(session.symbols, raw.graphics_id)
    const movementType = resolveValue(session.symbols, raw.movement_type) ?? 0
    const facing = session.facingFor(movementType)

    if (graphicsId !== null && !session.sprites.isRuntimeId(graphicsId)) {
      const key = `${graphicsId}:${facing}`
      if (!frames.has(key)) {
        const frame = session.sprites.frame(graphicsId, facing)
        if (frame) frames.set(key, frame)
        else {
          issues.push({
            root: map.name,
            detail: `object ${index} uses ${String(raw.graphics_id)}, whose sprite could not be read`
          })
        }
      }
    }

    const summary = summaryOf(session, map, raw)
    events.push({
      kind: 'object',
      x: numberOf(raw.x),
      y: numberOf(raw.y),
      elevation: Math.max(0, numberOf(raw.elevation)),
      // Who this is, not what number they are — the same answer the ROM's
      // catalogue gives, from this project's own constant. The number stays in
      // the detail line, where it belongs: it is how a script reaches them,
      // not who they are.
      label: spriteLabel(String(raw.graphics_id ?? '')),
      detail:
        `#${index + 1} · ${String(raw.movement_type ?? '')}` +
        (String(raw.trainer_type ?? 'TRAINER_TYPE_NONE') === 'TRAINER_TYPE_NONE'
          ? ''
          : ` · ${String(raw.trainer_type)}`) +
        (String(raw.flag ?? '0') === '0' ? '' : ` · ${String(raw.flag)}`),
      graphicsId,
      facing,
      // What they do and what they say, read out of the map's own poryscript.
      // This row used to carry the script's *label*, which is the name of the
      // answer rather than the answer.
      secondary: summary.firstText,
      icon: '',
      archetype: summary.archetype,
      index,
      fields: [localIdField(index), ...projectEventFields(session, 'object', raw)],
      destination: null,
      // A project's scripts are labels, not addresses. Null rather than zero,
      // so nothing offers to open a script at offset zero — and the label is
      // the handle everything else selects and compares by.
      script: null,
      scriptKey: describeScript(raw.script),
      canRunScript: true,
      // Only a background event has a kind to name.
      bgKindKey: ''
    })
  })

  map.warpEvents.forEach((raw, index) => {
    // `dest_map` is a map *id*; `shared_events_map` is a *directory name*. Same
    // file, two conventions, and nothing marks which is which — so every
    // reference goes through `mapNameOf` rather than being looked up directly.
    const destinationName = mapNameOf(session, String(raw.dest_map ?? ''))
    const destination = session.groups.positions.get(destinationName) ?? null
    events.push({
      kind: 'warp',
      x: numberOf(raw.x),
      y: numberOf(raw.y),
      elevation: Math.max(0, numberOf(raw.elevation)),
      // From zero, as `dest_warp_id` counts and as the ROM labels them: "Warp 1"
      // here was the warp every other map calls warp 0.
      label: `Warp ${index}`,
      detail: String(raw.dest_map ?? ''),
      graphicsId: null,
      facing: null,
      // The ROM's wording, with the directory name where the ROM can only offer
      // a region name: `AquaHideout_B1F` says which floor, "AQUA HIDEOUT" does not.
      secondary: destination
        ? `→ ${destinationName} ${destination.group}.${destination.number}`
        : raw.dest_map === 'MAP_DYNAMIC'
          ? '→ chosen at runtime'
          : `→ ${String(raw.dest_map ?? 'nowhere')}`,
      icon: '',
      archetype: null,
      index,
      // The ROM's warp fields, so a project warp can be selected, edited and
      // followed. The destination goes out as group and number, which
      // `expansion-edits` turns back into the `MAP_` id the file holds.
      fields: [
        ...projectEventFields(session, 'warp', raw),
        warpDestinationField('destinationNumber', 'Destination map', destination?.number ?? 0),
        warpDestinationField('destinationGroup', 'Destination group', destination?.group ?? 0)
      ],
      destination,
      script: null,
      scriptKey: '',
      // A warp moves the player and that is all.
      canRunScript: false,
      bgKindKey: ''
    })

    // MAP_DYNAMIC is the project's own marker for a warp whose destination is
    // decided at runtime — secret bases, elevators, the record corner. Not a
    // broken reference, and reporting it as one would bury the real ones.
    const dynamic = raw.dest_map === 'MAP_DYNAMIC' || raw.dest_map === 'MAP_UNDEFINED'
    if (!destination && !dynamic && raw.dest_map !== undefined && raw.dest_map !== 'MAP_NONE') {
      issues.push({
        root: map.name,
        detail: `warp ${index} goes to ${String(raw.dest_map)}, which is not a map in this project`
      })
    }
  })

  map.coordEvents.forEach((raw, index) => {
    const summary = summaryOf(session, map, raw)
    const weather = raw.type === 'weather' ? coordWeatherName(session, raw.weather) : null
    events.push({
      kind: 'coord',
      x: numberOf(raw.x),
      y: numberOf(raw.y),
      elevation: Math.max(0, numberOf(raw.elevation)),
      label: weather === null ? `Trigger ${index + 1}` : `Weather trigger ${index + 1}`,
      // A trigger is its condition: which variable, and what it has to equal.
      detail:
        weather !== null
          ? `Sets the weather to ${weather} when stepped on`
          : `${String(raw.var ?? '?')} equals ${String(raw.var_value ?? '?')}`,
      graphicsId: null,
      facing: null,
      secondary:
        weather !== null ? weather : `${String(raw.var ?? '?')} = ${String(raw.var_value ?? '?')}`,
      icon: '',
      // What it does when it fires. This row said nothing about the script at
      // all and could not be opened, which made the one event kind that exists
      // to run a script the one you could not give a script to.
      archetype: summary.archetype,
      index,
      fields: projectEventFields(session, 'coord', raw),
      destination: null,
      script: null,
      scriptKey: describeScript(raw.script),
      canRunScript: true,
      // Only a background event has a kind to name.
      bgKindKey: ''
    })
  })

  map.bgEvents.forEach((raw, index) => {
    const kind = String(raw.type ?? '')
    const summary = summaryOf(session, map, raw)
    const item = String(raw.item ?? '')
    events.push({
      kind: 'background',
      x: numberOf(raw.x),
      y: numberOf(raw.y),
      elevation: Math.max(0, numberOf(raw.elevation)),
      // The same three answers the ROM's list gives, so a sign reads the same
      // whichever kind of document it came out of: what is buried, that this
      // is a base entrance, or which sign it is.
      label:
        item !== ''
          ? prettyConstant(item, 'ITEM_')
          : raw.secret_base_id !== undefined
            ? 'Secret base'
            : `Sign ${index + 1}`,
      detail: kind,
      graphicsId: null,
      facing: null,
      // A sign exists to say one thing, so its first line is the sign. A
      // hidden item says nothing and the label already names it.
      secondary: item === '' ? summary.firstText : '',
      icon: '',
      archetype: item === '' ? summary.archetype : null,
      bgKind: resolveValue(session.symbols, kind) ?? 0,
      index,
      fields: projectEventFields(session, 'background', raw),
      destination: null,
      script: null,
      // A sign runs a script like anyone else, and the row is where it is
      // opened from. This was blank, so a sign was the one thing on a map you
      // could read and not edit.
      scriptKey: describeScript(raw.script),
      // Only a sign. A hidden item's four bytes are an item, and a secret base
      // entrance is handled by the engine, not by a script.
      canRunScript: item === '' && raw.secret_base_id === undefined,
      bgKindKey: bgKindKeyOf(kind, String(raw.player_facing_dir ?? ''))
    })
  })

  return {
    events,
    sprites: [...frames.values()].map((frame) => ({
      graphicsId: frame.graphicsId,
      facing: frame.facing,
      width: frame.width,
      height: frame.height,
      tilesBase64: base64Bytes(frame.tiles),
      paletteBase64: base64Bytes(frame.palette),
      hFlip: frame.hFlip
    })),
    issues
  }
}

/**
 * A map's arrival triggers, from `scripts.pory` or, when a map has not been
 * moved to poryscript yet, straight from its hand-written `scripts.inc`.
 *
 * These used to come back empty for every map on either source, so the events
 * list told a project "nothing here runs because the player arrived" — while
 * the map-scripts table in the map's own file said otherwise. Most maps in a
 * project this size are still on assembly, so reading only the poryscript
 * form meant this table was empty almost everywhere; `parseAsmMapScriptEntries`
 * is the assembly counterpart to `parseMapScriptEntries` and returns the same
 * entry shape, so both sources feed the one mapping below.
 *
 * A map with neither file reports nothing rather than guessing.
 */
function mapScripts(session: ExpansionDocumentSession, map: ExpansionMap): MapRender['scripts'] {
  const file = readMapScriptFile(session.rootPath, map.name)
  const tableLabel = `${map.name}_MapScripts`

  let entries: readonly PoryMapScriptEntry[]
  if (file.source === 'pory' && file.index !== null) {
    const block = file.index.statements.find(
      (statement) => statement.kind === 'mapscripts' && statement.name === tableLabel
    )
    entries = block === undefined ? [] : parseMapScriptEntries(block.text)
  } else if (file.source === 'asm' && file.incPath !== null) {
    let source: string
    try {
      source = readFileSync(join(session.rootPath, file.incPath), 'utf8')
    } catch {
      return []
    }
    entries = parseAsmMapScriptEntries(source, tableLabel)
  } else {
    return []
  }

  // Its own registry: these constants are 1 to 7 and would rewrite what every
  // other reader of the shared one resolves a small number back to.
  const types = loadSymbolRegistry(session.rootPath, { headers: [...MAP_SCRIPT_HEADERS] })
  const number = (name: string): number =>
    types.values.get(name) ?? session.symbols.values.get(name) ?? 0
  return entries.map((entry) => {
    const type = number(entry.type)
    return {
      type: type === 0 ? 1 : type,
      typeLabel: MAP_SCRIPT_TYPE_LABELS[entry.type] ?? entry.type,
      // A label, not an address: a project's scripts have none until it builds.
      script: null,
      scriptLabel: 'script' in entry ? entry.script : '',
      scriptKey: 'script' in entry ? entry.script : '',
      conditions:
        'cases' in entry
          ? entry.cases.map((row) => ({
              variable: number(row.variable),
              value: Number.parseInt(row.value, 10) || 0,
              script: 0,
              scriptLabel: row.script,
              scriptKey: row.script,
              variableLabel: row.variable
            }))
          : []
    }
  })
}

/** What each `MAP_SCRIPT_*` is called in the events list, matching the ROM's wording. */
const MAP_SCRIPT_TYPE_LABELS: Readonly<Record<string, string>> = {
  MAP_SCRIPT_ON_LOAD: 'On load',
  MAP_SCRIPT_ON_FRAME_TABLE: 'On frame',
  MAP_SCRIPT_ON_TRANSITION: 'On transition',
  MAP_SCRIPT_ON_WARP_INTO_MAP_TABLE: 'On warp into map',
  MAP_SCRIPT_ON_RESUME: 'On resume',
  MAP_SCRIPT_ON_DIVE_WARP: 'On dive warp',
  MAP_SCRIPT_ON_RETURN_TO_FIELD: 'On return to field'
}

function connections(
  session: ExpansionDocumentSession,
  map: ExpansionMap
): MapRender['connections'] {
  return map.connections.map((connection) => {
    const direction = DIRECTIONS[connection.direction] ?? ConnectionDirection.None
    const position = session.groups.positions.get(mapNameOf(session, connection.map))
    return {
      direction,
      directionLabel: connection.direction,
      offset: connection.offset,
      group: position?.group ?? 0,
      number: position?.number ?? 0,
      destinationName: connection.map,
      fields: [],
      isEdge: direction >= ConnectionDirection.South && direction <= ConnectionDirection.East
    }
  })
}

/**
 * The neighbouring maps, with enough of each to draw its edge.
 *
 * Dive and emerge are skipped: they have no shared edge, so drawing one would
 * put a map beside this one that is not beside it.
 */
function neighbours(session: ExpansionDocumentSession, map: ExpansionMap): ConnectedMapPayload[] {
  const drawn: ConnectedMapPayload[] = []

  map.connections.forEach((connection, index) => {
    const direction = DIRECTIONS[connection.direction] ?? ConnectionDirection.None
    if (direction < ConnectionDirection.South || direction > ConnectionDirection.East) return

    const name = mapNameOf(session, connection.map)
    const position = session.groups.positions.get(name)
    if (!position) return

    const neighbour = session.map(name)
    const layout = session.layouts.byId.get(neighbour.layout)
    if (!layout) return

    const grid = session.layoutGrid(layout)
    drawn.push({
      index,
      // The compass name, not the `up`/`down` the file stores. The canvas
      // reserves room and places each neighbour by matching this against
      // North/South/West/East, so a project sending its own vocabulary drew
      // nothing at all — no margin, no image, and no error to say why. The
      // contract pins the four names for the same reason.
      direction: edgeDirectionLabel(direction),
      offset: connection.offset,
      group: position.group,
      number: position.number,
      name,
      width: grid.width,
      height: grid.height,
      cellsBase64: base64(grid.cells),
      primary: tilesetPayload(
        session.tileset(layout.primaryTileset),
        false,
        layout.primaryTileset,
        session.mapsPerTileset.get(layout.primaryTileset) ?? 0
      ),
      secondary: tilesetPayload(
        session.tileset(layout.secondaryTileset),
        true,
        layout.secondaryTileset,
        session.mapsPerTileset.get(layout.secondaryTileset) ?? 0
      ),
      metatilesInPrimary: METATILES_IN_PRIMARY,
      tilesInPrimary: TILES_IN_PRIMARY,
      palettesInPrimary: PALETTES_IN_PRIMARY
    })
  })

  return drawn
}

/**
 * A map reference, whichever form it is in, as a directory name.
 *
 * `map.json` is not consistent about this and nothing in the file says which
 * you are looking at: `connections[].map` and `warp_events[].dest_map` hold ids
 * (`MAP_LITTLEROOT_TOWN`), while `shared_events_map` holds a directory name
 * (`LittlerootTown`). Both resolve to the same map and only one of them locates
 * a file, so every reference goes through here.
 */
function mapNameOf(session: ExpansionDocumentSession, reference: string): string {
  if (session.groups.positions.has(reference)) return reference
  return session.mapIds.get(reference) ?? reference
}

/**
 * The editable fields of a project event, in the ROM editor's own vocabulary.
 *
 * Same keys and labels as `OBJECT_EVENT_FIELDS` in `rom-maps`, because the
 * form is the same form and `previewEventEdit` already dispatches a project
 * session to `editEvent`, which knows these keys. A value that `map.json`
 * spells as a constant (`OBJ_EVENT_GFX_BOY_1`, `MOVEMENT_TYPE_LOOK_AROUND`,
 * `FLAG_HIDE_…`) is resolved to its number through the project's own headers,
 * and the named families become the picker's choices, so a person's sprite
 * and movement are picked by name here exactly as they are on a ROM. A value
 * nothing resolves — an expression, a constant from a header this session
 * did not load — is shown as 0 with the original text in the note, rather
 * than being guessed.
 */
/**
 * The local id the game will give this object: its 1-based place in the array.
 *
 * A project states `local_id` only on the objects a script names, so reading
 * the file gave most objects no local id at all — and anything matching on one
 * matched nothing. The Overworld Studio's map preview does exactly that, so on
 * a project every placement reported "Object #N is no longer present on this
 * map" while the object was sitting right there. `expansion-overworld-atlas.ts`
 * already counts placements this way; this is the other half of the same fact.
 *
 * Not editable, unlike the ROM's: on a ROM the byte is the id and can be
 * changed, while here it is the position, and moving an object in the array is
 * a different edit from renaming it.
 */
function localIdField(index: number): EventFieldSummary {
  return {
    key: 'localId',
    label: 'Local ID',
    value: index + 1,
    minimum: index + 1,
    maximum: index + 1,
    note: 'Scripts address this object by its local ID, which is its position in the map’s list.',
    choices: undefined
  }
}

function projectEventFields(
  session: ExpansionDocumentSession,
  kind: 'object' | 'warp' | 'coord' | 'background',
  raw: Record<string, unknown>
): EventFieldSummary[] {
  const registry = session.symbols
  const choicesByPrefix = (prefix: string): EventFieldSummary['choices'] => {
    const held = registryChoices.get(prefix)
    if (held) return held
    // `MOVEMENT_TYPE_WANDER_UP_AND_DOWN` is what the file says and "Wander up
    // and down" is what the ROM editor has always shown for the same byte, so
    // the project said the long thing in a panel narrow enough to ellipsis it.
    // The constant is not lost: `field` puts the raw source in the note.
    // Anything expansion added beyond the table keeps its constant — there are
    // 89 of these in this project against 81 the table names.
    const friendly = prefix === 'MOVEMENT_TYPE_' ? movementTypeLabels() : null
    const choices = [...registry.values]
      .filter(([name]) => name.startsWith(prefix))
      // The symbol rides along whether or not the label replaced it, so the
      // search matches what a person types in either vocabulary.
      .map(([name, value]) => ({ value, label: friendly?.get(value) ?? name, symbol: name }))
      // The Pokémon are graphics too: OBJ_EVENT_GFX_SPECIES(NAME) is a macro,
      // so no registry entry carries their names and they were not offered.
      .concat(prefix === 'OBJ_EVENT_GFX_' ? speciesGraphicsChoices(session) : [])
      .sort((a, b) => a.value - b.value || a.label.localeCompare(b.label))
    registryChoices.set(prefix, choices)
    return choices
  }
  const field = (
    key: string,
    label: string,
    jsonKey: string,
    maximum: number,
    options: { readonly prefix?: string; readonly note?: string } = {}
  ): EventFieldSummary => {
    const source = raw[jsonKey]
    const resolved = source === undefined ? 0 : resolveValue(registry, source)
    const unresolved = resolved === null || resolved === undefined
    return {
      key,
      label,
      value: unresolved ? 0 : resolved,
      minimum: 0,
      maximum,
      note:
        unresolved && source !== undefined
          ? `${String(source)} — not a value this project's headers resolve; shown as 0`
          : (options.note ??
            (typeof source === 'string' && /^[A-Z_]/u.test(source) ? source : null)),
      choices: options.prefix === undefined ? undefined : choicesByPrefix(options.prefix)
    }
  }

  const position = [
    field('x', 'X', 'x', 0x7fff),
    field('y', 'Y', 'y', 0x7fff),
    field('elevation', 'Elevation', 'elevation', 15)
  ]
  if (kind === 'object') {
    return [
      field('graphicsId', 'Graphics', 'graphics_id', 0xffff, { prefix: 'OBJ_EVENT_GFX_' }),
      ...position,
      field('movementType', 'Movement', 'movement_type', 0xff, { prefix: 'MOVEMENT_TYPE_' }),
      field('movementRangeX', 'Range X', 'movement_range_x', 15),
      field('movementRangeY', 'Range Y', 'movement_range_y', 15),
      field('trainerType', 'Trainer type', 'trainer_type', 0xffff, { prefix: 'TRAINER_TYPE_' }),
      field(
        'trainerRangeOrBerryTreeId',
        'Sight range / berry tree',
        'trainer_sight_or_berry_tree_id',
        0xffff
      ),
      field('flagId', 'Visibility flag', 'flag', 0xffff, {
        note: 'Zero means the object is always shown. A FLAG_ name is written back when one matches.'
      })
    ]
  }
  if (kind === 'warp') {
    return [...position, field('destinationWarpId', 'Destination warp', 'dest_warp_id', 0xff)]
  }
  if (kind === 'coord' && raw.type === 'weather') {
    // `coord_weather_event`: no variable, no script, just a COORD_EVENT_WEATHER_
    // id — a numbering of its own, so never the header's list.
    return [
      ...position,
      {
        ...field('coordWeather', 'Weather', 'weather', 0xffff),
        choices: weatherChoices(session).coord.map(({ value, label, symbol }) => ({
          value,
          label,
          symbol
        }))
      }
    ]
  }
  if (kind === 'coord') {
    return [
      ...position,
      field('triggerVariable', 'Variable', 'var', 0xffff),
      field('comparisonValue', 'Equals', 'var_value', 0xffff)
    ]
  }
  const type = String(raw.type ?? '')
  if (type === 'hidden_item') {
    return [
      ...position,
      field('itemId', 'Item', 'item', 0xffff, { prefix: 'ITEM_' }),
      field('hiddenItemId', 'Hidden item ID', 'flag', 0xffff)
    ]
  }
  if (type === 'secret_base')
    return [...position, field('secretBaseId', 'Secret base', 'secret_base_id', 0xffff)]
  return position
}

/** A warp's destination half, which `map.json` spells as one `MAP_` id. */
function warpDestinationField(key: string, label: string, value: number): EventFieldSummary {
  return { key, label, value, minimum: 0, maximum: 0xff, note: null, choices: undefined }
}

/** This project's weather numbering, as both map editors name it. */
function weatherChoices(session: ExpansionDocumentSession): WeatherCatalogue {
  return weatherCatalogue(session.symbols.values)
}

/** A weather trigger's value as the picker names it; the source text if unnamed. */
function coordWeatherName(session: ExpansionDocumentSession, source: unknown): string {
  const value = resolveValue(session.symbols, source)
  const named = weatherChoices(session).coord.find((choice) => choice.value === value)
  return named?.label.split(' — ')[0] ?? String(source ?? '?')
}

/** Every species with an overworld sprite, as a Graphics choice. */
function speciesGraphicsChoices(
  session: ExpansionDocumentSession
): { value: number; label: string; symbol: string }[] {
  return session.sprites.speciesIds().flatMap((value) => {
    const symbol = speciesGraphicsName(session.symbols, value)
    return symbol ? [{ value, label: symbol, symbol }] : []
  })
}

/** Named choices per prefix, built once per render rather than per person. */
const registryChoices = new Map<string, EventFieldSummary['choices']>()

/**
 * The map's own settings, named rather than numbered.
 *
 * Every one of these was a bare number box. The ROM offers a list — its music
 * picker reads the song table and names all 410 of them — and a project, which
 * spells every one of these as a constant in its own headers, offered `0` and a
 * note. "Which number is the forest theme" is not a question a person should be
 * asked by a tool that has `MUS_PETALBURG_WOODS` on disk.
 *
 * The choices come from the same registry and the same helper the *event*
 * fields have used all along; the header fields simply never asked for them.
 */
function headerFields(session: ExpansionDocumentSession, map: ExpansionMap): EventFieldSummary[] {
  const field = (
    key: string,
    label: string,
    symbol: string,
    maximum: number,
    prefix: string,
    note?: string
  ): EventFieldSummary => ({
    key,
    label,
    value: resolveValue(session.symbols, symbol) ?? 0,
    minimum: 0,
    maximum,
    // The symbol stays on the row. A project may have renamed or added one, and
    // the constant is what its own scripts and files say.
    note: note === undefined ? symbol : `${symbol} — ${note}`,
    choices: registryChoicesFor(session, prefix)
  })

  // A yes/no the file states as a JSON boolean. `maximum: 1` and no choices is
  // what makes the shared editor draw a checkbox rather than a number box, so
  // these arrive looking exactly as they do on a ROM.
  const flag = (key: string, label: string, on: boolean, note: string): EventFieldSummary => ({
    key,
    label,
    value: on ? 1 : 0,
    minimum: 0,
    maximum: 1,
    note,
    choices: undefined
  })

  return [
    field(
      'music',
      'Music',
      map.music,
      0xffff,
      'MUS_',
      'Runtime code overrides this while surfing, diving, and during story events.'
    ),
    flag(
      'cave',
      'Requires Flash',
      map.requiresFlash,
      'Starts the map dark, and lets the player use Flash to light it.'
    ),
    // The shared catalogue rather than the bare prefix: it leaves out
    // `WEATHER_COUNT` and says which values are selectors, in the same words
    // the ROM editor uses for a ROM this project built.
    {
      ...field('weather', 'Weather', map.weather, 0xff, 'WEATHER_'),
      choices: weatherChoices(session).header.map(({ value, label, symbol }) => ({
        value,
        label,
        symbol
      }))
    },
    field('mapType', 'Map type', map.mapType, 0xff, 'MAP_TYPE_'),
    flag('allowCycling', 'Cycling', map.allowCycling, 'Lets the player ride the bike here.'),
    flag(
      'allowEscaping',
      'Escape Rope / Dig',
      map.allowEscaping,
      'Lets Escape Rope and Dig take the player out of here.'
    ),
    flag('allowRunning', 'Running', map.allowRunning, 'Lets the Running Shoes work here.'),
    flag(
      'showMapName',
      'Show map name',
      map.showMapName,
      'Shows the name card when the player walks in.'
    ),
    // `battleType` because that is what the ROM's header field is called, and a
    // control that names the field has to find it on either backend. The label
    // both sides show is still "Battle scene".
    field('battleType', 'Battle scene', map.battleScene, 0xff, 'MAP_BATTLE_SCENE_'),
    field(
      // Keyed as the ROM keys it. Three places in the renderer name this field
      // to do their job — dropping the duplicate row from the properties grid,
      // filling the "This map is in" search, and writing the pick — and under
      // a project-only name all three quietly missed: the grid showed the
      // field twice, the search had no names to offer, and the pick sent a
      // field the project's writer rejects.
      'regionMapSectionId',
      'Region section',
      map.regionMapSection,
      0xffff,
      'MAPSEC_',
      'Chooses the name the game shows the player. Many maps share one.'
    )
  ]
}

/**
 * Every constant with a prefix, as a picker's options.
 *
 * Shares `registryChoices` with the event fields, which is cleared once per
 * render: the registry can differ between sessions, so a cache that outlived
 * one would offer another project's vocabulary.
 */
function registryChoicesFor(
  session: ExpansionDocumentSession,
  prefix: string
): EventFieldSummary['choices'] {
  const held = registryChoices.get(prefix)
  if (held) return held

  // One option per value, named by the first constant declared for it.
  //
  // Several names routinely share a number: `map_types.h` declares
  // `MAP_BATTLE_SCENE_NORMAL` in an enum and then seven `#define` aliases for
  // it — AGATHA, LORELEI, BRUNO, LANCE, LINK and both INDOORs. Listing them all
  // offers eight rows that do the same thing, and picking by name put
  // `MAP_BATTLE_SCENE_AGATHA` on every ordinary town. The registry reads
  // declarations in file order, so the enum member comes before its aliases and
  // first-seen is the canonical one.
  const byValue = new Map<number, string>()
  for (const [name, value] of session.symbols.values) {
    if (!name.startsWith(prefix)) continue
    if (!byValue.has(value)) byValue.set(value, name)
  }
  const choices = [...byValue]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.value - b.value)
  registryChoices.set(prefix, choices)
  return choices
}

/**
 * Which way each movement type looks at rest.
 *
 * The binary backend reads this from a ROM table. A project declares it as the
 * `gInitialMovementTypeFacingDirections` array, and the session resolves it —
 * so a draft that changes a person's movement type can turn them without a
 * round trip, exactly as it does on a ROM.
 */
function facingByMovementType(session: ExpansionDocumentSession): Facing[] {
  return MOVEMENT_TYPE_NAMES.map((entry) => session.facingFor(entry.value))
}

/** The ROM editor's own words for each movement byte, by value. */
function movementTypeLabels(): Map<number, string> {
  return new Map(MOVEMENT_TYPE_NAMES.map((entry) => [entry.value, entry.label]))
}

function movementTypeHasRange(): boolean[] {
  // Wander types are the ones bounded by a range; the rest ignore it. Read from
  // the name because the project states the behaviour nowhere else machine-readable.
  return MOVEMENT_TYPE_NAMES.map((entry) => /WANDER/.test(entry.label))
}

function tilesetPayload(
  data: TilesetData | null,
  isSecondary: boolean,
  symbol: string,
  sharedByMapCount: number
): TilesetPayload | null {
  if (!data) return null

  return {
    tilesBase64: base64Bytes(data.tiles),
    palettesBase64: base64Bytes(data.palettes),
    metatilesBase64: base64Bytes(data.metatiles),
    attributesBase64: base64Bytes(data.attributes),
    metatileCount: data.metatileCount,
    // Source tilesets are stored uncompressed and have no address; both fields
    // exist for the ROM viewer's benefit and are reported as what they are.
    isCompressed: false,
    isSecondary,
    animationCallback: 0,
    // A project names its tilesets, so the symbol is both the key and the
    // thing worth showing. The address stays zero and means nothing here — it
    // is the ROM viewer's field, and `key` is what anything selecting a
    // tileset actually uses.
    key: symbol,
    symbol,
    address: 0,
    // Zero used to be hardcoded here, which read as "nothing else uses this"
    // and switched off both the warning and the confirm gate that stands
    // between a metatile edit and every other map that loads the tileset. On
    // this hack 114 of 149 tilesets are shared, so the gate was off almost
    // everywhere it mattered.
    sharedByMapCount
  }
}

/**
 * What one event's script does, or an empty answer when it has none.
 *
 * Three sources, in the order a reader would try them: the map's own file, the
 * shared scripts every map points at (`EventScript_CutTree` has no body here),
 * and nothing — for which the row says nothing rather than guessing.
 */
function summaryOf(
  session: ExpansionDocumentSession,
  map: ExpansionMap,
  raw: Readonly<Record<string, unknown>>
): ScriptSummary {
  const label = describeScript(raw.script)
  const summary = projectScriptSummary(session.rootPath, map.name, label)
  if (summary === null) return EMPTY_SUMMARY

  // An item ball's script is shared by every item ball in the game; *which*
  // item is on the object record, in the field a trainer would use for sight
  // range. So the answer to "what is this" is not in the script at all.
  if (summary.archetype?.id === 'item-ball') {
    const item = String(raw.trainer_sight_or_berry_tree_id ?? '')
    if (item.startsWith('ITEM_')) {
      return { ...summary, firstText: prettyConstant(item, 'ITEM_') }
    }
  }
  return summary
}

/** `ITEM_SUPER_POTION` → `Super Potion`, for a row that names a thing. */
function prettyConstant(name: string, prefix: string): string {
  return name
    .replace(new RegExp(`^${prefix}`, 'u'), '')
    .toLowerCase()
    .split('_')
    .map((word) => (word === '' ? '' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')
}

/**
 * What a background event is, from what the map file says rather than a byte.
 *
 * A project writes `"type": "sign"` with a separate `player_facing_dir`, or
 * `"type": "hidden_item"`, or `"type": "secret_base"`. There is no kind byte,
 * so `bgKind` resolved to zero for all three and the control that changes one
 * always read "readable from any side" — and offered to change it through a
 * handler only a ROM has.
 */
function bgKindKeyOf(type: string, facing: string): string {
  if (type === 'hidden_item') return 'hidden-item'
  if (type === 'secret_base') return 'secret-base'
  if (type !== 'sign') return ''
  const side = /^BG_EVENT_PLAYER_FACING_(NORTH|SOUTH|EAST|WEST)$/u.exec(facing)
  return side === null ? 'sign-any' : `sign-${side[1].toLowerCase()}`
}

const EMPTY_SUMMARY: ScriptSummary = { firstText: '', archetype: null }

function describeScript(value: unknown): string {
  const text = String(value ?? '')
  return text === '' || text === '0x0' || text === '0' ? '' : text
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function base64(cells: Uint16Array): string {
  return Buffer.from(cells.buffer, cells.byteOffset, cells.byteLength).toString('base64')
}

function base64Bytes(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

/**
 * A small preview of a map, for the drawer.
 *
 * Drawn with the same compositor as the canvas and then sampled down by whole
 * pixels rather than resampled. Nearest-neighbour is right here for the reason
 * it is usually wrong elsewhere: these are 16-pixel metatiles of hard-edged
 * pixel art, and a smooth filter turns a recognisable town into mush at the
 * sizes a drawer uses.
 */
export function readMapThumbnailForExpansion(
  session: ExpansionDocumentSession,
  group: number,
  number_: number,
  maxSize: number
): MapThumbnail {
  const blank = (reason: string): MapThumbnail => ({
    status: 'unavailable',
    reason,
    group,
    number: number_,
    imageUrl: '',
    width: 0,
    height: 0
  })

  const name = session.groups.groups[group]?.[number_]
  if (!name) return blank(`No map at group ${group}, number ${number_}`)

  const map = session.map(name)
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) return blank(`${name} names layout ${map.layout}, which does not exist`)

  const rendered = renderLayout(
    session.layoutGrid(layout),
    session.tileset(layout.primaryTileset),
    session.tileset(layout.secondaryTileset)
  )

  const step = Math.max(1, Math.ceil(Math.max(rendered.width, rendered.height) / maxSize))
  const width = Math.max(1, Math.floor(rendered.width / step))
  const height = Math.max(1, Math.floor(rendered.height / step))
  const rgba = new Uint8Array(width * height * 4)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (y * step * rendered.width + x * step) * 4
      rgba.set(rendered.rgba.subarray(from, from + 4), (y * width + x) * 4)
    }
  }

  return {
    status: 'ready',
    reason: '',
    group,
    number: number_,
    imageUrl: encodeRgbaPngDataUrl(width, height, rgba),
    width,
    height
  }
}

/**
 * Tileset capacity, which a project does not have in the way a ROM does.
 *
 * The panel exists to answer "will another metatile fit, and where is there
 * room" — questions created by a ROM's fixed allocations. A project has no
 * fixed allocation: the tileset's files grow and the build places them. So the
 * real counts are reported and the free-run lists come back empty, which reads
 * as "nothing is scarce" rather than as a missing answer.
 */
export function readTilesetCapacityForExpansion(
  session: ExpansionDocumentSession,
  tilesetSymbol: string
): TilesetCapacity {
  const data = session.tileset(tilesetSymbol)

  return {
    tilesetAddress: 0,
    // Maps, not layouts. This panel and the shared-tileset gate were quoting
    // two different numbers for the same question.
    mapsUsing: session.mapsPerTileset.get(tilesetSymbol) ?? 0,
    metatileCount: data?.metatileCount ?? 0,
    metatileBase: 0,
    tileCount: data ? data.tiles.length / 32 : 0,
    isCompressed: false,
    freeTileRuns: [],
    freeMetatileRuns: [],
    freePaletteBanks: []
  }
}

/**
 * A project's species names and front pictures, read once and held.
 *
 * Both are files on disk, and a map render asks for the same handful of species
 * a few dozen times — the same twelve land slots on every redraw. Reading the
 * name table per render would re-parse 1,333 declarations to answer "Wurmple",
 * and decoding a front picture is dearer still, so both are cached against the
 * project root. A session outlives a render; the cache should too.
 */
const speciesLookCache = new Map<
  string,
  {
    readonly speciesName: (symbol: string) => string
    readonly speciesSprite: (symbol: string) => string
    readonly groupSprite: (label: string) => string
  }
>()

function speciesLook(rootPath: string): {
  readonly speciesName: (symbol: string) => string
  readonly speciesSprite: (symbol: string) => string
  readonly groupSprite: (label: string) => string
} {
  const held = speciesLookCache.get(rootPath)
  if (held) return held

  const names = readSpeciesDisplayNames(rootPath)
  const sprites = new Map<string, string>()
  const look = {
    speciesName: (symbol: string): string => speciesDisplayName(names, symbol),
    groupSprite: (label: string): string => projectItemIcon(rootPath, label),
    speciesSprite: (symbol: string): string => {
      const drawn = sprites.get(symbol)
      if (drawn !== undefined) return drawn
      let picture = ''
      try {
        picture = projectSpeciesFrontPic(rootPath, symbol)
      } catch {
        // A species with no art is not an error worth failing a map render for.
        picture = ''
      }
      sprites.set(symbol, picture)
      return picture
    }
  }
  speciesLookCache.set(rootPath, look)
  return look
}
