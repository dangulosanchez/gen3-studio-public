import type { MapEventSummary, MapRender } from '@gen3/contracts'
import {
  composeMetatileRgba,
  decodeMapCell,
  METATILE_PIXELS,
  metatileBehaviorName
} from '@gen3/rom-maps'
import { decodeObjectSprites, spriteKey } from './object-sprites'
import { eventsAsDrafted, type EventDraft } from './event-draft'
import { sightLines, wanderBox } from './event-overlays'
import type { ObjectSpritePayload } from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  COLLISION_COLORS,
  elevationColor,
  EVENT_COLORS,
  regionColor,
  type HeightsOverlay,
  type HoveredCell,
  type MapViewMode
} from './overlays'
import type { LevelMap } from './elevation'
import { TERRAIN, terrainMismatch, terrainOf } from './terrain'
import {
  capacitiesOf,
  cellsOf,
  visibleCells,
  composeNeighbour,
  createMetatileReader,
  tilesetPairOf
} from './payload'
import {
  constrainLine,
  floodFill,
  lineStroke,
  matchingCells,
  patternFootprint,
  rectangleCells,
  squareCorner,
  type CellField,
  type MapTool,
  type PaintPattern,
  type PendingCell
} from './tools'
import { fitZoom, stepZoom, zoomAnchoredScroll } from './viewport'
import type { Cell, CellRect } from './event-workflow'

/**
 * A cell as it would look once the unapplied edits are written.
 *
 * The overlays draw from this rather than from the ROM, so painting a
 * permission shows immediately instead of after it is staged and applied.
 */
function pendingCell(
  cell: { metatileId: number; collision: number; elevation: number },
  pending: PendingCell | undefined
): { metatileId: number; collision: number; elevation: number } {
  if (!pending) return cell
  return {
    metatileId: pending.metatileId ?? cell.metatileId,
    collision: pending.collision ?? cell.collision,
    elevation: pending.elevation ?? cell.elevation
  }
}

interface MapCanvasProps {
  readonly render: MapRender
  readonly view: MapViewMode
  /** Colour per metatile for the Understanding view; null when it is off. */
  readonly senseColorOf?: ((metatileId: number) => string) | null
  /**
   * The ground grouped into areas, for the Levels view; null everywhere else.
   *
   * Passed in rather than derived here because the inspector's legend counts
   * the same regions, and both must be looking at the same grouping while a
   * gesture is still unsaved.
   */
  readonly levels: LevelMap | null
  readonly zoom: number
  readonly showGrid: boolean
  /** Edge bars marking where connections join. */
  readonly showConnections: boolean
  /** The connected maps themselves, composed and dimmed around this one. */
  readonly showNeighbours: boolean
  /**
   * Set while connections are being edited, which arms dragging a neighbour
   * along the edge it shares with this map. Absent everywhere else, so a
   * neighbour drawn for context cannot be moved by accident.
   */
  readonly onMoveConnection?: (index: number, offset: number) => void
  readonly showEvents: boolean
  /** The collision or elevation number on every tile, as the old tools showed it. */
  readonly showValues: boolean
  /** Pending edits, drawn over the composed map before they are saved. */
  readonly pendingEdits: ReadonlyMap<number, PendingCell>
  readonly painting: boolean
  readonly tool: MapTool
  /** Which packed field the current mode edits, and so what a fill matches. */
  readonly field: CellField
  readonly selectedEvent: { readonly kind: string; readonly index: number } | null
  /**
   * The event form's unapplied values.
   *
   * Drawn as though applied, so turning somebody or changing who they are is
   * visible before Apply rather than after it.
   */
  readonly eventDraft?: EventDraft | null
  /** Pictures for a sprite the draft chose that this map does not use. */
  readonly draftSprites?: readonly ObjectSpritePayload[]
  /**
   * What a gesture paints with, or null when this mode does not paint.
   *
   * The canvas needs the pattern's *size* — to know what a stamp covers and what
   * to draw under the cursor — and never looks at its contents. Deciding what
   * each cell becomes belongs to whoever owns the edit.
   */
  readonly pattern: PaintPattern | null
  readonly onHover: (cell: HoveredCell | null) => void
  /**
   * Cells a gesture selected, and the cell the pattern should repeat from.
   *
   * The caller decides what value each cell gets; see `tilePattern` for why the
   * origin travels with the selection rather than being assumed.
   */
  readonly onPaint: (
    cells: readonly number[],
    origin: { x: number; y: number },
    /**
     * Set for a straight line, which the history then names as one, and for a
     * fill, whose `start` is the square clicked.
     */
    gesture?: 'line' | 'fill',
    /**
     * Where the gesture began, when that is not `origin`: a rectangle tiles
     * from its top-left but was dragged from wherever the press was.
     */
    start?: { x: number; y: number }
  ) => void
  /**
   * The line being dragged, on every move, before the release paints it: the
   * cliff pen lays its pieces live from here.
   */
  readonly onLineDrag?: (cells: readonly number[], from: { x: number; y: number }) => void
  /** The rectangle being dragged, on every move, before the release paints it (the paint solver's preview). */
  readonly onRectangleDrag?: (cells: readonly number[]) => void
  /** A line or rectangle drag let go of without painting: it left the canvas. */
  readonly onDragAbandon?: () => void
  readonly onPick: (cell: HoveredCell) => void
  /** Set when the wheel or the fit control changed how close the view is. */
  readonly onZoom: (zoom: number) => void
  /** Incremented by the toolbar to ask for a zoom that shows the whole map. */
  readonly fitSignal: number
  /** A rectangle the select tool finished dragging, in cells. */
  readonly onSelectRegion: (from: { x: number; y: number }, to: { x: number; y: number }) => void
  readonly onSelectEvent: (event: { kind: string; index: number } | null) => void
  /** A warp double-clicked on the map, to be gone through. */
  readonly onFollowWarp?: (warp: MapEventSummary) => void
  /**
   * Everything a drag would carry, which is not the same as what the inspector
   * is showing: a range holds several, and the inspector still edits one.
   */
  readonly selectedEvents: readonly { kind: string; index: number }[]
  /** A range finished on the map, or one event, or nothing. */
  readonly onSelectEvents: (events: readonly { kind: string; index: number }[]) => void
  /**
   * An event dragged to a new cell.
   *
   * Moving one writes `x` and `y` into storage that already exists, so this is
   * unblocked in a way that *creating* one is not. The canvas reports where it
   * was dropped and nothing else; whoever owns the write decides what that costs.
   */
  /** Delete pressed with a selection, in Events mode. */
  readonly onRemoveEvents: (events: readonly { kind: string; index: number }[]) => void
  readonly onMoveEvents: (
    events: readonly { kind: string; index: number }[],
    by: { dx: number; dy: number }
  ) => void
  /** A cell pressed in Events mode, whatever stood on it — where a new event goes. */
  readonly onPressCell?: (cell: Cell) => void
  /**
   * A right-click's menu, at the pointer: always outside painting, and with ⌥
   * held while painting, where a plain right-click samples.
   */
  readonly onCellMenu?: (cell: Cell, at: { x: number; y: number }) => void
  /**
   * The part of the map on screen, in cells, or null when none of it is.
   *
   * Reported when it changes by a whole cell rather than on every scroll
   * event, so the Events panel's "In view" scope can follow the view without
   * re-rendering the workspace sixty times a second.
   */
  readonly onViewCells?: (view: CellRect | null) => void
  /** While Stairs is armed in Paint: where stairs would go, just went, or could not; null otherwise. */
  readonly heights?: HeightsOverlay | null
  /** Rough joins on the committed art (`readMapRoughJoins`), outlined faintly; null when not shown. */
  readonly rough?: readonly number[] | null
  /** Land a player cannot walk to (`readMapReach`), each area outlined round its edge; null when not shown. */
  readonly reach?: readonly { readonly squares: readonly number[] }[] | null
  /** A square to bring into view; `n` changes on every request, so the same square can be asked twice. */
  readonly focus?: { readonly index: number; readonly n: number } | null
}

export function MapCanvas({
  render,
  view,
  senseColorOf,
  levels,
  zoom,
  showGrid,
  showConnections,
  showNeighbours,
  onMoveConnection,
  showEvents,
  showValues,
  pendingEdits,
  painting,
  tool,
  field,
  pattern,
  selectedEvent,
  selectedEvents,
  onSelectEvents,
  eventDraft,
  draftSprites,
  onHover,
  onPaint,
  onLineDrag,
  onRectangleDrag,
  onDragAbandon,
  onPick,
  onSelectRegion,
  onSelectEvent,
  onFollowWarp,
  onMoveEvents,
  onRemoveEvents,
  onZoom,
  fitSignal,
  onPressCell,
  onCellMenu,
  onViewCells,
  heights,
  rough,
  reach,
  focus
}: MapCanvasProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  /** Where a rectangle drag began, in cells. */
  const dragOrigin = useRef<{ x: number; y: number } | null>(null)
  const [dragTo, setDragTo] = useState<{ x: number; y: number } | null>(null)
  /**
   * Which tool the in-flight drag is acting as.
   *
   * Not the armed tool: a ⌘-drag is a selection even though the brush is armed,
   * and the release has to know that. Reading the modifier again at mouseup
   * would let go of the key mid-drag and commit the wrong gesture.
   */
  const dragTool = useRef<MapTool>('brush')
  /** Shift is down, so a rectangle drag is square and a line drag is held to 45°. */
  const [squareDrag, setSquareDrag] = useState(false)
  // The line as it is dragged, for whoever lays it live (the cliff pen).
  useEffect(() => {
    const line = dragTool.current === 'line' && onLineDrag ? lineEnd() : null
    if (line) onLineDrag?.(strokeOfLine(line.from, line.to), line.from)
    const origin = dragOrigin.current
    if (dragTool.current === 'rectangle' && onRectangleDrag && origin && dragTo) {
      const corner = squareDrag
        ? squareCorner(render.width, render.height, origin.x, origin.y, dragTo.x, dragTo.y)
        : dragTo
      onRectangleDrag(
        rectangleCells(render.width, render.height, origin.x, origin.y, corner.x, corner.y)
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the drag's own state is the trigger
  }, [dragTo, squareDrag])
  /** Where the last brush stamp landed, for shift-click line painting. */
  const lastPaint = useRef<{ x: number; y: number } | null>(null)
  /**
   * The event being dragged and where it currently sits.
   *
   * Held as state rather than a ref because the canvas has to draw the marker at
   * the dragged position — an event that does not follow the pointer looks
   * broken, whatever it writes on release.
   */
  const [eventDrag, setEventDrag] = useState<{
    /** Everything the drag carries — one event, or a whole range. */
    readonly moving: readonly { kind: string; index: number }[]
    /** The cell pressed on, so the offset is measured from the pointer. */
    readonly from: { x: number; y: number }
    readonly dx: number
    readonly dy: number
  } | null>(null)

  /** Fast "is this one moving" for the draw loop, which asks per event. */
  const movingKeys = useMemo(
    () => new Set((eventDrag?.moving ?? []).map((one) => `${one.kind}:${one.index}`)),
    [eventDrag]
  )
  const selectedKeys = useMemo(
    () => new Set(selectedEvents.map((one) => `${one.kind}:${one.index}`)),
    [selectedEvents]
  )
  /**
   * The cell under the pointer, for the stamp outline.
   *
   * Deliberately not part of the drawing effect's inputs: the outline is a DOM
   * element over the canvas, so following the pointer costs a style update
   * rather than recomposing the map on every mouse move.
   */
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  /** Space is down, so a primary drag pans instead of painting. */
  const [spaceHeld, setSpaceHeld] = useState(false)

  const cells = useMemo(() => cellsOf(render), [render])
  /**
   * What the tools act on: the ROM's cells with unapplied strokes over them.
   *
   * Drawing already composited these; reading did not, so the eyedropper
   * sampled underneath fresh paint and fill flooded straight through it.
   */
  const shown = useMemo(() => visibleCells(cells, pendingEdits), [cells, pendingEdits])

  /**
   * One canvas per overworld sprite, drawn once and reused.
   *
   * Objects sharing a graphics id are common, and re-decoding a sprite per
   * object would redo the same work dozens of times per redraw.
   */
  const sprites = useMemo(
    () => decodeObjectSprites([...render.objectSprites, ...(draftSprites ?? [])]),
    [render.objectSprites, draftSprites]
  )

  /**
   * The events as the open form holds them, computed once.
   *
   * Every part of the canvas reads these — drawing, the selection box, hit
   * testing, and where a drag starts. Drawing alone used to read the draft
   * while the rest read the ROM, so typing new coordinates slid the sprite out
   * from under its own selection box and clicking the person you could see
   * deselected them.
   */
  /**
   * Whether a tile stops a trainer seeing past it.
   *
   * `CheckPathBetweenTrainerAndPlayer` gives up at the first collision on the
   * approach. This reads the collision layer only — the game also weighs
   * elevation transitions and directionally impassable metatiles, so a line
   * drawn to its full length is "nothing simple is in the way" rather than a
   * promise.
   */
  const blocksSight = useCallback(
    (x: number, y: number): boolean => {
      if (x < 0 || y < 0 || x >= render.width || y >= render.height) return true
      return decodeMapCell(cells[y * render.width + x]).collision !== 0
    },
    [cells, render.width, render.height]
  )

  const drawnEvents = useMemo(
    () => eventsAsDrafted(render.events, eventDraft ?? null, render.facingByMovementType),
    [render.events, eventDraft, render.facingByMovementType]
  )

  /**
   * The block behaviour of every metatile, for the views that read meaning
   * rather than numbers.
   *
   * Cached per metatile id rather than per square: a map reuses a few hundred
   * blocks across thousands of cells, and decoding the attribute each time
   * would redo the same lookup on every redraw.
   */
  const behaviorOf = useMemo(() => {
    if (view !== 'terrain') return null
    const metatileFor = createMetatileReader(render)
    const cache = new Map<number, string>()
    return (metatileId: number): string => {
      const held = cache.get(metatileId)
      if (held !== undefined) return held
      const metatile = metatileFor(metatileId)
      const name = metatile ? metatileBehaviorName(metatile.attributes.behavior) : ''
      cache.set(metatileId, name)
      return name
    }
  }, [view, render])

  /**
   * The composed map pixels.
   *
   * Kept separate from the overlays so toggling collision or elevation redraws
   * without recomposing thousands of metatiles.
   */
  const base = useMemo(() => {
    const pair = tilesetPairOf(render)
    const capacities = capacitiesOf(render)
    const metatileFor = createMetatileReader(render)

    const width = render.width * METATILE_PIXELS
    const height = render.height * METATILE_PIXELS
    const rgba = new Uint8ClampedArray(width * height * 4)
    const buffer = new Uint8Array(rgba.buffer)

    for (let y = 0; y < render.height; y += 1) {
      for (let x = 0; x < render.width; x += 1) {
        const metatile = metatileFor(decodeMapCell(cells[y * render.width + x]).metatileId)
        if (!metatile) continue
        composeMetatileRgba(
          metatile,
          pair,
          capacities,
          buffer,
          x * METATILE_PIXELS,
          y * METATILE_PIXELS,
          width
        )
      }
    }

    return new ImageData(rgba, width, height)
  }, [render, cells])

  /**
   * Connected maps, composed once and drawn dimmed around the open one.
   *
   * Each carries its own tilesets, so this cannot reuse the open map's.
   */
  /** The neighbour being dragged and the offset it currently shows. */
  const [movingConnection, setMovingConnection] = useState<{
    readonly index: number
    readonly offset: number
  } | null>(null)

  const neighbours = useMemo(() => {
    const composed: { index: number; direction: string; offset: number; image: ImageData }[] = []
    if (!showNeighbours) return composed

    for (const neighbour of render.neighbours) {
      const image = composeNeighbour(neighbour)
      if (!image) continue
      composed.push({
        index: neighbour.index,
        direction: neighbour.direction,
        // While one is being dragged its provisional offset is what draws, so
        // the seam moves under the pointer rather than after the release.
        offset:
          movingConnection?.index === neighbour.index ? movingConnection.offset : neighbour.offset,
        image
      })
    }

    return composed
  }, [render.neighbours, showNeighbours, movingConnection])

  /** Room the neighbours need beyond the map, so nothing is clipped. */
  const margin = useMemo(() => {
    let left = 0
    let top = 0
    let right = 0
    let bottom = 0

    for (const { direction, offset, image } of neighbours) {
      const shift = offset * METATILE_PIXELS
      if (direction === 'North') {
        top = Math.max(top, image.height)
        left = Math.max(left, -shift)
        right = Math.max(right, shift + image.width - render.width * METATILE_PIXELS)
      } else if (direction === 'South') {
        bottom = Math.max(bottom, image.height)
        left = Math.max(left, -shift)
        right = Math.max(right, shift + image.width - render.width * METATILE_PIXELS)
      } else if (direction === 'West') {
        left = Math.max(left, image.width)
        top = Math.max(top, -shift)
        bottom = Math.max(bottom, shift + image.height - render.height * METATILE_PIXELS)
      } else if (direction === 'East') {
        right = Math.max(right, image.width)
        top = Math.max(top, -shift)
        bottom = Math.max(bottom, shift + image.height - render.height * METATILE_PIXELS)
      }
    }

    return {
      left: Math.max(0, left),
      top: Math.max(0, top),
      right: Math.max(0, right),
      bottom: Math.max(0, bottom)
    }
  }, [neighbours, render.width, render.height])

  /**
   * Bring a newly selected event into view.
   *
   * Following a warp lands on its destination selected, which says nothing if
   * that door is off screen. Keyed on the selection alone: re-running on zoom
   * would drag the view back every time the wheel moved it away. Centres only
   * when the event is outside the viewport, so a click on the canvas stays put.
   */
  const selectedEventKey = selectedEvent ? `${selectedEvent.kind}:${selectedEvent.index}` : null
  useEffect(() => {
    const scroller = scrollRef.current
    const event = render.events.find((one) => `${one.kind}:${one.index}` === selectedEventKey)
    if (!scroller || !event) return
    const x = (margin.left + (event.x + 0.5) * METATILE_PIXELS) * zoom
    const y = (margin.top + (event.y + 0.5) * METATILE_PIXELS) * zoom
    const inside =
      x >= scroller.scrollLeft &&
      x <= scroller.scrollLeft + scroller.clientWidth &&
      y >= scroller.scrollTop &&
      y <= scroller.scrollTop + scroller.clientHeight
    if (inside) return
    scroller.scrollLeft = x - scroller.clientWidth / 2
    scroller.scrollTop = y - scroller.clientHeight / 2
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEventKey])

  /** A square asked for (the status bar's rough joins), centred. */
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || !focus) return
    scroller.scrollLeft =
      (margin.left + ((focus.index % render.width) + 0.5) * METATILE_PIXELS) * zoom -
      scroller.clientWidth / 2
    scroller.scrollTop =
      (margin.top + (Math.floor(focus.index / render.width) + 0.5) * METATILE_PIXELS) * zoom -
      scroller.clientHeight / 2
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    canvas.width = base.width + margin.left + margin.right
    canvas.height = base.height + margin.top + margin.bottom
    const context = canvas.getContext('2d')
    if (!context) return

    context.clearRect(0, 0, canvas.width, canvas.height)

    // Neighbours first, so the open map draws over any overlap.
    for (const { direction, offset, image } of neighbours) {
      const shift = offset * METATILE_PIXELS
      let x = margin.left
      let y = margin.top
      if (direction === 'North') {
        x += shift
        y -= image.height
      } else if (direction === 'South') {
        x += shift
        y += base.height
      } else if (direction === 'West') {
        x -= image.width
        y += shift
      } else if (direction === 'East') {
        x += base.width
        y += shift
      }
      context.putImageData(image, x, y)
    }

    // Dim them so the map being edited is unmistakable.
    if (neighbours.length > 0) {
      context.fillStyle = 'rgba(10, 12, 18, 0.5)'
      context.fillRect(0, 0, canvas.width, canvas.height)
    }

    context.putImageData(base, margin.left, margin.top)

    // Unsaved paint is composed on top rather than into the cached base, so
    // an edit shows immediately without recomposing the whole map.
    if (pendingEdits.size > 0) {
      const pair = tilesetPairOf(render)
      const capacities = capacitiesOf(render)
      const metatileFor = createMetatileReader(render)
      const scratch = new Uint8Array(METATILE_PIXELS * METATILE_PIXELS * 4)

      for (const [index, pending] of pendingEdits) {
        if (pending.metatileId === undefined) continue
        const metatile = metatileFor(pending.metatileId)
        if (!metatile) continue

        scratch.fill(0)
        composeMetatileRgba(metatile, pair, capacities, scratch)
        // putImageData ignores the context transform, so the margin reserved
        // for neighbours has to be added by hand, as it is for the base.
        context.putImageData(
          new ImageData(new Uint8ClampedArray(scratch), METATILE_PIXELS, METATILE_PIXELS),
          margin.left + (index % render.width) * METATILE_PIXELS,
          margin.top + Math.floor(index / render.width) * METATILE_PIXELS
        )
      }
    }

    context.save()
    context.translate(margin.left, margin.top)

    if (view !== 'map') {
      // Behavioural data is dimmed over the art so both stay readable.
      context.globalAlpha = 0.55
      for (let y = 0; y < render.height; y += 1) {
        for (let x = 0; x < render.width; x += 1) {
          const index = y * render.width + x
          const cell = pendingCell(decodeMapCell(cells[index]), pendingEdits.get(index))
          const region = levels ? (levels.regionAt[index] as number) : -1
          const color =
            view === 'collision'
              ? COLLISION_COLORS[cell.collision]
              : view === 'sense'
                ? (senseColorOf?.(cell.metatileId) ?? 'transparent')
                : view === 'terrain'
                  ? TERRAIN[
                      terrainOf({
                        collision: cell.collision,
                        elevation: cell.elevation,
                        behavior: behaviorOf ? behaviorOf(cell.metatileId) : ''
                      })
                    ].color
                  : view === 'levels'
                    ? // Nothing can stand here, so it is not part of any area. Left
                      // clear rather than coloured, so the areas are what you see.
                      region < 0
                      ? 'transparent'
                      : regionColor(region)
                    : elevationColor(cell.elevation)
          if (color === 'transparent') continue

          context.fillStyle = color
          context.fillRect(
            x * METATILE_PIXELS,
            y * METATILE_PIXELS,
            METATILE_PIXELS,
            METATILE_PIXELS
          )
        }
      }
      context.globalAlpha = 1

      // Squares whose block and permission disagree — water painted onto grass,
      // or a water block left at a walking level. Outlined rather than filled,
      // so the terrain colour underneath still reads: the point is "this one,
      // and it is still water", not "this one is something else".
      if (view === 'terrain' && behaviorOf) {
        context.save()
        context.strokeStyle = 'rgba(255, 92, 92, 0.95)'
        context.lineWidth = 2
        context.beginPath()
        for (let y = 0; y < render.height; y += 1) {
          for (let x = 0; x < render.width; x += 1) {
            const index = y * render.width + x
            const cell = pendingCell(decodeMapCell(cells[index]), pendingEdits.get(index))
            const wrong = terrainMismatch({
              collision: cell.collision,
              elevation: cell.elevation,
              behavior: behaviorOf(cell.metatileId)
            })
            if (wrong === null) continue
            context.rect(
              x * METATILE_PIXELS + 1,
              y * METATILE_PIXELS + 1,
              METATILE_PIXELS - 2,
              METATILE_PIXELS - 2
            )
          }
        }
        context.stroke()
        context.restore()
      }

      // Areas nothing in the grid leads to, struck through so they are visible
      // without being an accusation: a clean Emerald has 1,047 of these, two
      // thirds of them one or two squares of walkable ground behind scenery.
      // See `SEALED_IN_VANILLA`. It is worth seeing where they are; it is not
      // worth being warned about.
      if (levels) {
        context.save()
        context.strokeStyle = 'rgba(0, 0, 0, 0.55)'
        context.lineWidth = 1.5
        context.beginPath()
        for (const region of levels.regions) {
          if (!region.sealed) continue
          for (const index of region.cells) {
            const x = (index % render.width) * METATILE_PIXELS
            const y = Math.floor(index / render.width) * METATILE_PIXELS
            context.moveTo(x, y + METATILE_PIXELS)
            context.lineTo(x + METATILE_PIXELS, y)
          }
        }
        context.stroke()
        context.restore()
      }

      // The number on every tile, the way the old Windows tools showed it.
      // Below 2x the glyphs are smaller than a few screen pixels and would be
      // noise rather than information.
      if (showValues && zoom >= 2) {
        context.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.lineWidth = 2.5
        context.strokeStyle = 'rgba(0, 0, 0, 0.85)'
        context.fillStyle = '#ffffff'

        for (let y = 0; y < render.height; y += 1) {
          for (let x = 0; x < render.width; x += 1) {
            const index = y * render.width + x
            const cell = pendingCell(decodeMapCell(cells[index]), pendingEdits.get(index))
            const label = String(view === 'collision' ? cell.collision : cell.elevation)
            const centreX = x * METATILE_PIXELS + METATILE_PIXELS / 2
            const centreY = y * METATILE_PIXELS + METATILE_PIXELS / 2
            context.strokeText(label, centreX, centreY)
            context.fillText(label, centreX, centreY)
          }
        }
      }
    }

    // Rough joins: quieter than the problems above (thinner, fainter),
    // since they are a finish still to do rather than something wrong. Not on
    // a square already being repainted.
    if (rough?.length) {
      context.save()
      context.strokeStyle = 'rgba(255, 110, 110, 0.75)'
      context.lineWidth = 1.25
      context.beginPath()
      for (const index of rough) {
        if (pendingEdits.has(index)) continue
        context.rect(
          (index % render.width) * METATILE_PIXELS + 1.5,
          Math.floor(index / render.width) * METATILE_PIXELS + 1.5,
          METATILE_PIXELS - 3,
          METATILE_PIXELS - 3
        )
      }
      context.stroke()
      context.restore()
    }

    // Land nothing walks to: as quiet as the rough marks, in amber, which
    // reads on sea, grass and trees alike, and round each area's edge, not every
    // square, so a thousand squares read as one place.
    if (reach?.length) {
      context.save()
      context.strokeStyle = 'rgba(255, 196, 64, 0.9)'
      context.lineWidth = 1.25
      context.beginPath()
      const w = render.width
      for (const area of reach) {
        const inside = new Set(area.squares)
        for (const index of area.squares) {
          const x = (index % w) * METATILE_PIXELS
          const y = Math.floor(index / w) * METATILE_PIXELS
          const e = METATILE_PIXELS
          const col = index % w
          if (!inside.has(index - w)) {
            context.moveTo(x, y + 1.5)
            context.lineTo(x + e, y + 1.5)
          }
          if (!inside.has(index + w)) {
            context.moveTo(x, y + e - 1.5)
            context.lineTo(x + e, y + e - 1.5)
          }
          if (col === 0 || !inside.has(index - 1)) {
            context.moveTo(x + 1.5, y)
            context.lineTo(x + 1.5, y + e)
          }
          if (col === w - 1 || !inside.has(index + 1)) {
            context.moveTo(x + e - 1.5, y)
            context.lineTo(x + e - 1.5, y + e)
          }
        }
      }
      context.stroke()
      context.restore()
    }

    // Stairs, over any view: what the last gesture could not draw well,
    // outlined as the terrain mismatch is; stairs it just added, lit; and
    // where stairs would go on the hovered cliff, dashed.
    if (heights) {
      context.save()
      const square = (index: number): [number, number] => [
        (index % render.width) * METATILE_PIXELS,
        Math.floor(index / render.width) * METATILE_PIXELS
      ]
      context.strokeStyle = 'rgba(255, 92, 92, 0.95)'
      context.lineWidth = 2
      context.beginPath()
      for (const index of heights.outline) {
        const [x, y] = square(index)
        context.rect(x + 1, y + 1, METATILE_PIXELS - 2, METATILE_PIXELS - 2)
      }
      context.stroke()
      context.fillStyle = 'rgba(255, 214, 64, 0.38)'
      context.strokeStyle = 'rgba(255, 214, 64, 0.95)'
      for (const index of heights.highlight) {
        const [x, y] = square(index)
        context.fillRect(x, y, METATILE_PIXELS, METATILE_PIXELS)
        context.strokeRect(x + 1, y + 1, METATILE_PIXELS - 2, METATILE_PIXELS - 2)
      }
      context.setLineDash([3, 2])
      context.lineWidth = 1.5
      for (const index of heights.ghost) {
        const [x, y] = square(index)
        context.strokeRect(x + 1, y + 1, METATILE_PIXELS - 2, METATILE_PIXELS - 2)
      }
      context.restore()
    }

    if (showGrid) {
      // The canvas is drawn at native size and scaled by CSS, so a fixed line
      // width doubles in weight every time the zoom does. Thinning it as the
      // zoom grows keeps the rule looking the same on screen.
      const gridWidth = zoom >= 4 ? 1 : 2
      context.strokeStyle = 'rgba(255, 255, 255, 0.32)'
      context.lineWidth = gridWidth
      context.beginPath()
      for (let x = 1; x < render.width; x += 1) {
        context.moveTo(x * METATILE_PIXELS + 0.5, 0)
        context.lineTo(x * METATILE_PIXELS + 0.5, base.height)
      }
      for (let y = 1; y < render.height; y += 1) {
        context.moveTo(0, y * METATILE_PIXELS + 0.5)
        context.lineTo(base.width, y * METATILE_PIXELS + 0.5)
      }
      context.stroke()
    }

    // The line being dragged: every square the release will paint, from the same
    // `lineStroke` the release calls, so the preview is exactly what lands.
    const line =
      dragOrigin.current && dragTo && dragTool.current === 'line'
        ? {
            from: dragOrigin.current,
            to: squareDrag
              ? constrainLine(
                  render.width,
                  render.height,
                  dragOrigin.current.x,
                  dragOrigin.current.y,
                  dragTo.x,
                  dragTo.y
                )
              : dragTo
          }
        : null
    if (line) {
      const covered = lineStroke(
        render.width,
        render.height,
        pattern?.width ?? 1,
        pattern?.height ?? 1,
        line.from,
        line.to
      )
      context.fillStyle = 'rgba(74, 184, 224, 0.45)'
      context.strokeStyle = '#4ab8e0'
      context.lineWidth = 1
      for (const index of covered) {
        const left = (index % render.width) * METATILE_PIXELS
        const top = Math.floor(index / render.width) * METATILE_PIXELS
        context.fillRect(left, top, METATILE_PIXELS, METATILE_PIXELS)
        context.strokeRect(left + 0.5, top + 0.5, METATILE_PIXELS - 1, METATILE_PIXELS - 1)
      }
      const size = `${covered.length} ${covered.length === 1 ? 'square' : 'squares'}`
      context.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace'
      context.textAlign = 'left'
      context.textBaseline = 'bottom'
      const label = context.measureText(size)
      const labelX = line.to.x * METATILE_PIXELS + METATILE_PIXELS + 2
      const labelY = Math.max(14, line.to.y * METATILE_PIXELS)
      context.fillStyle = 'rgba(10, 12, 18, 0.82)'
      context.fillRect(labelX, labelY - 11, label.width + 8, 13)
      context.fillStyle = '#ffffff'
      context.fillText(size, labelX + 4, labelY)
    }

    // The rectangle being dragged, before it is committed on release. Drawn from
    // the same constrained corner the release will use, so what is previewed is
    // exactly what lands.
    if (dragOrigin.current && dragTo && !line) {
      const corner = squareDrag
        ? squareCorner(
            render.width,
            render.height,
            dragOrigin.current.x,
            dragOrigin.current.y,
            dragTo.x,
            dragTo.y
          )
        : dragTo
      const columns = Math.abs(corner.x - dragOrigin.current.x) + 1
      const rows = Math.abs(corner.y - dragOrigin.current.y) + 1
      const left = Math.min(dragOrigin.current.x, corner.x) * METATILE_PIXELS
      const top = Math.min(dragOrigin.current.y, corner.y) * METATILE_PIXELS
      const width = columns * METATILE_PIXELS
      const height = rows * METATILE_PIXELS

      const selecting = tool === 'select'
      context.fillStyle = selecting ? 'rgba(255, 255, 255, 0.12)' : 'rgba(74, 184, 224, 0.25)'
      context.fillRect(left, top, width, height)
      context.strokeStyle = selecting ? '#ffffff' : '#4ab8e0'
      context.lineWidth = 2
      if (selecting) context.setLineDash([6, 4])
      context.strokeRect(left + 1, top + 1, width - 2, height - 2)
      context.setLineDash([])

      // The size, on the drag itself. A mapper counting tiles is the commonest
      // reason to abandon a drag and start over, and the status bar is the
      // wrong place for it — it is nowhere near where you are looking.
      const size = `${columns} × ${rows}`
      context.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace'
      context.textAlign = 'left'
      context.textBaseline = 'bottom'
      const label = context.measureText(size)
      // Above the rectangle, unless it is against the top edge, in which case
      // it goes inside — it must never be drawn off the canvas.
      const labelY = top < 14 ? top + 14 : top - 3
      context.fillStyle = 'rgba(10, 12, 18, 0.82)'
      context.fillRect(left, labelY - 11, label.width + 8, 13)
      context.fillStyle = '#ffffff'
      context.fillText(size, left + 4, labelY)
    }

    if (showEvents) {
      // A filled square with a darker border reads at 1x, where a glyph would
      // be unreadable, and stays crisp when the canvas is scaled up.
      for (const event of drawnEvents) {
        const color = EVENT_COLORS[event.kind] ?? '#ffffff'
        // A dragged event is drawn where the pointer has it, not where the ROM
        // still says it is. Anything else looks broken regardless of what the
        // release writes.
        const dragged =
          eventDrag && movingKeys.has(`${event.kind}:${event.index}`) ? eventDrag : null
        const left = (event.x + (dragged?.dx ?? 0)) * METATILE_PIXELS
        const top = (event.y + (dragged?.dy ?? 0)) * METATILE_PIXELS

        // A range that is selected but not moving still has to be visible, or
        // there is no way to tell what a drag is about to pick up.
        if (
          !dragged &&
          selectedKeys.has(`${event.kind}:${event.index}`) &&
          selectedEvents.length > 1
        ) {
          context.strokeStyle = 'rgba(112, 255, 218, 0.9)'
          context.lineWidth = 1
          context.strokeRect(
            event.x * METATILE_PIXELS + 0.5,
            event.y * METATILE_PIXELS + 0.5,
            METATILE_PIXELS - 1,
            METATILE_PIXELS - 1
          )
        }

        if (dragged) {
          // Where it came from, so the size of the move is legible and so a drag
          // can be judged before it is committed.
          context.strokeStyle = 'rgba(255, 255, 255, 0.45)'
          context.lineWidth = 1
          context.setLineDash([3, 3])
          context.strokeRect(
            event.x * METATILE_PIXELS + 1.5,
            event.y * METATILE_PIXELS + 1.5,
            METATILE_PIXELS - 3,
            METATILE_PIXELS - 3
          )
          context.setLineDash([])
        }
        const sprite =
          event.graphicsId === null
            ? undefined
            : sprites.get(spriteKey(event.graphicsId, event.facing))

        if (sprite) {
          // Overworld sprites are taller than one metatile and stand on their
          // tile, so they are anchored to its bottom edge and centred on it.
          context.drawImage(
            sprite,
            left + (METATILE_PIXELS - sprite.width) / 2,
            top + METATILE_PIXELS - sprite.height
          )
          continue
        }

        context.globalAlpha = 0.75
        context.fillStyle = color
        context.fillRect(left + 2, top + 2, METATILE_PIXELS - 4, METATILE_PIXELS - 4)
        context.globalAlpha = 1
        context.strokeStyle = 'rgba(0, 0, 0, 0.65)'
        context.lineWidth = 1
        context.strokeRect(left + 2.5, top + 2.5, METATILE_PIXELS - 5, METATILE_PIXELS - 5)
      }

      // The selected event gets a box on its own tile, not around its sprite,
      // because the tile is what its coordinates name.
      const chosen = selectedEvent
        ? drawnEvents.find(
            (candidate) =>
              candidate.kind === selectedEvent.kind && candidate.index === selectedEvent.index
          )
        : undefined

      if (chosen) {
        const carried = eventDrag && movingKeys.has(`${chosen.kind}:${chosen.index}`)
        const at = carried
          ? { x: chosen.x + eventDrag.dx, y: chosen.y + eventDrag.dy }
          : { x: chosen.x, y: chosen.y }
        context.strokeStyle = '#ffffff'
        context.lineWidth = 2
        context.strokeRect(
          at.x * METATILE_PIXELS + 1,
          at.y * METATILE_PIXELS + 1,
          METATILE_PIXELS - 2,
          METATILE_PIXELS - 2
        )
        context.strokeStyle = 'rgba(0, 0, 0, 0.8)'
        context.lineWidth = 1
        context.strokeRect(
          at.x * METATILE_PIXELS + 2.5,
          at.y * METATILE_PIXELS + 2.5,
          METATILE_PIXELS - 5,
          METATILE_PIXELS - 5
        )
      }

      // What this person does, drawn where they stand: how far they wander and
      // how far they can see. One person at a time, deliberately — sight lines
      // and wander boxes over all 46 people on a busy map is a worse picture
      // than none, and the question is always about somebody in particular.
      const hovered = cursor
        ? drawnEvents.find(
            (candidate) =>
              candidate.kind === 'object' && candidate.x === cursor.x && candidate.y === cursor.y
          )
        : undefined
      const subject = hovered ?? chosen
      if (subject) {
        const drafted =
          eventDraft && eventDraft.kind === subject.kind && eventDraft.index === subject.index
            ? eventDraft.values
            : null

        const box = wanderBox(subject, drafted, render.movementTypeHasRange)
        if (box) {
          context.strokeStyle = 'rgba(255, 214, 102, 0.85)'
          context.lineWidth = 1
          context.setLineDash([4, 3])
          context.strokeRect(
            box.left * METATILE_PIXELS + 0.5,
            box.top * METATILE_PIXELS + 0.5,
            (box.right - box.left + 1) * METATILE_PIXELS - 1,
            (box.bottom - box.top + 1) * METATILE_PIXELS - 1
          )
          context.setLineDash([])
        }

        for (const line of sightLines(subject, drafted, blocksSight)) {
          for (const tile of line.tiles) {
            context.fillStyle = 'rgba(255, 96, 96, 0.28)'
            context.fillRect(
              tile.x * METATILE_PIXELS,
              tile.y * METATILE_PIXELS,
              METATILE_PIXELS,
              METATILE_PIXELS
            )
          }
          // Where the line stops short of its range, so "sees five tiles" and
          // "sees two tiles because of that tree" do not look the same.
          const last = line.tiles[line.tiles.length - 1]
          if (line.blocked && last) {
            context.strokeStyle = 'rgba(255, 96, 96, 0.9)'
            context.lineWidth = 2
            context.beginPath()
            const across = line.facing === 'north' || line.facing === 'south'
            const edgeX = last.x * METATILE_PIXELS
            const edgeY = last.y * METATILE_PIXELS + (line.facing === 'south' ? METATILE_PIXELS : 0)
            if (across) {
              context.moveTo(edgeX + 2, edgeY)
              context.lineTo(edgeX + METATILE_PIXELS - 2, edgeY)
            } else {
              const wallX =
                last.x * METATILE_PIXELS + (line.facing === 'east' ? METATILE_PIXELS : 0)
              context.moveTo(wallX, last.y * METATILE_PIXELS + 2)
              context.lineTo(wallX, last.y * METATILE_PIXELS + METATILE_PIXELS - 2)
            }
            context.stroke()
          }
        }
      }
    }

    if (showConnections) {
      // Each edge connection is drawn as a bar along the edge it joins,
      // shifted by its offset so its alignment with the map is visible.
      const thickness = 4
      context.globalAlpha = 0.9
      context.fillStyle = '#4ab8e0'

      for (const connection of render.connections) {
        if (!connection.isEdge) continue
        const shift = connection.offset * METATILE_PIXELS

        if (connection.directionLabel === 'North') {
          context.fillRect(shift, 0, base.width, thickness)
        } else if (connection.directionLabel === 'South') {
          context.fillRect(shift, base.height - thickness, base.width, thickness)
        } else if (connection.directionLabel === 'West') {
          context.fillRect(0, shift, thickness, base.height)
        } else if (connection.directionLabel === 'East') {
          context.fillRect(base.width - thickness, shift, thickness, base.height)
        }
      }
      context.globalAlpha = 1
    }

    context.restore()
  }, [
    levels,
    heights,
    rough,
    reach,
    behaviorOf,
    senseColorOf,
    base,
    view,
    zoom,
    selectedEvent,
    drawnEvents,
    eventDraft,
    cursor,
    blocksSight,
    showGrid,
    showConnections,
    showEvents,
    showValues,
    render,
    cells,
    sprites,
    pendingEdits,
    neighbours,
    margin,
    dragTo,
    eventDrag,
    movingKeys,
    selectedKeys,
    selectedEvents.length,
    squareDrag,
    tool,
    pattern
  ])

  /**
   * Fitting the whole map into the space available.
   *
   * Driven by a counter rather than a boolean because "fit" is an act, not a
   * state: asking for it twice should work twice, and nothing here should
   * re-fit on its own when the window is resized — the user chose that zoom.
   */
  const lastFit = useRef(fitSignal)
  useEffect(() => {
    if (fitSignal === lastFit.current) return
    lastFit.current = fitSignal

    const scroller = scrollRef.current
    const canvas = canvasRef.current
    if (!scroller || !canvas) return

    // The scroller's padding is not usable space, so it comes off both axes
    // before anything is asked to fit inside. The left side twice, not left
    // plus right: the right carries the overview's overscroll room while the
    // overview shows, and a map that fits has no overview to make room for.
    const style = getComputedStyle(scroller)
    const padX = 2 * parseFloat(style.paddingLeft)
    const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)

    onZoom(
      fitZoom(
        canvas.width,
        canvas.height,
        scroller.clientWidth - padX,
        scroller.clientHeight - padY
      )
    )
  }, [fitSignal, onZoom])

  const cellFromEvent = (event: React.MouseEvent<HTMLCanvasElement>): HoveredCell | null => {
    const canvas = canvasRef.current
    if (!canvas) return null

    // The canvas may be larger than the map when neighbours are shown, so
    // pointer positions are taken in canvas pixels and then offset.
    const bounds = canvas.getBoundingClientRect()
    const scale = canvas.width / bounds.width
    const canvasX = (event.clientX - bounds.left) * scale - margin.left
    const canvasY = (event.clientY - bounds.top) * scale - margin.top
    const x = Math.floor(canvasX / METATILE_PIXELS)
    const y = Math.floor(canvasY / METATILE_PIXELS)
    if (x < 0 || y < 0 || x >= render.width || y >= render.height) return null

    return { x, y, raw: shown[y * render.width + x] }
  }

  /**
   * Where each neighbour is drawn, in canvas pixels.
   *
   * The same arithmetic the drawing pass uses, kept beside it so a click lands
   * on what the eye sees rather than on a second opinion about where it is.
   */
  const neighbourRects = useMemo(
    () =>
      neighbours.map(({ index, direction, offset, image }) => {
        const shift = offset * METATILE_PIXELS
        let x = margin.left
        let y = margin.top
        if (direction === 'North') {
          x += shift
          y -= image.height
        } else if (direction === 'South') {
          x += shift
          y += base.height
        } else if (direction === 'West') {
          x -= image.width
          y += shift
        } else {
          x += base.width
          y += shift
        }
        return { index, direction, offset, x, y, width: image.width, height: image.height }
      }),
    [neighbours, margin.left, margin.top, base.width, base.height]
  )

  /** The neighbour under a pointer position, in canvas pixels. */
  const neighbourAt = (canvasX: number, canvasY: number): (typeof neighbourRects)[number] | null =>
    neighbourRects.find(
      (rect) =>
        canvasX >= rect.x &&
        canvasX < rect.x + rect.width &&
        canvasY >= rect.y &&
        canvasY < rect.y + rect.height
    ) ?? null

  /** A mouse position in canvas pixels, before any margin is taken off. */
  const canvasPoint = (event: {
    clientX: number
    clientY: number
  }): { x: number; y: number } | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const bounds = canvas.getBoundingClientRect()
    const scale = canvas.width / bounds.width
    return {
      x: (event.clientX - bounds.left) * scale,
      y: (event.clientY - bounds.top) * scale
    }
  }

  /**
   * Drag a neighbour along the edge it shares with this map.
   *
   * One axis only: a north or south neighbour slides sideways, an east or west
   * one slides up and down. The other direction is not a thing a connection
   * has — the offset is a single number — so letting the map follow the pointer
   * freely would promise something the format cannot keep.
   */
  const beginConnectionDrag = (
    event: { clientX: number; clientY: number },
    grabbed: { index: number; direction: string; offset: number }
  ): void => {
    const start = canvasPoint(event)
    if (!start) return
    const sideways = grabbed.direction === 'North' || grabbed.direction === 'South'
    let latest = grabbed.offset

    const move = (moved: MouseEvent): void => {
      const now = canvasPoint(moved)
      if (!now) return
      const travelled = sideways ? now.x - start.x : now.y - start.y
      latest = grabbed.offset + Math.round(travelled / METATILE_PIXELS)
      setMovingConnection({ index: grabbed.index, offset: latest })
    }

    const stop = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', stop)
      setMovingConnection(null)
      // Nothing to write when it comes to rest where it started, which is what
      // a click on a neighbour amounts to.
      if (latest !== grabbed.offset) onMoveConnection?.(grabbed.index, latest)
    }

    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', stop)
  }

  /** The cells one stamp of the pattern would cover, anchored at a cell. */
  const stampAt = (x: number, y: number): number[] =>
    tool === 'tidy'
      ? tidyAt(render.width, render.height, x, y)
      : pattern
        ? patternFootprint(pattern, render.width, render.height, x, y)
        : []

  /**
   * Starts whatever gesture the current tool is.
   *
   * Brush and fill act immediately; rectangle only records its origin and waits
   * for the release, so the drag can be seen and abandoned. Pick never edits.
   */
  /**
   * The tool this gesture acts as, which is not always the armed one.
   *
   * Modifiers are transient by construction: nothing here writes to `tool`, so
   * there is no previous tool to restore and no way to end up latched into a
   * mode you only meant to borrow for a second.
   *
   * - **Alt** samples, wherever you are and whatever is armed.
   * - **⌘/ctrl** reaches for the tool's counterpart: for everything that paints
   *   a shape that is Select, so a region can be lifted without leaving the
   *   brush. Fill is the exception — its counterpart is the *global* fill, so ⌘
   *   stays on fill and widens it instead.
   */
  const toolFor = (event: { altKey: boolean; metaKey: boolean; ctrlKey: boolean }): MapTool => {
    if (event.altKey) return 'picker'
    if ((event.metaKey || event.ctrlKey) && tool !== 'fill') return 'select'
    return tool
  }

  const beginGesture = (event: React.MouseEvent<HTMLCanvasElement>): void => {
    const cell = cellFromEvent(event)
    if (!cell) return
    const acting = toolFor(event)

    if (acting === 'picker') {
      onPick(cell)
      return
    }
    if (acting === 'select') {
      dragOrigin.current = { x: cell.x, y: cell.y }
      dragTool.current = 'select'
      setDragTo({ x: cell.x, y: cell.y })
      return
    }
    if (acting === 'tidy') {
      onPaint(stampAt(cell.x, cell.y), { x: cell.x, y: cell.y })
      return
    }
    if (acting === 'brush') {
      // Shift continues the last stroke as a straight line, as in Photoshop: the
      // Line tool's stroke from the last square painted to this one, one call,
      // so a material or a path kit plans it whole and a stamp steps along it.
      const from = lastPaint.current
      if (event.shiftKey && from) {
        onPaint(strokeOfLine(from, cell), from, 'line')
        lastPaint.current = { x: cell.x, y: cell.y }
        return
      }

      // A stamp is the pattern repeated over exactly its own footprint, which is
      // why a one-block brush and a sixteen-block one are the same call.
      onPaint(stampAt(cell.x, cell.y), { x: cell.x, y: cell.y })
      lastPaint.current = { x: cell.x, y: cell.y }
      return
    }
    if (acting === 'fill') {
      // Anchored at the map origin, so two fills of neighbouring regions line up
      // instead of each starting the pattern wherever it was clicked. With ⌘ the
      // fill stops being contiguous and becomes "every one of these on the map".
      const global = event.metaKey || event.ctrlKey
      const filled = global
        ? // What is on screen, unapplied paint included — the same grid the
          // contiguous fill reads, so ⌘ changes the reach and nothing else.
          matchingCells(shown, render.width, render.height, cell.x, cell.y, field)
        : floodFill(shown, render.width, render.height, cell.x, cell.y, field)
      onPaint(filled, { x: 0, y: 0 }, 'fill', { x: cell.x, y: cell.y })
      return
    }

    dragOrigin.current = { x: cell.x, y: cell.y }
    dragTool.current = acting
    setDragTo({ x: cell.x, y: cell.y })
  }

  /** A line's two ends as the release would paint them: Shift holds it to 45°. */
  function lineEnd(): { from: { x: number; y: number }; to: { x: number; y: number } } | null {
    const from = dragOrigin.current
    if (!from || !dragTo) return null
    const to = squareDrag
      ? constrainLine(render.width, render.height, from.x, from.y, dragTo.x, dragTo.y)
      : dragTo
    return { from, to }
  }

  /** The squares a line paints with whatever is held, tiled from `from`. */
  const strokeOfLine = (from: { x: number; y: number }, to: { x: number; y: number }): number[] =>
    lineStroke(render.width, render.height, pattern?.width ?? 1, pattern?.height ?? 1, from, to)

  /** Commits a dragged gesture on release; the rest have already acted. */
  const endGesture = (): void => {
    const origin = dragOrigin.current
    const acting = dragTool.current
    const line = acting === 'line' ? lineEnd() : null
    if (line) {
      // One call for the whole line, so a material or a path kit is one stroke
      // and the stamps land whole from the start.
      onPaint(strokeOfLine(line.from, line.to), line.from, 'line')
      lastPaint.current = line.to
    } else if (origin && dragTo) {
      const corner = squareDrag
        ? squareCorner(render.width, render.height, origin.x, origin.y, dragTo.x, dragTo.y)
        : dragTo

      if (acting === 'select') onSelectRegion(origin, corner)
      else {
        // From the rectangle's top-left rather than from where the drag started,
        // so dragging up-left tiles the same block as dragging down-right.
        onPaint(
          rectangleCells(render.width, render.height, origin.x, origin.y, corner.x, corner.y),
          { x: Math.min(origin.x, corner.x), y: Math.min(origin.y, corner.y) },
          undefined,
          origin
        )
      }
    }
    dragOrigin.current = null
    setDragTo(null)
    setSquareDrag(false)
  }

  /**
   * Wheel zoom, anchored on the pointer.
   *
   * Only with a modifier held. A bare wheel scrolls, which is what every other
   * scrollable surface does and what a trackpad's two fingers mean; macOS sends
   * a pinch gesture as ctrl+wheel, so pinch-to-zoom arrives here for free.
   */
  const onWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    if (!(event.ctrlKey || event.metaKey)) return
    const scroller = scrollRef.current
    if (!scroller) return

    event.preventDefault()
    const next = stepZoom(zoom, event.deltaY < 0 ? 1 : -1)
    if (next === zoom) return

    const bounds = scroller.getBoundingClientRect()
    const anchored = zoomAnchoredScroll(
      { left: scroller.scrollLeft, top: scroller.scrollTop },
      { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
      zoom,
      next
    )

    onZoom(next)
    // After the browser has laid the canvas out at its new size; setting it now
    // would be clamped against the old, smaller scroll extent.
    requestAnimationFrame(() => {
      scroller.scrollLeft = anchored.left
      scroller.scrollTop = anchored.top
    })
  }

  /**
   * Middle-drag panning.
   *
   * Listeners go on the window rather than the canvas so a pan that leaves the
   * map keeps panning — releasing outside is how a drag usually ends when you
   * are dragging *because* you ran out of room.
   */
  const beginPan = (event: React.MouseEvent<HTMLElement>): void => {
    const scroller = scrollRef.current
    if (!scroller) return

    event.preventDefault()
    const from = { x: event.clientX, y: event.clientY }
    const scroll = { left: scroller.scrollLeft, top: scroller.scrollTop }
    scroller.classList.add('map-canvas-scroll--panning')

    const move = (moved: MouseEvent): void => {
      scroller.scrollLeft = scroll.left - (moved.clientX - from.x)
      scroller.scrollTop = scroll.top - (moved.clientY - from.y)
    }
    const stop = (): void => {
      scroller.classList.remove('map-canvas-scroll--panning')
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', stop)
    }

    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', stop)
  }

  /**
   * Abandoning a gesture with the keyboard.
   *
   * A drag could already be cancelled by leaving the canvas, which is a strange
   * thing to have to do on purpose. Escape is what everything else uses.
   */
  useEffect(() => {
    const abandon = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || dragOrigin.current === null) return
      dragOrigin.current = null
      setDragTo(null)
    }

    window.addEventListener('keydown', abandon)
    return () => window.removeEventListener('keydown', abandon)
  }, [])

  /**
   * Nudging the selection with the arrow keys.
   *
   * Dragging is fine for "somewhere over there" and poor for "one tile left",
   * which is most of placing a person against a doorway. Moves whatever a drag
   * would move, so it works on a range as readily as on one event.
   *
   * Ignored while a field has focus, or the arrow keys would move people
   * around the map while somebody is editing a number in the inspector.
   */
  useEffect(() => {
    if (!showEvents || selectedEvents.length === 0) return undefined

    const STEPS: Readonly<Record<string, { dx: number; dy: number }>> = {
      ArrowLeft: { dx: -1, dy: 0 },
      ArrowRight: { dx: 1, dy: 0 },
      ArrowUp: { dx: 0, dy: -1 },
      ArrowDown: { dx: 0, dy: 1 }
    }

    const nudge = (event: KeyboardEvent): void => {
      const step = STEPS[event.key]
      const removing = event.key === 'Delete' || event.key === 'Backspace'
      if ((!step && !removing) || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return
      }
      event.preventDefault()
      if (removing) onRemoveEvents(selectedEvents)
      else if (step) onMoveEvents(selectedEvents, step)
    }

    window.addEventListener('keydown', nudge)
    return () => window.removeEventListener('keydown', nudge)
  }, [showEvents, selectedEvents, onMoveEvents, onRemoveEvents])

  /**
   * Space held turns the whole canvas into a pan surface.
   *
   * The other half of middle-drag, for anyone whose pointing device has no
   * middle button — which is every trackpad. Held rather than toggled, so it
   * cannot be left on by accident.
   */
  useEffect(() => {
    const down = (event: KeyboardEvent): void => {
      if (event.code !== 'Space' || event.repeat) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      // Otherwise space scrolls the pane out from under the map.
      event.preventDefault()
      setSpaceHeld(true)
    }
    const up = (event: KeyboardEvent): void => {
      if (event.code === 'Space') setSpaceHeld(false)
    }
    // A window that loses focus mid-hold never sees the keyup, and the canvas
    // would stay in pan mode until space was pressed and released again.
    const blur = (): void => setSpaceHeld(false)

    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [])

  /**
   * Picks the event on a tile, preferring people over the flatter markers, and
   * arms a drag for whatever it picked.
   *
   * Selecting and dragging are the same gesture on purpose: a click that moves
   * nowhere is a selection, and one that moves is a move. Requiring a modifier
   * or a separate tool to move something you can already see and click would be
   * a mode for no reason.
   */
  const selectAt = (mouse: React.MouseEvent<HTMLCanvasElement>): void => {
    const cell = cellFromEvent(mouse)
    if (!cell) return
    onPressCell?.({ x: cell.x, y: cell.y })

    // Drafted positions, so clicking the person you can see selects them.
    const here = drawnEvents.filter((candidate) => candidate.x === cell.x && candidate.y === cell.y)
    const preferred = here.find((candidate) => candidate.kind === 'object') ?? here[0]

    if (!preferred) {
      // Empty ground starts a range. Nothing is deselected yet: a drag that
      // turns out to be a range would have thrown away the selection it was
      // about to replace, and a click that selects nothing does that on
      // release instead.
      dragOrigin.current = { x: cell.x, y: cell.y }
      setDragTo({ x: cell.x, y: cell.y })
      return
    }

    // Pressing inside a range picks up the whole range; pressing outside one
    // replaces it. Same rule every canvas uses, and it means a range can be
    // dragged from any of its members without a modifier.
    const inRange = selectedKeys.has(`${preferred.kind}:${preferred.index}`)
    const moving = inRange ? selectedEvents : [{ kind: preferred.kind, index: preferred.index }]
    if (!inRange) onSelectEvents(moving)
    onSelectEvent({ kind: preferred.kind, index: preferred.index })
    setEventDrag({ moving, from: { x: cell.x, y: cell.y }, dx: 0, dy: 0 })
  }

  /**
   * Turns the rectangle just dragged over empty ground into a selection.
   *
   * A rectangle that caught nothing clears the selection, which is the same
   * answer a click on empty ground gives — and is why the press did not clear
   * it: a drag that turns out to be a range must not first throw away what it
   * is replacing, in case it catches nothing and the person meant the drag.
   */
  const endEventRange = (): void => {
    const origin = dragOrigin.current
    dragOrigin.current = null
    setDragTo(null)
    // A release with no press behind it leaves the selection alone. The press
    // on a person records its drag in state, and a release in the same tick
    // — a harness's synthetic click, or a fast enough real one — still reads
    // the state from before it, lands here, and used to deselect the very
    // person just clicked. The drag it missed is tidied by the next move.
    if (!origin) return
    // The press set `dragTo` to its own cell, but that is state too; read
    // the origin as the release point when the render has not caught up.
    const to = dragTo ?? origin

    const left = Math.min(origin.x, to.x)
    const right = Math.max(origin.x, to.x)
    const top = Math.min(origin.y, to.y)
    const bottom = Math.max(origin.y, to.y)
    const caught = drawnEvents
      .filter(
        (candidate) =>
          candidate.x >= left && candidate.x <= right && candidate.y >= top && candidate.y <= bottom
      )
      .map((candidate) => ({ kind: candidate.kind, index: candidate.index }))

    onSelectEvents(caught)
    // The inspector keeps editing one thing; the first of the range is as good
    // an answer as any and better than blanking it.
    onSelectEvent(caught[0] ?? null)
  }

  /** Commits an event drag, or discards it when nothing moved. */
  const endEventDrag = (): void => {
    if (!eventDrag) return
    if (eventDrag.dx !== 0 || eventDrag.dy !== 0) {
      onMoveEvents(eventDrag.moving, { dx: eventDrag.dx, dy: eventDrag.dy })
    }
    setEventDrag(null)
  }

  const surfaceWidth = base.width + margin.left + margin.right
  const surfaceHeight = base.height + margin.top + margin.bottom

  /**
   * Which cells the scroller shows, measured from the two boxes on screen
   * rather than from scroll offsets, so the scroller's padding and a zoom
   * still being laid out cannot make it disagree with what the eye sees.
   */
  const lastView = useRef('')
  const reportView = useCallback((): void => {
    const scroller = scrollRef.current
    const canvas = canvasRef.current
    if (!onViewCells || !scroller || !canvas) return
    const outer = scroller.getBoundingClientRect()
    const inner = canvas.getBoundingClientRect()
    if (inner.width === 0 || inner.height === 0) return
    const scale = canvas.width / inner.width
    const cellAt = (client: number, start: number, offset: number): number =>
      Math.floor(((client - start) * scale - offset) / METATILE_PIXELS)
    const left = Math.max(0, cellAt(Math.max(outer.left, inner.left), inner.left, margin.left))
    const top = Math.max(0, cellAt(Math.max(outer.top, inner.top), inner.top, margin.top))
    const right = Math.min(
      render.width - 1,
      cellAt(Math.min(outer.left + scroller.clientWidth, inner.right) - 1, inner.left, margin.left)
    )
    const bottom = Math.min(
      render.height - 1,
      cellAt(Math.min(outer.top + scroller.clientHeight, inner.bottom) - 1, inner.top, margin.top)
    )
    const view = right < left || bottom < top ? null : { left, top, right, bottom }
    const said = JSON.stringify(view)
    if (said === lastView.current) return
    lastView.current = said
    onViewCells(view)
  }, [onViewCells, margin.left, margin.top, render.width, render.height])

  // After every layout that can move the view: a zoom, a different map, the
  // neighbours' margin, and the scroller itself being resized with the window.
  useEffect(() => {
    reportView()
    const scroller = scrollRef.current
    if (!scroller) return undefined
    const observer = new ResizeObserver(() => reportView())
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [reportView, zoom])

  return (
    <div className="map-canvas-scroll" onScroll={reportView} onWheel={onWheel} ref={scrollRef}>
      <div
        className="map-canvas-frame"
        style={{ width: surfaceWidth * zoom, height: surfaceHeight * zoom }}
      >
        <canvas
          className={
            spaceHeld
              ? 'map-canvas map-canvas--panning'
              : painting
                ? 'map-canvas map-canvas--painting'
                : showEvents
                  ? 'map-canvas map-canvas--events'
                  : 'map-canvas'
          }
          onContextMenu={(event) => {
            // Right-click samples, the way it does in every tile editor ever
            // made. Crucially it does *not* change the armed tool: sampling is
            // something you do in the middle of painting, not instead of it.
            event.preventDefault()
            const cell = cellFromEvent(event)
            if (cell && onCellMenu && (!painting || event.altKey))
              onCellMenu(cell, { x: event.clientX, y: event.clientY })
            else if (cell && painting) onPick(cell)
          }}
          onDoubleClick={(event) => {
            // The canvas twin of a warp row's Go: a door you can see is the one
            // you want to walk through, without finding its row first.
            if (!showEvents || painting || !onFollowWarp) return
            const cell = cellFromEvent(event)
            const warp =
              cell &&
              drawnEvents.find((one) => one.kind === 'warp' && one.x === cell.x && one.y === cell.y)
            if (warp && warp.destination) onFollowWarp(warp)
          }}
          onMouseDown={(event) => {
            // Middle button pans in every mode: getting somewhere else on the
            // map is not an edit and must not depend on which tool is armed.
            // Space held does the same for devices with no middle button.
            if (event.button === 1 || (event.button === 0 && spaceHeld)) {
              beginPan(event)
              return
            }
            if (event.button !== 0) return
            // Dragging a neighbour sets the offset it joins at. It comes before
            // the mode's own gesture because a neighbour is drawn outside this
            // map, where painting has nothing to act on anyway.
            if (onMoveConnection) {
              const at = canvasPoint(event)
              const grabbed = at && neighbourAt(at.x, at.y)
              if (grabbed) {
                event.preventDefault()
                beginConnectionDrag(event, grabbed)
                return
              }
            }
            // The mode decides what a click means; `painting` is that decision
            // already made upstream. Selecting an event is only offered when the
            // markers are actually on screen, so a click never picks something
            // invisible.
            if (painting) beginGesture(event)
            else if (showEvents) selectAt(event)
          }}
          onMouseLeave={() => {
            onHover(null)
            setCursor(null)
            // Committed rather than abandoned: the drop happened on a cell the
            // user could see, and the pointer merely kept going afterwards.
            endEventDrag()
            // A drag that leaves the canvas is abandoned rather than committed at
            // whatever cell the pointer happened to exit through.
            if (
              dragOrigin.current &&
              (dragTool.current === 'line' || dragTool.current === 'rectangle')
            )
              onDragAbandon?.()
            dragOrigin.current = null
            setDragTo(null)
          }}
          onMouseMove={(event) => {
            const cell = cellFromEvent(event)
            onHover(cell)
            setCursor(cell ? { x: cell.x, y: cell.y } : null)

            if (eventDrag) {
              // Only while the button is still down. Losing the mouseup outside
              // the canvas would otherwise leave an event stuck to the pointer.
              if (!(event.buttons & 1)) {
                endEventDrag()
                return
              }
              const dx = cell ? cell.x - eventDrag.from.x : eventDrag.dx
              const dy = cell ? cell.y - eventDrag.from.y : eventDrag.dy
              if (dx !== eventDrag.dx || dy !== eventDrag.dy) {
                setEventDrag({ ...eventDrag, dx, dy })
              }
              return
            }

            // A range being dragged out over the events, which is not painting.
            if (!painting) {
              if (dragOrigin.current && cell) setDragTo({ x: cell.x, y: cell.y })
              return
            }

            if (dragOrigin.current) {
              if (cell) setDragTo({ x: cell.x, y: cell.y })
              // Read live rather than latched at mousedown: shift is usually
              // pressed *during* a drag, once you can see it is nearly square.
              setSquareDrag(event.shiftKey)
              return
            }
            // Buttons is a bitmask; 1 is the primary button still held. Only the
            // brush repeats while dragging — a fill that re-ran per cell would
            // flood the map several thousand times.
            const scrubbing = toolFor(event)
            if ((scrubbing === 'brush' || scrubbing === 'tidy') && event.buttons & 1 && cell) {
              onPaint(stampAt(cell.x, cell.y), { x: cell.x, y: cell.y })
              lastPaint.current = { x: cell.x, y: cell.y }
            }
          }}
          onMouseUp={() => {
            if (painting) {
              endGesture()
              return
            }
            if (eventDrag) {
              endEventDrag()
              return
            }
            endEventRange()
          }}
          // Where the map starts inside the neighbours' margin, for the overview.
          data-map-left={margin.left}
          data-map-top={margin.top}
          ref={canvasRef}
          style={{ width: surfaceWidth * zoom, height: surfaceHeight * zoom }}
        />

        {/* Where a stamp would land. Only for the brush: every other tool draws
            its own shape as it is dragged, and the rectangle would be two
            outlines saying different things. */}
        {painting && cursor && tool === 'tidy' && !spaceHeld ? (
          <div
            className="map-cursor"
            style={{
              left: (margin.left + (cursor.x - TIDY_REACH) * METATILE_PIXELS) * zoom,
              top: (margin.top + (cursor.y - TIDY_REACH) * METATILE_PIXELS) * zoom,
              width: (TIDY_REACH * 2 + 1) * METATILE_PIXELS * zoom,
              height: (TIDY_REACH * 2 + 1) * METATILE_PIXELS * zoom
            }}
          />
        ) : null}
        {painting && pattern && cursor && (tool === 'brush' || tool === 'line') && !spaceHeld ? (
          <div
            className="map-cursor"
            style={{
              left: (margin.left + cursor.x * METATILE_PIXELS) * zoom,
              top: (margin.top + cursor.y * METATILE_PIXELS) * zoom,
              width: pattern.width * METATILE_PIXELS * zoom,
              height: pattern.height * METATILE_PIXELS * zoom
            }}
          />
        ) : null}
      </div>
    </div>
  )
}

/** How far the Tidy brush reaches from the pointer: a 3×3 scrub. */
const TIDY_REACH = 1

/** The squares a Tidy scrub covers round (x, y), clipped to the map. */
function tidyAt(width: number, height: number, x: number, y: number): number[] {
  const out: number[] = []
  for (let dy = -TIDY_REACH; dy <= TIDY_REACH; dy += 1)
    for (let dx = -TIDY_REACH; dx <= TIDY_REACH; dx += 1)
      if (x + dx >= 0 && y + dy >= 0 && x + dx < width && y + dy < height)
        out.push((y + dy) * width + x + dx)
  return out
}
