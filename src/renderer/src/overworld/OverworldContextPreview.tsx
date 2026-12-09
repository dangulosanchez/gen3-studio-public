import type { MapRender, OverworldGraphicPayload } from '@gen3/contracts'
import { unpackBgr555 } from '@gen3/gba-graphics/color'
import { decodeTiled4bppRgba, scaleFiveBit } from '@gen3/gba-graphics/tiles'
import { METATILE_PIXELS } from '@gen3/rom-maps'
import React, { useEffect, useMemo, useRef } from 'react'
import { fromBase64 } from '../map/payload'
import { composeMapViewport, localIdOf, placementEvent, viewportAround } from './map-context'

interface OverworldContextPreviewProps {
  readonly render: MapRender
  readonly usage: OverworldGraphicPayload['usages'][number]
  readonly frames: readonly (readonly number[])[]
  readonly palette: readonly number[]
  readonly width: number
  readonly height: number
  readonly frameIndex: number
  readonly flip: boolean
}

export function OverworldContextPreview({
  render,
  usage,
  frames,
  palette,
  width,
  height,
  frameIndex,
  flip
}: OverworldContextPreviewProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const target = useMemo(() => placementEvent(render, usage), [render, usage])
  const viewport = useMemo(
    () => viewportAround(render.width, render.height, target?.x ?? 0, target?.y ?? 0),
    [render.height, render.width, target?.x, target?.y]
  )
  const mapPixels = useMemo(() => composeMapViewport(render, viewport), [render, viewport])
  const stockSprites = useMemo(() => {
    const result = new Map<number, HTMLCanvasElement>()
    for (const sprite of render.objectSprites) {
      const surface = document.createElement('canvas')
      surface.width = sprite.width
      surface.height = sprite.height
      const rgba = decodeTiled4bppRgba(
        fromBase64(sprite.tilesBase64),
        fromBase64(sprite.paletteBase64),
        sprite.width,
        sprite.height
      )
      surface
        .getContext('2d')
        ?.putImageData(
          new ImageData(new Uint8ClampedArray(rgba), sprite.width, sprite.height),
          0,
          0
        )
      result.set(sprite.graphicsId, surface)
    }
    return result
  }, [render.objectSprites])
  const draftSprite = useMemo(
    () => indexedSprite(frames[frameIndex] ?? frames[0] ?? [], palette, width, height),
    [frameIndex, frames, height, palette, width]
  )

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const pixelWidth = viewport.width * METATILE_PIXELS
    const pixelHeight = viewport.height * METATILE_PIXELS
    canvas.width = pixelWidth
    canvas.height = pixelHeight
    const context = canvas.getContext('2d')
    if (!context) return
    context.imageSmoothingEnabled = false
    context.putImageData(
      new ImageData(new Uint8ClampedArray(mapPixels), pixelWidth, pixelHeight),
      0,
      0
    )

    const objects = render.events
      .filter((event) => event.kind === 'object')
      .filter(
        (event) =>
          event.x >= viewport.x &&
          event.y >= viewport.y &&
          event.x < viewport.x + viewport.width &&
          event.y < viewport.y + viewport.height
      )
      .sort((left, right) => left.y - right.y || left.x - right.x)

    for (const event of objects) {
      const isTarget = target !== null && localIdOf(event) === usage.localId
      const sprite = isTarget
        ? draftSprite
        : event.graphicsId === null
          ? undefined
          : stockSprites.get(event.graphicsId)
      if (!sprite) continue
      const left = (event.x - viewport.x) * METATILE_PIXELS + (METATILE_PIXELS - sprite.width) / 2
      const top = (event.y - viewport.y + 1) * METATILE_PIXELS - sprite.height
      context.save()
      if (isTarget && flip) {
        context.translate(left + sprite.width, top)
        context.scale(-1, 1)
        context.drawImage(sprite, 0, 0)
      } else {
        context.drawImage(sprite, left, top)
      }
      context.restore()
    }

    if (target) {
      context.strokeStyle = 'rgba(112, 255, 218, 0.95)'
      context.lineWidth = 1
      context.strokeRect(
        (target.x - viewport.x) * METATILE_PIXELS + 0.5,
        (target.y - viewport.y) * METATILE_PIXELS + 0.5,
        METATILE_PIXELS - 1,
        METATILE_PIXELS - 1
      )
    }
  }, [draftSprite, flip, mapPixels, render.events, stockSprites, target, usage.localId, viewport])

  if (!target) {
    return (
      <div className="overworld-context-canvas-wrap">
        <span className="map-head-problem">
          Object #{usage.localId} is no longer present on this map.
        </span>
      </div>
    )
  }

  return (
    <div className="overworld-context-canvas-wrap">
      <canvas aria-label={`Map context for ${usage.mapName}`} ref={canvasRef} />
    </div>
  )
}

function indexedSprite(
  pixels: readonly number[],
  palette: readonly number[],
  width: number,
  height: number
): HTMLCanvasElement {
  const surface = document.createElement('canvas')
  surface.width = width
  surface.height = height
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let offset = 0; offset < width * height; offset += 1) {
    const index = pixels[offset] ?? 0
    if (index === 0) continue
    const color = unpackBgr555(palette[index] ?? 0)
    rgba[offset * 4] = scaleFiveBit(color.red)
    rgba[offset * 4 + 1] = scaleFiveBit(color.green)
    rgba[offset * 4 + 2] = scaleFiveBit(color.blue)
    rgba[offset * 4 + 3] = 255
  }
  surface.getContext('2d')?.putImageData(new ImageData(rgba, width, height), 0, 0)
  return surface
}
