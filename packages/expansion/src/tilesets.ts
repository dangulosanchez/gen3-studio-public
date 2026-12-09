import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { PATHS, TILESET_FILES } from './format-profile'

/**
 * Tilesets, reassembled into the shape the map canvas already draws.
 *
 * A ROM stores a tileset as four compressed blobs behind pointers. A project
 * stores the same four things as files, so this reader's whole job is to put
 * them back into the layout the existing renderer expects — and then nothing
 * downstream has to know which backend produced them.
 *
 * Two conversions are genuinely needed:
 *
 * **Linear to tiled.** `tiles.png` is an ordinary image, 128 pixels wide. GBA
 * tile data is a sequence of 8x8 blocks. `encodeTiled4bppIndices` does that
 * rearrangement, and it is the same function the overworld importer uses, so
 * the two paths cannot disagree about tile order.
 *
 * **JASC-PAL to BGR555.** Palette files are text with 8-bit RGB triples. The
 * hardware wants 5 bits per channel, packed little-endian. Truncating the low
 * three bits is what `gbagfx` does at build time, so doing anything cleverer
 * here — rounding, dithering — would make the editor show colours the built
 * ROM does not have.
 */

/** Eight 16-bit tile entries per metatile: four bottom-layer, four top. */
const BYTES_PER_METATILE = 16
const BYTES_PER_ATTRIBUTE = 2
const COLORS_PER_PALETTE = 16
const BYTES_PER_PALETTE = COLORS_PER_PALETTE * 2

export interface TilesetSource {
  /** `gTileset_General`, as a layout refers to it. */
  readonly symbol: string
  /** `primary/general`, relative to `data/tilesets`. */
  readonly relativePath: string
  readonly isSecondary: boolean
}

export interface TilesetData {
  readonly source: TilesetSource
  /**
   * 4bpp tile data, tiled, exactly as a ROM would hold it.
   *
   * Empty for a tileset that ships no `tiles.png` of its own — see
   * `hasOwnTiles`. Not an error: `secondary/secret_base` is real, in the
   * checkout, and keeps its metatiles beside per-variant subdirectories.
   */
  readonly tiles: Uint8Array
  /** BGR555 words, sixteen colours per palette, in slot order. */
  readonly palettes: Uint8Array
  readonly metatiles: Uint8Array
  readonly attributes: Uint8Array
  readonly metatileCount: number
  readonly paletteCount: number
  /** Pixel dimensions of the source sheet; zero when there is no sheet. */
  readonly sheetWidth: number
  readonly sheetHeight: number
  /**
   * False for a tileset that defines metatiles over graphics it does not own.
   *
   * The editor must know the difference. Refusing to open such a tileset hides
   * a real one; pretending it has tiles draws a blank sheet and invites someone
   * to "fix" the emptiness by importing over it.
   */
  readonly hasOwnTiles: boolean
}

export class TilesetReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TilesetReadError'
  }
}

/**
 * Every tileset in the project, indexed by the symbol layouts refer to.
 *
 * **Read from the declarations, not guessed from directory names.** The
 * convention is that `data/tilesets/primary/general` is `gTileset_General`, and
 * it holds for most of them — but the FRLG set keeps an underscore
 * (`gTileset_CableClub_Frlg`, from `cable_club_frlg`), so a rule derived from
 * the directory misses every one of them. They then look like tilesets the
 * project does not have, which is a confident wrong answer about a hundred
 * maps.
 *
 * So the chain is walked instead: `headers.h` declares `gTileset_X` with a
 * `.tiles` symbol, and `graphics.h` gives that symbol a file path whose
 * directory is the tileset. The directory-name convention stays as a fallback
 * for anything the headers do not declare.
 */
export function listTilesets(rootPath: string): Map<string, TilesetSource> {
  const found = new Map<string, TilesetSource>()

  for (const [symbol, relativePath] of declaredTilesets(rootPath)) {
    found.set(symbol, {
      symbol,
      relativePath,
      isSecondary: relativePath.startsWith('secondary/')
    })
  }

  for (const kind of ['primary', 'secondary'] as const) {
    const directory = join(rootPath, PATHS.tilesetDirectory, kind)
    if (!existsSync(directory)) continue

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue

      const derived = symbolForDirectory(entry.name)
      if (!found.has(derived)) {
        found.set(derived, {
          symbol: derived,
          relativePath: `${kind}/${entry.name}`,
          isSecondary: kind === 'secondary'
        })
      }

      // Tilesets nest. `secondary/secret_base` holds shared metatiles beside
      // `red_cave`, `brown_cave` and four more, each of which a layout names as
      // its own `gTileset_SecretBaseRedCave`. Scanning one level deep reported
      // every secret base map as having no tileset — they could not be drawn at
      // all, and the reason looked like missing data rather than a shallow walk.
      const nested = join(directory, entry.name)
      for (const child of readdirSync(nested, { withFileTypes: true })) {
        if (!child.isDirectory()) continue

        // Every tileset holds a `palettes/` directory, and some hold an
        // `anim/`. Descending without asking what is inside minted a phantom
        // `gTileset_BattleArenaPalettes` for each one — 228 reported where
        // there are 64, and a `listTilesets` map two thirds made of things that
        // are not tilesets. A real nested tileset has its own tiles or
        // metatiles; a palette directory has neither.
        if (!holdsTilesetData(join(nested, child.name))) continue

        const symbol = symbolForDirectory(`${entry.name}_${child.name}`)
        if (found.has(symbol)) continue
        found.set(symbol, {
          symbol,
          relativePath: `${kind}/${entry.name}/${child.name}`,
          isSecondary: kind === 'secondary'
        })
      }
    }
  }

  return found
}

/** Whether a directory is a tileset rather than one of a tileset's parts. */
function holdsTilesetData(directory: string): boolean {
  return existsSync(join(directory, 'tiles.png')) || existsSync(join(directory, 'metatiles.bin'))
}

/**
 * Symbol to directory, from the project's own declarations.
 *
 * Two hops, both plain: `headers.h` names each tileset's `.tiles` symbol, and
 * `graphics.h` gives that symbol an `INCGFX`/`INCBIN` path. The directory of
 * that path is the tileset's directory, whatever it happens to be called.
 */
function declaredTilesets(rootPath: string): Map<string, string> {
  const mapping = new Map<string, string>()

  const headers = readOptional(rootPath, 'src/data/tilesets/headers.h')
  const graphics = readOptional(rootPath, 'src/data/tilesets/graphics.h')
  if (headers === null || graphics === null) return mapping

  const paths = new Map<string, string>()
  for (const match of graphics.matchAll(/\b(gTilesetTiles_\w+)\s*\[\]\s*=\s*[^;]*?"([^"]+)"/g)) {
    paths.set(match[1], match[2])
  }

  for (const match of headers.matchAll(
    /\b(gTileset_\w+)\s*=\s*\{[\s\S]*?\.tiles\s*=\s*(gTilesetTiles_\w+)/g
  )) {
    const path = paths.get(match[2])
    if (path === undefined) continue

    // `data/tilesets/secondary/cable_club_frlg/tiles.png` -> `secondary/cable_club_frlg`
    const withinTilesets = path.replace(/^data\/tilesets\//, '')
    const directory = withinTilesets.slice(0, withinTilesets.lastIndexOf('/'))
    if (directory !== '') mapping.set(match[1], directory)
  }

  return mapping
}

function readOptional(rootPath: string, relative: string): string | null {
  try {
    return readFileSync(join(rootPath, relative), 'utf8')
  } catch {
    return null
  }
}

/** `general` becomes `gTileset_General`; `rustboro_gym` becomes `gTileset_RustboroGym`. */
export function symbolForDirectory(directoryName: string): string {
  const camel = directoryName
    .split('_')
    .filter((part) => part !== '')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
  return `gTileset_${camel}`
}

export function readTileset(rootPath: string, source: TilesetSource): TilesetData {
  const directory = join(rootPath, PATHS.tilesetDirectory, source.relativePath)

  const sheet = readOptionalSheet(join(directory, TILESET_FILES.tiles), source.relativePath)

  // A nested tileset holds its own graphics and inherits the metatiles beside
  // them. `secondary/secret_base/red_cave` is tiles and palettes only; the
  // metatile grid it draws with lives one level up in `secondary/secret_base`,
  // shared by all six cave and shrub variants. Reading strictly refuses six
  // real tilesets for a file that was never meant to be there.
  const metatiles = readInherited(directory, TILESET_FILES.metatiles, source.relativePath)
  const attributes = readInherited(directory, TILESET_FILES.attributes, source.relativePath)
  const { palettes, paletteCount } = readPalettes(
    join(directory, TILESET_FILES.palettes),
    source.relativePath
  )

  if (metatiles.length % BYTES_PER_METATILE !== 0) {
    throw new TilesetReadError(
      `${source.relativePath}/metatiles.bin is ${metatiles.length} bytes, not a multiple of ${BYTES_PER_METATILE}`
    )
  }

  const metatileCount = metatiles.length / BYTES_PER_METATILE
  const expectedAttributes = metatileCount * BYTES_PER_ATTRIBUTE

  // Expansion supports wider attribute words than vanilla's u16. Reading fewer
  // than expected means the two files disagree about how many metatiles exist,
  // which would draw the wrong behaviour on every metatile past the shortfall.
  if (attributes.length < expectedAttributes) {
    throw new TilesetReadError(
      `${source.relativePath} declares ${metatileCount} metatiles but has only ` +
        `${attributes.length} attribute bytes, expected ${expectedAttributes}`
    )
  }

  return {
    source,
    tiles: sheet
      ? encodeTiled4bppIndices(sheet.indices, sheet.width, sheet.height)
      : new Uint8Array(),
    palettes,
    metatiles,
    attributes,
    metatileCount,
    paletteCount,
    sheetWidth: sheet?.width ?? 0,
    sheetHeight: sheet?.height ?? 0,
    hasOwnTiles: sheet !== null
  }
}

/**
 * The tile sheet, where the tileset has one.
 *
 * Returns null rather than throwing for an absent file, because absence is a
 * real and valid shape: a tileset may define metatiles over graphics supplied
 * elsewhere. A malformed sheet still throws — that is a different thing, and
 * conflating the two would swallow a corrupt file as "no tiles".
 */
function readOptionalSheet(path: string, label: string) {
  if (!existsSync(path)) return null

  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch {
    throw new TilesetReadError(`${label}/tiles.png exists but could not be read`)
  }

  const decoded = decodeIndexedPng(new Uint8Array(bytes))

  if (decoded.width % 8 !== 0 || decoded.height % 8 !== 0) {
    throw new TilesetReadError(
      `${label}/tiles.png is ${decoded.width}x${decoded.height}, which is not a whole number of tiles`
    )
  }

  return decoded
}

/**
 * Reads `palettes/NN.pal`, keeping slot order and slot count.
 *
 * Files are numbered and the number *is* the palette slot — a metatile's
 * attribute word names a slot, not a file position — so a project missing
 * `03.pal` must still put `04.pal` in slot four. Reading the directory in sort
 * order would quietly shift every later palette by one.
 */
function readPalettes(directory: string, label: string) {
  // A tileset borrowing another's graphics borrows its palettes too.
  if (!existsSync(directory)) return { palettes: new Uint8Array(), paletteCount: 0 }

  const numbered = new Map<number, string>()
  for (const entry of readdirSync(directory)) {
    const match = entry.match(/^(\d+)\.pal$/i)
    if (match) numbered.set(Number.parseInt(match[1], 10), entry)
  }

  if (numbered.size === 0) return { palettes: new Uint8Array(), paletteCount: 0 }

  const highest = Math.max(...numbered.keys())
  const paletteCount = highest + 1
  const palettes = new Uint8Array(paletteCount * BYTES_PER_PALETTE)

  for (const [slot, fileName] of numbered) {
    const colors = parseJascPal(join(directory, fileName), `${label}/palettes/${fileName}`)
    for (let index = 0; index < Math.min(colors.length, COLORS_PER_PALETTE); index += 1) {
      const offset = slot * BYTES_PER_PALETTE + index * 2
      palettes[offset] = colors[index] & 0xff
      palettes[offset + 1] = (colors[index] >> 8) & 0xff
    }
  }

  return { palettes, paletteCount }
}

function parseJascPal(path: string, label: string): number[] {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new TilesetReadError(`Could not read ${label}`)
  }

  const lines = text.split(/\r?\n/).map((line) => line.trim())
  if (lines[0] !== 'JASC-PAL') {
    throw new TilesetReadError(`${label} is not a JASC-PAL file`)
  }

  const declared = Number.parseInt(lines[2] ?? '', 10)
  if (!Number.isInteger(declared) || declared <= 0) {
    throw new TilesetReadError(`${label} does not declare a colour count`)
  }

  const colors: number[] = []
  for (let index = 0; index < declared; index += 1) {
    const line = lines[3 + index]
    if (line === undefined || line === '') break

    const parts = line.split(/\s+/).map((part) => Number.parseInt(part, 10))
    if (parts.length < 3 || parts.some((part) => !Number.isInteger(part))) {
      throw new TilesetReadError(`${label} line ${4 + index} is not an RGB triple`)
    }

    // Truncate, matching gbagfx. Rounding would show colours the ROM lacks.
    const red = (parts[0] >> 3) & 0x1f
    const green = (parts[1] >> 3) & 0x1f
    const blue = (parts[2] >> 3) & 0x1f
    colors.push((blue << 10) | (green << 5) | red)
  }

  return colors
}

/**
 * A tileset's file, or the one its parent directory shares with it.
 *
 * Only one level up, and only when the tileset's own is absent — a deeper walk
 * would start finding files belonging to unrelated tilesets.
 */
function readInherited(directory: string, fileName: string, label: string): Uint8Array {
  const own = join(directory, fileName)
  if (existsSync(own)) return readBinary(own, label)

  const shared = join(directory, '..', fileName)
  if (existsSync(shared)) return readBinary(shared, label)

  throw new TilesetReadError(`${label} is missing ${fileName}`)
}

function readBinary(path: string, label: string): Uint8Array {
  try {
    return new Uint8Array(readFileSync(path))
  } catch {
    throw new TilesetReadError(`${label} is missing ${path.split('/').pop()}`)
  }
}
