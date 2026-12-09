import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BYTES_PER_8BPP_TILE, TILE_SIZE } from '@gen3/gba-graphics/tiles'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { findDeclarationBody, splitTopLevel } from './c-reader'
import { PATHS } from './format-profile'

/**
 * The region map, reassembled into the shape the existing viewer draws.
 *
 * A ROM holds this as five root pointers — LZ77 tiles, an LZ77 tilemap, a
 * palette span, the section table and the section grid. A project holds the
 * same five things as a JSON file, two C headers, a PNG, a JASC palette and a
 * raw `.bin`, so this reader's whole job is to put them back into the layout
 * `packages/rom-maps/src/region-map-graphics.ts` already produces — and then
 * nothing downstream has to know which backend read them.
 *
 * Three things about this domain are worth stating before the code.
 *
 * **The JSON is the source; both headers are build output.**
 * `region_map_sections.json` is expanded through Inja templates into
 * `region_map_entries.h` and `include/constants/region_map_sections.h`. A
 * reader pointed at either header would parse a build artefact and a writer
 * would have its edits erased by the next `make`. The array *order* in the
 * JSON is what assigns MAPSEC numbers, so a section's id is its index and
 * nothing else records it.
 *
 * **The background is an affine layer, not a text one.** `sFlyMapBgTemplates`
 * gives the region map BG `paletteMode = 1`, which on this hardware means 8bpp
 * and therefore affine: one byte per tilemap entry naming a tile, one byte per
 * pixel indexing BG palette memory *absolutely*. There are no flip bits, no
 * per-entry palette banks and no 4bpp packing anywhere in this domain, and the
 * pixel values in `map.png` really do start at 113 rather than 1 because the
 * palette is loaded at bank 7.
 *
 * **Nothing here is inferred from a file's length when the project states it.**
 * `map.png` is 128x120 — a clean 240 tiles — and the build takes 233 of them,
 * because `region_map.c` passes `-num_tiles 233`. Sizing the tileset from the
 * sheet would invent seven tiles that are not in the ROM.
 */

/** `sRegionMap_MapSectionLayout` and friends live beside the JSON. */
const REGION_MAP_DATA_DIRECTORY = 'src/data/region_map'
const REGION_MAP_GRAPHICS_DIRECTORY = 'graphics/pokenav/region_map'

/**
 * Every declaration this domain needs is in one file, which is also where the
 * region map's screen geometry is decided.
 */
const REGION_MAP_SOURCE = 'src/region_map.c'

const COLORS_PER_PALETTE = 16

/**
 * What the Inja template writes when the JSON omits a field.
 *
 * Eleven sections in this checkout carry an id and a name and nothing else —
 * Secret Base, Dynamic, Navel Rock, the roaming-legendary caves. They are not
 * malformed: they name a place that has no square on the map, and the template
 * gives them a 1x1 rectangle at the origin. Treating a missing `x` as a read
 * failure would reject a fifth of the FRLG sections and all of the special
 * areas.
 */
const SECTION_DEFAULTS = { x: 0, y: 0, width: 1, height: 1, name: '' } as const

export class RegionMapReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegionMapReadError'
  }
}

export interface RegionMapSectionRecord {
  /** The MAPSEC number, which is the section's index in the JSON array. */
  readonly id: number
  /** `MAPSEC_LITTLEROOT_TOWN`. */
  readonly symbol: string
  /** Display name. Empty is a real answer — `MAPSEC_DYNAMIC` has none. */
  readonly name: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /**
   * False when the JSON gave no rectangle and `SECTION_DEFAULTS` supplied one.
   *
   * The editor needs the difference: 0,0 1x1 as an authored position is a real
   * square in the map's top-left corner, and 0,0 1x1 as a default means the
   * section has no place on the map at all. Drawing the second as if it were
   * the first stacks eleven markers on Fallarbor.
   */
  readonly declaresRectangle: boolean
  /** The entry as parsed, so fields this reader does not model survive a write. */
  readonly raw: Record<string, unknown>
}

export interface RegionMapSectionIndex {
  /** In MAPSEC order, so `sections[id].id === id`. */
  readonly sections: readonly RegionMapSectionRecord[]
  readonly bySymbol: ReadonlyMap<string, RegionMapSectionRecord>
  /**
   * `MAPSEC_NONE` — the id one past the last real section.
   *
   * The template appends it to the generated enum, so it is never in the JSON
   * and has no entry in the section table. It is also the single most common
   * value in the section grid: every cell of the map that is open sea reads
   * `MAPSEC_NONE`. An unresolvable id here is the normal case, not a defect.
   */
  readonly noneId: number
  /** `MAPSEC_COUNT`, one past `noneId`. */
  readonly count: number
}

/**
 * One of the region maps a project ships.
 *
 * Expansion carries five: Hoenn plus the four FRLG maps, each with its own
 * artwork and its own section grid over the same 28x15 geometry. The Hoenn one
 * is what the Pokenav opens, so it is the default, but a reader that pretended
 * the other four did not exist would report a Kanto-enabled hack as having no
 * region map for four fifths of its content.
 */
export interface RegionMapVariant {
  readonly key: string
  /** Human label for the editor's variant picker. */
  readonly label: string
  /** Relative to `graphics/pokenav/region_map`. */
  readonly tilesFile: string
  readonly tilemapFile: string
  readonly paletteFile: string
  /** Relative to `src/data/region_map`. */
  readonly layoutFile: string
  /** The C array inside `layoutFile`. */
  readonly layoutSymbol: string
}

export const REGION_MAP_VARIANTS: readonly RegionMapVariant[] = [
  {
    key: 'hoenn',
    label: 'Hoenn',
    tilesFile: 'map.png',
    tilemapFile: 'map.bin',
    paletteFile: 'map.pal',
    layoutFile: 'region_map_layout.h',
    layoutSymbol: 'sRegionMap_MapSectionLayout'
  },
  {
    key: 'kanto',
    label: 'Kanto',
    tilesFile: 'map_kanto.png',
    tilemapFile: 'map_kanto.bin',
    paletteFile: 'map_kanto.pal',
    layoutFile: 'region_map_layout_kanto.h',
    layoutSymbol: 'sRegionMapSections_Kanto'
  },
  {
    key: 'sevii123',
    label: 'Sevii Islands 1-3',
    tilesFile: 'map_sevii_123.png',
    tilemapFile: 'map_sevii_123.bin',
    paletteFile: 'map_sevii_123.pal',
    layoutFile: 'region_map_layout_sevii123.h',
    layoutSymbol: 'sRegionMapSections_Sevii123'
  },
  {
    key: 'sevii45',
    label: 'Sevii Islands 4-5',
    tilesFile: 'map_sevii_45.png',
    tilemapFile: 'map_sevii_45.bin',
    paletteFile: 'map_sevii_45.pal',
    layoutFile: 'region_map_layout_sevii45.h',
    layoutSymbol: 'sRegionMapSections_Sevii45'
  },
  {
    key: 'sevii67',
    label: 'Sevii Islands 6-7',
    tilesFile: 'map_sevii_67.png',
    tilemapFile: 'map_sevii_67.bin',
    paletteFile: 'map_sevii_67.pal',
    layoutFile: 'region_map_layout_sevii67.h',
    layoutSymbol: 'sRegionMapSections_Sevii67'
  }
]

export const HOENN_REGION_MAP = REGION_MAP_VARIANTS[0]

/**
 * The geometry the project declares, read rather than assumed.
 *
 * Every number here is a `#define`, a macro argument or a struct field in
 * `region_map.c`. None of them can be recovered from the data files: a 28x15
 * grid and a 4096-byte tilemap are both consistent with several shapes, and
 * the offsets between them exist only in the cursor code.
 */
export interface RegionMapShape {
  /** `MAP_WIDTH` — cells across the semantic grid. */
  readonly layoutWidth: number
  /** `MAP_HEIGHT`. */
  readonly layoutHeight: number
  /** `MAPCURSOR_X_MIN` — background tiles left of grid cell zero. */
  readonly cursorOffsetX: number
  /** `MAPCURSOR_Y_MIN`. */
  readonly cursorOffsetY: number
  /** Absolute BG palette index of the palette's first colour. */
  readonly paletteBaseIndex: number
  readonly tilemapWidth: number
  readonly tilemapHeight: number
}

export interface RegionMapGraphicsData {
  readonly variant: RegionMapVariant
  /** 8bpp tile data, tiled, exactly as the ROM holds it. */
  readonly tiles: Uint8Array
  readonly tileCount: number
  /**
   * `-num_tiles` from the INCGFX line, or null where the build states none.
   *
   * Kept rather than folded into `tileCount` because the two disagreeing is
   * the interesting case: Hoenn's sheet holds 240 tiles and the build ships
   * 233, and an importer that writes a 240-tile sheet back has silently grown
   * the asset past what `region_map.c` will accept.
   */
  readonly declaredTileCount: number | null
  /** Whole 8x8 tiles in the source sheet, before the declared count applies. */
  readonly sheetTileCount: number
  /** One byte per entry — a plain tile id, no flip or palette bits. */
  readonly tilemap: Uint8Array
  readonly tilemapWidth: number
  readonly tilemapHeight: number
  /** Little-endian BGR555 pairs, in slot order. */
  readonly palette: Uint8Array
  readonly paletteColorCount: number
  readonly paletteBaseIndex: number
  readonly sheetWidth: number
  readonly sheetHeight: number
}

export interface RegionMapLayoutData {
  readonly variant: RegionMapVariant
  /** `width * height` MAPSEC ids, row-major. */
  readonly grid: Uint8Array
  readonly width: number
  readonly height: number
  readonly cursorOffsetX: number
  readonly cursorOffsetY: number
}

export interface ProjectRegionMap {
  readonly variant: RegionMapVariant
  readonly shape: RegionMapShape
  readonly sections: RegionMapSectionIndex
  readonly graphics: RegionMapGraphicsData
  readonly layout: RegionMapLayoutData
}

/**
 * The section list, in MAPSEC order.
 *
 * Reads only the JSON. `region_map_entries.h` holds the same data in a form
 * that is easier to parse and is regenerated from this file on every build, so
 * consulting it would mean reading yesterday's answer.
 */
export function readRegionMapSectionIndex(rootPath: string): RegionMapSectionIndex {
  const path = join(rootPath, PATHS.regionMapSections)

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (cause) {
    throw new RegionMapReadError(
      `${PATHS.regionMapSections} could not be read: ${(cause as Error).message}`
    )
  }

  const entries = (parsed as { map_sections?: unknown })?.map_sections
  if (!Array.isArray(entries)) {
    throw new RegionMapReadError(`${PATHS.regionMapSections} has no map_sections array`)
  }

  const sections: RegionMapSectionRecord[] = []
  const bySymbol = new Map<string, RegionMapSectionRecord>()

  entries.forEach((entry, id) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new RegionMapReadError(`Section ${id} is not an object`)
    }
    const raw = entry as Record<string, unknown>
    const symbol = raw.id
    if (typeof symbol !== 'string' || symbol === '') {
      throw new RegionMapReadError(`Section ${id} has no id`)
    }
    if (bySymbol.has(symbol)) {
      throw new RegionMapReadError(`${symbol} is declared twice; MAPSEC ids would collide`)
    }

    const record: RegionMapSectionRecord = {
      id,
      symbol,
      name: typeof raw.name === 'string' ? raw.name : SECTION_DEFAULTS.name,
      x: numberOr(raw.x, SECTION_DEFAULTS.x, symbol, 'x'),
      y: numberOr(raw.y, SECTION_DEFAULTS.y, symbol, 'y'),
      width: numberOr(raw.width, SECTION_DEFAULTS.width, symbol, 'width'),
      height: numberOr(raw.height, SECTION_DEFAULTS.height, symbol, 'height'),
      declaresRectangle:
        raw.x !== undefined ||
        raw.y !== undefined ||
        raw.width !== undefined ||
        raw.height !== undefined,
      raw
    }

    sections.push(record)
    bySymbol.set(symbol, record)
  })

  // A grid cell and a save file both hold a MAPSEC in one byte
  // (`mapsec_u8_t` in include/gametypes.h), so a project that grew past 255
  // sections has outgrown this representation rather than merely surprised it.
  if (sections.length > 0xff) {
    throw new RegionMapReadError(
      `The project declares ${sections.length} sections, which do not fit the u8 MAPSEC ids ` +
        'the section grid and the save file use'
    )
  }

  return { sections, bySymbol, noneId: sections.length, count: sections.length + 1 }
}

export function readRegionMapShape(rootPath: string): RegionMapShape {
  const source = readSource(rootPath)

  const paletteBank = /regionMapPalette\s*,\s*BG_PLTT_ID\(\s*(\d+)\s*\)/.exec(source)
  if (!paletteBank) {
    throw new RegionMapReadError(
      `${REGION_MAP_SOURCE} does not load the region map palette through BG_PLTT_ID; ` +
        'the palette base index cannot be read'
    )
  }

  const side = readAffineScreenSide(source)

  return {
    layoutWidth: readDefine(source, 'MAP_WIDTH'),
    layoutHeight: readDefine(source, 'MAP_HEIGHT'),
    cursorOffsetX: readDefine(source, 'MAPCURSOR_X_MIN'),
    cursorOffsetY: readDefine(source, 'MAPCURSOR_Y_MIN'),
    paletteBaseIndex: Number.parseInt(paletteBank[1], 10) * COLORS_PER_PALETTE,
    tilemapWidth: side,
    tilemapHeight: side
  }
}

export function readRegionMapGraphics(
  rootPath: string,
  variant: RegionMapVariant = HOENN_REGION_MAP,
  shape: RegionMapShape = readRegionMapShape(rootPath)
): RegionMapGraphicsData {
  const directory = join(rootPath, REGION_MAP_GRAPHICS_DIRECTORY)
  const sheet = decodeIndexedPng(readBinary(join(directory, variant.tilesFile), variant.tilesFile))

  if (sheet.width % TILE_SIZE !== 0 || sheet.height % TILE_SIZE !== 0) {
    throw new RegionMapReadError(
      `${variant.tilesFile} is ${sheet.width}x${sheet.height}, which is not a whole number of tiles`
    )
  }

  const sheetTileCount = (sheet.width / TILE_SIZE) * (sheet.height / TILE_SIZE)
  const declaredTileCount = readDeclaredTileCount(
    readSource(rootPath),
    `${REGION_MAP_GRAPHICS_DIRECTORY}/${variant.tilesFile}`
  )
  const tileCount = declaredTileCount ?? sheetTileCount

  const tilemap = readBinary(join(directory, variant.tilemapFile), variant.tilemapFile)
  const expected = shape.tilemapWidth * shape.tilemapHeight
  if (tilemap.length !== expected) {
    throw new RegionMapReadError(
      `${variant.tilemapFile} is ${tilemap.length} bytes where the ` +
        `${shape.tilemapWidth}x${shape.tilemapHeight} affine screen needs ${expected}`
    )
  }

  const palette = readJascPal(join(directory, variant.paletteFile), variant.paletteFile)

  return {
    variant,
    tiles: fitToTileCount(
      encodeTiled8bppIndices(sheet.indices, sheet.width, sheet.height),
      tileCount
    ),
    tileCount,
    declaredTileCount,
    sheetTileCount,
    tilemap,
    tilemapWidth: shape.tilemapWidth,
    tilemapHeight: shape.tilemapHeight,
    palette,
    paletteColorCount: palette.length / 2,
    paletteBaseIndex: shape.paletteBaseIndex,
    sheetWidth: sheet.width,
    sheetHeight: sheet.height
  }
}

/**
 * The semantic grid the in-game cursor reads.
 *
 * Cells are written as MAPSEC symbols, so the section index has to be in hand
 * before this can produce numbers. `MAPSEC_NONE` resolves to `sections.noneId`
 * and is the majority of most grids; anything else that does not resolve is a
 * genuine break, and the compiler would refuse the same file, so it throws.
 */
export function readRegionMapLayoutGrid(
  rootPath: string,
  sections: RegionMapSectionIndex,
  variant: RegionMapVariant = HOENN_REGION_MAP,
  shape: RegionMapShape = readRegionMapShape(rootPath)
): RegionMapLayoutData {
  const relativePath = `${REGION_MAP_DATA_DIRECTORY}/${variant.layoutFile}`
  const source = readFileSync(join(rootPath, REGION_MAP_DATA_DIRECTORY, variant.layoutFile), 'utf8')

  const body = findDeclarationBody(source, variant.layoutSymbol)
  if (!body) {
    throw new RegionMapReadError(`${relativePath} does not declare ${variant.layoutSymbol}`)
  }

  const rows = splitTopLevel(body.text)
  if (rows.length !== shape.layoutHeight) {
    throw new RegionMapReadError(
      `${variant.layoutSymbol} has ${rows.length} rows where MAP_HEIGHT is ${shape.layoutHeight}`
    )
  }

  const grid = new Uint8Array(shape.layoutWidth * shape.layoutHeight)

  rows.forEach((row, y) => {
    const inner = /^\{([\s\S]*)\}$/.exec(row.text)
    if (!inner) {
      throw new RegionMapReadError(`${variant.layoutSymbol} row ${y} is not a braced row`)
    }

    const cells = splitTopLevel(inner[1])
    if (cells.length !== shape.layoutWidth) {
      throw new RegionMapReadError(
        `${variant.layoutSymbol} row ${y} has ${cells.length} cells where MAP_WIDTH is ${shape.layoutWidth}`
      )
    }

    cells.forEach((cell, x) => {
      grid[y * shape.layoutWidth + x] = resolveSectionId(sections, cell.text, variant, x, y)
    })
  })

  return {
    variant,
    grid,
    width: shape.layoutWidth,
    height: shape.layoutHeight,
    cursorOffsetX: shape.cursorOffsetX,
    cursorOffsetY: shape.cursorOffsetY
  }
}

/** Everything one region map needs, read once. */
export function readProjectRegionMap(
  rootPath: string,
  variant: RegionMapVariant = HOENN_REGION_MAP
): ProjectRegionMap {
  const shape = readRegionMapShape(rootPath)
  const sections = readRegionMapSectionIndex(rootPath)

  return {
    variant,
    shape,
    sections,
    graphics: readRegionMapGraphics(rootPath, variant, shape),
    layout: readRegionMapLayoutGrid(rootPath, sections, variant, shape)
  }
}

/** The variants whose five files are all present in this checkout. */
export function listRegionMapVariants(rootPath: string): RegionMapVariant[] {
  const graphics = join(rootPath, REGION_MAP_GRAPHICS_DIRECTORY)
  const data = join(rootPath, REGION_MAP_DATA_DIRECTORY)

  return REGION_MAP_VARIANTS.filter(
    (variant) =>
      existsSync(join(graphics, variant.tilesFile)) &&
      existsSync(join(graphics, variant.tilemapFile)) &&
      existsSync(join(graphics, variant.paletteFile)) &&
      existsSync(join(data, variant.layoutFile))
  )
}

function resolveSectionId(
  sections: RegionMapSectionIndex,
  symbol: string,
  variant: RegionMapVariant,
  x: number,
  y: number
): number {
  if (symbol === 'MAPSEC_NONE') return sections.noneId

  const section = sections.bySymbol.get(symbol)
  if (!section) {
    throw new RegionMapReadError(
      `${variant.layoutSymbol} cell ${x}, ${y} names ${symbol}, which no section declares`
    )
  }

  return section.id
}

/**
 * `#define NAME 28`, and only that form.
 *
 * The computed siblings — `MAPCURSOR_X_MAX (MAPCURSOR_X_MIN + MAP_WIDTH - 1)` —
 * are deliberately not evaluated here; every value this reader wants is a plain
 * literal, and the moment that stops being true it should fail loudly rather
 * than half-evaluate an expression.
 */
function readDefine(source: string, name: string): number {
  const match = new RegExp(`^[ \\t]*#define[ \\t]+${name}[ \\t]+(-?\\d+)[ \\t]*$`, 'm').exec(source)
  if (!match) {
    throw new RegionMapReadError(`${REGION_MAP_SOURCE} does not define ${name} as a plain number`)
  }
  return Number.parseInt(match[1], 10)
}

/**
 * The affine background's side in tiles, from the BG template that declares it.
 *
 * `screenSize` is an enum, not a measurement: 0 through 3 select 16, 32, 64 and
 * 128 tiles square. The region map's layer is the one with `paletteMode = 1`,
 * because 8bpp and affine are the same choice on this hardware and no other
 * layer in the file makes it.
 */
function readAffineScreenSide(source: string): number {
  const body = findDeclarationBody(source, 'sFlyMapBgTemplates')
  if (!body) {
    throw new RegionMapReadError(`${REGION_MAP_SOURCE} does not declare sFlyMapBgTemplates`)
  }

  for (const template of splitTopLevel(body.text)) {
    if (!/\.\s*paletteMode\s*=\s*1\b/.test(template.text)) continue

    const screenSize = /\.\s*screenSize\s*=\s*(\d+)/.exec(template.text)
    if (!screenSize) break
    return 16 << Number.parseInt(screenSize[1], 10)
  }

  throw new RegionMapReadError(
    `${REGION_MAP_SOURCE} has no 8bpp entry in sFlyMapBgTemplates; the tilemap ` +
      'dimensions cannot be read'
  )
}

/**
 * `-num_tiles N` from the INCGFX line that names this sheet.
 *
 * Returns null when the build passes no count, which is a real answer: the four
 * FRLG sheets declare none and are used whole. Only Hoenn's is trimmed.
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

/**
 * Trims or zero-fills tile data to the count the build ships.
 *
 * Both directions occur in principle and neither is an error the reader can
 * settle: gbagfx pads a short sheet and drops the tail of a long one, and
 * `-Wnum_tiles` is exactly the flag that says the author knows. Matching that
 * behaviour keeps the editor showing the tiles the ROM will contain.
 */
function fitToTileCount(tiles: Uint8Array, tileCount: number): Uint8Array {
  const wanted = tileCount * BYTES_PER_8BPP_TILE
  if (tiles.length === wanted) return tiles
  if (tiles.length > wanted) return tiles.slice(0, wanted)

  const padded = new Uint8Array(wanted)
  padded.set(tiles)
  return padded
}

/** Packs row-major palette indices into the GBA's tile-major 8bpp layout. */
function encodeTiled8bppIndices(
  pixels: ArrayLike<number>,
  width: number,
  height: number
): Uint8Array {
  const tiles = new Uint8Array(width * height)
  const tilesPerRow = width / TILE_SIZE

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const tileIndex = Math.floor(y / TILE_SIZE) * tilesPerRow + Math.floor(x / TILE_SIZE)
      const pixelInTile = (y & 7) * TILE_SIZE + (x & 7)
      tiles[tileIndex * BYTES_PER_8BPP_TILE + pixelInTile] = pixels[y * width + x]
    }
  }

  return tiles
}

/**
 * A JASC-PAL file as BGR555 words.
 *
 * The same conversion `tilesets.ts` performs, kept separate rather than
 * exported from there because the two disagree about shape: a tileset's
 * palettes are numbered files in fixed sixteen-colour slots, and a region map
 * has one flat run of colours that lands at an absolute index. Truncating the
 * low three bits of each channel is what gbagfx does, so anything cleverer
 * would show colours the built ROM does not have.
 */
function readJascPal(path: string, label: string): Uint8Array {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new RegionMapReadError(`Could not read ${label}`)
  }

  const lines = text.split(/\r?\n/).map((line) => line.trim())
  if (lines[0] !== 'JASC-PAL') throw new RegionMapReadError(`${label} is not a JASC-PAL file`)

  const declared = Number.parseInt(lines[2] ?? '', 10)
  if (!Number.isInteger(declared) || declared <= 0) {
    throw new RegionMapReadError(`${label} does not declare a colour count`)
  }

  const palette = new Uint8Array(declared * 2)
  for (let index = 0; index < declared; index += 1) {
    const line = lines[3 + index]
    if (line === undefined || line === '') {
      throw new RegionMapReadError(`${label} declares ${declared} colours but holds ${index}`)
    }

    const parts = line.split(/\s+/).map((part) => Number.parseInt(part, 10))
    if (parts.length < 3 || parts.some((part) => !Number.isInteger(part))) {
      throw new RegionMapReadError(`${label} line ${4 + index} is not an RGB triple`)
    }

    const color =
      (((parts[2] >> 3) & 0x1f) << 10) | (((parts[1] >> 3) & 0x1f) << 5) | ((parts[0] >> 3) & 0x1f)
    palette[index * 2] = color & 0xff
    palette[index * 2 + 1] = (color >> 8) & 0xff
  }

  return palette
}

function readSource(rootPath: string): string {
  try {
    return readFileSync(join(rootPath, REGION_MAP_SOURCE), 'utf8')
  } catch {
    throw new RegionMapReadError(`${REGION_MAP_SOURCE} could not be read`)
  }
}

function readBinary(path: string, label: string): Uint8Array {
  try {
    return new Uint8Array(readFileSync(path))
  } catch {
    throw new RegionMapReadError(`${label} could not be read`)
  }
}

function numberOr(value: unknown, fallback: number, symbol: string, field: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RegionMapReadError(`${symbol}.${field} is ${String(value)}, not a whole number`)
  }
  return value
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
