import { decodeTiled4bppRgba } from '@gen3/gba-graphics/tiles'
import { fromBase64 } from './payload'
import type { Facing, ObjectSpritePayload } from '@gen3/contracts'

/**
 * Overworld sprites, decoded once and drawn many times.
 *
 * Two surfaces need these: the canvas, which draws a person standing on their
 * tile, and the events list, which shows the same person beside their row.
 * Objects sharing a graphics id are the norm — a town is mostly the same four
 * townsfolk — so decoding per object would redo identical work dozens of times
 * per redraw.
 *
 * Extracted from `MapCanvas` when the events list needed the same pictures. A
 * second copy of this loop would have been a second thing to keep correct.
 */
/**
 * The key a drawn person is found by.
 *
 * Graphics id alone is not enough any more: the same townsfolk sprite appears
 * facing two directions on one map, and keying by id let the second decode
 * overwrite the first — everybody in the town then faced whichever way the
 * last one did.
 */
export function spriteKey(graphicsId: number, facing: Facing | null): string {
  return `${graphicsId}:${facing ?? 'south'}`
}

export function decodeObjectSprites(
  payloads: readonly ObjectSpritePayload[]
): Map<string, HTMLCanvasElement> {
  const byKey = new Map<string, HTMLCanvasElement>()

  for (const sprite of payloads) {
    const rgba = decodeTiled4bppRgba(
      fromBase64(sprite.tilesBase64),
      fromBase64(sprite.paletteBase64),
      sprite.width,
      sprite.height
    )
    const surface = document.createElement('canvas')
    surface.width = sprite.width
    surface.height = sprite.height
    const context = surface.getContext('2d')
    if (!context) continue

    if (sprite.hFlip) {
      // East is the west frame mirrored, which is what the ROM's animation
      // table says rather than a shortcut taken here. Mirroring once at decode
      // keeps every draw a plain blit.
      const source = document.createElement('canvas')
      source.width = sprite.width
      source.height = sprite.height
      source
        .getContext('2d')
        ?.putImageData(
          new ImageData(new Uint8ClampedArray(rgba), sprite.width, sprite.height),
          0,
          0
        )
      context.translate(sprite.width, 0)
      context.scale(-1, 1)
      context.drawImage(source, 0, 0)
    } else {
      context.putImageData(
        new ImageData(new Uint8ClampedArray(rgba), sprite.width, sprite.height),
        0,
        0
      )
    }

    byKey.set(spriteKey(sprite.graphicsId, sprite.facing), surface)
  }

  return byKey
}
