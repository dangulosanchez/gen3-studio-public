import type { ChangeSetPreview, MapRender } from '@gen3/contracts'
import { composeMetatileRgba, METATILE_PIXELS } from '@gen3/rom-maps'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { capacitiesOf, createMetatileReader, fromBase64, tilesetPairOf } from './payload'

/** How many times the border repeats in the preview, per axis. */
const REPEATS = 3

/**
 * The block drawn beyond a map's edges.
 *
 * A map is a finite grid, but the screen is not: everywhere the player can see
 * past the edge — and every edge without a connection — repeats this small
 * grid. It is the same 16-bit cells as the map itself, at a different pointer,
 * so painting it is the same in-place write.
 *
 * Nothing in the editor showed it before, which meant a newly built map had
 * whatever border it inherited and no way to change it.
 */
export function BorderEditor({
  render,
  sessionId,
  mapRef,
  selectedMetatile,
  sharedByMapCount,
  onSaved
}: {
  readonly render: MapRender
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly selectedMetatile: number
  readonly sharedByMapCount: number
  readonly onSaved: () => void
}): React.JSX.Element {
  const { width, height } = render.border
  const stored = useMemo(
    () => new Uint16Array(fromBase64(render.border.cellsBase64).buffer),
    [render.border.cellsBase64]
  )

  const [draft, setDraft] = useState<Uint16Array | null>(null)
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [acceptShared, setAcceptShared] = useState(false)

  // A new render means the ROM moved underneath, so an unapplied draft is stale.
  const [seen, setSeen] = useState(render)
  if (seen !== render) {
    setSeen(render)
    setDraft(null)
    setStaged(null)
  }

  const cells = draft ?? stored
  const shared = sharedByMapCount > 1
  const changed = draft !== null && stored.some((cell, index) => cell !== draft[index])

  const paint = (x: number, y: number): void => {
    setStaged(null)
    const next = Uint16Array.from(cells)
    const index = y * width + x
    // Only the metatile changes; the border carries collision and elevation
    // like any other cell and painting art must not disturb them.
    next[index] = (next[index] & ~0x03ff) | (selectedMetatile & 0x03ff)
    setDraft(next)
  }

  const stage = async (): Promise<void> => {
    if (!draft) return
    setBusy(true)
    setError(null)
    try {
      const edits: { x: number; y: number; metatileId: number }[] = []
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const index = y * width + x
          if (draft[index] === stored[index]) continue
          edits.push({ x, y, metatileId: draft[index] & 0x03ff })
        }
      }

      setStaged(
        await requireStudioApi().previewMapPaint({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          target: 'border',
          acceptSharedLayout: acceptShared,
          edits
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the border changes failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!staged) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      setStaged(null)
      setDraft(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the border failed.')
    } finally {
      setBusy(false)
    }
  }

  if (width < 1 || height < 1) {
    return <p className="crud-command-note">This map has no readable border block.</p>
  }

  return (
    <div className="border-editor">
      <span className="eyebrow">
        Border · {width} × {height}
      </span>

      <div className="border-panes">
        <BorderCanvas cells={cells} height={height} onPaint={paint} render={render} width={width} />
        <BorderRepeat cells={cells} height={height} render={render} width={width} />
      </div>

      <p className="crud-command-note border-editor-hint">
        Click a cell to paint the selected block.
      </p>

      {shared && !staged ? (
        <label className="map-toggle">
          <input
            checked={acceptShared}
            onChange={(event) => setAcceptShared(event.target.checked)}
            type="checkbox"
          />
          This layout is used by {sharedByMapCount} maps — change all of them
        </label>
      ) : null}

      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="event-editor-actions">
        <span className="overview-datum">
          {staged
            ? `${staged.changedByteCount} ${staged.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
            : ''}
        </span>
        {staged ? (
          <button
            className="button button--primary"
            disabled={busy}
            onClick={() => void apply()}
            type="button"
          >
            Apply
          </button>
        ) : (
          <button
            className="button button--primary"
            disabled={busy || !changed || (shared && !acceptShared)}
            onClick={() => void stage()}
            type="button"
          >
            Prepare
          </button>
        )}
        {draft ? (
          <button
            className="button button--quiet"
            disabled={busy}
            onClick={() => {
              setDraft(null)
              setStaged(null)
            }}
            type="button"
          >
            Discard
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** The border block itself, one cell per click target. */
function BorderCanvas({
  render,
  cells,
  width,
  height,
  onPaint
}: {
  readonly render: MapRender
  readonly cells: Uint16Array
  readonly width: number
  readonly height: number
  readonly onPaint: (x: number, y: number) => void
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  // Two rather than three: a 32-px cell is still a comfortable click target,
  // and the third multiple was costing the palette above it a row and a half.
  const scale = 2

  useEffect(() => {
    draw(canvasRef.current, render, cells, width, height, 1)
  }, [render, cells, width, height])

  return (
    <canvas
      className="border-canvas"
      onClick={(event) => {
        const canvas = canvasRef.current
        if (!canvas) return
        const bounds = canvas.getBoundingClientRect()
        const x = Math.floor(((event.clientX - bounds.left) / bounds.width) * width)
        const y = Math.floor(((event.clientY - bounds.top) / bounds.height) * height)
        if (x >= 0 && y >= 0 && x < width && y < height) onPaint(x, y)
      }}
      ref={canvasRef}
      style={{
        width: width * METATILE_PIXELS * scale,
        height: height * METATILE_PIXELS * scale
      }}
    />
  )
}

/** The same block tiled, which is how the player actually sees it. */
function BorderRepeat({
  render,
  cells,
  width,
  height
}: {
  readonly render: MapRender
  readonly cells: Uint16Array
  readonly width: number
  readonly height: number
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    draw(canvasRef.current, render, cells, width, height, REPEATS)
  }, [render, cells, width, height])

  return (
    <div className="border-repeat">
      <canvas
        className="border-canvas"
        ref={canvasRef}
        style={{
          width: width * REPEATS * METATILE_PIXELS,
          height: height * REPEATS * METATILE_PIXELS
        }}
      />
      <span className="overview-datum">repeated</span>
    </div>
  )
}

/** Composes the border block `repeats` times on each axis. */
function draw(
  canvas: HTMLCanvasElement | null,
  render: MapRender,
  cells: Uint16Array,
  width: number,
  height: number,
  repeats: number
): void {
  if (!canvas) return
  const context = canvas.getContext('2d')
  if (!context) return

  const pixelWidth = width * repeats * METATILE_PIXELS
  const pixelHeight = height * repeats * METATILE_PIXELS
  canvas.width = pixelWidth
  canvas.height = pixelHeight

  const pair = tilesetPairOf(render)
  const capacities = capacitiesOf(render)
  const metatileFor = createMetatileReader(render)

  const rgba = new Uint8ClampedArray(pixelWidth * pixelHeight * 4)
  const buffer = new Uint8Array(rgba.buffer)

  for (let y = 0; y < height * repeats; y += 1) {
    for (let x = 0; x < width * repeats; x += 1) {
      const cell = cells[(y % height) * width + (x % width)] ?? 0
      const metatile = metatileFor(cell & 0x03ff)
      if (!metatile) continue
      composeMetatileRgba(
        metatile,
        pair,
        capacities,
        buffer,
        x * METATILE_PIXELS,
        y * METATILE_PIXELS,
        pixelWidth
      )
    }
  }

  context.putImageData(new ImageData(rgba, pixelWidth, pixelHeight), 0, 0)
}
