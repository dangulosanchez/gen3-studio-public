import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { scaleFiveBit, TILE_SIZE } from '@gen3/gba-graphics/tiles'
import { palFileChannel } from './emit'

/**
 * Replacing a decomp project's title screen — six sheets, three tilemaps and
 * four palettes under `graphics/title_screen/`.
 *
 * The ROM backend edits this screen through `@gen3/rom-title`, which addresses
 * six layers by the ids this module reuses verbatim. On a project the same six
 * layers are files, and almost nothing that was true of the ROM's payloads is
 * true of them. Seven facts, all measured in this checkout rather than carried
 * over from `region-map-graphics-write.ts`, shaped everything below.
 *
 * **The two background palettes are declared as build output, and the sources
 * beside them are what a person edits.** `src/graphics.c` spells the logo
 * palette `INCBIN_U16("…/pokemon_logo.gbapal", "…/rayquaza_and_clouds.gbapal")`
 * — two files `.gitignore` lists and `make` regenerates from the `.pal` beside
 * each. This is the mirror image of `overworld-write.ts`, which finds a `.4bpp`
 * named by a declaration and refuses; here the writer follows the rule back to
 * the `.pal`, having first checked that a rule making one from the other exists.
 * Editing the `.gbapal` itself would survive exactly until the next `make`.
 *
 * **`-num_colors` truncates a palette the way `-num_tiles` truncates a sheet.**
 * `graphics_file_rules.mk` builds `pokemon_logo.gbapal` with `-num_colors 224`
 * while `pokemon_logo.pal` declares 256, so the file's last 32 colours are never
 * in the ROM. That count is also what fixes where the *next* palette lands:
 * `gTitleScreenBgPalettes` is those 224 colours followed by
 * `rayquaza_and_clouds`'s 16, loaded as one 240-colour block at `BG_PLTT_ID(0)`,
 * so Rayquaza and the clouds live at absolute BG colour 224 upwards — palette
 * 14 — purely because the logo ships 224. This module derives that base rather
 * than hardcoding it, because a hack that changes `-num_colors` moves it.
 *
 * **`-num_tiles` here is advisory, not a truncation.** `press_start.png` is
 * declared `-num_tiles 48 -Wnum_tiles` from a 60-tile sheet, and `gbagfx`'s
 * `WriteTileImage` only honours the count while every tile past it is entirely
 * transparent; the first non-zero pixel up there makes it print "Ignoring
 * -num_tiles 48" and ship all 60. So unlike the region map, where painting past
 * the declared count is work that cannot reach the ROM and is refused, painting
 * past it here silently grows the shipped sheet. That is reported as a note on
 * the plan, which is the only honest thing to do with it.
 *
 * **One sheet is stored at a smaller depth than the file it comes from.**
 * `press_start.png` is an 8-bit indexed PNG and its declaration asks for
 * `.4bpp.smol`; `HandlePngToGbaCommand` takes the output depth from the
 * *extension*, and `ConvertBitDepth` then reduces every index with
 * `pixel % (1 << destBitDepth)`. An index of 20 would become 4 in the ROM with
 * no warning at all, so this writer refuses it and names both depths. Every
 * other sheet's file depth and output depth agree.
 *
 * **Two palettes are not files.** `emerald_version.png` and `press_start.png`
 * are each declared twice — once for pixels and once as `INCGFX_U16(…,
 * ".gbapal")` — so for those two layers the PNG's own PLTE *is* the ROM
 * palette, and recolouring them means rewriting the sheet. For the three sheets
 * that do have a `.pal`, the PLTE only mirrors it and the build ignores the
 * chunk, exactly as in the region map.
 *
 * **The shine has no palette at all.** `sPokemonLogoShineSpriteTemplate` gives
 * it `.paletteTag = TAG_PRESS_START_COPYRIGHT`, so `logo_shine.png` is drawn
 * with the colours in `press_start.png`. Its own PLTE agrees with that file in
 * one entry out of sixteen, which is why the sheet looks wrong opened alone.
 *
 * **One colour is overwritten every fourth frame.** `UpdateLegendaryMarkingColor`
 * writes `BG_PLTT_ID(14) + 15` — absolute BG colour 239, the last colour of
 * `rayquaza_and_clouds.pal` — from a cosine while the title screen idles.
 * Whatever that slot holds in the file is visible for a few frames at most.
 */

/** Where all fifteen title-screen files live. */
export const TITLE_SCREEN_GRAPHICS_DIRECTORY = 'graphics/title_screen'

/**
 * The two C files that declare them, and the only two this module reads as C.
 *
 * `graphics.c` holds everything with external linkage and `title_screen.c` the
 * statics; between them they name every file in the directory.
 */
const GRAPHICS_SOURCE = 'src/graphics.c'
const TITLE_SCREEN_SOURCE = 'src/title_screen.c'

/** Where `%.gbapal: %.pal` and the `-num_colors` override live. */
const MAKEFILE = 'Makefile'
const GRAPHICS_RULES = 'graphics_file_rules.mk'

/**
 * Extensions `.gitignore` lists, every one of them the output of a conversion.
 *
 * A declaration naming one names a file the next `make` rewrites. Three of this
 * screen's declarations do — `pokemon_logo.gbapal`, `rayquaza_and_clouds.gbapal`
 * and `unused.gbapal` — which is why this list is load-bearing here in a way it
 * was not for the region map.
 */
const GENERATED_EXTENSIONS = [
  '.1bpp',
  '.4bpp',
  '.8bpp',
  '.gbapal',
  '.lz',
  '.smol',
  '.fastSmol',
  '.smolTM',
  '.rl'
]

/**
 * Both background tilemaps and the affine one are 32x32 entries.
 *
 * `title_screen.c` gives BG0 and BG1 `BGCNT_TXT256x256` and BG2
 * `BGCNT_AFF256x256`, and a 256x256-pixel background is 32x32 tiles whatever
 * the artwork is. The byte length each implies is checked against the file, so
 * a project that changed a `BGCNT` constant is caught rather than mis-decoded.
 */
const TILEMAP_WIDTH = 32
const TILEMAP_HEIGHT = 32

/**
 * Colours `title_screen.c` loads from `gTitleScreenBgPalettes`.
 *
 * `LoadPalette(gTitleScreenBgPalettes, BG_PLTT_ID(0), 15 * PLTT_SIZE_4BPP)` —
 * fifteen sixteen-colour palettes. The two `.gbapal` files concatenated behind
 * that symbol should add up to exactly this; when they do not, the difference
 * is reported rather than corrected, because fixing it is a decision about that
 * call and not about these colours.
 */
const BG_PALETTE_COLORS_LOADED = 240

/** The symbol whose INCBIN order decides where each background palette lands. */
const BG_PALETTE_SYMBOL = 'gTitleScreenBgPalettes'

export const TITLE_SCREEN_LAYER_IDS = [
  'pokemonLogo',
  'rayquaza',
  'clouds',
  'emeraldVersion',
  'pressStartCopyright',
  'shine'
] as const

/**
 * Deliberately the same six ids `@gen3/rom-title`'s `TitleScreenAssetId` uses.
 *
 * Spelled out here rather than imported: this package has no dependency on the
 * ROM packages and should not grow one to share six strings. The point of
 * matching them is that a panel can address "the clouds layer" without knowing
 * which backend is open.
 */
export type TitleScreenLayerId = (typeof TITLE_SCREEN_LAYER_IDS)[number]

export class TitleScreenWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TitleScreenWriteError'
  }
}

/* -------------------------------------------------------------------------- */
/* The layer table                                                            */
/* -------------------------------------------------------------------------- */

/**
 * What cannot be read out of the project: which file belongs to which layer.
 *
 * Everything else about a layer — its size, its depth, its declared tile count,
 * which symbols name it, how many colours it ships — is measured. These names
 * are here because nothing in the C says "the clouds layer": it says
 * `sTitleScreenCloudsGfx` and `gTitleScreenCloudsTilemap`, two symbols that
 * happen to be the same layer's halves.
 */
interface LayerDefinition {
  readonly id: TitleScreenLayerId
  readonly label: string
  readonly sheetFile: string
  readonly tilemapFile: string | null
  readonly tilemapFormat: TitleScreenTilemapFormat | null
  /** A JASC palette beside the sheet, when the layer has one. */
  readonly paletteFile: string | null
  /** True when the sheet's own PLTE is the palette the build ships. */
  readonly paletteFromSheet: boolean
  /** 'bg' for a background layer's palette, 'obj' for a sprite's. */
  readonly paletteRegion: TitleScreenPaletteRegion | null
  /** The layer this one borrows its colours from, when it has none. */
  readonly paletteBorrowedFrom: TitleScreenLayerId | null
  /** Something true of this layer at runtime that no file can show. */
  readonly runtimeNote: string | null
}

const LAYERS: readonly LayerDefinition[] = [
  {
    id: 'pokemonLogo',
    label: 'Pokemon logo',
    sheetFile: 'pokemon_logo.png',
    tilemapFile: 'pokemon_logo.bin',
    // BG2 is the affine background in mode 1, so its screen entries are one
    // byte and name a tile absolutely — no flip bits and no palette bits.
    tilemapFormat: 'affine',
    paletteFile: 'pokemon_logo.pal',
    paletteFromSheet: false,
    paletteRegion: 'bg',
    paletteBorrowedFrom: null,
    runtimeNote: null
  },
  {
    id: 'rayquaza',
    label: 'Rayquaza',
    sheetFile: 'rayquaza.png',
    tilemapFile: 'rayquaza.bin',
    tilemapFormat: 'text',
    paletteFile: 'rayquaza_and_clouds.pal',
    paletteFromSheet: false,
    paletteRegion: 'bg',
    paletteBorrowedFrom: null,
    runtimeNote: null
  },
  {
    id: 'clouds',
    label: 'Clouds',
    sheetFile: 'clouds.png',
    tilemapFile: 'clouds.bin',
    tilemapFormat: 'text',
    paletteFile: 'rayquaza_and_clouds.pal',
    paletteFromSheet: false,
    paletteRegion: 'bg',
    paletteBorrowedFrom: null,
    runtimeNote:
      'Task_TitleScreenPhase3 scrolls this layer by writing REG_BG1HOFS every frame, so its ' +
      'tilemap wraps horizontally and a seam between column 31 and column 0 is visible in motion'
  },
  {
    id: 'emeraldVersion',
    label: 'Emerald Version banner',
    sheetFile: 'emerald_version.png',
    tilemapFile: null,
    tilemapFormat: null,
    // Declared twice: once for pixels and once as INCGFX_U16(…, ".gbapal"), so
    // the PNG's PLTE is the palette the ROM gets.
    paletteFile: null,
    paletteFromSheet: true,
    paletteRegion: 'obj',
    paletteBorrowedFrom: null,
    runtimeNote:
      'The banner is two 64x32 sprites, and VERSION_BANNER_RIGHT_TILEOFFSET 64 assumes the ' +
      '-mwidth 8 -mheight 4 metatile order puts the left half’s 32 tiles before the right’s'
  },
  {
    id: 'pressStartCopyright',
    label: 'Press Start and copyright banner',
    sheetFile: 'press_start.png',
    tilemapFile: null,
    tilemapFormat: null,
    paletteFile: null,
    paletteFromSheet: true,
    paletteRegion: 'obj',
    paletteBorrowedFrom: null,
    runtimeNote: null
  },
  {
    id: 'shine',
    label: 'Logo shine',
    sheetFile: 'logo_shine.png',
    tilemapFile: null,
    tilemapFormat: null,
    paletteFile: null,
    paletteFromSheet: false,
    paletteRegion: null,
    // sPokemonLogoShineSpriteTemplate sets .paletteTag = TAG_PRESS_START_COPYRIGHT.
    paletteBorrowedFrom: 'pressStartCopyright',
    runtimeNote: null
  }
]

/** The layer with this id, refusing rather than silently editing the logo. */
export function requireTitleScreenLayer(key: string): TitleScreenLayerId {
  const found = TITLE_SCREEN_LAYER_IDS.find((id) => id === key)
  if (found === undefined) {
    throw new TitleScreenWriteError(
      `${key} is not a title screen layer; this screen has ${TITLE_SCREEN_LAYER_IDS.join(', ')}`
    )
  }
  return found
}

/* -------------------------------------------------------------------------- */
/* Describing a target                                                        */
/* -------------------------------------------------------------------------- */

export type TitleScreenTilemapFormat = 'affine' | 'text'
export type TitleScreenPaletteRegion = 'bg' | 'obj'

/** One file behind one asset, and how the build reaches it. */
export interface TitleScreenAssetFile {
  /** Repo-relative, as the C spells it and as a message should name it. */
  readonly sourcePath: string
  /** Absolute, as a plan will open it. */
  readonly path: string
  /** C symbols whose declaration names this exact path. */
  readonly declaredBy: readonly string[]
  /**
   * The build output a declaration names instead, when it names one.
   *
   * Non-null for the two background palettes: `graphics.c` reads
   * `pokemon_logo.gbapal`, `.gitignore` lists it, and `Makefile`'s
   * `%.gbapal: %.pal` makes it from the file this record points at.
   */
  readonly generatedAs: string | null
  /** The rule text proving `generatedAs` comes from `sourcePath`. */
  readonly generatedBy: string | null
}

export interface TitleScreenSheet extends TitleScreenAssetFile {
  readonly width: number
  readonly height: number
  /** `width / 8`, which the encoder needs to lay tiles back out. */
  readonly tilesPerRow: number
  /** Whole 8x8 tiles in the file. */
  readonly sheetTileCount: number
  /** The PNG's own bit depth. Never assumed — three of the six are 4 and three are 8. */
  readonly bitDepth: number
  /**
   * The depth the declaration's output extension asks for.
   *
   * Below `bitDepth` only for `press_start.png`, and that gap is why a write
   * there is checked against 15 rather than 255.
   */
  readonly storedBitDepth: number
  /** The output extension the declaration's second argument names. */
  readonly outputExtension: string
  /** `-num_tiles N`, or null where the declaration passes none. */
  readonly declaredTileCount: number | null
  /** `-mwidth`/`-mheight`, which reorder the tiles the build emits. */
  readonly metatileWidth: number
  readonly metatileHeight: number
  /** Entries in the PLTE chunk. */
  readonly paletteSize: number
  /** The highest index a pixel may hold: PLTE size and stored depth, whichever binds. */
  readonly maxPixelIndex: number
}

export interface TitleScreenTilemap extends TitleScreenAssetFile {
  readonly format: TitleScreenTilemapFormat
  readonly width: number
  readonly height: number
  /** One for an affine screen, two for a text screen. */
  readonly bytesPerEntry: number
  /** `width * height * bytesPerEntry`, and what the file must be. */
  readonly byteLength: number
  /** The largest tile id an entry may name. */
  readonly maxTileId: number
}

/**
 * A palette, whether it is a `.pal` file or a chunk inside a sheet.
 *
 * `kind` decides how a write reaches it: `jasc` splices lines of a `.pal`,
 * `sheet` re-emits the PNG the colours live in.
 */
export interface TitleScreenPalette extends TitleScreenAssetFile {
  readonly kind: 'jasc' | 'sheet'
  readonly region: TitleScreenPaletteRegion
  /** Colours the file holds. */
  readonly fileColorCount: number
  /** `-num_colors N` from `graphics_file_rules.mk`, or null. */
  readonly declaredColorCount: number | null
  /** What the build ships — the declared count, or the whole file. */
  readonly shippedColorCount: number
  /** Colours in the file the build drops. 32, for the logo. */
  readonly unusedColorCount: number
  /**
   * The absolute palette index the first colour loads at, or null.
   *
   * Null for `press_start.png`, which goes through `LoadSpritePalette` and
   * lands in whichever OBJ slot the allocator has free.
   */
  readonly baseIndex: number | null
  /** Layers drawn with these colours, this one included. */
  readonly sharedWithLayers: readonly TitleScreenLayerId[]
}

export interface TitleScreenLayer {
  readonly id: TitleScreenLayerId
  readonly label: string
  readonly sheet: TitleScreenSheet
  readonly tilemap: TitleScreenTilemap | null
  readonly palette: TitleScreenPalette | null
  /** The layer whose palette this one borrows, when it has none of its own. */
  readonly paletteBorrowedFrom: TitleScreenLayerId | null
  /** Facts a caller should see before editing. Never a reason to refuse. */
  readonly notes: readonly string[]
}

export interface TitleScreenTarget {
  readonly layers: readonly TitleScreenLayer[]
  /** Facts about the screen as a whole rather than about one layer. */
  readonly notes: readonly string[]
}

export interface TitleScreenOptions {
  /** A target already described, so a caller editing repeatedly re-reads nothing. */
  readonly target?: TitleScreenTarget
  /** Overrides the sentence the plan reports as its reason. */
  readonly reason?: string
}

/**
 * Everything a caller needs before editing any of the six layers.
 *
 * Reads both C files, both makefiles and every asset's header, and decodes each
 * of the six PNGs once to learn its size, depth and palette. Deliberately
 * returns no pixels — `readTitleScreenSheetIndices` does that, and a panel that
 * only wants to list "Pokemon logo, 256x64, 8bpp" should not pay for 16KB of
 * indices per layer.
 */
export function describeTitleScreen(rootPath: string): TitleScreenTarget {
  const project = readProject(rootPath)
  const layers = LAYERS.map((definition) => describeLayer(rootPath, project, definition))
  return { layers, notes: describeScreenNotes(project, layers) }
}

/** The one layer, for a caller that has no use for the other five. */
export function describeTitleScreenLayer(
  rootPath: string,
  layerId: TitleScreenLayerId,
  options: TitleScreenOptions = {}
): TitleScreenLayer {
  const target = options.target ?? describeTitleScreen(rootPath)
  const layer = target.layers.find((candidate) => candidate.id === layerId)
  if (layer === undefined) {
    throw new TitleScreenWriteError(
      `${layerId} is not among the layers described here (${target.layers
        .map((candidate) => candidate.id)
        .join(', ')})`
    )
  }
  return layer
}

function describeLayer(
  rootPath: string,
  project: ProjectSources,
  definition: LayerDefinition
): TitleScreenLayer {
  const file = assetFile(rootPath, project, definition.sheetFile)
  // Decoded once and handed on. Three of the things this function needs — the
  // sheet's shape, its PLTE and whether that PLTE still agrees with the `.pal`
  // — come out of the same decode, and a layer is described every time a panel
  // opens.
  const decoded = decodeSheetFile(file)
  const sheet = describeSheet(project, file, decoded)
  const tilemap = describeTilemap(rootPath, project, definition, sheet)
  const palette = describePalette(rootPath, project, definition, sheet)

  const layer: TitleScreenLayer = {
    id: definition.id,
    label: definition.label,
    sheet,
    tilemap,
    palette,
    paletteBorrowedFrom: definition.paletteBorrowedFrom,
    notes: []
  }

  return { ...layer, notes: describeLayerNotes(definition, layer, decoded) }
}

function describeSheet(
  project: ProjectSources,
  file: TitleScreenAssetFile,
  decoded: DecodedSheet
): TitleScreenSheet {
  if (decoded.width % TILE_SIZE !== 0 || decoded.height % TILE_SIZE !== 0) {
    throw new TitleScreenWriteError(
      `${file.sourcePath} is ${decoded.width}x${decoded.height}, which is not a whole number of tiles`
    )
  }

  const declaration = requireGfxDeclaration(project, file.sourcePath)
  const storedBitDepth = storedDepthOf(declaration.outputExtension, decoded.bitDepth)

  return {
    ...file,
    width: decoded.width,
    height: decoded.height,
    tilesPerRow: decoded.width / TILE_SIZE,
    sheetTileCount: (decoded.width / TILE_SIZE) * (decoded.height / TILE_SIZE),
    bitDepth: decoded.bitDepth,
    storedBitDepth,
    outputExtension: declaration.outputExtension,
    declaredTileCount: declaration.numTiles,
    metatileWidth: declaration.metatileWidth,
    metatileHeight: declaration.metatileHeight,
    paletteSize: decoded.paletteSize,
    // Two ceilings, and the writer answers to the lower one. An index past the
    // PLTE makes the PNG itself malformed; an index past the stored depth is
    // reduced modulo 16 by gbagfx's ConvertBitDepth with no warning at all.
    maxPixelIndex: Math.min(decoded.paletteSize, 1 << storedBitDepth) - 1
  }
}

function describeTilemap(
  rootPath: string,
  project: ProjectSources,
  definition: LayerDefinition,
  sheet: TitleScreenSheet
): TitleScreenTilemap | null {
  if (definition.tilemapFile === null || definition.tilemapFormat === null) return null

  const file = assetFile(rootPath, project, definition.tilemapFile)
  const bytesPerEntry = definition.tilemapFormat === 'affine' ? 1 : 2
  const byteLength = TILEMAP_WIDTH * TILEMAP_HEIGHT * bytesPerEntry
  const bytes = readAssetBytes(file)

  if (bytes.length !== byteLength) {
    throw new TitleScreenWriteError(
      `${file.sourcePath} is ${bytes.length} bytes where the ${TILEMAP_WIDTH}x${TILEMAP_HEIGHT} ` +
        `${definition.tilemapFormat} screen title_screen.c declares needs ${byteLength}`
    )
  }

  // Two ceilings again. The sheet cannot supply a tile it does not hold, and
  // the entry cannot name one it has no bits for: an affine entry is one byte,
  // a text entry keeps ten bits for the id.
  const entryCeiling = definition.tilemapFormat === 'affine' ? 256 : 1024
  const shipped = sheet.declaredTileCount ?? sheet.sheetTileCount

  return {
    ...file,
    format: definition.tilemapFormat,
    width: TILEMAP_WIDTH,
    height: TILEMAP_HEIGHT,
    bytesPerEntry,
    byteLength,
    maxTileId: Math.min(shipped, entryCeiling) - 1
  }
}

function describePalette(
  rootPath: string,
  project: ProjectSources,
  definition: LayerDefinition,
  sheet: TitleScreenSheet
): TitleScreenPalette | null {
  const shared = LAYERS.filter((other) =>
    definition.paletteFromSheet
      ? other.sheetFile === definition.sheetFile && other.paletteFromSheet
      : definition.paletteFile !== null && other.paletteFile === definition.paletteFile
  ).map((other) => other.id)

  const borrowers = LAYERS.filter((other) => other.paletteBorrowedFrom === definition.id).map(
    (other) => other.id
  )
  const sharedWithLayers = [...shared, ...borrowers]

  if (definition.paletteFromSheet) {
    if (definition.paletteRegion === null) {
      throw new TitleScreenWriteError(
        `${definition.sheetFile} is declared as its own palette but names no palette region`
      )
    }
    return {
      ...sheet,
      kind: 'sheet',
      region: definition.paletteRegion,
      fileColorCount: sheet.paletteSize,
      // A png-to-gbapal conversion takes no -num_colors; the whole PLTE ships.
      declaredColorCount: null,
      shippedColorCount: sheet.paletteSize,
      unusedColorCount: 0,
      baseIndex: objPaletteBaseIndex(definition.id),
      sharedWithLayers
    }
  }

  if (definition.paletteFile === null || definition.paletteRegion === null) return null

  const file = assetFile(rootPath, project, definition.paletteFile)
  const jasc = readJascFile(file)
  // Keyed on the basename, because `graphics_file_rules.mk` writes its targets
  // through `$(TITLESCREENGFXDIR)/…` and only the tail of one is a real path.
  const declaredColorCount =
    file.generatedAs === null
      ? null
      : (project.declaredColorCounts.get(basenameOf(file.generatedAs)) ?? null)
  const shippedColorCount = declaredColorCount ?? jasc.colorCount

  return {
    ...file,
    kind: 'jasc',
    region: definition.paletteRegion,
    fileColorCount: jasc.colorCount,
    declaredColorCount,
    shippedColorCount,
    unusedColorCount: jasc.colorCount - shippedColorCount,
    baseIndex: project.bgPaletteBases.get(file.generatedAs ?? file.sourcePath) ?? null,
    sharedWithLayers
  }
}

/**
 * The OBJ palette index a sprite palette loads at, when the code fixes one.
 *
 * The version banner is loaded with a bare `LoadPalette(…, OBJ_PLTT_ID(0), …)`,
 * so it is always OBJ palette 0. Press Start goes through `LoadSpritePalette`
 * and lands wherever the allocator has room above `gReservedSpritePaletteCount`,
 * which is not a fact a file can carry — hence null rather than a guess.
 */
function objPaletteBaseIndex(layerId: TitleScreenLayerId): number | null {
  return layerId === 'emeraldVersion' ? 0 : null
}

function describeLayerNotes(
  definition: LayerDefinition,
  layer: TitleScreenLayer,
  decoded: DecodedSheet
): string[] {
  const notes: string[] = []
  const { sheet, tilemap, palette } = layer

  for (const file of [sheet, palette].filter(
    (candidate): candidate is TitleScreenSheet | TitleScreenPalette =>
      candidate !== null && candidate.generatedAs !== null
  )) {
    notes.push(
      `${GRAPHICS_SOURCE} reads ${file.generatedAs}, which .gitignore lists as build output; ` +
        `${file.sourcePath} is the file a person edits and \`${file.generatedBy}\` is the rule ` +
        `that turns one into the other`
    )
  }

  if (sheet.storedBitDepth < sheet.bitDepth) {
    notes.push(
      `${sheet.sourcePath} is a ${sheet.bitDepth}bpp PNG stored as ${sheet.outputExtension}; ` +
        `gbagfx takes the depth from the extension and reduces every index with ` +
        `pixel % ${1 << sheet.storedBitDepth}, so an index above ${(1 << sheet.storedBitDepth) - 1} ` +
        `would wrap in the ROM rather than fail`
    )
  }

  if (sheet.declaredTileCount !== null) {
    notes.push(
      `${sheet.sourcePath} holds ${sheet.sheetTileCount} tiles and its declaration passes ` +
        `-num_tiles ${sheet.declaredTileCount}. gbagfx only honours that while tiles ` +
        `${sheet.declaredTileCount} to ${sheet.sheetTileCount - 1} are entirely transparent; the ` +
        `first non-zero pixel up there makes it ship all ${sheet.sheetTileCount}`
    )
  }

  if (sheet.metatileWidth !== 1 || sheet.metatileHeight !== 1) {
    notes.push(
      `${sheet.sourcePath} is converted with -mwidth ${sheet.metatileWidth} -mheight ` +
        `${sheet.metatileHeight}, so the build reorders its tiles into ` +
        `${sheet.metatileWidth}x${sheet.metatileHeight} blocks; the tile numbering this writer ` +
        `uses is the file's, left to right then down, not the ROM's`
    )
  }

  if (definition.paletteBorrowedFrom !== null) {
    const lender = LAYERS.find((other) => other.id === definition.paletteBorrowedFrom)
    notes.push(
      `${sheet.sourcePath} has no palette of its own — its sprite template borrows ` +
        `${lender?.sheetFile ?? definition.paletteBorrowedFrom}'s — so its own PLTE is only what ` +
        `a paint program shows`
    )
  }

  if (palette !== null && palette.unusedColorCount > 0) {
    notes.push(
      `${palette.sourcePath} declares ${palette.fileColorCount} colours and the build passes ` +
        `-num_colors ${palette.declaredColorCount}, so colours ${palette.shippedColorCount} to ` +
        `${palette.fileColorCount - 1} are in the file and never reach the ROM`
    )
  }

  if (
    palette !== null &&
    palette.region === 'bg' &&
    palette.baseIndex !== null &&
    sheet.maxPixelIndex >= palette.shippedColorCount
  ) {
    notes.push(
      `${sheet.sourcePath} can index up to ${sheet.maxPixelIndex}, but ${palette.sourcePath} ` +
        `supplies only ${palette.shippedColorCount} colours at absolute BG colour ` +
        `${palette.baseIndex}; a pixel above ${palette.shippedColorCount - 1} takes its colour ` +
        `from whatever else ${BG_PALETTE_SYMBOL} loads there`
    )
  }

  if (palette !== null && palette.sharedWithLayers.length > 1) {
    notes.push(
      `${palette.sourcePath} colours ${palette.sharedWithLayers.join(' and ')}, so recolouring it ` +
        `changes all of them`
    )
  }

  if (palette !== null && palette.kind === 'sheet') {
    notes.push(
      `${palette.sourcePath} is declared twice — once for pixels and once as ` +
        `INCGFX_U16(…, ".gbapal") — so its PLTE is the palette the ROM gets, not a mirror of one`
    )
  }

  if (
    palette !== null &&
    palette.region === 'bg' &&
    palette.baseIndex !== null &&
    palette.baseIndex + palette.shippedColorCount === BG_PALETTE_COLORS_LOADED
  ) {
    // UpdateLegendaryMarkingColor writes BG_PLTT_ID(14) + 15 every fourth
    // frame, which is the last colour of the 240 loaded — whichever file
    // happens to supply it.
    notes.push(
      `Colour ${palette.shippedColorCount - 1} of ${palette.sourcePath} is absolute BG colour ` +
        `${BG_PALETTE_COLORS_LOADED - 1}, which UpdateLegendaryMarkingColor overwrites from a ` +
        `cosine every fourth frame while the title screen idles`
    )
  }

  const paletteMirror = describePaletteMirror(layer, decoded)
  if (paletteMirror !== null) notes.push(paletteMirror)

  if (tilemap !== null) {
    const overrun = firstTileIdAbove(readTitleScreenTilemapEntries(tilemap), tilemap.maxTileId)
    if (overrun !== null) {
      notes.push(
        `${tilemap.sourcePath} already names tile ${overrun}, past the ${tilemap.maxTileId + 1} ` +
          `tiles ${sheet.sourcePath} supplies; that cell draws whatever VRAM holds after the sheet`
      )
    }
  }

  if (definition.runtimeNote !== null) notes.push(definition.runtimeNote)

  return notes
}

/**
 * Whether a `.pal`-backed sheet's PLTE still says what its `.pal` does.
 *
 * The build takes indices out of the PNG and colour out of the `.pal`, so the
 * two disagreeing changes nothing about the game and everything about what the
 * file looks like opened. Only a person notices, so only a note is warranted.
 */
function describePaletteMirror(layer: TitleScreenLayer, decoded: DecodedSheet): string | null {
  const { sheet, palette } = layer
  if (palette === null || palette.kind !== 'jasc') return null

  const colors = readJascColors(palette)
  const compared = Math.min(palette.shippedColorCount, sheet.paletteSize)
  const window = paletteWindowOf(decoded.palette, 0, compared)

  if (sameBytes(window, colors.subarray(0, compared * 2))) return null
  return (
    `${sheet.sourcePath} carries a PLTE that disagrees with ${palette.sourcePath}; the build ` +
    `reads the .pal and ignores the PLTE, so this is what a paint program shows and not what ` +
    `the game does`
  )
}

function describeScreenNotes(
  project: ProjectSources,
  layers: readonly TitleScreenLayer[]
): string[] {
  const notes: string[] = []

  const bgTotal = project.bgPaletteChain.reduce((sum, entry) => sum + entry.shippedColorCount, 0)
  if (bgTotal !== BG_PALETTE_COLORS_LOADED) {
    notes.push(
      `${BG_PALETTE_SYMBOL} concatenates ${project.bgPaletteChain
        .map((entry) => `${entry.sourcePath} (${entry.shippedColorCount})`)
        .join(' and ')} for ${bgTotal} colours, but title_screen.c loads ` +
        `${BG_PALETTE_COLORS_LOADED}; ` +
        (bgTotal > BG_PALETTE_COLORS_LOADED
          ? `the last ${bgTotal - BG_PALETTE_COLORS_LOADED} never load`
          : `the load runs ${BG_PALETTE_COLORS_LOADED - bgTotal} colours past the data`)
    )
  }

  const orphans = [...project.declarations.entries()].filter(
    ([path]) =>
      path.startsWith(`${TITLE_SCREEN_GRAPHICS_DIRECTORY}/`) &&
      !layers.some(
        (layer) =>
          layer.sheet.sourcePath === path ||
          layer.sheet.generatedAs === path ||
          layer.tilemap?.sourcePath === path ||
          layer.palette?.sourcePath === path ||
          layer.palette?.generatedAs === path
      )
  )
  for (const [path, symbols] of orphans) {
    notes.push(
      `${path} is declared by ${symbols.join(', ')} and belongs to none of the six layers this ` +
        `writer edits`
    )
  }

  return notes
}

/* -------------------------------------------------------------------------- */
/* Plans                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Pixels to write, as indices rather than colour.
 *
 * `palette` is optional and means different things by layer, which is why it is
 * not folded into the indices. For a sheet whose colours live in a `.pal` it
 * restamps a PLTE the build ignores, so the file opens showing what the game
 * shows. For `emerald_version.png` and `press_start.png`, whose PLTE *is* the
 * ROM palette, it is the colours themselves.
 */
export interface TitleScreenSheetImage {
  readonly width: number
  readonly height: number
  /** One palette index per pixel, row-major. */
  readonly indices: Uint8Array
  /** Little-endian BGR555 pairs, as the readers hand them back. */
  readonly palette?: Uint8Array
}

interface TitleScreenPlanBase {
  /** Absolute, as `applyTitleScreenWrite` will open it. */
  readonly path: string
  /** Repo-relative, for a message. */
  readonly sourcePath: string
  readonly layerId: TitleScreenLayerId
  readonly reason: string
  /** True when the new content is the content already there. */
  readonly unchanged: boolean
  /**
   * Bytes, for every asset including the `.pal`.
   *
   * A JASC palette is ASCII, so holding it as bytes loses nothing and buys one
   * apply path and one invert path for all three kinds of asset. The line-level
   * detail a `.pal` edit has is in `changedColors` instead.
   */
  readonly before: Uint8Array
  readonly after: Uint8Array
  readonly notes: readonly string[]
  readonly target: TitleScreenTarget
}

export interface TitleScreenSheetPlan extends TitleScreenPlanBase {
  readonly asset: 'tiles'
  /** Pixels whose index differs from what the sheet held. */
  readonly changedPixels: number
  /** How many of those land past a declared tile count. */
  readonly changedPixelsPastDeclaredTiles: number
  /** The tile replaced, or null when the whole sheet was. */
  readonly tileIndex: number | null
}

export interface TitleScreenTilemapPlan extends TitleScreenPlanBase {
  readonly asset: 'tilemap'
  /** Cells whose entry differs from what the file held. */
  readonly changedCells: number
}

export interface TitleScreenPalettePlan extends TitleScreenPlanBase {
  readonly asset: 'palette'
  /** Which file the colours actually live in. */
  readonly kind: 'jasc' | 'sheet'
  readonly changedColors: readonly TitleScreenColorChange[]
}

export interface TitleScreenColorChange {
  readonly slot: number
  /** The absolute palette index this slot loads at, where the code fixes one. */
  readonly paletteIndex: number | null
  /** The colour as `r g b`, at the eight-bit values five bits expand to. */
  readonly before: string
  readonly after: string
}

export type TitleScreenPlan = TitleScreenSheetPlan | TitleScreenTilemapPlan | TitleScreenPalettePlan

/* --- sheets --------------------------------------------------------------- */

/**
 * Replaces every pixel of a layer's sheet, at exactly the size it already is.
 *
 * The size is not negotiable in either direction. Each of these sheets is
 * decompressed straight into a fixed VRAM address — `BG_CHAR_ADDR(0)`,
 * `BG_CHAR_ADDR(2)`, `BG_CHAR_ADDR(3)` for the three backgrounds and an
 * allocation of a literal `.size` for the three sprites — so a bigger sheet
 * runs into whatever is loaded next and a smaller one leaves the old pixels
 * behind it. Both are refused by size rather than cropped or padded.
 */
export function planTitleScreenSheetWrite(
  rootPath: string,
  layerId: TitleScreenLayerId,
  image: TitleScreenSheetImage,
  options: TitleScreenOptions = {}
): TitleScreenSheetPlan {
  const target = options.target ?? describeTitleScreen(rootPath)
  const layer = describeTitleScreenLayer(rootPath, layerId, { target })
  const { sheet } = layer

  if (image.width !== sheet.width || image.height !== sheet.height) {
    throw new TitleScreenWriteError(
      `${sheet.sourcePath} is ${sheet.width}x${sheet.height} — ${sheet.sheetTileCount} tiles at ` +
        `${sheet.bitDepth}bpp — but the replacement is ${image.width}x${image.height}. The writer ` +
        `will not crop or pad a title screen sheet.`
    )
  }
  if (image.indices.length !== image.width * image.height) {
    throw new TitleScreenWriteError(
      `A ${image.width}x${image.height} sheet needs ${image.width * image.height} indices; this ` +
        `one carries ${image.indices.length}`
    )
  }

  const indices = Uint8Array.from(image.indices)
  requireIndicesInRange(indices, sheet)

  return buildSheetPlan(target, layer, indices, image.palette, null, options.reason)
}

/**
 * Replaces one 8x8 tile, leaving the rest of the sheet alone.
 *
 * `tileIndex` counts tiles across the *file*, left to right then down. Where a
 * declaration passes `-mwidth`/`-mheight` that is not the order the ROM stores
 * them in, and `describeTitleScreen` says so; it is still the order a person
 * looking at the PNG counts in, which is what an editor needs.
 */
export function planTitleScreenTileWrite(
  rootPath: string,
  layerId: TitleScreenLayerId,
  tileIndex: number,
  pixels: ArrayLike<number>,
  options: TitleScreenOptions = {}
): TitleScreenSheetPlan {
  const target = options.target ?? describeTitleScreen(rootPath)
  const layer = describeTitleScreenLayer(rootPath, layerId, { target })
  const { sheet } = layer

  if (!Number.isInteger(tileIndex) || tileIndex < 0 || tileIndex >= sheet.sheetTileCount) {
    throw new TitleScreenWriteError(
      `${sheet.sourcePath} holds ${sheet.sheetTileCount} tiles, so tile ${tileIndex} is not one of them`
    )
  }
  if (pixels.length !== TILE_SIZE * TILE_SIZE) {
    throw new TitleScreenWriteError(
      `A tile is ${TILE_SIZE}x${TILE_SIZE}, so ${TILE_SIZE * TILE_SIZE} indices; this one carries ` +
        `${pixels.length}`
    )
  }

  const after = readTitleScreenSheetIndices(sheet)
  const originX = (tileIndex % sheet.tilesPerRow) * TILE_SIZE
  const originY = Math.floor(tileIndex / sheet.tilesPerRow) * TILE_SIZE
  for (let y = 0; y < TILE_SIZE; y += 1) {
    for (let x = 0; x < TILE_SIZE; x += 1) {
      after[(originY + y) * sheet.width + originX + x] = pixels[y * TILE_SIZE + x] & 0xff
    }
  }
  requireIndicesInRange(after, sheet)

  return buildSheetPlan(target, layer, after, undefined, tileIndex, options.reason)
}

function buildSheetPlan(
  target: TitleScreenTarget,
  layer: TitleScreenLayer,
  after: Uint8Array,
  palette: Uint8Array | undefined,
  tileIndex: number | null,
  reason?: string
): TitleScreenSheetPlan {
  const { sheet } = layer
  const original = readAssetBytes(sheet)
  const decoded = decodeSheetFile(sheet)

  let changedPixels = 0
  let changedPixelsPastDeclaredTiles = 0
  let opaquePastDeclaredTiles = false
  for (let at = 0; at < after.length; at += 1) {
    const past =
      sheet.declaredTileCount !== null && tileNumberAt(at, sheet) >= sheet.declaredTileCount
    if (past && after[at] !== 0) opaquePastDeclaredTiles = true
    if (after[at] === decoded.indices[at]) continue
    changedPixels += 1
    if (past) changedPixelsPastDeclaredTiles += 1
  }

  const notes: string[] = []
  if (opaquePastDeclaredTiles && sheet.declaredTileCount !== null) {
    // Measured in gbagfx's WriteTileImage: -num_tiles is only applied while the
    // tiles past it are zero, and -Wnum_tiles downgrades the check to a warning
    // that ships the whole sheet.
    notes.push(
      `Tiles ${sheet.declaredTileCount} to ${sheet.sheetTileCount - 1} of ${sheet.sourcePath} ` +
        `would hold non-transparent pixels, so gbagfx ignores -num_tiles ` +
        `${sheet.declaredTileCount} and ships ${sheet.sheetTileCount} tiles instead of ` +
        `${sheet.declaredTileCount}`
    )
  }

  const stamped =
    palette === undefined ? null : requirePaletteWindow(palette, sheet.paletteSize, sheet)
  const paletteChanged =
    stamped !== null && !sameBytes(paletteWindowOf(decoded.palette, 0, sheet.paletteSize), stamped)

  const sentence =
    reason ??
    (tileIndex === null
      ? `Replace the ${layer.label} sheet ${sheet.sourcePath}`
      : `Replace tile ${tileIndex} of the ${layer.label} sheet ${sheet.sourcePath}`)

  // Decided on the indices and the PLTE, never on the encoded bytes: this
  // encoder does not reproduce whatever wrote these files, so re-emitting an
  // untouched sheet would give a different file meaning the same thing — the
  // diff noise that stops review working.
  if (changedPixels === 0 && !paletteChanged) {
    return {
      asset: 'tiles',
      path: sheet.path,
      sourcePath: sheet.sourcePath,
      layerId: layer.id,
      before: original,
      after: original,
      reason: sentence,
      unchanged: true,
      changedPixels: 0,
      changedPixelsPastDeclaredTiles: 0,
      tileIndex,
      notes,
      target
    }
  }

  if (paletteChanged && layer.palette?.kind === 'jasc') {
    notes.push(
      `The sheet's PLTE is restamped; the build ignores it and takes colour from ` +
        `${layer.palette.sourcePath}, so this only changes what a paint program shows`
    )
  }

  const plte = new Uint8Array(decoded.palette)
  if (stamped !== null) stampPaletteWindow(plte, 0, stamped)

  return {
    asset: 'tiles',
    path: sheet.path,
    sourcePath: sheet.sourcePath,
    layerId: layer.id,
    before: original,
    after: encodeIndexedPng(sheet.width, sheet.height, sheet.bitDepth, after, plte),
    reason: sentence,
    unchanged: false,
    changedPixels,
    changedPixelsPastDeclaredTiles,
    tileIndex,
    notes,
    target
  }
}

/* --- tilemaps ------------------------------------------------------------- */

/** One cell of a background screen, named the way an editor addresses it. */
export interface TitleScreenTilemapCell {
  readonly x: number
  readonly y: number
  readonly tile: number
  /** Text screens only; an affine entry has no room for either bit. */
  readonly flipX?: boolean
  readonly flipY?: boolean
  /** Text screens only. Which sixteen-colour palette the cell draws with. */
  readonly palette?: number
}

/**
 * Replaces a whole tilemap — raw entries, one per cell of the 32x32 screen.
 *
 * Entries are bytes for the affine logo screen and packed halfwords for the two
 * text screens, and the length is fixed by `BGCNT_*256x256` rather than by the
 * artwork, so a caller passing a 30x20 screen's worth is refused with both counts.
 */
export function planTitleScreenTilemapWrite(
  rootPath: string,
  layerId: TitleScreenLayerId,
  entries: ArrayLike<number>,
  options: TitleScreenOptions = {}
): TitleScreenTilemapPlan {
  const target = options.target ?? describeTitleScreen(rootPath)
  const layer = describeTitleScreenLayer(rootPath, layerId, { target })
  const tilemap = requireTilemap(layer)

  const cellCount = tilemap.width * tilemap.height
  if (entries.length !== cellCount) {
    throw new TitleScreenWriteError(
      `${tilemap.sourcePath} is ${tilemap.width}x${tilemap.height} entries — ${cellCount} of them — ` +
        `but the replacement carries ${entries.length}`
    )
  }

  const after = new Uint16Array(cellCount)
  for (let at = 0; at < cellCount; at += 1) {
    const x = at % tilemap.width
    const y = Math.floor(at / tilemap.width)
    after[at] = requireEntry(entries[at], x, y, tilemap, layer)
  }

  return buildTilemapPlan(
    target,
    layer,
    tilemap,
    after,
    options.reason ?? `Replace the ${layer.label} tilemap ${tilemap.sourcePath}`
  )
}

/**
 * Sets individual cells, leaving the rest of the tilemap alone.
 *
 * Every cell is checked before any is written, so a batch with one bad tile id
 * changes nothing rather than half of what was asked.
 */
export function planTitleScreenTilemapCells(
  rootPath: string,
  layerId: TitleScreenLayerId,
  cells: TitleScreenTilemapCell | readonly TitleScreenTilemapCell[],
  options: TitleScreenOptions = {}
): TitleScreenTilemapPlan {
  const target = options.target ?? describeTitleScreen(rootPath)
  const layer = describeTitleScreenLayer(rootPath, layerId, { target })
  const tilemap = requireTilemap(layer)

  const list = Array.isArray(cells)
    ? (cells as readonly TitleScreenTilemapCell[])
    : [cells as TitleScreenTilemapCell]
  if (list.length === 0) {
    throw new TitleScreenWriteError('A title screen tilemap edit needs at least one cell')
  }

  const after = readTitleScreenTilemapEntries(tilemap)
  for (const cell of list) {
    if (
      !Number.isInteger(cell.x) ||
      !Number.isInteger(cell.y) ||
      cell.x < 0 ||
      cell.y < 0 ||
      cell.x >= tilemap.width ||
      cell.y >= tilemap.height
    ) {
      throw new TitleScreenWriteError(
        `Cell ${cell.x}, ${cell.y} is outside ${tilemap.sourcePath}, which BGCNT_` +
          `${tilemap.format === 'affine' ? 'AFF' : 'TXT'}256x256 makes ${tilemap.width}x` +
          `${tilemap.height}`
      )
    }
    after[cell.y * tilemap.width + cell.x] = requireEntry(
      packCell(cell, tilemap),
      cell.x,
      cell.y,
      tilemap,
      layer
    )
  }

  const sentence =
    list.length === 1
      ? `Set cell ${list[0].x}, ${list[0].y} of the ${layer.label} tilemap to tile ${list[0].tile}`
      : `Set ${list.length} cells of the ${layer.label} tilemap`

  return buildTilemapPlan(target, layer, tilemap, after, options.reason ?? sentence)
}

function buildTilemapPlan(
  target: TitleScreenTarget,
  layer: TitleScreenLayer,
  tilemap: TitleScreenTilemap,
  after: Uint16Array,
  reason: string
): TitleScreenTilemapPlan {
  const before = readAssetBytes(tilemap)
  const held = readTitleScreenTilemapEntries(tilemap)

  let changedCells = 0
  for (let at = 0; at < after.length; at += 1) if (after[at] !== held[at]) changedCells += 1

  return {
    asset: 'tilemap',
    path: tilemap.path,
    sourcePath: tilemap.sourcePath,
    layerId: layer.id,
    before,
    after: changedCells === 0 ? before : encodeTilemapEntries(after, tilemap),
    reason,
    unchanged: changedCells === 0,
    changedCells,
    notes: [],
    target
  }
}

function requireTilemap(layer: TitleScreenLayer): TitleScreenTilemap {
  if (layer.tilemap === null) {
    throw new TitleScreenWriteError(
      `The ${layer.label} is drawn by sprites, not by a background, so it has no tilemap; ` +
        `${LAYERS.filter((definition) => definition.tilemapFile !== null)
          .map((definition) => definition.id)
          .join(', ')} do`
    )
  }
  return layer.tilemap
}

function packCell(cell: TitleScreenTilemapCell, tilemap: TitleScreenTilemap): number {
  if (tilemap.format === 'affine') {
    if (cell.flipX === true || cell.flipY === true || cell.palette !== undefined) {
      throw new TitleScreenWriteError(
        `${tilemap.sourcePath} is the affine screen title_screen.c gives BG2, so an entry is one ` +
          `byte holding a tile id and nothing else; cell ${cell.x}, ${cell.y} asks for ` +
          `${[
            cell.flipX === true ? 'a horizontal flip' : null,
            cell.flipY === true ? 'a vertical flip' : null,
            cell.palette !== undefined ? `palette ${cell.palette}` : null
          ]
            .filter((part): part is string => part !== null)
            .join(' and ')}`
      )
    }
    return cell.tile
  }

  const palette = cell.palette ?? 0
  if (!Number.isInteger(palette) || palette < 0 || palette > 15) {
    throw new TitleScreenWriteError(
      `Cell ${cell.x}, ${cell.y} of ${tilemap.sourcePath} asks for palette ${String(palette)}; a ` +
        `text screen entry keeps four bits, so 0 to 15`
    )
  }
  return (
    (cell.tile & 0x3ff) |
    (cell.flipX === true ? 1 << 10 : 0) |
    (cell.flipY === true ? 1 << 11 : 0) |
    (palette << 12)
  )
}

function requireEntry(
  entry: number,
  x: number,
  y: number,
  tilemap: TitleScreenTilemap,
  layer: TitleScreenLayer
): number {
  if (!Number.isInteger(entry) || entry < 0) {
    throw new TitleScreenWriteError(
      `Cell ${x}, ${y} of ${tilemap.sourcePath} holds ${String(entry)}, which is not an entry`
    )
  }
  const ceiling = tilemap.format === 'affine' ? 0xff : 0xffff
  if (entry > ceiling) {
    throw new TitleScreenWriteError(
      `Cell ${x}, ${y} of ${tilemap.sourcePath} holds ${entry}, which does not fit the ` +
        `${tilemap.bytesPerEntry}-byte entry a ${tilemap.format} screen has`
    )
  }

  const tile = tilemap.format === 'affine' ? entry : entry & 0x3ff
  if (tile > tilemap.maxTileId) {
    throw new TitleScreenWriteError(
      `Cell ${x}, ${y} names tile ${tile}, but ${layer.sheet.sourcePath} supplies ` +
        `${tilemap.maxTileId + 1} tiles` +
        (layer.sheet.declaredTileCount === null
          ? ''
          : ` (-num_tiles ${layer.sheet.declaredTileCount}, from a ${layer.sheet.sheetTileCount}-tile sheet)`) +
        `, so ${tilemap.maxTileId} is the highest id an entry may hold`
    )
  }
  return entry
}

/* --- palettes ------------------------------------------------------------- */

/**
 * Recolours a layer, whichever kind of file its colours live in.
 *
 * `colors` is little-endian BGR555 pairs and must hold exactly the colours the
 * file already declares. Growing or shrinking a background palette is not this
 * writer's call — `title_screen.c` loads a fixed 240 colours whatever the files
 * hold, and the split between them is `-num_colors` in a makefile.
 *
 * A `.pal` is edited a line at a time. The GBA keeps five bits per channel, so
 * `pokemon_logo.pal`'s `156 213 255` is `156 214 255` on the hardware, and
 * re-emitting the canonical spelling of every colour would rewrite most of a
 * 259-line file to say what the ROM already contained. Colours are compared as
 * five-bit values and only the lines that actually moved are replaced, keeping
 * the file's own newline — CRLF, since JASC-PAL is a Windows format and gbagfx
 * writes `\r\n`.
 */
export function planTitleScreenPaletteWrite(
  rootPath: string,
  layerId: TitleScreenLayerId,
  colors: Uint8Array,
  options: TitleScreenOptions = {}
): TitleScreenPalettePlan {
  const target = options.target ?? describeTitleScreen(rootPath)
  const layer = describeTitleScreenLayer(rootPath, layerId, { target })
  const palette = layer.palette

  if (palette === null) {
    const lender = LAYERS.find((definition) => definition.id === layer.paletteBorrowedFrom)
    throw new TitleScreenWriteError(
      `The ${layer.label} has no palette of its own` +
        (lender === undefined
          ? ''
          : `; its sprite template borrows ${layer.paletteBorrowedFrom}'s, so recolour that layer ` +
            `(${lender.sheetFile}) instead`)
    )
  }

  requirePaletteWindow(colors, palette.fileColorCount, palette)

  if (palette.kind === 'sheet') {
    // The colours are the sheet's PLTE, so the edit is a sheet write that moves
    // no pixel. Routed through the same encoder rather than a second one.
    const sheetPlan = buildSheetPlan(
      target,
      layer,
      readTitleScreenSheetIndices(layer.sheet),
      colors,
      null,
      options.reason ?? `Recolour the ${layer.label} sheet ${palette.sourcePath}`
    )
    const held = readTitleScreenPaletteColors(palette)
    return {
      asset: 'palette',
      kind: 'sheet',
      path: sheetPlan.path,
      sourcePath: sheetPlan.sourcePath,
      layerId: layer.id,
      before: sheetPlan.before,
      after: sheetPlan.after,
      reason: sheetPlan.reason,
      unchanged: sheetPlan.unchanged,
      changedColors: colorChanges(held, colors, palette),
      notes: sheetPlan.notes,
      target
    }
  }

  const file = readJascFile(palette)
  const held = readJascColors(palette)
  const lines = [...file.lines]
  const changes = colorChanges(held, colors, palette)

  for (const change of changes) lines[JASC_HEADER_LINES + change.slot] = change.after

  const after = lines.join(file.newline)
  const notes: string[] = []
  if (changes.some((change) => change.slot >= palette.shippedColorCount)) {
    notes.push(
      `Some of those colours are past the ${palette.shippedColorCount} ` +
        `-num_colors ${palette.declaredColorCount} ships, so they change the file and not the ROM`
    )
  }
  if (changes.length > 0 && palette.sharedWithLayers.length > 1) {
    notes.push(
      `${palette.sourcePath} colours ${palette.sharedWithLayers.join(' and ')}, so this recolours ` +
        `all of them`
    )
  }

  const sentence =
    changes.length === 1
      ? `Recolour slot ${changes[0].slot} of ${palette.sourcePath}`
      : `Recolour ${changes.length} slots of ${palette.sourcePath}`

  return {
    asset: 'palette',
    kind: 'jasc',
    path: palette.path,
    sourcePath: palette.sourcePath,
    layerId: layer.id,
    before: file.bytes,
    after: Buffer.from(after, 'utf8'),
    reason:
      options.reason ??
      (changes.length === 0 ? `${palette.sourcePath} already holds those colours` : sentence),
    unchanged: after === file.source,
    changedColors: changes,
    notes,
    target
  }
}

function colorChanges(
  held: Uint8Array,
  wanted: Uint8Array,
  palette: TitleScreenPalette
): TitleScreenColorChange[] {
  const changes: TitleScreenColorChange[] = []
  for (let slot = 0; slot < palette.fileColorCount; slot += 1) {
    if (wanted[slot * 2] === held[slot * 2] && wanted[slot * 2 + 1] === held[slot * 2 + 1]) continue
    changes.push({
      slot,
      paletteIndex: palette.baseIndex === null ? null : palette.baseIndex + slot,
      before: colorLineFor(held, slot),
      after: colorLineFor(wanted, slot)
    })
  }
  return changes
}

/* -------------------------------------------------------------------------- */
/* Apply and invert                                                           */
/* -------------------------------------------------------------------------- */

/** Writes the file, refusing if it moved under us since the plan was made. */
export function applyTitleScreenWrite(plan: TitleScreenPlan): void {
  if (plan.unchanged) return

  // The precondition every writer in this package holds: Porymap, a paint
  // program or another agent could be holding this file too, and this is the
  // last moment where clobbering it is still preventable.
  if (!sameBytes(new Uint8Array(readFileSync(plan.path)), plan.before)) {
    throw new TitleScreenWriteError(
      `${plan.sourcePath} changed since this edit was planned; reopen the title screen and try again`
    )
  }
  writeFileSync(plan.path, Buffer.from(plan.after))
}

/**
 * Undo, as a plan of its own.
 *
 * The content swaps and nothing is recomputed. Re-encoding the original pixels
 * would not reproduce the original PNG — this encoder is not the one that wrote
 * these files — and re-emitting the original colours would not reproduce the
 * original `.pal`, since 213 truncates to five bits and comes back 214. So the
 * undo restores the file that was there rather than a rendering of it.
 */
export function invertTitleScreenWrite(plan: TitleScreenPlan): TitleScreenPlan {
  const reason = `Undo — ${plan.reason}`

  if (plan.asset === 'palette') {
    return {
      ...plan,
      before: plan.after,
      after: plan.before,
      reason,
      notes: [],
      changedColors: plan.changedColors.map((change) => ({
        slot: change.slot,
        paletteIndex: change.paletteIndex,
        before: change.after,
        after: change.before
      }))
    }
  }

  return { ...plan, before: plan.after, after: plan.before, reason, notes: [] }
}

/* -------------------------------------------------------------------------- */
/* Reading the assets back, in the shape a writer takes                       */
/* -------------------------------------------------------------------------- */

/** A sheet as one index per pixel, row-major — what an editor paints on. */
export function readTitleScreenSheetIndices(sheet: TitleScreenSheet): Uint8Array {
  const decoded = decodeSheetFile(sheet)
  if (decoded.width !== sheet.width || decoded.height !== sheet.height) {
    throw new TitleScreenWriteError(
      `${sheet.sourcePath} is now ${decoded.width}x${decoded.height} but was ${sheet.width}x` +
        `${sheet.height} when this layer was described`
    )
  }
  return Uint8Array.from(decoded.indices)
}

/**
 * One entry per cell, row-major, widened to sixteen bits for both formats.
 *
 * An affine entry is a byte and a text entry a halfword, but a caller that
 * wants "the tile at 4, 9" should not have to know which — the packing is this
 * module's problem and `format` says how to read the bits back.
 */
export function readTitleScreenTilemapEntries(tilemap: TitleScreenTilemap): Uint16Array {
  const bytes = readAssetBytes(tilemap)
  if (bytes.length !== tilemap.byteLength) {
    throw new TitleScreenWriteError(
      `${tilemap.sourcePath} is now ${bytes.length} bytes but was ${tilemap.byteLength} when this ` +
        `layer was described`
    )
  }

  const entries = new Uint16Array(tilemap.width * tilemap.height)
  for (let at = 0; at < entries.length; at += 1) {
    entries[at] = tilemap.bytesPerEntry === 1 ? bytes[at] : bytes[at * 2] | (bytes[at * 2 + 1] << 8)
  }
  return entries
}

/** A palette as little-endian BGR555 pairs, whichever file it lives in. */
export function readTitleScreenPaletteColors(palette: TitleScreenPalette): Uint8Array {
  if (palette.kind === 'jasc') return readJascColors(palette)
  const decoded = decodeSheetFile(palette)
  return paletteWindowOf(decoded.palette, 0, palette.fileColorCount)
}

function encodeTilemapEntries(entries: Uint16Array, tilemap: TitleScreenTilemap): Uint8Array {
  const bytes = new Uint8Array(tilemap.byteLength)
  for (let at = 0; at < entries.length; at += 1) {
    if (tilemap.bytesPerEntry === 1) {
      bytes[at] = entries[at] & 0xff
    } else {
      bytes[at * 2] = entries[at] & 0xff
      bytes[at * 2 + 1] = (entries[at] >> 8) & 0xff
    }
  }
  return bytes
}

/* -------------------------------------------------------------------------- */
/* The project's own account of these files                                   */
/* -------------------------------------------------------------------------- */

/** One `INCGFX` declaration, split the way the macro actually reads. */
interface GfxDeclaration {
  readonly symbol: string
  readonly sourcePath: string
  /** The second argument, which is the *output* extension and never an input. */
  readonly outputExtension: string
  readonly numTiles: number | null
  readonly metatileWidth: number
  readonly metatileHeight: number
}

interface BgPaletteChainEntry {
  /** The `.pal` a person edits. */
  readonly sourcePath: string
  /** The `.gbapal` `graphics.c` actually names. */
  readonly generatedPath: string
  readonly shippedColorCount: number
}

interface ProjectSources {
  readonly rootPath: string
  /** Every declared path in both C files, to the symbols declaring it. */
  readonly declarations: ReadonlyMap<string, string[]>
  readonly gfxDeclarations: ReadonlyMap<string, GfxDeclaration>
  /** `<output>.gbapal` to the `-num_colors N` its rule passes. */
  readonly declaredColorCounts: ReadonlyMap<string, number>
  /** The rules text, for proving a generated file comes from a source one. */
  readonly rules: string
  readonly bgPaletteChain: readonly BgPaletteChainEntry[]
  /** A `.gbapal` path to the absolute palette index its first colour loads at. */
  readonly bgPaletteBases: ReadonlyMap<string, number>
}

function readProject(rootPath: string): ProjectSources {
  const c = `${readSource(rootPath, GRAPHICS_SOURCE)}\n${readSource(rootPath, TITLE_SCREEN_SOURCE)}`
  const rules = `${readSource(rootPath, MAKEFILE)}\n${readSource(rootPath, GRAPHICS_RULES)}`

  const declarations = new Map<string, string[]>()
  const gfxDeclarations = new Map<string, GfxDeclaration>()

  // `identifier[] = MACRO("a", "b", …)`. Both macro families are matched at
  // once and told apart afterwards, because their argument lists mean
  // different things: every INCBIN argument is a path, while INCGFX's second
  // is an output extension and its third a flag string.
  const pattern = /\b(\w+)\s*\[\s*\]\s*=\s*(INCGFX|INCBIN)_[A-Z0-9]+\s*\(([^;]*?)\)\s*;/g
  for (const match of c.matchAll(pattern)) {
    const [, symbol, family, args] = match
    const strings = [...args.matchAll(/"([^"]*)"/g)].map((quoted) => quoted[1])
    if (strings.length === 0) continue

    const paths = family === 'INCGFX' ? strings.slice(0, 1) : strings
    for (const path of paths) {
      const existing = declarations.get(path)
      if (existing) existing.push(symbol)
      else declarations.set(path, [symbol])
    }

    if (family === 'INCGFX') {
      const flags = strings[2] ?? ''
      const numTiles = /-num_tiles\s+(\d+)/.exec(flags)
      const metatileWidth = /-mwidth\s+(\d+)/.exec(flags)
      const metatileHeight = /-mheight\s+(\d+)/.exec(flags)
      gfxDeclarations.set(strings[0], {
        symbol,
        sourcePath: strings[0],
        outputExtension: strings[1] ?? '',
        numTiles: numTiles ? Number.parseInt(numTiles[1], 10) : null,
        metatileWidth: metatileWidth ? Number.parseInt(metatileWidth[1], 10) : 1,
        metatileHeight: metatileHeight ? Number.parseInt(metatileHeight[1], 10) : 1
      })
    }
  }

  const declaredColorCounts = readDeclaredColorCounts(rules)
  const chain = readBgPaletteChain(rootPath, declarations, declaredColorCounts)

  const bgPaletteBases = new Map<string, number>()
  let base = 0
  for (const entry of chain) {
    bgPaletteBases.set(entry.generatedPath, base)
    base += entry.shippedColorCount
  }

  return {
    rootPath,
    declarations,
    gfxDeclarations,
    declaredColorCounts,
    rules,
    bgPaletteChain: chain,
    bgPaletteBases
  }
}

/**
 * `-num_colors N` from a rule that makes a named `.gbapal`.
 *
 * The count is not in the C at all: `graphics_file_rules.mk` overrides the
 * generic `%.gbapal: %.pal` for `pokemon_logo.gbapal` alone and passes 224
 * there. Missing it would put Rayquaza's palette at absolute colour 256 instead
 * of 224 and make every index this module reports wrong by two palettes.
 */
function readDeclaredColorCounts(rules: string): Map<string, number> {
  const counts = new Map<string, number>()
  const blocks = rules.matchAll(/^([^\s#][^:\n]*\.gbapal)\s*:[^\n]*\n((?:\t[^\n]*\n?)+)/gm)

  for (const block of blocks) {
    const declared = /-num_colors\s+(\d+)/.exec(block[2])
    if (declared === null) continue
    // The target is written through a make variable — `$(TITLESCREENGFXDIR)/…`
    // — so only its tail is a real path. Keyed on that and matched by suffix.
    const tail = block[1].replace(/^.*\)\//, '').trim()
    counts.set(tail, Number.parseInt(declared[1], 10))
  }

  return counts
}

/**
 * The `.gbapal` files `gTitleScreenBgPalettes` concatenates, in order.
 *
 * The order is the whole point: `LoadPalette` puts the lot at `BG_PLTT_ID(0)`,
 * so each palette's absolute base is the sum of the shipped colour counts
 * before it. Nothing else in the project states that Rayquaza and the clouds
 * are BG palette 14.
 */
function readBgPaletteChain(
  rootPath: string,
  declarations: ReadonlyMap<string, string[]>,
  declaredColorCounts: ReadonlyMap<string, number>
): BgPaletteChainEntry[] {
  const named = [...declarations.entries()]
    .filter(([, symbols]) => symbols.includes(BG_PALETTE_SYMBOL))
    .map(([path]) => path)
    .filter((path) => path.startsWith(`${TITLE_SCREEN_GRAPHICS_DIRECTORY}/`))

  return named.map((generatedPath) => {
    const sourcePath = generatedPath.replace(/\.gbapal$/, '.pal')
    const declared = declaredColorCounts.get(basenameOf(generatedPath)) ?? null
    const colorCount = declared ?? readJascHeaderColorCount(join(rootPath, sourcePath), sourcePath)
    return { sourcePath, generatedPath, shippedColorCount: colorCount }
  })
}

/**
 * Resolves one file name to the record a plan works from.
 *
 * Three outcomes, and the second is the interesting one. A file the C names
 * directly is used as it is. A file the C reaches through a build output —
 * `pokemon_logo.pal` behind `pokemon_logo.gbapal` — is used only once a rule
 * making one from the other has been found, so the edit survives `make`. A
 * file nothing names at all is refused, because writing it would change no
 * pixel of the built ROM.
 */
function assetFile(
  rootPath: string,
  project: ProjectSources,
  fileName: string
): TitleScreenAssetFile {
  const sourcePath = `${TITLE_SCREEN_GRAPHICS_DIRECTORY}/${fileName}`
  const generated = GENERATED_EXTENSIONS.find((extension) => sourcePath.endsWith(extension))
  if (generated !== undefined) {
    throw new TitleScreenWriteError(
      `${sourcePath} ends in ${generated}, which .gitignore lists because the build makes it; ` +
        `the writer will not touch a generated file`
    )
  }

  const declaredBy = project.declarations.get(sourcePath)
  if (declaredBy !== undefined) {
    return {
      sourcePath,
      path: join(rootPath, sourcePath),
      declaredBy,
      generatedAs: null,
      generatedBy: null
    }
  }

  const stem = sourcePath.replace(/\.[^./]+$/, '')
  const built = [...project.declarations.entries()].find(
    ([path]) =>
      path.startsWith(`${stem}.`) &&
      GENERATED_EXTENSIONS.some((extension) => path.endsWith(extension))
  )
  if (built === undefined) {
    throw new TitleScreenWriteError(
      `Neither ${GRAPHICS_SOURCE} nor ${TITLE_SCREEN_SOURCE} names ${sourcePath} or any build ` +
        `output of it, so editing it would change nothing in the ROM`
    )
  }

  const rule = findBuildRule(project.rules, built[0], sourcePath)
  if (rule === null) {
    throw new TitleScreenWriteError(
      `${built[1].join(', ')} reads ${built[0]}, which .gitignore lists as build output, but no ` +
        `rule in ${MAKEFILE} or ${GRAPHICS_RULES} makes it from ${sourcePath}; editing either ` +
        `file would be pointless`
    )
  }

  return {
    sourcePath,
    path: join(rootPath, sourcePath),
    declaredBy: built[1],
    generatedAs: built[0],
    generatedBy: rule
  }
}

/**
 * The rule turning `sourcePath` into `outputPath`, most specific first.
 *
 * A target-specific rule is looked for before the generic pattern one because
 * both can exist and only the first says anything useful: `pokemon_logo.gbapal`
 * has a static pattern rule of its own carrying `-num_colors 224`, and
 * reporting `%.gbapal: %.pal` for it would hide that. The pattern branch is
 * anchored at the line start so a static pattern rule — which mentions
 * `%.gbapal: %.pal` in the middle of a line naming one target — cannot be
 * mistaken for a rule covering every file.
 */
function findBuildRule(rules: string, outputPath: string, sourcePath: string): string | null {
  const outputExtension = extensionOf(outputPath)
  const sourceExtension = extensionOf(sourcePath)

  const explicit = new RegExp(
    `^[^\\n#]*${escapeForRegExp(basenameOf(outputPath))}\\s*:[^\\n]*${escapeForRegExp(sourceExtension)}[^\\n]*$`,
    'm'
  )
  const explicitFound = explicit.exec(rules)
  if (explicitFound !== null) return explicitFound[0].trim()

  const pattern = new RegExp(
    `^%${escapeForRegExp(outputExtension)}\\s*:\\s*[^\\n]*%${escapeForRegExp(sourceExtension)}[^\\n]*$`,
    'm'
  )
  const found = pattern.exec(rules)
  return found === null ? null : found[0].trim()
}

function requireGfxDeclaration(project: ProjectSources, sourcePath: string): GfxDeclaration {
  const declaration = project.gfxDeclarations.get(sourcePath)
  if (declaration === undefined) {
    throw new TitleScreenWriteError(
      `${sourcePath} is not declared with INCGFX, so this writer cannot tell what depth or tile ` +
        `count the build asks of it`
    )
  }
  return declaration
}

/**
 * The depth the ROM stores, taken from the output extension.
 *
 * `HandlePngToGbaCommand` reads `options.bitDepth = outputFileExtension[0] - '0'`,
 * so `.4bpp.smol` means four bits whatever the PNG says. A `.gbapal` or
 * `.smolTM` output carries no depth of its own, and there the file's is right.
 */
function storedDepthOf(outputExtension: string, fileBitDepth: number): number {
  const found = /\.(\d)bpp\b/.exec(outputExtension)
  return found === null ? fileBitDepth : Number.parseInt(found[1], 10)
}

/* -------------------------------------------------------------------------- */
/* Files                                                                      */
/* -------------------------------------------------------------------------- */

function readSource(rootPath: string, relativePath: string): string {
  try {
    return readFileSync(join(rootPath, relativePath), 'utf8')
  } catch (cause) {
    throw new TitleScreenWriteError(
      `${relativePath} could not be read: ${(cause as Error).message}`
    )
  }
}

function readAssetBytes(file: TitleScreenAssetFile): Uint8Array {
  try {
    return new Uint8Array(readFileSync(file.path))
  } catch (cause) {
    throw new TitleScreenWriteError(
      `${file.sourcePath} could not be read: ${(cause as Error).message}`
    )
  }
}

interface DecodedSheet {
  readonly width: number
  readonly height: number
  readonly indices: Uint8Array
  /** RGBA in file order, as the PNG decoder returns it. */
  readonly palette: Uint8Array
  readonly paletteSize: number
  readonly bitDepth: number
}

function decodeSheetFile(file: TitleScreenAssetFile): DecodedSheet {
  const bytes = readAssetBytes(file)

  let decoded: ReturnType<typeof decodeIndexedPng>
  try {
    decoded = decodeIndexedPng(bytes)
  } catch (cause) {
    throw new TitleScreenWriteError(
      `${file.sourcePath} could not be read: ${(cause as Error).message}`
    )
  }

  // The decoder normalises every depth to one index per byte, so the file's own
  // depth has to come from IHDR — byte 24, the signature and the chunk header
  // being fixed length and IHDR being required first. It is read rather than
  // assumed because these six files are not all the same: three are 4bpp and
  // three are 8bpp, and re-emitting one at the other depth changes the format
  // of a file the project tracks.
  const bitDepth = bytes.length > 24 ? bytes[24] : 0
  if (bitDepth !== 4 && bitDepth !== 8) {
    throw new TitleScreenWriteError(
      `${file.sourcePath} is a ${bitDepth}bpp PNG; the title screen's sheets are 4bpp or 8bpp ` +
        `indexed, and this writer will not re-emit one at another depth`
    )
  }

  return {
    width: decoded.width,
    height: decoded.height,
    indices: decoded.indices,
    palette: decoded.palette,
    paletteSize: decoded.paletteSize,
    bitDepth
  }
}

/* -------------------------------------------------------------------------- */
/* JASC palettes                                                              */
/* -------------------------------------------------------------------------- */

/** `JASC-PAL`, `0100`, and the colour count. */
const JASC_HEADER_LINES = 3

interface JascFile {
  readonly source: string
  readonly bytes: Uint8Array
  /** Split on the file's own newline, so joining them back is byte-exact. */
  readonly lines: readonly string[]
  readonly newline: string
  readonly colorCount: number
}

function readJascFile(file: TitleScreenAssetFile): JascFile {
  const bytes = readAssetBytes(file)
  const source = Buffer.from(bytes).toString('utf8')

  // A `.pal` plan carries bytes, and splicing works on text; the two agreeing
  // is only guaranteed while the file is ASCII, which JASC-PAL is. Checked
  // rather than assumed, because a file that is not would be written back
  // subtly different from what was read.
  if (!sameBytes(new Uint8Array(Buffer.from(source, 'utf8')), bytes)) {
    throw new TitleScreenWriteError(
      `${file.sourcePath} is not plain text; a JASC palette is ASCII and this one does not survive ` +
        `a decode`
    )
  }

  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(newline)
  if (lines[0] !== 'JASC-PAL') {
    throw new TitleScreenWriteError(`${file.sourcePath} is not a JASC-PAL file`)
  }

  const colorCount = Number.parseInt(lines[2] ?? '', 10)
  if (!Number.isInteger(colorCount) || colorCount <= 0) {
    throw new TitleScreenWriteError(`${file.sourcePath} does not declare a colour count`)
  }
  if (lines.length < JASC_HEADER_LINES + colorCount) {
    throw new TitleScreenWriteError(
      `${file.sourcePath} declares ${colorCount} colours but holds ` +
        `${Math.max(0, lines.length - JASC_HEADER_LINES)}`
    )
  }

  return { source, bytes, lines, newline, colorCount }
}

/** The colour count alone, for a file no layer owns yet. */
function readJascHeaderColorCount(path: string, sourcePath: string): number {
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (cause) {
    throw new TitleScreenWriteError(`${sourcePath} could not be read: ${(cause as Error).message}`)
  }
  const count = Number.parseInt(source.split(/\r?\n/)[2] ?? '', 10)
  if (!Number.isInteger(count) || count <= 0) {
    throw new TitleScreenWriteError(`${sourcePath} does not declare a colour count`)
  }
  return count
}

/**
 * A `.pal` as little-endian BGR555 pairs.
 *
 * Truncating each channel's low three bits is what gbagfx's
 * `DOWNCONVERT_BIT_DEPTH` does, so anything cleverer would report colours the
 * built ROM does not have.
 */
function readJascColors(file: TitleScreenAssetFile): Uint8Array {
  const parsed = readJascFile(file)
  const colors = new Uint8Array(parsed.colorCount * 2)

  for (let slot = 0; slot < parsed.colorCount; slot += 1) {
    const parts = parsed.lines[JASC_HEADER_LINES + slot].trim().split(/\s+/).map(Number)
    if (parts.length < 3 || parts.some((part) => !Number.isInteger(part))) {
      throw new TitleScreenWriteError(
        `${file.sourcePath} line ${JASC_HEADER_LINES + slot + 1} is not an RGB triple`
      )
    }

    const packed =
      (((parts[2] >> 3) & 0x1f) << 10) | (((parts[1] >> 3) & 0x1f) << 5) | ((parts[0] >> 3) & 0x1f)
    colors[slot * 2] = packed & 0xff
    colors[slot * 2 + 1] = (packed >> 8) & 0xff
  }

  return colors
}

/**
 * One colour as `r g b`, at the eight-bit values the GBA's five bits expand to.
 *
 * Scaled by repeating the top bits — `(v << 3) | (v >> 2)` — so 31 becomes 255
 * `palFileChannel`, not the `scaleFiveBit` used for display: a file has to match
 * gbagfx byte for byte. The two agree at 0 and 31 and differ in between.
 */
function colorLineFor(colors: Uint8Array, slot: number): string {
  const packed = colors[slot * 2] | (colors[slot * 2 + 1] << 8)
  return (
    `${palFileChannel(packed & 0x1f)} ${palFileChannel((packed >> 5) & 0x1f)} ` +
    `${palFileChannel((packed >> 10) & 0x1f)}`
  )
}

/* -------------------------------------------------------------------------- */
/* Small shared answers                                                       */
/* -------------------------------------------------------------------------- */

function requirePaletteWindow(
  colors: Uint8Array,
  colorCount: number,
  file: TitleScreenAssetFile
): Uint8Array {
  if (colors.length !== colorCount * 2) {
    throw new TitleScreenWriteError(
      `${file.sourcePath} holds ${colorCount} colours — ${colorCount * 2} BGR555 bytes — but this ` +
        `palette carries ${colors.length} bytes. title_screen.c loads a fixed number of colours ` +
        `whatever the file holds, so changing the count is a decision about that call and not one ` +
        `this writer makes.`
    )
  }
  return colors
}

/**
 * Refuses indices the file or the build cannot carry.
 *
 * Two separate ceilings, and the message says which one bound. An index past
 * the PLTE makes the PNG malformed for anything that opens it; an index past
 * the stored depth is reduced modulo 16 by gbagfx and shows a different colour
 * in game with no warning anywhere.
 */
function requireIndicesInRange(indices: Uint8Array, sheet: TitleScreenSheet): void {
  for (let at = 0; at < indices.length; at += 1) {
    if (indices[at] <= sheet.maxPixelIndex) continue

    const x = at % sheet.width
    const y = Math.floor(at / sheet.width)
    // Both ceilings are named whenever both bind, because which one a person
    // has to raise is a different job in each case: repainting the PLTE, or
    // changing the output extension in the declaration.
    const bounds = [
      sheet.paletteSize <= sheet.maxPixelIndex + 1
        ? `${sheet.sourcePath} declares ${sheet.paletteSize} PLTE entries`
        : null,
      1 << sheet.storedBitDepth <= sheet.maxPixelIndex + 1
        ? `the build stores it as ${sheet.outputExtension}, which gbagfx reduces to ` +
          `${sheet.storedBitDepth} bits per pixel`
        : null
    ].filter((bound): bound is string => bound !== null)
    throw new TitleScreenWriteError(
      `Pixel ${x}, ${y} asks for palette index ${indices[at]}, but ${bounds.join(' and ')}, so ` +
        `${sheet.maxPixelIndex} is the highest index it can hold`
    )
  }
}

/** Which tile a row-major pixel offset falls in, counting across the file. */
function tileNumberAt(offset: number, sheet: TitleScreenSheet): number {
  const x = offset % sheet.width
  const y = Math.floor(offset / sheet.width)
  return Math.floor(y / TILE_SIZE) * sheet.tilesPerRow + Math.floor(x / TILE_SIZE)
}

/** The first tile id above `maxTileId` any entry names, or null. */
function firstTileIdAbove(entries: Uint16Array, maxTileId: number): number | null {
  for (const entry of entries) {
    const tile = entry & 0x3ff
    if (tile > maxTileId) return tile
  }
  return null
}

/** The `count` colours at `base` of a decoder's RGBA palette, as BGR555 pairs. */
function paletteWindowOf(rgba: Uint8Array, base: number, count: number): Uint8Array {
  const packed = new Uint8Array(count * 2)
  for (let slot = 0; slot < count; slot += 1) {
    const at = (base + slot) * 4
    const color =
      (((rgba[at + 2] ?? 0) >> 3) << 10) |
      (((rgba[at + 1] ?? 0) >> 3) << 5) |
      ((rgba[at] ?? 0) >> 3)
    packed[slot * 2] = color & 0xff
    packed[slot * 2 + 1] = (color >> 8) & 0xff
  }
  return packed
}

/** Writes BGR555 colours back into a decoder's RGBA palette, in place. */
function stampPaletteWindow(rgba: Uint8Array, base: number, colors: Uint8Array): void {
  for (let slot = 0; slot < colors.length / 2; slot += 1) {
    const packed = colors[slot * 2] | (colors[slot * 2 + 1] << 8)
    const at = (base + slot) * 4
    if (at + 3 >= rgba.length) return
    rgba[at] = scaleFiveBit(packed & 0x1f)
    rgba[at + 1] = scaleFiveBit((packed >> 5) & 0x1f)
    rgba[at + 2] = scaleFiveBit((packed >> 10) & 0x1f)
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let at = 0; at < left.length; at += 1) if (left[at] !== right[at]) return false
  return true
}

function basenameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function extensionOf(path: string): string {
  const base = basenameOf(path)
  const dot = base.indexOf('.')
  return dot < 0 ? '' : base.slice(dot)
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/* -------------------------------------------------------------------------- */
/* An indexed PNG, at 4bpp or 8bpp                                            */
/* -------------------------------------------------------------------------- */

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

/**
 * Written here rather than reused because the depth is per file, not per domain.
 *
 * `region-map-graphics-write.ts` emits 8bpp only and `gba-graphics`' encoder
 * emits 4bpp only and as a data URL; this screen has three sheets of each depth
 * and must give each one back at the depth it arrived in. The palette comes in
 * as the decoder's RGBA and goes out as PLTE plus, where any entry is not
 * opaque, tRNS — preserved rather than regenerated, since whoever authored the
 * sheet chose them and the build reads neither chunk for pixels.
 */
function encodeIndexedPng(
  width: number,
  height: number,
  bitDepth: number,
  indices: Uint8Array,
  rgbaPalette: Uint8Array
): Uint8Array {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width, false)
  view.setUint32(4, height, false)
  // Colour type 3 (indexed), no interlace.
  header.set([bitDepth, 3, 0, 0, 0], 8)

  const entries = rgbaPalette.length / 4
  const plte = new Uint8Array(entries * 3)
  const trns = new Uint8Array(entries)
  let opaque = true
  for (let entry = 0; entry < entries; entry += 1) {
    plte[entry * 3] = rgbaPalette[entry * 4]
    plte[entry * 3 + 1] = rgbaPalette[entry * 4 + 1]
    plte[entry * 3 + 2] = rgbaPalette[entry * 4 + 2]
    trns[entry] = rgbaPalette[entry * 4 + 3]
    if (trns[entry] !== 255) opaque = false
  }

  // Filter 0 on every scanline. Adaptive filtering would produce a smaller file
  // and a different one, which is why nothing here decides "unchanged" by
  // comparing encoded bytes.
  const bytesPerRow = bitDepth === 4 ? Math.ceil(width / 2) : width
  const raw = new Uint8Array(height * (bytesPerRow + 1))
  for (let y = 0; y < height; y += 1) {
    const rowAt = y * (bytesPerRow + 1)
    raw[rowAt] = 0
    if (bitDepth === 8) {
      raw.set(indices.subarray(y * width, (y + 1) * width), rowAt + 1)
      continue
    }
    for (let x = 0; x < width; x += 1) {
      const value = indices[y * width + x] & 0x0f
      const at = rowAt + 1 + (x >> 1)
      raw[at] = x % 2 === 0 ? value << 4 : raw[at] | value
    }
  }

  const chunks: Uint8Array[] = [PNG_SIGNATURE, chunk('IHDR', header), chunk('PLTE', plte)]
  if (!opaque) chunks.push(chunk('tRNS', trns))
  chunks.push(chunk('IDAT', new Uint8Array(deflateSync(Buffer.from(raw)))))
  chunks.push(chunk('IEND', new Uint8Array()))

  return concat(chunks)
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
