import type { ChangeSetPreview, RegionMapPayload, RegionMapSectionSummary } from '@gen3/contracts'
import { composeTilemap8bppRgba, scaleFiveBit } from '@gen3/gba-graphics/tiles'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { InspectorHandle } from './InspectorHandle'
import { RegionArtworkPanel } from './RegionArtworkPanel'
import { NO_PENDING_ARTWORK, pendingCount, type PendingArtwork } from './region-artwork'
import { forgetRegionMap } from './region-cache'
import { allMatchingValueCells, connectedValueCells } from './region-map-tools'
import { Fact } from './MapPanels'
import { fromBase64 } from './payload'
import { lineCells, rectangleCells } from './tools'

const TILE = 8
/** The GBA screen is 30×20 tiles; the artwork lives inside that window. */
const SCREEN_TILES_WIDE = 30
const SCREEN_TILES_TALL = 20

type RegionMapPanel = 'Sections' | 'Artwork'
type RegionMapTool = 'brush' | 'fill' | 'rectangle' | 'picker'

const REGION_MAP_TOOLS: readonly {
  readonly id: RegionMapTool
  readonly glyph: string
  readonly label: string
  readonly key: string
}[] = [
  { id: 'brush', glyph: '✎', label: 'Brush', key: 'B' },
  { id: 'fill', glyph: '◆', label: 'Fill', key: 'F' },
  { id: 'rectangle', glyph: '▭', label: 'Rectangle', key: 'R' },
  { id: 'picker', glyph: '⊙', label: 'Eyedropper', key: 'E' }
]

interface GridPoint {
  readonly x: number
  readonly y: number
}

interface ActiveGesture {
  readonly panel: RegionMapPanel
  readonly tool: 'brush' | 'rectangle'
  readonly from: GridPoint
  readonly last: GridPoint
}

/**
 * The region map viewer.
 *
 * Hoenn's region map is two parallel maps that share no data: an 8bpp affine
 * background (tiles, a 64×64 one-byte tilemap, a palette loaded at BG bank 7)
 * and an invisible 28×15 grid of MAPSEC ids that the in-game cursor reads. You
 * could redraw the artwork entirely and the cursor would keep reporting the
 * old locations. The viewer therefore draws Nintendo's artwork and overlays
 * the semantic grid on top, so the relationship between the two — and every
 * disagreement between them — is visible in one place.
 */
export function RegionMapWorkspace({
  documentVersion,
  initialSectionId,
  onDraftStateChange,
  sessionId
}: {
  readonly documentVersion: number
  /**
   * A section to arrive with armed for painting — set when another editor sent
   * the user here to move a specific place, as the map editor's locator does.
   */
  readonly initialSectionId?: number
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  readonly sessionId: string | null
}): React.JSX.Element {
  const [payload, setPayload] = useState<RegionMapPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Bumped after a write, to re-read the grid the edit changed. */
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (!sessionId) return () => undefined

    let canceled = false
    void Promise.resolve()
      .then(() => requireStudioApi().readRegionMap(sessionId))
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
  }, [documentVersion, sessionId, version])

  if (!sessionId) {
    return (
      <div className="map-workspace">
        <div className="entity-empty-state">
          <div className="empty-glyph">⌖</div>
          <p>Open a ROM to view its region map.</p>
        </div>
      </div>
    )
  }

  if (error || (payload && payload.status !== 'ready')) {
    return (
      <div className="map-workspace">
        <div className="map-workspace-head">
          <span className="crud-breadcrumb">World / Region Map</span>
        </div>
        <div className="error-card error-card--compact">
          {error ?? payload?.reason ?? 'The region map could not be read.'}
        </div>
      </div>
    )
  }

  if (!payload) {
    return (
      <div className="map-workspace">
        <div className="entity-empty-state">
          <p>Reading region map…</p>
        </div>
      </div>
    )
  }

  return (
    <RegionMapViewer
      initialSectionId={initialSectionId}
      key={`${documentVersion}:${version}`}
      onDraftStateChange={onDraftStateChange}
      onReload={() => {
        // Every region map write reloads through here. The shared cache feeds
        // the Fly map, the locator, and the map tree, so it must forget the
        // pre-write artwork or those keep drawing it for the session's life.
        forgetRegionMap(sessionId)
        setVersion((current) => current + 1)
      }}
      payload={payload}
      sessionId={sessionId}
    />
  )
}

interface CellRef {
  readonly x: number
  readonly y: number
  readonly sectionId: number | null
}

function RegionMapViewer({
  payload,
  sessionId,
  initialSectionId,
  onDraftStateChange,
  onReload
}: {
  readonly payload: RegionMapPayload
  readonly sessionId: string
  readonly initialSectionId?: number
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  readonly onReload: () => void
}): React.JSX.Element {
  const [showGrid, setShowGrid] = useState(true)
  const [showBounds, setShowBounds] = useState(false)
  const [dimArtwork, setDimArtwork] = useState(false)
  const [exportNote, setExportNote] = useState<string | null>(null)
  const [fullScreenblock, setFullScreenblock] = useState(false)
  const [zoom, setZoom] = useState(3)
  const [hover, setHover] = useState<CellRef | null>(null)
  const [selectedId, setSelectedId] = useState<number | null>(initialSectionId ?? null)
  // Wider than the map editor's default: this panel's job is a list of a couple
  // of hundred section names, not a metatile strip.
  const [inspectorWidth, setInspectorWidth] = useState(360)
  // Picking is the safe default: opening this reference-heavy editor and
  // clicking around must not change the ROM until an editing tool is armed.
  // Arriving here to move a specific place is the exception: that intent is
  // explicit, so the brush starts armed with the section that was sent.
  const [tool, setTool] = useState<RegionMapTool>(initialSectionId != null ? 'brush' : 'picker')
  const [pending, setPending] = useState<ReadonlyMap<number, number>>(new Map())
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Which half of the region map is being edited. Hoisted out of the inspector
  // because the canvas has to know: the same click paints a MAPSEC id in one
  // mode and a background tile in the other, and they address different grids.
  const [panel, setPanel] = useState<RegionMapPanel>('Sections')
  const [selectedTile, setSelectedTile] = useState<number | null>(null)
  const [pendingArt, setPendingArt] = useState<PendingArtwork>(NO_PENDING_ARTWORK)
  const [artHover, setArtHover] = useState<GridPoint | null>(null)
  const [rectanglePreview, setRectanglePreview] = useState<{
    readonly panel: RegionMapPanel
    readonly from: GridPoint
    readonly to: GridPoint
  } | null>(null)
  const gesture = useRef<ActiveGesture | null>(null)

  const outstandingArt = pendingCount(pendingArt)

  useEffect(() => {
    onDraftStateChange(pending.size > 0 || staged !== null || outstandingArt > 0, 'region-map grid')
  }, [onDraftStateChange, pending.size, staged, outstandingArt])

  useEffect(() => () => onDraftStateChange(false, 'region-map grid'), [onDraftStateChange])

  const graphics = payload.graphics
  const layout = payload.layout

  const sectionsById = useMemo(
    () => new Map(payload.sections.map((section) => [section.id, section])),
    [payload.sections]
  )

  const stored = useMemo(() => (layout ? fromBase64(layout.gridBase64) : null), [layout])

  /** Decoded once per payload instead of once per pointer-driven repaint. */
  const artAssets = useMemo(
    () =>
      graphics
        ? {
            palette: fromBase64(graphics.paletteBase64),
            tilemap: fromBase64(graphics.tilemapBase64),
            tiles: fromBase64(graphics.tilesBase64)
          }
        : null,
    [graphics]
  )

  /** The grid as it would be once the pending reassignments are written. */
  const grid = useMemo(() => {
    if (!stored) return null
    if (pending.size === 0) return stored
    const next = Uint8Array.from(stored)
    for (const [index, sectionId] of pending) next[index] = sectionId
    return next
  }, [stored, pending])

  /** The artwork tilemap with all not-yet-staged cell edits applied. */
  const artTilemap = useMemo(() => {
    if (!artAssets) return null
    const next = artAssets.tilemap.slice()
    for (const [index, tile] of pendingArt.cells) next[index] = tile
    return next
  }, [artAssets, pendingArt.cells])

  const artPalette = useMemo(() => {
    if (!artAssets) return null
    const next = artAssets.palette.slice()
    for (const [index, color] of pendingArt.colors) {
      next[index * 2] = color & 0xff
      next[index * 2 + 1] = (color >> 8) & 0xff
    }
    return next
  }, [artAssets, pendingArt.colors])

  useEffect(() => {
    const shortcut = (event: KeyboardEvent): void => {
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }

      if (event.key === 'Escape') {
        gesture.current = null
        setRectanglePreview(null)
        return
      }

      const candidate = REGION_MAP_TOOLS.find(
        (available) => available.key.toLocaleLowerCase() === event.key.toLocaleLowerCase()
      )
      if (candidate) setTool(candidate.id)
    }

    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  /** Which grid cells each MAPSEC id occupies, for whole-section highlights. */
  const cellsById = useMemo(() => {
    const cells = new Map<number, { x: number; y: number }[]>()
    if (!layout || !grid) return cells
    for (let y = 0; y < layout.height; y += 1) {
      for (let x = 0; x < layout.width; x += 1) {
        const id = grid[y * layout.width + x]
        if (!sectionsById.has(id)) continue
        const list = cells.get(id) ?? []
        list.push({ x, y })
        cells.set(id, list)
      }
    }
    return cells
  }, [layout, grid, sectionsById])

  const viewTilesWide = fullScreenblock ? (graphics?.tilemapWidth ?? 64) : SCREEN_TILES_WIDE
  const viewTilesTall = fullScreenblock ? (graphics?.tilemapHeight ?? 64) : SCREEN_TILES_TALL

  // Compose only the visible 30×20 window in normal use. Rebuilding the entire
  // 64×64 affine screen for every brush cell created seven times more pixel
  // work and enough short-lived buffers to make long painting sessions stall.
  const artwork = useMemo(() => {
    if (!graphics || !artAssets || !artTilemap || !artPalette) return null
    const width = viewTilesWide * TILE
    const height = viewTilesTall * TILE

    let visibleTilemap = artTilemap
    if (viewTilesWide !== graphics.tilemapWidth) {
      visibleTilemap = new Uint8Array(viewTilesWide * viewTilesTall)
      for (let y = 0; y < viewTilesTall; y += 1) {
        visibleTilemap.set(
          artTilemap.subarray(y * graphics.tilemapWidth, y * graphics.tilemapWidth + viewTilesWide),
          y * viewTilesWide
        )
      }
    }

    const rgba = composeTilemap8bppRgba(
      artAssets.tiles,
      visibleTilemap,
      viewTilesWide,
      viewTilesTall,
      artPalette,
      graphics.paletteBaseIndex
    )
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas
      .getContext('2d')
      ?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
    return canvas
  }, [graphics, artAssets, artTilemap, artPalette, viewTilesWide, viewTilesTall])

  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return

    const width = viewTilesWide * TILE * zoom
    const height = viewTilesTall * TILE * zoom
    // Assigning either dimension clears the backing store and reallocates it.
    // Hover redraws keep the same size, so leave that memory in place.
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height

    context.imageSmoothingEnabled = false
    context.clearRect(0, 0, width, height)

    if (artwork) {
      context.globalAlpha = dimArtwork ? 0.35 : 1
      context.drawImage(
        artwork,
        0,
        0,
        viewTilesWide * TILE,
        viewTilesTall * TILE,
        0,
        0,
        width,
        height
      )
      context.globalAlpha = 1
    }

    if (!layout) return
    const cell = TILE * zoom
    const originX = layout.cursorOffsetX * cell
    const originY = layout.cursorOffsetY * cell

    if (showGrid) {
      context.strokeStyle = 'rgba(255, 255, 255, 0.18)'
      context.lineWidth = 1
      for (let x = 0; x <= layout.width; x += 1) {
        context.beginPath()
        context.moveTo(originX + x * cell + 0.5, originY)
        context.lineTo(originX + x * cell + 0.5, originY + layout.height * cell)
        context.stroke()
      }
      for (let y = 0; y <= layout.height; y += 1) {
        context.beginPath()
        context.moveTo(originX, originY + y * cell + 0.5)
        context.lineTo(originX + layout.width * cell, originY + y * cell + 0.5)
        context.stroke()
      }
    }

    const fillCells = (id: number, style: string): void => {
      context.fillStyle = style
      for (const { x, y } of cellsById.get(id) ?? []) {
        context.fillRect(originX + x * cell, originY + y * cell, cell, cell)
      }
    }

    // The hovered section lights up wherever the grid names it, which is the
    // grid's own claim about its extent —
    if (hover?.sectionId != null && hover.sectionId !== selectedId) {
      fillCells(hover.sectionId, 'rgba(255, 255, 255, 0.22)')
    }
    if (selectedId != null) {
      fillCells(selectedId, 'rgba(74, 184, 224, 0.35)')
    }

    // — while the bounds rectangle is the section table's claim. Vanilla has
    // four cells where the two disagree, and drawing both shows exactly where.
    if (selectedId != null && showBounds) {
      const section = sectionsById.get(selectedId)
      if (section) {
        context.strokeStyle = '#ffb454'
        context.lineWidth = 2
        context.setLineDash([6, 4])
        context.strokeRect(
          originX + section.x * cell + 1,
          originY + section.y * cell + 1,
          section.width * cell - 2,
          section.height * cell - 2
        )
        context.setLineDash([])
      }
    }

    if (rectanglePreview) {
      const left = Math.min(rectanglePreview.from.x, rectanglePreview.to.x)
      const top = Math.min(rectanglePreview.from.y, rectanglePreview.to.y)
      const cellsWide = Math.abs(rectanglePreview.to.x - rectanglePreview.from.x) + 1
      const cellsTall = Math.abs(rectanglePreview.to.y - rectanglePreview.from.y) + 1
      const previewOriginX = rectanglePreview.panel === 'Sections' ? originX : 0
      const previewOriginY = rectanglePreview.panel === 'Sections' ? originY : 0

      context.fillStyle = 'rgba(242, 201, 76, 0.18)'
      context.strokeStyle = '#f2c94c'
      context.lineWidth = 2
      context.fillRect(
        previewOriginX + left * cell,
        previewOriginY + top * cell,
        cellsWide * cell,
        cellsTall * cell
      )
      context.strokeRect(
        previewOriginX + left * cell + 1,
        previewOriginY + top * cell + 1,
        cellsWide * cell - 2,
        cellsTall * cell - 2
      )
    }
  }, [
    artwork,
    layout,
    zoom,
    viewTilesWide,
    viewTilesTall,
    showGrid,
    showBounds,
    dimArtwork,
    hover,
    selectedId,
    cellsById,
    sectionsById,
    rectanglePreview
  ])

  const cellAt = (event: React.MouseEvent<HTMLCanvasElement>): CellRef | null => {
    if (!layout || !grid) return null
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = Math.floor((event.clientX - bounds.left) / (TILE * zoom)) - layout.cursorOffsetX
    const y = Math.floor((event.clientY - bounds.top) / (TILE * zoom)) - layout.cursorOffsetY
    if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return null
    const id = grid[y * layout.width + x]
    return { x, y, sectionId: sectionsById.has(id) ? id : null }
  }

  /**
   * The background tile under the pointer.
   *
   * Deliberately separate from `cellAt`: the artwork grid is the whole 64×64
   * affine screen with no cursor offset, while the semantic grid is 28×15 and
   * sits two tiles down and one across. Sharing one function would mean one of
   * the two silently painting at the wrong coordinates.
   */
  const tileCellAt = (
    event: React.MouseEvent<HTMLCanvasElement>
  ): { x: number; y: number } | null => {
    if (!graphics) return null
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = Math.floor((event.clientX - bounds.left) / (TILE * zoom))
    const y = Math.floor((event.clientY - bounds.top) / (TILE * zoom))
    if (x < 0 || y < 0 || x >= graphics.tilemapWidth || y >= graphics.tilemapHeight) return null
    return { x, y }
  }

  const pointAt = (
    event: React.MouseEvent<HTMLCanvasElement>,
    targetPanel: RegionMapPanel = panel
  ): GridPoint | null => (targetPanel === 'Sections' ? cellAt(event) : tileCellAt(event))

  /** Applies a section id and keeps the pending map as a true diff from the ROM. */
  const paintSections = (indices: readonly number[], sectionId: number): void => {
    if (!stored) return
    setStaged(null)
    setWriteError(null)
    setPending((current) => {
      const next = new Map(current)
      for (const index of indices) {
        if (stored[index] === sectionId) next.delete(index)
        else next.set(index, sectionId)
      }
      return next
    })
  }

  /** Applies a background tile and keeps artwork edits as a true diff from the ROM. */
  const paintArtwork = (indices: readonly number[], tileId: number): void => {
    if (!artAssets) return
    setPendingArt((current) => {
      const cells = new Map(current.cells)
      for (const index of indices) {
        if (artAssets.tilemap[index] === tileId) cells.delete(index)
        else cells.set(index, tileId)
      }
      return { cells, colors: current.colors }
    })
  }

  const paintIndices = (targetPanel: RegionMapPanel, indices: readonly number[]): void => {
    if (targetPanel === 'Sections') {
      if (selectedId != null) paintSections(indices, selectedId)
    } else if (selectedTile != null) {
      paintArtwork(indices, selectedTile)
    }
  }

  const pickAt = (targetPanel: RegionMapPanel, point: GridPoint): void => {
    if (targetPanel === 'Sections') {
      if (!grid || !layout) return
      const sectionId = grid[point.y * layout.width + point.x]
      setSelectedId(sectionsById.has(sectionId) ? sectionId : null)
      return
    }

    if (!artTilemap || !graphics) return
    setSelectedTile(artTilemap[point.y * graphics.tilemapWidth + point.x])
  }

  const beginGesture = (event: React.MouseEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0) return
    const point = pointAt(event)
    if (!point) return
    const acting: RegionMapTool = event.altKey ? 'picker' : tool

    if (acting === 'picker') {
      pickAt(panel, point)
      return
    }

    const armed = panel === 'Sections' ? selectedId != null : selectedTile != null
    if (!armed) {
      // The first click can always establish a source value. This keeps an
      // unarmed Brush/Fill/Rectangle from feeling broken and mirrors how the
      // map editor starts with a value already selected in its palette.
      pickAt(panel, point)
      return
    }

    const width = panel === 'Sections' ? layout?.width : graphics?.tilemapWidth
    const height = panel === 'Sections' ? layout?.height : graphics?.tilemapHeight
    const current = panel === 'Sections' ? grid : artTilemap
    if (!width || !height || !current) return

    if (acting === 'fill') {
      const indices =
        event.metaKey || event.ctrlKey
          ? allMatchingValueCells(current, width, height, point.x, point.y)
          : connectedValueCells(current, width, height, point.x, point.y)
      paintIndices(panel, indices)
      return
    }

    if (acting === 'brush') {
      paintIndices(panel, [point.y * width + point.x])
      gesture.current = { panel, tool: 'brush', from: point, last: point }
      return
    }

    gesture.current = { panel, tool: 'rectangle', from: point, last: point }
    setRectanglePreview({ panel, from: point, to: point })
  }

  const continueGesture = (event: React.MouseEvent<HTMLCanvasElement>): void => {
    if (panel === 'Sections') {
      const next = cellAt(event)
      setHover((current) =>
        current?.x === next?.x && current?.y === next?.y && current?.sectionId === next?.sectionId
          ? current
          : next
      )
    } else {
      const next = tileCellAt(event)
      setArtHover((current) => (current?.x === next?.x && current?.y === next?.y ? current : next))
    }

    const active = gesture.current
    if (!active) return
    const point = pointAt(event, active.panel)
    if (!point || (point.x === active.last.x && point.y === active.last.y)) return

    if (active.tool === 'brush') {
      const width = active.panel === 'Sections' ? layout?.width : graphics?.tilemapWidth
      const height = active.panel === 'Sections' ? layout?.height : graphics?.tilemapHeight
      if (!width || !height) return
      paintIndices(
        active.panel,
        lineCells(width, height, active.last.x, active.last.y, point.x, point.y)
      )
    } else {
      setRectanglePreview({ panel: active.panel, from: active.from, to: point })
    }

    gesture.current = { ...active, last: point }
  }

  const endGesture = (): void => {
    const active = gesture.current
    if (active?.tool === 'rectangle') {
      const width = active.panel === 'Sections' ? layout?.width : graphics?.tilemapWidth
      const height = active.panel === 'Sections' ? layout?.height : graphics?.tilemapHeight
      if (width && height) {
        paintIndices(
          active.panel,
          rectangleCells(width, height, active.from.x, active.from.y, active.last.x, active.last.y)
        )
      }
    }
    gesture.current = null
    setRectanglePreview(null)
  }

  const abandonGesture = (): void => {
    gesture.current = null
    setRectanglePreview(null)
  }

  const stageEdits = async (): Promise<void> => {
    if (!layout || pending.size === 0) return
    setBusy(true)
    setWriteError(null)
    try {
      setStaged(
        await requireStudioApi().previewRegionCellEdit({
          sessionId,
          edits: [...pending].map(([index, sectionId]) => ({
            x: index % layout.width,
            y: Math.floor(index / layout.width),
            sectionId
          }))
        })
      )
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : 'Preparing the changes failed.')
    } finally {
      setBusy(false)
    }
  }

  const applyEdits = async (): Promise<void> => {
    if (!staged) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      setStaged(null)
      setPending(new Map())
      onReload()
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const hoveredSection = hover?.sectionId != null ? sectionsById.get(hover.sectionId) : undefined

  return (
    <div className="map-workspace">
      <div className="map-workspace-head">
        <span className="crud-breadcrumb">World / Region Map</span>
        {payload.issues.length ? (
          <span className="map-head-problem">
            {payload.issues[0].root} — {payload.issues[0].detail}
          </span>
        ) : null}
      </div>

      <div className="map-mode-bar">
        <div className="map-tools" role="group" aria-label="Region map tool">
          {REGION_MAP_TOOLS.map((candidate) => (
            <button
              aria-pressed={tool === candidate.id}
              className={tool === candidate.id ? 'map-tool map-tool--active' : 'map-tool'}
              key={candidate.id}
              onClick={() => setTool(candidate.id)}
              title={`${candidate.label} (${candidate.key})${candidate.id === 'fill' ? ' · hold ⌘/Ctrl to replace every matching cell' : ''}`}
              type="button"
            >
              {candidate.glyph}
            </button>
          ))}
        </div>
        <div className="map-mode-options">
          <label className="map-toggle">
            <input
              checked={showGrid}
              onChange={(event) => setShowGrid(event.target.checked)}
              type="checkbox"
            />
            Section grid
          </label>
          <label className="map-toggle">
            <input
              checked={showBounds}
              onChange={(event) => setShowBounds(event.target.checked)}
              type="checkbox"
            />
            Declared bounds
          </label>
          <label className="map-toggle">
            <input
              checked={dimArtwork}
              onChange={(event) => setDimArtwork(event.target.checked)}
              type="checkbox"
            />
            Dim artwork
          </label>
          <label className="map-toggle">
            <input
              checked={fullScreenblock}
              onChange={(event) => setFullScreenblock(event.target.checked)}
              type="checkbox"
            />
            Full 64×64 screenblock
          </label>
          <span className="overview-datum">
            {panel === 'Sections'
              ? selectedId == null
                ? 'Pick or choose a section to paint'
                : `Section ${selectedId} armed`
              : selectedTile == null
                ? 'Pick a tile to paint'
                : `Tile ${selectedTile} armed`}
          </span>
          <label className="map-toggle">
            Zoom
            <input
              max={6}
              min={1}
              onChange={(event) => setZoom(Number(event.target.value))}
              step={1}
              type="range"
              value={zoom}
            />
            <span>{zoom}×</span>
          </label>
          <button
            className="button button--quiet"
            onClick={() => {
              void requireStudioApi()
                .exportRegionMapBundle(sessionId)
                .then((saved) => {
                  if (saved.status === 'saved') setExportNote(`Saved ${saved.filePath}`)
                  else if (saved.status === 'unavailable') {
                    setExportNote(saved.reason || 'The export failed.')
                  } else setExportNote(null)
                })
                .catch((cause: unknown) => {
                  setExportNote(cause instanceof Error ? cause.message : 'The export failed.')
                })
            }}
            title="Save the background as a zip: composed PNG, tile sheet, raw tilemap, palette, and a lossless manifest"
            type="button"
          >
            Export bundle
          </button>
          {exportNote ? <span className="overview-datum">{exportNote}</span> : null}
        </div>
      </div>

      <div className="map-editor">
        <section className="map-stage">
          <div className="region-map-scroll">
            <canvas
              className="region-map-canvas"
              onContextMenu={(event) => {
                event.preventDefault()
                const point = pointAt(event)
                if (point) pickAt(panel, point)
              }}
              onMouseDown={beginGesture}
              onMouseLeave={() => {
                setHover(null)
                setArtHover(null)
                abandonGesture()
              }}
              onMouseMove={continueGesture}
              onMouseUp={endGesture}
              ref={canvasRef}
            />
          </div>

          {pending.size > 0 || staged || writeError ? (
            <div className="paint-bar">
              <span className="paint-bar-count">
                {staged
                  ? `${staged.changedByteCount} ${staged.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
                  : `${pending.size} ${pending.size === 1 ? 'cell' : 'cells'} reassigned`}
              </span>
              {writeError ? <span className="map-head-problem">{writeError}</span> : null}
              <div className="paint-bar-actions">
                {staged ? (
                  <button
                    className="button button--primary"
                    disabled={busy}
                    onClick={() => void applyEdits()}
                    type="button"
                  >
                    Apply
                  </button>
                ) : (
                  <button
                    className="button button--primary"
                    disabled={busy}
                    onClick={() => void stageEdits()}
                    type="button"
                  >
                    Prepare
                  </button>
                )}
                <button
                  className="button button--quiet"
                  disabled={busy}
                  onClick={() => {
                    setPending(new Map())
                    setStaged(null)
                    setWriteError(null)
                  }}
                  type="button"
                >
                  Discard
                </button>
              </div>
            </div>
          ) : null}

          <div className="map-statusbar">
            <span className="map-statusbar-identity">
              {graphics
                ? `${graphics.tileCount} tiles · ${graphics.tilemapWidth}×${graphics.tilemapHeight} tilemap · 8bpp affine`
                : 'No background graphics'}
            </span>
            <span>
              {panel === 'Sections'
                ? hover
                  ? `cell ${hover.x}, ${hover.y} · ${
                      hover.sectionId != null
                        ? `section ${hover.sectionId} · ${hoveredSection?.name || '(unnamed)'}`
                        : 'no section'
                    }`
                  : ''
                : artHover && artTilemap && graphics
                  ? `tilemap cell ${artHover.x}, ${artHover.y} · tile ${artTilemap[artHover.y * graphics.tilemapWidth + artHover.x]}`
                  : ''}
            </span>
          </div>
        </section>

        <InspectorHandle onResize={setInspectorWidth} width={inspectorWidth} />
        <aside className="map-inspector" style={{ width: inspectorWidth }}>
          <RegionMapInspector
            cellsById={cellsById}
            onReload={onReload}
            onSelect={setSelectedId}
            panel={panel}
            payload={payload}
            pendingArt={pendingArt}
            selectedId={selectedId}
            selectedTile={selectedTile}
            sessionId={sessionId}
            setPanel={(nextPanel) => {
              gesture.current = null
              setRectanglePreview(null)
              setHover(null)
              setArtHover(null)
              setPanel(nextPanel)
            }}
            setPendingArt={setPendingArt}
            setSelectedTile={setSelectedTile}
          />
        </aside>
      </div>
    </div>
  )
}

function RegionMapInspector({
  payload,
  selectedId,
  cellsById,
  onSelect,
  sessionId,
  onReload,
  panel,
  setPanel,
  pendingArt,
  setPendingArt,
  selectedTile,
  setSelectedTile
}: {
  readonly payload: RegionMapPayload
  readonly selectedId: number | null
  readonly cellsById: ReadonlyMap<number, readonly { x: number; y: number }[]>
  readonly onSelect: (id: number | null) => void
  readonly sessionId: string
  readonly onReload: () => void
  readonly panel: RegionMapPanel
  readonly setPanel: (panel: RegionMapPanel) => void
  readonly pendingArt: PendingArtwork
  readonly setPendingArt: (pending: PendingArtwork) => void
  readonly selectedTile: number | null
  readonly setSelectedTile: (tile: number | null) => void
}): React.JSX.Element {
  const selected = selectedId != null ? payload.sections.find((s) => s.id === selectedId) : null

  // Sections placed on the grid first, then the rest: the long tail is mostly
  // dungeon and special-area names that never appear on the map itself.
  const [filter, setFilter] = useState('')

  /**
   * Sections placed on the grid first, then the rest.
   *
   * The long tail is mostly dungeon and special-area names that never appear on
   * the map itself, so they are worth keeping but not worth showing first.
   */
  const ordered = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase()
    const matches = (section: RegionMapSectionSummary): boolean =>
      needle.length === 0 ||
      section.name.toLocaleLowerCase().includes(needle) ||
      String(section.id) === needle ||
      section.id.toString(16).toLowerCase() === needle.replace(/^0x/, '')

    const placed: RegionMapSectionSummary[] = []
    const unplaced: RegionMapSectionSummary[] = []
    for (const section of payload.sections) {
      if (!matches(section)) continue
      ;(cellsById.has(section.id) ? placed : unplaced).push(section)
    }
    return { placed, unplaced }
  }, [payload.sections, cellsById, filter])

  return (
    <div
      className={
        panel === 'Artwork'
          ? 'inspector-body inspector-body--region inspector-body--scrolls'
          : 'inspector-body inspector-body--region'
      }
    >
      <div className="map-view-tabs" role="tablist">
        {(['Sections', 'Artwork'] as const).map((candidate) => (
          <button
            aria-selected={panel === candidate}
            className={panel === candidate ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
            key={candidate}
            onClick={() => setPanel(candidate)}
            role="tab"
            type="button"
          >
            {candidate}
          </button>
        ))}
      </div>

      {panel === 'Artwork' ? (
        payload.graphics ? (
          <RegionArtworkPanel
            graphics={payload.graphics}
            onReload={onReload}
            pending={pendingArt}
            selectedTile={selectedTile}
            sessionId={sessionId}
            setPending={setPendingArt}
            setSelectedTile={setSelectedTile}
          />
        ) : (
          <p className="crud-command-note">
            This ROM has no readable region map background, so there is nothing to edit.
          </p>
        )
      ) : null}

      {panel === 'Sections' ? (
        <>
          {selected ? (
            <div className="region-selected">
              <span className="eyebrow">Selected section</span>
              <div className="field-grid">
                <Fact label="Name" value={selected.name || '(unnamed)'} />
                <Fact
                  label="ID"
                  value={`${selected.id} · 0x${selected.id.toString(16).toUpperCase()}`}
                />
                <Fact label="Declared origin" value={`${selected.x}, ${selected.y}`} />
                <Fact label="Declared size" value={`${selected.width} × ${selected.height}`} />
                <Fact label="Grid cells" value={`${cellsById.get(selected.id)?.length ?? 0}`} />
              </div>
              <StrayNote cells={cellsById.get(selected.id) ?? []} section={selected} />
              <SectionBounds
                key={selected.id}
                section={selected}
                sessionId={sessionId}
                onSaved={onReload}
              />
            </div>
          ) : (
            <p className="crud-command-note">Click a cell to inspect its MAPSEC value.</p>
          )}

          <label className="entity-search region-search">
            <span>⌕</span>
            <input
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter sections by name or id"
              value={filter}
            />
          </label>

          {/* One scrolling region for both groups. Two nested scroll boxes inside a
          panel that already scrolls made every list a few rows tall. */}
          <div className="region-section-list">
            <div className="region-section-head">On the map · {ordered.placed.length}</div>
            {ordered.placed.map((section) => (
              <SectionRow
                cellCount={cellsById.get(section.id)?.length ?? 0}
                key={section.id}
                onSelect={onSelect}
                section={section}
                selected={section.id === selectedId}
              />
            ))}

            <div className="region-section-head">
              Defined but not placed · {ordered.unplaced.length}
            </div>
            {ordered.unplaced.map((section) => (
              <SectionRow
                cellCount={0}
                key={section.id}
                onSelect={onSelect}
                section={section}
                selected={section.id === selectedId}
              />
            ))}

            {ordered.placed.length + ordered.unplaced.length === 0 ? (
              <p className="crud-command-note">No section matches that filter.</p>
            ) : null}
          </div>

          {payload.graphics ? (
            <details className="region-background">
              <summary>Background graphics</summary>
              <div className="field-grid">
                <Fact label="Tiles" value={`${payload.graphics.tileCount} × 8bpp`} />
                <Fact
                  label="Tilemap"
                  value={`${payload.graphics.tilemapWidth} × ${payload.graphics.tilemapHeight} × 1 byte`}
                />
                <Fact
                  label="Palette"
                  value={`${fromBase64(payload.graphics.paletteBase64).length / 2} colours @ ${payload.graphics.paletteBaseIndex}`}
                />
              </div>
              <PaletteStrip
                base={payload.graphics.paletteBaseIndex}
                palette={fromBase64(payload.graphics.paletteBase64)}
              />
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

function SectionRow({
  section,
  selected,
  cellCount,
  onSelect
}: {
  readonly section: RegionMapSectionSummary
  readonly selected: boolean
  readonly cellCount: number
  readonly onSelect: (id: number | null) => void
}): React.JSX.Element {
  return (
    <button
      className={selected ? 'entity-row entity-row--selected' : 'entity-row'}
      onClick={() => onSelect(selected ? null : section.id)}
      type="button"
    >
      <span>{section.name || `(section ${section.id})`}</span>
      <span className="overview-datum">
        {section.id}
        {cellCount > 0 ? ` · ${cellCount} cell${cellCount === 1 ? '' : 's'}` : ''}
      </span>
    </button>
  )
}

/**
 * Flags cells the grid assigns to a section outside its declared rectangle.
 *
 * Vanilla Emerald has four such cells. They are not errors — the cursor honours
 * the grid — but they are exactly the kind of disagreement this viewer exists
 * to make visible.
 */
function StrayNote({
  section,
  cells
}: {
  readonly section: RegionMapSectionSummary
  readonly cells: readonly { x: number; y: number }[]
}): React.JSX.Element | null {
  const strays = cells.filter(
    (cell) =>
      cell.x < section.x ||
      cell.x >= section.x + section.width ||
      cell.y < section.y ||
      cell.y >= section.y + section.height
  )
  if (strays.length === 0) return null

  return (
    <p className="map-note">
      {strays.length} grid cell{strays.length === 1 ? ' sits' : 's sit'} outside the declared bounds
      of this section ({strays.map((cell) => `${cell.x},${cell.y}`).join(' · ')}). The cursor
      follows the grid rather than the declared bounds.
    </p>
  )
}

function PaletteStrip({
  palette,
  base
}: {
  readonly palette: Uint8Array
  readonly base: number
}): React.JSX.Element {
  const colors: string[] = []
  for (let index = 0; index * 2 + 1 < palette.length; index += 1) {
    const raw = palette[index * 2] | (palette[index * 2 + 1] << 8)
    colors.push(
      `rgb(${scaleFiveBit(raw & 0x1f)}, ${scaleFiveBit((raw >>> 5) & 0x1f)}, ${scaleFiveBit((raw >>> 10) & 0x1f)})`
    )
  }

  return (
    <div className="palette-swatches region-palette-strip">
      {colors.map((css, index) => (
        <i key={index} style={{ background: css }} title={`BG palette index ${base + index}`} />
      ))}
    </div>
  )
}

/**
 * The rectangle the section table declares for a location.
 *
 * Not the same claim as the grid: the grid is what the cursor reads, and the
 * two can disagree — vanilla has four cells where they do. Editing this changes
 * what the *table* says, which is what any tool reading it will believe, while
 * the cursor keeps following the grid.
 */
function SectionBounds({
  section,
  sessionId,
  onSaved
}: {
  readonly section: RegionMapSectionSummary
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element {
  const [draft, setDraft] = useState({
    x: section.x,
    y: section.y,
    width: section.width,
    height: section.height
  })
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const changed =
    draft.x !== section.x ||
    draft.y !== section.y ||
    draft.width !== section.width ||
    draft.height !== section.height

  const stage = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setStaged(
        await requireStudioApi().previewRegionSectionEdit({
          sessionId,
          sectionId: section.id,
          ...draft
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the bounds failed.')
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
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the bounds failed.')
    } finally {
      setBusy(false)
    }
  }

  const field = (key: keyof typeof draft, label: string): React.JSX.Element => (
    <label className="event-field" key={key}>
      <span className="field-label">{label}</span>
      <input
        max={255}
        min={0}
        onChange={(event) => {
          setStaged(null)
          setDraft((current) => ({ ...current, [key]: Number(event.target.value) }))
        }}
        type="number"
        value={draft[key]}
      />
    </label>
  )

  return (
    <div className="event-editor">
      <span className="eyebrow">Declared bounds</span>
      <div className="event-editor-fields">
        {field('x', 'X')}
        {field('y', 'Y')}
        {field('width', 'Width')}
        {field('height', 'Height')}
      </div>

      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="event-editor-actions">
        <span className="overview-datum">
          {staged ? `${staged.changedByteCount} bytes ready` : ''}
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
            disabled={busy || !changed}
            onClick={() => void stage()}
            type="button"
          >
            Prepare
          </button>
        )}
      </div>
    </div>
  )
}
