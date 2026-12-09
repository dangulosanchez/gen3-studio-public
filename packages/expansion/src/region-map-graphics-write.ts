import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { scaleFiveBit, TILE_SIZE } from '@gen3/gba-graphics/tiles'
import { palFileChannel } from './emit'
import {
  HOENN_REGION_MAP,
  readRegionMapShape,
  type RegionMapShape,
  type RegionMapVariant
} from './region-map'

/**
 * Replacing a region map's artwork — the tile sheet, the tilemap and the palette.
 *
 * `region-map-write.ts` paints MAPSEC ids onto the section grid, which is what
 * the cursor *finds*. This writes what the player *sees*, and the two are
 * completely independent files: repainting the grid changes no pixel, and
 * replacing the sheet changes nothing the cursor can select. A region map that
 * has been genuinely replaced needs both.
 *
 * Six facts about these files shaped everything below. All six were measured in
 * this project rather than carried over from the overworld sprite writer, whose
 * domain looks similar and behaves differently.
 *
 * **Nothing here is generated.** `.gitignore` lists `*.8bpp`, `*.gbapal`,
 * `*.smol` and `*.smolTM`, which are the *outputs* `INCGFX` produces. Every
 * region map declaration in `src/region_map.c` names a source file on the left
 * of that conversion — `map.png`, `map.pal`, `map.bin` — and all fifteen are
 * tracked in git. So unlike `overworld-write.ts`, which has to refuse six player
 * sprites whose sheets are built `.4bpp` files, there is nothing to refuse here.
 * The check is still made, because a project that switched a declaration back to
 * `INCBIN_U32(".../map.8bpp.lz")` — which is how vanilla pokeemerald spells it —
 * would otherwise get an edit that `make` erases.
 *
 * **The palette is not shared.** This is the opposite of the overworld case,
 * where `npc_1.pal` is named by 65 sprites and writing it is therefore refused.
 * Each of the five region maps has its own `.pal`, named by exactly one
 * declaration in `region_map.c` and by nothing else in the project. Writing it
 * recolours that map and nothing else, so this writer writes it.
 *
 * **The sheet's own PLTE mirrors that palette, and the build ignores it.**
 * `gbagfx` takes only the indices out of `map.png`; the colours come from
 * `map.pal`, loaded at `BG_PLTT_ID(7)`. In this checkout the PNG's PLTE happens
 * to hold those same colours at entries 112 upwards, which is why the sheet
 * opens correctly in a paint program. The two can drift, and only a person
 * notices — so a palette write reports the drift it creates, and a sheet write
 * can restamp the window rather than leaving it stale.
 *
 * **A JASC palette does not survive an 8-bit round trip, so lines are spliced
 * rather than re-emitted.** The GBA holds five bits per channel. `map.pal` line
 * 2 reads `156 213 255`; 213 truncates to 26 and comes back as 214, which is
 * the colour the hardware actually shows. Re-emitting the whole file would
 * therefore rewrite most of its lines to say what the ROM already contained.
 * This writer replaces only the lines whose five-bit colour changed and moves no
 * other byte — the same discipline `region-map-write.ts` holds for grid cells.
 * It also preserves the file's line ending, which is CRLF: JASC-PAL is a Windows
 * format and every `.pal` gbagfx writes uses it.
 *
 * **The declared tile count is smaller than the sheet.** `region_map.c` passes
 * `-num_tiles 233` for Hoenn while `map.png` holds 240 tiles, and `map.bin`'s
 * highest entry is 232 — exactly the last tile the build ships. The seven tiles
 * past it are in the file and never in the ROM. Writing one is writing pixels
 * the game cannot draw, so a single-tile write past the count is refused and a
 * whole-sheet write that lands pixels there says so. A tilemap entry past it is
 * refused outright: it would draw whatever VRAM holds after the sheet.
 *
 * **The Pokedex area screen has its own copy.** `graphics/pokedex/region_map*`
 * is a separate, visibly different rendition of the same regions, loaded by
 * `pokedex_area_region_map.c`. Replacing the Pokenav artwork leaves it alone,
 * which is a surprise worth stating before somebody ships half a new map, so
 * `describeRegionMapGraphics` names it.
 */

/** The five maps' artwork, beside the icons and cursors that overlay it. */
export const REGION_MAP_GRAPHICS_DIRECTORY = 'graphics/pokenav/region_map'

/** Where every region map asset is declared, and the only file this module reads as C. */
const REGION_MAP_SOURCE = 'src/region_map.c'

/**
 * Extensions `.gitignore` lists, which are all build outputs of a conversion.
 *
 * A declaration naming one of these names a file the next `make` regenerates.
 * None of this project's region map declarations do; vanilla pokeemerald's do,
 * and a hack that reverted one would land here.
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
 * The Pokedex area screen's separate copy of each map.
 *
 * Spelled out rather than derived because the two directories do not agree on
 * naming: the Pokenav writes `map_sevii_123` and the Pokedex writes
 * `region_map_sevii123`. Only used to tell a caller the other file exists.
 */
const POKEDEX_COUNTERPARTS: Readonly<Record<string, string>> = {
  hoenn: 'graphics/pokedex/region_map.png',
  kanto: 'graphics/pokedex/region_map_kanto.png',
  sevii123: 'graphics/pokedex/region_map_sevii123.png',
  sevii45: 'graphics/pokedex/region_map_sevii45.png',
  sevii67: 'graphics/pokedex/region_map_sevii67.png'
}

export class RegionMapGraphicsWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegionMapGraphicsWriteError'
  }
}

/** The variant with this key, refusing rather than silently editing Hoenn. */
export { requireRegionMapVariant } from './region-map-write'

/* -------------------------------------------------------------------------- */
/* Describing a target                                                        */
/* -------------------------------------------------------------------------- */

/** One file behind one asset, with the declarations that name it. */
export interface RegionMapAssetFile {
  /** Repo-relative, as `region_map.c` spells it and as a message should name it. */
  readonly sourcePath: string
  /** Absolute, as a plan will open it. */
  readonly path: string
  /**
   * C symbols in `region_map.c` whose `INCGFX`/`INCBIN` names this exact path.
   *
   * One, for every asset of every variant in this project. More than one would
   * mean the file is shared and an edit reaches somewhere the caller did not
   * ask for, which is the condition that makes `overworld-write.ts` refuse a
   * palette write — so it is measured here rather than assumed away.
   */
  readonly declaredBy: readonly string[]
}

export interface RegionMapGraphicsTarget {
  readonly variant: RegionMapVariant
  readonly tiles: RegionMapAssetFile
  readonly tilemap: RegionMapAssetFile
  readonly palette: RegionMapAssetFile
  readonly sheetWidth: number
  readonly sheetHeight: number
  /** `sheetWidth / 8`, which the PNG encoder needs to lay tiles back out. */
  readonly tilesPerRow: number
  /** Whole 8x8 tiles in the file. */
  readonly sheetTileCount: number
  /** `-num_tiles N` from the INCGFX line, or null where the build states none. */
  readonly declaredTileCount: number | null
  /** What the build ships — the declared count, or the whole sheet. */
  readonly tileCount: number
  /** Tiles in the file that the build drops. Seven, for Hoenn. */
  readonly unusedTileCount: number
  /** The largest id a tilemap entry may name. */
  readonly maxTileId: number
  readonly tilemapWidth: number
  readonly tilemapHeight: number
  /** `tilemapWidth * tilemapHeight` — one byte per entry, no flip or palette bits. */
  readonly tilemapLength: number
  /** Colours the `.pal` declares. 32 for Hoenn, 48 for the FRLG four. */
  readonly paletteColorCount: number
  /** Absolute BG palette index the first colour loads at — 112. */
  readonly paletteBaseIndex: number
  /** The PNG's own bit depth, so a writer never silently changes a file's format. */
  readonly bitDepth: number
  /** Entries in the sheet's PLTE chunk. */
  readonly sheetPaletteSize: number
  /**
   * True when the sheet's PLTE window at `paletteBaseIndex` holds the colours
   * the `.pal` does — the state every sheet in this checkout is in.
   */
  readonly sheetPaletteMirrorsPalette: boolean
  /** The Pokedex area screen's separate sheet, when the project has one. */
  readonly pokedexCounterpart: string | null
  /** Facts a caller should see before editing. Never a reason to refuse. */
  readonly notes: readonly string[]
}

export interface RegionMapGraphicsOptions {
  /** Defaults to Hoenn, as the readers do. `requireRegionMapVariant` turns a key into one. */
  readonly variant?: RegionMapVariant
  readonly shape?: RegionMapShape
  /** A target already described, so a caller editing repeatedly re-reads nothing. */
  readonly target?: RegionMapGraphicsTarget
  /** Overrides the sentence the plan reports as its reason. */
  readonly reason?: string
}

/**
 * Everything a caller needs to know before editing one region map's artwork.
 *
 * Reads the three files' headers and `region_map.c`; decodes the sheet once to
 * learn its size, depth and palette. Deliberately does not return pixels —
 * `readRegionMapSheetIndices` does that, and a panel that only wants to say
 * "128x120, 240 tiles, 233 shipped" should not pay for 15KB of indices.
 */
export function describeRegionMapGraphics(
  rootPath: string,
  options: RegionMapGraphicsOptions = {}
): RegionMapGraphicsTarget {
  const variant = options.variant ?? HOENN_REGION_MAP
  const shape = options.shape ?? readRegionMapShape(rootPath)
  const source = readRegionMapSource(rootPath)
  const declarations = readAssetDeclarations(source)

  const tiles = assetFile(rootPath, variant.tilesFile, declarations)
  const tilemap = assetFile(rootPath, variant.tilemapFile, declarations)
  const palette = assetFile(rootPath, variant.paletteFile, declarations)

  const sheet = decodeSheet(tiles)
  if (sheet.width % TILE_SIZE !== 0 || sheet.height % TILE_SIZE !== 0) {
    throw new RegionMapGraphicsWriteError(
      `${tiles.sourcePath} is ${sheet.width}x${sheet.height}, which is not a whole number of tiles`
    )
  }

  const sheetTileCount = (sheet.width / TILE_SIZE) * (sheet.height / TILE_SIZE)
  const declaredTileCount = readDeclaredTileCount(source, tiles.sourcePath)
  const tileCount = declaredTileCount ?? sheetTileCount

  if (tileCount > sheetTileCount) {
    throw new RegionMapGraphicsWriteError(
      `${REGION_MAP_SOURCE} declares ${tileCount} tiles for ${tiles.sourcePath}, which holds only ` +
        `${sheetTileCount}; gbagfx would pad the difference with tiles no editor here can show`
    )
  }

  const colors = readJascColors(palette)
  const tilemapBytes = readAssetBytes(tilemap)
  const tilemapLength = shape.tilemapWidth * shape.tilemapHeight
  if (tilemapBytes.length !== tilemapLength) {
    throw new RegionMapGraphicsWriteError(
      `${tilemap.sourcePath} is ${tilemapBytes.length} bytes where the ${shape.tilemapWidth}x` +
        `${shape.tilemapHeight} affine screen sFlyMapBgTemplates declares needs ${tilemapLength}`
    )
  }

  const target: RegionMapGraphicsTarget = {
    variant,
    tiles,
    tilemap,
    palette,
    sheetWidth: sheet.width,
    sheetHeight: sheet.height,
    tilesPerRow: sheet.width / TILE_SIZE,
    sheetTileCount,
    declaredTileCount,
    tileCount,
    unusedTileCount: sheetTileCount - tileCount,
    maxTileId: tileCount - 1,
    tilemapWidth: shape.tilemapWidth,
    tilemapHeight: shape.tilemapHeight,
    tilemapLength,
    paletteColorCount: colors.length / 2,
    paletteBaseIndex: shape.paletteBaseIndex,
    bitDepth: sheet.bitDepth,
    sheetPaletteSize: sheet.paletteSize,
    sheetPaletteMirrorsPalette: sameBytes(
      paletteWindowOf(sheet.palette, shape.paletteBaseIndex, colors.length / 2),
      colors
    ),
    pokedexCounterpart: POKEDEX_COUNTERPARTS[variant.key] ?? null,
    notes: []
  }

  return { ...target, notes: describeNotes(target, sheet, tilemapBytes) }
}

function describeNotes(
  target: RegionMapGraphicsTarget,
  sheet: DecodedSheet,
  tilemap: Uint8Array
): string[] {
  const notes: string[] = []

  if (target.unusedTileCount > 0) {
    notes.push(
      `${target.tiles.sourcePath} holds ${target.sheetTileCount} tiles and ${REGION_MAP_SOURCE} ` +
        `passes -num_tiles ${target.declaredTileCount}, so tiles ${target.tileCount} to ` +
        `${target.sheetTileCount - 1} are in the file and never reach the ROM`
    )
  }

  const shared = [target.tiles, target.tilemap, target.palette].filter(
    (file) => file.declaredBy.length > 1
  )
  for (const file of shared) {
    notes.push(
      `${file.sourcePath} is named by ${file.declaredBy.length} declarations ` +
        `(${file.declaredBy.join(', ')}), so an edit reaches all of them`
    )
  }
  if (shared.length === 0) {
    notes.push(
      `Each of these three files is named by one declaration in ${REGION_MAP_SOURCE}, so editing ` +
        `them changes the ${target.variant.label} map and nothing else`
    )
  }

  if (!target.sheetPaletteMirrorsPalette) {
    notes.push(
      `${target.tiles.sourcePath} carries a PLTE that already disagrees with ` +
        `${target.palette.sourcePath} at palette index ${target.paletteBaseIndex} upwards; the ` +
        `build reads the .pal and ignores the PLTE, so this is what a paint program shows and ` +
        `not what the game does`
    )
  }

  const outside = indicesOutsidePalette(sheet.indices, target)
  if (outside.length > 0) {
    notes.push(
      `${target.tiles.sourcePath} uses palette ${outside.length === 1 ? 'index' : 'indices'} ` +
        `${outside.join(', ')}, which fall outside the ${target.paletteColorCount} colours ` +
        `${target.palette.sourcePath} loads at ${target.paletteBaseIndex}; those pixels take ` +
        `their colour from whatever else is in BG palette memory`
    )
  }

  const overrun = tilemapOverrun(tilemap, target.maxTileId)
  if (overrun !== null) {
    notes.push(
      `${target.tilemap.sourcePath} already names tile ${overrun}, past the ${target.tileCount} ` +
        `tiles the build ships; that cell draws whatever VRAM holds after the sheet`
    )
  }

  if (target.pokedexCounterpart !== null) {
    notes.push(
      `The Pokedex area screen draws its own sheet, ${target.pokedexCounterpart}; replacing this ` +
        `one does not change it`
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
 * `palette` is optional and is an instruction, not a claim — the region map's
 * `.pal` belongs to this map alone, so unlike the overworld writer there is
 * nothing to refuse. Supplying it restamps the sheet's PLTE window so the file
 * opens showing the colours the game will use; omitting it preserves the PLTE
 * the sheet already carries. Neither changes a pixel, because the build reads
 * indices out of this file and colour out of the `.pal`.
 */
export interface RegionMapSheetImage {
  readonly width: number
  readonly height: number
  /** One palette index per pixel, row-major. */
  readonly indices: Uint8Array
  /** `paletteColorCount` little-endian BGR555 pairs, as the reader returns them. */
  readonly palette?: Uint8Array
}

interface RegionMapPlanBase {
  /** Absolute, as `applyRegionMapGraphicsWrite` will open it. */
  readonly path: string
  /** Repo-relative, for a message. */
  readonly sourcePath: string
  readonly reason: string
  /** True when the new content is the content already there, so nothing needs writing. */
  readonly unchanged: boolean
  readonly notes: readonly string[]
  readonly target: RegionMapGraphicsTarget
}

export interface RegionMapTilesPlan extends RegionMapPlanBase {
  readonly asset: 'tiles'
  readonly before: Uint8Array
  readonly after: Uint8Array
  /** Pixels whose index differs from what the sheet held. */
  readonly changedPixels: number
  /** How many of those land in tiles the build drops. */
  readonly changedPixelsInUnusedTiles: number
  /** The tile replaced, or null when the whole sheet was. */
  readonly tileIndex: number | null
}

export interface RegionMapTilemapPlan extends RegionMapPlanBase {
  readonly asset: 'tilemap'
  readonly before: Uint8Array
  readonly after: Uint8Array
  /** Cells whose tile id differs from what the file held. */
  readonly changedCells: number
}

export interface RegionMapPalettePlan extends RegionMapPlanBase {
  readonly asset: 'palette'
  readonly before: string
  readonly after: string
  /** Slots whose five-bit colour differs from what the file held. */
  readonly changedColors: readonly RegionMapColorChange[]
}

export interface RegionMapColorChange {
  readonly slot: number
  /** The absolute BG palette index this slot loads at. */
  readonly paletteIndex: number
  /** The line as the file wrote it, and as it will be written. */
  readonly before: string
  readonly after: string
}

export type RegionMapGraphicsPlan = RegionMapTilesPlan | RegionMapTilemapPlan | RegionMapPalettePlan

/* --- the tile sheet ------------------------------------------------------- */

/**
 * Replaces every pixel of the sheet, at exactly the size it already is.
 *
 * The size is not negotiable in either direction. A shorter sheet leaves the
 * build's `-num_tiles` asking for tiles that are not there; a taller one adds
 * tiles no tilemap entry can name, since an entry is one byte and the build
 * already ships `tileCount` of them. Both are refused by size rather than
 * cropped or padded, and the refusal states the size the file is.
 */
export function planRegionMapTilesWrite(
  rootPath: string,
  image: RegionMapSheetImage,
  options: RegionMapGraphicsOptions = {}
): RegionMapTilesPlan {
  const target = options.target ?? describeRegionMapGraphics(rootPath, options)

  if (image.width !== target.sheetWidth || image.height !== target.sheetHeight) {
    throw new RegionMapGraphicsWriteError(
      `${target.tiles.sourcePath} is ${target.sheetWidth}x${target.sheetHeight} — ` +
        `${target.sheetTileCount} tiles of which ${REGION_MAP_SOURCE} ships ${target.tileCount} — ` +
        `but the replacement is ${image.width}x${image.height}. The writer will not crop or pad ` +
        `a region map sheet.`
    )
  }
  if (image.indices.length !== image.width * image.height) {
    throw new RegionMapGraphicsWriteError(
      `A ${image.width}x${image.height} sheet needs ${image.width * image.height} indices; this ` +
        `one carries ${image.indices.length}`
    )
  }

  return buildTilesPlan(target, Uint8Array.from(image.indices), image.palette, null, options.reason)
}

/**
 * Replaces one 8x8 tile, leaving the rest of the sheet alone.
 *
 * `tileIndex` counts tiles left to right then down, which is the numbering both
 * gbagfx and every tilemap entry use. Refuses an index the build drops: the
 * seven tiles past Hoenn's `-num_tiles 233` are in the file and never in the
 * ROM, so painting one is work that cannot show up in game.
 */
export function planRegionMapTileWrite(
  rootPath: string,
  tileIndex: number,
  pixels: ArrayLike<number>,
  options: RegionMapGraphicsOptions = {}
): RegionMapTilesPlan {
  const target = options.target ?? describeRegionMapGraphics(rootPath, options)

  if (!Number.isInteger(tileIndex) || tileIndex < 0 || tileIndex >= target.sheetTileCount) {
    throw new RegionMapGraphicsWriteError(
      `${target.tiles.sourcePath} holds ${target.sheetTileCount} tiles, so tile ${tileIndex} is ` +
        `not one of them`
    )
  }
  if (tileIndex >= target.tileCount) {
    throw new RegionMapGraphicsWriteError(
      `Tile ${tileIndex} is past the ${target.tileCount} tiles ${REGION_MAP_SOURCE} ships for ` +
        `${target.tiles.sourcePath} (-num_tiles ${target.declaredTileCount}), so nothing drawn ` +
        `there can reach the ROM; raise -num_tiles first or paint a lower tile`
    )
  }
  if (pixels.length !== TILE_SIZE * TILE_SIZE) {
    throw new RegionMapGraphicsWriteError(
      `A tile is ${TILE_SIZE}x${TILE_SIZE}, so ${TILE_SIZE * TILE_SIZE} indices; this one carries ` +
        `${pixels.length}`
    )
  }

  const after = readRegionMapSheetIndices(target)
  const originX = (tileIndex % target.tilesPerRow) * TILE_SIZE
  const originY = Math.floor(tileIndex / target.tilesPerRow) * TILE_SIZE
  for (let y = 0; y < TILE_SIZE; y += 1) {
    for (let x = 0; x < TILE_SIZE; x += 1) {
      after[(originY + y) * target.sheetWidth + originX + x] = pixels[y * TILE_SIZE + x] & 0xff
    }
  }

  return buildTilesPlan(target, after, undefined, tileIndex, options.reason)
}

function buildTilesPlan(
  target: RegionMapGraphicsTarget,
  after: Uint8Array,
  palette: Uint8Array | undefined,
  tileIndex: number | null,
  reason?: string
): RegionMapTilesPlan {
  const original = readAssetBytes(target.tiles)
  const sheet = decodeSheet(target.tiles)

  let changedPixels = 0
  let changedPixelsInUnusedTiles = 0
  for (let at = 0; at < after.length; at += 1) {
    if (after[at] === sheet.indices[at]) continue
    changedPixels += 1
    if (tileNumberAt(at, target) >= target.tileCount) changedPixelsInUnusedTiles += 1
  }

  const notes: string[] = []
  if (changedPixelsInUnusedTiles > 0) {
    notes.push(
      `${changedPixelsInUnusedTiles} of the changed pixels land in tiles ${target.tileCount} to ` +
        `${target.sheetTileCount - 1}, which -num_tiles ${target.declaredTileCount} keeps out of ` +
        `the ROM`
    )
  }

  const stamped = palette === undefined ? null : requirePaletteWindow(palette, target)
  const paletteChanged =
    stamped !== null &&
    !sameBytes(
      paletteWindowOf(sheet.palette, target.paletteBaseIndex, target.paletteColorCount),
      stamped
    )

  const sentence =
    reason ??
    (tileIndex === null
      ? `Replace the ${target.variant.label} region map sheet ${target.tiles.sourcePath}`
      : `Replace tile ${tileIndex} of the ${target.variant.label} region map sheet ` +
        `${target.tiles.sourcePath}`)

  // Decided on the indices and the PLTE window, not on the encoded bytes: this
  // encoder does not reproduce gbagfx's deflate stream, so re-emitting an
  // untouched sheet would produce a different file that means the same thing —
  // exactly the diff noise that stops review working. A round trip therefore
  // reports `unchanged` rather than "identical-looking".
  if (changedPixels === 0 && !paletteChanged) {
    return {
      asset: 'tiles',
      path: target.tiles.path,
      sourcePath: target.tiles.sourcePath,
      before: original,
      after: original,
      reason: sentence,
      unchanged: true,
      changedPixels: 0,
      changedPixelsInUnusedTiles: 0,
      tileIndex,
      notes,
      target
    }
  }

  if (paletteChanged && stamped !== null) {
    notes.push(
      `The sheet's PLTE is restamped at entries ${target.paletteBaseIndex} to ` +
        `${target.paletteBaseIndex + target.paletteColorCount - 1}; the build ignores it and ` +
        `takes colour from ${target.palette.sourcePath}, so this only changes what a paint ` +
        `program shows`
    )
  }

  const plte = new Uint8Array(sheet.palette)
  if (stamped !== null) stampPaletteWindow(plte, target.paletteBaseIndex, stamped)

  return {
    asset: 'tiles',
    path: target.tiles.path,
    sourcePath: target.tiles.sourcePath,
    before: original,
    after: encodeIndexed8bppPng(target.sheetWidth, target.sheetHeight, after, plte),
    reason: sentence,
    unchanged: false,
    changedPixels,
    changedPixelsInUnusedTiles,
    tileIndex,
    notes,
    target
  }
}

/* --- the tilemap ---------------------------------------------------------- */

/** One cell of the affine screen, named the way the editor addresses it. */
export interface RegionMapTilemapCell {
  readonly x: number
  readonly y: number
  readonly tile: number
}

/**
 * Replaces the whole tilemap — one byte per cell of the affine screen.
 *
 * The length is fixed by `sFlyMapBgTemplates`, not by the file: the region map's
 * background is `screenSize` 3, so 64x64 entries whatever the artwork is.
 */
export function planRegionMapTilemapWrite(
  rootPath: string,
  entries: ArrayLike<number>,
  options: RegionMapGraphicsOptions = {}
): RegionMapTilemapPlan {
  const target = options.target ?? describeRegionMapGraphics(rootPath, options)

  if (entries.length !== target.tilemapLength) {
    throw new RegionMapGraphicsWriteError(
      `${target.tilemap.sourcePath} is ${target.tilemapWidth}x${target.tilemapHeight} entries — ` +
        `${target.tilemapLength} bytes — but the replacement carries ${entries.length}`
    )
  }

  const after = new Uint8Array(target.tilemapLength)
  for (let at = 0; at < after.length; at += 1) {
    after[at] = requireTileId(
      entries[at],
      at % target.tilemapWidth,
      Math.floor(at / target.tilemapWidth),
      target
    )
  }

  return buildTilemapPlan(
    target,
    after,
    options.reason ??
      `Replace the ${target.variant.label} region map tilemap ${target.tilemap.sourcePath}`
  )
}

/**
 * Sets individual cells, leaving the rest of the tilemap alone.
 *
 * Every cell is checked before any is written, so a batch with one bad tile id
 * changes nothing rather than half of what was asked.
 */
export function planRegionMapTilemapCells(
  rootPath: string,
  cells: RegionMapTilemapCell | readonly RegionMapTilemapCell[],
  options: RegionMapGraphicsOptions = {}
): RegionMapTilemapPlan {
  const target = options.target ?? describeRegionMapGraphics(rootPath, options)
  const list = Array.isArray(cells)
    ? (cells as readonly RegionMapTilemapCell[])
    : [cells as RegionMapTilemapCell]
  if (list.length === 0) {
    throw new RegionMapGraphicsWriteError('A region map tilemap edit needs at least one cell')
  }

  const after = readRegionMapTilemapEntries(target)
  for (const cell of list) {
    if (
      !Number.isInteger(cell.x) ||
      !Number.isInteger(cell.y) ||
      cell.x < 0 ||
      cell.y < 0 ||
      cell.x >= target.tilemapWidth ||
      cell.y >= target.tilemapHeight
    ) {
      throw new RegionMapGraphicsWriteError(
        `Cell ${cell.x}, ${cell.y} is outside ${target.tilemap.sourcePath}, which sFlyMapBgTemplates ` +
          `makes ${target.tilemapWidth}x${target.tilemapHeight}`
      )
    }
    after[cell.y * target.tilemapWidth + cell.x] = requireTileId(cell.tile, cell.x, cell.y, target)
  }

  const sentence =
    list.length === 1
      ? `Set cell ${list[0].x}, ${list[0].y} of the ${target.variant.label} region map tilemap to ` +
        `tile ${list[0].tile}`
      : `Set ${list.length} cells of the ${target.variant.label} region map tilemap`

  return buildTilemapPlan(target, after, options.reason ?? sentence)
}

function buildTilemapPlan(
  target: RegionMapGraphicsTarget,
  after: Uint8Array,
  reason: string
): RegionMapTilemapPlan {
  const before = readAssetBytes(target.tilemap)

  let changedCells = 0
  for (let at = 0; at < after.length; at += 1) if (after[at] !== before[at]) changedCells += 1

  return {
    asset: 'tilemap',
    path: target.tilemap.path,
    sourcePath: target.tilemap.sourcePath,
    before,
    after: changedCells === 0 ? before : after,
    reason,
    unchanged: changedCells === 0,
    changedCells,
    notes: [],
    target
  }
}

function requireTileId(
  tile: number,
  x: number,
  y: number,
  target: RegionMapGraphicsTarget
): number {
  if (!Number.isInteger(tile) || tile < 0) {
    throw new RegionMapGraphicsWriteError(
      `Cell ${x}, ${y} names tile ${String(tile)}, which is not a tile id`
    )
  }
  if (tile > target.maxTileId) {
    // An affine tilemap entry is one byte and names a tile absolutely. Past the
    // count the build ships, that byte points at whatever VRAM holds after the
    // sheet — in Hoenn's case the cursor tiles loaded next.
    throw new RegionMapGraphicsWriteError(
      `Cell ${x}, ${y} names tile ${tile}, but ${REGION_MAP_SOURCE} ships ${target.tileCount} ` +
        `tiles for ${target.tiles.sourcePath}` +
        (target.declaredTileCount === null
          ? ''
          : ` (-num_tiles ${target.declaredTileCount}, from a ${target.sheetTileCount}-tile sheet)`) +
        `, so ${target.maxTileId} is the highest id an entry may hold`
    )
  }
  return tile
}

/* --- the palette ---------------------------------------------------------- */

/**
 * Rewrites the colours of a region map's palette, one line per changed slot.
 *
 * `colors` is little-endian BGR555 pairs — the shape `readRegionMapGraphics`
 * hands back — and must hold exactly the colours the file already declares.
 * Growing or shrinking it is not this writer's call: `region_map.c` loads a
 * fixed `3 * PLTT_SIZE_4BPP` at `BG_PLTT_ID(7)` regardless of the file, so the
 * count is a decision about that call and not about these colours.
 */
export function planRegionMapPaletteWrite(
  rootPath: string,
  colors: Uint8Array,
  options: RegionMapGraphicsOptions = {}
): RegionMapPalettePlan {
  const target = options.target ?? describeRegionMapGraphics(rootPath, options)
  requirePaletteWindow(colors, target)

  const file = readJascFile(target.palette)
  const held = readRegionMapPaletteColors(target)
  const changes: RegionMapColorChange[] = []
  const lines = [...file.lines]

  for (let slot = 0; slot < target.paletteColorCount; slot += 1) {
    // Compared as five-bit colour, never as text. `map.pal` slot 1 reads
    // `156 213 255` and the hardware shows `156 214 255`; re-emitting the
    // canonical spelling of a colour that did not change would rewrite 22 of
    // this file's 32 lines to say what the ROM already contained.
    if (colors[slot * 2] === held[slot * 2] && colors[slot * 2 + 1] === held[slot * 2 + 1]) {
      continue
    }

    const wanted = jascLineFor(colors, slot)
    const at = JASC_HEADER_LINES + slot
    changes.push({
      slot,
      paletteIndex: target.paletteBaseIndex + slot,
      before: lines[at],
      after: wanted
    })
    lines[at] = wanted
  }

  const after = lines.join(file.newline)
  const notes: string[] = []
  if (changes.length > 0 && target.sheetPaletteMirrorsPalette) {
    notes.push(
      `${target.tiles.sourcePath} carries the old colours in its own PLTE at entries ` +
        `${target.paletteBaseIndex} upwards. The build ignores that chunk, so the game is right ` +
        `either way; pass these colours as the sheet image's palette to keep the file opening ` +
        `the way it looks in game.`
    )
  }

  const sentence =
    changes.length === 1
      ? `Recolour slot ${changes[0].slot} of the ${target.variant.label} region map palette ` +
        `${target.palette.sourcePath}`
      : `Recolour ${changes.length} slots of the ${target.variant.label} region map palette ` +
        `${target.palette.sourcePath}`

  return {
    asset: 'palette',
    path: target.palette.path,
    sourcePath: target.palette.sourcePath,
    before: file.source,
    after,
    reason:
      options.reason ??
      (changes.length === 0
        ? `The ${target.variant.label} region map palette already holds those colours`
        : sentence),
    unchanged: after === file.source,
    changedColors: changes,
    notes,
    target
  }
}

/* -------------------------------------------------------------------------- */
/* Apply and invert                                                           */
/* -------------------------------------------------------------------------- */

/** Writes the file, refusing if it moved under us since the plan was made. */
export function applyRegionMapGraphicsWrite(plan: RegionMapGraphicsPlan): void {
  if (plan.unchanged) return

  // The precondition every writer in this package holds: Porymap, a paint
  // program or another agent could be holding this file too, and this is the
  // last moment where clobbering it is still preventable.
  if (plan.asset === 'palette') {
    if (readFileSync(plan.path, 'utf8') !== plan.before) {
      throw new RegionMapGraphicsWriteError(
        `${plan.sourcePath} changed since this edit was planned; reopen the region map and try again`
      )
    }
    writeFileSync(plan.path, plan.after, 'utf8')
    return
  }

  if (!sameBytes(new Uint8Array(readFileSync(plan.path)), plan.before)) {
    throw new RegionMapGraphicsWriteError(
      `${plan.sourcePath} changed since this edit was planned; reopen the region map and try again`
    )
  }
  writeFileSync(plan.path, Buffer.from(plan.after))
}

/**
 * Undo, as a plan of its own.
 *
 * The content swaps and nothing is recomputed. Re-encoding the original pixels
 * would not reproduce the original file — this encoder is not gbagfx's — and
 * re-emitting the original colours would not reproduce the original `.pal`,
 * since 213 truncates to five bits and comes back 214. So the undo restores the
 * file that was there rather than a rendering of it.
 */
export function invertRegionMapGraphicsWrite(plan: RegionMapGraphicsPlan): RegionMapGraphicsPlan {
  const reason = `Undo — ${plan.reason}`

  if (plan.asset === 'palette') {
    return {
      ...plan,
      before: plan.after,
      after: plan.before,
      reason,
      changedColors: plan.changedColors.map((change) => ({
        slot: change.slot,
        paletteIndex: change.paletteIndex,
        before: change.after,
        after: change.before
      })),
      notes: []
    }
  }

  return { ...plan, before: plan.after, after: plan.before, reason, notes: [] }
}

/* -------------------------------------------------------------------------- */
/* Reading the three assets back, in the shape a writer takes                 */
/* -------------------------------------------------------------------------- */

/** The sheet as one index per pixel, row-major — what an editor paints on. */
export function readRegionMapSheetIndices(target: RegionMapGraphicsTarget): Uint8Array {
  const sheet = decodeSheet(target.tiles)
  if (sheet.width !== target.sheetWidth || sheet.height !== target.sheetHeight) {
    throw new RegionMapGraphicsWriteError(
      `${target.tiles.sourcePath} is now ${sheet.width}x${sheet.height} but was ` +
        `${target.sheetWidth}x${target.sheetHeight} when this region map was described`
    )
  }
  return Uint8Array.from(sheet.indices)
}

/** One tile id per cell of the affine screen, row-major. */
export function readRegionMapTilemapEntries(target: RegionMapGraphicsTarget): Uint8Array {
  const bytes = readAssetBytes(target.tilemap)
  if (bytes.length !== target.tilemapLength) {
    throw new RegionMapGraphicsWriteError(
      `${target.tilemap.sourcePath} is now ${bytes.length} bytes but was ${target.tilemapLength} ` +
        `when this region map was described`
    )
  }
  return bytes
}

/** The palette as little-endian BGR555 pairs, matching what the reader returns. */
export function readRegionMapPaletteColors(target: RegionMapGraphicsTarget): Uint8Array {
  return readJascColors(target.palette)
}

/* -------------------------------------------------------------------------- */
/* The files                                                                  */
/* -------------------------------------------------------------------------- */

function assetFile(
  rootPath: string,
  fileName: string,
  declarations: ReadonlyMap<string, string[]>
): RegionMapAssetFile {
  const sourcePath = `${REGION_MAP_GRAPHICS_DIRECTORY}/${fileName}`
  const generated = GENERATED_EXTENSIONS.find((extension) => sourcePath.endsWith(extension))
  if (generated !== undefined) {
    // Not reachable through REGION_MAP_VARIANTS as it stands; kept because the
    // variant table is data and a project could point one at a built file.
    throw new RegionMapGraphicsWriteError(
      `${sourcePath} ends in ${generated}, which .gitignore lists because the build makes it; ` +
        `the writer will not touch a generated file`
    )
  }

  const declaredBy = declarations.get(sourcePath) ?? []
  const built = [...declarations.entries()].find(
    ([path]) =>
      GENERATED_EXTENSIONS.some((extension) => path.includes(extension)) &&
      path.startsWith(sourcePath.replace(/\.[^./]+$/, ''))
  )
  if (declaredBy.length === 0 && built) {
    throw new RegionMapGraphicsWriteError(
      `${REGION_MAP_SOURCE} reads ${built[0]} rather than ${sourcePath}; that file is build ` +
        `output (.gitignore lists it), so an edit here would be erased by the next make`
    )
  }

  return { sourcePath, path: join(rootPath, sourcePath), declaredBy }
}

/**
 * Every `INCGFX`/`INCBIN` in `region_map.c`, as path to declaring symbols.
 *
 * The point is the plural: a file named by two declarations is shared, which is
 * the condition that makes writing a palette unsafe in the overworld domain. It
 * does not hold for any of these fifteen files, and the only way to say that
 * honestly is to count.
 */
function readAssetDeclarations(source: string): Map<string, string[]> {
  const declarations = new Map<string, string[]>()
  const pattern = /\b(\w+)\s*\[\s*\]\s*=\s*(?:INCGFX|INCBIN)_[A-Z0-9]+\s*\(\s*"([^"]+)"/g

  for (const match of source.matchAll(pattern)) {
    const existing = declarations.get(match[2])
    if (existing) existing.push(match[1])
    else declarations.set(match[2], [match[1]])
  }

  return declarations
}

/**
 * `-num_tiles N` from the INCGFX line that names this sheet.
 *
 * Null when the build passes none, which is a real answer: the four FRLG sheets
 * declare no count and are used whole. Only Hoenn's is trimmed. Same rule the
 * reader applies, restated here rather than imported because `region-map.ts`
 * keeps it private and the two agreeing is a thing the tests check.
 */
function readDeclaredTileCount(source: string, relativePath: string): number | null {
  const line = new RegExp(
    `INCGFX_[A-Z0-9]+\\(\\s*"${escapeForRegExp(relativePath)}"[^;]*?\\)`,
    's'
  ).exec(source)
  if (!line) return null

  const declared = /-num_tiles\s+(\d+)/.exec(line[0])
  return declared ? Number.parseInt(declared[1], 10) : null
}

function readRegionMapSource(rootPath: string): string {
  try {
    return readFileSync(join(rootPath, REGION_MAP_SOURCE), 'utf8')
  } catch (cause) {
    throw new RegionMapGraphicsWriteError(
      `${REGION_MAP_SOURCE} could not be read: ${(cause as Error).message}`
    )
  }
}

function readAssetBytes(file: RegionMapAssetFile): Uint8Array {
  try {
    return new Uint8Array(readFileSync(file.path))
  } catch (cause) {
    throw new RegionMapGraphicsWriteError(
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

function decodeSheet(file: RegionMapAssetFile): DecodedSheet {
  const bytes = readAssetBytes(file)

  let decoded: ReturnType<typeof decodeIndexedPng>
  try {
    decoded = decodeIndexedPng(bytes)
  } catch (cause) {
    throw new RegionMapGraphicsWriteError(
      `${file.sourcePath} could not be read: ${(cause as Error).message}`
    )
  }

  // The decoder normalises every depth to one index per byte, so the file's own
  // depth has to come from IHDR — byte 24, the signature and the chunk header
  // being fixed length and IHDR being required first. The region map background
  // is an 8bpp affine layer and a sheet at any other depth cannot hold the
  // indices it needs, so this is refused rather than converted.
  const bitDepth = bytes.length > 24 ? bytes[24] : 0
  if (bitDepth !== 8) {
    throw new RegionMapGraphicsWriteError(
      `${file.sourcePath} is a ${bitDepth}bpp PNG. The region map background is 8bpp — ` +
        `sFlyMapBgTemplates gives it paletteMode 1 — so this writer will not re-emit it at ` +
        `another depth`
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
  /** Split on the file's own newline, so joining them back is byte-exact. */
  readonly lines: readonly string[]
  readonly newline: string
  readonly colorCount: number
}

/**
 * A `.pal` as lines, keeping the newline the file uses.
 *
 * gbagfx writes JASC-PAL with CRLF — it is a Windows format and every `.pal` in
 * this project has it. Normalising to `\n` would rewrite every line of a file to
 * change one colour, and would show up in git as a whole-file diff.
 */
function readJascFile(file: RegionMapAssetFile): JascFile {
  let source: string
  try {
    source = readFileSync(file.path, 'utf8')
  } catch (cause) {
    throw new RegionMapGraphicsWriteError(
      `${file.sourcePath} could not be read: ${(cause as Error).message}`
    )
  }

  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(newline)
  if (lines[0] !== 'JASC-PAL') {
    throw new RegionMapGraphicsWriteError(`${file.sourcePath} is not a JASC-PAL file`)
  }

  const colorCount = Number.parseInt(lines[2] ?? '', 10)
  if (!Number.isInteger(colorCount) || colorCount <= 0) {
    throw new RegionMapGraphicsWriteError(`${file.sourcePath} does not declare a colour count`)
  }
  if (lines.length < JASC_HEADER_LINES + colorCount) {
    throw new RegionMapGraphicsWriteError(
      `${file.sourcePath} declares ${colorCount} colours but holds ` +
        `${Math.max(0, lines.length - JASC_HEADER_LINES)}`
    )
  }

  return { source, lines, newline, colorCount }
}

/**
 * A `.pal` as little-endian BGR555 pairs.
 *
 * Truncating each channel's low three bits is what gbagfx does, so anything
 * cleverer would report colours the built ROM does not have.
 */
function readJascColors(file: RegionMapAssetFile): Uint8Array {
  const parsed = readJascFile(file)
  const colors = new Uint8Array(parsed.colorCount * 2)

  for (let slot = 0; slot < parsed.colorCount; slot += 1) {
    const parts = parsed.lines[JASC_HEADER_LINES + slot].trim().split(/\s+/).map(Number)
    if (parts.length < 3 || parts.some((part) => !Number.isInteger(part))) {
      throw new RegionMapGraphicsWriteError(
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
 * One `.pal` line, at the eight-bit values `gbagfx` writes.
 *
 * `palFileChannel`, not the `scaleFiveBit` used for display: a file has to
 * match the decomp's own converter byte for byte, because that is what a
 * comparison against an upstream `.pal` reads. The two agree at 0 and 31 and
 * differ in between.
 */
function jascLineFor(colors: Uint8Array, slot: number): string {
  const packed = colors[slot * 2] | (colors[slot * 2 + 1] << 8)
  const red = palFileChannel(packed & 0x1f)
  const green = palFileChannel((packed >> 5) & 0x1f)
  const blue = palFileChannel((packed >> 10) & 0x1f)
  return `${red} ${green} ${blue}`
}

function requirePaletteWindow(colors: Uint8Array, target: RegionMapGraphicsTarget): Uint8Array {
  if (colors.length !== target.paletteColorCount * 2) {
    throw new RegionMapGraphicsWriteError(
      `${target.palette.sourcePath} declares ${target.paletteColorCount} colours — ` +
        `${target.paletteColorCount * 2} BGR555 bytes — but this palette carries ` +
        `${colors.length} bytes. ${REGION_MAP_SOURCE} loads a fixed 3 * PLTT_SIZE_4BPP at ` +
        `BG_PLTT_ID(7) whatever the file holds, so changing the count is a decision about that ` +
        `call and not one this writer makes.`
    )
  }
  return colors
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

/* -------------------------------------------------------------------------- */
/* An 8bpp indexed PNG                                                        */
/* -------------------------------------------------------------------------- */

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

/**
 * Written here rather than through `emitIndexedPng` because that one is 4bpp.
 *
 * It packs two indices to a byte and emits a sixteen-entry PLTE, which is right
 * for a sprite sheet and cannot represent a region map: an affine background is
 * 8bpp, its pixels index BG palette memory absolutely, and this sheet's indices
 * run past 130. So the depth, the row packing and the palette size all differ,
 * and there is nothing of the 4bpp encoder left to share.
 *
 * The palette comes in as the decoder's RGBA and goes out as PLTE plus, where
 * any entry is not opaque, tRNS — preserved rather than regenerated, because
 * the build never reads either chunk and whoever authored the sheet chose them.
 */
function encodeIndexed8bppPng(
  width: number,
  height: number,
  indices: Uint8Array,
  rgbaPalette: Uint8Array
): Uint8Array {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width, false)
  view.setUint32(4, height, false)
  // 8 bits per pixel, colour type 3 (indexed), no interlace.
  header.set([8, 3, 0, 0, 0], 8)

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

  // Filter 0 on every scanline. gbagfx's own output uses adaptive filtering and
  // this will not reproduce it byte for byte, which is why nothing decides
  // "unchanged" by comparing encoded files.
  const raw = new Uint8Array(height * (width + 1))
  for (let y = 0; y < height; y += 1) {
    raw[y * (width + 1)] = 0
    raw.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1)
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

/* -------------------------------------------------------------------------- */
/* Small shared answers                                                       */
/* -------------------------------------------------------------------------- */

/** Which tile a row-major pixel offset falls in. */
function tileNumberAt(offset: number, target: RegionMapGraphicsTarget): number {
  const x = offset % target.sheetWidth
  const y = Math.floor(offset / target.sheetWidth)
  return Math.floor(y / TILE_SIZE) * target.tilesPerRow + Math.floor(x / TILE_SIZE)
}

/**
 * Indices the loaded palette does not cover, in ascending order.
 *
 * Index 0 is excluded: on an 8bpp background it is transparent, which is a real
 * choice the artwork makes and not a colour it is missing.
 */
function indicesOutsidePalette(indices: Uint8Array, target: RegionMapGraphicsTarget): number[] {
  const top = target.paletteBaseIndex + target.paletteColorCount
  const found = new Set<number>()
  for (const index of indices) {
    if (index === 0) continue
    if (index < target.paletteBaseIndex || index >= top) found.add(index)
  }
  return [...found].sort((left, right) => left - right)
}

/** The first tile id past `maxTileId` any cell names, or null. */
function tilemapOverrun(tilemap: Uint8Array, maxTileId: number): number | null {
  for (const tile of tilemap) if (tile > maxTileId) return tile
  return null
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let at = 0; at < left.length; at += 1) if (left[at] !== right[at]) return false
  return true
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
