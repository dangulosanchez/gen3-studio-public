import { encodeBgr555, unpackBgr555 } from '@gen3/gba-graphics/color'
import {
  importTiledGraphics,
  type ImportedGraphics,
  type ImportEntry,
  type ImportReport
} from '@gen3/gba-graphics/import'
import type {
  MaterializedTitleAsset,
  MaterializedTitlePalette,
  TitleScreenEdit
} from './title-screen-model'
import { toBase64 } from './title-screen-model'

const SCREEN_WIDTH = 240
const SCREEN_HEIGHT = 160
const SCREEN_TILES_WIDE = 30
const SCREEN_TILES_TALL = 20
const TEXT_MAP_WIDTH = 32
const TEXT_MAP_HEIGHT = 32
const COLORS_PER_BANK = 16
const SCENE_TILE_CAPACITY = 512
const OVERLAY_TILE_CAPACITY = 128
const SCENE_PALETTE_COLORS = 29
const SCENE_PRIMARY_PALETTE_COLORS = 15
const SCENE_SECONDARY_PALETTE_COLORS = SCENE_PALETTE_COLORS - SCENE_PRIMARY_PALETTE_COLORS
const GLOBAL_SCENE_PALETTE_COLORS = 64
const SCENE_HARDWARE_BANK = 5
const RUNTIME_PULSE_HARDWARE_BANK = 14

export type TitleSceneReplacement = Extract<TitleScreenEdit, { kind: 'replace-asset' }>

export interface TitleSceneTileBudget {
  readonly used: number
  readonly available: number
  /** Exact unique patterns before capacity fitting. */
  readonly beforeFolding: number
  /** Unique patterns replaced by their closest retained pattern. */
  readonly folded: number
  /** Screen cells that now name a closest retained pattern. */
  readonly affectedCells: number
  /** Mean largest-channel change per folded pixel, on the 0–255 RGB scale. */
  readonly meanPixelShift: number
  /** Largest channel change in any folded pixel, on the 0–255 RGB scale. */
  readonly worstPixelShift: number
  /** Folded pixels whose rendered colour or transparency changed. */
  readonly shiftedPixels: number
}

export interface TitleSceneImportReport {
  readonly scene: ImportReport
  readonly overlay: ImportReport | null
  readonly paletteBanks: readonly [5, 14]
  readonly sceneTiles: TitleSceneTileBudget
  readonly overlayTiles: TitleSceneTileBudget
  /** Pixels changed by the global, representative-colour reduction pass. */
  readonly quantizedPixels: number
  /** Pixels remapped specifically to reserve BG palette colour 14:15 for the runtime pulse. */
  readonly bank14RemappedPixels: number
  /** Source BGR555 pixels that differ from the final stationary-scene colour. */
  readonly finalShiftedPixels: number
  /** Mean largest-channel change per scene pixel, on the 0–255 RGB scale. */
  readonly finalMeanPixelShift: number
  /** Root mean squared error over all final eight-bit RGB channels. */
  readonly finalRootMeanSquaredError: number
  /** Standard 8-bit RGB peak signal-to-noise ratio; Infinity means exact. */
  readonly finalPeakSignalToNoiseRatio: number
  /** Mean Rec. 709 luminance of the 240×160 source and final scene. */
  readonly sourceMeanLuminance: number
  readonly renderedMeanLuminance: number
}

export interface TitleSceneImportResult {
  readonly replacements: readonly [TitleSceneReplacement, TitleSceneReplacement]
  readonly report: TitleSceneImportReport
  /** Diagnostics that must prevent the replacements from being added to the draft. */
  readonly problems: readonly string[]
  /** Honest fidelity diagnostics that do not make the generated hardware data invalid. */
  readonly warnings: readonly string[]
}

interface SourceTile {
  readonly pixels: Uint8Array
  readonly bank: number
}

interface MappedTile {
  readonly pixels: Uint8Array
  readonly hardwareBank: number
}

interface DedupeEntry {
  readonly tileId: number
  readonly flipHorizontal: boolean
  readonly flipVertical: boolean
}

interface DedupedTiles {
  readonly tiles: readonly Uint8Array[]
  readonly entries: readonly DedupeEntry[]
  readonly flipped: number
}

interface HardwarePalette {
  readonly colors: Uint16Array
  readonly usedIndices: readonly number[]
}

interface ScenePaletteMapping {
  readonly hardwareBankOfGenerated: ReadonlyMap<number, number>
  readonly localIndexOfGenerated: readonly Uint8Array[]
  readonly palettes: ReadonlyMap<number, HardwarePalette>
  readonly bank14RemappedPixels: number
}

interface ConvertedLayer {
  readonly tiles: Uint8Array
  readonly tilemap: Uint8Array
  readonly unique: number
  readonly flipped: number
  readonly report: ImportReport
  readonly shiftedPixels: number
  readonly folding: TileFoldReport
  /** Transparent tile used by the scrolling layer's off-canvas map padding. */
  readonly blankTileId: number
}

interface TileFoldReport {
  readonly uniqueBefore: number
  readonly uniqueAfter: number
  readonly folded: number
  readonly affectedCells: number
  readonly meanPixelShift: number
  readonly worstPixelShift: number
  readonly shiftedPixels: number
}

interface FoldedTiles extends TileFoldReport {
  readonly tiles: readonly Uint8Array[]
  readonly entries: readonly DedupeEntry[]
  readonly flipped: number
}

function assertSceneInputs(
  sceneAsset: MaterializedTitleAsset,
  overlayAsset: MaterializedTitleAsset,
  combinedPalette: MaterializedTitlePalette,
  sceneRgba: Uint8Array,
  overlayRgba: Uint8Array | null | undefined,
  width: number,
  height: number
): void {
  if (width !== SCREEN_WIDTH || height !== SCREEN_HEIGHT) {
    throw new RangeError(
      `A full title scene must be exactly ${SCREEN_WIDTH}×${SCREEN_HEIGHT}; the image is ${width}×${height}.`
    )
  }
  const byteLength = SCREEN_WIDTH * SCREEN_HEIGHT * 4
  if (sceneRgba.length < byteLength) {
    throw new RangeError('The stationary scene pixel buffer is smaller than 240×160 RGBA.')
  }
  if (overlayRgba && overlayRgba.length < byteLength) {
    throw new RangeError('The animated overlay pixel buffer is smaller than 240×160 RGBA.')
  }
  if (
    sceneAsset.id !== 'rayquaza' ||
    sceneAsset.bitsPerPixel !== 4 ||
    sceneAsset.kind !== 'text-bg' ||
    sceneAsset.tilemap === null
  ) {
    throw new RangeError('The stationary title-scene target must be the 4bpp Rayquaza text BG.')
  }
  if (
    overlayAsset.id !== 'clouds' ||
    overlayAsset.bitsPerPixel !== 4 ||
    overlayAsset.kind !== 'text-bg' ||
    overlayAsset.tilemap === null
  ) {
    throw new RangeError('The animated title-scene target must be the 4bpp clouds text BG.')
  }
  const lastPaletteByte = (RUNTIME_PULSE_HARDWARE_BANK + 1) * COLORS_PER_BANK * 2
  if (combinedPalette.colors.length < lastPaletteByte) {
    throw new RangeError('The shared title background palette does not contain hardware bank 14.')
  }
}

function expandFiveBit(value: number): number {
  return Math.round((value * 255) / 31)
}

function colorDistance(left: number, right: number): number {
  const a = unpackBgr555(left)
  const b = unpackBgr555(right)
  const red = a.red - b.red
  const green = a.green - b.green
  const blue = a.blue - b.blue
  return red * red + green * green + blue * blue
}

function channelShift(red: number, green: number, blue: number, color: number): number {
  const decoded = unpackBgr555(color)
  return Math.max(
    Math.abs(red - expandFiveBit(decoded.red)),
    Math.abs(green - expandFiveBit(decoded.green)),
    Math.abs(blue - expandFiveBit(decoded.blue))
  )
}

interface WeightedColor {
  readonly color: number
  readonly count: number
}

interface TilePaletteFit {
  readonly assignments: Uint8Array
  readonly palettes: readonly (readonly number[])[]
  readonly error: number
}

function packFiveBit(red: number, green: number, blue: number): number {
  const clamp = (value: number): number => Math.max(0, Math.min(31, Math.round(value)))
  return clamp(red) | (clamp(green) << 5) | (clamp(blue) << 10)
}

function nearestColor(color: number, palette: readonly number[]): number {
  let nearest = palette[0] ?? 0
  let distance = Number.POSITIVE_INFINITY
  for (const candidate of palette) {
    const next = colorDistance(color, candidate)
    if (next < distance) {
      nearest = candidate
      distance = next
    }
  }
  return nearest
}

/** Deterministic weighted k-means in the GBA's native five-bit RGB cube. */
function fitWeightedPalette(counts: ReadonlyMap<number, number>, capacity: number): number[] {
  const samples: WeightedColor[] = [...counts].map(([color, count]) => ({ color, count }))
  if (samples.length <= capacity) return samples.map((sample) => sample.color)

  const centers: number[] = []
  const first = samples.reduce((best, sample) => (sample.count > best.count ? sample : best))
  centers.push(first.color)
  while (centers.length < capacity) {
    let selected = samples[0]
    let selectedScore = -1
    for (const sample of samples) {
      if (centers.includes(sample.color)) continue
      let distance = Number.POSITIVE_INFINITY
      for (const center of centers)
        distance = Math.min(distance, colorDistance(sample.color, center))
      const score = distance * sample.count
      if (score > selectedScore) {
        selected = sample
        selectedScore = score
      }
    }
    centers.push(selected.color)
  }

  for (let iteration = 0; iteration < 10; iteration += 1) {
    const red = new Float64Array(capacity)
    const green = new Float64Array(capacity)
    const blue = new Float64Array(capacity)
    const weights = new Float64Array(capacity)
    for (const sample of samples) {
      let cluster = 0
      let distance = Number.POSITIVE_INFINITY
      for (let index = 0; index < centers.length; index += 1) {
        const next = colorDistance(sample.color, centers[index])
        if (next < distance) {
          distance = next
          cluster = index
        }
      }
      const channels = unpackBgr555(sample.color)
      red[cluster] += channels.red * sample.count
      green[cluster] += channels.green * sample.count
      blue[cluster] += channels.blue * sample.count
      weights[cluster] += sample.count
    }

    const next: number[] = []
    for (let cluster = 0; cluster < capacity; cluster += 1) {
      if (weights[cluster] === 0) continue
      const center = packFiveBit(
        red[cluster] / weights[cluster],
        green[cluster] / weights[cluster],
        blue[cluster] / weights[cluster]
      )
      if (!next.includes(center)) next.push(center)
    }
    while (next.length < capacity) {
      let selected = samples[0].color
      let selectedScore = -1
      for (const sample of samples) {
        if (next.includes(sample.color)) continue
        const distance = Math.min(...next.map((center) => colorDistance(sample.color, center)))
        const score = distance * sample.count
        if (score > selectedScore) {
          selected = sample.color
          selectedScore = score
        }
      }
      if (next.includes(selected)) break
      next.push(selected)
    }

    const stable =
      next.length === centers.length && next.every((center, index) => center === centers[index])
    centers.splice(0, centers.length, ...next)
    if (stable) break
  }
  return centers
}

function histogramCost(histogram: ReadonlyMap<number, number>, palette: readonly number[]): number {
  let total = 0
  for (const [color, count] of histogram) {
    total += colorDistance(color, nearestColor(color, palette)) * count
  }
  return total
}

function paletteCountsForTiles(
  histograms: readonly ReadonlyMap<number, number>[],
  assignments: Uint8Array,
  cluster: number
): Map<number, number> {
  const counts = new Map<number, number>()
  histograms.forEach((histogram, tile) => {
    if (assignments[tile] !== cluster) return
    for (const [color, count] of histogram) colorsAdd(counts, color, count)
  })
  return counts
}

function colorsAdd(counts: Map<number, number>, color: number, count: number): void {
  counts.set(color, (counts.get(color) ?? 0) + count)
}

function clusterTilePalettes(
  histograms: readonly ReadonlyMap<number, number>[],
  initial: Uint8Array,
  capacities: readonly [number, number]
): TilePaletteFit {
  let assignments = initial.slice()
  let palettes: readonly number[][] = [[], []]

  for (let iteration = 0; iteration < 10; iteration += 1) {
    const counts0 = paletteCountsForTiles(histograms, assignments, 0)
    const counts1 = paletteCountsForTiles(histograms, assignments, 1)
    if (counts0.size === 0 || counts1.size === 0) {
      // A uniform image has no natural second cluster. A spatial split remains
      // lossless while giving both hardware banks a valid seed.
      assignments = Uint8Array.from({ length: histograms.length }, (_, tile) =>
        Math.floor(tile / SCREEN_TILES_WIDE) >= SCREEN_TILES_TALL / 2 ? 1 : 0
      )
      continue
    }
    palettes = [
      fitWeightedPalette(counts0, capacities[0]),
      fitWeightedPalette(counts1, capacities[1])
    ]

    const next = new Uint8Array(histograms.length)
    let used0 = 0
    let used1 = 0
    histograms.forEach((histogram, tile) => {
      const cost0 = histogramCost(histogram, palettes[0])
      const cost1 = histogramCost(histogram, palettes[1])
      next[tile] = cost1 < cost0 ? 1 : 0
      if (next[tile] === 0) used0 += 1
      else used1 += 1
    })
    if (used0 === 0 || used1 === 0) {
      // Keep the tile least suited to the dominant bank as the other bank's
      // seed, then let the next iteration rebuild that palette around it.
      const dominant = used0 === 0 ? 1 : 0
      let worstTile = 0
      let worstCost = -1
      histograms.forEach((histogram, tile) => {
        const cost = histogramCost(histogram, palettes[dominant])
        if (cost > worstCost) {
          worstTile = tile
          worstCost = cost
        }
      })
      next[worstTile] = dominant === 0 ? 1 : 0
    }
    const stable = next.every((assignment, tile) => assignment === assignments[tile])
    assignments = next
    if (stable) break
  }

  const finalCounts0 = paletteCountsForTiles(histograms, assignments, 0)
  const finalCounts1 = paletteCountsForTiles(histograms, assignments, 1)
  palettes = [
    fitWeightedPalette(finalCounts0, Math.min(capacities[0], Math.max(1, finalCounts0.size))),
    fitWeightedPalette(finalCounts1, Math.min(capacities[1], Math.max(1, finalCounts1.size)))
  ]
  let error = 0
  histograms.forEach((histogram, tile) => {
    error += histogramCost(histogram, palettes[assignments[tile]])
  })
  return { assignments, palettes, error }
}

function tileMeanSeeds(colors: Int32Array): Uint8Array {
  const means: { readonly red: number; readonly green: number; readonly blue: number }[] = []
  for (let tileY = 0; tileY < SCREEN_TILES_TALL; tileY += 1) {
    for (let tileX = 0; tileX < SCREEN_TILES_WIDE; tileX += 1) {
      let red = 0
      let green = 0
      let blue = 0
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const color = colors[(tileY * 8 + y) * SCREEN_WIDTH + tileX * 8 + x]
          const channels = unpackBgr555(color)
          red += channels.red
          green += channels.green
          blue += channels.blue
        }
      }
      means.push({ red: red / 64, green: green / 64, blue: blue / 64 })
    }
  }

  let seedA = 0
  let seedB = means.length - 1
  let farthest = -1
  for (let left = 0; left < means.length; left += 1) {
    for (let right = left + 1; right < means.length; right += 1) {
      const red = means[left].red - means[right].red
      const green = means[left].green - means[right].green
      const blue = means[left].blue - means[right].blue
      const distance = red * red + green * green + blue * blue
      if (distance > farthest) {
        seedA = left
        seedB = right
        farthest = distance
      }
    }
  }
  const assignments = new Uint8Array(means.length)
  const a = means[seedA]
  const b = means[seedB]
  means.forEach((mean, tile) => {
    const distanceA =
      (mean.red - a.red) ** 2 + (mean.green - a.green) ** 2 + (mean.blue - a.blue) ** 2
    const distanceB =
      (mean.red - b.red) ** 2 + (mean.green - b.green) ** 2 + (mean.blue - b.blue) ** 2
    assignments[tile] = distanceB < distanceA ? 1 : 0
  })
  return assignments
}

/**
 * Quantizes into two explicit tile palettes before the generic tiled importer.
 * This matters for photographic art: asking the importer to discover banks
 * from 29 globally quantized colours makes almost every mixed 8×8 cell exceed
 * fifteen colours, whose emergency approximation is intentionally simple.
 */
function globallyReduceScene(rgba: Uint8Array): {
  readonly rgba: Uint8Array
  readonly colorsBefore: number
  readonly colorsAfter: number
  readonly worstShift: number
  readonly mergedColors: number
  readonly shiftedPixels: number
} {
  const opaque = rgba.slice(0, SCREEN_WIDTH * SCREEN_HEIGHT * 4)
  for (let at = 3; at < opaque.length; at += 4) opaque[at] = 255
  const pixelCount = SCREEN_WIDTH * SCREEN_HEIGHT
  const original = new Int32Array(pixelCount)
  const colorsBefore = new Set<number>()
  const counts = new Map<number, number>()
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const at = pixel * 4
    colorsBefore.add((opaque[at] << 16) | (opaque[at + 1] << 8) | opaque[at + 2])
    const color = encodeBgr555(opaque[at], opaque[at + 1], opaque[at + 2])
    original[pixel] = color
    colorsAdd(counts, color, 1)
  }

  // A modest global palette removes JPEG/resampling noise before clustering
  // tiles, while k-means preserves representative highlights instead of only
  // retaining the most frequent dark shades.
  const globalPalette = fitWeightedPalette(
    counts,
    Math.min(GLOBAL_SCENE_PALETTE_COLORS, counts.size)
  )
  const global = new Int32Array(pixelCount)
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    global[pixel] = nearestColor(original[pixel], globalPalette)
  }

  const histograms: Map<number, number>[] = []
  for (let tileY = 0; tileY < SCREEN_TILES_TALL; tileY += 1) {
    for (let tileX = 0; tileX < SCREEN_TILES_WIDE; tileX += 1) {
      const histogram = new Map<number, number>()
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const color = global[(tileY * 8 + y) * SCREEN_WIDTH + tileX * 8 + x]
          colorsAdd(histogram, color, 1)
        }
      }
      histograms.push(histogram)
    }
  }

  const meanSeeds = tileMeanSeeds(global)
  const spatialSeeds = Uint8Array.from({ length: histograms.length }, (_, tile) =>
    Math.floor(tile / SCREEN_TILES_WIDE) >= SCREEN_TILES_TALL / 2 ? 1 : 0
  )
  const candidates = [
    clusterTilePalettes(histograms, meanSeeds, [
      SCENE_PRIMARY_PALETTE_COLORS,
      SCENE_SECONDARY_PALETTE_COLORS
    ]),
    clusterTilePalettes(histograms, meanSeeds, [
      SCENE_SECONDARY_PALETTE_COLORS,
      SCENE_PRIMARY_PALETTE_COLORS
    ]),
    clusterTilePalettes(histograms, spatialSeeds, [
      SCENE_PRIMARY_PALETTE_COLORS,
      SCENE_SECONDARY_PALETTE_COLORS
    ]),
    clusterTilePalettes(histograms, spatialSeeds, [
      SCENE_SECONDARY_PALETTE_COLORS,
      SCENE_PRIMARY_PALETTE_COLORS
    ])
  ]
  const fitted = candidates.reduce((best, candidate) =>
    candidate.error < best.error ? candidate : best
  )
  const normalized = new Uint8Array(opaque.length)
  const used = new Set<number>()
  let shiftedPixels = 0
  let worstShift = 0
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const at = pixel * 4
    const tileX = Math.floor((pixel % SCREEN_WIDTH) / 8)
    const tileY = Math.floor(Math.floor(pixel / SCREEN_WIDTH) / 8)
    const tile = tileY * SCREEN_TILES_WIDE + tileX
    const replacement = nearestColor(original[pixel], fitted.palettes[fitted.assignments[tile]])
    used.add(replacement)
    if (replacement !== original[pixel]) shiftedPixels += 1
    worstShift = Math.max(
      worstShift,
      channelShift(opaque[at], opaque[at + 1], opaque[at + 2], replacement)
    )
    const channels = unpackBgr555(replacement)
    normalized[at] = expandFiveBit(channels.red)
    normalized[at + 1] = expandFiveBit(channels.green)
    normalized[at + 2] = expandFiveBit(channels.blue)
    normalized[at + 3] = 255
  }

  return {
    rgba: normalized,
    colorsBefore: colorsBefore.size,
    colorsAfter: used.size,
    worstShift,
    mergedColors: Math.max(0, counts.size - used.size),
    shiftedPixels
  }
}

function importedPixel(
  converted: ImportedGraphics,
  entry: ImportEntry,
  x: number,
  y: number
): number {
  const sourceX = entry.flipHorizontal ? 7 - x : x
  const sourceY = entry.flipVertical ? 7 - y : y
  const sourcePixel = sourceY * 8 + sourceX
  const packed = converted.tiles[entry.tileId * 32 + (sourcePixel >>> 1)] ?? 0
  return sourcePixel & 1 ? packed >>> 4 : packed & 0x0f
}

function expandImportedTiles(converted: ImportedGraphics): SourceTile[] {
  return converted.entries.map((entry) => {
    const pixels = new Uint8Array(64)
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        pixels[y * 8 + x] = importedPixel(converted, entry, x, y)
      }
    }
    return { pixels, bank: entry.palette }
  })
}

function indexUseByBank(tiles: readonly SourceTile[]): readonly Uint32Array[] {
  const uses = [new Uint32Array(COLORS_PER_BANK), new Uint32Array(COLORS_PER_BANK)]
  for (const tile of tiles) {
    for (const pixel of tile.pixels) uses[tile.bank][pixel] += 1
  }
  return uses
}

function usedOpaqueIndices(uses: Uint32Array): number[] {
  const indices: number[] = []
  for (let index = 1; index < COLORS_PER_BANK; index += 1) {
    if (uses[index] > 0) indices.push(index)
  }
  return indices
}

function nearestSurvivingIndex(
  removed: number,
  survivors: readonly number[],
  palette: Uint16Array,
  generatedBank: number
): number {
  let nearest = survivors[0] ?? 1
  let distance = Number.POSITIVE_INFINITY
  const source = palette[generatedBank * COLORS_PER_BANK + removed]
  for (const candidate of survivors) {
    const nextDistance = colorDistance(source, palette[generatedBank * COLORS_PER_BANK + candidate])
    if (nextDistance < distance) {
      distance = nextDistance
      nearest = candidate
    }
  }
  return nearest
}

function bank14CollapseCost(
  generatedBank: number,
  uses: Uint32Array,
  palette: Uint16Array
): number {
  const indices = usedOpaqueIndices(uses)
  if (indices.length <= 14) return 0
  let best = Number.POSITIVE_INFINITY
  for (const removed of indices) {
    const survivors = indices.filter((index) => index !== removed)
    const nearest = nearestSurvivingIndex(removed, survivors, palette, generatedBank)
    const distance = colorDistance(
      palette[generatedBank * COLORS_PER_BANK + removed],
      palette[generatedBank * COLORS_PER_BANK + nearest]
    )
    best = Math.min(best, uses[removed] * Math.max(1, distance))
  }
  return best
}

function chooseGeneratedBank14(
  usedBanks: readonly number[],
  uses: readonly Uint32Array[],
  palette: Uint16Array
): number | null {
  if (usedBanks.length < 2) return null
  let chosen = usedBanks[0]
  let cost = bank14CollapseCost(chosen, uses[chosen], palette)
  for (const candidate of usedBanks.slice(1)) {
    const candidateCost = bank14CollapseCost(candidate, uses[candidate], palette)
    if (candidateCost < cost) {
      chosen = candidate
      cost = candidateCost
    }
  }
  return chosen
}

function mapScenePalettes(
  converted: ImportedGraphics,
  sourceTiles: readonly SourceTile[]
): ScenePaletteMapping {
  const uses = indexUseByBank(sourceTiles)
  const usedBanks = [0, 1].filter((bank) => usedOpaqueIndices(uses[bank]).length > 0)
  const generatedBank14 = chooseGeneratedBank14(usedBanks, uses, converted.palettes)
  const hardwareBankOfGenerated = new Map<number, number>()
  for (const generated of usedBanks) {
    hardwareBankOfGenerated.set(
      generated,
      generated === generatedBank14 ? RUNTIME_PULSE_HARDWARE_BANK : SCENE_HARDWARE_BANK
    )
  }
  // A fully opaque scene always uses a bank. Keeping this fallback makes an
  // invalid upstream result safe to inspect rather than indexing undefined.
  if (hardwareBankOfGenerated.size === 0) hardwareBankOfGenerated.set(0, SCENE_HARDWARE_BANK)

  const localIndexOfGenerated = [new Uint8Array(COLORS_PER_BANK), new Uint8Array(COLORS_PER_BANK)]
  const palettes = new Map<number, HardwarePalette>()
  let bank14RemappedPixels = 0

  for (const generated of usedBanks) {
    const hardwareBank = hardwareBankOfGenerated.get(generated) ?? SCENE_HARDWARE_BANK
    const indices = usedOpaqueIndices(uses[generated])
    let removed: number | null = null
    if (hardwareBank === RUNTIME_PULSE_HARDWARE_BANK && indices.length > 14) {
      let bestCost = Number.POSITIVE_INFINITY
      for (const candidate of indices) {
        const survivors = indices.filter((index) => index !== candidate)
        const nearest = nearestSurvivingIndex(candidate, survivors, converted.palettes, generated)
        const cost =
          uses[generated][candidate] *
          Math.max(
            1,
            colorDistance(
              converted.palettes[generated * COLORS_PER_BANK + candidate],
              converted.palettes[generated * COLORS_PER_BANK + nearest]
            )
          )
        if (cost < bestCost) {
          bestCost = cost
          removed = candidate
        }
      }
    }

    const survivors = indices.filter((index) => index !== removed)
    const colors = new Uint16Array(COLORS_PER_BANK)
    for (let position = 0; position < survivors.length; position += 1) {
      const oldIndex = survivors[position]
      const newIndex = position + 1
      localIndexOfGenerated[generated][oldIndex] = newIndex
      colors[newIndex] = converted.palettes[generated * COLORS_PER_BANK + oldIndex]
    }
    if (removed !== null) {
      const nearest = nearestSurvivingIndex(removed, survivors, converted.palettes, generated)
      localIndexOfGenerated[generated][removed] = localIndexOfGenerated[generated][nearest]
      bank14RemappedPixels += uses[generated][removed]
    }

    palettes.set(hardwareBank, {
      colors,
      usedIndices: survivors.map((_, position) => position + 1)
    })
  }

  for (const hardwareBank of [SCENE_HARDWARE_BANK, RUNTIME_PULSE_HARDWARE_BANK]) {
    if (!palettes.has(hardwareBank)) {
      palettes.set(hardwareBank, {
        colors: new Uint16Array(COLORS_PER_BANK),
        usedIndices: []
      })
    }
  }

  return {
    hardwareBankOfGenerated,
    localIndexOfGenerated,
    palettes,
    bank14RemappedPixels
  }
}

function remapSceneTiles(
  sourceTiles: readonly SourceTile[],
  mapping: ScenePaletteMapping
): MappedTile[] {
  return sourceTiles.map((tile) => {
    const pixels = new Uint8Array(64)
    const indexMap = mapping.localIndexOfGenerated[tile.bank]
    for (let pixel = 0; pixel < pixels.length; pixel += 1) {
      pixels[pixel] = indexMap[tile.pixels[pixel]]
    }
    return {
      pixels,
      hardwareBank: mapping.hardwareBankOfGenerated.get(tile.bank) ?? SCENE_HARDWARE_BANK
    }
  })
}

function orient(pixels: Uint8Array, flipHorizontal: boolean, flipVertical: boolean): Uint8Array {
  if (!flipHorizontal && !flipVertical) return pixels.slice()
  const oriented = new Uint8Array(64)
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const sourceX = flipHorizontal ? 7 - x : x
      const sourceY = flipVertical ? 7 - y : y
      oriented[y * 8 + x] = pixels[sourceY * 8 + sourceX]
    }
  }
  return oriented
}

function keyOf(pixels: Uint8Array): string {
  return String.fromCharCode(...pixels)
}

function dedupeTiles(source: readonly Uint8Array[]): DedupedTiles {
  const unique: Uint8Array[] = []
  const canonical = new Map<string, number>()
  const entries: DedupeEntry[] = []
  let flipped = 0

  for (const pixels of source) {
    let chosen: {
      readonly key: string
      readonly pixels: Uint8Array
      readonly flipHorizontal: boolean
      readonly flipVertical: boolean
    } | null = null

    for (const flipHorizontal of [false, true]) {
      for (const flipVertical of [false, true]) {
        const oriented = orient(pixels, flipHorizontal, flipVertical)
        const key = keyOf(oriented)
        const existing = canonical.get(key)
        if (existing !== undefined) {
          chosen = { key, pixels: oriented, flipHorizontal, flipVertical }
          break
        }
        if (chosen === null || key < chosen.key) {
          chosen = { key, pixels: oriented, flipHorizontal, flipVertical }
        }
      }
      if (chosen && canonical.has(chosen.key)) break
    }

    if (!chosen) throw new Error('An 8×8 tile has no orientation.')
    let tileId = canonical.get(chosen.key)
    if (tileId === undefined) {
      tileId = unique.length
      canonical.set(chosen.key, tileId)
      unique.push(chosen.pixels)
    }
    if (chosen.flipHorizontal || chosen.flipVertical) flipped += 1
    entries.push({
      tileId,
      flipHorizontal: chosen.flipHorizontal,
      flipVertical: chosen.flipVertical
    })
  }

  return { tiles: unique, entries, flipped }
}

function tileUsesOnlyPaletteIndices(tile: Uint8Array, palette: HardwarePalette): boolean {
  const valid = new Set([0, ...palette.usedIndices])
  for (const pixel of tile) {
    if (!valid.has(pixel)) return false
  }
  return true
}

function selectRetainedTileIds(
  deduped: DedupedTiles,
  source: readonly MappedTile[],
  capacity: number,
  protectedTileIds: readonly number[]
): readonly number[] {
  if (deduped.tiles.length <= capacity) {
    return deduped.tiles.map((_, tileId) => tileId)
  }

  const uses = new Uint32Array(deduped.tiles.length)
  const firstPosition = new Int32Array(deduped.tiles.length).fill(-1)
  const bestForBank = new Map<number, { readonly tileId: number; readonly uses: number }>()
  deduped.entries.forEach((entry, position) => {
    uses[entry.tileId] += 1
    if (firstPosition[entry.tileId] < 0) firstPosition[entry.tileId] = position
  })
  deduped.entries.forEach((entry, position) => {
    const bank = source[position].hardwareBank
    const current = bestForBank.get(bank)
    if (!current || uses[entry.tileId] > current.uses) {
      bestForBank.set(bank, { tileId: entry.tileId, uses: uses[entry.tileId] })
    }
  })

  const retained = new Set(
    protectedTileIds.filter((tileId) => tileId >= 0 && tileId < deduped.tiles.length)
  )
  for (const { tileId } of bestForBank.values()) retained.add(tileId)

  const byUse = deduped.tiles
    .map((_, tileId) => tileId)
    .filter((tileId) => !retained.has(tileId) && uses[tileId] > 1)
    .sort((left, right) => uses[right] - uses[left] || firstPosition[left] - firstPosition[right])
  for (const tileId of byUse) {
    if (retained.size >= capacity) break
    retained.add(tileId)
  }

  // Photographic art is commonly almost all single-use tiles. Sampling the
  // remaining first occurrences uniformly avoids sacrificing one contiguous
  // strip (which retaining the first N tile ids would do).
  const remaining = deduped.tiles
    .map((_, tileId) => tileId)
    .filter((tileId) => !retained.has(tileId))
    .sort((left, right) => firstPosition[left] - firstPosition[right])
  const needed = capacity - retained.size
  if (needed > 0) {
    for (let selection = 0; selection < needed; selection += 1) {
      const index = Math.min(
        remaining.length - 1,
        Math.floor(((selection + 0.5) * remaining.length) / needed)
      )
      retained.add(remaining[index])
    }
  }
  // Rounding cannot normally duplicate the uniformly sampled positions, but
  // finish deterministically if a very small future capacity ever does.
  for (const tileId of remaining) {
    if (retained.size >= capacity) break
    retained.add(tileId)
  }

  return [...retained].sort((left, right) => left - right)
}

function foldedPixelCost(
  wantedIndex: number,
  candidateIndex: number,
  palette: HardwarePalette
): { readonly score: number; readonly shift: number; readonly changed: boolean } {
  if (wantedIndex === 0 || candidateIndex === 0) {
    if (wantedIndex === candidateIndex) return { score: 0, shift: 0, changed: false }
    // Transparency is compositional rather than merely black. Penalize losing
    // it more than the largest possible opaque RGB move.
    return { score: 31 * 31 * 3 * 4, shift: 255, changed: true }
  }
  const wanted = palette.colors[wantedIndex]
  const candidate = palette.colors[candidateIndex]
  const a = unpackBgr555(wanted)
  const b = unpackBgr555(candidate)
  return {
    score: colorDistance(wanted, candidate),
    shift: Math.max(
      Math.abs(expandFiveBit(a.red) - expandFiveBit(b.red)),
      Math.abs(expandFiveBit(a.green) - expandFiveBit(b.green)),
      Math.abs(expandFiveBit(a.blue) - expandFiveBit(b.blue))
    ),
    changed: wanted !== candidate
  }
}

function foldTilesToCapacity(
  deduped: DedupedTiles,
  source: readonly MappedTile[],
  palettes: ReadonlyMap<number, HardwarePalette>,
  capacity: number,
  protectedTileIds: readonly number[] = []
): FoldedTiles {
  if (deduped.tiles.length <= capacity) {
    return {
      tiles: deduped.tiles,
      entries: deduped.entries,
      flipped: deduped.flipped,
      uniqueBefore: deduped.tiles.length,
      uniqueAfter: deduped.tiles.length,
      folded: 0,
      affectedCells: 0,
      meanPixelShift: 0,
      worstPixelShift: 0,
      shiftedPixels: 0
    }
  }

  const retainedIds = selectRetainedTileIds(deduped, source, capacity, protectedTileIds)
  const retained = retainedIds.map((tileId) => deduped.tiles[tileId])
  const newIdOfOld = new Map(retainedIds.map((tileId, newId) => [tileId, newId]))
  const entries: DedupeEntry[] = []
  let affectedCells = 0
  let totalPixelShift = 0
  let worstPixelShift = 0
  let shiftedPixels = 0

  deduped.entries.forEach((entry, position) => {
    const retainedId = newIdOfOld.get(entry.tileId)
    if (retainedId !== undefined) {
      entries.push({ ...entry, tileId: retainedId })
      return
    }

    affectedCells += 1
    const wanted = source[position]
    const palette = palettes.get(wanted.hardwareBank)
    if (!palette) throw new Error(`Missing title-scene hardware palette ${wanted.hardwareBank}.`)
    let best: {
      readonly tileId: number
      readonly flipHorizontal: boolean
      readonly flipVertical: boolean
      readonly score: number
      readonly shifts: readonly number[]
      readonly changed: readonly boolean[]
    } | null = null

    for (let tileId = 0; tileId < retained.length; tileId += 1) {
      const candidate = retained[tileId]
      if (!tileUsesOnlyPaletteIndices(candidate, palette)) continue
      for (const flipHorizontal of [false, true]) {
        for (const flipVertical of [false, true]) {
          const rendered = orient(candidate, flipHorizontal, flipVertical)
          const shifts: number[] = []
          const changed: boolean[] = []
          let score = 0
          for (let pixel = 0; pixel < 64; pixel += 1) {
            const cost = foldedPixelCost(wanted.pixels[pixel], rendered[pixel], palette)
            score += cost.score
            shifts.push(cost.shift)
            changed.push(cost.changed)
            if (best && score > best.score) break
          }
          if (best === null || score < best.score) {
            best = { tileId, flipHorizontal, flipVertical, score, shifts, changed }
          }
        }
      }
    }

    if (!best) {
      // Retention seeds one source pattern for every used hardware bank, so
      // this indicates corrupt palette metadata rather than an art-fit issue.
      throw new Error(`No retained title tile can use hardware palette ${wanted.hardwareBank}.`)
    }
    totalPixelShift += best.shifts.reduce((total, shift) => total + shift, 0)
    worstPixelShift = Math.max(worstPixelShift, ...best.shifts)
    shiftedPixels += best.changed.filter(Boolean).length
    entries.push({
      tileId: best.tileId,
      flipHorizontal: best.flipHorizontal,
      flipVertical: best.flipVertical
    })
  })

  return {
    tiles: retained,
    entries,
    flipped: entries.filter((entry) => entry.flipHorizontal || entry.flipVertical).length,
    uniqueBefore: deduped.tiles.length,
    uniqueAfter: retained.length,
    folded: deduped.tiles.length - retained.length,
    affectedCells,
    meanPixelShift: affectedCells === 0 ? 0 : totalPixelShift / (affectedCells * 64),
    worstPixelShift,
    shiftedPixels
  }
}

function packTile(pixels: Uint8Array): Uint8Array {
  const packed = new Uint8Array(32)
  for (let pixel = 0; pixel < 64; pixel += 1) {
    const value = pixels[pixel] & 0x0f
    if (pixel & 1) packed[pixel >>> 1] |= value << 4
    else packed[pixel >>> 1] |= value
  }
  return packed
}

function paddedTileBytes(tiles: readonly Uint8Array[], capacity: number): Uint8Array {
  const bytes = new Uint8Array(capacity * 32)
  for (let tile = 0; tile < Math.min(tiles.length, capacity); tile += 1) {
    bytes.set(packTile(tiles[tile]), tile * 32)
  }
  return bytes
}

function textMap(
  entries: readonly DedupeEntry[],
  banks: readonly number[],
  tileCapacity: number,
  paddingTileId = 0,
  paddingBank = RUNTIME_PULSE_HARDWARE_BANK
): Uint8Array {
  const map = new Uint8Array(TEXT_MAP_WIDTH * TEXT_MAP_HEIGHT * 2)
  const padding = (paddingTileId & 0x03ff) | ((paddingBank & 0x0f) << 12)
  for (let cell = 0; cell < TEXT_MAP_WIDTH * TEXT_MAP_HEIGHT; cell += 1) {
    map[cell * 2] = padding & 0xff
    map[cell * 2 + 1] = padding >>> 8
  }
  for (let y = 0; y < SCREEN_TILES_TALL; y += 1) {
    for (let x = 0; x < SCREEN_TILES_WIDE; x += 1) {
      const source = y * SCREEN_TILES_WIDE + x
      const entry = entries[source]
      if (!entry) continue
      const tileId = entry.tileId < tileCapacity ? entry.tileId : 0
      const value =
        (tileId & 0x03ff) |
        (entry.flipHorizontal ? 0x0400 : 0) |
        (entry.flipVertical ? 0x0800 : 0) |
        ((banks[source] & 0x0f) << 12)
      const destination = (y * TEXT_MAP_WIDTH + x) * 2
      map[destination] = value & 0xff
      map[destination + 1] = value >>> 8
    }
  }
  return map
}

function paletteBytesWithSceneBanks(
  stored: Uint8Array,
  palettes: ReadonlyMap<number, HardwarePalette>
): Uint8Array {
  const next = stored.slice()
  for (const hardwareBank of [SCENE_HARDWARE_BANK, RUNTIME_PULSE_HARDWARE_BANK]) {
    const palette = palettes.get(hardwareBank)?.colors ?? new Uint16Array(COLORS_PER_BANK)
    for (let local = 0; local < COLORS_PER_BANK; local += 1) {
      // Local zero remains transparent on both layers. Bank 14 colour 15 is
      // also deliberately zero/unused because Emerald pulses absolute 239.
      const color =
        local === 0 ||
        (hardwareBank === RUNTIME_PULSE_HARDWARE_BANK && local === COLORS_PER_BANK - 1)
          ? 0
          : palette[local]
      const index = hardwareBank * COLORS_PER_BANK + local
      next[index * 2] = color & 0xff
      next[index * 2 + 1] = color >>> 8
    }
  }
  return next
}

function finalSceneColourLoss(
  sceneRgba: Uint8Array,
  tiles: readonly Uint8Array[],
  entries: readonly DedupeEntry[],
  banks: readonly number[],
  palettes: ReadonlyMap<number, HardwarePalette>
): {
  readonly shiftedPixels: number
  readonly worstShift: number
  readonly meanPixelShift: number
  readonly rootMeanSquaredError: number
  readonly peakSignalToNoiseRatio: number
  readonly sourceMeanLuminance: number
  readonly renderedMeanLuminance: number
} {
  let shifted = 0
  let worstShift = 0
  let totalPixelShift = 0
  let squaredError = 0
  let sourceLuminance = 0
  let renderedLuminance = 0
  for (let tileY = 0; tileY < SCREEN_TILES_TALL; tileY += 1) {
    for (let tileX = 0; tileX < SCREEN_TILES_WIDE; tileX += 1) {
      const position = tileY * SCREEN_TILES_WIDE + tileX
      const entry = entries[position]
      const stored = tiles[entry.tileId]
      const renderedTile = orient(stored, entry.flipHorizontal, entry.flipVertical)
      const palette = palettes.get(banks[position])?.colors
      if (!palette) continue
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const sourcePixel = (tileY * 8 + y) * SCREEN_WIDTH + tileX * 8 + x
          const at = sourcePixel * 4
          const source = encodeBgr555(sceneRgba[at], sceneRgba[at + 1], sceneRgba[at + 2])
          const rendered = palette[renderedTile[y * 8 + x]]
          if (source !== rendered) shifted += 1
          const renderedChannels = unpackBgr555(rendered)
          const renderedRed = expandFiveBit(renderedChannels.red)
          const renderedGreen = expandFiveBit(renderedChannels.green)
          const renderedBlue = expandFiveBit(renderedChannels.blue)
          const redError = sceneRgba[at] - renderedRed
          const greenError = sceneRgba[at + 1] - renderedGreen
          const blueError = sceneRgba[at + 2] - renderedBlue
          const pixelShift = Math.max(Math.abs(redError), Math.abs(greenError), Math.abs(blueError))
          worstShift = Math.max(worstShift, pixelShift)
          totalPixelShift += pixelShift
          squaredError += redError ** 2 + greenError ** 2 + blueError ** 2
          sourceLuminance +=
            sceneRgba[at] * 0.2126 + sceneRgba[at + 1] * 0.7152 + sceneRgba[at + 2] * 0.0722
          renderedLuminance += renderedRed * 0.2126 + renderedGreen * 0.7152 + renderedBlue * 0.0722
        }
      }
    }
  }
  const pixels = SCREEN_WIDTH * SCREEN_HEIGHT
  const rootMeanSquaredError = Math.sqrt(squaredError / (pixels * 3))
  return {
    shiftedPixels: shifted,
    worstShift,
    meanPixelShift: totalPixelShift / pixels,
    rootMeanSquaredError,
    peakSignalToNoiseRatio:
      rootMeanSquaredError === 0
        ? Number.POSITIVE_INFINITY
        : 20 * Math.log10(255 / rootMeanSquaredError),
    sourceMeanLuminance: sourceLuminance / pixels,
    renderedMeanLuminance: renderedLuminance / pixels
  }
}

function overlayWithTransparency(rgba: Uint8Array): Uint8Array {
  const byteLength = SCREEN_WIDTH * SCREEN_HEIGHT * 4
  const normalized = rgba.slice(0, byteLength)
  let hasTransparentPixel = false
  for (let at = 3; at < byteLength; at += 4) {
    if (normalized[at] < 128) {
      hasTransparentPixel = true
      break
    }
  }
  if (hasTransparentPixel) return normalized

  const red = normalized[0]
  const green = normalized[1]
  const blue = normalized[2]
  for (let at = 0; at < byteLength; at += 4) {
    normalized[at + 3] =
      normalized[at] === red && normalized[at + 1] === green && normalized[at + 2] === blue
        ? 0
        : 255
  }
  return normalized
}

function nearestPaletteIndex(color: number, palette: HardwarePalette): number {
  let nearest = palette.usedIndices[0] ?? 0
  let distance = Number.POSITIVE_INFINITY
  for (const index of palette.usedIndices) {
    const nextDistance = colorDistance(color, palette.colors[index])
    if (nextDistance < distance) {
      distance = nextDistance
      nearest = index
    }
  }
  return nearest
}

function transparentTileId(tiles: readonly Uint8Array[]): number | null {
  for (let tileId = 0; tileId < tiles.length; tileId += 1) {
    if (tiles[tileId].every((pixel) => pixel === 0)) return tileId
  }
  return null
}

function foldOverlayWithPadding(
  deduped: DedupedTiles,
  sourceTiles: readonly MappedTile[],
  palettes: ReadonlyMap<number, HardwarePalette>
): { readonly folding: FoldedTiles; readonly blankTileId: number } {
  const existingBlank = transparentTileId(deduped.tiles)
  if (existingBlank !== null) {
    const folding = foldTilesToCapacity(deduped, sourceTiles, palettes, OVERLAY_TILE_CAPACITY, [
      existingBlank
    ])
    const blankTileId = transparentTileId(folding.tiles)
    if (blankTileId === null) throw new Error('The protected overlay blank tile was not retained.')
    return { folding, blankTileId }
  }

  const art = foldTilesToCapacity(deduped, sourceTiles, palettes, OVERLAY_TILE_CAPACITY - 1)
  const blankTileId = art.tiles.length
  const tiles = [...art.tiles, new Uint8Array(64)]
  return {
    blankTileId,
    folding: {
      ...art,
      tiles,
      uniqueBefore: art.uniqueBefore + 1,
      uniqueAfter: tiles.length,
      folded: Math.max(0, art.uniqueBefore - art.uniqueAfter)
    }
  }
}

function convertOverlay(
  rgba: Uint8Array,
  palettes: ReadonlyMap<number, HardwarePalette>
): ConvertedLayer {
  const normalized = overlayWithTransparency(rgba)
  const sourceTiles: MappedTile[] = []
  const colorsBefore = new Set<number>()
  const colorsAfter = new Set<number>()
  const banksUsed = new Set<number>()
  let shiftedPixels = 0
  let worstShift = 0
  let tilesLosingColour = 0

  for (let tileY = 0; tileY < SCREEN_TILES_TALL; tileY += 1) {
    for (let tileX = 0; tileX < SCREEN_TILES_WIDE; tileX += 1) {
      const opaque: { readonly position: number; readonly at: number; readonly color: number }[] =
        []
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const position = y * 8 + x
          const sourcePixel = (tileY * 8 + y) * SCREEN_WIDTH + tileX * 8 + x
          const at = sourcePixel * 4
          if (normalized[at + 3] < 128) continue
          const rgb = (normalized[at] << 16) | (normalized[at + 1] << 8) | normalized[at + 2]
          colorsBefore.add(rgb)
          opaque.push({
            position,
            at,
            color: encodeBgr555(normalized[at], normalized[at + 1], normalized[at + 2])
          })
        }
      }

      let chosenBank = SCENE_HARDWARE_BANK
      let chosenCost = Number.POSITIVE_INFINITY
      for (const hardwareBank of [SCENE_HARDWARE_BANK, RUNTIME_PULSE_HARDWARE_BANK]) {
        const palette = palettes.get(hardwareBank)
        if (!palette || palette.usedIndices.length === 0) continue
        let cost = 0
        for (const pixel of opaque) {
          const index = nearestPaletteIndex(pixel.color, palette)
          cost += colorDistance(pixel.color, palette.colors[index])
        }
        if (cost < chosenCost) {
          chosenCost = cost
          chosenBank = hardwareBank
        }
      }

      const palette = palettes.get(chosenBank)
      const pixels = new Uint8Array(64)
      let tileLost = false
      if (palette) {
        for (const pixel of opaque) {
          const index = nearestPaletteIndex(pixel.color, palette)
          const rendered = palette.colors[index]
          pixels[pixel.position] = index
          colorsAfter.add(rendered)
          if (rendered !== pixel.color) {
            shiftedPixels += 1
            tileLost = true
          }
          worstShift = Math.max(
            worstShift,
            channelShift(
              normalized[pixel.at],
              normalized[pixel.at + 1],
              normalized[pixel.at + 2],
              rendered
            )
          )
        }
      }
      if (tileLost) tilesLosingColour += 1
      banksUsed.add(chosenBank)
      sourceTiles.push({ pixels, hardwareBank: chosenBank })
    }
  }

  const deduped = dedupeTiles(sourceTiles.map((tile) => tile.pixels))
  const { folding, blankTileId } = foldOverlayWithPadding(deduped, sourceTiles, palettes)
  const report: ImportReport = {
    quantize: {
      colorsBefore: colorsBefore.size,
      colorsAfter: colorsAfter.size,
      worstShift
    },
    slice: {
      tilesWide: SCREEN_TILES_WIDE,
      tilesTall: SCREEN_TILES_TALL,
      tiles: SCREEN_TILES_WIDE * SCREEN_TILES_TALL
    },
    fit: {
      banksUsed: banksUsed.size,
      merges: 0,
      tilesLosingColour
    },
    dedup: {
      unique: folding.uniqueAfter,
      ratio: 1 - folding.uniqueAfter / (SCREEN_TILES_WIDE * SCREEN_TILES_TALL),
      flipped: folding.flipped
    }
  }

  return {
    tiles: paddedTileBytes(folding.tiles, OVERLAY_TILE_CAPACITY),
    tilemap: textMap(
      folding.entries,
      sourceTiles.map((tile) => tile.hardwareBank),
      OVERLAY_TILE_CAPACITY,
      blankTileId
    ),
    unique: folding.uniqueAfter,
    flipped: folding.flipped,
    report,
    shiftedPixels,
    folding,
    blankTileId
  }
}

function emptyOverlay(): ConvertedLayer {
  return {
    tiles: new Uint8Array(OVERLAY_TILE_CAPACITY * 32),
    tilemap: new Uint8Array(TEXT_MAP_WIDTH * TEXT_MAP_HEIGHT * 2),
    unique: 0,
    flipped: 0,
    report: {
      quantize: { colorsBefore: 0, colorsAfter: 0, worstShift: 0 },
      slice: {
        tilesWide: SCREEN_TILES_WIDE,
        tilesTall: SCREEN_TILES_TALL,
        tiles: SCREEN_TILES_WIDE * SCREEN_TILES_TALL
      },
      fit: { banksUsed: 0, merges: 0, tilesLosingColour: 0 },
      dedup: { unique: 0, ratio: 1, flipped: 0 }
    },
    shiftedPixels: 0,
    folding: {
      uniqueBefore: 0,
      uniqueAfter: 0,
      folded: 0,
      affectedCells: 0,
      meanPixelShift: 0,
      worstPixelShift: 0,
      shiftedPixels: 0
    },
    blankTileId: 0
  }
}

/**
 * Converts a native-resolution composition into Emerald's two title text BGs.
 *
 * The stationary scene is opaque and owns the whole 30×20 display. The
 * optional overlay shares the scene palettes exactly and reserves local colour
 * zero for transparency. Only shared BG palette banks 5 and 14 are replaced;
 * every logo colour outside those two windows survives byte-for-byte.
 */
export function importTitleScene(
  sceneAsset: MaterializedTitleAsset,
  overlayAsset: MaterializedTitleAsset,
  combinedPalette: MaterializedTitlePalette,
  sceneRgba: Uint8Array,
  overlayRgba: Uint8Array | null | undefined,
  width: number,
  height: number
): TitleSceneImportResult {
  assertSceneInputs(
    sceneAsset,
    overlayAsset,
    combinedPalette,
    sceneRgba,
    overlayRgba,
    width,
    height
  )

  const reduced = globallyReduceScene(sceneRgba)
  const converted = importTiledGraphics(reduced.rgba, {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
    maxBanks: 2,
    maxTiles: SCENE_TILE_CAPACITY,
    reserveTransparent: true
  })
  const sourceTiles = expandImportedTiles(converted)
  const paletteMapping = mapScenePalettes(converted, sourceTiles)
  const mappedScene = remapSceneTiles(sourceTiles, paletteMapping)
  const sceneDeduped = dedupeTiles(mappedScene.map((tile) => tile.pixels))
  const sceneFolding = foldTilesToCapacity(
    sceneDeduped,
    mappedScene,
    paletteMapping.palettes,
    SCENE_TILE_CAPACITY
  )
  const sceneBanks = mappedScene.map((tile) => tile.hardwareBank)
  const finalColourLoss = finalSceneColourLoss(
    sceneRgba,
    sceneFolding.tiles,
    sceneFolding.entries,
    sceneBanks,
    paletteMapping.palettes
  )

  const sceneReport: ImportReport = {
    quantize: {
      colorsBefore: reduced.colorsBefore,
      colorsAfter: new Set(
        [...paletteMapping.palettes.values()].flatMap((palette) =>
          palette.usedIndices.map((index) => palette.colors[index])
        )
      ).size,
      worstShift: finalColourLoss.worstShift
    },
    slice: converted.report.slice,
    fit: {
      ...converted.report.fit,
      tilesLosingColour:
        converted.report.fit.tilesLosingColour + (paletteMapping.bank14RemappedPixels > 0 ? 1 : 0)
    },
    dedup: {
      unique: sceneFolding.uniqueAfter,
      ratio: 1 - sceneFolding.uniqueAfter / (SCREEN_TILES_WIDE * SCREEN_TILES_TALL),
      flipped: sceneFolding.flipped
    }
  }

  const overlay = overlayRgba
    ? convertOverlay(overlayRgba, paletteMapping.palettes)
    : emptyOverlay()
  const nextPalette = paletteBytesWithSceneBanks(combinedPalette.colors, paletteMapping.palettes)
  const problems: string[] = []
  const warnings: string[] = []

  if (reduced.mergedColors > 0) {
    warnings.push(
      `${reduced.colorsBefore} source colours were reduced to ${reduced.colorsAfter} representative ` +
        `GBA colours, changing ${reduced.shiftedPixels} pixel(s).`
    )
  }
  if (converted.report.fit.tilesLosingColour > 0) {
    warnings.push(
      `${converted.report.fit.tilesLosingColour} stationary tile(s) needed an additional local ` +
        'palette approximation to fit one 16-colour bank.'
    )
  }
  if (paletteMapping.bank14RemappedPixels > 0) {
    warnings.push(
      `${paletteMapping.bank14RemappedPixels} stationary pixel(s) were remapped to keep the ` +
        'runtime-owned animated accent at bank 14 colour 15 free.'
    )
  }
  if (overlayRgba && overlay.shiftedPixels > 0) {
    warnings.push(
      `${overlay.shiftedPixels} opaque overlay pixel(s) were matched to the stationary scene palettes.`
    )
  }
  if (sceneFolding.folded > 0) {
    warnings.push(
      `The stationary scene needed ${sceneFolding.uniqueBefore} unique tile patterns, so the ` +
        `${sceneFolding.folded} closest pattern(s) were folded into the ${SCENE_TILE_CAPACITY}-tile ` +
        `hardware limit. ${sceneFolding.affectedCells} screen cell(s) changed; average channel shift ` +
        `${sceneFolding.meanPixelShift.toFixed(1)}/255, worst ${sceneFolding.worstPixelShift}/255. ` +
        'Review the native hardware preview before adding it.'
    )
  }
  if (overlay.folding.folded > 0) {
    warnings.push(
      `The animated overlay needed ${overlay.folding.uniqueBefore} unique tile patterns, so the ` +
        `${overlay.folding.folded} closest pattern(s) were folded into the ` +
        `${OVERLAY_TILE_CAPACITY}-tile hardware limit. ${overlay.folding.affectedCells} screen ` +
        `cell(s) changed; average channel shift ${overlay.folding.meanPixelShift.toFixed(1)}/255, ` +
        `worst ${overlay.folding.worstPixelShift}/255. Review transparency in the native preview.`
    )
  }

  const paletteBase64 = toBase64(nextPalette)
  return {
    replacements: [
      {
        kind: 'replace-asset',
        assetId: sceneAsset.id,
        tilesBase64: toBase64(paddedTileBytes(sceneFolding.tiles, SCENE_TILE_CAPACITY)),
        tilemapBase64: toBase64(textMap(sceneFolding.entries, sceneBanks, SCENE_TILE_CAPACITY)),
        paletteBase64
      },
      {
        kind: 'replace-asset',
        assetId: overlayAsset.id,
        tilesBase64: toBase64(overlay.tiles),
        tilemapBase64: toBase64(overlay.tilemap),
        paletteBase64
      }
    ],
    report: {
      scene: sceneReport,
      overlay: overlayRgba ? overlay.report : null,
      paletteBanks: [SCENE_HARDWARE_BANK, RUNTIME_PULSE_HARDWARE_BANK],
      sceneTiles: {
        used: sceneFolding.uniqueAfter,
        available: SCENE_TILE_CAPACITY,
        beforeFolding: sceneFolding.uniqueBefore,
        folded: sceneFolding.folded,
        affectedCells: sceneFolding.affectedCells,
        meanPixelShift: sceneFolding.meanPixelShift,
        worstPixelShift: sceneFolding.worstPixelShift,
        shiftedPixels: sceneFolding.shiftedPixels
      },
      overlayTiles: {
        used: overlay.folding.uniqueAfter,
        available: OVERLAY_TILE_CAPACITY,
        beforeFolding: overlay.folding.uniqueBefore,
        folded: overlay.folding.folded,
        affectedCells: overlay.folding.affectedCells,
        meanPixelShift: overlay.folding.meanPixelShift,
        worstPixelShift: overlay.folding.worstPixelShift,
        shiftedPixels: overlay.folding.shiftedPixels
      },
      quantizedPixels: finalColourLoss.shiftedPixels,
      bank14RemappedPixels: paletteMapping.bank14RemappedPixels,
      finalShiftedPixels: finalColourLoss.shiftedPixels,
      finalMeanPixelShift: finalColourLoss.meanPixelShift,
      finalRootMeanSquaredError: finalColourLoss.rootMeanSquaredError,
      finalPeakSignalToNoiseRatio: finalColourLoss.peakSignalToNoiseRatio,
      sourceMeanLuminance: finalColourLoss.sourceMeanLuminance,
      renderedMeanLuminance: finalColourLoss.renderedMeanLuminance
    },
    problems,
    warnings
  }
}
