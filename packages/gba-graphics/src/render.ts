import { encodeRgbaPngDataUrl } from './png'
import { decodeTiled4bppRgba } from './tiles'

/**
 * Renders tile-major GBA 4bpp graphics as a PNG data URL.
 *
 * Convenient for entity editors, which hand a single string to an `<img>`.
 * The map canvas should use `decodeTiled4bppRgba` instead and draw the pixels
 * itself, since this pulls in PNG encoding and its Node dependency.
 */
export function renderTiled4bppPng(
  tiles: Uint8Array,
  palette: Uint8Array,
  width: number,
  height: number,
  transparentPaletteIndex = 0
): string {
  const rgba = decodeTiled4bppRgba(tiles, palette, width, height, transparentPaletteIndex)
  return encodeRgbaPngDataUrl(width, height, rgba)
}
