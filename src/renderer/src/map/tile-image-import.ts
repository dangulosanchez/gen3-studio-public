import { encodeBgr555 } from '@gen3/gba-graphics/color'
import { decodeBgr555 } from '@gen3/gba-graphics/tiles'

export const TILE_IMAGE_SIDE = 8

export interface TileImageConversion {
  readonly pixels: readonly number[]
  readonly exactOpaquePixels: number
  readonly remappedOpaquePixels: number
  readonly transparentPixels: number
  /** Largest movement of any RGB channel, in the source image's 0-255 space. */
  readonly worstChannelShift: number
}

/**
 * Fits one 8x8 cell of ordinary RGBA artwork into an existing 4bpp palette.
 *
 * Index zero stays transparent. Opaque pixels therefore choose among 1-15,
 * which is the important distinction between importing art into an existing
 * tile and generating a new palette for a whole sheet.
 */
export function fitImageTileToPalette(
  rgba: ArrayLike<number>,
  sourceWidth: number,
  sourceHeight: number,
  tileX: number,
  tileY: number,
  palette: readonly number[]
): TileImageConversion {
  if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight)) {
    throw new RangeError('The source image dimensions must be whole pixels')
  }
  if (rgba.length !== sourceWidth * sourceHeight * 4) {
    throw new RangeError('The source RGBA data does not match its dimensions')
  }
  if (palette.length < 16) throw new RangeError('A 4bpp tile needs sixteen palette colours')

  const originX = tileX * TILE_IMAGE_SIDE
  const originY = tileY * TILE_IMAGE_SIDE
  if (
    tileX < 0 ||
    tileY < 0 ||
    originX + TILE_IMAGE_SIDE > sourceWidth ||
    originY + TILE_IMAGE_SIDE > sourceHeight
  ) {
    throw new RangeError('The selected 8x8 cell is outside the source image')
  }

  const pixels: number[] = []
  let exactOpaquePixels = 0
  let remappedOpaquePixels = 0
  let transparentPixels = 0
  let worstChannelShift = 0

  for (let y = 0; y < TILE_IMAGE_SIDE; y += 1) {
    for (let x = 0; x < TILE_IMAGE_SIDE; x += 1) {
      const at = ((originY + y) * sourceWidth + originX + x) * 4
      if ((rgba[at + 3] ?? 0) < 128) {
        pixels.push(0)
        transparentPixels += 1
        continue
      }

      const red = rgba[at] ?? 0
      const green = rgba[at + 1] ?? 0
      const blue = rgba[at + 2] ?? 0
      const source = encodeBgr555(red, green, blue)
      const index = nearestOpaquePaletteIndex(source, palette)
      const target = decodeBgr555(palette[index] ?? 0)
      const shift = Math.max(
        Math.abs(red - target.r),
        Math.abs(green - target.g),
        Math.abs(blue - target.b)
      )

      pixels.push(index)
      worstChannelShift = Math.max(worstChannelShift, shift)
      if ((palette[index] & 0x7fff) === source) exactOpaquePixels += 1
      else remappedOpaquePixels += 1
    }
  }

  return {
    pixels,
    exactOpaquePixels,
    remappedOpaquePixels,
    transparentPixels,
    worstChannelShift
  }
}

function nearestOpaquePaletteIndex(color: number, palette: readonly number[]): number {
  const source = decodeBgr555(color)
  let selected = 1
  let selectedDistance = Number.POSITIVE_INFINITY

  for (let index = 1; index < 16; index += 1) {
    const candidate = decodeBgr555(palette[index] ?? 0)
    // Green carries more perceived detail than red, and red more than blue.
    const distance =
      (source.r - candidate.r) ** 2 * 2 +
      (source.g - candidate.g) ** 2 * 4 +
      (source.b - candidate.b) ** 2
    if (distance >= selectedDistance) continue
    selected = index
    selectedDistance = distance
  }

  return selected
}

/** Flood-fills the four-connected area under one pixel. */
export function floodFillTile(
  pixels: readonly number[],
  start: number,
  replacement: number
): number[] {
  const next = [...pixels]
  if (start < 0 || start >= TILE_IMAGE_SIDE * TILE_IMAGE_SIDE) return next
  const target = next[start]
  if (target === replacement) return next

  const pending = [start]
  while (pending.length > 0) {
    const pixel = pending.pop()!
    if (next[pixel] !== target) continue
    next[pixel] = replacement
    const x = pixel % TILE_IMAGE_SIDE
    const y = Math.floor(pixel / TILE_IMAGE_SIDE)
    if (x > 0) pending.push(pixel - 1)
    if (x + 1 < TILE_IMAGE_SIDE) pending.push(pixel + 1)
    if (y > 0) pending.push(pixel - TILE_IMAGE_SIDE)
    if (y + 1 < TILE_IMAGE_SIDE) pending.push(pixel + TILE_IMAGE_SIDE)
  }
  return next
}

export function flipTile(
  pixels: readonly number[],
  direction: 'horizontal' | 'vertical'
): number[] {
  return Array.from({ length: TILE_IMAGE_SIDE * TILE_IMAGE_SIDE }, (_, destination) => {
    const x = destination % TILE_IMAGE_SIDE
    const y = Math.floor(destination / TILE_IMAGE_SIDE)
    const sourceX = direction === 'horizontal' ? TILE_IMAGE_SIDE - 1 - x : x
    const sourceY = direction === 'vertical' ? TILE_IMAGE_SIDE - 1 - y : y
    return pixels[sourceY * TILE_IMAGE_SIDE + sourceX] ?? 0
  })
}
