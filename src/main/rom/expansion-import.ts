import { projectWrites } from '../project-build/coordination'
import { createHash } from 'node:crypto'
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
  readRegionMapSections,
  readTilesetPair,
  sectionNameForMap,
  type BgEvent,
  type MapDescriptor,
  type MapEvents,
  type MapLayout,
  type WarpEvent
} from '@gen3/rom-maps'
import {
  emitBlockData,
  emitIndexedPng,
  emitJascPalette,
  emitJson,
  listTilesets,
  planEmit,
  planRegionSection,
  planScriptInclude,
  mintNames,
  readLegacyMap,
  writeLegacyMap,
  type EmitFile,
  type LegacyMap,
  type LegacyName,
  type SymbolRegistry,
  tilesetAnimationSymbol,
  writeEmit,
  type EmitReport
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Bringing a map out of a ROM and into a source project.
 *
 * This is the half of the bridge that faces the ROM, and it is the only place
 * in the backend where both kinds of document are open at once. Everything it
 * produces goes through `EmitFile`, so an import can be shown before any of it
 * lands — a half-written map is worse than none, because the project is then
 * neither what it was nor what it was meant to become.
 *
 * **Numbers become names here, and that is the substance of it.** A ROM stores
 * `graphics_id: 7`; a project wants `OBJ_EVENT_GFX_TWIN`. The naming goes
 * through the *project's* own registry rather than a table carried along —
 * which means an import lands in the vocabulary of the project receiving it,
 * including any constants it has that the ROM never knew about.
 *
 * Where no name exists, the number is written as-is. It builds, it is visibly a
 * number rather than a symbol meaning something else, and it marks the spot for
 * whoever reads the file next.
 */

export interface ImportPlan {
  readonly files: readonly EmitFile[]
  /** What the map is called in the project, minted or recalled. */
  readonly names: LegacyName
  /** True when this map had never been imported before. */
  readonly minted: boolean
  readonly ledger: LegacyMap
  readonly notes: readonly string[]
}

export class ImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImportError'
  }
}

/**
 * Plans the import of one map, writing nothing.
 *
 * The ledger comes back changed rather than saved, so a caller that decides not
 * to write the files does not leave a name minted for a map that was never
 * imported — which would then be skipped on the next attempt.
 */
export interface MapImportOptions {
  /**
   * What to name a freshly imported tileset after, instead of this map.
   *
   * A ROM carries no tileset names, so one is minted from the map that brings
   * it in. That is right for an import and wrong for an *update*, which throws
   * the minted map away and keeps the project's own — leaving a layout pointing
   * at `gTileset_ExampleTown_2Secondary` for a map called `PetalburgCity_Gym`
   * that no longer exists. The symbol survives, the tileset files do not, and
   * the failure is an undefined reference at link time with nothing to say
   * where it came from.
   */
  readonly tilesetBase?: string
}

export function planMapImport(
  rom: RomImage,
  romPath: string,
  session: ExpansionDocumentSession,
  group: number,
  number: number,
  options: MapImportOptions = {}
): ImportPlan {
  const profile = EMERALD_US_MAP_PROFILE
  const index = readMapIndex(rom, profile)
  const descriptor = index.maps.find(
    (candidate) => candidate.key.group === group && candidate.key.number === number
  )
  if (!descriptor) throw new ImportError(`The ROM has no map at ${group}.${number}`)

  const layouts = readMapLayoutTable(rom, profile)
  const layout = layoutForMap(layouts, descriptor.header)
  if (!layout) {
    throw new ImportError(
      `Map ${group}.${number} names layout ${descriptor.header.layoutId}, which the ROM does not have`
    )
  }

  const sections = readRegionMapSections(rom, profile)
  const preferred = sectionNameForMap(sections, descriptor.header) ?? ''

  const romSha1 = createHash('sha1').update(readFileSync(romPath)).digest('hex')
  const minting = mintNames(readLegacyMap(romPath, romSha1), session.symbols, {
    key: `${group}.${number}`,
    preferred
  })

  const notes: string[] = []
  const files: EmitFile[] = []
  const names = minting.names

  // Said loudly, because it is the one decision here a person would want to
  // overrule. The ROM calls this map something the project has already given to
  // a different map — usually one of the FireRed maps expansion ships, which
  // own the unsuffixed `MAP_ROUTE1`-style constants.
  if (minting.wanted) {
    notes.push(
      `This map wants to be called ${minting.wanted}, but ${idFor(minting.wanted)} already belongs ` +
        `to another map in this project; it is being imported as ${names.directory}`
    )
  }

  const resolvedLayout = resolveLayout(descriptor.header, names, minting.ledger, notes)
  emitLayout(rom, profile, layout, resolvedLayout, files, notes)

  const tilesets = resolveTilesets(
    options.tilesetBase,
    rom,
    profile,
    layout,
    names,
    resolvedLayout.ledger,
    session,
    notes
  )
  emitTilesets(rom, profile, layout, tilesets, files, notes)
  files.push({
    path: `data/maps/${names.directory}/map.json`,
    contents: emitJson(
      mapDocument(rom, descriptor, session.symbols, names, resolvedLayout, tilesets.ledger, notes)
    )
  })
  files.push({
    path: `data/maps/${names.directory}/scripts.inc`,
    // Every map header points at a scripts symbol, so an imported map needs
    // one even with nothing in it — without this the link fails on
    // `undefined reference to ExampleTown_MapScripts`. An empty table is the
    // honest content: the ROM's scripts are pointers and do not convert.
    contents: `${names.directory}_MapScripts::\n\t.byte 0\n`
  })
  files.push(...registrations(session, layout, names, resolvedLayout, tilesets, notes))
  files.push(...tilesetDeclarations(session, tilesets, notes))

  // Notes are deduplicated because they are written per record and read per
  // import: eight signs with the same unnamed facing produced eight identical
  // lines, which buries the one note that is actually about this map.
  return {
    files,
    names,
    minted: minting.minted,
    ledger: tilesets.ledger,
    notes: [...new Set(notes)]
  }
}

/** Writes a planned import and records the names it used. */
export function commitMapImport(
  romPath: string,
  session: ExpansionDocumentSession,
  plan: ImportPlan,
  options: { readonly overwrite?: boolean } = {}
): EmitReport {
  return projectWrites.writeSync(session.rootPath, 'commitMapImport', () => {
    const undoable = planEmit(session.rootPath, `Import ${plan.names.directory}`, plan.files)

    // Throws before writing anything if a `create` file is in the way, and rolls
    // every file back if one write fails part-way. That is what makes saving the
    // ledger afterwards correct rather than merely conventional: the files either
    // all landed or none did, so a ledger written here can never claim a name for
    // a map that is not on disk, and a failure can never leave files on disk that
    // no ledger names.
    const report = writeEmit(session.rootPath, plan.files, options)
    writeLegacyMap(romPath, plan.ledger)

    // Recorded on the session's undo stack, so an import can be taken back the
    // way any other edit can. Captured *before* the write — `planEmit` reads what
    // each destination held — and pushed after, because a write that threw is
    // already rolled back and has nothing to undo.
    //
    // The ledger is deliberately not part of it. Undoing the files and keeping
    // the minted names is the right asymmetry: re-importing then recalls the same
    // name instead of minting a second one beside the first.
    session.record(undoable)
    session.invalidate()
    return report
  })
}

/**
 * The two index files that make an imported map exist as far as the build is
 * concerned.
 *
 * Everything else an import writes is a new file in a new directory. These two
 * already exist and hold every other map, so they are rewritten rather than
 * created — read, one entry added, re-emitted whole in the form the project
 * already uses.
 *
 * A map absent from these is invisible: it builds nothing, appears in no list,
 * and looks from the outside exactly like an import that silently failed. That
 * is why they are part of the plan rather than a follow-up step somebody has to
 * remember.
 */
/**
 * One tileset per ROM tileset, not one per importing map.
 *
 * A tileset in a ROM is an address, and dozens of maps point at the same one.
 * Emitting a private copy per map is correct for the first map and wrong by the
 * second: twenty maps sharing a primary become twenty copies of it, and editing
 * one leaves the other nineteen on the old version. That is the failure that
 * makes an imported project unmaintainable rather than merely large.
 *
 * So the ledger keys tilesets by their ROM address, the same way it keys maps by
 * `group.number`. The first map to import a tileset names it and emits it; every
 * map after finds it already there and just points at it.
 */
interface ResolvedTilesets {
  readonly primary: TilesetSlot | null
  readonly secondary: TilesetSlot | null
  readonly ledger: LegacyMap
}

interface TilesetSlot {
  /** `gTileset_ExampleTown`. */
  readonly symbol: string
  /** `primary/example_town`, under `data/tilesets`. */
  readonly directory: string
  readonly isSecondary: boolean
  /** False when an earlier import already emitted this tileset. */
  readonly fresh: boolean
  /** The ROM's animation callback pointer, Thumb bit and all. */
  readonly callback: number
}

function resolveTilesets(
  /** Overrides the name minted from the map; see `MapImportOptions`. */
  tilesetBase: string | undefined,
  rom: RomImage,
  profile: typeof EMERALD_US_MAP_PROFILE,
  layout: MapLayout,
  names: LegacyName,
  ledger: LegacyMap,
  session: ExpansionDocumentSession,
  notes: string[]
): ResolvedTilesets {
  const pair = readTilesetPair(rom, layout, profile)
  let current = ledger
  const slots: (TilesetSlot | null)[] = []

  // Third namespace, same trap as maps and layouts. A tileset symbol is minted
  // from the map's directory, and `data/tilesets` already holds 152 of them —
  // `gTileset_InsideOfTruck` among names a map directory could produce. Minting
  // onto one is worse than a duplicate: `appendInRegion` finds the symbol
  // already declared and adds nothing, so the map points at *that* tileset and
  // the imported tiles sit orphaned on disk. It builds. It draws the wrong map.
  const declared = new Set(listTilesets(session.rootPath).keys())
  const ours = new Set(Object.values(ledger.tilesets))
  const symbolTaken = (symbol: string): boolean => declared.has(symbol) && !ours.has(symbol)

  for (const [role, graphics] of [
    ['primary', pair.primary],
    ['secondary', pair.secondary]
  ] as const) {
    if (!graphics) {
      notes.push(`This map's ${role} tileset could not be read from the ROM`)
      slots.push(null)
      continue
    }

    const key = `0x${graphics.tileset.address.toString(16)}`
    const recorded = current.tilesets[key]
    // Trusted only if the project still declares it. A ledger entry naming a
    // symbol nothing declares sends a layout at a tileset that does not exist,
    // and the failure is an undefined reference at link time pointing at a
    // name rather than at the sidecar that invented it. This project's ledger
    // holds eight such entries — `gTileset_ExampleTown_2Secondary` among them,
    // where the tileset on disk is `gTileset_ExampleTownSecondary` — left behind
    // when an earlier import resolved a collision differently from what it
    // recorded. Re-minting is the recoverable answer; reusing is not.
    const known = recorded !== undefined && declared.has(recorded) ? recorded : undefined
    if (recorded !== undefined && known === undefined) {
      notes.push(
        `The ledger names ${recorded} for this tileset, which this project does not declare; importing it again`
      )
    }
    if (known) {
      notes.push(`Reused ${known}, already imported by an earlier map`)
      slots.push({
        symbol: known,
        directory: `${role}/${snake(known.replace(/^gTileset_/, ''))}`,
        isSecondary: role === 'secondary',
        fresh: false,
        callback: graphics.tileset.callback
      })
      continue
    }

    // Named after the map that imported it first, because a ROM has no name to
    // carry across. Later maps sharing it inherit that name, which will read
    // oddly and is honest: it says which map brought it in.
    const named = tilesetBase ?? names.directory
    const base = role === 'primary' ? named : `${named}Secondary`
    let symbol = `gTileset_${base}`
    for (let suffix = 2; symbolTaken(symbol); suffix += 1) {
      symbol = `gTileset_${base}_${suffix}`
    }
    if (symbol !== `gTileset_${base}`) {
      notes.push(`gTileset_${base} is already declared by another tileset; this one is ${symbol}`)
    }
    current = { ...current, tilesets: { ...current.tilesets, [key]: symbol } }
    slots.push({
      symbol,
      directory: `${role}/${snake(base)}`,
      isSecondary: role === 'secondary',
      fresh: true,
      callback: graphics.tileset.callback
    })
  }

  return { primary: slots[0] ?? null, secondary: slots[1] ?? null, ledger: current }
}

export interface ResolvedLayout {
  /** `LAYOUT_EXAMPLE_TOWN` — what `map.json` names. */
  readonly id: string
  /** The directory under `data/layouts/` holding `map.bin` and `border.bin`. */
  readonly directory: string
  /** True when an earlier import already brought this layout in. */
  readonly reused: boolean
  readonly ledger: LegacyMap
}

/**
 * One layout per ROM layout, not one per map that uses it.
 *
 * The same argument as the tileset dedup, for the other thing a ROM shares.
 * Emerald's map headers name a layout by index, and several maps naming one
 * index are the same map grid: every Pokémon Center interior in the game is one
 * layout used a dozen times. Giving each importing map a private copy is
 * correct once and wrong from the second map on — editing the Center's floor
 * would then fix one town and leave eleven on the old version.
 *
 * The ledger has had a slot for this since it was written and nothing filled
 * it, so a project imported before this change has an empty `layouts` map and
 * simply mints as it goes. There is nothing to migrate.
 *
 * The layout id is derived from the directory rather than stored, the same way
 * minting derives it, so the two can never disagree about what a directory is
 * called.
 */
function resolveLayout(
  header: MapDescriptor['header'],
  names: LegacyName,
  ledger: LegacyMap,
  notes: string[]
): ResolvedLayout {
  const key = String(header.layoutId)
  const known = ledger.layouts[key]

  if (known) {
    notes.push(`Reused layout ${known}, already imported by an earlier map`)
    return { id: `LAYOUT_${screamingOf(known)}`, directory: known, reused: true, ledger }
  }

  return {
    id: names.layoutId ?? `LAYOUT_${screamingOf(names.directory)}`,
    directory: names.directory,
    reused: false,
    ledger: { ...ledger, layouts: { ...ledger.layouts, [key]: names.directory } }
  }
}

function registrations(
  session: ExpansionDocumentSession,
  layout: MapLayout,
  names: LegacyName,
  resolved: ResolvedLayout,
  tilesets: ResolvedTilesets,
  notes: string[]
): EmitFile[] {
  const files: EmitFile[] = []

  const groups = JSON.parse(
    readFileSync(join(session.rootPath, 'data/maps/map_groups.json'), 'utf8')
  ) as Record<string, unknown>

  const order = groups.group_order
  if (!Array.isArray(order) || order.length === 0) {
    throw new ImportError('map_groups.json has no group_order to add to')
  }

  // Imported into the first group, which is towns and routes. A group is a
  // choice about where a map belongs in the game, not a fact recoverable from
  // the ROM — the ROM's own grouping is about its table layout — so this puts
  // it somewhere reachable and says so rather than inventing a new group.
  const targetGroup = String(order[0])
  const members = groups[targetGroup]
  if (!Array.isArray(members)) {
    throw new ImportError(`map_groups.json has no member list for ${targetGroup}`)
  }

  if (!members.includes(names.directory)) {
    members.push(names.directory)
    notes.push(`Added to map group ${targetGroup}; move it if it belongs elsewhere`)
  }
  files.push({ path: 'data/maps/map_groups.json', contents: emitJson(groups), mode: 'rewrite' })

  const layoutIndex = JSON.parse(
    readFileSync(join(session.rootPath, 'data/layouts/layouts.json'), 'utf8')
  ) as Record<string, unknown>

  const declared = layoutIndex.layouts
  if (!Array.isArray(declared)) throw new ImportError('layouts.json has no layouts array')

  // Skipped when the layout was reused: the entry is already there, pointing at
  // the directory the first importing map wrote.
  //
  // If it is there and this import did *not* reuse it, the id belongs to some
  // other map and silently skipping would leave this map pointing at that map's
  // block data. `mintNames` avoids ever choosing such an id, so reaching here
  // means the project changed under us — worth refusing over.
  const clash = declared.find((entry) => (entry as Record<string, unknown>).id === resolved.id) as
    Record<string, unknown> | undefined
  const ownsIt =
    clash !== undefined &&
    String(clash.blockdata_filepath) === `data/layouts/${resolved.directory}/map.bin`
  if (clash && !resolved.reused && !ownsIt) {
    throw new ImportError(
      `${resolved.id} is already declared, pointing at ${String(clash.blockdata_filepath)}. ` +
        `Importing this map would make it use that layout instead of its own.`
    )
  }

  if (!declared.some((entry) => (entry as Record<string, unknown>).id === resolved.id)) {
    declared.push({
      id: resolved.id,
      name: `${resolved.directory}_Layout`,
      width: layout.width,
      height: layout.height,
      border_width: 2,
      border_height: 2,
      primary_tileset: tilesets.primary?.symbol ?? '',
      secondary_tileset: tilesets.secondary?.symbol ?? '',
      border_filepath: `data/layouts/${resolved.directory}/border.bin`,
      blockdata_filepath: `data/layouts/${resolved.directory}/map.bin`
    })
  }
  files.push({
    path: 'data/layouts/layouts.json',
    contents: emitJson(layoutIndex),
    mode: 'rewrite'
  })
  // Shared with `planMapCreate`, so both agree on what an unplaced section
  // looks like. The note is here rather than in the package because only an
  // import has a list of notes to put it in.
  const section = `MAPSEC_${screamingOf(names.directory)}`
  const placement = planRegionSection(
    session.rootPath,
    section,
    names.directory.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toUpperCase()
  )
  if (placement.length > 0) {
    notes.push(`Added ${section} with no place on the region map yet; place it where it belongs`)
  }
  files.push(...placement)
  files.push(...planScriptInclude(session.rootPath, names.directory))

  return files
}

/**
 * The C that makes an imported tileset a symbol a layout can name.
 *
 * A tileset is four files on disk and a declaration that ties them together;
 * without the second, `layouts.json` names a `gTileset_*` nothing defines and
 * the build stops at the link. These three files already exist and belong to
 * upstream, so the import appends inside a marked region rather than rewriting
 * them — the Tier 2 shape from the ownership rules.
 *
 * Appending is idempotent by symbol: a second import of the same map finds its
 * own declaration already there and adds nothing.
 */
function tilesetDeclarations(
  session: ExpansionDocumentSession,
  tilesets: ResolvedTilesets,
  notes: string[]
): EmitFile[] {
  // Both roles append to the same three files, so their additions are folded
  // together before anything is emitted. Emitting one `EmitFile` per role per
  // path instead looks right and is not: the writer sees the second as already
  // present, skips it, and the secondary tileset's declarations are silently
  // dropped. Found by a test asserting nothing was skipped.
  const declarations = new Map<string, string>()

  for (const slot of [tilesets.primary, tilesets.secondary]) {
    // A tileset an earlier import declared is already in the C. Declaring it
    // again would define the same symbol twice and stop the link.
    if (!slot || !slot.fresh) continue

    const symbol = slot.symbol.replace(/^gTileset_/, '')
    const animation = tilesetAnimationSymbol(slot.callback)
    if (slot.callback !== 0 && animation === null) {
      notes.push(
        `This tileset animates through 0x${slot.callback.toString(16)}, which is not one of ` +
          `Emerald's own animation functions; it was imported without animation`
      )
    }

    for (const part of declarationParts(symbol, slot.directory, slot.isSecondary, animation)) {
      const base =
        declarations.get(part.path) ?? readFileSync(join(session.rootPath, part.path), 'utf8')
      declarations.set(part.path, appendInRegion(base, symbol, part.addition))
    }
  }

  return [...declarations].map(([path, contents]) => ({ path, contents, mode: 'rewrite' as const }))
}

function declarationParts(
  symbol: string,
  directory: string,
  isSecondary: boolean,
  animation: string | null
): { readonly path: string; readonly addition: string }[] {
  const parts: { readonly path: string; readonly addition: string }[] = [
    {
      path: 'src/data/tilesets/graphics.h',
      addition: [
        `const u32 gTilesetTiles_${symbol}[] = INCGFX_U32("data/tilesets/${directory}/tiles.png", ".4bpp");`,
        `const u16 gTilesetPalettes_${symbol}[][16] =`,
        '{',
        ...Array.from(
          { length: 16 },
          (_, slot) =>
            `    INCGFX_U16("data/tilesets/${directory}/palettes/${String(slot).padStart(2, '0')}.pal", ".gbapal"),`
        ),
        '};'
      ].join('\n')
    },
    {
      path: 'src/data/tilesets/metatiles.h',
      addition: [
        `const u16 gMetatiles_${symbol}[] = INCBIN_U16("data/tilesets/${directory}/metatiles.bin");`,
        `const u16 gMetatileAttributes_${symbol}[] = INCBIN_U16("data/tilesets/${directory}/metatile_attributes.bin");`
      ].join('\n')
    },
    {
      path: 'src/data/tilesets/headers.h',
      addition: [
        `const struct Tileset gTileset_${symbol} =`,
        '{',
        '    .isCompressed = FALSE,',
        `    .isSecondary = ${isSecondary ? 'TRUE' : 'FALSE'},`,
        `    .tiles = gTilesetTiles_${symbol},`,
        `    .palettes = gTilesetPalettes_${symbol},`,
        `    .metatiles = gMetatiles_${symbol},`,
        `    .metatileAttributes = gMetatileAttributes_${symbol},`,
        `    .callback = ${animation ?? 'NULL'},`,
        '};'
      ].join('\n')
    }
  ]

  return parts
}

const REGION_START = '// GEN3_STUDIO_BEGIN imported tilesets'
const REGION_END = '// GEN3_STUDIO_END imported tilesets'

/**
 * Adds a block to the tool's own region of a file upstream owns.
 *
 * The region is created at the end on first use and appended to after. Keyed on
 * the symbol so re-importing a map does not declare its tileset twice — which
 * would build until the linker met the second definition.
 */
function appendInRegion(source: string, symbol: string, addition: string): string {
  if (
    new RegExp(
      `\\bgTileset_${symbol}\\b|\\bgTilesetTiles_${symbol}\\b|\\bgMetatiles_${symbol}\\b`
    ).test(source)
  ) {
    return source
  }

  const block = `\n${addition}\n`
  const end = source.indexOf(REGION_END)
  if (end >= 0) return `${source.slice(0, end)}${block}${source.slice(end)}`

  return `${source.trimEnd()}\n\n${REGION_START}\n${block}${REGION_END}\n`
}

/** `ExampleTown` → `MAP_EXAMPLE_TOWN`, for saying which constant was taken. */
function idFor(directory: string): string {
  return `MAP_${screamingOf(directory)}`
}

/** `ExampleTown` → `EXAMPLE_TOWN`. */
function screamingOf(directory: string): string {
  return directory
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toUpperCase()
}

function emitLayout(
  rom: RomImage,
  profile: typeof EMERALD_US_MAP_PROFILE,
  layout: MapLayout,
  resolved: ResolvedLayout,
  files: EmitFile[],
  notes: string[]
): void {
  // A reused layout is already on disk and may have been edited since. Emitting
  // it again would silently revert whoever changed it.
  if (resolved.reused) return

  const grid = readMapGrid(rom, layout).grid
  const border = readMapBorder(rom, layout, profile).grid

  if (!grid) throw new ImportError("This map's grid could not be read from the ROM")
  if (!border) notes.push("This map's border could not be read; a blank one was written")

  files.push({
    path: `data/layouts/${resolved.directory}/map.bin`,
    contents: emitBlockData(grid.cells)
  })
  files.push({
    path: `data/layouts/${resolved.directory}/border.bin`,
    // A 2x2 of metatile zero, which is what a border with nothing in it is.
    contents: emitBlockData(border ? border.cells : new Uint16Array(4))
  })
}

/**
 * The map's two tilesets, as directories a project can build.
 *
 * Named after the map rather than after whatever the ROM called them, because
 * the ROM does not call them anything — a tileset there is an address. A map
 * that shares a tileset with fifty others therefore gets its own copy, which is
 * wasteful and correct: sharing is a decision to make deliberately once the
 * content is in, not one to infer from two maps having the same pointer.
 */
function emitTilesets(
  rom: RomImage,
  profile: typeof EMERALD_US_MAP_PROFILE,
  layout: MapLayout,
  tilesets: ResolvedTilesets,
  files: EmitFile[],
  notes: string[]
): void {
  const pair = readTilesetPair(rom, layout, profile)

  for (const [graphics, slot] of [
    [pair.primary, tilesets.primary],
    [pair.secondary, tilesets.secondary]
  ] as const) {
    // Already on disk from an earlier import. Re-emitting would overwrite a
    // tileset somebody may have edited since, on behalf of a map that merely
    // uses it.
    if (!graphics || !slot || !slot.fresh) continue

    const directory = `data/tilesets/${slot.directory}`

    const metatiles = readAt(rom, graphics.tileset.metatiles, graphics.metatileCount * 16)
    const attributes = readAt(rom, graphics.tileset.metatileAttributes, graphics.metatileCount * 2)
    if (!metatiles || !attributes) {
      notes.push(`${slot.symbol} has metatiles the ROM could not resolve`)
      continue
    }

    files.push({ path: `${directory}/metatiles.bin`, contents: metatiles })
    files.push({ path: `${directory}/metatile_attributes.bin`, contents: attributes })

    for (let palette = 0; palette < 16; palette += 1) {
      const start = palette * 32
      if (start + 32 > graphics.palettes.length) break
      files.push({
        path: `${directory}/palettes/${String(palette).padStart(2, '0')}.pal`,
        contents: emitJascPalette(graphics.palettes.subarray(start, start + 32))
      })
    }

    files.push({
      path: `${directory}/tiles.png`,
      contents: emitIndexedPng(graphics.tiles, graphics.palettes.subarray(0, 32))
    })
  }
}

/** Bytes at a GBA pointer, or null when it does not land inside this ROM. */
function readAt(rom: RomImage, pointer: number, length: number): Uint8Array | null {
  const space = new GbaAddressSpace(rom.size)
  const offset = space.tryToOffset(pointer)
  if (offset === null || offset + length > rom.size) return null
  return rom.readBytes(offset, length)
}

function mapDocument(
  rom: RomImage,
  descriptor: MapDescriptor,
  registry: SymbolRegistry,
  names: LegacyName,
  resolved: ResolvedLayout,
  ledger: LegacyMap,
  notes: string[]
): Record<string, unknown> {
  const header = descriptor.header
  const events = readMapEvents(rom, header)

  return {
    id: names.id,
    name: names.directory,
    layout: resolved.id,
    music: named(registry, 'MUS_', header.music, notes, 'music'),
    region_map_section: `MAPSEC_${screamingOf(names.directory)}`,
    // `cave` in the ROM's own vocabulary; `requires_flash` in the project's.
    // Same byte, and it is the flash-needed flag either way.
    requires_flash: header.cave !== 0,
    weather: named(registry, 'WEATHER_', header.weather, notes, 'weather'),
    map_type: named(registry, 'MAP_TYPE_', header.mapType, notes, 'map type'),
    allow_cycling: header.allowCycling === true,
    allow_escaping: header.allowEscaping === true,
    allow_running: header.allowRunning === true,
    show_map_name: header.showMapName === true,
    battle_scene: named(registry, 'MAP_BATTLE_SCENE_', header.battleType, notes, 'battle scene'),
    // Connections are deliberately empty. A neighbour is another map that may
    // not be imported yet, and a dangling reference stops the project building
    // — so they are relinked once both ends exist, not guessed at now.
    connections: [],
    object_events: objectEvents(events, registry, notes),
    warp_events: warpEvents(events, ledger, notes),
    coord_events: coordEvents(events),
    bg_events: bgEvents(events, registry, notes)
  }
}

/**
 * Where each warp goes, in the names the project uses.
 *
 * Warps are the one event kind that carries no script, so unlike an object
 * there is nothing here that fails to convert — a warp is a position and a
 * destination, and both survive the trip. What can be missing is the *other
 * map*: a destination that has not been imported yet has no constant to name.
 *
 * Three cases, and it matters that they stay distinguishable:
 *
 * - **Dynamic.** 0x7F/0x7F in the ROM is the same value as the project's
 *   `MAP_DYNAMIC`, and means the same thing — the game picks the destination at
 *   run time. Escape ropes and similar. This is data, not a dangling pointer.
 * - **Known.** The destination is in the ledger, so it has a name. This covers
 *   a warp back into the map being imported, because its own key is minted
 *   before this runs.
 * - **Not imported yet.** Written as `MAP_UNDEFINED` with a note. The warp is
 *   kept rather than dropped: the door stays where the ROM put it, the project
 *   holds a record for the relink pass to find, and `project:check` reports it.
 *   Dropping it would lose the position too, and the second pass would have to
 *   go back to the ROM to recover something the import already knew.
 */
function warpEvents(
  events: MapEvents,
  ledger: LegacyMap,
  notes: string[]
): Record<string, unknown>[] {
  let unresolved = 0

  const warps = events.warps.map((warp: WarpEvent) => ({
    x: warp.x,
    y: warp.y,
    elevation: warp.elevation,
    dest_map: destinationName(warp, ledger, () => {
      unresolved += 1
    }),
    dest_warp_id: String(warp.destinationWarpId)
  }))

  if (unresolved > 0) {
    notes.push(
      `${unresolved} of ${warps.length} warps lead to maps not imported yet and were written ` +
        `as MAP_UNDEFINED; import those maps and relink, or the doors go nowhere`
    )
  }

  return warps
}

function destinationName(warp: WarpEvent, ledger: LegacyMap, onUnresolved: () => void): string {
  if (isDynamicWarp(warp)) return 'MAP_DYNAMIC'

  const known = ledger.maps[`${warp.destination.group}.${warp.destination.number}`]
  if (known) return known.id

  onUnresolved()
  return 'MAP_UNDEFINED'
}

/**
 * Signposts, hidden items and secret bases.
 *
 * Split by kind rather than skipped wholesale, because only one of the three is
 * actually blocked by the script gap:
 *
 * - A **sign** holds a script pointer, so it comes across as a position with
 *   `script: "0x0"` — the same shape a coord event gets, present and inert.
 * - A **hidden item** holds no script at all. Its item and its flag are data,
 *   and both convert.
 * - A **secret base** holds an id, which converts.
 *
 * The hidden item is the one that needs real translation rather than copying.
 * A ROM stores it as two plain `u16`s; expansion packs the same word as
 * `item:11, hiddenItemId:13, quantity:7, underfoot:1`. `quantity` and
 * `underfoot` are therefore not lost data — they are fields the ROM's format
 * never had, and leaving them out lets `mapjson` apply its own defaults of 1
 * and FALSE rather than having this file assert values it cannot know.
 */
function bgEvents(
  events: MapEvents,
  registry: SymbolRegistry,
  notes: string[]
): Record<string, unknown>[] {
  return events.bgEvents.map((event: BgEvent) => {
    const at = { x: event.x, y: event.y, elevation: event.elevation }

    if (event.type === 'hidden-item') {
      return {
        type: 'hidden_item',
        ...at,
        item: named(registry, 'ITEM_', event.itemId, notes, 'item'),
        flag: hiddenItemFlag(registry, event.hiddenItemId, notes)
      }
    }

    if (event.type === 'secret-base') {
      return { type: 'secret_base', ...at, secret_base_id: String(event.secretBaseId) }
    }

    // Script kinds, and anything unrecognised. An unknown kind is written as a
    // sign facing any direction rather than dropped: the position is real even
    // when the payload is not understood, and a sign with no script is inert.
    return {
      type: 'sign',
      ...at,
      player_facing_dir: facingName(registry, event.kind, notes),
      script: '0x0'
    }
  })
}

/**
 * The flag a hidden item sets once taken.
 *
 * The ROM stores an index into a block of flags, not the flag itself, so this
 * is `FLAG_HIDDEN_ITEMS_START + index` looked up by value. A hack that added
 * hidden items past the vanilla list has indices no constant names, and those
 * get the number — which `mapjson` substitutes into the macro unchanged, so it
 * still builds and still works.
 */
function hiddenItemFlag(registry: SymbolRegistry, hiddenItemId: number, notes: string[]): string {
  const start = registry.values.get('FLAG_HIDDEN_ITEMS_START')
  if (start === undefined) {
    notes.push('This project declares no FLAG_HIDDEN_ITEMS_START; hidden item flags are numbers')
    return String(hiddenItemId)
  }

  const value = start + hiddenItemId
  for (const [name, held] of registry.values) {
    if (held === value && name.startsWith('FLAG_HIDDEN_ITEM')) return name
  }

  notes.push(`Hidden item ${hiddenItemId} has no FLAG_HIDDEN_ITEM_* constant; the number was used`)
  return String(value)
}

/** Which way the player must face for a sign to fire. */
function facingName(registry: SymbolRegistry, kind: number, notes: string[]): string {
  const name = named(registry, 'BG_EVENT_PLAYER_FACING_', kind, notes, 'sign facing')
  return name === String(kind) ? 'BG_EVENT_PLAYER_FACING_ANY' : name
}

/**
 * A movement type as the project names it.
 *
 * Through the registry like everything else, but with its own function because
 * a missing movement type is worth defaulting rather than writing as a bare
 * number: an object with an unrecognised movement type is a person who does not
 * move, which is at least a person.
 */
function movementSymbol(registry: SymbolRegistry, movementType: number): string {
  for (const [name, value] of registry.values) {
    if (value === movementType && name.startsWith('MOVEMENT_TYPE_')) return name
  }
  return 'MOVEMENT_TYPE_NONE'
}

function objectEvents(
  events: MapEvents,
  registry: SymbolRegistry,
  notes: string[]
): Record<string, unknown>[] {
  const unnamed = new Set<number>()
  const rows = events.objects.map((object) => ({
    graphics_id: graphicsSymbol(registry, object.graphicsId) ?? String(object.graphicsId),
    x: object.x,
    y: object.y,
    elevation: object.elevation,
    movement_type: movementSymbol(registry, object.movementType),
    movement_range_x: object.movementRangeX,
    movement_range_y: object.movementRangeY,
    trainer_type: object.trainerType === 0 ? 'TRAINER_TYPE_NONE' : String(object.trainerType),
    trainer_sight_or_berry_tree_id: String(object.trainerRangeOrBerryTreeId),
    // Scripts are pointers in a ROM and labels in a project, and there is no
    // honest conversion. Left empty rather than invented; the script itself is
    // a separate migration.
    script: '0x0',
    flag: String(object.flagId)
  }))

  for (const object of events.objects) {
    if (graphicsSymbol(registry, object.graphicsId) === null) unnamed.add(object.graphicsId)
  }
  if (unnamed.size > 0) {
    notes.push(
      `Sprites ${[...unnamed].sort((a, b) => a - b).join(', ')} are past vanilla's table, so they ` +
        `are this hack's own; the number was written because expansion has different sprites there`
    )
  }

  return rows
}

function coordEvents(events: MapEvents): Record<string, unknown>[] {
  return events.coordEvents.map((coord) => ({
    type: 'trigger',
    x: coord.x,
    y: coord.y,
    elevation: coord.elevation,
    var: String(coord.triggerVariable),
    var_value: String(coord.comparisonValue),
    script: '0x0'
  }))
}

/**
 * A graphics id as the project's own name for it.
 *
 * Null when the project has no constant with that value, which happens for a
 * hack using an id above the vanilla table. The number is written instead: it
 * builds, it is visibly a number, and it marks the spot. Guessing at the ROM's
 * own label would name a sprite the receiving project does not have.
 */
/**
 * Vanilla Emerald declares 239 object graphics, ids 0 to 238.
 *
 * Measured from the reference decomp, which is byte-identical to retail. It is
 * the boundary between "this id means the same thing in both" and "these are
 * two different games' numbering that happen to overlap".
 */
const VANILLA_OBJ_EVENT_GFX_COUNT = 239

/**
 * And its sixteen runtime slots start at 240 — where expansion's start at 389.
 *
 * This is the trap. A ROM object with graphics id 240 is `OBJ_EVENT_GFX_VAR_0`,
 * a sprite the game picks at run time from a variable. Expansion's id 240 is
 * `OBJ_EVENT_GFX_OW_MON`, a static Pokémon sprite. Matching by value turns a
 * variable NPC into a Pokémon, and the map still builds.
 */
const VANILLA_OBJ_EVENT_GFX_VARS = 240
const OBJ_EVENT_GFX_VAR_SLOTS = 16

/**
 * A ROM graphics id as the project's name for it — or null when there is none.
 *
 * Three ranges, and they are not the same kind of thing:
 *
 * - **0 to 238** mean the same sprite in both, because expansion keeps
 *   vanilla's numbering there. Looked up by value.
 * - **240 to 255** are vanilla's runtime slots, translated by *slot index*
 *   rather than by value — `VAR_0` to `VAR_0`, whatever number each project
 *   gives it.
 * - **anything else** is a sprite this hack added past vanilla's table, and
 *   expansion has its own different sprite at that number. There is no honest
 *   translation: the sprite itself has to come across separately. Returning
 *   null writes the bare number, which builds and is visibly a number rather
 *   than a symbol that means something else.
 */
function graphicsSymbol(registry: SymbolRegistry, graphicsId: number): string | null {
  if (
    graphicsId >= VANILLA_OBJ_EVENT_GFX_VARS &&
    graphicsId < VANILLA_OBJ_EVENT_GFX_VARS + OBJ_EVENT_GFX_VAR_SLOTS
  ) {
    const slot = (graphicsId - VANILLA_OBJ_EVENT_GFX_VARS).toString(16).toUpperCase()
    const name = `OBJ_EVENT_GFX_VAR_${slot}`
    return registry.values.has(name) ? name : null
  }

  if (graphicsId >= VANILLA_OBJ_EVENT_GFX_COUNT) return null

  for (const [name, value] of registry.values) {
    if (value === graphicsId && name.startsWith('OBJ_EVENT_GFX_')) return name
  }
  return null
}

function named(
  registry: SymbolRegistry,
  prefix: string,
  value: number,
  notes: string[],
  what: string
): string {
  for (const [name, held] of registry.values) {
    if (held === value && name.startsWith(prefix)) return name
  }
  notes.push(`No ${what} constant has the value ${value}; the number was written instead`)
  return String(value)
}

/** `ExampleTown` → `example_town`, which is how a tileset directory is written. */
function snake(directory: string): string {
  return directory
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
}
