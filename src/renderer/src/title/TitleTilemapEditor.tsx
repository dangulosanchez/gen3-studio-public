import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type {
  MaterializedTitleAsset,
  MaterializedTitlePalette,
  TilemapClipboard
} from './title-screen-model'
import {
  copyTilemapRegion,
  decodeTextTilemapEntry,
  encodeTextTilemapEntry,
  floodCells,
  rectangleCells,
  stampTilemapRegion,
  tilemapCellEdits,
  tilemapEntries,
  type TitleScreenEdit
} from './title-screen-model'
import { composeTitleTilemapRgba } from './title-screen-render'

type TilemapTool = 'brush' | 'fill' | 'rectangle' | 'picker' | 'select' | 'stamp'

interface CellPoint {
  readonly x: number
  readonly y: number
}

interface TitleTilemapEditorProps {
  readonly asset: MaterializedTitleAsset
  readonly palette: MaterializedTitlePalette
  readonly selectedTile: number
  readonly onSelectedTileChange: (tile: number) => void
  readonly onEdits: (edits: readonly TitleScreenEdit[]) => void
}

const TOOLS: readonly { readonly id: TilemapTool; readonly label: string; readonly key: string }[] =
  [
    { id: 'brush', label: 'Brush', key: 'B' },
    { id: 'fill', label: 'Fill', key: 'F' },
    { id: 'rectangle', label: 'Rectangle', key: 'R' },
    { id: 'picker', label: 'Picker', key: 'I' },
    { id: 'select', label: 'Select + copy', key: 'S' },
    { id: 'stamp', label: 'Stamp', key: 'T' }
  ]

function eventCell(
  event: ReactPointerEvent<HTMLCanvasElement>,
  width: number,
  height: number
): CellPoint {
  const bounds = event.currentTarget.getBoundingClientRect()
  return {
    x: Math.max(
      0,
      Math.min(width - 1, Math.floor(((event.clientX - bounds.left) / bounds.width) * width))
    ),
    y: Math.max(
      0,
      Math.min(height - 1, Math.floor(((event.clientY - bounds.top) / bounds.height) * height))
    )
  }
}

export function TitleTilemapEditor({
  asset,
  palette,
  selectedTile,
  onSelectedTileChange,
  onEdits
}: TitleTilemapEditorProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const paintedRef = useRef(new Set<number>())
  const [tool, setTool] = useState<TilemapTool>('brush')
  const [flipHorizontal, setFlipHorizontal] = useState(false)
  const [flipVertical, setFlipVertical] = useState(false)
  const [dragStart, setDragStart] = useState<CellPoint | null>(null)
  const [dragEnd, setDragEnd] = useState<CellPoint | null>(null)
  const [clipboard, setClipboard] = useState<TilemapClipboard | null>(null)
  const entries = useMemo(() => tilemapEntries(asset), [asset])
  const affine = asset.kind === 'affine-bg'
  const paletteBank = asset.id === 'rayquaza' || asset.id === 'clouds' ? 14 : 0

  const brushEntry = affine
    ? selectedTile & 0xff
    : encodeTextTilemapEntry({
        tileId: selectedTile,
        palette: paletteBank,
        flipHorizontal,
        flipVertical
      })

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const width = asset.tilemapWidth * 8
    const height = asset.tilemapHeight * 8
    context.putImageData(
      new ImageData(new Uint8ClampedArray(composeTitleTilemapRgba(asset, palette)), width, height),
      0,
      0
    )

    context.save()
    context.strokeStyle = 'rgba(255, 255, 255, 0.13)'
    context.lineWidth = 1
    for (let x = 8.5; x < width; x += 8) {
      context.beginPath()
      context.moveTo(x, 0)
      context.lineTo(x, height)
      context.stroke()
    }
    for (let y = 8.5; y < height; y += 8) {
      context.beginPath()
      context.moveTo(0, y)
      context.lineTo(width, y)
      context.stroke()
    }
    if (dragStart && dragEnd) {
      const left = Math.min(dragStart.x, dragEnd.x) * 8
      const top = Math.min(dragStart.y, dragEnd.y) * 8
      const selectionWidth = (Math.abs(dragStart.x - dragEnd.x) + 1) * 8
      const selectionHeight = (Math.abs(dragStart.y - dragEnd.y) + 1) * 8
      context.fillStyle = 'rgba(68, 213, 172, 0.16)'
      context.strokeStyle = '#55e4bd'
      context.lineWidth = 2
      context.fillRect(left, top, selectionWidth, selectionHeight)
      context.strokeRect(left + 1, top + 1, selectionWidth - 2, selectionHeight - 2)
    }
    context.restore()
  }, [asset, dragEnd, dragStart, palette])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const match = TOOLS.find(
        (candidate) => candidate.key.toLowerCase() === event.key.toLowerCase()
      )
      if (match) setTool(match.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const editCells = (indices: readonly number[], entry = brushEntry): void => {
    onEdits(
      tilemapCellEdits(
        asset,
        indices.map((index) => ({ index, entry }))
      )
    )
  }

  const pick = (point: CellPoint): void => {
    const raw = entries[point.y * asset.tilemapWidth + point.x] ?? 0
    if (affine) {
      onSelectedTileChange(raw & 0xff)
      return
    }
    const picked = decodeTextTilemapEntry(raw)
    onSelectedTileChange(Math.min(asset.tileCount - 1, picked.tileId))
    setFlipHorizontal(picked.flipHorizontal)
    setFlipVertical(picked.flipVertical)
  }

  const actOnce = (point: CellPoint): void => {
    if (tool === 'fill') {
      editCells(
        floodCells(entries, asset.tilemapWidth, asset.tilemapHeight, point.x, point.y, brushEntry)
      )
    } else if (tool === 'picker') {
      pick(point)
    } else if (tool === 'stamp' && clipboard) {
      onEdits(
        tilemapCellEdits(
          asset,
          stampTilemapRegion(clipboard, asset.tilemapWidth, asset.tilemapHeight, point.x, point.y)
        )
      )
    }
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const point = eventCell(event, asset.tilemapWidth, asset.tilemapHeight)
    if (event.button === 2) {
      pick(point)
      return
    }
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    paintedRef.current.clear()
    if (tool === 'brush') {
      const index = point.y * asset.tilemapWidth + point.x
      paintedRef.current.add(index)
      editCells([index])
    } else if (tool === 'rectangle' || tool === 'select') {
      setDragStart(point)
      setDragEnd(point)
    } else {
      actOnce(point)
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const point = eventCell(event, asset.tilemapWidth, asset.tilemapHeight)
    if (tool === 'brush') {
      const index = point.y * asset.tilemapWidth + point.x
      if (!paintedRef.current.has(index)) {
        paintedRef.current.add(index)
        editCells([index])
      }
    } else if (dragStart && (tool === 'rectangle' || tool === 'select')) {
      setDragEnd(point)
    }
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (dragStart && dragEnd && tool === 'rectangle') {
      editCells(
        rectangleCells(
          asset.tilemapWidth,
          asset.tilemapHeight,
          dragStart.x,
          dragStart.y,
          dragEnd.x,
          dragEnd.y
        )
      )
      setDragStart(null)
      setDragEnd(null)
    } else if (dragStart && dragEnd && tool === 'select') {
      setClipboard(
        copyTilemapRegion(
          entries,
          asset.tilemapWidth,
          asset.tilemapHeight,
          dragStart.x,
          dragStart.y,
          dragEnd.x,
          dragEnd.y
        )
      )
      setDragStart(null)
      setDragEnd(null)
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handlePointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    paintedRef.current.clear()
    setDragStart(null)
    setDragEnd(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  return (
    <section className="title-card title-map-editor" aria-label={`${asset.label} tilemap editor`}>
      <div className="title-section-heading">
        <div>
          <span className="title-kicker">Tilemap</span>
          <h3>{asset.label} placement</h3>
        </div>
        <span className="title-chip">
          {asset.tilemapWidth} × {asset.tilemapHeight} cells
        </span>
      </div>

      <div className="title-tool-row" role="toolbar" aria-label="Tilemap tools">
        {TOOLS.map((candidate) => (
          <button
            key={candidate.id}
            type="button"
            className={tool === candidate.id ? 'is-active' : ''}
            aria-pressed={tool === candidate.id}
            disabled={candidate.id === 'stamp' && clipboard === null}
            onClick={() => setTool(candidate.id)}
            title={`${candidate.label} (${candidate.key})`}
          >
            {candidate.label}
            <kbd>{candidate.key}</kbd>
          </button>
        ))}
      </div>

      <div className="title-map-options">
        <span>Tile {selectedTile}</span>
        {!affine && (
          <>
            <label>
              <input
                type="checkbox"
                checked={flipHorizontal}
                onChange={(event) => setFlipHorizontal(event.target.checked)}
              />
              Flip H
            </label>
            <label>
              <input
                type="checkbox"
                checked={flipVertical}
                onChange={(event) => setFlipVertical(event.target.checked)}
              />
              Flip V
            </label>
            <span>BG palette bank {paletteBank} (fixed)</span>
          </>
        )}
        {clipboard && (
          <span>
            Copy buffer {clipboard.width} × {clipboard.height}
          </span>
        )}
      </div>

      <div className="title-map-scroll">
        <canvas
          ref={canvasRef}
          className="title-map-canvas"
          width={asset.tilemapWidth * 8}
          height={asset.tilemapHeight * 8}
          onContextMenu={(event) => event.preventDefault()}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
        />
      </div>
      <p className="title-help">
        Right-click always picks. Select a region, then use Stamp to repeat its tile ids, flips, and
        palette bits.
      </p>
    </section>
  )
}
