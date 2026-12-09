import type { BattleBackgroundEntryPayload } from '@gen3/contracts'
import { composeTilemap4bppRgba } from '@gen3/gba-graphics/tiles'

export function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * Composes one background layer's wire payload into RGBA, 32×32-tile-scale
 * pixels. Returns a plain `Uint8Array`, not `Uint8ClampedArray` — wrap with
 * `new Uint8ClampedArray(...)` directly at the `new ImageData(...)` call
 * site, matching `TitleScreenPreview.tsx`'s pattern, so TypeScript infers the
 * non-shared-buffer overload contextually instead of defaulting a
 * bare-annotated `Uint8ClampedArray` return type to `ArrayBufferLike`.
 */
export function composeBattleBackgroundRgba(entry: BattleBackgroundEntryPayload): Uint8Array {
  const tiles = fromBase64(entry.tilesBase64)
  const tilemap = fromBase64(entry.tilemapBase64)
  const palette = fromBase64(entry.paletteBase64)
  return composeTilemap4bppRgba(tiles, tilemap, entry.tilemapWidth, entry.tilemapHeight, palette)
}
