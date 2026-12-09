import { scaleFiveBit, type Bgr555 } from './tiles'

/**
 * Turning colour back into BGR555.
 *
 * Decoding a GBA colour is trivial and already lives in `tiles.ts`. Encoding is
 * where the mistakes are, and every graphics editor in this project needs it:
 * map tilesets, the region map background, overworld sprites, and species
 * sprites all store the same fifteen-bit colour, so the rounding rule belongs
 * in one place rather than in each editor.
 */

export const CHANNEL_MAX = 31

/**
 * An eight-bit channel narrowed to the five the hardware stores.
 *
 * Rounds rather than truncates, so it is the exact inverse of `scaleFiveBit`.
 * Truncating instead — `value >> 3` — darkens every colour that is not already
 * on a five-bit boundary, and the drift is visible after one round trip.
 */
export function quantizeChannel(value: number): number {
  if (!Number.isFinite(value)) return 0
  const clamped = Math.min(255, Math.max(0, value))
  return Math.round((clamped * CHANNEL_MAX) / 255)
}

/** Packs eight-bit RGB into a fifteen-bit GBA colour. */
export function encodeBgr555(red: number, green: number, blue: number): Bgr555 {
  return quantizeChannel(red) | (quantizeChannel(green) << 5) | (quantizeChannel(blue) << 10)
}

/** Packs five-bit channels, which is what a channel slider edits directly. */
export function packBgr555(red5: number, green5: number, blue5: number): Bgr555 {
  const clamp = (value: number): number =>
    Math.min(CHANNEL_MAX, Math.max(0, Math.round(value) || 0))
  return clamp(red5) | (clamp(green5) << 5) | (clamp(blue5) << 10)
}

/** The five-bit channels of a colour, which is what the ROM actually holds. */
export function unpackBgr555(color: Bgr555): { red: number; green: number; blue: number } {
  return {
    red: color & CHANNEL_MAX,
    green: (color >>> 5) & CHANNEL_MAX,
    blue: (color >>> 10) & CHANNEL_MAX
  }
}

/** A CSS colour for a stored value, widened the same way the renderer widens it. */
export function bgr555ToCss(color: Bgr555): string {
  const { red, green, blue } = unpackBgr555(color)
  return `rgb(${scaleFiveBit(red)}, ${scaleFiveBit(green)}, ${scaleFiveBit(blue)})`
}

/** `#rrggbb` for an `<input type="color">`, which cannot speak five bits. */
export function bgr555ToHex(color: Bgr555): string {
  const { red, green, blue } = unpackBgr555(color)
  const pair = (value: number): string => scaleFiveBit(value).toString(16).padStart(2, '0')
  return `#${pair(red)}${pair(green)}${pair(blue)}`
}

/**
 * Reads `#rrggbb` back into a stored colour.
 *
 * The result is quantized, so a picker offering 16.7 million colours still
 * produces one of the 32,768 the hardware has — and the editor shows the value
 * that will actually be written rather than the one that was chosen.
 */
export function hexToBgr555(hex: string): Bgr555 | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!match) return null

  const value = Number.parseInt(match[1], 16)
  return encodeBgr555((value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
}

/** `0x7FFF`, the form a ROM hacker reads in a hex editor. */
export function formatBgr555(color: Bgr555): string {
  return `0x${(color & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`
}
