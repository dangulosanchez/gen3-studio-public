import { encodeBgr555, unpackBgr555 } from './color'
import { BYTES_PER_8BPP_TILE, TILE_SIZE, type Bgr555 } from './tiles'

/**
 * Turning an arbitrary image into an 8bpp affine background.
 *
 * This is the region map's shape, and it is *not* the tileset pipeline with a
 * different bit depth. Two constraints invert:
 *
 * - **No per-tile palette bank.** An 8bpp pixel indexes palette memory
 *   absolutely, so the hard part of `importTiledGraphics` — partitioning tiles
 *   into banks whose colour unions fit sixteen — does not exist here. There is
 *   one flat palette for the whole image.
 * - **No flip bits.** An affine tilemap entry is one plain byte naming a tile,
 *   with nowhere to put the H and V flags a 4bpp entry carries. Deduplication is
 *   therefore exact-match only, and the four-orientation trick that makes tileset
 *   imports viable is unavailable rather than merely unused.
 *
 * What is the same is the discipline: quantize before anything else, never drop
 * colour silently, and report what each stage cost.
 *
 * Deliberately free of any ROM concept. It takes pixels and returns tiles, a
 * palette, and one byte per tile position; where those bytes land in a 64x64
 * screen, and what base index the pixels are offset by, is the caller's
 * business.
 */

export interface RegionImportOptions {
  readonly width: number
  readonly height: number
  /** Colours the target palette can hold. */
  readonly maxColors: number
  /** Tiles the target can hold, after deduplication. */
  readonly maxTiles: number
  /**
   * Alpha below this counts as transparent.
   *
   * An affine background has no transparent index of its own — only absolute
   * palette index 0 is transparent, and that belongs to another bank. Pixels
   * below the threshold therefore become palette entry 0 of *this* palette,
   * which is an ordinary opaque colour, and the count is reported so the caller
   * can say so rather than discover it.
   */
  readonly alphaThreshold?: number
}

/** One colour that did not survive the palette budget. */
export interface ColorMerge {
  /** The colour the image asked for. */
  readonly from: Bgr555
  /** The colour it was drawn with instead. */
  readonly to: Bgr555
  readonly pixels: number
  /** Largest per-channel move, in eight-bit terms. */
  readonly shift: number
}

export interface RegionImportReport {
  readonly quantize: {
    readonly colorsBefore: number
    readonly colorsAfter: number
    /** Largest per-channel move, in eight-bit terms. */
    readonly worstShift: number
    /** Pixels below the alpha threshold, drawn as palette entry 0. */
    readonly transparentPixels: number
  }
  readonly slice: {
    readonly tilesWide: number
    readonly tilesTall: number
    readonly tiles: number
  }
  readonly palette: {
    readonly used: number
    readonly capacity: number
    /** Colours folded into a neighbour to fit the budget. */
    readonly merged: number
    /** Pixels drawn with a colour the image did not ask for. */
    readonly pixelsShifted: number
  }
  readonly dedup: {
    readonly unique: number
    /** Share of tiles removed, 0 to 1. */
    readonly ratio: number
  }
}

export interface ImportedRegionGraphics {
  /** 8bpp pixels, 64 bytes per tile, as indices into `palette`. */
  readonly tiles: Uint8Array
  readonly tileCount: number
  /** Exactly `used` BGR555 colours, most-used first. */
  readonly palette: Uint16Array
  /** One byte per tile position, row-major. */
  readonly tilemap: Uint8Array
  readonly tilemapWidth: number
  readonly tilemapHeight: number
  readonly report: RegionImportReport
  /** Every colour the budget cost, worst first. Empty when nothing was lost. */
  readonly merges: readonly ColorMerge[]
  /** Things the user must decide about; empty when the import was lossless. */
  readonly problems: readonly string[]
}

export class RegionImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegionImportError'
  }
}

/** One byte per entry, so no tilemap can name a tile past this. */
export const MAX_AFFINE_TILE_ID = 0xff

export interface SheetTilemapSource {
  /** The tile sheet's pixels, RGBA. */
  readonly sheet: Uint8Array
  readonly sheetWidth: number
  readonly sheetHeight: number
  /** One byte per cell, row-major, naming a tile in the sheet. */
  readonly tilemap: Uint8Array
  /** Cells per row. The row count follows from the tilemap's length. */
  readonly widthTiles: number
}

export interface ComposedSheet {
  readonly rgba: Uint8Array
  readonly width: number
  readonly height: number
  /** Distinct tiles the tilemap actually names. */
  readonly referencedTiles: number
}

/**
 * Draws a tile sheet through a tilemap into one flat image.
 *
 * A great deal of region map art travels as this pair rather than as a finished
 * picture — a sheet of tiles plus a raw byte-per-cell map, which is what tile
 * editors and older ROM tools export. Composing it here means the import
 * pipeline keeps exactly one input shape (pixels) instead of growing a second
 * path, and the pipeline's own deduplication recovers the sheet's tiles anyway:
 * flattening and re-deduplicating is lossless, not wasteful.
 *
 * The sheet's tiles are indexed left-to-right, top-to-bottom, which is the
 * layout every tool that emits these pairs uses.
 */
export function composeSheetTilemap(source: SheetTilemapSource): ComposedSheet {
  const { sheet, sheetWidth, sheetHeight, tilemap, widthTiles } = source

  if (sheetWidth % TILE_SIZE !== 0 || sheetHeight % TILE_SIZE !== 0) {
    throw new RegionImportError(
      `The tile sheet is ${sheetWidth}x${sheetHeight}; both sides must be multiples of ${TILE_SIZE}`
    )
  }
  if (sheet.length < sheetWidth * sheetHeight * 4) {
    throw new RegionImportError('Sheet pixel data is smaller than its dimensions claim')
  }
  if (widthTiles < 1) throw new RegionImportError('A tilemap needs at least one cell per row')
  if (tilemap.length % widthTiles !== 0) {
    throw new RegionImportError(
      `A ${tilemap.length}-byte tilemap does not divide into rows of ${widthTiles}. ` +
        'Check the width, or the file may not be a raw tilemap.'
    )
  }

  const sheetTilesWide = sheetWidth / TILE_SIZE
  const sheetTiles = sheetTilesWide * (sheetHeight / TILE_SIZE)
  const heightTiles = tilemap.length / widthTiles

  const referenced = new Set<number>()
  for (const tile of tilemap) {
    if (tile >= sheetTiles) {
      throw new RegionImportError(
        `The tilemap names tile ${tile}, but the sheet holds only ${sheetTiles}. ` +
          'The two files may not belong together.'
      )
    }
    referenced.add(tile)
  }

  const width = widthTiles * TILE_SIZE
  const height = heightTiles * TILE_SIZE
  const rgba = new Uint8Array(width * height * 4)

  for (let cellY = 0; cellY < heightTiles; cellY += 1) {
    for (let cellX = 0; cellX < widthTiles; cellX += 1) {
      const tile = tilemap[cellY * widthTiles + cellX]
      const sourceX = (tile % sheetTilesWide) * TILE_SIZE
      const sourceY = Math.floor(tile / sheetTilesWide) * TILE_SIZE

      for (let y = 0; y < TILE_SIZE; y += 1) {
        const from = ((sourceY + y) * sheetWidth + sourceX) * 4
        const to = ((cellY * TILE_SIZE + y) * width + cellX * TILE_SIZE) * 4
        rgba.set(sheet.subarray(from, from + TILE_SIZE * 4), to)
      }
    }
  }

  return { rgba, width, height, referencedTiles: referenced.size }
}

/**
 * Widths that divide a raw tilemap evenly, likeliest first.
 *
 * A raw tilemap has no header, so its width is genuinely ambiguous — 600 bytes
 * is 30x20 or 20x30 or 24x25. Rather than guess silently, the panel offers the
 * divisors and previews the choice, because a wrong width produces an
 * unmistakably scrambled picture and the user resolves it in one glance.
 *
 * The GBA screen is 30x20 tiles, so 30 leads when it fits.
 */
export function plausibleTilemapWidths(byteLength: number): readonly number[] {
  const widths: number[] = []
  for (let width = 1; width <= byteLength; width += 1) {
    if (byteLength % width === 0) widths.push(width)
  }

  return widths.sort((left, right) => {
    const score = (width: number): number =>
      width === 30 ? 0 : width === 32 || width === 64 ? 1 : Math.abs(width - 30) / 1000 + 2
    return score(left) - score(right)
  })
}

export interface SheetImportOptions {
  readonly width: number
  readonly height: number
  /** Colours the target palette can hold. */
  readonly maxColors: number
  /**
   * A colour to treat as "empty", with a small tolerance for anti-aliased
   * edges. Community tile sheets conventionally mark unused space with magenta
   * rather than alpha; keyed pixels become palette entry 0.
   */
  readonly keyColor?: { readonly r: number; readonly g: number; readonly b: number }
  readonly alphaThreshold?: number
}

export interface ImportedSheetGraphics {
  /** 8bpp pixels, 64 per tile, as indices into `palette` — in sheet order. */
  readonly tiles: Uint8Array
  readonly tileCount: number
  readonly palette: Uint16Array
  readonly merges: readonly ColorMerge[]
  readonly problems: readonly string[]
  /** Pixels that were alpha-transparent or matched the key colour. */
  readonly keyedPixels: number
}

const KEY_TOLERANCE = 24

/**
 * Slices a tile sheet positionally: sheet cell N becomes tile N, no
 * deduplication and no derived tilemap.
 *
 * `importRegionGraphics` exists to turn a *picture* into a background, and its
 * dedup invents the tile numbering. This exists for the opposite contract —
 * the sheet's own numbering is the point, because a tilemap somewhere already
 * names those positions and must go on meaning the same art. Quantization and
 * the palette budget are the same discipline as the picture pipeline; only the
 * numbering differs.
 */
export function importSheetGraphics(
  rgba: Uint8Array,
  options: SheetImportOptions
): ImportedSheetGraphics {
  const { width, height } = options
  if (width % TILE_SIZE !== 0 || height % TILE_SIZE !== 0) {
    throw new RegionImportError(
      `The sheet is ${width}x${height}; both sides must be multiples of ${TILE_SIZE}`
    )
  }
  if (rgba.length < width * height * 4) {
    throw new RegionImportError('Sheet pixel data is smaller than its dimensions claim')
  }

  const problems: string[] = []
  const alphaThreshold = options.alphaThreshold ?? 128
  const key = options.keyColor
  const quantized = new Int32Array(width * height)
  const counts = new Map<Bgr555, number>()
  let keyedPixels = 0

  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const at = pixel * 4
    const red = rgba[at]
    const green = rgba[at + 1]
    const blue = rgba[at + 2]
    const keyed =
      rgba[at + 3] < alphaThreshold ||
      (key !== undefined &&
        Math.abs(red - key.r) < KEY_TOLERANCE &&
        Math.abs(green - key.g) < KEY_TOLERANCE &&
        Math.abs(blue - key.b) < KEY_TOLERANCE)

    if (keyed) {
      quantized[pixel] = -1
      keyedPixels += 1
      continue
    }

    const color = encodeBgr555(red, green, blue)
    quantized[pixel] = color
    counts.set(color, (counts.get(color) ?? 0) + 1)
  }

  const reserved = keyedPixels > 0 ? 1 : 0
  const budget = Math.max(0, options.maxColors - reserved)
  const { keep, substitute, merges } = fitPalette(counts, budget)

  const palette = new Uint16Array(reserved + keep.length)
  const indexOfColor = new Map<Bgr555, number>()
  keep.forEach((color, position) => {
    palette[reserved + position] = color
    indexOfColor.set(color, reserved + position)
  })

  if (merges.length > 0) {
    problems.push(
      `${counts.size} colours do not fit ${options.maxColors}. ${merges.length} were folded ` +
        'into their nearest neighbour — check that none of them belongs to a tile the map uses.'
    )
  }

  const tilesWide = width / TILE_SIZE
  const tileCount = tilesWide * (height / TILE_SIZE)
  const tiles = new Uint8Array(tileCount * BYTES_PER_8BPP_TILE)

  for (let tile = 0; tile < tileCount; tile += 1) {
    const originX = (tile % tilesWide) * TILE_SIZE
    const originY = Math.floor(tile / tilesWide) * TILE_SIZE
    for (let y = 0; y < TILE_SIZE; y += 1) {
      for (let x = 0; x < TILE_SIZE; x += 1) {
        const color = quantized[(originY + y) * width + originX + x]
        const resolved =
          color < 0 ? 0 : (indexOfColor.get(color) ?? indexOfColor.get(substitute.get(color) ?? -1))
        tiles[tile * BYTES_PER_8BPP_TILE + y * TILE_SIZE + x] = resolved ?? 0
      }
    }
  }

  if (tileCount > MAX_AFFINE_TILE_ID + 1) {
    problems.push(
      `${tileCount} sheet tiles cannot all be addressed: a tilemap entry is one byte, so ` +
        `${MAX_AFFINE_TILE_ID + 1} is the hard ceiling.`
    )
  }

  return { tiles, tileCount, palette, merges, problems, keyedPixels }
}

export function importRegionGraphics(
  rgba: Uint8Array,
  options: RegionImportOptions
): ImportedRegionGraphics {
  const { width, height } = options
  if (width % TILE_SIZE !== 0 || height % TILE_SIZE !== 0) {
    throw new RegionImportError(
      `Image is ${width}x${height}; both sides must be multiples of ${TILE_SIZE}`
    )
  }
  if (rgba.length < width * height * 4) {
    throw new RegionImportError('Pixel data is smaller than the dimensions claim')
  }
  if (options.maxColors < 1) throw new RegionImportError('At least one colour is needed')

  const problems: string[] = []

  // ── 1. Quantize ─────────────────────────────────────────────────────────
  // Before anything else: dedup and the palette budget both operate on final
  // colours, and running them on 24-bit input produces wrong answers that look
  // right.
  const alphaThreshold = options.alphaThreshold ?? 128
  const quantized = new Int32Array(width * height)
  const counts = new Map<Bgr555, number>()
  const before = new Set<number>()
  let worstShift = 0
  let transparentPixels = 0

  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const at = pixel * 4
    const alpha = rgba[at + 3]

    let color: Bgr555
    if (alpha < alphaThreshold) {
      // No transparent index exists in this format; entry 0 is where such
      // pixels go, and the report says how many there were.
      color = -1
      transparentPixels += 1
    } else {
      const red = rgba[at]
      const green = rgba[at + 1]
      const blue = rgba[at + 2]
      before.add((red << 16) | (green << 8) | blue)

      color = encodeBgr555(red, green, blue)
      const channels = unpackBgr555(color)
      worstShift = Math.max(
        worstShift,
        Math.abs(red - expand(channels.red)),
        Math.abs(green - expand(channels.green)),
        Math.abs(blue - expand(channels.blue))
      )
    }

    quantized[pixel] = color
    if (color >= 0) counts.set(color, (counts.get(color) ?? 0) + 1)
  }

  const colorsAfter = counts.size

  // ── 2. Fit the palette ──────────────────────────────────────────────────
  // Reserve entry 0 for alpha-transparent pixels only when there are any;
  // otherwise the whole budget is available to real colours.
  const reserved = transparentPixels > 0 ? 1 : 0
  const budget = Math.max(0, options.maxColors - reserved)
  const { keep, substitute, merges } = fitPalette(counts, budget)

  const palette = new Uint16Array(reserved + keep.length)
  const indexOfColor = new Map<Bgr555, number>()
  keep.forEach((color, position) => {
    palette[reserved + position] = color
    indexOfColor.set(color, reserved + position)
  })

  if (merges.length > 0) {
    const pixels = merges.reduce((total, merge) => total + merge.pixels, 0)
    problems.push(
      `${colorsAfter} colours do not fit ${options.maxColors}. ${merges.length} were folded into ` +
        `their nearest neighbour, changing ${pixels} pixel(s). See the merge list for which.`
    )
  }

  // ── 3. Slice and index ──────────────────────────────────────────────────
  const tilesWide = width / TILE_SIZE
  const tilesTall = height / TILE_SIZE
  const tileCount = tilesWide * tilesTall

  const indexed: Uint8Array[] = []
  for (let tile = 0; tile < tileCount; tile += 1) {
    const pixels = new Uint8Array(BYTES_PER_8BPP_TILE)
    const originX = (tile % tilesWide) * TILE_SIZE
    const originY = Math.floor(tile / tilesWide) * TILE_SIZE

    for (let y = 0; y < TILE_SIZE; y += 1) {
      for (let x = 0; x < TILE_SIZE; x += 1) {
        const color = quantized[(originY + y) * width + originX + x]
        if (color < 0) {
          pixels[y * TILE_SIZE + x] = 0
          continue
        }
        const resolved = indexOfColor.get(color) ?? indexOfColor.get(substitute.get(color) ?? -1)
        pixels[y * TILE_SIZE + x] = resolved ?? 0
      }
    }
    indexed.push(pixels)
  }

  // ── 4. Deduplicate ──────────────────────────────────────────────────────
  // Exact match only. A one-byte tilemap entry has no flip bits, so a mirrored
  // tile genuinely costs a second slot here.
  const unique: Uint8Array[] = []
  const canonical = new Map<string, number>()
  const tilemap = new Uint8Array(tileCount)

  for (let tile = 0; tile < tileCount; tile += 1) {
    const key = keyOf(indexed[tile])
    let tileId = canonical.get(key)
    if (tileId === undefined) {
      tileId = unique.length
      canonical.set(key, tileId)
      unique.push(indexed[tile])
    }
    tilemap[tile] = tileId & 0xff
  }

  if (unique.length > MAX_AFFINE_TILE_ID + 1) {
    problems.push(
      `${unique.length} distinct tiles cannot be addressed: a tilemap entry is one byte, so ` +
        `${MAX_AFFINE_TILE_ID + 1} is the hard ceiling. Simplify the artwork.`
    )
  } else if (unique.length > options.maxTiles) {
    problems.push(
      `${unique.length} distinct tiles is more than the ${options.maxTiles} this background holds. ` +
        'Simplify the artwork, or reduce the area it covers.'
    )
  }

  const tiles = new Uint8Array(unique.length * BYTES_PER_8BPP_TILE)
  unique.forEach((pixels, index) => tiles.set(pixels, index * BYTES_PER_8BPP_TILE))

  return {
    tiles,
    tileCount: unique.length,
    palette,
    tilemap,
    tilemapWidth: tilesWide,
    tilemapHeight: tilesTall,
    merges,
    problems,
    report: {
      quantize: {
        colorsBefore: before.size,
        colorsAfter,
        worstShift,
        transparentPixels
      },
      slice: { tilesWide, tilesTall, tiles: tileCount },
      palette: {
        used: palette.length,
        capacity: options.maxColors,
        merged: merges.length,
        pixelsShifted: merges.reduce((total, merge) => total + merge.pixels, 0)
      },
      dedup: {
        unique: unique.length,
        ratio: tileCount === 0 ? 0 : 1 - unique.length / tileCount
      }
    }
  }
}

interface FittedPalette {
  /** Surviving colours, most-used first. */
  readonly keep: readonly Bgr555[]
  /** What each dropped colour is drawn with instead. */
  readonly substitute: ReadonlyMap<Bgr555, Bgr555>
  readonly merges: readonly ColorMerge[]
}

/**
 * Reduces a colour census to fit a budget.
 *
 * Rarest first, folded into the nearest surviving colour. Rarest-first is the
 * honest order: it minimises how many pixels change, and on real artwork the
 * rare colours are resampling artifacts and anti-aliased edges rather than
 * anything the artist chose.
 *
 * Every fold is recorded. A converter that quietly produces something which
 * looks nearly right is the failure mode this whole pipeline exists to avoid —
 * the wrongness shows up later, in a ROM, in a screen the user was not looking
 * at.
 */
function fitPalette(counts: ReadonlyMap<Bgr555, number>, budget: number): FittedPalette {
  const byUse = [...counts.entries()].sort((left, right) => right[1] - left[1])
  const keep = byUse.slice(0, budget).map(([color]) => color)
  const dropped = byUse.slice(budget)

  const substitute = new Map<Bgr555, Bgr555>()
  const merges: ColorMerge[] = []

  for (const [color, pixels] of dropped) {
    const nearest = nearestColor(color, keep)
    if (nearest === null) continue

    substitute.set(color, nearest)
    merges.push({ from: color, to: nearest, pixels, shift: channelShift(color, nearest) })
  }

  merges.sort((left, right) => right.shift - left.shift || right.pixels - left.pixels)
  return { keep, substitute, merges }
}

/** The closest colour a palette actually holds. */
function nearestColor(color: Bgr555, palette: readonly Bgr555[]): Bgr555 | null {
  const wanted = unpackBgr555(color)
  let best: Bgr555 | null = null
  let bestDistance = Number.POSITIVE_INFINITY

  for (const candidate of palette) {
    const other = unpackBgr555(candidate)
    const distance =
      (wanted.red - other.red) ** 2 +
      (wanted.green - other.green) ** 2 +
      (wanted.blue - other.blue) ** 2
    if (distance >= bestDistance) continue
    bestDistance = distance
    best = candidate
  }

  return best
}

/** Largest per-channel difference between two colours, in eight-bit terms. */
function channelShift(left: Bgr555, right: Bgr555): number {
  const a = unpackBgr555(left)
  const b = unpackBgr555(right)
  return Math.max(
    Math.abs(expand(a.red) - expand(b.red)),
    Math.abs(expand(a.green) - expand(b.green)),
    Math.abs(expand(a.blue) - expand(b.blue))
  )
}

function expand(five: number): number {
  return Math.round((five * 255) / 31)
}

function keyOf(pixels: Uint8Array): string {
  let key = ''
  for (const value of pixels) key += value.toString(16).padStart(2, '0')
  return key
}
