import type { MapRender, TilesetEditResult, TilesetPayload } from '@gen3/contracts'
import { bgr555ToCss } from '@gen3/gba-graphics/color'
import { PALETTE_COLORS, tilePixels, TILE_PIXEL_COUNT } from '@gen3/rom-maps'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { PixelGrid } from '../graphics/PixelGrid'
import { fromBase64 } from './payload'
import {
  fitImageTileToPalette,
  flipTile,
  floodFillTile,
  TILE_IMAGE_SIDE,
  type TileImageConversion
} from './tile-image-import'

const TILE_SIDE = 8
type DrawingTool = 'pencil' | 'fill'

interface SourceSheet {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly rgba: Uint8Array
}

/**
 * Drawing on one 8×8 tile.
 *
 * A tile is 64 palette indices, and this edits them as indices rather than as
 * colours: which palette a tile is drawn in belongs to the metatile entry that
 * references it, so the same tile legitimately appears in several colourways.
 * Painting an index keeps all of them consistent.
 *
 * Compressed tilesets are editable too: the whole stream is re-encoded and
 * written back only if it still fits where the original sat. Every one of
 * Emerald's 65 compressed tilesets does, but the check is real rather than
 * assumed, and a refusal names the byte shortfall.
 */
export function TilePixelEditor({
  render,
  tileId,
  paletteBank,
  sessionId,
  mapRef,
  tileIsSpare,
  onSaved
}: {
  readonly render: MapRender
  readonly tileId: number
  readonly paletteBank: number
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly tileIsSpare: boolean | null
  readonly onSaved: () => void
}): React.JSX.Element {
  const isPrimary = tileId < render.tilesInPrimary
  const which: 'primary' | 'secondary' = isPrimary ? 'primary' : 'secondary'
  const bank: TilesetPayload | null = isPrimary ? render.primary : render.secondary
  const local = isPrimary ? tileId : tileId - render.tilesInPrimary

  const stored = useMemo(() => {
    if (!bank) return new Array<number>(TILE_PIXEL_COUNT).fill(0)
    return tilePixels(fromBase64(bank.tilesBase64), local)
  }, [bank, local])

  /** The colours this tile is being *shown* in, which the entry decides. */
  const palette = useMemo(() => {
    const source = paletteBank < render.palettesInPrimary ? render.primary : render.secondary
    const bytes = source ? fromBase64(source.palettesBase64) : new Uint8Array(0)
    const start = paletteBank * PALETTE_COLORS * 2

    return Array.from({ length: PALETTE_COLORS }, (_, index) => {
      const at = start + index * 2
      return at + 1 < bytes.length ? bytes[at] | (bytes[at + 1] << 8) : 0
    })
  }, [render, paletteBank])

  const [draft, setDraft] = useState<number[] | null>(null)
  const [index, setIndex] = useState(1)
  const [tool, setTool] = useState<DrawingTool>('pencil')
  const [zoom, setZoom] = useState(32)
  const [showGrid, setShowGrid] = useState(true)
  const [undo, setUndo] = useState<readonly number[][]>([])
  const [source, setSource] = useState<SourceSheet | null>(null)
  const [sourceCell, setSourceCell] = useState<{ x: number; y: number } | null>(null)
  const [conversion, setConversion] = useState<TileImageConversion | null>(null)
  const [result, setResult] = useState<TilesetEditResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [acceptShared, setAcceptShared] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const strokeStartRef = useRef<number[] | null>(null)

  // A new render means the ROM moved underneath; the draft is stale.
  const [seen, setSeen] = useState(render)
  if (seen !== render) {
    setSeen(render)
    setDraft(null)
    setResult(null)
    setUndo([])
  }

  const pixels = draft ?? stored
  const unavailable = bank === null
  const shared = (bank?.sharedByMapCount ?? 0) > 1
  const changed = draft !== null && stored.some((value, at) => value !== draft[at])

  const paint = (pixel: number): void => {
    setResult(null)
    setDraft((current) => {
      const next = [...(current ?? stored)]
      if (tool === 'fill') return floodFillTile(next, pixel, index)
      if (next[pixel] === index) return current ?? next
      next[pixel] = index
      return next
    })
  }

  const replacePixels = (next: readonly number[]): void => {
    setUndo((current) => [...current.slice(-19), [...pixels]])
    setDraft([...next])
    setResult(null)
  }

  const loadSource = async (file: File): Promise<void> => {
    setError(null)
    try {
      const bitmap = await createImageBitmap(file)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not read the image')
      context.drawImage(bitmap, 0, 0)
      bitmap.close()
      if (canvas.width < TILE_IMAGE_SIDE || canvas.height < TILE_IMAGE_SIDE) {
        throw new Error('The source image must contain at least one 8×8 tile.')
      }
      const rgba = new Uint8Array(context.getImageData(0, 0, canvas.width, canvas.height).data)
      const sheet = { name: file.name, width: canvas.width, height: canvas.height, rgba }
      setSource(sheet)
      setSourceCell(null)
      setConversion(null)
      if (canvas.width === TILE_IMAGE_SIDE && canvas.height === TILE_IMAGE_SIDE) {
        chooseSourceTile(sheet, 0, 0)
      }
    } catch (cause) {
      setSource(null)
      setSourceCell(null)
      setConversion(null)
      setError(cause instanceof Error ? cause.message : 'That image could not be read.')
    }
  }

  const chooseSourceTile = (sheet: SourceSheet, x: number, y: number): void => {
    try {
      const converted = fitImageTileToPalette(sheet.rgba, sheet.width, sheet.height, x, y, palette)
      replacePixels(converted.pixels)
      setSourceCell({ x, y })
      setConversion(converted)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That tile could not be converted.')
    }
  }

  useEffect(() => {
    const canvas = sourceCanvasRef.current
    if (!canvas || !source) return
    const context = canvas.getContext('2d')
    if (!context) return
    canvas.width = source.width
    canvas.height = source.height
    context.putImageData(
      new ImageData(new Uint8ClampedArray(source.rgba), source.width, source.height),
      0,
      0
    )
    context.strokeStyle = 'rgba(255, 255, 255, 0.34)'
    context.lineWidth = 1
    context.beginPath()
    for (let x = TILE_IMAGE_SIDE; x < source.width; x += TILE_IMAGE_SIDE) {
      context.moveTo(x + 0.5, 0)
      context.lineTo(x + 0.5, source.height)
    }
    for (let y = TILE_IMAGE_SIDE; y < source.height; y += TILE_IMAGE_SIDE) {
      context.moveTo(0, y + 0.5)
      context.lineTo(source.width, y + 0.5)
    }
    context.stroke()
    if (sourceCell) {
      context.strokeStyle = '#4cdcb8'
      context.lineWidth = 2
      context.strokeRect(
        sourceCell.x * TILE_IMAGE_SIDE + 1,
        sourceCell.y * TILE_IMAGE_SIDE + 1,
        TILE_IMAGE_SIDE - 2,
        TILE_IMAGE_SIDE - 2
      )
    }
  }, [source, sourceCell])

  const stage = async (): Promise<void> => {
    if (!draft) return
    setBusy(true)
    setError(null)
    try {
      setResult(
        await requireStudioApi().previewTilesetEdit({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          tileset: which,
          acceptShared,
          edit: { target: 'tile', tileId, pixels: draft }
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the tile change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!result?.preview) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, result.preview.id)
      setResult(null)
      setDraft(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the tile failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="tile-pixel-editor">
      <div className="tile-pixel-head">
        <strong>
          Tile 0x{tileId.toString(16).toUpperCase().padStart(3, '0')}{' '}
          {tileIsSpare === true ? <span className="tile-spare-badge">Proven unused</span> : null}
        </strong>
        <span className="overview-datum">
          {which} · local {local} · shown in bank {paletteBank}
        </span>
      </div>

      {tileIsSpare === false ? (
        <p className="map-note">
          This tile is referenced by at least one metatile. Replacing it can change existing map
          art; choose a green slot unless that is intentional.
        </p>
      ) : null}

      <section className="tile-source-import">
        <input
          accept="image/*"
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void loadSource(file)
            event.currentTarget.value = ''
          }}
          ref={fileRef}
          type="file"
        />
        <div className="tile-source-head">
          <div>
            <span className="eyebrow">Copy from artwork</span>
            <p className="crud-command-note">
              Load your image, then click the 8×8 cell to put in this slot. It is fitted to palette
              bank {paletteBank}; the palette itself is not changed.
            </p>
          </div>
          <button
            className="button button--quiet"
            onClick={() => fileRef.current?.click()}
            type="button"
          >
            {source ? 'Choose another image…' : 'Choose image…'}
          </button>
        </div>

        {source ? (
          <>
            <div className="tile-source-meta">
              <span>{source.name}</span>
              <span className="overview-datum">
                {source.width}×{source.height} · {Math.floor(source.width / TILE_IMAGE_SIDE)}×
                {Math.floor(source.height / TILE_IMAGE_SIDE)} complete tiles
              </span>
            </div>
            <div className="tile-source-scroll">
              <canvas
                aria-label={`Tiles in ${source.name}`}
                className="tile-source-canvas"
                onClick={(event) => {
                  const canvas = sourceCanvasRef.current
                  if (!canvas) return
                  const bounds = canvas.getBoundingClientRect()
                  const x = Math.floor(
                    (((event.clientX - bounds.left) / bounds.width) * source.width) /
                      TILE_IMAGE_SIDE
                  )
                  const y = Math.floor(
                    (((event.clientY - bounds.top) / bounds.height) * source.height) /
                      TILE_IMAGE_SIDE
                  )
                  if (
                    (x + 1) * TILE_IMAGE_SIDE <= source.width &&
                    (y + 1) * TILE_IMAGE_SIDE <= source.height
                  ) {
                    chooseSourceTile(source, x, y)
                  }
                }}
                ref={sourceCanvasRef}
                style={{ width: source.width * 3 }}
              />
            </div>
            {conversion && sourceCell ? (
              <p className={conversion.remappedOpaquePixels > 0 ? 'map-note' : 'tile-fit-ok'}>
                Cell ({sourceCell.x}, {sourceCell.y}) · {conversion.exactOpaquePixels} exact ·{' '}
                {conversion.remappedOpaquePixels} fitted to the nearest palette colour
                {conversion.remappedOpaquePixels > 0
                  ? ` · worst channel shift ${conversion.worstChannelShift}`
                  : ''}
              </p>
            ) : null}
          </>
        ) : null}
      </section>

      <div className="tile-drawing-toolbar" aria-label="Tile drawing tools">
        <div className="map-view-tabs" role="group" aria-label="Drawing tool">
          <button
            aria-pressed={tool === 'pencil'}
            className={tool === 'pencil' ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
            onClick={() => setTool('pencil')}
            type="button"
          >
            Pencil
          </button>
          <button
            aria-pressed={tool === 'fill'}
            className={tool === 'fill' ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
            onClick={() => setTool('fill')}
            type="button"
          >
            Fill
          </button>
        </div>
        <div className="tile-drawing-actions">
          <button
            className="button button--quiet"
            disabled={undo.length === 0}
            onClick={() => {
              const previous = undo.at(-1)
              if (!previous) return
              setDraft([...previous])
              setUndo((current) => current.slice(0, -1))
              setResult(null)
            }}
            type="button"
          >
            Undo
          </button>
          <button
            className="button button--quiet"
            onClick={() => replacePixels(flipTile(pixels, 'horizontal'))}
            title="Flip the tile's pixels horizontally"
            type="button"
          >
            Flip H
          </button>
          <button
            className="button button--quiet"
            onClick={() => replacePixels(flipTile(pixels, 'vertical'))}
            title="Flip the tile's pixels vertically"
            type="button"
          >
            Flip V
          </button>
        </div>
      </div>

      <PixelGrid
        height={TILE_SIDE}
        onPaint={unavailable ? undefined : paint}
        onPaintEnd={() => {
          const before = strokeStartRef.current
          strokeStartRef.current = null
          if (!before || !before.some((value, at) => value !== pixels[at])) return
          setUndo((current) => [...current.slice(-19), before])
        }}
        onPaintStart={() => {
          strokeStartRef.current = [...pixels]
        }}
        onSample={(pixel) => setIndex(pixels[pixel] ?? 0)}
        paintOnDrag={tool === 'pencil'}
        palette={palette}
        pixels={pixels}
        scale={zoom}
        showGrid={showGrid}
        width={TILE_SIDE}
      />

      <div className="tile-view-controls">
        <label className="map-toggle">
          Zoom
          <select onChange={(event) => setZoom(Number(event.target.value))} value={zoom}>
            <option value={24}>3×</option>
            <option value={32}>4×</option>
            <option value={40}>5×</option>
          </select>
        </label>
        <label className="map-toggle">
          <input
            checked={showGrid}
            onChange={(event) => setShowGrid(event.target.checked)}
            type="checkbox"
          />
          Grid
        </label>
        <span className="overview-datum">Right-click a pixel to sample it</span>
      </div>

      <div className="index-picker">
        <span className="eyebrow">Palette index</span>
        <div className="tile-index-grid">
          {palette.map((color, value) => (
            <button
              aria-pressed={index === value}
              className={index === value ? 'tile-index tile-index--selected' : 'tile-index'}
              disabled={unavailable}
              key={value}
              onClick={() => setIndex(value)}
              title={value === 0 ? 'Index 0 · transparent on an overlay' : `Index ${value}`}
              type="button"
            >
              <i
                style={{
                  background:
                    value === 0
                      ? 'repeating-linear-gradient(45deg, #2c313f 0 4px, #383e4e 4px 8px)'
                      : bgr555ToCss(color)
                }}
              />
              <span>{value.toString(16).toUpperCase()}</span>
            </button>
          ))}
        </div>
      </div>

      <p className="crud-command-note">
        Pixels are palette indices, not colours. The same tile can appear in several banks, and
        painting an index keeps every one of them consistent.
        {bank?.isCompressed
          ? ' These graphics are compressed, so the whole stream is re-encoded; the edit is refused if the result no longer fits where the original sat.'
          : ''}
      </p>

      {shared && !result && !unavailable ? (
        <label className="map-toggle">
          <input
            checked={acceptShared}
            onChange={(event) => setAcceptShared(event.target.checked)}
            type="checkbox"
          />
          {bank?.sharedByMapCount} maps load this tileset — change all of them
        </label>
      ) : null}

      {error ? <span className="map-head-problem">{error}</span> : null}

      {unavailable ? null : (
        <div className="event-editor-actions">
          <span className="overview-datum">
            {result?.preview
              ? `${result.preview.changedByteCount} ${result.preview.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
              : ''}
          </span>
          {result?.preview ? (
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
                setResult(null)
              }}
              type="button"
            >
              Discard
            </button>
          ) : null}
        </div>
      )}
    </div>
  )
}
