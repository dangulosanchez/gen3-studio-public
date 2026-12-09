import type { MapEventSummary } from '@gen3/contracts'
import { decodeTiled4bppRgba } from '@gen3/gba-graphics/tiles'
import { METATILE_PIXELS } from '@gen3/rom-maps'
import { mapLabel } from '../map/map-identity'
import React from 'react'
import { fromBase64 } from '@renderer/map/payload'
import { composeMapViewport, viewportAround } from '@renderer/overworld/map-context'
import type { EventScriptSource } from './EventSourcePicker'

export function EventContextPreview({
  source
}: {
  readonly source: EventScriptSource
}): React.JSX.Element {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const targetX = source.event?.x ?? Math.floor(source.render.width / 2)
  const targetY = source.event?.y ?? Math.floor(source.render.height / 2)
  const viewport = React.useMemo(
    () => viewportAround(source.render.width, source.render.height, targetX, targetY, 9, 7),
    [source.render.height, source.render.width, targetX, targetY]
  )
  const mapPixels = React.useMemo(
    () => composeMapViewport(source.render, viewport),
    [source.render, viewport]
  )
  const sprites = React.useMemo(() => {
    const result = new Map<number, HTMLCanvasElement>()
    for (const sprite of source.render.objectSprites) {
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
  }, [source.render.objectSprites])
  const targetSpriteAvailable =
    source.event?.kind !== 'object' ||
    (source.event.graphicsId !== null && sprites.has(source.event.graphicsId))

  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const width = viewport.width * METATILE_PIXELS
    const height = viewport.height * METATILE_PIXELS
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return
    context.imageSmoothingEnabled = false
    context.putImageData(new ImageData(new Uint8ClampedArray(mapPixels), width, height), 0, 0)

    const objects = source.render.events
      .filter((event) => event.kind === 'object')
      .filter((event) => inViewport(event, viewport))
      .sort((left, right) => left.y - right.y || left.x - right.x)
    for (const event of objects) {
      const sprite = event.graphicsId === null ? undefined : sprites.get(event.graphicsId)
      if (!sprite) continue
      const left = (event.x - viewport.x) * METATILE_PIXELS + (METATILE_PIXELS - sprite.width) / 2
      const top = (event.y - viewport.y + 1) * METATILE_PIXELS - sprite.height
      const selected = source.event?.kind === 'object' && source.event.index === event.index
      if (selected) {
        context.fillStyle = 'rgba(101, 216, 154, 0.24)'
        context.beginPath()
        context.ellipse(left + sprite.width / 2, top + sprite.height - 2, 10, 5, 0, 0, Math.PI * 2)
        context.fill()
      }
      context.drawImage(sprite, left, top)
    }

    if (source.event) {
      const left = (source.event.x - viewport.x) * METATILE_PIXELS
      const top = (source.event.y - viewport.y) * METATILE_PIXELS
      context.strokeStyle = '#65d89a'
      context.lineWidth = 1
      context.strokeRect(left + 0.5, top + 0.5, METATILE_PIXELS - 1, METATILE_PIXELS - 1)
      context.fillStyle = '#65d89a'
      context.fillRect(left + 5, top - 4, 6, 4)
    }
  }, [mapPixels, source.event, source.render.events, sprites, viewport])

  return (
    <figure className="event-context-preview">
      <div className="event-context-canvas">
        <canvas aria-label={`Scene around ${source.title}`} ref={canvasRef} />
      </div>
      <figcaption>
        <div>
          <span className="overview-kicker">Scene context</span>
          <strong>{mapLabel(source.map)}</strong>
        </div>
        {source.event ? (
          <span>
            {source.event.kind === 'object' ? 'NPC' : source.event.kind} at {source.event.x},{' '}
            {source.event.y} · elevation {source.event.elevation}
            {!targetSpriteAvailable ? ' · runtime-selected sprite; marked tile shown' : ''}
          </span>
        ) : (
          <span>Map-level script · centered preview</span>
        )}
      </figcaption>
    </figure>
  )
}

function inViewport(
  event: MapEventSummary,
  viewport: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
): boolean {
  return (
    event.x >= viewport.x &&
    event.y >= viewport.y &&
    event.x < viewport.x + viewport.width &&
    event.y < viewport.y + viewport.height
  )
}
