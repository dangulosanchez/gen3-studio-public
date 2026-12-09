import type { MapThumbnail } from '@gen3/contracts'
import React, { useEffect, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/** Metatiles are 16×16 pixels at full resolution. */
const METATILE = 16

/**
 * The largest render the map thumbnail contract accepts.
 *
 * Anything above this is refused, so a big map comes back scaled and a tile is
 * no longer sixteen pixels. That is why this component is told the map's true
 * size in tiles: the scale is derived, never assumed.
 */
const MAX_RENDER = 512

/**
 * Where the player actually lands, drawn rather than numbered.
 *
 * A heal location is a map and a tile on it, and "(4, 2)" is not an answer to
 * "where does flying here put me". This renders the arrival map at a readable
 * size and puts a marker on the tile, which is the only form of that answer
 * anybody can check at a glance.
 *
 * The marker is also the control. Clicking a tile stages a heal-location move
 * through the operation that already exists for it, so the two halves of a fly
 * point — which section sends you, and where you land — can both be set from
 * the picture instead of from two panels and a coordinate pair.
 */
export function ArrivalMap({
  sessionId,
  group,
  number,
  x,
  y,
  tilesWide,
  tilesTall,
  version,
  onPick
}: {
  readonly sessionId: string
  readonly group: number
  readonly number: number
  /** The map's true size in metatiles, which sets the render's scale. */
  readonly tilesWide: number
  readonly tilesTall: number
  /** Null when the row warps to the map itself rather than to a heal location. */
  readonly x: number | null
  readonly y: number | null
  readonly version: number
  /** Null disables picking, for a row whose arrival is not a heal location. */
  readonly onPick: ((x: number, y: number) => void) | null
}): React.JSX.Element {
  const [thumbnailState, setThumbnail] = useState<{
    readonly key: string
    readonly value: MapThumbnail
  } | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null)

  const key = `${group}.${number}:${version}`
  const thumbnail = thumbnailState?.key === key ? thumbnailState.value : null

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readMapThumbnail(sessionId, group, number, MAX_RENDER)
      .then((result) => {
        if (!canceled) setThumbnail({ key, value: result })
      })
      .catch(() => undefined)
    return () => {
      canceled = true
    }
  }, [group, key, number, sessionId])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || thumbnail?.status !== 'ready') return

    const image = new Image()
    image.onload = () => {
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')
      if (!context) return

      // How many rendered pixels one metatile actually occupies. A map wider
      // than 32 tiles came back scaled down, and assuming sixteen here is what
      // would put the marker in the wrong place on exactly the big maps where
      // finding it matters most.
      const tile = tilesWide > 0 ? image.width / tilesWide : METATILE

      context.imageSmoothingEnabled = false
      context.drawImage(image, 0, 0)

      const mark = (tileX: number, tileY: number, colour: string, width: number): void => {
        context.strokeStyle = colour
        context.lineWidth = width
        context.strokeRect(
          tileX * tile + width / 2,
          tileY * tile + width / 2,
          tile - width,
          tile - width
        )
      }

      if (hover) mark(hover.x, hover.y, 'rgba(255, 255, 255, 0.55)', 2)

      if (x !== null && y !== null) {
        // Two rings, dark under light, so the marker survives both a grass map
        // and a cave floor without picking a colour that loses on one of them.
        mark(x, y, 'rgba(0, 0, 0, 0.85)', 4)
        mark(x, y, '#5ed6a0', 2)

        // Crosshair lines to the edges, because a 16px ring on a 60-tile map is
        // findable only if something points at it.
        context.strokeStyle = 'rgba(94, 214, 160, 0.35)'
        context.lineWidth = 1
        context.beginPath()
        context.moveTo(x * tile + tile / 2, 0)
        context.lineTo(x * tile + tile / 2, canvas.height)
        context.moveTo(0, y * tile + tile / 2)
        context.lineTo(canvas.width, y * tile + tile / 2)
        context.stroke()
      }
    }
    image.src = thumbnail.imageUrl
  }, [hover, thumbnail, tilesWide, x, y])

  /**
   * Bring the arrival tile into view.
   *
   * A route is far taller than the frame, so on most maps the marker starts
   * off-screen — and a marker you have to go looking for is not much better
   * than the two numbers it replaced. Deliberately not tied to `hover`: only a
   * change of *which tile* scrolls, or the frame would chase the cursor.
   */
  useEffect(() => {
    const frame = frameRef.current
    const canvas = canvasRef.current
    if (!frame || !canvas || canvas.width === 0 || tilesWide <= 0) return
    if (x === null || y === null) return

    // `zoom` scales the canvas box, so measure it rather than compute it.
    const rendered = canvas.getBoundingClientRect()
    const tileWide = rendered.width / tilesWide
    const tileTall = tilesTall > 0 ? rendered.height / tilesTall : tileWide

    frame.scrollTo({
      left: Math.max(0, (x + 0.5) * tileWide - frame.clientWidth / 2),
      top: Math.max(0, (y + 0.5) * tileTall - frame.clientHeight / 2),
      behavior: 'auto'
    })
  }, [thumbnail, tilesTall, tilesWide, x, y])

  const tileAt = (event: React.MouseEvent<HTMLCanvasElement>): { x: number; y: number } | null => {
    const canvas = canvasRef.current
    if (!canvas || canvas.width === 0 || tilesWide <= 0) return null
    const bounds = canvas.getBoundingClientRect()
    const scale = canvas.width / bounds.width
    const tile = canvas.width / tilesWide
    const tileX = Math.floor(((event.clientX - bounds.left) * scale) / tile)
    const tileY = Math.floor(((event.clientY - bounds.top) * scale) / tile)
    if (tileX < 0 || tileY < 0 || tileX >= tilesWide || tileY >= tilesTall) return null
    return { x: tileX, y: tileY }
  }

  if (thumbnail !== null && thumbnail.status !== 'ready') {
    return <p className="crud-command-note">{thumbnail.reason || 'This map has no preview.'}</p>
  }

  return (
    <div className="arrival-map">
      <div className="arrival-map__frame" ref={frameRef}>
        <canvas
          className={
            onPick ? 'arrival-map__canvas arrival-map__canvas--pickable' : 'arrival-map__canvas'
          }
          onClick={(event) => {
            const tile = onPick ? tileAt(event) : null
            if (tile) onPick?.(tile.x, tile.y)
          }}
          onMouseLeave={() => setHover(null)}
          onMouseMove={(event) => setHover(tileAt(event))}
          ref={canvasRef}
        />
      </div>
      <p className="arrival-map__readout">
        {x !== null && y !== null ? (
          <>
            <span className="fly-row__label">Arrives at tile</span>
            <code>
              {x}, {y}
            </code>
          </>
        ) : (
          <span className="fly-row__label">
            No heal location — the game warps to this map’s own first warp.
          </span>
        )}
        {hover && (
          <span className="arrival-map__hover">
            cursor{' '}
            <code>
              {hover.x}, {hover.y}
            </code>
          </span>
        )}
        {onPick && <span className="arrival-map__hint">Click a tile to move the arrival.</span>}
      </p>
    </div>
  )
}
