import { bgr555ToCss } from '@gen3/gba-graphics/color'
import React, { useEffect, useRef } from 'react'

/**
 * A grid of palette-indexed pixels, drawn and painted.
 *
 * Deliberately generic: it takes indices and a palette, not a tile or a ROM, so
 * the same component serves a map tileset's 8×8 tile and — later — a sprite
 * frame of any size. It never converts a colour itself beyond looking it up,
 * which keeps the indices authoritative.
 *
 * Painting reports the pixel that was hit and nothing more; what to write there
 * is the caller's decision.
 */
export function PixelGrid({
  pixels,
  width,
  height,
  palette,
  scale = 24,
  onPaint,
  paintOnDrag = true,
  onPaintStart,
  onPaintEnd,
  onSample,
  overlay,
  comparison,
  ghost,
  highlightIndex,
  showGrid = true
}: {
  readonly pixels: readonly number[]
  readonly width: number
  readonly height: number
  /** BGR555 colours, indexed by the pixel values. */
  readonly palette: readonly number[]
  readonly scale?: number
  readonly onPaint?: (pixel: number) => void
  readonly paintOnDrag?: boolean
  readonly onPaintStart?: () => void
  readonly onPaintEnd?: () => void
  /** Right-click samples a pixel without changing it. */
  readonly onSample?: (pixel: number) => void
  /** Optional mask ownership overlay. Explicit transparency is distinct from no ownership. */
  readonly overlay?: {
    readonly owned: ArrayLike<number>
    readonly explicitTransparency: ArrayLike<number>
  }
  /** Zero means identical; non-zero values are rendered as a comparison tint. */
  readonly comparison?: ArrayLike<number>
  /**
   * An onion-skin reference: same-size indices, drawn faintly where this
   * grid is transparent so a neighbouring animation frame's silhouette shows
   * through without obscuring anything actually painted.
   */
  readonly ghost?: ArrayLike<number>
  /** Dims every other index and outlines this one without changing the pixels. */
  readonly highlightIndex?: number | null
  readonly showGrid?: boolean
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const paintingRef = useRef(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return

    canvas.width = width * scale
    canvas.height = height * scale
    context.imageSmoothingEnabled = false

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = pixels[y * width + x] ?? 0
        // Index 0 is the transparent one, so it reads as a checker rather than
        // as whatever colour happens to sit in that palette slot.
        if (index === 0) {
          context.fillStyle = (x + y) % 2 === 0 ? '#2c313f' : '#383e4e'
          context.fillRect(x * scale, y * scale, scale, scale)
          continue
        }
        context.fillStyle = bgr555ToCss(palette[index] ?? 0)
        context.fillRect(x * scale, y * scale, scale, scale)
      }
    }

    if (ghost) {
      // Only into transparent cells: painted pixels stay exactly as chosen,
      // and the ghost reads as what is behind the drawing, not on top of it.
      context.globalAlpha = 0.35
      for (let offset = 0; offset < width * height; offset += 1) {
        if ((pixels[offset] ?? 0) !== 0) continue
        const index = ghost[offset] ?? 0
        if (index === 0) continue
        const x = offset % width
        const y = Math.floor(offset / width)
        context.fillStyle = bgr555ToCss(palette[index] ?? 0)
        context.fillRect(x * scale, y * scale, scale, scale)
      }
      context.globalAlpha = 1
    }

    if (highlightIndex !== undefined && highlightIndex !== null) {
      for (let offset = 0; offset < width * height; offset += 1) {
        const x = offset % width
        const y = Math.floor(offset / width)
        if ((pixels[offset] ?? 0) === highlightIndex) {
          context.fillStyle = 'rgba(76, 220, 184, 0.18)'
          context.fillRect(x * scale, y * scale, scale, scale)
          context.strokeStyle = 'rgba(112, 255, 218, 0.95)'
          context.lineWidth = Math.max(1, Math.floor(scale / 8))
          context.strokeRect(x * scale + 1, y * scale + 1, scale - 2, scale - 2)
        } else {
          context.fillStyle = 'rgba(7, 9, 14, 0.68)'
          context.fillRect(x * scale, y * scale, scale, scale)
        }
      }
    }

    if (comparison || overlay) {
      for (let offset = 0; offset < width * height; offset += 1) {
        const x = offset % width
        const y = Math.floor(offset / width)
        const compareKind = comparison?.[offset] ?? 0
        if (compareKind !== 0) {
          context.fillStyle =
            compareKind === 1
              ? 'rgba(235, 92, 113, 0.28)'
              : compareKind === 2
                ? 'rgba(105, 208, 155, 0.25)'
                : 'rgba(227, 180, 90, 0.3)'
          context.fillRect(x * scale, y * scale, scale, scale)
        }
        if ((overlay?.owned[offset] ?? 0) === 0) continue
        context.strokeStyle =
          (overlay?.explicitTransparency[offset] ?? 0) === 1
            ? 'rgba(235, 92, 113, 0.95)'
            : 'rgba(105, 208, 155, 0.78)'
        context.lineWidth = Math.max(1, Math.floor(scale / 8))
        context.strokeRect(x * scale + 1, y * scale + 1, scale - 2, scale - 2)
        if ((overlay?.explicitTransparency[offset] ?? 0) === 1) {
          context.beginPath()
          context.moveTo(x * scale + 2, y * scale + 2)
          context.lineTo((x + 1) * scale - 2, (y + 1) * scale - 2)
          context.moveTo((x + 1) * scale - 2, y * scale + 2)
          context.lineTo(x * scale + 2, (y + 1) * scale - 2)
          context.stroke()
        }
      }
    }

    if (!showGrid) return
    context.strokeStyle = 'rgba(255, 255, 255, 0.18)'
    context.lineWidth = 1
    context.beginPath()
    for (let x = 1; x < width; x += 1) {
      context.moveTo(x * scale + 0.5, 0)
      context.lineTo(x * scale + 0.5, height * scale)
    }
    for (let y = 1; y < height; y += 1) {
      context.moveTo(0, y * scale + 0.5)
      context.lineTo(width * scale, y * scale + 0.5)
    }
    context.stroke()
  }, [comparison, ghost, height, highlightIndex, overlay, palette, pixels, scale, showGrid, width])

  const pixelAt = (event: React.MouseEvent<HTMLCanvasElement>): number | null => {
    const canvas = canvasRef.current
    if (!canvas) return null

    const bounds = canvas.getBoundingClientRect()
    const x = Math.floor(((event.clientX - bounds.left) / bounds.width) * width)
    const y = Math.floor(((event.clientY - bounds.top) / bounds.height) * height)
    if (x < 0 || y < 0 || x >= width || y >= height) return null

    return y * width + x
  }

  const paintAt = (event: React.MouseEvent<HTMLCanvasElement>): void => {
    if (!onPaint) return
    const pixel = pixelAt(event)
    if (pixel === null) return

    onPaint(pixel)
  }

  return (
    <canvas
      className={onPaint ? 'pixel-grid pixel-grid--editable' : 'pixel-grid'}
      onMouseDown={(event) => {
        if (event.button !== 0) return
        paintingRef.current = true
        onPaintStart?.()
        paintAt(event)
      }}
      onMouseMove={(event) => {
        // Buttons is a bitmask; 1 is the primary button still held.
        if (paintOnDrag && paintingRef.current && event.buttons & 1) paintAt(event)
      }}
      onMouseUp={() => {
        if (!paintingRef.current) return
        paintingRef.current = false
        onPaintEnd?.()
      }}
      onMouseLeave={(event) => {
        if (!paintingRef.current || !(event.buttons & 1)) return
        paintingRef.current = false
        onPaintEnd?.()
      }}
      onContextMenu={(event) => {
        if (!onSample) return
        event.preventDefault()
        const pixel = pixelAt(event)
        if (pixel !== null) onSample(pixel)
      }}
      ref={canvasRef}
    />
  )
}
