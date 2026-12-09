import type { RegionMapGraphicsPayload, RegionMapImportResult } from '@gen3/contracts'
import { composeTilemap8bppRgba } from '@gen3/gba-graphics/tiles'
import { shiftTilemap } from '@gen3/rom-maps'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ColorPicker } from '../graphics/ColorPicker'
import { PaletteEditor, type PaletteSlot } from '../graphics/PaletteEditor'
import { requireStudioApi } from '../studio-api'
import { fromBase64 } from './payload'
import { NO_PENDING_ARTWORK, pendingCount, type PendingArtwork } from './region-artwork'
import { RegionImportPanel } from './RegionImportPanel'

/** Colours in one GBA palette bank, which is how the editor groups them. */
const COLORS_PER_BANK = 16
/** Tiles per row in the picker. Sixteen keeps the sheet close to square. */
const PICKER_COLUMNS = 16
const TILE = 8

/**
 * Editing the region map's artwork: its palette, its tiles, and which tile
 * each cell of the screen draws.
 *
 * All three go through one batched write, because both graphics streams are
 * LZ77 and a change anywhere re-encodes the whole stream. Thirty painted cells
 * cost exactly what one costs, so holding a stroke and staging it once is
 * strictly better than writing per click — and it makes the whole gesture one
 * reviewable change rather than thirty.
 */
export function RegionArtworkPanel({
  graphics,
  onReload,
  pending,
  selectedTile,
  sessionId,
  setPending,
  setSelectedTile
}: {
  readonly graphics: RegionMapGraphicsPayload
  readonly onReload: () => void
  readonly pending: PendingArtwork
  readonly selectedTile: number | null
  readonly sessionId: string
  readonly setPending: (pending: PendingArtwork) => void
  readonly setSelectedTile: (tile: number | null) => void
}): React.JSX.Element {
  const [selectedColor, setSelectedColor] = useState<PaletteSlot | null>(null)
  const [step, setStep] = useState(1)
  const [wrap, setWrap] = useState(false)
  const [result, setResult] = useState<RegionMapImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // The parent updates hover state while the pointer crosses the map. Keep the
  // decoded assets stable so those lightweight status updates do not decode
  // the tile sheet and redraw its picker over and over.
  const tiles = useMemo(() => fromBase64(graphics.tilesBase64), [graphics.tilesBase64])
  const basePalette = useMemo(() => fromBase64(graphics.paletteBase64), [graphics.paletteBase64])

  // The live palette: stored colours with pending edits laid over them, so the
  // tile picker and the map both draw what the user is about to write rather
  // than what is currently in the ROM.
  const palette = useMemo(() => {
    const next = basePalette.slice()
    for (const [index, color] of pending.colors) {
      next[index * 2] = color & 0xff
      next[index * 2 + 1] = (color >> 8) & 0xff
    }
    return next
  }, [basePalette, pending.colors])

  const colors = useMemo(() => {
    const next = new Uint16Array(palette.length / 2)
    for (let index = 0; index < next.length; index += 1) {
      next[index] = palette[index * 2] | (palette[index * 2 + 1] << 8)
    }
    return next
  }, [palette])

  /** The palette starts partway into BG palette memory, so banks start high. */
  const firstBank = Math.floor(graphics.paletteBaseIndex / COLORS_PER_BANK)
  const colorIndexOf = (slot: PaletteSlot): number =>
    (slot.bank - firstBank) * COLORS_PER_BANK + slot.index

  const setColor = (slot: PaletteSlot, color: number): void => {
    const next = new Map(pending.colors)
    next.set(colorIndexOf(slot), color)
    setPending({ cells: pending.cells, colors: next })
    setResult(null)
  }

  /**
   * Moves the whole map, edges filled with the armed tile.
   *
   * Always recomputed from the *stored* tilemap with the pending edits laid
   * over it, then diffed back against stored. That is what makes repeated
   * shifts compose: nudging up twice is the same as nudging up two, and a shift
   * that puts a cell back where it started stops being a pending edit at all
   * rather than lingering as a no-op write.
   */
  const shift = (dx: number, dy: number): void => {
    const stored = fromBase64(graphics.tilemapBase64)
    const current = stored.slice()
    for (const [index, tile] of pending.cells) current[index] = tile

    const moved = shiftTilemap(current, graphics.tilemapWidth, graphics.tilemapHeight, dx, dy, {
      fillTileId: selectedTile ?? 0,
      wrap
    })

    const cells = new Map<number, number>()
    for (let index = 0; index < moved.length; index += 1) {
      if (moved[index] !== stored[index]) cells.set(index, moved[index])
    }

    setPending({ cells, colors: pending.colors })
    setResult(null)
  }

  const stage = async (): Promise<void> => {
    if (pendingCount(pending) === 0) return
    setBusy(true)
    setError(null)
    try {
      setResult(
        await requireStudioApi().previewRegionMapEdit({
          sessionId,
          edits: [
            ...[...pending.cells].map(([index, tileId]) => ({
              kind: 'cell' as const,
              x: index % graphics.tilemapWidth,
              y: Math.floor(index / graphics.tilemapWidth),
              tileId
            })),
            ...[...pending.colors].map(([index, color]) => ({
              kind: 'colour' as const,
              index,
              color
            }))
          ]
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the changes failed.')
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
      setPending(NO_PENDING_ARTWORK)
      onReload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const outstanding = pendingCount(pending)

  return (
    <div className="region-artwork">
      {outstanding > 0 ? (
        <div className="region-pending">
          <span className="overview-datum">
            {pending.cells.size > 0
              ? `${pending.cells.size} cell${pending.cells.size === 1 ? '' : 's'}`
              : ''}
            {pending.cells.size > 0 && pending.colors.size > 0 ? ' · ' : ''}
            {pending.colors.size > 0
              ? `${pending.colors.size} colour${pending.colors.size === 1 ? '' : 's'}`
              : ''}
            {result?.preview ? ` · ${result.preview.changedByteCount} bytes ready` : ''}
          </span>
          <div className="event-editor-actions">
            <button
              className="ghost-button"
              disabled={busy}
              onClick={() => {
                setPending(NO_PENDING_ARTWORK)
                setResult(null)
              }}
              type="button"
            >
              Discard
            </button>
            <button
              className="button button--primary"
              disabled={busy}
              onClick={() => void (result?.preview ? apply() : stage())}
              type="button"
            >
              {result?.preview ? 'Apply' : 'Prepare'}
            </button>
          </div>
        </div>
      ) : null}

      {error ? <span className="map-head-problem">{error}</span> : null}

      {result?.diagnostics.map((diagnostic, index) => (
        <p className="map-note" key={index}>
          <strong>{diagnostic.message}</strong> — {diagnostic.reason} ({diagnostic.where})
        </p>
      ))}

      <span className="eyebrow">Shift the whole map</span>
      <p className="crud-command-note">
        {wrap
          ? 'Cells carried off one edge come back on the other.'
          : `Vacated edges fill with tile ${selectedTile ?? 0}${
              selectedTile === null ? ' — pick a tile below to change that' : ''
            }.`}
      </p>
      <div className="region-shift">
        <label className="event-field region-shift-step">
          <span className="field-label">Cells</span>
          <input
            min={1}
            max={64}
            onChange={(event) => setStep(Math.max(1, Number(event.target.value) || 1))}
            type="number"
            value={step}
          />
        </label>
        <div className="region-shift-pad">
          {(
            [
              ['↑', 0, -1, 'up'],
              ['←', -1, 0, 'left'],
              ['→', 1, 0, 'right'],
              ['↓', 0, 1, 'down']
            ] as const
          ).map(([glyph, dx, dy, name]) => (
            <button
              aria-label={`Shift ${name} by ${step}`}
              className={`ghost-button region-shift-${name}`}
              key={name}
              onClick={() => shift(dx * step, dy * step)}
              type="button"
            >
              {glyph}
            </button>
          ))}
        </div>
        <label className="map-toggle">
          <input
            checked={wrap}
            onChange={(event) => setWrap(event.target.checked)}
            type="checkbox"
          />
          Wrap around
        </label>
      </div>

      <span className="eyebrow">Tiles</span>
      <p className="crud-command-note">
        {selectedTile === null
          ? 'Pick a tile, then use Brush, Fill, or Rectangle on the map.'
          : `Tile ${selectedTile} armed — use the tools above to paint. Click it again to disarm.`}
      </p>
      <TilePicker
        baseIndex={graphics.paletteBaseIndex}
        onSelect={(tile) => setSelectedTile(tile === selectedTile ? null : tile)}
        palette={palette}
        selected={selectedTile}
        tileCount={graphics.tileCount}
        tiles={tiles}
      />

      <span className="eyebrow">Palette</span>
      <PaletteEditor
        bankLabel={(bank) => `BG palette bank ${bank}`}
        colors={colors}
        colorsPerBank={COLORS_PER_BANK}
        firstBank={firstBank}
        onChange={setColor}
        onSelect={setSelectedColor}
        selected={selectedColor}
      />

      {selectedColor ? (
        <ColorPicker
          color={colors[colorIndexOf(selectedColor)] ?? 0}
          onChange={(color) => setColor(selectedColor, color)}
        />
      ) : (
        <p className="crud-command-note">
          Pixels index BG palette memory absolutely, starting at {graphics.paletteBaseIndex}. Click
          a colour to edit it.
        </p>
      )}

      <details className="region-background">
        <summary>Replace the whole background</summary>
        <RegionImportPanel graphics={graphics} onSaved={onReload} sessionId={sessionId} />
      </details>
    </div>
  )
}

/**
 * Every tile the background supplies, as a sheet.
 *
 * Drawn through the ordinary 8bpp compositor with an identity tilemap — cell
 * *n* draws tile *n* — so the picker cannot disagree with the map about what a
 * tile looks like. A picker that composed differently would show art that does
 * not match what painting it produces.
 */
function TilePicker({
  baseIndex,
  onSelect,
  palette,
  selected,
  tileCount,
  tiles
}: {
  readonly baseIndex: number
  readonly onSelect: (tile: number) => void
  readonly palette: Uint8Array
  readonly selected: number | null
  readonly tileCount: number
  readonly tiles: Uint8Array
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rows = Math.max(1, Math.ceil(tileCount / PICKER_COLUMNS))

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const identity = new Uint8Array(PICKER_COLUMNS * rows)
    for (let tile = 0; tile < tileCount && tile < identity.length; tile += 1) identity[tile] = tile

    const rgba = composeTilemap8bppRgba(tiles, identity, PICKER_COLUMNS, rows, palette, baseIndex)

    canvas.width = PICKER_COLUMNS * TILE
    canvas.height = rows * TILE
    const context = canvas.getContext('2d')
    if (!context) return
    context.putImageData(
      new ImageData(new Uint8ClampedArray(rgba), PICKER_COLUMNS * TILE, rows * TILE),
      0,
      0
    )

    if (selected !== null && selected < tileCount) {
      context.strokeStyle = '#ffffff'
      context.lineWidth = 1
      context.strokeRect(
        (selected % PICKER_COLUMNS) * TILE + 0.5,
        Math.floor(selected / PICKER_COLUMNS) * TILE + 0.5,
        TILE - 1,
        TILE - 1
      )
    }
  }, [baseIndex, palette, rows, selected, tileCount, tiles])

  return (
    <canvas
      className="region-tile-picker"
      onClick={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        const scale = bounds.width / (PICKER_COLUMNS * TILE)
        const column = Math.floor((event.clientX - bounds.left) / (TILE * scale))
        const row = Math.floor((event.clientY - bounds.top) / (TILE * scale))
        const tile = row * PICKER_COLUMNS + column
        if (tile >= 0 && tile < tileCount) onSelect(tile)
      }}
      ref={canvasRef}
    />
  )
}
