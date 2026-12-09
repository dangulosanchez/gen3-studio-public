import type { RegionMapPayload } from '@gen3/contracts'
import { composeTilemap8bppRgba } from '@gen3/gba-graphics/tiles'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { fromBase64 } from '../map/payload'
import { readRegionMapCached } from '../map/region-cache'

const TILE = 8
/** The GBA screen is 30×20 tiles; the artwork sits inside that window. */
const SCREEN_TILES_WIDE = 30
const SCREEN_TILES_TALL = 20

/**
 * Hoenn, with every fly point on it.
 *
 * A table of fifty rows answers "what does MAPSEC 9 do"; nobody asks that. The
 * question is *where can the player fly, and where does this one go* — which is
 * a picture, and the region map is the picture the game itself uses. Drawn from
 * the same cached read the map locator and the region-map workspace share, so
 * opening this panel costs no extra decompression.
 *
 * Sections the compiled `GetMapsecType` will never offer are drawn dim, the
 * flyable ones bright, and the selected one ringed — which makes the panel's
 * central caveat visible rather than something to read.
 */
export function RegionFlyMap({
  sessionId,
  flyable,
  selected,
  onSelect
}: {
  readonly sessionId: string
  /** MAPSEC ids the game compiles a fly answer for. */
  readonly flyable: ReadonlySet<number>
  readonly selected: number | null
  readonly onSelect: (mapSecId: number) => void
}): React.JSX.Element {
  const [payload, setPayload] = useState<RegionMapPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    let canceled = false
    void readRegionMapCached(sessionId)
      .then((result) => {
        if (!canceled) setPayload(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the region map failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId])

  const artwork = useMemo(() => {
    const graphics = payload?.graphics
    if (!graphics) return null

    const width = graphics.tilemapWidth * TILE
    const height = graphics.tilemapHeight * TILE
    const rgba = composeTilemap8bppRgba(
      fromBase64(graphics.tilesBase64),
      fromBase64(graphics.tilemapBase64),
      graphics.tilemapWidth,
      graphics.tilemapHeight,
      fromBase64(graphics.paletteBase64),
      graphics.paletteBaseIndex
    )
    const surface = document.createElement('canvas')
    surface.width = width
    surface.height = height
    surface
      .getContext('2d')
      ?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
    return surface
  }, [payload])

  /** Where each MAPSEC's cells are, so a marker can be placed on them. */
  const cellsBySection = useMemo(() => {
    const layout = payload?.layout
    const found = new Map<number, { x: number; y: number }[]>()
    if (!layout) return found

    const grid = fromBase64(layout.gridBase64)
    for (let y = 0; y < layout.height; y += 1) {
      for (let x = 0; x < layout.width; x += 1) {
        const id = grid[y * layout.width + x]!
        const list = found.get(id)
        if (list) list.push({ x, y })
        else found.set(id, [{ x, y }])
      }
    }
    return found
  }, [payload])

  useEffect(() => {
    const canvas = canvasRef.current
    const layout = payload?.layout
    if (!canvas) return

    const width = SCREEN_TILES_WIDE * TILE
    const height = SCREEN_TILES_TALL * TILE
    canvas.width = width
    canvas.height = height

    const context = canvas.getContext('2d')
    if (!context) return

    context.imageSmoothingEnabled = false
    context.clearRect(0, 0, width, height)
    if (artwork) context.drawImage(artwork, 0, 0)
    if (!layout) return

    const originX = layout.cursorOffsetX * TILE
    const originY = layout.cursorOffsetY * TILE

    for (const [id, cells] of cellsBySection) {
      if (!flyable.has(id)) continue
      context.fillStyle = id === selected ? 'rgba(94, 214, 160, 0.55)' : 'rgba(74, 184, 224, 0.30)'
      for (const { x, y } of cells) {
        context.fillRect(originX + x * TILE, originY + y * TILE, TILE, TILE)
      }
    }

    const chosen = selected === null ? undefined : cellsBySection.get(selected)
    if (!chosen || chosen.length === 0) return

    // A ring around the whole section, not per cell: at this size cell borders
    // are noise, and the section is what was selected.
    const left = Math.min(...chosen.map((cell) => cell.x))
    const right = Math.max(...chosen.map((cell) => cell.x))
    const top = Math.min(...chosen.map((cell) => cell.y))
    const bottom = Math.max(...chosen.map((cell) => cell.y))

    context.strokeStyle = '#ffffff'
    context.lineWidth = 1
    context.strokeRect(
      originX + left * TILE - 0.5,
      originY + top * TILE - 0.5,
      (right - left + 1) * TILE + 1,
      (bottom - top + 1) * TILE + 1
    )
  }, [artwork, cellsBySection, flyable, payload, selected])

  /** Turns a click into the MAPSEC under it, so the map is the list's index. */
  const pick = (event: React.MouseEvent<HTMLCanvasElement>): void => {
    const layout = payload?.layout
    const canvas = canvasRef.current
    if (!layout || !canvas) return

    const bounds = canvas.getBoundingClientRect()
    const scale = canvas.width / bounds.width
    const x = Math.floor(((event.clientX - bounds.left) * scale) / TILE) - layout.cursorOffsetX
    const y = Math.floor(((event.clientY - bounds.top) * scale) / TILE) - layout.cursorOffsetY
    if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return

    const id = fromBase64(layout.gridBase64)[y * layout.width + x]
    if (id !== undefined && flyable.has(id)) onSelect(id)
  }

  if (error !== null) return <p className="error-card error-card--compact">{error}</p>
  if (payload === null) return <p className="crud-command-note">Reading the region map…</p>
  if (payload.status !== 'ready') {
    return <p className="crud-command-note">{payload.reason}</p>
  }

  return (
    <div className="fly-map">
      <canvas className="fly-map__canvas" onClick={pick} ref={canvasRef} />
      <p className="fly-map__legend">
        <span className="fly-map__swatch fly-map__swatch--flyable" /> Can be flown to
        <span className="fly-map__swatch fly-map__swatch--selected" /> Selected
        <span className="fly-map__hint">Click a marked place to jump to its row.</span>
      </p>
    </div>
  )
}
