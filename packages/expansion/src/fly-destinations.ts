import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  blankComments,
  findDeclarationBody,
  readDesignatedArray,
  splitTopLevel,
  type SourceSpan
} from './c-reader'
import { readHealLocationsJson, type HealLocationFile } from './heal-locations'
import { readRegionMapSectionIndex, type RegionMapSectionIndex } from './region-map'
import { loadSymbolRegistry, resolve, type SymbolRegistry } from './symbols'

/**
 * Where flying takes the player, as a source project states it.
 *
 * A ROM holds one table and nothing else. A project holds a table *and the code
 * that reads it*, and the code is half the answer: `sMapHealLocations` in
 * `src/region_map.c` says where each section goes, `FilterFlyDestination`
 * overrides four of the rows before they are read, and `GetMapsecType` decides
 * whether the fly map will let the cursor be confirmed there at all. A reader
 * that showed only the table would present 154 editable rows of which the game
 * consults 150, and would call every route in Hoenn a fly destination.
 *
 * Four facts about this domain, all measured against the project this was
 * written for rather than taken from vanilla.
 *
 * **The editable unit is a map constant, not a byte pair.** Every row is
 * `{MAP_GROUP(MAP_X), MAP_NUM(MAP_X), HEAL_LOCATION_Y}` — all 154 of them, with
 * the same `MAP_X` in both macros. The numbers only exist after the
 * preprocessor has run. So a write here takes a map constant and emits the
 * macro pair; emitting `{0, 9, ...}` would compile, would be correct, and would
 * delete the project's own vocabulary from a hand-maintained file. The two
 * macros are still modelled separately (`groupMap` / `numberMap`), because
 * nothing stops a row from naming two different maps and collapsing that into
 * one `mapId` would silently discard half of what the row says.
 *
 * **The table is sparse, and reading a hole is not an error the build reports.**
 * The array is `[][3]` with designated initialisers, so its length is one past
 * the highest MAPSEC that appears — 192 here, over 245 declared sections. 38
 * sections inside that range have no row and C zero-fills them, which the game
 * reads as group 0, number 0: a real map (`MAP_PETALBURG_CITY` in this project),
 * not a null. The 53 sections past index 191 — which in this project are the
 * hack's own new towns — are outside the array altogether, and
 * `sMapHealLocations[mapSecId]` for one of them reads past the end. None of
 * them is flyable today, which is the only reason it is not a bug; the rows
 * report both conditions so a panel can say why a new city cannot be flown to.
 *
 * **Flyability is decided in code, not in this table.** `GetMapsecType` gives
 * each section a type, and `CB_HandleFlyMapInput` accepts the A button only on
 * `MAPSECTYPE_CITY_CANFLY` and `MAPSECTYPE_BATTLE_FRONTIER`. Both are read from
 * the source here rather than assumed, because a hack that adds a town adds a
 * `case` to that switch and a hardcoded list would keep calling the new town
 * unreachable after the author had fixed it. Sections with no case fall to
 * `default: return MAPSECTYPE_ROUTE` and are never offered — that is 208 of the
 * 245, and it is normal.
 *
 * **Four rows are answered before the table is read.** `FilterFlyDestination`
 * switches on the section first: Southern Island and the Battle Frontier return
 * compiled constants, Littleroot picks a house by the player's gender, and Ever
 * Grande picks the League or the city by `FLAG_LANDMARK_POKEMON_LEAGUE` and the
 * cursor's position. Those rows are still editable — this module will write
 * them — but the edit will not change what the game does, and `codeOverride`
 * says so in a sentence rather than leaving somebody to discover it in-game.
 *
 * A sentinel worth stating: `FilterFlyDestination` returns `WARP_ID_NONE`,
 * which `include/constants/maps.h` defines as `(-1)`, to mean "this row names no
 * heal location". It is not `HEAL_LOCATION_NONE`, which is 0 and is what the
 * *table* says. `SetFlyDestination` compares against the first and warps to the
 * row's map only then, so the table's third column being `HEAL_LOCATION_NONE`
 * is what makes columns 0 and 1 matter at all.
 */

/** The one file this domain lives in — table, filter and type switch alike. */
export const FLY_DESTINATIONS_PATH = 'src/region_map.c'

/** The table, as `region_map.c` declares it. */
export const FLY_TABLE_SYMBOL = 'sMapHealLocations'

/** The function that answers before the table is read. */
const FILTER_FUNCTION = 'FilterFlyDestination'

/** The function that decides whether the cursor may be confirmed on a section. */
const TYPE_FUNCTION = 'GetMapsecType'

/** Its third column, when a row names no heal location. */
export const NO_HEAL_LOCATION = 'HEAL_LOCATION_NONE'

/**
 * The types the fly map's A button accepts, when the source cannot be read.
 *
 * Only reached if `CB_HandleFlyMapInput` has been restructured past recognition.
 * The real answer is parsed from that function; this is the vanilla pair, and a
 * table read that falls back to it says so in `notes`.
 */
const ASSUMED_FLYABLE_TYPES = ['MAPSECTYPE_CITY_CANFLY', 'MAPSECTYPE_BATTLE_FRONTIER'] as const

const MAP_CONSTANT = /^MAP_[A-Za-z0-9_]*$/
const HEAL_CONSTANT = /^HEAL_LOCATION_[A-Za-z0-9_]*$/
const IDENTIFIER = /^[A-Za-z_]\w*$/

export class FlyDestinationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FlyDestinationError'
  }
}

/**
 * How a row states its destination map.
 *
 * `pair` is the only form this project uses and the only one a write produces.
 * The other three exist so a row written some other way is *reported* rather
 * than mistaken for a pair — a reader that assumed the macro shape and found
 * something else would report a destination nobody wrote.
 */
export type FlyRowShape =
  /** `{MAP_GROUP(MAP_X), MAP_NUM(MAP_X), ...}` — both macros name one map. */
  | 'pair'
  /** The two macros name different maps. Kept apart, never collapsed. */
  | 'split'
  /** Neither column is a `MAP_GROUP`/`MAP_NUM` macro — raw numbers, say. */
  | 'literal'
  /** The section has no row in the array at all. */
  | 'absent'

export interface FlyDestinationRow {
  /** The MAPSEC number, which is the section's index in the sections JSON. */
  readonly mapSecId: number
  /** `MAPSEC_LITTLEROOT_TOWN`. */
  readonly mapSec: string
  /** The name the game shows. Empty is a real answer — `MAPSEC_DYNAMIC` has none. */
  readonly sectionName: string
  readonly shape: FlyRowShape
  /** The map both macros name, or null unless `shape` is `pair`. */
  readonly mapId: string | null
  /** The constant inside `MAP_GROUP(...)`, exactly as written. */
  readonly groupMap: string | null
  /** The constant inside `MAP_NUM(...)`. Equal to `groupMap` on every row today. */
  readonly numberMap: string | null
  /** Resolved from `map_groups.h`. Null when the project does not declare the map. */
  readonly group: number | null
  readonly number: number | null
  /** `HEAL_LOCATION_NONE` is a value, not an absence — see the file comment. */
  readonly healLocation: string
  /** Its enum value: the record's position in `heal_locations.json`, plus one. */
  readonly healLocationId: number | null
  /** False when the array has no entry for this section. */
  readonly declared: boolean
  /** False when the section's id is past the end of the array. */
  readonly withinArray: boolean
  /** Null when the game will offer this section; otherwise why it will not. */
  readonly notFlyable: string | null
  /** The flag that turns flying here on, when one gates it. */
  readonly unlockFlag: string | null
  /** The `MAPSECTYPE_*` this section gets, or null when it falls to the default. */
  readonly mapsecType: string | null
  /**
   * True when `GetMapsecType` names this section in a `case`.
   *
   * Distinct from `mapsecType` being non-null: a section with no case still gets
   * the `default:` type, and reporting that as though the switch had spoken
   * about it is how a checklist ends up ticking a box nobody has filled in.
   */
  readonly hasMapsecTypeCase: boolean
  /** True when `sFlyLocations` draws a fly icon for this section. */
  readonly hasFlyIcon: boolean
  /** The flag that icon is lit by, when there is one. */
  readonly iconFlag: string | null
  /** The `REGION_MAP_*` that icon is drawn on, when there is one. */
  readonly iconRegionMapType: string | null
  /**
   * False when the sections JSON gives this section no rectangle.
   *
   * `GetMapSecDimensions` reads `gRegionMapEntries[mapSecId]`, which is
   * generated from that JSON, so a section with no rectangle puts its fly icon
   * at 0,0 with zero size — and the cursor can never be moved onto it, because
   * `GetMapSecIdAt` reads the region map's own layout. See
   * `describeFlyableRequirements`: this is the requirement the five obvious
   * edits do not cover.
   */
  readonly onRegionMap: boolean
  /** Set when the compiled fly switch decides this section before the table. */
  readonly codeOverride: string | null
  /** That switch's return expression, as written, for a caller that wants it. */
  readonly codeOverrideExpression: string | null
  /** The row's text, `{MAP_GROUP(MAP_X), MAP_NUM(MAP_X), HEAL_LOCATION_Y}`. */
  readonly source: string | null
  /** One-based line of the row in `region_map.c`. */
  readonly line: number | null
  /** Observations about this row that do not stop it being read. */
  readonly notes: readonly string[]
}

export interface FlyDestinationTable {
  /** One per declared section, in MAPSEC order, so `rows[id].mapSecId === id`. */
  readonly rows: readonly FlyDestinationRow[]
  readonly byMapSec: ReadonlyMap<string, FlyDestinationRow>
  /** Absolute path to `region_map.c`, as a write will open it. */
  readonly sourcePath: string
  /**
   * The C array's length: one past the highest MAPSEC that has a row.
   *
   * Not the number of rows. 154 rows over 192 slots here, and the difference is
   * exactly the set of sections the game reads as zeroes.
   */
  readonly arrayLength: number
  /** How many sections actually carry a row. */
  readonly declaredRows: number
  /** The `MAPSECTYPE_*` values the fly map's A button accepts, read from source. */
  readonly flyableTypes: readonly string[]
  /** Rows naming a MAPSEC the sections JSON does not declare. Empty today. */
  readonly undeclaredSections: readonly string[]
  /** `sFlyLocations` in declaration order — the fly icons the map draws. */
  readonly flyIcons: readonly FlyIconEntry[]
  /** Observations about the table as a whole. */
  readonly notes: readonly string[]
}

export interface FlyDestinationReadOptions {
  /**
   * A registry already holding `map_groups.h`, to avoid re-parsing 971 maps.
   *
   * Only `map_groups.h` is loaded by default. The other constants headers cost
   * nothing to read but put hundreds of unrelated names in a namespace where
   * `resolve` would happily answer for the wrong one.
   */
  readonly symbols?: SymbolRegistry
  readonly sections?: RegionMapSectionIndex
  /** Supplying this skips reading `heal_locations.json` again. */
  readonly healLocations?: HealLocationFile
}

export function readFlyDestinations(
  rootPath: string,
  options: FlyDestinationReadOptions = {}
): FlyDestinationTable {
  const sourcePath = join(rootPath, FLY_DESTINATIONS_PATH)

  let source: string
  try {
    source = readFileSync(sourcePath, 'utf8')
  } catch (cause) {
    throw new FlyDestinationError(
      `Could not read ${FLY_DESTINATIONS_PATH}: ${(cause as Error).message}`
    )
  }

  const notes: string[] = []
  const sections = options.sections ?? readRegionMapSectionIndex(rootPath)
  const symbols = options.symbols ?? loadSymbolRegistry(rootPath, { headers: ['map_groups.h'] })
  const healLocations = options.healLocations ?? tryReadHealLocations(rootPath, notes)
  const healIds = healLocationValues(healLocations)

  const entries = readDesignatedArray(source, FLY_TABLE_SYMBOL)
  if (entries.size === 0) {
    throw new FlyDestinationError(
      `${FLY_DESTINATIONS_PATH} declares no ${FLY_TABLE_SYMBOL} entries this reader can see; ` +
        `the table is either absent or written in a shape it does not recognise`
    )
  }

  const overrides = readOverrides(source, notes)
  const types = readMapsecTypes(source, notes)
  const flyableTypes = readFlyableTypes(source, notes)
  const icons = readFlyIcons(source)
  const iconsByMapSec = new Map(
    icons.filter((icon) => icon.mapSec !== null).map((icon) => [icon.mapSec as string, icon])
  )
  if (icons.length === 0) {
    notes.push(
      `${FLY_ICON_SYMBOL} could not be read from ${FLY_DESTINATIONS_PATH}, so no section can be ` +
        `reported as having a fly icon. A section with no entry there is flyable but invisible.`
    )
  }

  const undeclaredSections: string[] = []
  let highest = -1
  for (const mapSec of entries.keys()) {
    const section = sections.bySymbol.get(mapSec)
    if (!section) {
      undeclaredSections.push(mapSec)
      continue
    }
    if (section.id > highest) highest = section.id
  }
  const arrayLength = highest + 1

  if (undeclaredSections.length > 0) {
    notes.push(
      `${FLY_TABLE_SYMBOL} has rows for ${undeclaredSections.join(', ')}, which the sections ` +
        `JSON does not declare. Those rows are listed separately and their array position ` +
        `cannot be known, so the reported array length may be short.`
    )
  }

  const rows = sections.sections.map((section) =>
    buildRow({
      mapSecId: section.id,
      mapSec: section.symbol,
      sectionName: section.name,
      entry: entries.get(section.symbol),
      source,
      arrayLength,
      symbols,
      healIds,
      overrides,
      types,
      flyableTypes,
      icon: iconsByMapSec.get(section.symbol),
      onRegionMap: section.declaresRectangle
    })
  )

  const declaredRows = rows.filter((row) => row.declared).length
  const holes = arrayLength - declaredRows - undeclaredSections.length
  if (holes > 0) {
    notes.push(
      `${holes} of the ${arrayLength} array slots have no row and are zero-filled by C, which ` +
        `the game reads as group 0, number 0 — a real map, not a null.`
    )
  }
  const beyond = sections.sections.length - arrayLength
  if (beyond > 0) {
    notes.push(
      `${beyond} sections have ids past the end of ${FLY_TABLE_SYMBOL} (${arrayLength} slots). ` +
        `Flying to one would read past the array, so none of them can be made flyable without ` +
        `giving it a row first.`
    )
  }

  return {
    rows,
    byMapSec: new Map(rows.map((row) => [row.mapSec, row])),
    sourcePath,
    arrayLength,
    declaredRows,
    flyableTypes,
    undeclaredSections,
    flyIcons: icons.map(publicIcon),
    notes
  }
}

/* -------------------------------------------------------------------------- */
/* Writing one row                                                            */
/* -------------------------------------------------------------------------- */

export interface FlyDestinationChanges {
  /**
   * The map to fly to, as a constant — `MAP_LITTLEROOT_TOWN`.
   *
   * Written as `MAP_GROUP(MAP_X), MAP_NUM(MAP_X)`, which is how all 154 rows are
   * written and how the project names maps everywhere else. There is
   * deliberately no way to pass a group and a number: the two numbers are the
   * preprocessor's output, and putting them in the source by hand is a decision
   * nobody would make on purpose.
   */
  readonly mapId?: string
  /** `HEAL_LOCATION_LAVARIDGE_TOWN`, or `HEAL_LOCATION_NONE` to warp to the map. */
  readonly healLocation?: string
}

export interface FlyDestinationChange {
  readonly mapSec: string
  /** Which of the three columns this touched. */
  readonly column: 'group' | 'number' | 'healLocation'
  readonly before: string
  readonly after: string
  /** One-based line of the value in `region_map.c`. */
  readonly line: number
}

export interface FlyDestinationWritePlan {
  /** Absolute, as `applyFlyDestinationWrite` will open it. */
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  /** True when the edit made no difference, so nothing needs writing. */
  readonly unchanged: boolean
  /**
   * False when the row was not the `MAP_GROUP(MAP_X)`/`MAP_NUM(MAP_X)` pair.
   *
   * Not a warning about this write — only the columns that change are replaced,
   * so a row naming two different maps keeps the one this edit did not touch.
   * It answers "was this row in the shape the panel assumes", which is what a
   * caller needs before it shows a single map picker for two columns.
   */
  readonly wasCanonical: boolean
  readonly changes: readonly FlyDestinationChange[]
  /** Observations that do not stop the write — the code override above all. */
  readonly notes: readonly string[]
}

export interface FlyDestinationWriteOptions {
  readonly symbols?: SymbolRegistry
  readonly sections?: RegionMapSectionIndex
  readonly healLocations?: HealLocationFile
  /**
   * Writes a heal location the project does not declare.
   *
   * The enum comes from `heal_locations.json` and nowhere else, so an
   * undeclared name is a build error rather than a difference of opinion. The
   * escape hatch is here for a caller adding the heal location in the same
   * change set, where the two files are only consistent once both are written.
   */
  readonly allowUndeclaredHealLocation?: boolean
  /**
   * The file's text, instead of reading it from disk.
   *
   * Three of the four planners write `region_map.c`, so making a place flyable
   * chains them — and a plan made against the file on disk would fail its own
   * precondition once an earlier plan in the same change set had rewritten it.
   * Passing the previous plan's `after` is how a caller composes them into one
   * atomic change without touching the file in between.
   */
  readonly source?: string
}

/**
 * Prepares a rewrite of one row, without performing it.
 *
 * Only the columns that change are replaced, and each replacement is the span of
 * one value inside the braces. Nothing else in the file moves — not the row's
 * spacing, not its neighbours, not the comments this hand-maintained file
 * carries. Re-emitting the row, let alone the array, is the failure mode this
 * is shaped to avoid.
 */
export function planFlyDestinationEdit(
  rootPath: string,
  mapSec: string,
  changes: FlyDestinationChanges,
  options: FlyDestinationWriteOptions = {}
): FlyDestinationWritePlan {
  if (changes.mapId === undefined && changes.healLocation === undefined) {
    throw new FlyDestinationError(
      'A fly destination edit has to change the map, the heal location, or both'
    )
  }

  const path = join(rootPath, FLY_DESTINATIONS_PATH)

  let before: string
  try {
    before = readFileSync(path, 'utf8')
  } catch (cause) {
    throw new FlyDestinationError(
      `Could not read ${FLY_DESTINATIONS_PATH}: ${(cause as Error).message}`
    )
  }

  const notes: string[] = []
  const sections = options.sections ?? readRegionMapSectionIndex(rootPath)
  const symbols = options.symbols ?? loadSymbolRegistry(rootPath, { headers: ['map_groups.h'] })

  const section = sections.bySymbol.get(mapSec)
  if (!section) {
    throw new FlyDestinationError(
      `This project declares no ${mapSec}; the region map's sections are the only MAPSEC names ` +
        `${FLY_TABLE_SYMBOL} can be keyed by`
    )
  }

  const entries = readDesignatedArray(before, FLY_TABLE_SYMBOL)
  const entry = entries.get(mapSec)
  if (!entry) {
    throw new FlyDestinationError(missingRowMessage(mapSec, section.id, entries, sections))
  }

  const columns = readColumns(before, entry, mapSec)
  const replacements: (FlyDestinationChange & { start: number; end: number })[] = []

  if (changes.mapId !== undefined) {
    const mapId = requireMapConstant(changes.mapId, symbols)
    push(replacements, before, mapSec, 'group', columns[0], `MAP_GROUP(${mapId})`)
    push(replacements, before, mapSec, 'number', columns[1], `MAP_NUM(${mapId})`)
  }
  if (changes.healLocation !== undefined) {
    const healLocations = options.healLocations ?? tryReadHealLocations(rootPath, notes)
    const healLocation = requireHealConstant(changes.healLocation, healLocations, options)
    push(replacements, before, mapSec, 'healLocation', columns[2], healLocation)
  }

  const after = splice(before, replacements)
  verifyOnlyThisRowMoved(before, after, mapSec)

  const shape = shapeOf(columns[0].text, columns[1].text)
  if (shape !== 'pair') {
    notes.push(
      shape === 'split'
        ? `${mapSec} names ${macroArgument(columns[0].text, 'MAP_GROUP')} for its group and ` +
            `${macroArgument(columns[1].text, 'MAP_NUM')} for its number. Only the columns this ` +
            `edit changes were rewritten.`
        : `${mapSec} does not state its destination as MAP_GROUP/MAP_NUM macros — it reads ` +
            `${columns[0].text}, ${columns[1].text}. Only the columns this edit changes were rewritten.`
    )
  }

  const override = readOverrides(before, notes).get(mapSec)
  if (override) notes.push(overrideSentence(mapSec, override))

  return {
    path,
    before,
    after,
    reason: reasonFor(mapSec, changes),
    unchanged: after === before,
    wasCanonical: shape === 'pair',
    changes: replacements.map((replacement) => ({
      mapSec: replacement.mapSec,
      column: replacement.column,
      before: replacement.before,
      after: replacement.after,
      line: replacement.line
    })),
    notes
  }
}

export function applyFlyDestinationWrite(plan: FlyDestinationWritePlan): void {
  if (plan.unchanged) return

  // Refuse if the file moved under us since planning, rather than clobbering
  // somebody else's edit — the precondition every writer in this package holds.
  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new FlyDestinationError(
      `${plan.path} changed since this edit was planned; re-read the fly table and try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

export function invertFlyDestinationWrite(plan: FlyDestinationWritePlan): FlyDestinationWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    wasCanonical: plan.wasCanonical,
    changes: plan.changes.map((change) => ({
      mapSec: change.mapSec,
      column: change.column,
      before: change.after,
      after: change.before,
      line: change.line
    })),
    notes: []
  }
}

/* -------------------------------------------------------------------------- */
/* Building a row                                                             */
/* -------------------------------------------------------------------------- */

interface RowInput {
  readonly mapSecId: number
  readonly mapSec: string
  readonly sectionName: string
  readonly entry: SourceSpan | undefined
  readonly source: string
  readonly arrayLength: number
  readonly symbols: SymbolRegistry
  readonly healIds: ReadonlyMap<string, number> | null
  readonly overrides: ReadonlyMap<string, string>
  readonly types: MapsecTypeSwitch
  readonly flyableTypes: readonly string[]
  readonly icon: FlyIconSpan | undefined
  readonly onRegionMap: boolean
}

function buildRow(input: RowInput): FlyDestinationRow {
  const notes: string[] = []
  const withinArray = input.mapSecId < input.arrayLength

  const flyability = classifyFlyability(input.mapSec, input.types, input.flyableTypes)
  const overrideExpression = input.overrides.get(input.mapSec) ?? null
  const codeOverride = overrideExpression
    ? overrideSentence(input.mapSec, overrideExpression)
    : null

  if (!input.entry) {
    notes.push(
      withinArray
        ? `${FLY_TABLE_SYMBOL} has no row for ${input.mapSec}, so C zero-fills its slot and the ` +
            `game reads ${zeroFillMap(input.symbols)}, heal location 0.`
        : `MAPSEC id ${input.mapSecId} is past the end of ${FLY_TABLE_SYMBOL}, which has ` +
            `${input.arrayLength} slots. Reading this section's destination would run off the array.`
    )

    return {
      mapSecId: input.mapSecId,
      mapSec: input.mapSec,
      sectionName: input.sectionName,
      shape: 'absent',
      mapId: null,
      groupMap: null,
      numberMap: null,
      group: null,
      number: null,
      healLocation: NO_HEAL_LOCATION,
      healLocationId: 0,
      declared: false,
      withinArray,
      notFlyable: flyability.notFlyable,
      unlockFlag: flyability.unlockFlag,
      mapsecType: flyability.mapsecType,
      hasMapsecTypeCase: flyability.hasCase,
      hasFlyIcon: input.icon !== undefined,
      iconFlag: input.icon?.flag ?? null,
      iconRegionMapType: input.icon?.regionMapType ?? null,
      onRegionMap: input.onRegionMap,
      codeOverride,
      codeOverrideExpression: overrideExpression,
      source: null,
      line: null,
      notes
    }
  }

  const columns = readColumns(input.source, input.entry, input.mapSec)
  const groupMap = macroArgument(columns[0].text, 'MAP_GROUP')
  const numberMap = macroArgument(columns[1].text, 'MAP_NUM')
  const shape = shapeOf(columns[0].text, columns[1].text)

  if (shape === 'split') {
    notes.push(
      `This row takes its group from ${groupMap} and its number from ${numberMap}. That is a ` +
        `destination neither map names on its own, so it is reported as two constants rather ` +
        `than folded into one.`
    )
  } else if (shape === 'literal') {
    notes.push(
      `This row states its destination as ${columns[0].text}, ${columns[1].text} rather than as ` +
        `MAP_GROUP/MAP_NUM macros, so no map constant can be reported for it.`
    )
  }

  const groupValue = positionOf(groupMap, input.symbols, 'group')
  const numberValue = positionOf(numberMap, input.symbols, 'number')
  for (const name of new Set([groupMap, numberMap])) {
    if (name !== null && resolve(input.symbols, name) === null) {
      notes.push(
        `This row names ${name}, which this project does not declare in map_groups.h, so its ` +
          `group and number could not be resolved.`
      )
    }
  }

  const healLocation = columns[2].text
  return {
    mapSecId: input.mapSecId,
    mapSec: input.mapSec,
    sectionName: input.sectionName,
    shape,
    mapId: shape === 'pair' ? groupMap : null,
    groupMap,
    numberMap,
    group: groupValue,
    number: numberValue,
    healLocation,
    healLocationId: healLocationValue(healLocation, input.healIds, notes),
    declared: true,
    withinArray,
    notFlyable: flyability.notFlyable,
    unlockFlag: flyability.unlockFlag,
    mapsecType: flyability.mapsecType,
    hasMapsecTypeCase: flyability.hasCase,
    hasFlyIcon: input.icon !== undefined,
    iconFlag: input.icon?.flag ?? null,
    iconRegionMapType: input.icon?.regionMapType ?? null,
    onRegionMap: input.onRegionMap,
    codeOverride,
    codeOverrideExpression: overrideExpression,
    source: input.entry.text,
    line: lineOf(input.source, columns[0].start),
    notes
  }
}

/**
 * A map constant's group and number, from `MAP_X = (num | (group << 8))`.
 *
 * The order in that expression is the opposite of the order the table's columns
 * are in, and of the order everybody says it in: the *number* is the low byte.
 * Getting it backwards resolves every map to a plausible wrong position, which
 * is why it is written down here rather than left as a shift.
 */
function positionOf(
  name: string | null,
  symbols: SymbolRegistry,
  part: 'group' | 'number'
): number | null {
  if (name === null) return null
  const value = resolve(symbols, name)
  if (value === null) return null
  return part === 'group' ? (value >>> 8) & 0xff : value & 0xff
}

/** What a zero-filled slot resolves to, named rather than left as two zeroes. */
function zeroFillMap(symbols: SymbolRegistry): string {
  const name = symbols.names.get(0)
  return name ? `group 0, number 0 — ${name}` : 'group 0, number 0'
}

/* -------------------------------------------------------------------------- */
/* Reading the row's three columns                                            */
/* -------------------------------------------------------------------------- */

/**
 * The exact file span of each of a row's three values.
 *
 * `readDesignatedArray` hands back the value *text* alongside the span of the
 * whole `[KEY] = {...}` part, which is what a reader wants and not what a writer
 * does. Both ends are re-derived and then checked against the file: a mismatch
 * means this module and the reader disagree about where the value is, and the
 * only safe answer to that is to write nothing.
 */
function readColumns(source: string, entry: SourceSpan, mapSec: string): SourceSpan[] {
  const value = exactSpan(source, entry.start, entry.end, entry.text)
  if (!value) {
    throw new FlyDestinationError(
      `The row for ${mapSec} could not be located exactly in ${FLY_DESTINATIONS_PATH}; refusing ` +
        `to read or write a span this tool is not certain of`
    )
  }

  if (!value.text.startsWith('{') || !value.text.endsWith('}')) {
    throw new FlyDestinationError(
      `The row for ${mapSec} is ${value.text}, not a braced triple; this tool only edits rows ` +
        `written as {group, number, heal location}`
    )
  }

  // A comment inside the braces would be swallowed by a span replacement, the
  // same hazard `data-table-write.ts` refuses on. This file has comments in it.
  if (value.text.includes('//') || value.text.includes('/*')) {
    throw new FlyDestinationError(
      `The row for ${mapSec} has a comment inside it — ${value.text} — and replacing a column ` +
        `would take the comment with it. Edit this one by hand.`
    )
  }

  const innerStart = value.start + 1
  const inner = source.slice(innerStart, value.end - 1)
  const parts = splitTopLevel(inner)
  if (parts.length !== 3) {
    throw new FlyDestinationError(
      `The row for ${mapSec} has ${parts.length} values, not the three ${FLY_TABLE_SYMBOL} ` +
        `declares ([][3]): ${value.text}`
    )
  }

  return parts.map((part) => {
    const column = exactSpan(inner, part.start, part.end, part.text)
    if (!column) {
      throw new FlyDestinationError(
        `A value in the row for ${mapSec} could not be located exactly; refusing to write a span ` +
          `this tool is not certain of`
      )
    }
    return { text: column.text, start: innerStart + column.start, end: innerStart + column.end }
  })
}

/**
 * Narrows a part's span to the trimmed text the reader reported inside it.
 *
 * Returns null rather than a guess when the two disagree, which is the whole
 * point: every caller here treats that as a refusal.
 */
function exactSpan(source: string, start: number, end: number, text: string): SourceSpan | null {
  const raw = source.slice(start, end)
  const trimmedEnd = start + raw.trimEnd().length
  const trimmedStart = trimmedEnd - text.length
  if (trimmedStart < start || source.slice(trimmedStart, trimmedEnd) !== text) return null
  return { text, start: trimmedStart, end: trimmedEnd }
}

/** `MAP_GROUP(MAP_LITTLEROOT_TOWN)` to `MAP_LITTLEROOT_TOWN`, or null. */
function macroArgument(text: string, macro: string): string | null {
  const match = new RegExp(`^${macro}\\s*\\(\\s*([A-Za-z_]\\w*)\\s*\\)$`).exec(text)
  return match ? match[1] : null
}

function shapeOf(groupText: string, numberText: string): Exclude<FlyRowShape, 'absent'> {
  const groupMap = macroArgument(groupText, 'MAP_GROUP')
  const numberMap = macroArgument(numberText, 'MAP_NUM')
  if (groupMap === null || numberMap === null) return 'literal'
  return groupMap === numberMap ? 'pair' : 'split'
}

/* -------------------------------------------------------------------------- */
/* Reading the code that decides                                              */
/* -------------------------------------------------------------------------- */

interface MapsecTypeSwitch {
  /** `MAPSEC_X` to the expression `GetMapsecType` returns for it. */
  readonly cases: ReadonlyMap<string, string>
  /** What a section with no case gets. Null when the function could not be read. */
  readonly fallback: string | null
  readonly readable: boolean
}

function readOverrides(source: string, notes: string[]): ReadonlyMap<string, string> {
  const body = functionBody(source, FILTER_FUNCTION)
  if (body === null) {
    notes.push(
      `${FILTER_FUNCTION} could not be found in ${FLY_DESTINATIONS_PATH}, so no row can be ` +
        `reported as decided in code. Any section the compiled switch answers for will look ` +
        `editable here when it is not.`
    )
    return new Map()
  }
  return readSwitchReturns(body).cases
}

function readMapsecTypes(source: string, notes: string[]): MapsecTypeSwitch {
  const body = functionBody(source, TYPE_FUNCTION)
  if (body === null) {
    notes.push(
      `${TYPE_FUNCTION} could not be found in ${FLY_DESTINATIONS_PATH}, so no section can be ` +
        `reported as flyable or not. Every row is shown without a verdict rather than with a ` +
        `guessed one.`
    )
    return { cases: new Map(), fallback: null, readable: false }
  }
  const { cases, fallback } = readSwitchReturns(body)
  return { cases, fallback, readable: true }
}

/**
 * The `MAPSECTYPE_*` values the fly map's A button accepts.
 *
 * Read from `CB_HandleFlyMapInput` rather than hardcoded, because a hack that
 * adds a new kind of flyable place edits that condition, and a fixed list would
 * keep reporting the new places as unreachable after the author had fixed them.
 */
function readFlyableTypes(source: string, notes: string[]): readonly string[] {
  const blanked = blankComments(source)
  const label = blanked.indexOf('case MAP_INPUT_A_BUTTON:')
  if (label !== -1) {
    const brace = blanked.indexOf('{', label)
    if (brace !== -1) {
      const condition = blanked.slice(label, brace)
      const found = [...new Set(condition.match(/MAPSECTYPE_\w+/g) ?? [])]
      if (found.length > 0) return found
    }
  }

  notes.push(
    `The A-button condition in ${FLY_DESTINATIONS_PATH} could not be read, so flyability is ` +
      `reported against the stock ${ASSUMED_FLYABLE_TYPES.join(' and ')}.`
  )
  return ASSUMED_FLYABLE_TYPES
}

interface Flyability {
  readonly notFlyable: string | null
  readonly unlockFlag: string | null
  readonly mapsecType: string | null
  /** True when `GetMapsecType` names this section, rather than defaulting it. */
  readonly hasCase: boolean
}

/**
 * Whether the fly map will let the cursor be confirmed on a section.
 *
 * The `case` expressions are ternaries — `FlagGet(F) ? A : B` — so which arm the
 * flyable type is in decides whether the flag turns flying on or off. Testing
 * only "does the expression mention a flyable type" would call a section
 * flyable-when-unlocked that is in fact flyable until the flag is set.
 */
function classifyFlyability(
  mapSec: string,
  types: MapsecTypeSwitch,
  flyableTypes: readonly string[]
): Flyability {
  if (!types.readable) {
    return { notFlyable: null, unlockFlag: null, mapsecType: null, hasCase: false }
  }

  const expression = types.cases.get(mapSec)
  if (expression === undefined) {
    const fallback = types.fallback
    if (fallback === null) {
      return {
        notFlyable:
          `${TYPE_FUNCTION} has no case for ${mapSec} and no default this reader could read, ` +
          `so what the game does here is unknown.`,
        unlockFlag: null,
        mapsecType: null,
        hasCase: false
      }
    }
    const type = firstMapsecType(fallback)
    if (type !== null && flyableTypes.includes(type)) {
      return { notFlyable: null, unlockFlag: null, mapsecType: type, hasCase: false }
    }
    return {
      notFlyable:
        `${TYPE_FUNCTION} has no case for ${mapSec}, so it falls to the default ` +
        `${type ?? collapse(fallback)}, which the fly map's A button does not accept.`,
      unlockFlag: null,
      mapsecType: type,
      hasCase: false
    }
  }

  const flag = /FlagGet\s*\(\s*([A-Za-z_]\w*)\s*\)/.exec(expression)?.[1] ?? null
  const ternary = splitTernary(expression)

  if (!ternary) {
    const type = firstMapsecType(expression)
    if (type !== null && flyableTypes.includes(type)) {
      return { notFlyable: null, unlockFlag: null, mapsecType: type, hasCase: true }
    }
    return {
      notFlyable:
        `${TYPE_FUNCTION} gives ${mapSec} ${type ?? collapse(expression)}, which the fly map's ` +
        `A button does not accept.`,
      unlockFlag: null,
      mapsecType: type,
      hasCase: true
    }
  }

  const whenSet = firstMapsecType(ternary.consequent)
  const whenClear = firstMapsecType(ternary.alternate)
  const setFlies = whenSet !== null && flyableTypes.includes(whenSet)
  const clearFlies = whenClear !== null && flyableTypes.includes(whenClear)

  if (setFlies || clearFlies) {
    return {
      notFlyable: null,
      // A section that flies only while the flag is *clear* is not something
      // this project does, but reporting the flag without which side it is on
      // would be worse than reporting none at all.
      unlockFlag: setFlies ? flag : null,
      mapsecType: setFlies ? whenSet : whenClear,
      hasCase: true
    }
  }

  return {
    notFlyable:
      `${TYPE_FUNCTION} gives ${mapSec} ${whenSet ?? collapse(ternary.consequent)} or ` +
      `${whenClear ?? collapse(ternary.alternate)}, neither of which the fly map's A button ` +
      `accepts${flag ? `, whatever ${flag} says` : ''}.`,
    unlockFlag: null,
    mapsecType: whenSet,
    hasCase: true
  }
}

function overrideSentence(mapSec: string, expression: string): string {
  const collapsed = collapse(expression)
  // The row's map is read only when the filter answers WARP_ID_NONE, so an
  // override that cannot return it makes the whole row dead, not just column 2.
  const reachesTable = /\bWARP_ID_NONE\b/.test(expression)
  return reachesTable
    ? `${FILTER_FUNCTION} decides ${mapSec} before the table is read — it returns ${collapsed} — ` +
        `so this row's heal location is used only when that expression yields WARP_ID_NONE.`
    : `${FILTER_FUNCTION} decides ${mapSec} before the table is read — it returns ${collapsed} — ` +
        `so editing this row will not change where flying here goes.`
}

/* -------------------------------------------------------------------------- */
/* The small amount of C this needs to walk                                   */
/* -------------------------------------------------------------------------- */

/**
 * The body of a function definition, brace-matched, comments blanked.
 *
 * Definitions only: the pattern requires a `{` after the parameter list, so the
 * forward declaration `static u8 GetMapsecType(mapsec_u16_t mapSecId);` at the
 * top of the file does not match it.
 */
function functionBody(source: string, name: string): string | null {
  return functionBodySpan(source, name)?.text ?? null
}

/**
 * The same body, with the offsets a writer needs to insert into it.
 *
 * `text` is the *blanked* body, so a caller matching against it never matches
 * inside a comment; `start` and `end` index the real source, so a span built
 * from a match offset lands on the bytes the file actually holds.
 */
function functionBodySpan(source: string, name: string): SourceSpan | null {
  const blanked = blankComments(source)
  const pattern = new RegExp(`\\b${name}\\s*\\([^()]*\\)\\s*\\{`)
  const match = pattern.exec(blanked)
  if (!match) return null

  const open = match.index + match[0].length - 1
  let depth = 0
  for (let index = open; index < blanked.length; index += 1) {
    if (blanked[index] === '{') depth += 1
    else if (blanked[index] === '}') {
      depth -= 1
      if (depth === 0) return { text: blanked.slice(open + 1, index), start: open + 1, end: index }
    }
  }
  return null
}

interface SwitchReturns {
  readonly cases: ReadonlyMap<string, string>
  readonly fallback: string | null
}

/**
 * `case X: return E;` pairs, and the `default:` return.
 *
 * Fall-through is handled by carrying labels forward: `case A: case B: return E`
 * gives both A and B the expression E, which is how a hack that gives two
 * sections the same treatment writes it. Both functions this reads have a single
 * flat switch; a nested one would have its labels attributed to the outer
 * switch, which is why this is private and not offered as a general tool.
 */
function readSwitchReturns(body: string): SwitchReturns {
  const cases = new Map<string, string>()
  let fallback: string | null = null

  const labels = [...body.matchAll(/\b(?:case\s+([A-Za-z_]\w*)|default)\s*:/g)]
  let pending: (string | null)[] = []

  for (let index = 0; index < labels.length; index += 1) {
    const label = labels[index]
    pending.push(label[1] ?? null)

    const from = label.index + label[0].length
    const to = index + 1 < labels.length ? labels[index + 1].index : body.length
    const returned = /\breturn\s+([^;]+);/.exec(body.slice(from, to))
    if (!returned) continue

    const expression = returned[1].trim()
    for (const name of pending) {
      if (name === null) fallback = expression
      else cases.set(name, expression)
    }
    pending = []
  }

  return { cases, fallback }
}

interface Ternary {
  readonly consequent: string
  readonly alternate: string
}

/** Splits `c ? a : b` at its top-level `?` and `:`, or null if it is not one. */
function splitTernary(expression: string): Ternary | null {
  let depth = 0
  let question = -1
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index]
    if (character === '(' || character === '[') depth += 1
    else if (character === ')' || character === ']') depth -= 1
    else if (depth === 0 && character === '?') {
      question = index
      break
    }
  }
  if (question === -1) return null

  depth = 0
  for (let index = question + 1; index < expression.length; index += 1) {
    const character = expression[index]
    if (character === '(' || character === '[') depth += 1
    else if (character === ')' || character === ']') depth -= 1
    else if (character === '?') depth += 1
    else if (depth === 0 && character === ':') {
      return {
        consequent: expression.slice(question + 1, index).trim(),
        alternate: expression.slice(index + 1).trim()
      }
    }
  }
  return null
}

function firstMapsecType(expression: string): string | null {
  return /MAPSECTYPE_\w+/.exec(expression)?.[0] ?? null
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function lineOf(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === '\n') line += 1
  }
  return line
}

function splice(
  source: string,
  replacements: readonly { start: number; end: number; after: string }[]
): string {
  let out = source
  // Back to front, so every remaining offset is still the one it was planned at.
  for (const replacement of [...replacements].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, replacement.start) + replacement.after + out.slice(replacement.end)
  }
  return out
}

function push(
  into: (FlyDestinationChange & { start: number; end: number })[],
  source: string,
  mapSec: string,
  column: FlyDestinationChange['column'],
  span: SourceSpan,
  text: string
): void {
  into.push({
    mapSec,
    column,
    before: span.text,
    after: text,
    line: lineOf(source, span.start),
    start: span.start,
    end: span.end
  })
}

/**
 * That the edit rewrote one row and left the rest of the array alone.
 *
 * Cheap, and it is the property the whole module is shaped around: re-read the
 * array from the produced text and require the same keys in the same order with
 * the same bytes, except for the one row that was addressed. A splice that
 * landed on the wrong offsets shows up here rather than in somebody's build.
 */
function verifyOnlyThisRowMoved(before: string, after: string, mapSec: string): void {
  const was = readDesignatedArray(before, FLY_TABLE_SYMBOL)
  const now = readDesignatedArray(after, FLY_TABLE_SYMBOL)

  const wasKeys = [...was.keys()]
  const nowKeys = [...now.keys()]
  if (wasKeys.length !== nowKeys.length || wasKeys.some((key, at) => key !== nowKeys[at])) {
    throw new FlyDestinationError(
      `Rewriting ${mapSec} changed which rows ${FLY_TABLE_SYMBOL} declares; the edit was ` +
        `discarded rather than written`
    )
  }

  for (const key of wasKeys) {
    if (key === mapSec) continue
    if (was.get(key)?.text !== now.get(key)?.text) {
      throw new FlyDestinationError(
        `Rewriting ${mapSec} would also have changed the row for ${key}; the edit was discarded ` +
          `rather than written`
      )
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Refusals                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Why a section has no row, which is more useful than saying it has none.
 *
 * Past the end of the array is a different problem from a hole inside it: the
 * first needs every intervening slot to exist before a row can be added, the
 * second needs one line. Adding either is not this module's job — inserting into
 * a designated array is a different edit from rewriting a value — but the caller
 * cannot say which to do without being told which case it is in.
 */
function missingRowMessage(
  mapSec: string,
  mapSecId: number,
  entries: ReadonlyMap<string, SourceSpan>,
  sections: RegionMapSectionIndex
): string {
  let highest = -1
  for (const key of entries.keys()) {
    const id = sections.bySymbol.get(key)?.id
    if (id !== undefined && id > highest) highest = id
  }
  const length = highest + 1

  return mapSecId >= length
    ? `${FLY_TABLE_SYMBOL} has no row for ${mapSec}, and its MAPSEC id (${mapSecId}) is past the ` +
        `end of the array, which has ${length} slots. Add a row for it in ${FLY_DESTINATIONS_PATH} ` +
        `before flying there can go anywhere.`
    : `${FLY_TABLE_SYMBOL} has no row for ${mapSec}; C zero-fills its slot. This tool rewrites ` +
        `existing rows only, so add one in ${FLY_DESTINATIONS_PATH} first.`
}

function requireMapConstant(value: string, symbols: SymbolRegistry): string {
  const trimmed = value.trim()
  if (!IDENTIFIER.test(trimmed)) {
    throw new FlyDestinationError(
      `A fly destination is a map constant, so it must be an identifier, not ${JSON.stringify(value)}`
    )
  }
  if (!MAP_CONSTANT.test(trimmed)) {
    throw new FlyDestinationError(
      `${trimmed} is not a map constant; ${FLY_TABLE_SYMBOL} names maps as MAP_* and this tool ` +
        `writes MAP_GROUP(...)/MAP_NUM(...) around what it is given`
    )
  }
  if (resolve(symbols, trimmed) === null) {
    throw new FlyDestinationError(
      `This row would name ${trimmed}, which this project does not declare in ` +
        `include/constants/map_groups.h. MAP_GROUP(${trimmed}) would not compile.`
    )
  }
  return trimmed
}

function requireHealConstant(
  value: string,
  healLocations: HealLocationFile | null,
  options: FlyDestinationWriteOptions
): string {
  const trimmed = value.trim()
  if (!IDENTIFIER.test(trimmed)) {
    throw new FlyDestinationError(
      `A heal location is a constant, so it must be an identifier, not ${JSON.stringify(value)}`
    )
  }
  if (!HEAL_CONSTANT.test(trimmed)) {
    throw new FlyDestinationError(
      `${trimmed} is not a heal location constant; the third column of ${FLY_TABLE_SYMBOL} takes ` +
        `HEAL_LOCATION_* or ${NO_HEAL_LOCATION}`
    )
  }
  // HEAL_LOCATION_NONE is generated by the template and is not a record, so it
  // will never be in the file's own list — see `healLocationValues`.
  if (trimmed === NO_HEAL_LOCATION) return trimmed
  if (options.allowUndeclaredHealLocation === true) return trimmed
  if (healLocations === null) return trimmed

  if (!healLocations.byId.has(trimmed)) {
    throw new FlyDestinationError(
      `This project declares no ${trimmed}. The heal location enum is generated from ` +
        `src/data/heal_locations.json, so naming one that is not in it is a build error, not a ` +
        `difference of opinion.`
    )
  }
  return trimmed
}

function reasonFor(mapSec: string, changes: FlyDestinationChanges): string {
  const parts: string[] = []
  if (changes.mapId !== undefined) parts.push(`fly to ${changes.mapId.trim()}`)
  if (changes.healLocation !== undefined) {
    parts.push(
      changes.healLocation.trim() === NO_HEAL_LOCATION
        ? 'warp to that map rather than to a heal location'
        : `arrive at ${changes.healLocation.trim()}`
    )
  }
  return `Set ${mapSec} to ${parts.join(', and ')}`
}

/* -------------------------------------------------------------------------- */
/* Heal location numbering                                                    */
/* -------------------------------------------------------------------------- */

function tryReadHealLocations(rootPath: string, notes: string[]): HealLocationFile | null {
  try {
    return readHealLocationsJson(rootPath)
  } catch (cause) {
    notes.push(
      `src/data/heal_locations.json could not be read (${(cause as Error).message}), so heal ` +
        `location constants are reported by name without their enum values.`
    )
    return null
  }
}

/**
 * `HEAL_LOCATION_X` to the number the build gives it.
 *
 * The enum is generated in file order with `HEAL_LOCATION_NONE` first, so a
 * record's value is its index plus one — the same fact `heal-locations.ts`
 * records, restated here because this table stores the number and nothing else
 * in the project maps back from it.
 */
function healLocationValues(file: HealLocationFile | null): ReadonlyMap<string, number> | null {
  if (file === null) return null
  const values = new Map<string, number>([[NO_HEAL_LOCATION, 0]])
  for (const record of file.locations) values.set(record.id, record.index + 1)
  return values
}

function healLocationValue(
  name: string,
  values: ReadonlyMap<string, number> | null,
  notes: string[]
): number | null {
  if (values === null) return null
  const value = values.get(name)
  if (value !== undefined) return value

  notes.push(
    `This row names ${name}, which src/data/heal_locations.json does not declare, so the enum ` +
      `will not have it and this file will not compile.`
  )
  return null
}

/* -------------------------------------------------------------------------- */
/* The other four edits a new destination needs                               */
/* -------------------------------------------------------------------------- */

/**
 * Making a place flyable is not one edit, and none of the parts is optional.
 *
 * `planFlyDestinationEdit` above rewrites a row that exists. A hack's new town
 * has none, and giving it one is only the first of several coordinated changes
 * in three files. The planners below cover four of them; the fifth
 * (`heal_locations.json`) belongs to `heal-locations.ts` and is deliberately
 * not duplicated here, and a sixth — the section's place on the region map
 * itself — is data no planner here writes. `describeFlyableRequirements` is the
 * one function that says which of them a given section already has.
 *
 * All four produce the same plan shape, and all four are applied and undone by
 * the same pair of functions, because the interesting property is that a change
 * set spanning three files can be rolled back whole. They differ only in what
 * they refuse.
 *
 * Every one of them rewrites the smallest span that does the job — a line
 * inserted between two lines, two lines inserted into a switch, an entry
 * appended to an array, one identifier renamed. None of them re-emits a
 * structure it did not create. These files are hand-maintained and carry
 * comments; a writer that reformats what it passes over destroys work nobody
 * asked it to touch.
 */

/** The fly icons the region map draws, as `region_map.c` declares them. */
export const FLY_ICON_SYMBOL = 'sFlyLocations'

/** Where the flag a fly destination is unlocked by has to be declared. */
export const FLAGS_PATH = 'include/constants/flags.h'

/** Where `enum RegionMapType` lives — read, never assumed. */
export const REGION_MAP_HEADER_PATH = 'include/region_map.h'

const REGION_MAP_TYPE_ENUM = 'RegionMapType'
const CANFLY_TYPE = 'MAPSECTYPE_CITY_CANFLY'
const CANTFLY_TYPE = 'MAPSECTYPE_CITY_CANTFLY'

/**
 * The name shape of a spare flag slot.
 *
 * Anchored at both ends on purpose: `FLAG_SPECIAL_FLAG_UNUSED_0x4003` contains
 * this text but is a *special* flag, which lives in a different, much smaller
 * block and is not a general-purpose spare.
 */
const UNUSED_FLAG_NAME = /^FLAG_UNUSED_0x[0-9A-Fa-f]+$/

const FLAG_CONSTANT = /^FLAG_[A-Za-z0-9_]*$/

/* -------------------------------------------------------------------------- */
/* One plan shape for all four                                                */
/* -------------------------------------------------------------------------- */

export type FlySetupChangeKind = 'insert-row' | 'insert-case' | 'append-entry' | 'rename-flag'

export interface FlySetupChange {
  readonly kind: FlySetupChangeKind
  /** The MAPSEC or flag name this change is about. */
  readonly target: string
  /** Empty string for an insertion — an insertion removes nothing. */
  readonly before: string
  readonly after: string
  /** One-based line the new text starts on, in the file the plan produces. */
  readonly line: number
}

export interface FlySetupPlan {
  /** Absolute, as `applyFlySetupWrite` will open it. */
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly unchanged: boolean
  /**
   * True when the inserted text was modelled on real neighbouring text.
   *
   * Every planner here copies its indentation, its field order and its trailing
   * commas from the line or entry it inserts next to, rather than from a
   * built-in template. False says the file was in a shape close enough to write
   * into but not close enough to imitate, so the result will read as foreign
   * next to its neighbours even though it compiles.
   */
  readonly wasCanonical: boolean
  readonly changes: readonly FlySetupChange[]
  readonly notes: readonly string[]
}

export function applyFlySetupWrite(plan: FlySetupPlan): void {
  if (plan.unchanged) return

  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new FlyDestinationError(
      `${plan.path} changed since this edit was planned; re-read the project and try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

/**
 * The same edit backwards, which for three of these four is a deletion.
 *
 * `kind` is kept as it was rather than negated: it says which structure the
 * change is in, and a caller showing "undo" already knows the direction from
 * the plan it was handed.
 */
export function invertFlySetupWrite(plan: FlySetupPlan): FlySetupPlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    wasCanonical: plan.wasCanonical,
    changes: plan.changes.map((change) => ({
      kind: change.kind,
      target: change.target,
      before: change.after,
      after: change.before,
      line: change.line
    })),
    notes: []
  }
}

export interface FlySetupOptions {
  readonly symbols?: SymbolRegistry
  readonly sections?: RegionMapSectionIndex
  /**
   * The file's text, instead of reading it from disk.
   *
   * Three of the four planners write `region_map.c`, so making a place flyable
   * chains them — and a plan made against the file on disk would fail its own
   * precondition once an earlier plan in the same change set had rewritten it.
   * Passing the previous plan's `after` is how a caller composes them into one
   * atomic change without touching the file in between.
   */
  readonly source?: string
}

/* -------------------------------------------------------------------------- */
/* 1. A row in sMapHealLocations                                              */
/* -------------------------------------------------------------------------- */

export interface NewFlyRow {
  /**
   * The map to fly to, as a constant — written as `MAP_GROUP`/`MAP_NUM`.
   *
   * Same rule as `FlyDestinationChanges.mapId`, and for the same reason: the
   * two numbers are the preprocessor's output and nobody puts them in the
   * source on purpose.
   */
  readonly mapId: string
  /** Defaults to `HEAL_LOCATION_NONE`, which warps to the map itself. */
  readonly healLocation?: string
}

/**
 * Adds a row to `sMapHealLocations` for a section that has none.
 *
 * Inserted in MAPSEC order rather than appended, because the array is 154 lines
 * of designated initialisers written in that order and a row dropped at the end
 * is a row nobody will find again. The order is cosmetic to the compiler and
 * load-bearing to the person maintaining the file.
 *
 * The array is `[][3]` with designated initialisers, so its length is one past
 * the highest MAPSEC in it. Adding a row for a section past that end **extends
 * the array**, which is the whole point — 54 of this project's sections are
 * currently outside it — and also silently creates a run of zero-filled slots
 * between the old end and the new row. That is reported in `notes` with a
 * count, because it is invisible in the diff.
 */
export function planFlyRowAdd(
  rootPath: string,
  mapSec: string,
  row: NewFlyRow,
  options: FlyDestinationWriteOptions = {}
): FlySetupPlan {
  const path = join(rootPath, FLY_DESTINATIONS_PATH)
  const before = readSource(path, FLY_DESTINATIONS_PATH, options.source)
  const notes: string[] = []

  const sections = options.sections ?? readRegionMapSectionIndex(rootPath)
  const symbols = options.symbols ?? loadSymbolRegistry(rootPath, { headers: ['map_groups.h'] })
  const section = requireSection(sections, mapSec)

  const entries = readDesignatedArray(before, FLY_TABLE_SYMBOL)
  if (entries.size === 0) {
    throw new FlyDestinationError(
      `${FLY_DESTINATIONS_PATH} declares no ${FLY_TABLE_SYMBOL} entries this tool can see, so ` +
        `there is no array to insert a row into`
    )
  }

  const existing = entries.get(mapSec)
  if (existing) {
    throw new FlyDestinationError(
      `${FLY_TABLE_SYMBOL} already has a row for ${mapSec} on line ` +
        `${lineOf(before, existing.start)} — ${collapse(existing.text)}. This adds a row that is ` +
        `missing; planFlyDestinationEdit rewrites one that is there.`
    )
  }

  const mapId = requireMapConstant(row.mapId, symbols)
  let healLocation = NO_HEAL_LOCATION
  if (row.healLocation === undefined) {
    notes.push(
      `No heal location was given, so the row says ${NO_HEAL_LOCATION} and flying here warps to ` +
        `${mapId} itself. That is a real destination, not a gap — but nobody is healed on arrival.`
    )
  } else {
    const healLocations = options.healLocations ?? tryReadHealLocations(rootPath, notes)
    healLocation = requireHealConstant(row.healLocation, healLocations, options)
  }

  const placed: { mapSec: string; id: number; span: SourceSpan }[] = []
  for (const [key, span] of entries) {
    const id = sections.bySymbol.get(key)?.id
    if (id !== undefined) placed.push({ mapSec: key, id, span })
  }
  if (placed.length === 0) {
    throw new FlyDestinationError(
      `Every row in ${FLY_TABLE_SYMBOL} names a MAPSEC the sections JSON does not declare, so ` +
        `this tool cannot tell where in MAPSEC order a new row belongs`
    )
  }

  const ascending = placed.every((entry, at) => at === 0 || placed[at - 1].id < entry.id)
  if (!ascending) {
    notes.push(
      `${FLY_TABLE_SYMBOL} is not written in MAPSEC order, so the new row went before the first ` +
        `row with a higher MAPSEC rather than into a sorted position that does not exist.`
    )
  }

  const successor = placed.find((entry) => entry.id > section.id) ?? null
  const anchor = successor ?? placed[placed.length - 1]
  const indent = indentOfLineAt(before, anchor.span.start)
  const text = `${indent}[${mapSec}] = {MAP_GROUP(${mapId}), MAP_NUM(${mapId}), ${healLocation}},\n`

  let insertAt: number
  let inserted: string
  if (successor) {
    insertAt = lineStartAt(before, successor.span.start)
    inserted = text
  } else {
    const lineEnd = lineEndAfter(before, anchor.span.end)
    if (before.slice(anchor.span.end, lineEnd).includes(',')) {
      insertAt = lineEnd
      inserted = text
    } else {
      // A last row with no trailing comma would run into the new one.
      insertAt = anchor.span.end
      inserted = `,\n${text.replace(/\n$/, '')}`
      notes.push(`The last row carried no trailing comma, so one was added with the new row.`)
    }
  }

  const after = before.slice(0, insertAt) + inserted + before.slice(insertAt)
  verifyOnlyThisRowAppeared(before, after, mapSec)

  const oldLength = placed.reduce((high, entry) => Math.max(high, entry.id), -1) + 1
  const newLength = Math.max(oldLength, section.id + 1)
  if (newLength > oldLength) {
    const holes = newLength - oldLength - 1
    notes.push(
      `${mapSec} is MAPSEC ${section.id}, past the ${oldLength} slots ${FLY_TABLE_SYMBOL} had, so ` +
        `this row extends the array to ${newLength} — ${newLength - oldLength} more slots` +
        (holes > 0
          ? `, of which ${holes} have no row and are zero-filled by C, which the game reads as ` +
            `${zeroFillMap(symbols)}.`
          : `.`)
    )
  }

  notes.push(
    `A row only says where flying here lands. ${TYPE_FUNCTION} still decides whether the fly map ` +
      `will accept the cursor on ${mapSec} at all — see planMapsecTypeCase.`
  )

  return {
    path,
    before,
    after,
    reason: `Add ${mapSec} to ${FLY_TABLE_SYMBOL}, flying to ${mapId}`,
    unchanged: false,
    wasCanonical: /^\{\s*MAP_GROUP\s*\(/.test(anchor.span.text),
    changes: [
      {
        kind: 'insert-row',
        target: mapSec,
        before: '',
        after: text.trim(),
        line: lineOf(after, insertAt + Math.max(inserted.indexOf('['), 0))
      }
    ],
    notes
  }
}

/* -------------------------------------------------------------------------- */
/* 2. A case in GetMapsecType                                                 */
/* -------------------------------------------------------------------------- */

export interface NewMapsecTypeCase {
  /**
   * The flag that turns flying here on. Optional, and the difference matters.
   *
   * With one, the case is the ternary every city in the file uses and the
   * destination stays locked until something sets the flag. Without one, the
   * case returns `MAPSECTYPE_CITY_CANFLY` unconditionally and the place can be
   * flown to from the first minute of a new save.
   */
  readonly flag?: string
}

/**
 * Adds a `case` to `GetMapsecType`, which is what decides flyability at all.
 *
 * Inserted after the last case that already returns `MAPSECTYPE_CITY_CANFLY`,
 * so a new town lands among the towns rather than at the top of a switch whose
 * first entries are `MAPSEC_NONE` and the specials. C does not care; a reader
 * scrolling the switch does.
 */
export function planMapsecTypeCase(
  rootPath: string,
  mapSec: string,
  changes: NewMapsecTypeCase = {},
  options: FlySetupOptions = {}
): FlySetupPlan {
  const path = join(rootPath, FLY_DESTINATIONS_PATH)
  const before = readSource(path, FLY_DESTINATIONS_PATH, options.source)
  const notes: string[] = []

  const sections = options.sections ?? readRegionMapSectionIndex(rootPath)
  requireSection(sections, mapSec)

  const body = functionBodySpan(before, TYPE_FUNCTION)
  if (!body) {
    throw new FlyDestinationError(
      `${FLY_DESTINATIONS_PATH} has no ${TYPE_FUNCTION} definition this tool can find, so there ` +
        `is no switch to add a case to`
    )
  }

  const existing = readSwitchReturns(body.text).cases.get(mapSec)
  if (existing !== undefined) {
    throw new FlyDestinationError(
      `${TYPE_FUNCTION} already has a case for ${mapSec}; it returns ${collapse(existing)}. Two ` +
        `cases with the same label do not compile, so change that one by hand instead.`
    )
  }

  const known = [...new Set(before.match(/MAPSECTYPE_\w+/g) ?? [])]
  if (!known.includes(CANFLY_TYPE)) {
    throw new FlyDestinationError(
      `${FLY_DESTINATIONS_PATH} never mentions ${CANFLY_TYPE}; the types it does use are ` +
        `${known.join(', ') || 'none this tool could find'}. This project does not name flyable ` +
        `sections the way this tool writes them.`
    )
  }

  const flag = changes.flag === undefined ? null : requireFlagConstant(changes.flag)
  const expression =
    flag === null ? CANFLY_TYPE : `FlagGet(${flag}) ? ${CANFLY_TYPE} : ${CANTFLY_TYPE}`

  if (flag === null) {
    notes.push(
      `No flag was given, so the case returns ${CANFLY_TYPE} unconditionally: ${mapSec} is ` +
        `flyable from the start of the game, before the player has ever been there. Every other ` +
        `city in this switch is gated on a visited flag.`
    )
  } else {
    noteFlagDeclaration(rootPath, flag, notes)
    notes.push(
      `Declaring ${flag} is not setting it. Until a script runs \`setflag ${flag}\`, ${mapSec} ` +
        `shows on the fly map as ${CANTFLY_TYPE} and the A button is refused there.`
    )
  }

  const flyableTypes = readFlyableTypes(before, notes)
  if (!flyableTypes.includes(CANFLY_TYPE)) {
    notes.push(
      `The fly map's A button in this project accepts ${flyableTypes.join(', ')} — not ` +
        `${CANFLY_TYPE}. This case will compile and will not make ${mapSec} reachable.`
    )
  }

  const anchor = lastCityCase(body.text)
  const fallbackLabel = defaultLabel(body.text)

  let insertAt: number
  let caseIndent: string
  let returnIndent: string
  let canonical = true

  if (anchor) {
    insertAt = lineEndAfter(before, body.start + anchor.end)
    caseIndent = indentOfLineAt(before, body.start + anchor.label)
    returnIndent = indentOfLineAt(before, body.start + anchor.end - 1)
  } else if (fallbackLabel !== null) {
    insertAt = lineStartAt(before, body.start + fallbackLabel)
    caseIndent = indentOfLineAt(before, body.start + fallbackLabel)
    returnIndent = `${caseIndent}    `
    canonical = false
    notes.push(
      `No case in ${TYPE_FUNCTION} returns ${CANFLY_TYPE}, so there were no city cases to sit ` +
        `next to; the new case went immediately before \`default:\`.`
    )
  } else {
    throw new FlyDestinationError(
      `${TYPE_FUNCTION} has neither a case returning ${CANFLY_TYPE} nor a \`default:\` label, so ` +
        `this tool cannot tell where in the switch a new case belongs`
    )
  }

  const text = `${caseIndent}case ${mapSec}:\n${returnIndent}return ${expression};\n`
  const after = before.slice(0, insertAt) + text + before.slice(insertAt)
  verifyOnlyThisCaseAppeared(before, after, mapSec, expression)

  return {
    path,
    before,
    after,
    reason:
      flag === null
        ? `Make ${mapSec} flyable with no flag gating it`
        : `Make ${mapSec} flyable once ${flag} is set`,
    unchanged: false,
    wasCanonical: canonical,
    changes: [
      {
        kind: 'insert-case',
        target: mapSec,
        before: '',
        after: text.trimEnd(),
        line: lineOf(after, insertAt)
      }
    ],
    notes
  }
}

/** The last `case` in the switch whose statement returns a flyable city type. */
function lastCityCase(body: string): { label: number; end: number } | null {
  const labels = [...body.matchAll(/\b(?:case\s+([A-Za-z_]\w*)|default)\s*:/g)]
  let found: { label: number; end: number } | null = null

  for (let index = 0; index < labels.length; index += 1) {
    const label = labels[index]
    if (label[1] === undefined) continue

    const from = label.index + label[0].length
    const to = index + 1 < labels.length ? labels[index + 1].index : body.length
    const statement = body.slice(from, to)
    if (!statement.includes(CANFLY_TYPE)) continue

    const semicolon = statement.lastIndexOf(';')
    if (semicolon === -1) continue
    found = { label: label.index, end: from + semicolon + 1 }
  }

  return found
}

function defaultLabel(body: string): number | null {
  return /\bdefault\s*:/.exec(body)?.index ?? null
}

/* -------------------------------------------------------------------------- */
/* 3. An entry in sFlyLocations                                               */
/* -------------------------------------------------------------------------- */

export interface FlyIconEntry {
  /** `MAPSEC_LITTLEROOT_TOWN`, or null when the entry sets no `.mapsec`. */
  readonly mapSec: string | null
  /** The flag that lights the icon, as written. */
  readonly flag: string | null
  /** The `REGION_MAP_*` the icon is drawn on. */
  readonly regionMapType: string | null
  /** Every field the entry sets, in the order the source sets them. */
  readonly fields: ReadonlyMap<string, string>
  /** The entry exactly as written, braces included. */
  readonly source: string
}

interface FlyIconSpan extends FlyIconEntry {
  readonly start: number
  readonly end: number
}

export interface NewFlyIcon {
  /**
   * The flag that lights the icon.
   *
   * Required, and not the same decision as `planMapsecTypeCase`'s flag even
   * though they are normally the same flag: `CreateFlyDestIcons` draws the icon
   * for every entry here and only *lights* it when the flag is set, so an entry
   * with the wrong flag shows a permanently greyed-out town on a map the player
   * can already fly to.
   */
  readonly flag: string
  /**
   * Which region map the icon belongs on.
   *
   * Defaults to the first member of the project's own `enum RegionMapType`,
   * which is read rather than assumed: this project declares five of them, and
   * `CreateFlyDestIcons` skips every entry whose type is not the map currently
   * being drawn, so a wrong value here produces an icon that is simply never
   * drawn and no error anywhere.
   */
  readonly regionMapType?: string
}

/**
 * Appends an entry to `sFlyLocations`, which is what draws the icon.
 *
 * Easy to miss, and its absence is invisible in every other way: with the row
 * and the case in place the game will happily fly the player to the new town,
 * but the fly map shows nothing at its position, so nobody finds it. Appended
 * rather than inserted in order — unlike the heal-location table, this array is
 * grouped by region map, and MAPSEC order across it does not exist.
 */
export function planFlyLocationAdd(
  rootPath: string,
  mapSec: string,
  icon: NewFlyIcon,
  options: FlySetupOptions = {}
): FlySetupPlan {
  const path = join(rootPath, FLY_DESTINATIONS_PATH)
  const before = readSource(path, FLY_DESTINATIONS_PATH, options.source)
  const notes: string[] = []

  const sections = options.sections ?? readRegionMapSectionIndex(rootPath)
  requireSection(sections, mapSec)

  const icons = readFlyIcons(before)
  if (icons.length === 0) {
    throw new FlyDestinationError(
      `${FLY_DESTINATIONS_PATH} declares no ${FLY_ICON_SYMBOL} entries this tool can see, so ` +
        `there is no array to append to`
    )
  }

  const duplicate = icons.find((entry) => entry.mapSec === mapSec)
  if (duplicate) {
    throw new FlyDestinationError(
      `${FLY_ICON_SYMBOL} already draws a fly icon for ${mapSec} on line ` +
        `${lineOf(before, duplicate.start)}, on ${duplicate.regionMapType ?? 'no region map'} and ` +
        `lit by ${duplicate.flag ?? 'no flag'}. A second entry would draw a second sprite over ` +
        `the first.`
    )
  }

  const flag = requireFlagConstant(icon.flag)
  noteFlagDeclaration(rootPath, flag, notes)

  const declaredTypes = readRegionMapTypes(rootPath, notes)
  let regionMapType: string
  if (icon.regionMapType === undefined) {
    regionMapType = declaredTypes[0] ?? 'REGION_MAP_HOENN'
    notes.push(
      `No region map was given, so this entry says ${regionMapType}` +
        (declaredTypes.length > 1
          ? `. This project's ${REGION_MAP_TYPE_ENUM} also declares ` +
            `${declaredTypes.slice(1).join(', ')}; an icon on a map the player is not looking at ` +
            `is never drawn.`
          : `.`)
    )
  } else {
    regionMapType = icon.regionMapType.trim()
    if (!IDENTIFIER.test(regionMapType)) {
      throw new FlyDestinationError(
        `A region map type is a constant, so it must be an identifier, not ` +
          `${JSON.stringify(icon.regionMapType)}`
      )
    }
    if (declaredTypes.length > 0 && !declaredTypes.includes(regionMapType)) {
      throw new FlyDestinationError(
        `This project's ${REGION_MAP_TYPE_ENUM} declares ${declaredTypes.join(', ')}, not ` +
          `${regionMapType}`
      )
    }
  }

  const values = new Map([
    ['regionMapType', regionMapType],
    ['mapsec', mapSec],
    ['flag', flag]
  ])

  const last = icons[icons.length - 1]
  const entryIndent = indentOfLineAt(before, last.start)
  let fieldIndent = `${entryIndent}    `
  let order = [...values.keys()]
  let fieldComma = true
  let canonical = false

  if (last.source.includes('//') || last.source.includes('/*')) {
    notes.push(
      `${FLY_ICON_SYMBOL}'s last entry carries a comment, so the new entry was written to this ` +
        `tool's own layout rather than copied from it.`
    )
  } else {
    const unknown = [...last.fields.keys()].filter((name) => !values.has(name))
    if (unknown.length > 0) {
      throw new FlyDestinationError(
        `${FLY_ICON_SYMBOL}'s entries also set ${unknown.join(', ')}, which this tool has no ` +
          `value for. Adding an entry that leaves those zero would be a guess, so nothing was ` +
          `written.`
      )
    }
    const declared = [...last.fields.keys()]
    order = [...declared, ...order.filter((name) => !declared.includes(name))]
    fieldComma = /,\s*\}$/.test(last.source)
    const spacing = /\n([ \t]*)\.[A-Za-z_]/.exec(last.source)
    if (spacing) {
      fieldIndent = spacing[1]
      canonical = true
    }
  }

  const lines = [`${entryIndent}{`]
  order.forEach((name, at) => {
    const comma = fieldComma || at < order.length - 1 ? ',' : ''
    lines.push(`${fieldIndent}.${name} = ${values.get(name) as string}${comma}`)
  })
  lines.push(`${entryIndent}},`)
  const text = `${lines.join('\n')}\n`

  const lineEnd = lineEndAfter(before, last.end)
  let insertAt: number
  let inserted: string
  if (before.slice(last.end, lineEnd).includes(',')) {
    insertAt = lineEnd
    inserted = text
  } else {
    insertAt = last.end
    inserted = `,\n${text.replace(/\n$/, '')}`
    notes.push(`The last entry carried no trailing comma, so one was added with the new entry.`)
  }

  const after = before.slice(0, insertAt) + inserted + before.slice(insertAt)
  verifyOnlyThisIconAppeared(before, after, mapSec, flag, regionMapType)

  notes.push(
    `An entry here only draws the icon. Whether the cursor may be confirmed on ${mapSec} is ` +
      `${TYPE_FUNCTION}'s answer, and where it lands is ${FLY_TABLE_SYMBOL}'s.`
  )

  return {
    path,
    before,
    after,
    reason: `Draw a fly icon for ${mapSec} on ${regionMapType}, lit by ${flag}`,
    unchanged: false,
    wasCanonical: canonical,
    changes: [
      {
        kind: 'append-entry',
        target: mapSec,
        before: '',
        after: text.trimEnd(),
        line: lineOf(after, insertAt + Math.max(inserted.indexOf('{'), 0))
      }
    ],
    notes
  }
}

function readFlyIcons(source: string): FlyIconSpan[] {
  const body = findDeclarationBody(source, FLY_ICON_SYMBOL)
  if (!body) return []

  const icons: FlyIconSpan[] = []
  for (const part of splitTopLevel(body.text)) {
    if (!part.text.startsWith('{') || !part.text.endsWith('}')) continue

    const fields = new Map<string, string>()
    for (const field of splitTopLevel(part.text.slice(1, -1))) {
      const match = /^\.\s*([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(field.text)
      if (match) fields.set(match[1], match[2].trim())
    }

    icons.push({
      mapSec: fields.get('mapsec') ?? null,
      flag: fields.get('flag') ?? null,
      regionMapType: fields.get('regionMapType') ?? null,
      fields,
      source: part.text,
      start: body.start + part.start,
      end: body.start + part.end
    })
  }

  return icons
}

function publicIcon(icon: FlyIconSpan): FlyIconEntry {
  return {
    mapSec: icon.mapSec,
    flag: icon.flag,
    regionMapType: icon.regionMapType,
    fields: icon.fields,
    source: icon.source
  }
}

/**
 * The `REGION_MAP_*` values this project declares, in declaration order.
 *
 * Read from the header rather than assumed to be `REGION_MAP_HOENN` alone: this
 * project's expansion build declares five, and an entry naming a map the enum
 * does not have is a compile error while an entry naming the *wrong* one is
 * silent.
 */
function readRegionMapTypes(rootPath: string, notes: string[]): string[] {
  let header: string
  try {
    header = readFileSync(join(rootPath, REGION_MAP_HEADER_PATH), 'utf8')
  } catch (cause) {
    notes.push(
      `${REGION_MAP_HEADER_PATH} could not be read (${(cause as Error).message}), so the region ` +
        `map type was taken on trust rather than checked against the enum.`
    )
    return []
  }

  const match = new RegExp(`enum\\s+${REGION_MAP_TYPE_ENUM}\\s*\\{([^}]*)\\}`).exec(
    blankComments(header)
  )
  if (!match) {
    notes.push(
      `${REGION_MAP_HEADER_PATH} declares no enum ${REGION_MAP_TYPE_ENUM} this tool can read, so ` +
        `the region map type was taken on trust.`
    )
    return []
  }

  return splitTopLevel(match[1])
    .map((part) => /^([A-Za-z_]\w*)/.exec(part.text)?.[1] ?? null)
    .filter((name): name is string => name !== null)
}

/* -------------------------------------------------------------------------- */
/* 4. A flag to gate it on                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Renames a spare `FLAG_UNUSED_0x###` slot, keeping its number.
 *
 * **This is a rename, never an insertion, and the distinction is the whole
 * function.** Flags are numbered by the order of their `#define`s and a saved
 * game stores them as a bit array, so inserting a flag renumbers every flag
 * after it: the player's save would report the wrong badges, the wrong story
 * progress and the wrong caught list, all without a crash. Renaming a slot that
 * is already reserved changes nothing but the name.
 *
 * The first spare slot is taken, except where another line in the file refers
 * to it by name — `DAILY_FLAGS_END` is defined as an offset from the last
 * unused daily flag, and renaming that one would silently move the end of the
 * daily block. Those are skipped and named in `notes`.
 */
export function planFlagDeclaration(rootPath: string, name: string, source?: string): FlySetupPlan {
  const path = join(rootPath, FLAGS_PATH)
  const before = readSource(path, FLAGS_PATH, source)
  const notes: string[] = []

  const wanted = name.trim()
  if (!IDENTIFIER.test(wanted)) {
    throw new FlyDestinationError(
      `A flag is a preprocessor name, so it must be an identifier, not ${JSON.stringify(name)}`
    )
  }
  if (!FLAG_CONSTANT.test(wanted)) {
    throw new FlyDestinationError(
      `${wanted} is not a flag name; every flag in ${FLAGS_PATH} is FLAG_*, and the script ` +
        `commands that take one accept nothing else`
    )
  }

  const blanked = blankComments(before)
  const already = new RegExp(`\\b${wanted}\\b`).exec(blanked)
  if (already) {
    throw new FlyDestinationError(
      `${FLAGS_PATH} already has ${wanted}, on line ${lineOf(before, already.index)}: ` +
        `${collapse(lineTextAt(before, already.index))}. Two flags with one name do not compile.`
    )
  }

  const slots = readUnusedFlagSlots(before)
  if (slots.length === 0) {
    throw new FlyDestinationError(
      `${FLAGS_PATH} has no FLAG_UNUSED_0x### slot left to rename. A new flag would have to be ` +
        `inserted, which renumbers every flag after it and invalidates every existing save.`
    )
  }

  let slot: FlagSlot | null = null
  const skipped: string[] = []
  for (const candidate of slots) {
    const reference = [...blanked.matchAll(new RegExp(`\\b${candidate.name}\\b`, 'g'))].find(
      (match) => match.index < candidate.lineStart || match.index >= candidate.lineEnd
    )
    if (!reference) {
      slot = candidate
      break
    }
    skipped.push(`${candidate.name} (line ${lineOf(before, reference.index)} refers to it)`)
  }

  if (!slot) {
    throw new FlyDestinationError(
      `Every FLAG_UNUSED_0x### slot in ${FLAGS_PATH} is referred to by another line — ` +
        `${skipped.join(', ')} — so renaming any of them would change what that line means`
    )
  }

  if (skipped.length > 0) {
    notes.push(
      `Skipped ${skipped.join(', ')}: those slots are named by other lines, which a rename would ` +
        `silently redefine.`
    )
  }

  // The value column the rest of the block lines up on, so a short name keeps
  // it and a long one is reported rather than quietly ragging the file.
  const column = slot.define.length + slot.name.length + slot.gap.length
  const padding = column - slot.define.length - wanted.length
  const gap = padding >= 1 ? ' '.repeat(padding) : ' '
  if (padding < 1) {
    notes.push(
      `${wanted} is longer than the ${slot.name} it replaces, so its value sits one space after ` +
        `the name instead of in the column the block shares. Nothing else moved.`
    )
  }

  let comment = slot.comment
  if (comment.trim() === '// Unused Flag') {
    comment = ''
    notes.push(`Dropped the "// Unused Flag" comment, which this line no longer describes.`)
  }

  const line = `${slot.define}${wanted}${gap}${slot.value}${comment}`
  const after = before.slice(0, slot.lineStart) + line + before.slice(slot.lineEnd)
  verifyOnlyThisFlagMoved(before, after, slot, wanted)

  notes.push(
    `${wanted} is ${slot.value}, exactly what ${slot.name} was. No flag after it moved, so no ` +
      `existing save changes meaning.`
  )
  notes.push(`${slots.length - 1} FLAG_UNUSED_0x### slots left in ${FLAGS_PATH} after this one.`)
  if (/#\s*if\s+IS_FRLG/.test(blanked) && /flags_frlg\.h/.test(blanked)) {
    notes.push(
      `${FLAGS_PATH} splits on IS_FRLG and this slot is in the Emerald arm. A FireRed/LeafGreen ` +
        `build reads constants/flags_frlg.h instead and will not see ${wanted}.`
    )
  }
  notes.push(
    `Declaring ${wanted} does not set it. Something has to \`setflag ${wanted}\` — normally the ` +
      `town's own map script, on the player arriving — or whatever it gates never unlocks. That ` +
      `edit is in the map's scripts, not in any file planned here.`
  )

  return {
    path,
    before,
    after,
    reason: `Rename ${slot.name} to ${wanted}, keeping its value ${slot.value}`,
    unchanged: false,
    wasCanonical: padding >= 1,
    changes: [
      {
        kind: 'rename-flag',
        target: wanted,
        before: slot.text,
        after: line,
        line: lineOf(after, slot.lineStart)
      }
    ],
    notes
  }
}

interface FlagSlot {
  readonly name: string
  /** The value expression exactly as written — `0x20`, or `(START + 0x3F)`. */
  readonly value: string
  /** `#define ` with whatever leading whitespace the line has. */
  readonly define: string
  /** The whitespace between the name and the value. */
  readonly gap: string
  /** The trailing `// ...`, with its leading whitespace, or empty. */
  readonly comment: string
  readonly lineStart: number
  /** Exclusive, and before the newline. */
  readonly lineEnd: number
  readonly text: string
}

function readUnusedFlagSlots(source: string): FlagSlot[] {
  const slots: FlagSlot[] = []
  const pattern =
    /^([ \t]*#[ \t]*define[ \t]+)([A-Za-z_]\w*)([ \t]+)([^\n]*?)([ \t]*\/\/[^\n]*)?$/gm

  for (const match of source.matchAll(pattern)) {
    if (!UNUSED_FLAG_NAME.test(match[2])) continue
    slots.push({
      name: match[2],
      value: match[4],
      define: match[1],
      gap: match[3],
      comment: match[5] ?? '',
      lineStart: match.index,
      lineEnd: match.index + match[0].length,
      text: match[0]
    })
  }

  return slots
}

/* -------------------------------------------------------------------------- */
/* What a section still needs                                                 */
/* -------------------------------------------------------------------------- */

export type FlyRequirementId =
  'tableRow' | 'mapsecTypeCase' | 'unlockFlag' | 'flyIcon' | 'healLocation' | 'regionMapPosition'

export interface FlyRequirement {
  readonly id: FlyRequirementId
  /** Short enough for a checkbox. */
  readonly label: string
  readonly satisfied: boolean
  /** What was actually found, in a sentence — never "invalid" or "missing". */
  readonly detail: string
  /**
   * The exported planner that supplies this, or null when nothing here can.
   *
   * Null is a real answer twice over: for the region map position, which is the
   * sections JSON's business, and for a flag on a section that is deliberately
   * flyable without one.
   */
  readonly planner: string | null
}

export interface FlyableRequirements {
  readonly mapSec: string
  readonly mapSecId: number
  readonly requirements: readonly FlyRequirement[]
  /** Unsatisfied requirements a planner here could supply, in order. */
  readonly missing: readonly FlyRequirementId[]
  /** True when `missing` is empty — everything a planner could do is done. */
  readonly complete: boolean
  /** True when the game would let the player fly here right now. */
  readonly flyable: boolean
  /** What no file in this domain can answer. */
  readonly notes: readonly string[]
}

/**
 * Which parts of a fly destination one section already has, and which it lacks.
 *
 * Pure, and reads nothing: everything it answers is in the table it is handed,
 * which is why the reader gathers `sFlyLocations` and the section rectangle it
 * would otherwise have no use for. A panel showing a five-item checklist for
 * thirty-six towns cannot afford to re-read `region_map.c` thirty-six times,
 * and a checklist computed from a stale second read would disagree with the
 * rows next to it.
 */
export function describeFlyableRequirements(
  table: FlyDestinationTable,
  mapSec: string
): FlyableRequirements {
  const row = table.byMapSec.get(mapSec)
  if (!row) {
    throw new FlyDestinationError(
      `This table has no ${mapSec}; it holds ${table.rows.length} sections, keyed by the names ` +
        `the region map's sections JSON declares`
    )
  }

  const gameWillFly = row.hasMapsecTypeCase && row.notFlyable === null
  const healsOnArrival =
    row.declared && row.healLocation !== NO_HEAL_LOCATION && row.healLocationId !== null

  const requirements: FlyRequirement[] = [
    {
      id: 'tableRow',
      label: `Row in ${FLY_TABLE_SYMBOL}`,
      satisfied: row.declared,
      detail: row.declared
        ? `Flying here lands on ${row.mapId ?? `${row.groupMap}/${row.numberMap}`}` +
          `${row.healLocation === NO_HEAL_LOCATION ? '' : ` at ${row.healLocation}`}.`
        : row.withinArray
          ? `${FLY_TABLE_SYMBOL} leaves this slot empty, so C zero-fills it and the game reads ` +
            `group 0, number 0 — a real map, not a null.`
          : `MAPSEC ${row.mapSecId} is past the ${table.arrayLength} slots ${FLY_TABLE_SYMBOL} ` +
            `has; adding a row extends the array.`,
      planner: row.declared ? null : 'planFlyRowAdd'
    },
    {
      id: 'mapsecTypeCase',
      label: `Case in ${TYPE_FUNCTION}`,
      satisfied: gameWillFly,
      detail: row.hasMapsecTypeCase
        ? (row.notFlyable ?? `${TYPE_FUNCTION} gives it ${row.mapsecType ?? 'a flyable type'}.`)
        : `${TYPE_FUNCTION} never names this section, so it falls to the default and the fly ` +
          `map's A button is refused on it.`,
      planner: gameWillFly ? null : 'planMapsecTypeCase'
    },
    {
      id: 'unlockFlag',
      label: 'Flag that unlocks it',
      satisfied: row.unlockFlag !== null,
      detail:
        row.unlockFlag !== null
          ? `Gated on ${row.unlockFlag}, which a script has to set.`
          : gameWillFly
            ? `No flag gates this section: it is flyable from the start of the game.`
            : `No flag, because nothing in ${TYPE_FUNCTION} decides this section yet. Rename a ` +
              `spare slot and use it in the case.`,
      planner: row.unlockFlag !== null || gameWillFly ? null : 'planFlagDeclaration'
    },
    {
      id: 'flyIcon',
      label: `Icon in ${FLY_ICON_SYMBOL}`,
      satisfied: row.hasFlyIcon,
      detail: row.hasFlyIcon
        ? `Drawn on ${row.iconRegionMapType ?? 'an unstated region map'}, lit by ` +
          `${row.iconFlag ?? 'no flag'}.`
        : `${FLY_ICON_SYMBOL} has no entry, so the fly map draws nothing here even when the ` +
          `cursor can be confirmed on it.`,
      planner: row.hasFlyIcon ? null : 'planFlyLocationAdd'
    },
    {
      id: 'healLocation',
      label: 'Heal location to arrive at',
      satisfied: healsOnArrival,
      detail: !row.declared
        ? `No row, so no heal location is named.`
        : row.healLocation === NO_HEAL_LOCATION
          ? `The row says ${NO_HEAL_LOCATION}, so flying here warps to the map itself. A real ` +
            `destination, but nobody is healed on arrival.`
          : row.healLocationId === null
            ? `The row names ${row.healLocation}, which src/data/heal_locations.json does not ` +
              `declare, so the generated enum will not have it.`
            : `Arrives at ${row.healLocation} (enum value ${row.healLocationId}).`,
      planner: healsOnArrival ? null : 'planHealLocationAdd, in heal-locations.ts'
    },
    {
      id: 'regionMapPosition',
      label: 'Place on the region map',
      satisfied: row.onRegionMap,
      detail: row.onRegionMap
        ? `The sections JSON gives it a rectangle, so the icon has somewhere to be drawn.`
        : `The sections JSON gives this section no x/y, so gRegionMapEntries[${row.mapSecId}] is ` +
          `0,0 at 0x0: the icon lands in the map's top-left corner. GetMapSecIdAt reads the ` +
          `region map's own layout, so the cursor cannot be moved onto a section the layout ` +
          `does not paint either.`,
      planner: null
    }
  ]

  const missing = requirements
    .filter((requirement) => !requirement.satisfied && requirement.planner !== null)
    .map((requirement) => requirement.id)

  const notes = [
    `Nothing in region_map.c, flags.h or heal_locations.json sets a flag. Whatever gates this ` +
      `section still needs a \`setflag\` in a script — normally the town's own map script, on ` +
      `the player arriving — and that edit is outside every planner in this module.`,
    `A rectangle in the sections JSON is not the same as a place on the map. The region map's ` +
      `layout has to paint this section's id onto real tiles too, or GetMapSecIdAt never returns ` +
      `it and the cursor can never reach the icon.`
  ]

  return {
    mapSec: row.mapSec,
    mapSecId: row.mapSecId,
    requirements,
    missing,
    complete: missing.length === 0,
    flyable: gameWillFly && row.declared,
    notes
  }
}

/* -------------------------------------------------------------------------- */
/* Shared refusals and small text surgery                                     */
/* -------------------------------------------------------------------------- */

function readSource(path: string, relative: string, source?: string): string {
  if (source !== undefined) return source
  try {
    return readFileSync(path, 'utf8')
  } catch (cause) {
    throw new FlyDestinationError(`Could not read ${relative}: ${(cause as Error).message}`)
  }
}

function requireSection(
  sections: RegionMapSectionIndex,
  mapSec: string
): { id: number; symbol: string } {
  const section = sections.bySymbol.get(mapSec)
  if (!section) {
    throw new FlyDestinationError(
      `This project declares no ${mapSec}; the region map's sections JSON holds ` +
        `${sections.sections.length} sections and is the only source of MAPSEC names`
    )
  }
  return section
}

function requireFlagConstant(value: string): string {
  const trimmed = value.trim()
  if (!IDENTIFIER.test(trimmed)) {
    throw new FlyDestinationError(
      `A flag is a constant, so it must be an identifier, not ${JSON.stringify(value)}`
    )
  }
  if (!FLAG_CONSTANT.test(trimmed)) {
    throw new FlyDestinationError(
      `${trimmed} is not a flag constant; FlagGet and every script command that takes a flag ` +
        `take FLAG_*`
    )
  }
  return trimmed
}

/**
 * Whether the flag exists yet — a note, never a refusal.
 *
 * The normal way to use these planners is to plan all of them against the
 * unedited project and apply the set together, so at planning time the flag is
 * routinely undeclared and refusing would block the very workflow this exists
 * for. It is still worth saying out loud, because the alternative to a note is
 * a build error twenty minutes later.
 */
function noteFlagDeclaration(rootPath: string, flag: string, notes: string[]): void {
  let source: string
  try {
    source = readFileSync(join(rootPath, FLAGS_PATH), 'utf8')
  } catch {
    notes.push(`${FLAGS_PATH} could not be read, so whether ${flag} is declared is unknown.`)
    return
  }
  if (new RegExp(`\\b${flag}\\b`).test(blankComments(source))) return
  notes.push(
    `${FLAGS_PATH} does not declare ${flag} yet. planFlagDeclaration renames a spare slot to it; ` +
      `without that this will not compile.`
  )
}

function lineStartAt(source: string, offset: number): number {
  return source.lastIndexOf('\n', offset - 1) + 1
}

/** The offset just past the newline ending the line `offset` is on. */
function lineEndAfter(source: string, offset: number): number {
  const newline = source.indexOf('\n', offset)
  return newline === -1 ? source.length : newline + 1
}

function indentOfLineAt(source: string, offset: number): string {
  const start = lineStartAt(source, offset)
  return /^[ \t]*/.exec(source.slice(start, lineEndAfter(source, offset)))?.[0] ?? ''
}

function lineTextAt(source: string, offset: number): string {
  const start = lineStartAt(source, offset)
  const newline = source.indexOf('\n', offset)
  return source.slice(start, newline === -1 ? source.length : newline)
}

/* -------------------------------------------------------------------------- */
/* Verifying that each insertion did only what it said                        */
/* -------------------------------------------------------------------------- */

/**
 * That the row was added and no other row changed or moved.
 *
 * Same shape as `verifyOnlyThisRowMoved`, and for the same reason: the produced
 * text is re-parsed rather than trusted, so a splice that landed on the wrong
 * offset is caught here instead of in somebody's build.
 */
function verifyOnlyThisRowAppeared(before: string, after: string, mapSec: string): void {
  const was = readDesignatedArray(before, FLY_TABLE_SYMBOL)
  const now = readDesignatedArray(after, FLY_TABLE_SYMBOL)

  if (!now.has(mapSec) || now.size !== was.size + 1) {
    throw new FlyDestinationError(
      `Adding ${mapSec} to ${FLY_TABLE_SYMBOL} produced ${now.size} rows from ${was.size}; the ` +
        `edit was discarded rather than written`
    )
  }

  const wasKeys = [...was.keys()]
  const nowKeys = [...now.keys()].filter((key) => key !== mapSec)
  if (wasKeys.some((key, at) => key !== nowKeys[at])) {
    throw new FlyDestinationError(
      `Adding ${mapSec} reordered ${FLY_TABLE_SYMBOL}; the edit was discarded rather than written`
    )
  }
  for (const key of wasKeys) {
    if (was.get(key)?.text !== now.get(key)?.text) {
      throw new FlyDestinationError(
        `Adding ${mapSec} would also have changed the row for ${key}; the edit was discarded ` +
          `rather than written`
      )
    }
  }
}

function verifyOnlyThisCaseAppeared(
  before: string,
  after: string,
  mapSec: string,
  expression: string
): void {
  const body = functionBody(after, TYPE_FUNCTION)
  if (body === null) {
    throw new FlyDestinationError(
      `Adding a case for ${mapSec} left ${TYPE_FUNCTION} unreadable; the edit was discarded ` +
        `rather than written`
    )
  }

  const was = readSwitchReturns(functionBody(before, TYPE_FUNCTION) ?? '')
  const now = readSwitchReturns(body)

  if (collapse(now.cases.get(mapSec) ?? '') !== collapse(expression)) {
    throw new FlyDestinationError(
      `Adding a case for ${mapSec} did not produce the expression it planned; the edit was ` +
        `discarded rather than written`
    )
  }
  if (now.cases.size !== was.cases.size + 1 || now.fallback !== was.fallback) {
    throw new FlyDestinationError(
      `Adding a case for ${mapSec} changed ${TYPE_FUNCTION}'s other cases; the edit was ` +
        `discarded rather than written`
    )
  }
  for (const [key, value] of was.cases) {
    if (now.cases.get(key) !== value) {
      throw new FlyDestinationError(
        `Adding a case for ${mapSec} would also have changed the case for ${key}; the edit was ` +
          `discarded rather than written`
      )
    }
  }
}

function verifyOnlyThisIconAppeared(
  before: string,
  after: string,
  mapSec: string,
  flag: string,
  regionMapType: string
): void {
  const was = readFlyIcons(before)
  const now = readFlyIcons(after)

  if (now.length !== was.length + 1) {
    throw new FlyDestinationError(
      `Adding a fly icon for ${mapSec} produced ${now.length} entries from ${was.length}; the ` +
        `edit was discarded rather than written`
    )
  }
  for (let index = 0; index < was.length; index += 1) {
    if (was[index].source !== now[index].source) {
      throw new FlyDestinationError(
        `Adding a fly icon for ${mapSec} would also have changed the entry for ` +
          `${was[index].mapSec ?? `position ${index}`}; the edit was discarded rather than written`
      )
    }
  }

  const added = now[now.length - 1]
  if (added.mapSec !== mapSec || added.flag !== flag || added.regionMapType !== regionMapType) {
    throw new FlyDestinationError(
      `The fly icon this wrote for ${mapSec} does not read back as what it planned; the edit was ` +
        `discarded rather than written`
    )
  }
}

function verifyOnlyThisFlagMoved(
  before: string,
  after: string,
  slot: FlagSlot,
  wanted: string
): void {
  const left = before.split('\n')
  const right = after.split('\n')
  if (left.length !== right.length) {
    throw new FlyDestinationError(
      `Renaming ${slot.name} changed the line count of ${FLAGS_PATH}; the edit was discarded ` +
        `rather than written`
    )
  }

  const moved = left.map((_, at) => at).filter((at) => left[at] !== right[at])
  if (moved.length !== 1) {
    throw new FlyDestinationError(
      `Renaming ${slot.name} changed ${moved.length} lines of ${FLAGS_PATH}; the edit was ` +
        `discarded rather than written`
    )
  }

  const line = right[moved[0]]
  if (!new RegExp(`#\\s*define\\s+${wanted}\\b`).test(line) || !line.includes(slot.value)) {
    throw new FlyDestinationError(
      `Renaming ${slot.name} to ${wanted} did not produce a define with its old value ` +
        `${slot.value}; the edit was discarded rather than written`
    )
  }
  if (readUnusedFlagSlots(after).length !== readUnusedFlagSlots(before).length - 1) {
    throw new FlyDestinationError(
      `Renaming ${slot.name} did not consume exactly one spare slot; the edit was discarded ` +
        `rather than written`
    )
  }
}
