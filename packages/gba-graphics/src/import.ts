import { encodeBgr555, unpackBgr555 } from './color'
import { BYTES_PER_4BPP_TILE, TILE_SIZE, type Bgr555 } from './tiles'

/**
 * Turning an arbitrary image into GBA tiles.
 *
 * This is a constrained optimization, not a file conversion, and it fails in
 * ways a user needs explained rather than silently absorbed. Every stage
 * therefore reports what it cost, and nothing here decides on the user's behalf
 * that a loss is acceptable.
 *
 * The hard constraint is per *tile*, not per image: every 8x8 block must draw
 * from a single palette bank. An image with forty colours can be perfectly
 * legal if no tile uses more than sixteen of them, and an image with seventeen
 * can be illegal if one tile uses all seventeen.
 *
 * Deliberately free of any map or sprite concept: it takes pixels and returns
 * tiles, palettes, and one entry per tile position. What those entries become —
 * metatiles, a sprite frame, a region-map tilemap — is the caller's business.
 */

export interface ImportOptions {
  readonly width: number
  readonly height: number
  /** Palette banks the target can supply. */
  readonly maxBanks: number
  /** Tiles the target can hold, after deduplication. */
  readonly maxTiles: number
  /**
   * Whether index 0 must stay transparent.
   *
   * True for anything drawn over something else, which costs one of the sixteen
   * colours in every bank.
   */
  readonly reserveTransparent: boolean
  /** Alpha below this counts as transparent. */
  readonly alphaThreshold?: number
}

export interface ImportEntry {
  readonly tileId: number
  readonly palette: number
  readonly flipHorizontal: boolean
  readonly flipVertical: boolean
}

export interface ImportReport {
  readonly quantize: {
    readonly colorsBefore: number
    readonly colorsAfter: number
    /** Largest per-channel move, in eight-bit terms. */
    readonly worstShift: number
  }
  readonly slice: {
    readonly tilesWide: number
    readonly tilesTall: number
    readonly tiles: number
  }
  readonly fit: {
    readonly banksUsed: number
    readonly merges: number
    /** Tiles whose colours had to be reduced to fit a bank. */
    readonly tilesLosingColour: number
  }
  readonly dedup: {
    readonly unique: number
    /** Share of tiles removed, 0 to 1. */
    readonly ratio: number
    /** Entries that reproduce their tile by flipping it. */
    readonly flipped: number
  }
}

export interface ImportedGraphics {
  /** 4bpp packed tiles, 32 bytes each. */
  readonly tiles: Uint8Array
  /** `maxBanks` banks of sixteen BGR555 colours. */
  readonly palettes: Uint16Array
  /** One entry per tile position, row-major. */
  readonly entries: readonly ImportEntry[]
  readonly report: ImportReport
  /** Things the user must decide about; empty when the import was lossless. */
  readonly problems: readonly string[]
}

export class ImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImportError'
  }
}

const COLORS_PER_BANK = 16
/** A colour that is transparent rather than any of the fifteen bits. */
const TRANSPARENT = -1

export function importTiledGraphics(rgba: Uint8Array, options: ImportOptions): ImportedGraphics {
  const { width, height } = options
  if (width % TILE_SIZE !== 0 || height % TILE_SIZE !== 0) {
    throw new ImportError(
      `Image is ${width}x${height}; both sides must be multiples of ${TILE_SIZE}`
    )
  }
  if (rgba.length < width * height * 4) {
    throw new ImportError('Pixel data is smaller than the dimensions claim')
  }
  if (options.maxBanks < 1) throw new ImportError('At least one palette bank is needed')

  const problems: string[] = []

  // ── 1. Quantize ─────────────────────────────────────────────────────────
  const alphaThreshold = options.alphaThreshold ?? 128
  const quantized = new Int32Array(width * height)
  const before = new Set<number>()
  const after = new Set<number>()
  let worstShift = 0

  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const at = pixel * 4
    if (rgba[at + 3] < alphaThreshold) {
      quantized[pixel] = TRANSPARENT
      continue
    }

    const red = rgba[at]
    const green = rgba[at + 1]
    const blue = rgba[at + 2]
    before.add((red << 16) | (green << 8) | blue)

    const color = encodeBgr555(red, green, blue)
    quantized[pixel] = color
    after.add(color)

    const channels = unpackBgr555(color)
    worstShift = Math.max(
      worstShift,
      Math.abs(red - expand(channels.red)),
      Math.abs(green - expand(channels.green)),
      Math.abs(blue - expand(channels.blue))
    )
  }

  // ── 2. Slice ────────────────────────────────────────────────────────────
  const tilesWide = width / TILE_SIZE
  const tilesTall = height / TILE_SIZE
  const tileCount = tilesWide * tilesTall

  /** Each tile's opaque colours. */
  const tileColors: Set<number>[] = []
  for (let tile = 0; tile < tileCount; tile += 1) {
    const colors = new Set<number>()
    const originX = (tile % tilesWide) * TILE_SIZE
    const originY = Math.floor(tile / tilesWide) * TILE_SIZE

    for (let y = 0; y < TILE_SIZE; y += 1) {
      for (let x = 0; x < TILE_SIZE; x += 1) {
        const color = quantized[(originY + y) * width + originX + x]
        if (color !== TRANSPARENT) colors.add(color)
      }
    }
    tileColors.push(colors)
  }

  // ── 3. Fit palettes ─────────────────────────────────────────────────────
  const capacity = options.reserveTransparent ? COLORS_PER_BANK - 1 : COLORS_PER_BANK
  const fitted = fitPalettes(tileColors, options.maxBanks, capacity)

  if (fitted.overCapacity.length > 0) {
    problems.push(
      `${fitted.overCapacity.length} tile(s) use more colours than a bank can hold and would lose ` +
        'fidelity. Reduce the image to fewer colours, or allow more banks.'
    )
  }

  // ── 4. Index ────────────────────────────────────────────────────────────
  const palettes = new Uint16Array(options.maxBanks * COLORS_PER_BANK)
  const indexOfColor: Map<number, number>[] = []

  fitted.banks.forEach((colors, bank) => {
    // Ordered by luminance, so two banks holding the same shape in different
    // hues produce the same index pattern and can share one tile.
    const ordered = [...colors].sort((left, right) => luminance(left) - luminance(right))
    const lookup = new Map<number, number>()
    const base = options.reserveTransparent ? 1 : 0

    ordered.forEach((color, position) => {
      const index = base + position
      if (index >= COLORS_PER_BANK) return
      palettes[bank * COLORS_PER_BANK + index] = color
      lookup.set(color, index)
    })
    indexOfColor.push(lookup)
  })

  const indexed: Uint8Array[] = []
  let tilesLosingColour = 0

  for (let tile = 0; tile < tileCount; tile += 1) {
    const bank = fitted.bankOfTile[tile]
    const lookup = indexOfColor[bank]
    const pixels = new Uint8Array(TILE_SIZE * TILE_SIZE)
    const originX = (tile % tilesWide) * TILE_SIZE
    const originY = Math.floor(tile / tilesWide) * TILE_SIZE
    let lost = false

    for (let y = 0; y < TILE_SIZE; y += 1) {
      for (let x = 0; x < TILE_SIZE; x += 1) {
        const color = quantized[(originY + y) * width + originX + x]
        if (color === TRANSPARENT) continue

        const index = lookup.get(color)
        if (index === undefined) {
          // The bank could not hold this colour; the nearest one it does hold
          // is the honest substitute, and the tile is reported as lossy.
          pixels[y * TILE_SIZE + x] = nearestIndex(color, lookup)
          lost = true
          continue
        }
        pixels[y * TILE_SIZE + x] = index
      }
    }

    if (lost) tilesLosingColour += 1
    indexed.push(pixels)
  }

  // ── 5. Deduplicate, over all four orientations ──────────────────────────
  const unique: Uint8Array[] = []
  const canonical = new Map<string, number>()
  const entries: ImportEntry[] = []
  let flipped = 0

  for (let tile = 0; tile < tileCount; tile += 1) {
    const pixels = indexed[tile]
    let best: { key: string; flipHorizontal: boolean; flipVertical: boolean } | null = null

    for (const flipHorizontal of [false, true]) {
      for (const flipVertical of [false, true]) {
        const key = keyOf(orient(pixels, flipHorizontal, flipVertical))
        const existing = canonical.get(key)
        if (existing !== undefined) {
          best = { key, flipHorizontal, flipVertical }
          break
        }
        // Not stored yet: remember the lexicographically smallest orientation
        // so the same shape always canonicalizes the same way.
        if (best === null || key < best.key) best = { key, flipHorizontal, flipVertical }
      }
      if (best && canonical.has(best.key)) break
    }

    const chosen = best as { key: string; flipHorizontal: boolean; flipVertical: boolean }
    let tileId = canonical.get(chosen.key)
    if (tileId === undefined) {
      tileId = unique.length
      canonical.set(chosen.key, tileId)
      unique.push(orient(pixels, chosen.flipHorizontal, chosen.flipVertical))
    }

    if (chosen.flipHorizontal || chosen.flipVertical) flipped += 1

    entries.push({
      tileId,
      palette: fitted.bankOfTile[tile],
      // The stored tile is the canonical orientation, so reproducing the
      // original means applying the same flips again.
      flipHorizontal: chosen.flipHorizontal,
      flipVertical: chosen.flipVertical
    })
  }

  if (unique.length > options.maxTiles) {
    problems.push(
      `${unique.length} distinct tiles is more than the ${options.maxTiles} available. ` +
        'Simplify the artwork, or split it across both tilesets.'
    )
  }

  const tiles = new Uint8Array(unique.length * BYTES_PER_4BPP_TILE)
  unique.forEach((pixels, index) => tiles.set(pack(pixels), index * BYTES_PER_4BPP_TILE))

  return {
    tiles,
    palettes,
    entries,
    problems,
    report: {
      quantize: { colorsBefore: before.size, colorsAfter: after.size, worstShift },
      slice: { tilesWide, tilesTall, tiles: tileCount },
      fit: {
        banksUsed: fitted.banks.length,
        merges: fitted.merges,
        tilesLosingColour
      },
      dedup: {
        unique: unique.length,
        ratio: tileCount === 0 ? 0 : 1 - unique.length / tileCount,
        flipped
      }
    }
  }
}

interface FittedPalettes {
  readonly banks: readonly ReadonlySet<number>[]
  readonly bankOfTile: readonly number[]
  readonly merges: number
  /** Tiles whose colour set never fitted a bank. */
  readonly overCapacity: readonly number[]
}

/**
 * Groups tiles into palette banks.
 *
 * Set cover, so a heuristic — but agglomerative rather than greedy: start with
 * one candidate bank per distinct colour set and repeatedly merge the pair
 * whose union is smallest. Greedy assignment commits early on tile order and
 * cannot undo it; merging bottom-up compares every pair each round.
 */
function fitPalettes(
  tileColors: readonly ReadonlySet<number>[],
  maxBanks: number,
  capacity: number
): FittedPalettes {
  // One candidate per *distinct* colour set: an image usually has far fewer of
  // those than tiles.
  const byKey = new Map<string, { colors: Set<number>; tiles: number[] }>()
  tileColors.forEach((colors, tile) => {
    const key = [...colors].sort((left, right) => left - right).join(',')
    const existing = byKey.get(key)
    if (existing) existing.tiles.push(tile)
    else byKey.set(key, { colors: new Set(colors), tiles: [tile] })
  })

  const candidates = [...byKey.values()]
  let merges = 0

  const unionSize = (left: ReadonlySet<number>, right: ReadonlySet<number>): number => {
    let size = left.size
    for (const color of right) if (!left.has(color)) size += 1
    return size
  }

  // Merge while it is free (one set contains another) or necessary.
  let changed = true
  while (changed) {
    changed = false
    for (let a = 0; a < candidates.length && !changed; a += 1) {
      for (let b = a + 1; b < candidates.length; b += 1) {
        const size = unionSize(candidates[a].colors, candidates[b].colors)
        const free = size === candidates[a].colors.size || size === candidates[b].colors.size
        if (!free || size > capacity) continue

        for (const color of candidates[b].colors) candidates[a].colors.add(color)
        candidates[a].tiles.push(...candidates[b].tiles)
        candidates.splice(b, 1)
        merges += 1
        changed = true
        break
      }
    }
  }

  while (candidates.length > maxBanks) {
    let bestA = 0
    let bestB = 1
    let bestSize = Number.POSITIVE_INFINITY

    for (let a = 0; a < candidates.length; a += 1) {
      for (let b = a + 1; b < candidates.length; b += 1) {
        const size = unionSize(candidates[a].colors, candidates[b].colors)
        if (size >= bestSize) continue
        bestSize = size
        bestA = a
        bestB = b
      }
    }

    for (const color of candidates[bestB].colors) candidates[bestA].colors.add(color)
    candidates[bestA].tiles.push(...candidates[bestB].tiles)
    candidates.splice(bestB, 1)
    merges += 1
  }

  const bankOfTile = new Array<number>(tileColors.length).fill(0)
  const overCapacity: number[] = []

  candidates.forEach((candidate, bank) => {
    for (const tile of candidate.tiles) bankOfTile[tile] = bank
    if (candidate.colors.size > capacity) overCapacity.push(...candidate.tiles)
  })

  return {
    banks: candidates.map((candidate) => candidate.colors),
    bankOfTile,
    merges,
    overCapacity
  }
}

/** Perceptual weighting, so a luminance sort reads the way an eye would. */
function luminance(color: Bgr555): number {
  const { red, green, blue } = unpackBgr555(color)
  return red * 0.299 + green * 0.587 + blue * 0.114
}

/** The closest colour a bank actually holds, when the exact one did not fit. */
function nearestIndex(color: Bgr555, lookup: ReadonlyMap<number, number>): number {
  const wanted = unpackBgr555(color)
  let bestIndex = 0
  let bestDistance = Number.POSITIVE_INFINITY

  for (const [candidate, index] of lookup) {
    const other = unpackBgr555(candidate)
    const distance =
      (wanted.red - other.red) ** 2 +
      (wanted.green - other.green) ** 2 +
      (wanted.blue - other.blue) ** 2
    if (distance < bestDistance) {
      bestDistance = distance
      bestIndex = index
    }
  }

  return bestIndex
}

function expand(five: number): number {
  return Math.round((five * 255) / 31)
}

/** One tile's indices, mirrored. */
function orient(pixels: Uint8Array, flipHorizontal: boolean, flipVertical: boolean): Uint8Array {
  if (!flipHorizontal && !flipVertical) return pixels

  const out = new Uint8Array(pixels.length)
  for (let y = 0; y < TILE_SIZE; y += 1) {
    for (let x = 0; x < TILE_SIZE; x += 1) {
      const sourceX = flipHorizontal ? TILE_SIZE - 1 - x : x
      const sourceY = flipVertical ? TILE_SIZE - 1 - y : y
      out[y * TILE_SIZE + x] = pixels[sourceY * TILE_SIZE + sourceX]
    }
  }
  return out
}

function keyOf(pixels: Uint8Array): string {
  let key = ''
  for (const value of pixels) key += value.toString(16)
  return key
}

/** Two pixels per byte, low nibble first. */
function pack(pixels: Uint8Array): Uint8Array {
  const packed = new Uint8Array(BYTES_PER_4BPP_TILE)
  for (let index = 0; index < pixels.length; index += 2) {
    packed[index / 2] = (pixels[index] & 0x0f) | ((pixels[index + 1] & 0x0f) << 4)
  }
  return packed
}
