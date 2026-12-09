import type { MapRender } from '@gen3/contracts'
import { composeMetatileRgba, METATILE_PIXELS } from '@gen3/rom-maps'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { capacitiesOf, createMetatileReader, metatileCountOf, tilesetPairOf } from './payload'
import { cellOfId, idAtCell, sheetLayout, stripOf, type SheetCell } from './sheet-layout'

interface MetatileGridProps {
  readonly render: MapRender
  readonly selected: number
  readonly onSelect: (metatileId: number) => void
  readonly columns: number
  readonly scale: number
  /** When present, everything outside it is dimmed rather than hidden. */
  readonly highlight?: ReadonlySet<number>
  /**
   * A committed multi-block selection, drawn in place of the single-block box.
   *
   * Absent means this sheet does not do multi-select at all, which is the case
   * for the tileset viewer: it edits one block at a time, and a rectangle there
   * would promise something the panel beside it cannot act on.
   */
  readonly region?: { readonly fromId: number; readonly toId: number } | null
  readonly onSelectRegion?: (fromId: number, toId: number) => void
}

/**
 * Every metatile in the map's id space, drawn as one sheet.
 *
 * Primary and secondary share one id space and are drawn as one grid with a
 * rule where the secondary begins: a mapper thinks in metatile ids, not in
 * which tileset supplied them. Where each id sits is `sheetLayout`'s: wider
 * than eight columns the sheet is strips eight wide, so the tileset's drawings
 * stay whole.
 *
 * Shared by the paint palette and the tileset viewer so both compose blocks the
 * same way as the map itself. A picker that composed differently would show
 * tiles that do not match what painting them produces.
 */
export function MetatileGrid({
  render,
  selected,
  onSelect,
  columns,
  scale,
  highlight,
  region,
  onSelectRegion
}: MetatileGridProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  /** Where a multi-block drag began. A ref, so moving does not re-render twice. */
  const dragFrom = useRef<number | null>(null)
  const [dragTo, setDragTo] = useState<number | null>(null)
  const total = metatileCountOf(render)
  const layout = useMemo(
    () => sheetLayout(columns, render.metatilesInPrimary, total),
    [columns, render.metatilesInPrimary, total]
  )
  const rows = layout.rows

  const image = useMemo(() => {
    const pair = tilesetPairOf(render)
    const capacities = capacitiesOf(render)
    const metatileFor = createMetatileReader(render)

    const width = columns * METATILE_PIXELS
    const height = rows * METATILE_PIXELS
    const rgba = new Uint8ClampedArray(width * height * 4)
    const buffer = new Uint8Array(rgba.buffer)

    for (let id = 0; id < total; id += 1) {
      const metatile = metatileFor(id)
      const cell = cellOfId(layout, id)
      if (!metatile || !cell) continue
      composeMetatileRgba(
        metatile,
        pair,
        capacities,
        buffer,
        cell.column * METATILE_PIXELS,
        cell.row * METATILE_PIXELS,
        width
      )
    }

    return new ImageData(rgba, width, height)
  }, [render, rows, total, columns, layout])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    if (!context) return

    context.putImageData(image, 0, 0)

    // A filter dims what does not match rather than hiding it, so a block's
    // position in the sheet — which is how a mapper remembers it — never moves.
    if (highlight) {
      context.fillStyle = 'rgba(10, 12, 18, 0.78)'
      for (let id = 0; id < total; id += 1) {
        const cell = cellOfId(layout, id)
        if (highlight.has(id) || !cell) continue
        context.fillRect(
          cell.column * METATILE_PIXELS,
          cell.row * METATILE_PIXELS,
          METATILE_PIXELS,
          METATILE_PIXELS
        )
      }
    }

    // The boundary between the two tilesets, so a mapper can see which half of
    // the grid belongs to the map's secondary set.
    const boundaryRow = layout.boundaryRow
    context.strokeStyle = 'rgba(74, 184, 224, 0.9)'
    context.lineWidth = 1
    context.beginPath()
    context.moveTo(0, boundaryRow * METATILE_PIXELS + 0.5)
    context.lineTo(image.width, boundaryRow * METATILE_PIXELS + 0.5)
    context.stroke()

    // A drag in progress wins over the committed selection, so the rectangle
    // follows the pointer; otherwise the committed one is drawn, and only when
    // there is neither does the single-block box appear.
    const live =
      dragFrom.current !== null && dragTo !== null
        ? { fromId: dragFrom.current, toId: dragTo }
        : (region ?? null)

    // Outlines go round the cells the layout puts the blocks in. A rectangle
    // is only ever inside one strip; one that is not — chosen at another width
    // and now split by the layout — outlines nothing rather than a box around
    // blocks it does not hold.
    const outline = (from: SheetCell | null, to: SheetCell | null): void => {
      if (!from || !to || stripOf(layout, from.column) !== stripOf(layout, to.column)) return
      const left = Math.min(from.column, to.column)
      const top = Math.min(from.row, to.row)
      context.strokeStyle = '#ffffff'
      context.lineWidth = 2
      context.strokeRect(
        left * METATILE_PIXELS + 1,
        top * METATILE_PIXELS + 1,
        (Math.max(from.column, to.column) - left + 1) * METATILE_PIXELS - 2,
        (Math.max(from.row, to.row) - top + 1) * METATILE_PIXELS - 2
      )
    }
    if (live) outline(cellOfId(layout, live.fromId), cellOfId(layout, live.toId))
    else outline(cellOfId(layout, selected), cellOfId(layout, selected))
  }, [image, selected, total, layout, highlight, region, dragTo])

  /**
   * The block under the pointer, or null where the sheet has none.
   *
   * During a drag the column is held inside the strip the drag began in: a
   * rectangle across two strips would join blocks that are not neighbours in
   * any drawing, so the outline stops at the strip's edge instead.
   */
  const idAt = (event: React.MouseEvent<HTMLCanvasElement>): number | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const bounds = canvas.getBoundingClientRect()
    let column = Math.floor(((event.clientX - bounds.left) / bounds.width) * columns)
    const row = Math.floor(((event.clientY - bounds.top) / bounds.height) * rows)
    const origin = dragFrom.current === null ? null : cellOfId(layout, dragFrom.current)
    if (origin) {
      const first = stripOf(layout, origin.column) * layout.stripColumns
      column = Math.min(Math.max(column, first), first + layout.stripColumns - 1)
    }
    return idAtCell(layout, column, row)
  }

  /**
   * Ends a drag, as either a click or a rectangle.
   *
   * A press and release on one block is a click and keeps the old single-block
   * behaviour, so a sheet that never drags behaves exactly as it did.
   */
  const endDrag = (): void => {
    const from = dragFrom.current
    if (from !== null && dragTo !== null) {
      if (from === dragTo) onSelect(from)
      else onSelectRegion?.(from, dragTo)
    }
    dragFrom.current = null
    setDragTo(null)
  }

  return (
    <canvas
      className="metatile-canvas"
      onMouseDown={(event) => {
        if (event.button !== 0) return
        const id = idAt(event)
        if (id === null) return
        // Without a region handler there is nothing a drag could mean, so the
        // press selects immediately rather than waiting for a release.
        if (!onSelectRegion) {
          onSelect(id)
          return
        }
        dragFrom.current = id
        setDragTo(id)
      }}
      onMouseLeave={() => {
        // Committing at whichever block the pointer left through would select a
        // rectangle the user never saw finish.
        dragFrom.current = null
        setDragTo(null)
      }}
      onMouseMove={(event) => {
        if (dragFrom.current === null || !(event.buttons & 1)) return
        const id = idAt(event)
        if (id !== null) setDragTo(id)
      }}
      onMouseUp={endDrag}
      ref={canvasRef}
      style={{
        width: columns * METATILE_PIXELS * scale,
        height: rows * METATILE_PIXELS * scale
      }}
    />
  )
}
