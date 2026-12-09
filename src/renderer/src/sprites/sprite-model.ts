import { unpackBgr555 } from '@gen3/gba-graphics/color'
import {
  BYTES_PER_4BPP_TILE,
  TILE_SIZE,
  decodeTiled4bppIndices,
  encodeTiled4bppIndices
} from '@gen3/gba-graphics/tiles'
import type { ImportedGraphics } from '@gen3/gba-graphics/import'

/**
 * Pure pixel algebra for the Sprite Studio, kept out of the component so a
 * fill or an import expansion can be tested without a DOM.
 *
 * Indices are authoritative everywhere here, exactly as in the overworld
 * editor: a draft is `number[]` of palette indices, encoded to packed 4bpp
 * only at the wire boundary.
 */

export function bytesFromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function base64FromBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index])
  return btoa(binary)
}

export function indicesFromTiles(tiles: Uint8Array, width: number, height: number): number[] {
  return [...decodeTiled4bppIndices(tiles, width, height)]
}

export function tilesFromIndices(
  indices: readonly number[],
  width: number,
  height: number
): Uint8Array {
  return encodeTiled4bppIndices(indices, width, height)
}

/** Four-connected flood fill from `start`, returning a new array. */
export function floodFill(
  pixels: readonly number[],
  width: number,
  height: number,
  start: number,
  replacement: number
): number[] {
  const next = [...pixels]
  const target = next[start]
  if (target === replacement || target === undefined) return next

  const stack = [start]
  while (stack.length > 0) {
    const at = stack.pop()!
    if (next[at] !== target) continue
    next[at] = replacement
    const x = at % width
    if (x > 0) stack.push(at - 1)
    if (x + 1 < width) stack.push(at + 1)
    if (at >= width) stack.push(at - width)
    if (at + width < width * height) stack.push(at + width)
  }
  return next
}

/**
 * Flattens an import result back into one position-ordered index sheet.
 *
 * `importTiledGraphics` deduplicates tiles and records flips because tilemaps
 * want that; a sprite is a raw tile sequence, so each entry is expanded back
 * out into the pixels it stands for. Every entry uses bank 0 — the import is
 * always run with `maxBanks: 1` for sprites.
 */
export function expandImportedSheet(
  imported: ImportedGraphics,
  width: number,
  height: number
): { indices: number[]; colors: number[] } {
  const indices = new Array<number>(width * height).fill(0)
  const tilesPerRow = width / TILE_SIZE

  imported.entries.forEach((entry, position) => {
    const tile = imported.tiles.subarray(
      entry.tileId * BYTES_PER_4BPP_TILE,
      (entry.tileId + 1) * BYTES_PER_4BPP_TILE
    )
    const tilePixels = decodeTiled4bppIndices(tile, TILE_SIZE, TILE_SIZE)
    const originX = (position % tilesPerRow) * TILE_SIZE
    const originY = Math.floor(position / tilesPerRow) * TILE_SIZE

    for (let y = 0; y < TILE_SIZE; y += 1) {
      for (let x = 0; x < TILE_SIZE; x += 1) {
        const sourceX = entry.flipHorizontal ? TILE_SIZE - 1 - x : x
        const sourceY = entry.flipVertical ? TILE_SIZE - 1 - y : y
        indices[(originY + y) * width + (originX + x)] = tilePixels[sourceY * TILE_SIZE + sourceX]
      }
    }
  })

  return { indices, colors: [...imported.palettes.slice(0, 16)] }
}

/**
 * Repeats a single frame down a taller sheet.
 *
 * A 64×64 import into a two-frame animated sprite almost always means "use
 * this art for both frames" — the alternative is refusing every static
 * replacement of an animated Pokémon.
 */
export function tileFrameDown(
  frame: readonly number[],
  width: number,
  frameHeight: number,
  sheetHeight: number
): number[] {
  const sheet = new Array<number>(width * sheetHeight)
  for (let y = 0; y < sheetHeight; y += 1) {
    const sourceY = y % frameHeight
    for (let x = 0; x < width; x += 1) sheet[y * width + x] = frame[sourceY * width + x]
  }
  return sheet
}

/** One frame of a vertically stacked sheet, as its own row-major array. */
export function extractFrame(
  sheet: readonly number[],
  width: number,
  frameHeight: number,
  frame: number
): number[] {
  const length = width * frameHeight
  return sheet.slice(frame * length, (frame + 1) * length)
}

/** A new sheet with one frame's pixels replaced. */
export function replaceFrame(
  sheet: readonly number[],
  width: number,
  frameHeight: number,
  frame: number,
  pixels: readonly number[]
): number[] {
  const length = width * frameHeight
  if (pixels.length !== length) {
    throw new RangeError(`A ${width}×${frameHeight} frame needs exactly ${length} pixels`)
  }
  const next = [...sheet]
  for (let offset = 0; offset < length; offset += 1) next[frame * length + offset] = pixels[offset]
  return next
}

export interface SheetComparison {
  /**
   * Per pixel: 0 same, 1 present only in the ROM (erased), 2 present only in
   * the draft (added), 3 a different palette index. The same vocabulary the
   * overworld editor's frame comparison uses, so `PixelGrid` tints both alike.
   */
  readonly kinds: Uint8Array
  readonly changed: number
}

/** How a draft sheet differs from the ROM's, pixel by pixel. */
export function compareSheets(
  current: readonly number[],
  reference: readonly number[]
): SheetComparison {
  const kinds = new Uint8Array(current.length)
  let changed = 0
  for (let offset = 0; offset < current.length; offset += 1) {
    const draft = current[offset]
    const stored = reference[offset]
    if (draft === stored) continue
    kinds[offset] = draft === 0 ? 1 : stored === 0 ? 2 : 3
    changed += 1
  }
  return { kinds, changed }
}

/**
 * Re-expresses indexed pixels in a fixed target palette.
 *
 * Party icons cannot bring their own colours — the whole dex shares three
 * palettes — so an import keeps its pixel shapes and each of its colours is
 * replaced by the nearest colour the assigned shared palette actually has.
 * Index 0 stays transparent on both sides.
 */
export function remapToPalette(
  pixels: readonly number[],
  sourceColors: readonly number[],
  targetColors: readonly number[]
): number[] {
  const mapping = sourceColors.map((color, index) => {
    if (index === 0) return 0
    const { red, green, blue } = unpackBgr555(color)
    let best = 1
    let bestDistance = Number.POSITIVE_INFINITY
    for (let candidate = 1; candidate < targetColors.length; candidate += 1) {
      const target = unpackBgr555(targetColors[candidate] ?? 0)
      const distance =
        (red - target.red) ** 2 + (green - target.green) ** 2 + (blue - target.blue) ** 2
      if (distance < bestDistance) {
        bestDistance = distance
        best = candidate
      }
    }
    return best
  })
  return pixels.map((pixel) => mapping[pixel] ?? 0)
}

/** Rewrites every pixel matching the top-left colour to transparent. */
export function keyOutTopLeftColor(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const next = Uint8Array.from(rgba)
  const [r, g, b] = [next[0], next[1], next[2]]
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const at = pixel * 4
    if (next[at] === r && next[at + 1] === g && next[at + 2] === b) next[at + 3] = 0
  }
  return next
}
