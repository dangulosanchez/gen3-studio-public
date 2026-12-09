import type {
  ChangeSetPreview,
  EventMovesRequest,
  HistoryState,
  MapList,
  MapRender,
  MapSummary
} from '@gen3/contracts'
import React, { useCallback, useEffect, useRef, useState, useMemo } from 'react'
import { requireStudioApi } from '../studio-api'
import { MapCanvas } from './MapCanvas'
import { MapMinimap } from './MapMinimap'
import { InspectorHandle } from './InspectorHandle'
import { MapInspector } from './MapInspector'
import type {
  OpenCreatorDraftRequest,
  OpenPoryRequest,
  OpenScriptRequest
} from '../shell/script-target'
import { MapTree } from './MapTree'
import { NewMapDialog } from './NewMapDialog'
import { TilesStage } from './TilesView'
import {
  blockedTitle,
  followWarp,
  heightsTitle,
  mapKey,
  mapLabel,
  moveTitle,
  paintTitle,
  placeTitle,
  tidyTitle,
  type SelectedEvent
} from './map-identity'
import type { EventDraft } from './event-draft'
import {
  dismissWalls,
  mapToReopen,
  readDismissedWalls,
  readWorkspaceMemory,
  writeWorkspaceMemory
} from './workspace-memory'
import { PaintNote } from './PaintNote'
import { sessionValue, setSessionValue, useSessionState } from '../shell/session-state'
import type {
  MapHeights,
  MapHeightsGesture,
  MapTileSense,
  ObjectSpritePayload,
  TilesetSense
} from '@gen3/contracts'
import {
  MAP_MODES,
  modeDefinition,
  type MapMode,
  type MapViewPreferences,
  type ViewOption
} from './modes'
import { paintsElevation, paintsTerrain, type HeightsOverlay, type HoveredCell } from './overlays'
import {
  TERRAIN,
  TERRAIN_BRUSHES,
  summariseTerrain,
  terrainMismatch,
  terrainOf,
  type TerrainKind
} from './terrain'
import { findLevelRegions, markWarpedRegions } from './elevation'
import {
  composeMetatileRgba,
  decodeMapCell,
  makeAutotiler,
  metatileBehaviorName,
  METATILE_PIXELS,
  planPaintPermissions,
  planTidy,
  walkableWalls,
  type MaterialEdit,
  type PieceSet,
  type paintSolver
} from '@gen3/rom-maps'
import { capacitiesOf, cellsOf, createMetatileReader, tilesetPairOf, visibleCells } from './payload'
import {
  brushMaterials,
  cliffPenEdits,
  cliffPenOf,
  coastOf,
  describeSense,
  brushSquares,
  fixShapeEdits,
  kitOfBlock,
  materialStroke,
  pathKitBrushes,
  sameBrush,
  senseLegend,
  senseLookup,
  sketchFill,
  useMapTileSense,
  useRoughJoins,
  useMapReach,
  reachLabel,
  areaCentre,
  type MaterialBrush,
  type SenseCell
} from './tile-sense-view'
import {
  feedBrush,
  replaceStroke,
  solverApplies,
  solverBrushAt,
  solverClass,
  solverTable,
  type PaintSolverContext,
  startStroke,
  strokeEdits
} from './paint-solver-view'
import {
  isSingle,
  MAP_TOOLS,
  patternFromRegion,
  restrictPattern,
  singlePattern,
  tilePattern,
  type CellField,
  type MapTool,
  type PaintPattern,
  type PendingCell
} from './tools'
import { MirrorButtons, type MetatileSelection } from './MetatilePicker'
import { mirrorPattern, twinTableOf, type MirrorAxis } from './mirror'
import { nearestStep, stepZoom, ZOOM_STEPS } from './viewport'
import { StoryExportDialog } from './StoryExportDialog'
import { MapHelp } from './MapHelp'
import { MapResizeDialog } from './MapResizeDialog'
import { PlayFromHereMenu } from './PlayFromHere'
import type { Cell, CellRect } from './event-workflow'

interface MapWorkspaceProps {
  readonly documentVersion: number
  readonly historyVersion: number
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  readonly sessionId: string | null
  /**
   * Hands an event's script to the Script Debugger.
   *
   * Optional because the workspace also mounts detached into its own window,
   * where there is no other editor to switch to. The viewer keeps its own
   * expand overlay when this is absent.
   */
  readonly onEditInCreator?: OpenCreatorDraftRequest
  readonly onOpenScript?: OpenScriptRequest
  /** Opens a project event's poryscript in the Scripts workspace. Absent when detached. */
  readonly onOpenPory?: OpenPoryRequest
  /** Jumps to the Region Map workspace with a section armed. Absent when detached. */
  readonly onEditRegionPlacement?: (sectionId: number) => void
  /**
   * A map to open on arrival, as `group.number`.
   *
   * The palette can now find a map by name, and a catalogue editor lands on
   * its own record from a search box this workspace does not have. Read where
   * the remembered map is read, rather than applied by an effect: choosing the
   * map as the list arrives is one decision made once, and an effect that
   * selected afterwards would be a second render and a visible jump.
   */
  readonly openAt?: string
  /**
   * The shell's Explorer, which ⌘B folds away while mapping. Its own state,
   * lent, not a copy: the activity bar's ◇ and this workspace must never
   * disagree about whether it is open. Absent when detached, where there is no
   * Explorer to fold.
   */
  readonly explorer?: {
    readonly expanded: boolean
    readonly setExpanded: (expanded: boolean) => void
  }
}

/**
 * Whether the map workspace folded the Explorer away, for the life of the
 * window — the same span as the shell's own collapse state, which is not
 * written to disk either.
 */
const FOCUS_KEY = 'map.focus'

const OPTION_LABELS: Readonly<Record<ViewOption, string>> = {
  grid: 'Grid',
  events: 'Events',
  connections: 'Edges',
  neighbours: 'Neighbours',
  values: 'Values',
  marks: 'Marks'
}

/**
 * One key per tool, unmodified.
 *
 * The letters are the ones muscle memory already holds from other editors:
 * `b`rush, `l`ine, `f`ill, `r`ectangle, `e`yedropper, `s`elect. `e` rather than
 * `p` for the picker for the same reason — it is the eyedropper everywhere else.
 */
const TOOL_SHORTCUTS: Readonly<Record<string, MapTool | undefined>> = {
  b: 'brush',
  l: 'line',
  f: 'fill',
  r: 'rectangle',
  e: 'picker',
  s: 'select',
  t: 'tidy'
}

const OPTION_KEYS: Readonly<Record<ViewOption, keyof MapViewPreferences>> = {
  grid: 'showGrid',
  events: 'showEvents',
  connections: 'showConnections',
  neighbours: 'showNeighbours',
  values: 'showValues',
  marks: 'showMarks'
}

/**
 * A toolbar button that opens a short list: the rarely used actions, or a set
 * of checkboxes. Closes on a click outside it or on choosing an action (a
 * checkbox keeps it open, since several are usually ticked together).
 */
function ToolbarMenu(props: {
  readonly label: string
  readonly title: string
  readonly children: React.ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const close = (event: PointerEvent): void => {
      if (ref.current?.open && !ref.current.contains(event.target as Node)) ref.current.open = false
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [])
  return (
    <details className="map-menu" ref={ref}>
      <summary className="map-tool" title={props.title}>
        {props.label}
      </summary>
      <div
        className="map-menu-list"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('button') && ref.current)
            ref.current.open = false
        }}
      >
        {props.children}
      </div>
    </details>
  )
}

/** Stable empty range, so reading one never makes a new array. */
const NO_EVENTS: readonly NonNullable<SelectedEvent>[] = []
const NO_SQUARES: ReadonlySet<number> = new Set()

/** One empty list, so a map with nothing watched keeps a stable request. */
const NOTHING_WATCHED: readonly number[] = []

export function MapWorkspace({
  documentVersion,
  historyVersion,
  onDraftStateChange,
  onEditInCreator,
  onOpenScript,
  onOpenPory,
  onEditRegionPlacement,
  openAt,
  sessionId,
  explorer
}: MapWorkspaceProps): React.JSX.Element {
  // Where this editor was when it was last on screen. Read once: switching to
  // Scripts and back unmounts the whole workspace, and coming back to the
  // default map at the default zoom in the default mode is the tax this pays.
  const [remembered] = useState(readWorkspaceMemory)

  const [list, setList] = useState<MapList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [mapDraft, setMapDraft] = useState<string | null>(null)

  const reportMapDraft = useCallback(
    (dirty: boolean, label: string): void => {
      setMapDraft(dirty ? label : null)
      onDraftStateChange(dirty, label)
    },
    [onDraftStateChange]
  )

  /**
   * The map list is a drawer, not a sidebar.
   *
   * Measured at 1512 px: the list held 17.9% of the window permanently, to
   * answer a question — which map — that it answers once and then has nothing
   * further to say about. Opening over the canvas rather than beside it gives
   * that width back to the thing being edited.
   *
   * Pinning restores the old column for anyone who would rather browse than
   * search, and pinning is remembered while the workspace is mounted.
   */
  const [treeOpen, setTreeOpen] = useState(true)
  const [newMapOpen, setNewMapOpen] = useState(false)
  const [treePinned, setTreePinned] = useState(remembered.treePinned)

  /**
   * Where you were on each map, and which maps you have been on.
   *
   * `MapEditor` is keyed on the map, so changing maps remounts it and the stage
   * scrolls back to the top-left corner. On a 20x20 town nobody notices; on
   * Lilycove at 2x that is a 2,560 x 1,280 image in an 829-px viewport, so
   * following a warp and coming back means finding your place again by hand.
   *
   * A ref rather than state: nothing renders from it, and writing scroll
   * positions into state on every scroll event would re-render the workspace
   * sixty times a second.
   */
  // Per document, and outliving this component, so leaving for another tab
  // and coming back finds each map where it was scrolled to.
  const scrollByMap = useMemo(
    () => ({
      current: sessionValue(
        `map.scroll:${sessionId ?? ''}`,
        () => new Map<string, { left: number; top: number }>()
      )
    }),
    [sessionId]
  )

  /** Visited maps, newest last, with a cursor for stepping back through them. */
  const [visited, setVisited] = useState<readonly string[]>([])
  const [visitedAt, setVisitedAt] = useState(-1)

  const selectMap = useCallback(
    (key: string, arrival: SelectedEvent = null): void => {
      if (key === selectedKey) return
      if (mapDraft && !window.confirm(`Discard the unapplied ${mapDraft} and open another map?`)) {
        return
      }
      reportMapDraft(false, mapDraft ?? 'map draft')
      // Following a warp arrives with its destination selected, and the
      // remembered scroll is dropped so the canvas centres on it instead.
      if (arrival) {
        setSessionValue(`map.selectedEvent:${sessionId}:${key}`, arrival)
        scrollByMap.current.delete(key)
      }
      setSelectedKey(key)
      // Anything ahead of the cursor is a path not taken now, exactly as a
      // browser drops its forward history when you follow a new link.
      setVisited((history) => [...history.slice(0, visitedAt + 1), key])
      setVisitedAt((at) => at + 1)
      // The drawer has done its job. A pinned list is a deliberate choice to
      // keep browsing, so that one stays.
      if (!treePinned) setTreeOpen(false)
    },
    [mapDraft, reportMapDraft, selectedKey, treePinned, visitedAt, sessionId, scrollByMap]
  )

  const visitedName = (key: string | undefined): string => {
    const found = list?.maps.find((map) => mapKey(map) === key)
    return found ? `${mapLabel(found)} ${key}` : (key ?? '')
  }

  /**
   * Walk the maps you have already been on.
   *
   * Deliberately not `selectMap`: that records a visit, so stepping back would
   * append the map you just came from and you could never leave.
   */
  const stepHistory = useCallback(
    (direction: -1 | 1): void => {
      const at = visitedAt + direction
      const key = visited[at]
      if (key === undefined || key === selectedKey) return
      if (mapDraft && !window.confirm(`Discard the unapplied ${mapDraft} and open another map?`)) {
        return
      }
      reportMapDraft(false, mapDraft ?? 'map draft')
      setVisitedAt(at)
      setSelectedKey(key)
    },
    [visited, visitedAt, selectedKey, mapDraft, reportMapDraft]
  )

  /**
   * `M` for the map list, Escape to dismiss it.
   *
   * Guarded on the focused element rather than on a modifier, because the whole
   * point is that it costs one key. Typing an `m` into the search box, a field
   * editor, or a script must never open and close the drawer underneath you.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true

      if (event.key === 'Escape' && treeOpen && !treePinned) {
        setTreeOpen(false)
        return
      }

      // Back and forward through visited maps, on the bracket keys macOS uses
      // for exactly this everywhere else.
      if ((event.metaKey || event.ctrlKey) && (event.key === '[' || event.key === ']')) {
        event.preventDefault()
        stepHistory(event.key === '[' ? -1 : 1)
        return
      }

      if (typing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'm' || event.key === 'M') {
        event.preventDefault()
        setTreeOpen((open) => !open)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [treeOpen, treePinned, stepHistory])

  /**
   * Focus: the Explorer folded away while mapping.
   *
   * The map drawer already answers "which map", so while you are here the
   * Explorer's column is better spent on the canvas. It is the shell's own
   * collapse state, so the ◇ in the activity bar and ⌘B always agree, and
   * folding it from either one while here counts as focus.
   *
   * But it belongs to this workspace, not to the window. Leaving for Trainers
   * with the Explorer still folded would land you in an editor whose way
   * around is a tree you can no longer see, so leaving gives it back and
   * coming back folds it again. A fold made in another editor is that
   * editor's business: arriving with the Explorer already shut neither opens
   * it nor claims it.
   */
  const explorerExpanded = explorer?.expanded
  const setExplorerExpanded = explorer?.setExpanded
  useEffect(() => {
    if (!setExplorerExpanded) return undefined
    if (sessionValue(FOCUS_KEY, () => false)) setExplorerExpanded(false)
    return () => {
      if (sessionValue(FOCUS_KEY, () => false)) setExplorerExpanded(true)
    }
  }, [setExplorerExpanded])
  // A change seen while mounted is a choice made here; the value found on
  // arrival is not, hence comparing with the last one seen.
  const seenExpanded = useRef(explorerExpanded)
  useEffect(() => {
    if (explorerExpanded === undefined || explorerExpanded === seenExpanded.current) return
    seenExpanded.current = explorerExpanded
    setSessionValue(FOCUS_KEY, !explorerExpanded)
  }, [explorerExpanded])

  // The mode owns the workspace: it decides what the canvas draws, what the
  // side panel holds, and what a click does. Everything that used to be an
  // always-on toolbar toggle now follows from it.
  const [mode, setMode] = useState<MapMode>(remembered.mode)

  // Preferences are per mode so the zoom and overlays set up for painting
  // survive a trip through Events and back. They are seeded from each mode's
  // defaults and then belong to the user.
  const [preferences, setPreferences] = useState(remembered.preferences)
  const prefs = preferences[mode]
  // What the view was before a panel borrowed it, without making the borrower's
  // identity change every time the view does. Written in an effect rather than
  // during render, which is a side effect React is entitled to run twice.
  const preferencesRef = useRef(prefs)
  useEffect(() => {
    preferencesRef.current = prefs
  }, [prefs])
  // Read through refs for the same reason: `showNeighbours` must keep one
  // identity, and the effect that calls it would loop on a new one.
  const treeOpenRef = useRef(treeOpen)
  const treePinnedRef = useRef(treePinned)
  useEffect(() => {
    treeOpenRef.current = treeOpen
    treePinnedRef.current = treePinned
  }, [treeOpen, treePinned])
  const definition = modeDefinition(mode)

  // Zoom sits outside the per-mode record on purpose: how closely you are
  // looking at the map is not something a mode should have an opinion about.
  const [zoom, setZoom] = useState(remembered.zoom)

  // The tool is shared by Paint and Permissions: "fill" means the same gesture
  // in both, and having to re-pick it after switching would be busywork.
  const [tool, setTool] = useState<MapTool>(remembered.tool)
  const [collisionValue, setCollisionValue] = useState(remembered.collisionValue)
  // The clipboard belongs to the workspace, not to a map, so a region can be
  // copied from one map and stamped into another.
  const [clipboard, setClipboard] = useState<PaintPattern | null>(null)
  /** True while the Connections panel is open, which arms dragging a neighbour. */
  const [editingConnections, setEditingConnections] = useState(false)
  /** A rectangle dragged out of the metatile palette, when there is one. */
  const [metatileSelection, setMetatileSelection] = useState<MetatileSelection | null>(null)
  /** A material armed as the brush; outranks every block pattern while set. */
  const [materialBrush, setMaterialBrush] = useState<MaterialBrush | null>(null)
  /** Bumped by the Fit control; the canvas is what knows how big anything is. */
  const [fitSignal, setFitSignal] = useState(0)
  /** Where ▶ Play here was pressed; a new value opens the play menu there. */
  const [playHere, setPlayHere] = useState<{ x: number; y: number } | null>(null)
  const [elevationValue, setElevationValue] = useState(remembered.elevationValue)
  // Which terrain a stroke writes. Ground is the default because it is what most
  // squares are, so a first click before anyone has chosen changes the least.
  const [terrainKind, setTerrainKind] = useState<TerrainKind>('ground')
  // The session in the main process is the authority on the edit history, so
  // this mirrors it rather than counting edits of its own — a count kept here
  // would drift the moment anything else in the app wrote to the ROM.
  const [history, setHistory] = useState<HistoryState>({
    changed: null,
    undoDepth: 0,
    redoDepth: 0,
    undoTitle: null,
    redoTitle: null,
    hasUnsavedChanges: false,
    entries: []
  })
  const [note, setNote] = useState<string | null>(null)
  const [storyExportOpen, setStoryExportOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  /** Bumped when the ROM changed underneath the open map, forcing a re-read. */
  const [romVersion, setRomVersion] = useState(0)
  /**
   * Bumped when a change altered something the map *list* reports.
   *
   * The list is read once and holds each map's dimensions. Painting never
   * changes those, so nothing needed this until resizing existed — and then the
   * status bar went on claiming the old size while the canvas showed the new
   * one, which is exactly the kind of disagreement that makes a tool feel
   * untrustworthy.
   */
  const [listVersion, setListVersion] = useState(0)

  const [inspectorOpen, setInspectorOpen] = useState(remembered.inspectorOpen)
  const [inspectorWidths, setInspectorWidths] = useState(remembered.inspectorWidths)
  // The handle moves the width of the mode you are in, and only that one.
  const setInspectorWidth = useCallback(
    (width: number): void => setInspectorWidths((current) => ({ ...current, [mode]: width })),
    [mode]
  )
  const [selectedMetatile, setSelectedMetatile] = useState(remembered.selectedMetatile)
  const [paintPermissions, setPaintPermissions] = useState(remembered.paintPermissions)
  const [minimapOpen, setMinimapOpen] = useState(remembered.minimapOpen)

  // Written whenever any of it moves. Cheap — one small JSON blob — and it
  // means the memory is current even if the window is closed rather than
  // navigated away from.
  useEffect(() => {
    writeWorkspaceMemory({
      selectedKey,
      mode,
      zoom,
      tool,
      selectedMetatile,
      collisionValue,
      elevationValue,
      inspectorOpen,
      inspectorWidths,
      treePinned,
      paintPermissions,
      minimapOpen,
      preferences
    })
  }, [
    selectedKey,
    mode,
    zoom,
    tool,
    selectedMetatile,
    collisionValue,
    elevationValue,
    inspectorOpen,
    inspectorWidths,
    treePinned,
    paintPermissions,
    minimapOpen,
    preferences
  ])

  /**
   * Blocks painted recently, newest first.
   *
   * Recorded on *arming* rather than on committing: a mapper who picks a block,
   * paints, then reaches for it again has already told us it matters, and
   * waiting for a commit would leave the strip empty during the stroke where it
   * would be most useful.
   */
  const [recentMetatiles, setRecentMetatiles] = useState<readonly number[]>([])

  /**
   * Choosing one block, from the palette or the eyedropper.
   *
   * The brush resolves `clipboard ?? metatileSelection ?? selectedMetatile`, so
   * a loaded clipboard outranks whatever you just clicked — pick a block with a
   * lifted region still held and you keep painting the region, with the palette
   * showing the block you thought you chose. Choosing one block is an
   * unambiguous statement that you want that block, so it drops the others.
   */
  const armMetatile = (metatileId: number): void => {
    setMaterialBrush(null)
    setSelectedMetatile(metatileId)
    setMetatileSelection(null)
    setClipboard(null)
    setRecentMetatiles((current) => [metatileId, ...current.filter((id) => id !== metatileId)])
  }

  /** Painting a material: the blocks come from the material, not from a pattern. */
  const armMaterial = (brush: MaterialBrush | null): void => {
    setMaterialBrush(brush)
    if (brush) {
      setMetatileSelection(null)
      setClipboard(null)
    }
  }
  // Lifting a region or selecting blocks is asking for those blocks.
  const holdClipboard = (pattern: PaintPattern | null): void => {
    if (pattern) setMaterialBrush(null)
    setClipboard(pattern)
  }
  const holdSelection = (selection: MetatileSelection | null): void => {
    if (selection) setMaterialBrush(null)
    setMetatileSelection(selection)
  }

  /**
   * The open map's render, for mirroring. The workspace holds the stamps and
   * the editor holds the render; a ref, because only a key or a click reads it.
   */
  const renderRef = useRef<MapRender | null>(null)

  /**
   * Mirrors a held stamp: the clipboard when there is one (it is what the
   * brush paints), or the palette's rectangle when asked for that one.
   *
   * Every block is swapped for the block that draws its reflection in the
   * open map's tilesets — the ones the stamp will paint with — and when any
   * block has none the stamp stays as it was and the status bar says how much
   * of it could not be mirrored.
   */
  const mirrorStamp = useCallback(
    (axis: MirrorAxis, which: 'held' | 'selection' = 'held'): void => {
      const render = renderRef.current
      const fromClipboard = which === 'held' && clipboard !== null
      const pattern = fromClipboard ? clipboard : metatileSelection?.pattern
      if (!pattern || render?.status !== 'ready') {
        setNote('Nothing to mirror: lift a region with Select, or drag across the palette.')
        return
      }
      const way = axis === 'horizontal' ? 'left to right' : 'top to bottom'
      const result = mirrorPattern(pattern, axis, twinTableOf(render))
      if (!result.ok) {
        setNote(
          `Cannot mirror ${way}: ${result.missing} of ${result.blocks} blocks have no mirrored counterpart in these tilesets. The stamp is unchanged.`
        )
        return
      }
      // The palette's rectangle no longer describes what is held, so the
      // sheet stops outlining it rather than pointing at the unmirrored blocks.
      if (fromClipboard) setClipboard(result.pattern)
      else setMetatileSelection({ region: null, pattern: result.pattern })
      setNote(`Mirrored the ${pattern.width}×${pattern.height} stamp ${way}.`)
    },
    [clipboard, metatileSelection, setClipboard, setMetatileSelection]
  )

  const refreshHistory = useCallback((): void => {
    if (!sessionId) return
    void requireStudioApi()
      .readHistory(sessionId)
      .then(setHistory)
      .catch(() => undefined)
  }, [sessionId])

  const step = useCallback(
    async (direction: 'undo' | 'redo'): Promise<void> => {
      if (!sessionId) return
      if (
        mapDraft &&
        !window.confirm(`Discard the unapplied ${mapDraft} and ${direction} the ROM change?`)
      ) {
        return
      }
      const api = requireStudioApi()
      try {
        const result =
          direction === 'undo'
            ? await api.undoLastChange(sessionId)
            : await api.redoLastChange(sessionId)
        setHistory(result)
        if (result.changed) {
          reportMapDraft(false, mapDraft ?? 'map draft')
          setRomVersion((version) => version + 1)
        }
        setNote(
          result.changed
            ? `${direction === 'undo' ? 'Undid' : 'Redid'} ${result.changed}`
            : `Nothing to ${direction}`
        )
      } catch (cause) {
        setNote(cause instanceof Error ? cause.message : `${direction} failed.`)
      }
    },
    [mapDraft, reportMapDraft, sessionId]
  )

  const save = useCallback(async (): Promise<void> => {
    if (!sessionId) return
    try {
      const saved = await requireStudioApi().saveRom(sessionId)
      setNote(saved ? `Saved ${saved.fileName}` : 'Save canceled. Changes remain in this session.')
      if (saved) refreshHistory()
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : 'Saving failed.')
    }
  }, [sessionId, refreshHistory])

  const update = useCallback(
    (patch: Partial<MapViewPreferences>): void => {
      setPreferences((current) => ({ ...current, [mode]: { ...current[mode], ...patch } }))
    },
    [mode]
  )

  /**
   * Show the neighbours while the Connections panel is open, and put the view
   * back when it closes.
   *
   * Turning it on was the easy half and the only half I built: the overlay then
   * stayed on after leaving the panel, which is a mode you cannot get out of —
   * exactly what removing World mode was supposed to end. Read through a ref so
   * this keeps one identity and the effect that calls it does not loop.
   */
  const showNeighbours = useCallback((): (() => void) => {
    const before = preferencesRef.current
    update({ showNeighbours: true, showConnections: true })
    // The same signal arms dragging a neighbour: the panel being open is what
    // makes a drag on one mean "join here" rather than nothing at all.
    setEditingConnections(true)
    // Two things the overlay alone does not do, and without which the panel
    // was a list of names about a picture nobody could see: the map drawer
    // sits over the canvas, and the view is framed for the map rather than
    // for the map *and* what it joins. Getting out of the way and zooming
    // out is the whole difference between reading connections and seeing
    // them. The drawer is only closed when it is not pinned — a pinned
    // drawer is a standing choice, and panels do not overrule those.
    const wasOpen = treeOpenRef.current
    if (!treePinnedRef.current) setTreeOpen(false)
    setFitSignal((signal) => signal + 1)
    return () => {
      setEditingConnections(false)
      update({
        showNeighbours: before.showNeighbours,
        showConnections: before.showConnections
      })
      if (wasOpen && !treePinnedRef.current) setTreeOpen(true)
      setFitSignal((signal) => signal + 1)
    }
  }, [update, setFitSignal])

  useEffect(() => {
    if (!sessionId) return () => undefined

    let canceled = false
    void Promise.resolve()
      .then(() => requireStudioApi().listMaps(sessionId))
      .then((result) => {
        if (canceled) return
        setList(result)
        // Reopen where you were, but only if this ROM still has that map. A
        // hack gains and loses maps, and a different ROM may not have 24.78 at
        // all — reopening a key that resolves to nothing would leave the editor
        // blank with no way to tell why.
        const has = (key: string): boolean => result.maps.some((map) => mapKey(map) === key)
        setSelectedKey((current) => {
          // What the shell asked for beats where you were, and is checked
          // against this document like any other remembered key — the palette
          // searched a moment ago and a map can be removed in between.
          if (openAt !== undefined && openAt !== '' && has(openAt)) return openAt
          if (current !== null) return current
          return mapToReopen(remembered.selectedKey, has)
        })
      })
      .catch((cause: unknown) => {
        if (!canceled) setError(cause instanceof Error ? cause.message : 'Reading maps failed.')
      })
      .finally(() => {
        if (!canceled) setLoading(false)
      })

    return () => {
      canceled = true
    }
    // `remembered` is read once at mount and never changes, so it is named
    // here to satisfy the linter rather than to make this run again. `openAt`
    // is named for the same reason: the shell remounts this workspace when it
    // changes, so re-reading the list on it would be re-reading it for nothing.
  }, [sessionId, listVersion, remembered.selectedKey, openAt])

  useEffect(refreshHistory, [historyVersion, refreshHistory])

  /**
   * The shortcuts a user will reach for without being told.
   *
   * Bound on the window rather than a focused element, because the thing being
   * undone is the ROM, not whichever input happens to have focus. Typing in the
   * map search or a field editor is exempted so undo there stays text undo.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return

      const target = event.target
      const editingText =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)

      const key = event.key.toLowerCase()

      // Bare keys pick a tool, the way every drawing application has since
      // before any of this existed. Guarded three ways: on the modifiers so ⌘R
      // still reloads, on `editingText` so typing "b" in the map filter does not
      // silently rearm the brush, and on the mode so a key never arms a tool
      // that is not on screen to see.
      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        if (editingText) return

        // Number keys pick a ground type while the Terrain view is up, the way
        // a drawing application picks a colour. Ahead of the mode guard for the
        // same reason `?` is: the view is the thing on screen, and a key that
        // only worked from one mode would be a key nobody learned.
        if (paintsTerrain(prefs.view) && /^[1-9]$/u.test(key)) {
          const brush = TERRAIN_BRUSHES[Number(key) - 1]
          if (brush) {
            event.preventDefault()
            setTerrainKind(brush.kind)
            return
          }
        }

        // Ahead of the mode guard: "how does this work" is a question every
        // mode's user can have, not only the two that paint.
        if (key === '?') {
          event.preventDefault()
          setHelpOpen(true)
          return
        }
        if (mode !== 'paint' && mode !== 'permissions') return

        const shortcut = TOOL_SHORTCUTS[key]
        if (shortcut) {
          event.preventDefault()
          setTool(shortcut)
          return
        }

        // X and Y mirror the held stamp along that axis, as they do in Tiled,
        // the map editor most Gen III mappers already know.
        if (key === 'x' || key === 'y') {
          event.preventDefault()
          mirrorStamp(key === 'x' ? 'horizontal' : 'vertical')
          return
        }

        // Recent blocks by number. Six blocks build most of a route, and this
        // is the difference between reaching for one and hunting for it.
        const slot = Number(key)
        if (Number.isInteger(slot) && slot >= 1 && slot <= 9) {
          const picked = recentMetatiles[slot - 1]
          if (picked !== undefined) {
            event.preventDefault()
            // Not `armMetatile`: arming reorders the list, and a number key that
            // rearranged the thing it indexes into would never hit twice. It
            // still drops the pattern and the clipboard, because reaching for a
            // recent block says which block to paint with just as plainly.
            setSelectedMetatile(picked)
            setMetatileSelection(null)
            setClipboard(null)
          }
          return
        }

        if ((key === '[' || key === ']') && recentMetatiles.length > 0) {
          event.preventDefault()
          const at = recentMetatiles.indexOf(selectedMetatile)
          const step = key === '[' ? 1 : -1
          const next = at === -1 ? 0 : at + step
          const size = recentMetatiles.length
          setSelectedMetatile(recentMetatiles[((next % size) + size) % size])
          setMetatileSelection(null)
        }
        return
      }
      if (!(event.metaKey || event.ctrlKey)) return
      if (key === 's') {
        event.preventDefault()
        void save()
        return
      }
      // The zoom keys every graphics application has. `=` rather than `+`
      // because that is the unshifted key the user actually presses.
      if (key === '=' || key === '+') {
        event.preventDefault()
        setZoom((current) => stepZoom(current, 1))
        return
      }
      if (key === '-') {
        event.preventDefault()
        setZoom((current) => stepZoom(current, -1))
        return
      }
      if (key === '0') {
        event.preventDefault()
        setFitSignal((signal) => signal + 1)
        return
      }
      // Modes on the number keys, with a modifier: the bare digits are already
      // the recent-metatile slots, and painting is the more frequent use.
      const modeSlot = Number(key)
      if (Number.isInteger(modeSlot) && modeSlot >= 1 && modeSlot <= MAP_MODES.length) {
        event.preventDefault()
        setMode(MAP_MODES[modeSlot - 1].id)
        return
      }
      // Deselect. Escape is taken by "abandon the drag in flight", which is a
      // different thing that happens at a different moment.
      if (key === 'd') {
        event.preventDefault()
        setMetatileSelection(null)
        setClipboard(null)
        return
      }
      // Focus. ⌘B is the sidebar toggle in every editor built on the same
      // shell shape as this one, and nothing in the studio held it. Not while
      // typing, where it is a different key's business.
      if (key === 'b' && !editingText && setExplorerExpanded) {
        event.preventDefault()
        setExplorerExpanded(!explorerExpanded)
        return
      }
      if (key !== 'z' || editingText) return

      event.preventDefault()
      void step(event.shiftKey ? 'redo' : 'undo')
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    mode,
    prefs.view,
    recentMetatiles,
    save,
    selectedMetatile,
    step,
    explorerExpanded,
    setExplorerExpanded,
    mirrorStamp
  ])

  // Selection comes from the full list, not the filtered one, so a map stays
  // open while you search for the next one.
  const selected = (list?.maps ?? []).find((map) => mapKey(map) === selectedKey) ?? null

  const exportPng = useCallback(async (): Promise<void> => {
    if (!sessionId || !selected) return
    try {
      const exported = await requireStudioApi().exportMapPng({
        sessionId,
        group: selected.group,
        number: selected.number
      })
      if (exported.status === 'saved') {
        setNote(`Exported ${exported.filePath}`)
      } else if (exported.status === 'unavailable') {
        setNote(exported.reason || 'Exporting the map failed.')
      }
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : 'Exporting the map failed.')
    }
  }, [sessionId, selected])

  if (!sessionId) {
    return (
      <div className="map-workspace">
        <div className="entity-empty-state">
          <div className="empty-glyph">◍</div>
          <p>Open a ROM to browse its maps.</p>
        </div>
      </div>
    )
  }

  const modified = JSON.stringify(prefs) !== JSON.stringify(definition.defaults)
  /** How many of the mode's overlays are on, for the Show menu's label. */
  const shownOptions = definition.options.filter((option) => prefs[OPTION_KEYS[option]]).length

  // Paint and Permissions both write cells; they differ only in which packed
  // field they touch and therefore what a fill matches.
  const paints = mode === 'paint' || mode === 'permissions'
  const field: CellField =
    mode === 'paint'
      ? 'metatileId'
      : paintsTerrain(prefs.view)
        ? 'terrain'
        : paintsElevation(prefs.view)
          ? 'elevation'
          : 'collision'
  const terrainBrush =
    TERRAIN_BRUSHES.find((brush) => brush.kind === terrainKind) ?? TERRAIN_BRUSHES[0]

  /**
   * What a gesture paints with, in priority order.
   *
   * A region lifted off the map outranks a rectangle dragged from the palette,
   * which outranks the single selected block — each is a more specific thing the
   * user just asked for. In Permissions the pattern is cut down to the one field
   * that mode edits, so stamping a copied shape changes how the ground walks
   * without repainting what it looks like.
   */
  const paintPattern: PaintPattern | null = !paints
    ? null
    : mode === 'paint'
      ? (clipboard ?? metatileSelection?.pattern ?? singlePattern({ metatileId: selectedMetatile }))
      : restrictPattern(
          clipboard ??
            singlePattern(
              paintsTerrain(prefs.view)
                ? { collision: terrainBrush.collision, elevation: terrainBrush.elevation }
                : paintsElevation(prefs.view)
                  ? { elevation: elevationValue }
                  : { collision: collisionValue }
            ),
          field
        )

  /**
   * Where you are, and anything the workspace has to say.
   *
   * Lives in the status bar once a map is open, where the map's identity
   * already is; this used to be a row of its own above the toolbar, forty
   * pixels spent repeating the tab's name. With no map open there is no
   * status bar, so it keeps its row. Not `span`s: the paint harnesses read
   * the status bar's spans by position, and the hover text is the second.
   */
  const issues = list?.issues.length
    ? `${list.issues.length} structural ${list.issues.length === 1 ? 'problem' : 'problems'}: ${list.issues[0].root} — ${list.issues[0].detail}`
    : null
  const headline = (
    <>
      <em className="crud-breadcrumb">World / Maps{selected ? ` / ${mapLabel(selected)}` : ''}</em>
      {error ? (
        <em className="map-head-problem" title={error}>
          {error}
        </em>
      ) : null}
      {note ? (
        <em className="overview-datum" title={note}>
          {note}
        </em>
      ) : null}
      {issues ? (
        <em className="map-head-problem" title={issues}>
          {issues}
        </em>
      ) : null}
    </>
  )

  return (
    <div className="map-workspace">
      {!selected || !prefs.showStage ? <div className="map-workspace-head">{headline}</div> : null}

      {/* Two rows, each wrapping rather than running off the window: the first
          is what you do (mode, tool, undo), the second what you see (overlays,
          zoom). One row used to hold both, and on a narrow window with the side
          panel open Fit, help and the pane toggles sat past the right edge with
          no way to reach them. Rarely used actions live behind ⋯. */}
      <div className="map-mode-bar">
        <div className="map-bar-row">
          <div className="map-modes" role="tablist">
            {MAP_MODES.map((candidate) => (
              <button
                aria-selected={mode === candidate.id}
                className={mode === candidate.id ? 'map-mode map-mode--active' : 'map-mode'}
                key={candidate.id}
                onClick={() => setMode(candidate.id)}
                role="tab"
                title={candidate.hint}
                type="button"
              >
                <span className="map-mode-glyph">{candidate.glyph}</span>
                {candidate.label}
              </button>
            ))}
          </div>

          {/* Undo and the visited maps sit before the tools: every mode uses
              them, and the tools come and go with the mode. Ordered this way
              nothing a person reaches for in every mode moves when they switch. */}
          <div className="map-history" role="group" aria-label="History">
            <button
              className="map-tool"
              disabled={history.undoDepth === 0}
              onClick={() => void step('undo')}
              title={
                history.undoDepth === 0
                  ? 'Nothing to undo'
                  : `Undo ${history.undoTitle ? `“${history.undoTitle}”` : history.undoDepth} (⌘Z)`
              }
              type="button"
            >
              ↶
            </button>
            <button
              className="map-tool"
              disabled={history.redoDepth === 0}
              onClick={() => void step('redo')}
              title={
                history.redoDepth === 0
                  ? 'Nothing to redo'
                  : `Redo ${history.redoTitle ? `“${history.redoTitle}”` : history.redoDepth} (⇧⌘Z)`
              }
              type="button"
            >
              ↷
            </button>
          </div>
          {/* The maps you came through. ⌘[ and ⌘] always did this, and nothing
              on screen said so — following a warp and getting back meant
              finding the first map in the tree again. */}
          {visitedAt > 0 || visitedAt < visited.length - 1 ? (
            <div className="map-history" role="group" aria-label="Visited maps">
              <button
                className="button button--quiet"
                disabled={visitedAt <= 0}
                onClick={() => stepHistory(-1)}
                aria-label="Back"
                title={`Back to ${visitedName(visited[visitedAt - 1])} (⌘[)`}
                type="button"
              >
                ←
              </button>
              <button
                className="button button--quiet"
                disabled={visitedAt >= visited.length - 1}
                onClick={() => stepHistory(1)}
                title={`Forward to ${visitedName(visited[visitedAt + 1])} (⌘])`}
                type="button"
              >
                →
              </button>
            </div>
          ) : null}

          {paints && prefs.showStage ? (
            <div className="map-tools" role="group" aria-label="Tool">
              {MAP_TOOLS.map((candidate) => (
                <button
                  aria-pressed={tool === candidate.id}
                  className={tool === candidate.id ? 'map-tool map-tool--active' : 'map-tool'}
                  key={candidate.id}
                  onClick={() => setTool(candidate.id)}
                  title={`${candidate.label} (${candidate.key})`}
                  type="button"
                >
                  {candidate.glyph}
                </button>
              ))}
            </div>
          ) : null}
          {/* A loaded clipboard changes what the brush does, so it says so
              rather than leaving the change of behaviour unexplained. */}
          {clipboard && paints ? (
            <span className="map-stamp-chip">
              <button
                className="button button--quiet map-clipboard"
                onClick={() => setClipboard(null)}
                title={`A ${clipboard.width}×${clipboard.height} region lifted off a map, with its collision and elevation. The brush stamps it until you clear it here or press ⌘D.`}
                type="button"
              >
                {/* Short on purpose: this chip and Back come and go, and at
                    full length they wrapped the row, so holding a stamp after
                    following a warp moved the canvas. The tooltip says the rest. */}
                ⬚ {clipboard.width}×{clipboard.height} held ✕
              </button>
              <MirrorButtons onMirror={(axis) => mirrorStamp(axis)} />
            </span>
          ) : null}
          {/* Fill and rectangle repeat a pattern rather than flooding one
              value, which is a large enough change to say out loud. */}
          {paintPattern && !isSingle(paintPattern) && !clipboard ? (
            <span className="overview-datum">
              {paintPattern.width}×{paintPattern.height} block
            </span>
          ) : null}
          <span className="map-bar-spacer" />

          {/* Gestures are invisible by construction, so something has to be
              clickable that says they exist. The tooltip is the short answer and
              the panel behind it is the long one. */}
          {prefs.showStage ? (
            <button
              aria-label="How this works"
              className="map-tool"
              onClick={() => setHelpOpen(true)}
              title="Shortcuts and how editing works (?)"
              type="button"
            >
              ?
            </button>
          ) : null}

          <ToolbarMenu label="⋯" title="More: export, reset the view">
            <button
              disabled={!selected}
              onClick={() => setStoryExportOpen(true)}
              title="Build a dialogue-first Markdown document from this location"
              type="button"
            >
              Story export…
            </button>
            <button
              disabled={!selected}
              onClick={() => void exportPng()}
              title="Save this map's tiles as a PNG image"
              type="button"
            >
              Export PNG…
            </button>
            {modified ? (
              <button
                onClick={() => update(definition.defaults)}
                title={`Restore the ${definition.label} defaults`}
                type="button"
              >
                Reset view
              </button>
            ) : null}
          </ToolbarMenu>

          {/* Which of the two halves are on screen. Every mode has an opinion
              about this, and every mode can be overruled. */}
          <div className="map-pane-toggles">
            {/* Left to right, the three columns they show: the shell's
                Explorer, the map, the side panel. */}
            {setExplorerExpanded ? (
              <button
                aria-pressed={explorerExpanded}
                className={explorerExpanded ? 'map-tool map-tool--active' : 'map-tool'}
                onClick={() => setExplorerExpanded(!explorerExpanded)}
                title={explorerExpanded ? 'Hide the Explorer (⌘B)' : 'Show the Explorer (⌘B)'}
                type="button"
              >
                ◧
              </button>
            ) : null}
            <button
              aria-pressed={prefs.showStage}
              className={prefs.showStage ? 'map-tool map-tool--active' : 'map-tool'}
              onClick={() => update({ showStage: !prefs.showStage })}
              title={prefs.showStage ? 'Hide the map' : 'Show the map'}
              type="button"
            >
              ▦
            </button>
            <button
              aria-pressed={inspectorOpen}
              className={inspectorOpen ? 'map-tool map-tool--active' : 'map-tool'}
              disabled={!prefs.showStage}
              onClick={() => setInspectorOpen(!inspectorOpen)}
              title={inspectorOpen ? 'Hide the side panel' : 'Show the side panel'}
              type="button"
            >
              ▤
            </button>
          </div>
        </div>

        {/* Overlays and zoom describe the canvas. With it hidden they have
            nothing to act on, so they go rather than sit there inert. */}
        {prefs.showStage ? (
          <div className="map-bar-row map-bar-row--view">
            {/* Seeing how the ground walks while painting what it looks like.
                  The mode still edits metatiles — `field` follows the mode, not
                  the view — so this is purely a window into the other half of
                  the cell. Checking a cliff used to mean leaving Paint, looking,
                  and coming back. */}
            {mode === 'paint' ? (
              <div className="map-overlay-picker" role="group" aria-label="Overlay">
                {(
                  [
                    ['map', 'Art'],
                    ['collision', '+ Collision'],
                    ['elevation', '+ Elevation'],
                    ['levels', '+ Levels'],
                    ['sense', '+ Understanding']
                  ] as const
                ).map(([value, label]) => (
                  <button
                    aria-pressed={prefs.view === value}
                    className={prefs.view === value ? 'map-tool map-tool--active' : 'map-tool'}
                    key={value}
                    onClick={() => update({ view: value })}
                    title={
                      value === 'map'
                        ? 'Show the art on its own'
                        : value === 'sense'
                          ? 'Shade the map by what each tile is (mountain, ocean, sand path…) as learned from every map sharing the tileset. Hover a tile for its role and what a player can do there.'
                          : `Shade the map by ${value} while you paint. You are still painting art — this only changes what you can see. Switch to Permissions to edit ${value}.`
                    }
                    type="button"
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}

            {/* On by default: a block's art and how it walks are one decision
                nearly every time, and the maps already say how each block
                walks. Off, Paint writes art alone, as it used to. */}
            {mode === 'paint' ? (
              <label
                className="map-toggle map-paint-permissions"
                title="Each block painted also gets the collision and elevation the game's own maps give it: trees and cliffs always block, water is surfed, ground takes the level beside it. Blocks the maps disagree about keep what the square had. Permissions mode still overrides."
              >
                <input
                  checked={paintPermissions}
                  onChange={(event) => setPaintPermissions(event.target.checked)}
                  type="checkbox"
                />
                Paint permissions too
              </label>
            ) : null}

            {/* Play from here, for whoever never finds ⌥-right-click: the
                same menu, on the cell the pointer was last over. */}
            {mode === 'paint' ? (
              <button
                className="map-tool"
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect()
                  setPlayHere({ x: box.left, y: box.bottom })
                }}
                title="Play from the cell the pointer was last over, in a throwaway build opened in mGBA. ⌥-right-click on the map does the same for the cell under it."
                type="button"
              >
                ▶ Play here
              </button>
            ) : null}

            {definition.options.length ? (
              <ToolbarMenu
                label={`Show${shownOptions ? ` · ${shownOptions}` : ''} ▾`}
                title="Grid, events, neighbouring maps and the rest drawn over the map"
              >
                {definition.options.map((option) => (
                  <label className="map-toggle" key={option}>
                    <input
                      checked={Boolean(prefs[OPTION_KEYS[option]])}
                      onChange={(event) => update({ [OPTION_KEYS[option]]: event.target.checked })}
                      type="checkbox"
                    />
                    {OPTION_LABELS[option]}
                  </label>
                ))}
              </ToolbarMenu>
            ) : null}

            <span className="map-bar-spacer" />

            {/* The slider runs over rungs rather than numbers, so every
                  position it can be dragged to is a zoom that renders cleanly.
                  Pinned to the right edge so it is in the same place in every
                  mode, whatever the mode puts on the left. */}
            <label className="map-toggle">
              Zoom
              <input
                max={ZOOM_STEPS.length - 1}
                min={0}
                onChange={(event) => setZoom(ZOOM_STEPS[Number(event.target.value)])}
                step={1}
                type="range"
                value={ZOOM_STEPS.indexOf(nearestStep(zoom))}
              />
              <span>{zoom}×</span>
            </label>

            <button
              className="button button--quiet"
              onClick={() => setFitSignal((signal) => signal + 1)}
              title="Zoom so the whole map is visible (⌘0)"
              type="button"
            >
              Fit
            </button>
          </div>
        ) : null}
      </div>

      {newMapOpen && sessionId ? (
        <NewMapDialog
          maps={list?.maps ?? []}
          onClose={() => setNewMapOpen(false)}
          onCreated={(key) => {
            // The list has one more map in it now, and the new one is what the
            // author wants to be looking at.
            setListVersion((version) => version + 1)
            selectMap(`${key.group}.${key.number}`)
          }}
          sessionId={sessionId}
        />
      ) : null}

      <div
        className={treeOpen && treePinned ? 'map-layout' : 'map-layout map-layout--tree-collapsed'}
      >
        {treeOpen && treePinned ? (
          <MapTree
            list={list}
            loading={loading}
            onCollapse={() => setTreeOpen(false)}
            onNewMap={() => setNewMapOpen(true)}
            onSelect={selectMap}
            onTogglePin={() => setTreePinned((pinned) => !pinned)}
            pinned
            selectedKey={selectedKey}
            sessionId={sessionId}
          />
        ) : (
          <button
            className="map-tree-reveal"
            onClick={() => setTreeOpen(true)}
            title="Show the map list (M)"
            type="button"
          >
            {/* Labelled, because a bare chevron is not an affordance. The list
                puts itself away when a map is chosen, so this is the only way
                back to the other 517 — and unlabelled it read as decoration
                rather than as "your maps are behind here". */}
            <span aria-hidden="true">⟩</span>
            <span className="map-tree-reveal-label">Maps</span>
          </button>
        )}

        {treeOpen && !treePinned ? (
          <div className="map-tree-drawer">
            {/* Clicking away dismisses it, the way any drawer should. The
                backdrop is deliberately not dark: the map underneath is what
                you are about to change, and hiding it helps nobody. */}
            <button
              aria-label="Close the map list"
              className="map-tree-scrim"
              onClick={() => setTreeOpen(false)}
              type="button"
            />
            <MapTree
              list={list}
              loading={loading}
              onCollapse={() => setTreeOpen(false)}
              onNewMap={() => setNewMapOpen(true)}
              onSelect={selectMap}
              onTogglePin={() => setTreePinned((pinned) => !pinned)}
              pinned={false}
              selectedKey={selectedKey}
              sessionId={sessionId}
            />
          </div>
        ) : null}

        {selected ? (
          <MapEditor
            group={
              list?.groups.find((group) => group.index === selected.group)?.label ??
              `Group ${selected.group}`
            }
            headline={headline}
            inspectorOpen={inspectorOpen}
            inspectorWidth={inspectorWidths[mode]}
            key={mapKey(selected)}
            map={selected}
            scrollMemory={scrollByMap}
            maps={list?.maps ?? []}
            mode={mode}
            onDraftStateChange={reportMapDraft}
            onNavigate={selectMap}
            onEditInCreator={onEditInCreator}
            onOpenScript={onOpenScript}
            onOpenPory={onOpenPory}
            onEditRegionPlacement={onEditRegionPlacement}
            editingConnections={editingConnections}
            preferences={prefs}
            showNeighbours={showNeighbours}
            selectedMetatile={selectedMetatile}
            sessionId={sessionId}
            setInspectorWidth={setInspectorWidth}
            collisionValue={collisionValue}
            elevationValue={elevationValue}
            terrainKind={terrainKind}
            setTerrainKind={setTerrainKind}
            field={field}
            onApplied={refreshHistory}
            romVersion={romVersion + documentVersion}
            paintPattern={paintPattern}
            paintPermissions={paintPermissions}
            minimapOpen={minimapOpen}
            setMinimapOpen={setMinimapOpen}
            paints={paints}
            playHere={playHere}
            renderRef={renderRef}
            mirrorSelection={(axis) => mirrorStamp(axis, 'selection')}
            setCollisionValue={setCollisionValue}
            setElevationValue={setElevationValue}
            clipboard={clipboard}
            setClipboard={holdClipboard}
            metatileSelection={metatileSelection}
            setMetatileSelection={holdSelection}
            materialBrush={paints && mode === 'paint' ? materialBrush : null}
            setMaterialBrush={armMaterial}
            fitSignal={fitSignal}
            onListChanged={() => setListVersion((version) => version + 1)}
            setZoom={setZoom}
            recentMetatiles={recentMetatiles}
            setSelectedMetatile={armMetatile}
            setTool={setTool}
            tool={tool}
            update={update}
            zoom={zoom}
          />
        ) : (
          <section className="map-stage">
            <div className="entity-empty-state">
              <div className="empty-glyph">▦</div>
              <p>Select a map.</p>
            </div>
          </section>
        )}
      </div>

      {helpOpen ? <MapHelp onClose={() => setHelpOpen(false)} /> : null}

      {storyExportOpen && selected ? (
        <StoryExportDialog
          map={selected}
          onClose={() => setStoryExportOpen(false)}
          sessionId={sessionId}
        />
      ) : null}
    </div>
  )
}

interface MapEditorProps {
  /** The breadcrumb and the workspace's notes, for the status bar. */
  readonly headline: React.ReactNode
  readonly materialBrush: MaterialBrush | null
  readonly setMaterialBrush: (brush: MaterialBrush | null) => void
  readonly map: MapSummary
  readonly group: string
  readonly sessionId: string
  readonly mode: MapMode
  readonly preferences: MapViewPreferences
  readonly zoom: number
  readonly update: (patch: Partial<MapViewPreferences>) => void
  readonly tool: MapTool
  readonly setTool: (tool: MapTool) => void
  readonly clipboard: PaintPattern | null
  readonly setClipboard: (clipboard: PaintPattern | null) => void
  readonly metatileSelection: MetatileSelection | null
  readonly setMetatileSelection: (selection: MetatileSelection | null) => void
  /** Where the workspace reads this map's render when it mirrors a stamp. */
  readonly renderRef: React.RefObject<MapRender | null>
  readonly mirrorSelection: (axis: MirrorAxis) => void
  readonly field: CellField
  /** The rectangle a gesture paints with, or null when this mode does not edit. */
  readonly paintPattern: PaintPattern | null
  /** Whether Paint writes each block's collision and elevation too. */
  readonly paintPermissions: boolean
  readonly minimapOpen: boolean
  readonly setMinimapOpen: (open: boolean) => void
  readonly paints: boolean
  /** The toolbar's ▶ Play here, pressed at this point; each new value opens the menu. */
  readonly playHere: { readonly x: number; readonly y: number } | null
  readonly setZoom: (zoom: number) => void
  readonly fitSignal: number
  /** Ask the map list to re-read, for changes that alter what it reports. */
  readonly onListChanged: () => void
  /**
   * Where each map was last left, shared with the workspace.
   *
   * Passed as the ref itself rather than as a value, because reading it during
   * render is exactly what a ref must not be used for — the editor touches it
   * only from effects and event handlers.
   */
  readonly scrollMemory: React.RefObject<Map<string, { left: number; top: number }>>
  /** Changes when something outside this component rewrote the ROM. */
  readonly romVersion: number
  readonly collisionValue: number
  readonly setCollisionValue: (value: number) => void
  readonly elevationValue: number
  readonly terrainKind: TerrainKind
  readonly setTerrainKind: (kind: TerrainKind) => void
  readonly setElevationValue: (value: number) => void
  readonly onApplied: () => void
  /** Turns the neighbour overlay on, for the panel that is about them. */
  readonly showNeighbours: () => () => void
  /** True while the Connections panel is open, which is when a drag means something. */
  readonly editingConnections: boolean
  readonly selectedMetatile: number
  readonly setSelectedMetatile: (metatileId: number) => void
  readonly recentMetatiles: readonly number[]
  readonly inspectorOpen: boolean
  readonly inspectorWidth: number
  readonly setInspectorWidth: (width: number) => void
  readonly onNavigate: (key: string, arrival?: SelectedEvent) => void
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  /** Every map in the ROM, for pickers that name a destination by name. */
  readonly maps: readonly MapSummary[]
  readonly onEditInCreator?: OpenCreatorDraftRequest
  readonly onOpenScript?: OpenScriptRequest
  /** Opens a project event's poryscript in the Scripts workspace. Absent when detached. */
  readonly onOpenPory?: OpenPoryRequest
  readonly onEditRegionPlacement?: (sectionId: number) => void
}

/**
 * One map, open for editing.
 *
 * Holds everything that belongs to the open map rather than to the workspace:
 * the render, the hovered cell, the selected event, and an unapplied stroke.
 * The canvas and the inspector are siblings here because they share that
 * selection — clicking a person on the map and clicking its row in the list are
 * the same act.
 */
function MapEditor(props: MapEditorProps): React.JSX.Element {
  const { map, sessionId, mode, preferences, onDraftStateChange } = props
  const [render, setRender] = useState<MapRender | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const { renderRef } = props
  useEffect(() => {
    renderRef.current = render
  }, [render, renderRef])
  const [hover, setHover] = useState<HoveredCell | null>(null)
  const senseOn = preferences.view === 'sense'
  const brush = props.materialBrush
  // Blocks or materials in the palette. Arming a material shows materials;
  // choosing a block, in the palette or with the eyedropper, shows blocks.
  const [paletteKind, setPaletteKind] = useSessionState<'blocks' | 'materials'>(
    'map.paletteKind',
    'blocks'
  )
  const materialsShown =
    props.paints && mode === 'paint' && (brush !== null || paletteKind === 'materials')
  /** Stairs, armed from the materials list: a click on a cliff puts them across it. */
  const [stairsArmed, setStairsArmed] = useSessionState('map.stairsArmed', false)
  const armBrush = (next: MaterialBrush | null): void => {
    if (next) setPaletteKind('materials')
    setStairsArmed(false)
    props.setMaterialBrush(next)
  }
  const chooseBlock = (metatileId: number): void => {
    setPaletteKind('blocks')
    setStairsArmed(false)
    props.setSelectedMetatile(metatileId)
  }
  /** Paint writes how each block walks, from the same evidence the sense view reads. */
  const permissionsPainted = props.paints && mode === 'paint' && props.paintPermissions
  // Read whenever Paint is up: the wall repair below asks of every map.
  const tileSense = useMapTileSense(
    sessionId,
    map.group,
    map.number,
    // Every Paint gesture reads it: the wall repair, and the line tool as the cliff pen.
    senseOn || (props.paints && mode === 'paint'),
    render
  )
  const evidenceOf = useMemo(() => {
    const byId = new Map<number, TilesetSense['tiles'][number]>()
    for (const side of [tileSense.sense?.primary, tileSense.sense?.secondary])
      for (const tile of side?.tiles ?? []) byId.set(tile.id, tile)
    return (metatileId: number) => byId.get(metatileId)
  }, [tileSense.sense])
  /**
   * The collision and elevation a stroke's blocks get, planned against what is
   * on screen. Off, every square keeps the permissions it shows now.
   */
  const permissionsFor = (
    shown: Uint16Array,
    painted: readonly { index: number; metatileId: number }[]
  ): Map<number, { collision: number; elevation: number }> => {
    const planned = permissionsPainted
      ? planPaintPermissions({
          width: render?.width ?? 0,
          height: render?.height ?? 0,
          cells: shown,
          painted,
          evidenceOf
        })
      : painted.map(({ index }) => ({ index, ...decodeMapCell(shown[index]) }))
    return new Map(
      planned.map((p) => [p.index, { collision: p.collision, elevation: p.elevation }])
    )
  }
  const tiler = useMemo(() => {
    const side = brush ? tileSense.sense?.[brush.side] : null
    return side ? makeAutotiler(side) : null
  }, [brush, tileSense.sense])
  const solverOn = props.paints && mode === 'paint' && solverApplies(render)
  const solverKey = `${sessionId}:${map.group}.${map.number}:${render?.primary?.symbol ?? ''}`
  const [solverContext, setSolverContext] = useState<{
    key: string
    context: PaintSolverContext
  } | null>(null)
  useEffect(() => {
    if (!solverOn) return
    const api = requireStudioApi()
    let live = true
    solverTable(solverKey, () => api.readPaintSolverMaps(sessionId, map.group, map.number))
      .then((context) => {
        if (live) setSolverContext(context ? { key: solverKey, context } : null)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [solverOn, solverKey, sessionId, map.group, map.number])
  const solverReady = solverOn && solverContext?.key === solverKey ? solverContext.context : null
  const solverKlass = useMemo(
    () => (solverReady ? solverClass(tileSense.sense, brush, solverReady.catalog) : null),
    [solverReady, tileSense.sense, brush]
  )
  /** How the document draws coasts, for the cliff pen and fill to the sketch. */
  const coast = useMemo(
    () =>
      tileSense.sense && render
        ? coastOf(tileSense.sense, render.width, render.height, cellsOf(render))
        : null,
    [tileSense.sense, render]
  )
  /**
   * Rough joins on the committed art, while Paint is up: faint outlines, a
   * count in the status bar that steps through them, and Tidy to finish them.
   */
  const roughShown = props.paints && mode === 'paint' && render?.status === 'ready'
  const rough = useRoughJoins(sessionId, map.group, map.number, roughShown, render)
  /** The square the status bar last asked the canvas to centre; `n` changes on every ask. */
  const [focus, setFocus] = useState<{ index: number; n: number } | null>(null)
  const roughAt = useRef(-1)
  const nextRough = (): void => {
    if (!rough.length) return
    // Stepping to a mark you have hidden would centre nothing visible.
    props.update({ showMarks: true })
    roughAt.current = (roughAt.current + 1) % rough.length
    setFocus({ index: rough[roughAt.current], n: (focus?.n ?? 0) + 1 })
  }
  /**
   * Land a player cannot walk to, beside the rough joins: outlined on the
   * canvas, counted in the status bar, and stepped through from there.
   */
  // ponytail: kept for the session only; a restart forgets what Block cut off.
  const [watched, setWatched] = useState<ReadonlyMap<string, readonly number[]>>(new Map())
  const watch = watched.get(mapKey(map)) ?? NOTHING_WATCHED
  const reach = useMapReach(sessionId, map.group, map.number, roughShown, render, watch)
  const reachAt = useRef(-1)
  const nextReach = (): void => {
    if (!reach?.areas.length || render?.status !== 'ready') return
    props.update({ showMarks: true })
    reachAt.current = (reachAt.current + 1) % reach.areas.length
    const squares = reach.areas[reachAt.current].squares
    setFocus({ index: areaCentre(squares, render.width), n: (focus?.n ?? 0) + 1 })
  }
  const senseOf = useMemo(
    () => senseLookup(senseOn || materialsShown ? tileSense.sense : null),
    [senseOn, materialsShown, tileSense.sense]
  )
  // Stable across renders, so the canvas only redraws when the reading changes.
  const senseColorOf = useMemo(
    () => (senseOn ? (id: number) => senseOf(id)?.color ?? 'transparent' : null),
    [senseOn, senseOf]
  )
  // Kept per map across tab switches: opening a script to check something and
  // coming back should find the same person still selected.
  const [selectedEvent, setSelectedEvent] = useSessionState<SelectedEvent>(
    `map.selectedEvent:${sessionId}:${map.group}.${map.number}`,
    null
  )
  /**
   * The range a drag would carry, which is not the same as the one the form
   * edits. Deliberately not kept across tab switches: a selection is a
   * gesture you just made, and coming back to eight highlighted people you no
   * longer remember choosing would be worse than coming back to none.
   */
  /**
   * The range, carrying the map it was drawn on.
   *
   * An event is identified by its index within one map, so a range held across
   * a map change would name whoever happens to sit at those indices on the new
   * one — and the next drag would move strangers. Stamped with the map and read
   * as empty when that no longer matches, rather than cleared from an effect:
   * resetting state in an effect costs a second render every time, and this
   * answer is available without one.
   */
  const [range, setRange] = useState<{
    readonly on: string
    readonly events: readonly NonNullable<SelectedEvent>[]
  }>({ on: mapKey(map), events: [] })
  const selectedEvents = range.on === mapKey(map) ? range.events : NO_EVENTS
  const setSelectedEvents = useCallback(
    (events: readonly NonNullable<SelectedEvent>[]) => setRange({ on: mapKey(map), events }),
    [map]
  )

  /**
   * Where the Events panel puts a new event, and what its "In view" means.
   *
   * The pressed cell is stamped with its map for the same reason the range
   * is. The view needs no stamp: the canvas reports it again whenever the
   * map under it changes.
   */
  const [pressed, setPressed] = useState<{ readonly on: string; readonly cell: Cell } | null>(null)
  const pressedCell = pressed?.on === mapKey(map) ? pressed.cell : null
  const onPressCell = useCallback((cell: Cell) => setPressed({ on: mapKey(map), cell }), [map])
  const [viewCells, setViewCells] = useState<CellRect | null>(null)
  /** The right-click menu, stamped with its map like the pressed cell. */
  const [cellMenu, setCellMenu] = useState<{
    readonly on: string
    readonly cell: Cell
    readonly at: { readonly x: number; readonly y: number }
  } | null>(null)

  /**
   * What the open event form holds but has not applied.
   *
   * Owned here rather than in the form because two surfaces draw it — the
   * canvas and the event rows — and a value two things read should not live
   * inside one of them.
   */
  const [eventDraft, setEventDraft] = useState<EventDraft | null>(null)
  /**
   * Pictures for a sprite the draft chose that the map does not use.
   *
   * The render payload carries every direction of every sprite *on this map*,
   * which is what makes turning somebody instant. Choosing a different person
   * entirely is the one case it cannot answer, so those four frames are
   * fetched once and kept until the map changes.
   */
  const [fetchedSprites, setFetchedSprites] = useState<{
    readonly forMap: string
    readonly sprites: readonly ObjectSpritePayload[]
  }>({ forMap: '', sprites: [] })

  // Keyed on the map rather than cleared by an effect when it changes: a cache
  // that says which map it is for cannot be read stale, and there is no moment
  // where the wrong pictures are on screen waiting to be reset.
  const here = `${map.group}.${map.number}`
  const draftSprites = useMemo(
    () => (fetchedSprites.forMap === here ? fetchedSprites.sprites : []),
    [fetchedSprites, here]
  )

  const draftedGraphicsId = eventDraft?.values['graphicsId'] ?? null
  useEffect(() => {
    if (draftedGraphicsId === null || !sessionId) return
    const known =
      render?.objectSprites.some((sprite) => sprite.graphicsId === draftedGraphicsId) ?? false
    if (known || draftSprites.some((sprite) => sprite.graphicsId === draftedGraphicsId)) return

    let live = true
    void requireStudioApi()
      .readObjectSprite({ sessionId, graphicsId: draftedGraphicsId })
      .then((sprites) => {
        if (!live || sprites.length === 0) return
        // Added to rather than replaced, so flicking between two sprites does
        // not refetch the one you just looked at.
        setFetchedSprites((current) =>
          current.forMap === here
            ? { forMap: here, sprites: [...current.sprites, ...sprites] }
            : { forMap: here, sprites }
        )
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [draftedGraphicsId, sessionId, render?.objectSprites, draftSprites, here])

  // The status bar follows the pointer, but the panel keeps the last cell it
  // saw: moving off the canvas to read a value must not be what erases it.
  const [inspected, setInspected] = useState<HoveredCell | null>(null)
  const noteHover = (cell: HoveredCell | null): void => {
    setHover(cell)
    if (cell) setInspected(cell)
  }
  // ▶ Play here opens the right-click menu on the last cell pointed at, or the
  // middle of the map before there is one. A press on another map is not this one's.
  const [seenPlayHere, setSeenPlayHere] = useState(props.playHere)
  if (seenPlayHere !== props.playHere) {
    setSeenPlayHere(props.playHere)
    if (props.playHere && render?.status === 'ready') {
      const cell = inspected ?? {
        x: Math.floor(render.width / 2),
        y: Math.floor(render.height / 2)
      }
      setCellMenu({ on: mapKey(map), cell: { x: cell.x, y: cell.y }, at: props.playHere })
    }
  }

  // Paint accumulates locally until it is staged, so a stroke is one
  // reviewable change rather than a write per cell.
  const [pendingEdits, setPendingEdits] = useState<ReadonlyMap<number, PendingCell>>(new Map())
  /** The grid as shown, unapplied paint included, for the material counts. */
  const shownCells = useMemo(
    () =>
      (senseOn || materialsShown) && render?.status === 'ready'
        ? visibleCells(cellsOf(render), pendingEdits)
        : null,
    [senseOn, materialsShown, render, pendingEdits]
  )
  /**
   * What Fix acts on: the squares of the brush's material you drew since the
   * last commit, counted; null when there are none, and it does nothing.
   * Limiting the repair to the current stroke protects finished cliffs elsewhere.
   */
  const fixScope = useMemo(() => {
    if (!brush || !tileSense.sense || !shownCells || pendingEdits.size === 0) return null
    const drawn = brushSquares(tileSense.sense, brush, shownCells).filter((i) =>
      pendingEdits.has(i)
    ).length
    return drawn > 0 ? drawn : null
  }, [brush, tileSense.sense, shownCells, pendingEdits])

  /**
   * The ground grouped into the areas a walker can cross without changing
   * level, for the Levels view.
   *
   * Computed here rather than in the canvas because the legend reads it too,
   * and a canvas that grouped the cells as they will be while a panel counted
   * them as they are would disagree with itself in the middle of a gesture —
   * the same split that once slid a person out from under their own selection
   * box. Null in every other view, so nothing is walked when nothing shows it.
   */
  const levels = useMemo(() => {
    if (!render || preferences.view !== 'levels') return null
    const cells = cellsOf(render)
    const metatileFor = createMetatileReader(render)
    return markWarpedRegions(
      findLevelRegions(render.width, render.height, (index) => {
        const cell = decodeMapCell(cells[index])
        const pending = pendingEdits.get(index)
        const metatileId = pending?.metatileId ?? cell.metatileId
        const metatile = metatileFor(metatileId)
        return {
          collision: pending?.collision ?? cell.collision,
          elevation: pending?.elevation ?? cell.elevation,
          behavior: metatile ? metatileBehaviorName(metatile.attributes.behavior) : ''
        }
      }),
      render.width,
      render.events.filter((event) => event.kind === 'warp')
    )
  }, [render, preferences.view, pendingEdits])

  /**
   * What this map is made of, and which squares argue with themselves.
   *
   * Shares the canvas's reading of the cells — pending edits included — so the
   * outline you see and the count you read can never disagree mid-gesture.
   */
  const terrain = useMemo(() => {
    if (!render || preferences.view !== 'terrain') return null
    const cells = cellsOf(render)
    const metatileFor = createMetatileReader(render)
    const names = new Map<number, string>()
    return summariseTerrain(render.width, render.height, (index) => {
      const cell = decodeMapCell(cells[index])
      const pending = pendingEdits.get(index)
      const metatileId = pending?.metatileId ?? cell.metatileId
      let behavior = names.get(metatileId)
      if (behavior === undefined) {
        const metatile = metatileFor(metatileId)
        behavior = metatile ? metatileBehaviorName(metatile.attributes.behavior) : ''
        names.set(metatileId, behavior)
      }
      return {
        collision: pending?.collision ?? cell.collision,
        elevation: pending?.elevation ?? cell.elevation,
        behavior
      }
    })
  }, [render, preferences.view, pendingEdits])
  const [paintError, setPaintError] = useState<string | null>(null)
  const [resizeOpen, setResizeOpen] = useState(false)

  // Stairs, from the Paint palette: Heights' reading of the map (both
  // backends, from main) whenever it is armed and the map as shown changes.
  // Stairs are planned there too and come back as ordinary unapplied paint,
  // so Commit, Discard and one undo work exactly as they do for any stroke.
  // (Heights' Raise and Lower are hidden; the engine behind them is kept.)
  const heightsOn = props.paints && mode === 'paint' && stairsArmed
  const [heights, setHeights] = useState<{ readonly on: string; readonly read: MapHeights } | null>(
    null
  )
  const [heightsProblems, setHeightsProblems] = useState<MapHeightsGesture['problems']>([])
  /** What the history will call the unapplied paint, while one gesture (stairs, a wall repair) is all of it. */
  const gestureTitle = useRef<string | null>(null)
  const heightsRead = heights?.on === mapKey(map) ? heights.read : null
  const { tool: canvasTool, setTool: setCanvasTool } = props
  /** Stairs on (the eyedropper or Select would not click a cliff), or off. */
  const armStairs = (on: boolean): void => {
    setStairsArmed(on)
    if (!on) return
    props.setMaterialBrush(null)
    if (canvasTool === 'picker' || canvasTool === 'select') setCanvasTool('brush')
  }
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  /**
   * The shared-layout warning, acknowledged once for this map.
   *
   * `MapEditor` is keyed on the map, so opening another one asks again — which
   * is right, because the answer is about a specific layout and how many maps
   * hang off it.
   */
  const [acceptShared, setAcceptShared] = useState(false)

  useEffect(() => {
    onDraftStateChange(pendingEdits.size > 0 || staged !== null, `map paint for ${mapLabel(map)}`)
  }, [map, onDraftStateChange, pendingEdits.size, staged])

  useEffect(
    () => () => onDraftStateChange(false, `map paint for ${mapLabel(map)}`),
    [map, onDraftStateChange]
  )

  useEffect(() => {
    let canceled = false
    void Promise.resolve()
      .then(() => requireStudioApi().readMapRender(sessionId, map.group, map.number))
      .then((result) => {
        if (!canceled) setRender(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setRenderError(cause instanceof Error ? cause.message : 'Rendering the map failed.')
        }
      })

    return () => {
      canceled = true
    }
  }, [sessionId, map.group, map.number, props.romVersion])

  /**
   * Records what a gesture selected.
   *
   * The canvas decides *which* cells; the value they get is the mode's, so one
   * handler serves brush, fill, and rectangle in both editing modes.
   */
  // Undo replaced the image these were measured against, so a stroke staged
  // before it can no longer apply and must not look like it could.
  /** See the re-plan below: squares whose permissions wait on the tile sense. */
  const [awaitingEvidence, setAwaitingEvidence] = useState<ReadonlySet<number>>(NO_SQUARES)
  const [seenRomVersion, setSeenRomVersion] = useState(props.romVersion)
  if (seenRomVersion !== props.romVersion) {
    setSeenRomVersion(props.romVersion)
    setPendingEdits(new Map())
    setStaged(null)
    setPaintError(null)
    setAwaitingEvidence(NO_SQUARES)
  }

  /**
   * Squares painted before this map's tile sense arrived (the first ~100 ms of
   * Paint), whose permissions could not be planned yet. They used to keep
   * whatever they had, silently. Re-planned here, in render, the moment the
   * evidence is in; the paint bar says so meanwhile and holds Commit.
   */
  if (awaitingEvidence.size > 0 && (tileSense.sense || tileSense.error || !permissionsPainted)) {
    const waiting = awaitingEvidence
    setAwaitingEvidence(NO_SQUARES)
    if (tileSense.error && permissionsPainted)
      setPaintError(`Permissions not set: ${tileSense.error}`)
    if (tileSense.sense && permissionsPainted && render) {
      const applied = cellsOf(render)
      setPendingEdits((current) => {
        const painted = [...waiting].flatMap((index) => {
          const metatileId = current.get(index)?.metatileId
          return metatileId === undefined ? [] : [{ index, metatileId }]
        })
        const permissions = permissionsFor(visibleCells(applied, current), painted)
        const next = new Map(current)
        for (const { index } of painted) {
          const merged = { ...current.get(index), ...permissions.get(index) }
          const was = decodeMapCell(applied[index])
          const differs =
            merged.metatileId !== was.metatileId ||
            merged.collision !== was.collision ||
            merged.elevation !== was.elevation
          if (differs) next.set(index, merged)
          else next.delete(index)
        }
        return next
      })
    }
  }

  /**
   * A proposal, staged exactly where a brush stroke lands.
   *
   * Goes through the same difference check as painting, so a square the
   * proposal and a pending stroke already agree on leaves no edit behind, and
   * the banner's count stays the number of squares that will actually move.
   */
  const stageCollision = (edits: readonly { index: number; collision: number }[]): void => {
    if (!render || edits.length === 0) return
    lineOnly.current = null
    const applied = cellsOf(render)
    setPendingEdits((current) => {
      const next = new Map(current)
      for (const edit of edits) {
        const merged = { ...next.get(edit.index), collision: edit.collision }
        const was = decodeMapCell(applied[edit.index])
        const differs =
          (merged.metatileId !== undefined && merged.metatileId !== was.metatileId) ||
          merged.collision !== was.collision ||
          (merged.elevation !== undefined && merged.elevation !== was.elevation)
        if (differs) next.set(edit.index, merged)
        else next.delete(edit.index)
      }
      return next
    })
    setStaged(null)
  }

  /**
   * The length of the line the unapplied paint began with, while nothing else
   * has touched it — so the history can call it "Line of 12 squares" rather
   * than a count. Any other stroke clears it.
   */
  const lineOnly = useRef<number | null>(null)
  const paintCells = (
    cells: readonly number[],
    origin: { x: number; y: number },
    gesture?: 'line' | 'fill',
    start?: { x: number; y: number }
  ): void => {
    lineOnly.current = gesture === 'line' && pendingEdits.size === 0 ? cells.length : null
    if (props.tool === 'tidy') {
      tidyScrub(cells)
      return
    }
    tidyOnly.current = false
    setTidyNote(null)
    if (heightsOn) {
      paintHeights(cells, start ?? origin)
      return
    }
    gestureTitle.current = null
    if (gesture === 'line' && penLine(cells, origin)) return
    if (brush) {
      // A brush scrub comes square by square; a rectangle, line or fill whole.
      const whole = gesture !== undefined || start !== undefined
      paintMaterial(cells, gesture === 'fill' ? start : undefined, whole ? undefined : origin)
      return
    }
    const pattern = props.paintPattern
    if (!render || !pattern || cells.length === 0) return
    if (pattern.building) {
      void placeBuilding(origin, pattern.building)
      return
    }

    // Pending edits are the difference from the ROM, not a log of strokes.
    // Recording every cell a pattern covered marked the map dirty for painting
    // a block onto a cell that already had it — and painting a cell back to
    // what it was left a change behind that changes nothing.
    const applied = cellsOf(render)
    const placed = tilePattern(pattern, cells, render.width, origin.x, origin.y)
    // A block on its own gets how it walks; a region lifted off a map
    // already carries its own collision and elevation, and those win.
    const blocksOnly = placed.flatMap(({ index, value }) =>
      value.metatileId !== undefined &&
      value.collision === undefined &&
      value.elevation === undefined
        ? [{ index, metatileId: value.metatileId }]
        : []
    )
    if (props.mode === 'paint' && permissionsPainted && !tileSense.sense && blocksOnly.length > 0)
      setAwaitingEvidence((held) => new Set([...held, ...blocksOnly.map(({ index }) => index)]))
    setPendingEdits((current) => {
      const next = new Map(current)
      const permissions =
        props.mode === 'paint' ? permissionsFor(visibleCells(applied, current), blocksOnly) : null
      for (const { index, value } of placed) {
        const merged = { ...next.get(index), ...value, ...permissions?.get(index) }
        const was = decodeMapCell(applied[index])
        const differs =
          (merged.metatileId !== undefined && merged.metatileId !== was.metatileId) ||
          (merged.collision !== undefined && merged.collision !== was.collision) ||
          (merged.elevation !== undefined && merged.elevation !== was.elevation)
        if (differs) next.set(index, merged)
        else next.delete(index)
      }
      return next
    })
    setStaged(null)
  }

  /**
   * A building from the catalogue, placed wired: one previewed change, applied
   * at once like a stroke, and one undo. The stamp is let go afterwards, so a
   * drag cannot drop a row of houses.
   */
  const placing = useRef(false)
  const placeBuilding = async (
    origin: { x: number; y: number },
    building: NonNullable<PaintPattern['building']>
  ): Promise<void> => {
    if (placing.current) return
    if (pendingEdits.size > 0) {
      setPaintError('Commit or discard the unapplied paint before placing a building.')
      return
    }
    placing.current = true
    setBusy(true)
    setPaintError(null)
    try {
      const preview = await requireStudioApi().previewPlaceBuilding({
        sessionId,
        group: map.group,
        number: map.number,
        building: building.key,
        x: origin.x,
        y: origin.y,
        makeInterior: building.makeInterior,
        title: placeTitle(map, building.name)
      })
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      props.setClipboard(null)
      reload()
      if (preview.notes.length) setPaintError(preview.notes.join(' '))
    } catch (cause) {
      setPaintError(cause instanceof Error ? cause.message : 'Placing the building failed.')
    } finally {
      placing.current = false
      setBusy(false)
    }
  }

  /**
   * A stroke of the armed material: its blocks, edges and corners chosen from
   * what surrounds each square, and the neighbours' edges settled. Planned
   * against what is on screen, so a drag builds on its own earlier squares.
   */
  const paintMaterial = (
    cells: readonly number[],
    fillAt?: { x: number; y: number },
    /** The square under the cursor, for a brush scrub; absent for a whole gesture. */
    scrub?: { x: number; y: number }
  ): void => {
    if (!render || !brush || !tiler || !tileSense.sense || cells.length === 0) return
    const sense = tileSense.sense
    if (solverPaint(cells, scrub)) return
    // A fill clicked on water inside an outline: the land the outline drew.
    if (fillAt && coast) {
      const shown = visibleCells(cellsOf(render), pendingEdits)
      const at = fillAt.y * render.width + fillAt.x
      const fill = sketchFill(brush, tiler, coast, render.width, render.height, shown, at)
      if (fill && 'refused' in fill) {
        setPaintError(fill.refused)
        return
      }
      if (fill) {
        stageMaterialEdits(() => fill.edits, undefined, true)
        return
      }
    }
    const drag = (materialDrag.current ??= { base: null, cells: new Set() })
    for (const cell of cells) drag.cells.add(cell)
    const all = [...drag.cells]
    stageMaterialEdits(
      (shown) => materialStroke(sense, brush, tiler, render.width, render.height, shown, all),
      drag
    )
  }
  /**
   * The paint solver: one Stroke per mouse down, re-solved whole on every
   * square, committed on mouse up. A scrub adds the squares it crosses; a
   * rectangle, line or fill is its whole set of squares, re-solved from the
   * snapshot each time, so a rectangle can be previewed while it is dragged.
   * A drag begun on the old brush stays on it. False when the solver does
   * not paint this stroke.
   */
  const solverPaint = (cells: readonly number[], scrub?: { x: number; y: number }): boolean => {
    if (!render || !solverKlass || !solverReady || heightsOn) return false
    const begun = materialDrag.current
    // Esc dropped this drag: nothing more until the button is up.
    if (begun?.dropped) return true
    if (begun && !begun.stroke) return false
    const width = render.width
    const drag = (materialDrag.current ??= { base: null, cells: new Set() })
    if (!drag.stroke) {
      drag.base = pendingEdits
      drag.stroke = startStroke(
        visibleCells(cellsOf(render), pendingEdits),
        width,
        render.height,
        solverReady,
        solverKlass
      )
    }
    const stroke = drag.stroke
    if (scrub) {
      feedBrush(stroke, drag.last ?? null, scrub)
      drag.last = scrub
    } else
      replaceStroke(
        stroke,
        cells.map((i) => [i % width, Math.floor(i / width)] as const)
      )
    stageMaterialEdits((shown) => strokeEdits(stroke.blocks, shown), drag)
    return true
  }
  /** A solver stroke abandoned (Esc, or a rectangle dragged off the canvas): back to mouse down. */
  const dropSolverStroke = (): void => {
    const drag = materialDrag.current
    if (!drag?.stroke || drag.dropped) return
    drag.dropped = true
    setPendingEdits(drag.base ?? new Map())
  }
  /**
   * The drag a material stroke belongs to: what was unapplied when it began,
   * and every square it has crossed. Each square re-plans the whole drag from
   * that start, so a forest or a plateau painted in one drag comes out as it
   * would from one rectangle. Square by square, a row first drawn as the edge
   * of a one-row strip was never revisited once rows grew beneath it.
   */
  const materialDrag = useRef<{
    base: ReadonlyMap<number, PendingCell> | null
    cells: Set<number>
    /** A paint-solver stroke: its Stroke, the last square scrubbed, and whether Esc dropped it. */
    stroke?: paintSolver.Stroke
    last?: { x: number; y: number }
    dropped?: boolean
  } | null>(null)
  const dropRef = useRef(() => undefined as void)
  useEffect(() => {
    dropRef.current = dropSolverStroke
  })
  /** Bumped when a paint-solver stroke ends, so the commit reads the paint it staged. */
  const [strokeEnded, setStrokeEnded] = useState(0)
  useEffect(() => {
    const end = (): void => {
      const drag = materialDrag.current
      materialDrag.current = null
      if (drag?.stroke && !drag.dropped) setStrokeEnded((n) => n + 1)
    }
    // Esc during a solver stroke drops it: the paint goes back to how it was at mouse down.
    const drop = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') dropRef.current()
    }
    window.addEventListener('mouseup', end)
    window.addEventListener('keydown', drop)
    return () => {
      window.removeEventListener('mouseup', end)
      window.removeEventListener('keydown', drop)
    }
  }, [])

  /**
   * Tidy: the scrubbed squares' cliff and coast pieces re-picked into ones
   * whose joins the document draws (`planTidy`), the art round them held.
   * A drag re-plans its whole scrub from where it began, as a material drag
   * does; what is left rough is said in the paint bar.
   */
  const tidyOnly = useRef(false)
  const [tidyNote, setTidyNote] = useState<string | null>(null)
  const tidyScrub = (cells: readonly number[]): void => {
    if (!render || !coast || cells.length === 0) return
    if (mode !== 'paint') {
      setPaintError('Tidy works in Paint.')
      return
    }
    if (pendingEdits.size === 0) tidyOnly.current = true
    const drag = (materialDrag.current ??= { base: null, cells: new Set() })
    drag.base ??= pendingEdits
    for (const cell of cells) drag.cells.add(cell)
    const plan = planTidy({
      width: render.width,
      height: render.height,
      cells: visibleCells(cellsOf(render), drag.base),
      scrub: drag.cells,
      coast
    })
    const stuck = plan.stuck.length
    setTidyNote(
      stuck ? `${stuck} ${stuck === 1 ? 'square has' : 'squares have'} no better piece` : null
    )
    stageMaterialEdits(() => plan.edits, drag, true)
  }

  /**
   * A line drawn as a cliff: the armed cliff material, a mountain kit, or a
   * cliff block held. Re-planned from where the drag began on every move, so
   * the cliff is laid live; false when the line is not a cliff.
   */
  const penLine = (cells: readonly number[], origin: { x: number; y: number }): boolean => {
    const sense = tileSense.sense
    if (!render || !sense || !coast) return false
    const pattern = props.paintPattern
    const held =
      !brush && pattern && isSingle(pattern) ? (pattern.cells[0]?.metatileId ?? null) : null
    const pen = cliffPenOf(sense, coast, brush, held)
    if (!pen) return false
    // From where it was started: a line begun on a cliff carries that cliff on.
    const from = origin.y * render.width + origin.x
    const line = [from, ...cells.filter((i) => i !== from)]
    stageMaterialEdits(
      (shown) => cliffPenEdits(sense, pen, coast, render.width, render.height, shown, line),
      (materialDrag.current ??= { base: null, cells: new Set() }),
      true
    )
    return true
  }

  /** The squares of the armed material you drew turned into the right pieces. */
  const fixShapes = (): void => {
    if (!render || !brush || !tiler || !tileSense.sense) return
    lineOnly.current = null
    if (fixScope === null) {
      setPaintError('Draw something first.')
      return
    }
    const sense = tileSense.sense
    const only = new Set(pendingEdits.keys())
    stageMaterialEdits((shown) =>
      fixShapeEdits(sense, brush, tiler, render.width, render.height, shown, only)
    )
  }

  /** Merges planned edits into the unapplied ones, planned against what is on screen. */
  const stageMaterialEdits = (
    plan: (shown: Uint16Array) => readonly MaterialEdit[],
    /** A drag re-planned whole: planned against, and replacing, what it started from. */
    drag?: { base: ReadonlyMap<number, PendingCell> | null },
    /** The plan's own collision and elevation stand: a cliff is blocked whatever the toggle. */
    own = false
  ): void => {
    if (!render) return
    const applied = cellsOf(render)
    setPendingEdits((current) => {
      if (drag) drag.base ??= current
      const from = drag?.base ?? current
      const shown = visibleCells(applied, from)
      const next = new Map(from)
      const planned = plan(shown)
      // The planners give each block its commonest permissions; the paint rule
      // reads the neighbours too, and honours the toggle being off.
      const permissions = permissionsFor(shown, planned)
      for (const edit of planned) {
        const merged = {
          ...next.get(edit.index),
          metatileId: edit.metatileId,
          ...(own
            ? { collision: edit.collision, elevation: edit.elevation }
            : permissions.get(edit.index))
        }
        const was = decodeMapCell(applied[edit.index])
        const differs =
          merged.metatileId !== was.metatileId ||
          merged.collision !== was.collision ||
          merged.elevation !== was.elevation
        if (differs) next.set(edit.index, merged)
        else next.delete(edit.index)
      }
      return next
    })
    setStaged(null)
  }

  /**
   * Lifts a dragged rectangle onto the clipboard.
   *
   * Copying switches straight to the brush, because the next thing anyone does
   * after selecting is put it somewhere.
   */
  const copySelection = (from: { x: number; y: number }, to: { x: number; y: number }): void => {
    if (!render) return
    const copied = patternFromRegion(
      // What is on screen, not what is in the ROM: a region painted a moment
      // ago and not yet applied is still a region somebody meant to lift.
      visibleCells(cellsOf(render), pendingEdits),
      render.width,
      render.height,
      from.x,
      from.y,
      to.x,
      to.y
    )
    if (!copied) return

    props.setClipboard(copied)
    // Only when Select was the *armed* tool. A transient ⌘-drag borrowed it for
    // one gesture, and dumping the user into the brush afterwards would undo
    // the whole point of a modifier that does not latch.
    if (props.tool === 'select') props.setTool('brush')
  }

  /**
   * Writes an offset a neighbour was dragged to.
   *
   * The same record edit the Connections panel makes when the number is typed,
   * so a dragged join is reviewed, staged, and undone exactly like a typed one.
   */
  /**
   * Dragging a neighbour, from both sides.
   *
   * This used to write one number — this map's connection offset — through the
   * ordinary record editor, which lined the seam up while you were looking at
   * it and left it crooked from the other map. An offset shifts the *neighbour*
   * along a shared edge, so the far map's connection back is the negation of
   * it: 134 pairs in a stock Emerald, every one of them negated, no exceptions.
   * `planConnectionOffset` writes both in one change set.
   */
  const moveConnection = async (index: number, offset: number): Promise<void> => {
    try {
      const preview = await requireStudioApi().previewConnectionOffset({
        sessionId,
        group: map.group,
        number: map.number,
        index,
        offset
      })
      if (!preview.canApply) {
        setPaintError(preview.blockedReason ?? 'That offset cannot be applied.')
        return
      }
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      // A one-way join is worth saying out loud: only this side moved, and the
      // other half is not invented.
      if (preview.oneSided) setPaintError(preview.oneSided)
      reload()
    } catch (cause) {
      setPaintError(cause instanceof Error ? cause.message : 'Moving the connection failed.')
    }
  }

  /** The picker reads a cell back into whatever the mode is painting with. */
  const pickFrom = (cell: HoveredCell): void => {
    if (mode === 'paint') {
      // With the paint solver, the chip that paints the class under the
      // cursor; nothing on a cliff or a stamp.
      if (materialsShown && solverReady) {
        const chip = solverBrushAt(tileSense.sense, cell.raw, solverReady.catalog)
        if (chip === 'none') return
        if (chip) {
          armBrush(chip)
          return
        }
      }
      // Sampling while painting materials picks the square's material.
      const sampled = materialsShown ? senseOf(cell.raw & 0x3ff) : null
      // A piece of a path arms that path: right-click it, paint more of it.
      const kit = materialsShown ? kitOfBlock(tileSense.sense, cell.raw & 0x3ff) : null
      if (kit) armBrush(kit)
      else if (sampled)
        armBrush({
          side: sampled.side,
          index: sampled.index,
          name: sampled.material,
          color: sampled.color
        })
      else chooseBlock(cell.raw & 0x3ff)
    } else if (paintsElevation(preferences.view)) props.setElevationValue((cell.raw >> 12) & 0x0f)
    else props.setCollisionValue((cell.raw >> 10) & 0x03)
  }

  /**
   * Stages the stroke, and optionally applies it in the same breath.
   *
   * The two-step Prepare/Apply is right for a record edit, where the whole
   * point is to look at the bytes before committing. Painting is different: a
   * mapper lays down dozens of strokes a minute, every one of them is already
   * undoable, and making each cost a trip to the status bar and two clicks is
   * the single biggest drag on building anything.
   *
   * So the safety is unchanged — the ChangeSet is still built, preconditioned,
   * verified against a candidate image, and pushed through the ordinary history
   * — and only the number of clicks moved. `Review` still exists for anyone who
   * wants to read the patch first.
   */
  /**
   * Which drawing of the map Heights learned from: a checksum of the applied
   * cells, so a commit or an undo (which re-reads the render) learns again
   * and nothing in between does.
   */
  const heightsRevision = useMemo(() => {
    if (!heightsOn || render?.status !== 'ready') return 0
    let hash = 0x811c9dc5
    for (const cell of cellsOf(render)) hash = Math.imul(hash ^ cell, 0x01000193)
    return hash | 0
  }, [heightsOn, render])

  /** The unapplied paint as whole cells, for main to read the map as shown. */
  const pendingCells = (
    edits: ReadonlyMap<number, PendingCell>
  ): { index: number; metatileId: number; collision: number; elevation: number }[] => {
    if (!render) return []
    const applied = cellsOf(render)
    return [...edits].map(([index, pending]) => {
      const was = decodeMapCell(applied[index])
      return {
        index,
        metatileId: pending.metatileId ?? was.metatileId,
        collision: pending.collision ?? was.collision,
        elevation: pending.elevation ?? was.elevation
      }
    })
  }

  // Read the terraces whenever the view is up and the map as shown changes.
  // A short delay so a drag's every square does not ask again.
  useEffect(() => {
    if (!heightsOn || render?.status !== 'ready') return undefined
    let live = true
    const timer = window.setTimeout(() => {
      void requireStudioApi()
        .readMapHeights({
          sessionId,
          group: map.group,
          number: map.number,
          pending: pendingCells(pendingEdits),
          revision: heightsRevision
        })
        .then((read) => {
          if (live) setHeights({ on: mapKey(map), read })
        })
        .catch((cause: unknown) => {
          if (live)
            setPaintError(cause instanceof Error ? cause.message : 'Reading heights failed.')
        })
    }, 120)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heightsOn, render, pendingEdits, sessionId, map, heightsRevision])

  /** Stairs just added, lit for a moment so they are seen. */
  const [stairsLit, setStairsLit] = useState<ReadonlySet<number>>(NO_SQUARES)
  useEffect(() => {
    if (stairsLit.size === 0) return undefined
    const timer = window.setTimeout(() => setStairsLit(NO_SQUARES), 1400)
    return () => window.clearTimeout(timer)
  }, [stairsLit])

  /** With Stairs armed, where stairs would go on the cliff under the pointer. */
  // Kept with the square it was planned for, so moving off it hides it at
  // once rather than when the next answer arrives. `note` is why not, when not.
  const [ghostPlan, setGhostPlan] = useState<{
    at: number
    squares: ReadonlySet<number>
    note?: string
  }>({ at: -1, squares: NO_SQUARES })
  const ghostAt = heightsOn && hover && render ? hover.y * render.width + hover.x : -1
  const ghostable = ghostAt >= 0 && !!heightsRead?.cliff[ghostAt] && !heightsRead.stairs[ghostAt]
  const stairsGhost = ghostable && ghostPlan.at === ghostAt ? ghostPlan.squares : NO_SQUARES
  /** What the paint bar says about the square under the pointer while Stairs is armed. */
  const stairsHint =
    ghostAt < 0 || !heightsRead
      ? null
      : heightsRead.stairs[ghostAt]
        ? 'Click to take these stairs away.'
        : !heightsRead.cliff[ghostAt]
          ? 'Stairs go on a cliff: hover the front of one.'
          : ghostPlan.at === ghostAt && ghostPlan.note
            ? `No stairs here: ${ghostPlan.note}.`
            : null
  useEffect(() => {
    if (!ghostable) return undefined
    let live = true
    const timer = window.setTimeout(() => {
      void requireStudioApi()
        .previewMapHeights({
          sessionId,
          group: map.group,
          number: map.number,
          pending: pendingCells(pendingEdits),
          revision: heightsRevision,
          gesture: { kind: 'stairs', at: ghostAt }
        })
        .then((planned) => {
          if (!live) return
          const refused = planned.problems.find((p) => p.kind === 'no-stairs-here')
          setGhostPlan({
            at: ghostAt,
            squares: refused ? NO_SQUARES : new Set(planned.cells.map((c) => c.index)),
            note: refused?.note
          })
        })
        .catch(() => undefined)
    }, 60)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ghostAt, ghostable, heightsRead, pendingEdits, heightsRevision])

  /** What the canvas draws for Stairs. */
  const heightsOverlay = useMemo((): HeightsOverlay | null => {
    if (!heightsOn) return null
    const outline = new Set<number>()
    for (const problem of heightsProblems)
      if (problem.kind !== 'reads-back-differently')
        for (const index of problem.squares) outline.add(index)
    return { outline, highlight: stairsLit, ghost: stairsGhost }
  }, [heightsOn, heightsProblems, stairsLit, stairsGhost])

  const heightsAsk = useRef(0)

  /** A click with Stairs armed: stairs across the cliff, or taken away. */
  const paintHeights = (cells: readonly number[], origin: { x: number; y: number }): void => {
    if (!render || cells.length === 0) return
    const at = origin.y * render.width + origin.x
    const name = heightsRead?.stairs[at] ? 'remove-stairs' : 'add-stairs'
    const ask = (heightsAsk.current += 1)
    const base = pendingEdits
    void requireStudioApi()
      .previewMapHeights({
        sessionId,
        group: map.group,
        number: map.number,
        pending: pendingCells(base),
        revision: heightsRevision,
        gesture: { kind: 'stairs', at }
      })
      .then((planned) => {
        if (ask !== heightsAsk.current) return
        const refused = planned.problems.find((problem) => problem.kind === 'no-stairs-here')
        if (refused) {
          setPaintError(`No stairs here: ${refused.note}.`)
          return
        }
        const applied = cellsOf(render)
        const next = new Map(base)
        for (const cell of planned.cells) {
          const was = decodeMapCell(applied[cell.index])
          const merged = {
            metatileId: cell.metatileId,
            collision: cell.collision,
            elevation: cell.elevation
          }
          const differs =
            merged.metatileId !== was.metatileId ||
            merged.collision !== was.collision ||
            merged.elevation !== was.elevation
          if (differs) next.set(cell.index, merged)
          else next.delete(cell.index)
        }
        gestureTitle.current = base.size === 0 ? heightsTitle(map, name) : null
        lineOnly.current = null
        setPendingEdits(next)
        setStaged(null)
        setHeightsProblems(planned.problems)
        setGhostPlan({ at: -1, squares: NO_SQUARES })
        if (name === 'add-stairs') setStairsLit(new Set(planned.cells.map((c) => c.index)))
        const outlined = planned.problems.filter((p) => p.kind !== 'reads-back-differently')
        setPaintError(
          outlined.length
            ? `${outlined.reduce((n, p) => n + p.squares.length, 0)} outlined: ${outlined[0].note}.`
            : null
        )
      })
      .catch((cause: unknown) => {
        if (ask === heightsAsk.current)
          setPaintError(cause instanceof Error ? cause.message : 'Planning the heights failed.')
      })
  }

  const stagePaint = async (
    acceptSharedLayout: boolean,
    andApply = false,
    edits: ReadonlyMap<number, PendingCell> = pendingEdits
  ): Promise<boolean> => {
    if (!render || edits.size === 0) return false
    setBusy(true)
    setPaintError(null)
    try {
      const preview = await requireStudioApi().previewMapPaint({
        sessionId: sessionId,
        group: map.group,
        number: map.number,
        target: 'map',
        edits: [...edits].map(([index, pending]) => ({
          x: index % render.width,
          y: Math.floor(index / render.width),
          ...pending
        })),
        acceptSharedLayout,
        title:
          gestureTitle.current ??
          (tidyOnly.current
            ? tidyTitle(map, edits.size)
            : paintTitle(map, edits.size, lineOnly.current, mode !== 'paint'))
      })

      if (!andApply || !preview.canApply) {
        // Edits handed in (the wall repair) wait in the paint bar like a stroke.
        setPendingEdits(new Map(edits))
        setStaged(preview)
        return false
      }

      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      gestureTitle.current = null
      setTidyNote(null)
      props.onApplied()
      setRender(await requireStudioApi().readMapRender(sessionId, map.group, map.number))
      setPendingEdits(new Map())
      setStaged(null)
      return true
    } catch (cause) {
      setPaintError(cause instanceof Error ? cause.message : 'Preparing the changes failed.')
      return false
    } finally {
      setBusy(false)
    }
  }

  /**
   * Squares whose art is a tree or a cliff piece but that walk, offered once
   * to block (`PaintNote`). Counted on the applied map, so only while nothing
   * is pending; dismissed per map and count, remembered.
   */
  const walkedWalls = useMemo(() => {
    if (!props.paints || mode !== 'paint' || render?.status !== 'ready') return []
    const walls = new Set<number>()
    for (const side of [tileSense.sense?.primary, tileSense.sense?.secondary])
      for (const tile of side?.tiles ?? []) if (tile.wall) walls.add(tile.id)
    return walls.size ? walkableWalls(cellsOf(render), (id) => walls.has(id)) : []
  }, [props.paints, mode, render, tileSense.sense])
  const [dismissedWalls, setDismissedWalls] = useState(readDismissedWalls)
  const wallsKey = `${mapKey(map)}:${walkedWalls.length}`
  const wallsOffered = dismissedWalls.has(wallsKey) ? 0 : walkedWalls.length
  /** One change, collision bits only: block ids and elevation stay as they are. */
  const blockWalls = (): void => {
    gestureTitle.current = blockedTitle(map, walkedWalls.length)
    // What this Block cuts off stays in the status bar until a path reaches it.
    if (reach?.wallsCutOffSquares.length) {
      const squares = [...watch, ...reach.wallsCutOffSquares]
      setWatched((was) => new Map(was).set(mapKey(map), squares))
    }
    lineOnly.current = null
    void stagePaint(
      acceptShared,
      true,
      new Map(walkedWalls.map((index) => [index, { collision: 1 }]))
    )
  }

  /**
   * Re-reads the map after something applied a change.
   *
   * The panels call this through `onSaved`, which is also the moment a change
   * became undoable — so the undo count is kept honest here rather than in
   * every editor that can write.
   */
  /**
   * Put the stage back where this map was left.
   *
   * Restoring happens once the canvas has a size — before that the stage has
   * nothing to scroll and the assignment is silently dropped. Recording is
   * throttled to a frame, because a scroll event fires far faster than anything
   * needs to know about it.
   */
  const stageRef = useRef<HTMLElement | null>(null)
  const canvasHost = useRef<HTMLDivElement | null>(null)
  const restored = useRef(false)
  const scrollQueued = useRef(false)
  const mapIdentity = mapKey(map)
  const { scrollMemory } = props

  /**
   * The scroller belongs to `MapCanvas`, which owns the panning gestures and
   * the wheel handling with it. It is reached through the stage rather than
   * threaded down as two more props, because the canvas has no other reason to
   * know that maps are ever left and returned to.
   *
   * The listener is native: React's `onScroll` on the stage would never see a
   * descendant scrolling, since scroll events do not bubble.
   */
  useEffect(() => {
    const scroller = stageRef.current?.querySelector<HTMLElement>('.map-canvas-scroll')
    if (!scroller) return undefined

    if (
      !restored.current &&
      (scroller.scrollWidth > scroller.clientWidth || scroller.scrollHeight > scroller.clientHeight)
    ) {
      const remembered = scrollMemory.current?.get(mapIdentity)
      restored.current = true
      if (remembered) {
        scroller.scrollLeft = remembered.left
        scroller.scrollTop = remembered.top
      }
    }

    // A scroll event fires far faster than anything needs to know about it.
    const record = (): void => {
      if (scrollQueued.current) return
      scrollQueued.current = true
      requestAnimationFrame(() => {
        scrollQueued.current = false
        scrollMemory.current?.set(mapIdentity, {
          left: scroller.scrollLeft,
          top: scroller.scrollTop
        })
      })
    }

    scroller.addEventListener('scroll', record, { passive: true })
    return () => scroller.removeEventListener('scroll', record)
  }, [scrollMemory, mapIdentity, render])

  const reload = (): void => {
    props.onApplied()
    // The rendered map is not the only thing an edit changes. A map's summary
    // carries its layout id, its dimensions, and how many maps share its
    // layout, and none of that was being re-read — so detaching a layout
    // succeeded in the ROM and left the panel still reporting 17 maps on
    // layout 62. `listVersion` already drives the re-read; nothing bumped it.
    props.onListChanged()
    void requireStudioApi()
      .readMapRender(sessionId, map.group, map.number)
      .then(setRender)
      .catch(() => undefined)
  }

  const applyPaint = async (): Promise<boolean> => {
    if (!staged) return false
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      gestureTitle.current = null
      props.onApplied()
      const refreshed = await requireStudioApi().readMapRender(sessionId, map.group, map.number)
      setRender(refreshed)
      setPendingEdits(new Map())
      setStaged(null)
      return true
    } catch (cause) {
      setPaintError(cause instanceof Error ? cause.message : 'Applying the paint failed.')
      return false
    } finally {
      setBusy(false)
    }
  }

  /**
   * ⌘⏎ commits the stroke without leaving the map.
   *
   * The commit button is at the bottom of the window and the work is under the
   * cursor; a keyboard commit is what stops the round trip. Held in a ref so the
   * listener is registered once rather than on every render of a component that
   * re-renders on every mouse move.
   */
  const commitRef = useRef<() => void>(() => undefined)

  // Written in an effect rather than during render: a ref assigned while
  // rendering is torn under concurrent rendering, and React lints for it.
  useEffect(() => {
    commitRef.current = () => {
      if (busy || pendingEdits.size === 0) return
      if (staged) void applyPaint()
      else void stagePaint(acceptShared, true)
    }
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
      event.preventDefault()
      commitRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A paint-solver stroke is committed on mouse up, as one change and one undo.
  useEffect(() => {
    if (strokeEnded > 0) commitRef.current()
  }, [strokeEnded])

  /**
   * Moving an event by dragging it.
   *
   * `x` and `y` are ordinary fields in a record that already exists, so this
   * needs no allocation and goes through the same preconditioned write as every
   * other event edit. Staged and applied in one step because a drag is already
   * a deliberate act with a visible result — and ⌘Z takes it back.
   */
  /**
   * Moves everything a drag carried, by the offset it was dragged.
   *
   * One call, one change set, one entry in the history — a range dragged
   * across the map is one gesture and undoing it should be one press. It was
   * a loop over the single-event edit, which on a project failed after the
   * first move because the writer refuses a plan whose file has changed since
   * it was made, and that write had just changed it.
   *
   * Positions come from the render rather than from the drag, so the offset
   * lands on where each event actually is.
   */
  const moveEvents = async (
    events: readonly { kind: string; index: number }[],
    by: { dx: number; dy: number }
  ): Promise<void> => {
    if (events.length === 0 || (by.dx === 0 && by.dy === 0)) return
    setBusy(true)
    setPaintError(null)
    try {
      const moves: EventMovesRequest['moves'] = []
      const labels: string[] = []
      for (const one of events) {
        const at = render?.events.find(
          (candidate) => candidate.kind === one.kind && candidate.index === one.index
        )
        if (!at) continue
        const x = at.x + by.dx
        const y = at.y + by.dy
        if (x < 0 || y < 0 || x >= (render?.width ?? 0) || y >= (render?.height ?? 0)) {
          setPaintError(
            `That would move ${events.length === 1 ? 'it' : 'part of the selection'} off the map.`
          )
          return
        }
        labels.push(at.label)
        moves.push({
          kind: one.kind as EventMovesRequest['moves'][number]['kind'],
          index: one.index,
          x,
          y
        })
      }
      if (moves.length === 0) return

      const preview = await requireStudioApi().previewEventMoves({
        sessionId,
        group: map.group,
        number: map.number,
        moves,
        title: moveTitle(map, labels)
      })
      if (!preview.canApply) {
        setPaintError(preview.blockedReason ?? 'That move cannot be applied.')
        return
      }
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      reload()
    } catch (cause) {
      setPaintError(cause instanceof Error ? cause.message : 'Moving the events failed.')
    } finally {
      setBusy(false)
    }
  }

  /**
   * Removes everything the selection holds, as one edit.
   *
   * Warps are dropped from the request rather than refused: they are addressed
   * by index from other maps, so removing one silently redirects every warp
   * pointing past it, and a range that happens to contain one should still be
   * able to remove the rest. What was skipped is said afterwards.
   */
  const removeEvents = async (
    events: readonly { kind: string; index: number }[]
  ): Promise<void> => {
    const removals = events
      .filter((one) => one.kind !== 'warp')
      .map((one) => ({
        kind: one.kind as 'object' | 'coord' | 'background',
        index: one.index
      }))
    if (removals.length === 0) {
      setPaintError('A warp cannot be removed: other maps address it by its position in the list.')
      return
    }

    setBusy(true)
    setPaintError(null)
    try {
      const preview = await requireStudioApi().previewEventRemovals({
        sessionId,
        group: map.group,
        number: map.number,
        removals,
        // A map that shares its events is confirmed elsewhere; Delete here is
        // the ordinary case and does not claim that permission.
        acceptShared: false
      })
      if (!preview.canApply) {
        setPaintError(preview.blockedReason ?? 'Those events cannot be removed.')
        return
      }
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setSelectedEvents([])
      setSelectedEvent(null)
      // The preview's own title, not a count made up here. Asking for 21
      // removals is not the same as making them: the writer also keeps back
      // objects that scripts name, so this reported "Removed 21" for a change
      // that removed 17. Whoever did the work says how much was done.
      const skipped = events.length - removals.length
      const warps = skipped > 0 ? `; left ${skipped} warp${skipped === 1 ? '' : 's'} alone` : ''
      if (skipped > 0 || preview.title.includes('keeping')) {
        setPaintError(`${preview.title}${warps}.`)
      }
      reload()
    } catch (cause) {
      setPaintError(cause instanceof Error ? cause.message : 'Removing the events failed.')
    } finally {
      setBusy(false)
    }
  }

  const inspectorOpen = props.inspectorOpen || !preferences.showStage

  return (
    <div className="map-editor">
      {resizeOpen ? (
        <MapResizeDialog
          map={map}
          onApplied={() => {
            props.onApplied()
            props.onListChanged()
            reload()
          }}
          onClose={() => setResizeOpen(false)}
          render={render}
          sessionId={sessionId}
        />
      ) : null}

      {preferences.showStage ? (
        <section
          className="map-stage"
          ref={stageRef}
          // For the capture harness, not shown: the class the paint solver is painting.
          data-paint-solver={solverKlass && solverReady ? solverKlass : undefined}
        >
          {renderError ? <div className="error-card error-card--compact">{renderError}</div> : null}

          {/* One box for the canvas and the bar that floats over it, so the bar
              is positioned against the map and not against the stage — where
              it landed on the Understanding legend and, with the panel closed,
              on the brush controls. */}
          <div className="map-canvas-host" ref={canvasHost}>
            {render?.status === 'ready' && mode !== 'tiles' ? (
              <MapMinimap
                group={map.group}
                mapHeight={render.height}
                mapWidth={render.width}
                number={map.number}
                open={props.minimapOpen}
                revision={render}
                sessionId={sessionId}
                setOpen={props.setMinimapOpen}
                stage={canvasHost}
                zoom={props.zoom}
              />
            ) : null}
            {render?.status === 'ready' && mode === 'tiles' ? (
              // Tiles is about what the map is built from, not about the map, so
              // the stage shows the metatile sheet in the canvas's place.
              <TilesStage
                onSelect={props.setSelectedMetatile}
                render={render}
                scale={props.zoom}
                selected={props.selectedMetatile}
              />
            ) : render?.status === 'ready' ? (
              <MapCanvas
                levels={levels}
                field={props.field}
                fitSignal={props.fitSignal}
                onHover={noteHover}
                onPaint={paintCells}
                onLineDrag={(cells, from) =>
                  void (!heightsOn && (penLine(cells, from) || (brush && solverPaint(cells))))
                }
                onRectangleDrag={(cells) => void (brush && solverPaint(cells))}
                onDragAbandon={dropSolverStroke}
                onPick={pickFrom}
                onMoveConnection={
                  props.editingConnections
                    ? (index, offset) => void moveConnection(index, offset)
                    : undefined
                }
                onSelectRegion={copySelection}
                onMoveEvents={(events, by) => void moveEvents(events, by)}
                onRemoveEvents={(events) => void removeEvents(events)}
                onSelectEvents={setSelectedEvents}
                selectedEvents={selectedEvents}
                onSelectEvent={setSelectedEvent}
                onPressCell={onPressCell}
                onCellMenu={(cell, at) => setCellMenu({ on: mapKey(map), cell, at })}
                onViewCells={setViewCells}
                onFollowWarp={(warp) => followWarp(warp, map, setSelectedEvent, props.onNavigate)}
                eventDraft={eventDraft}
                draftSprites={draftSprites}
                onZoom={props.setZoom}
                painting={props.paints}
                pattern={heightsOn ? HEIGHTS_STAMP : props.paintPattern}
                pendingEdits={pendingEdits}
                heights={heightsOverlay}
                rough={roughShown && preferences.showMarks ? rough : null}
                reach={roughShown && preferences.showMarks && reach ? reach.areas : null}
                focus={focus}
                tool={props.tool}
                render={render}
                selectedEvent={selectedEvent}
                showConnections={preferences.showConnections}
                showEvents={preferences.showEvents}
                showGrid={preferences.showGrid}
                showNeighbours={preferences.showNeighbours}
                showValues={preferences.showValues}
                view={preferences.view}
                senseColorOf={senseColorOf}
                zoom={props.zoom}
              />
            ) : render ? (
              <div className="error-card error-card--compact">{render.reason}</div>
            ) : (
              <div className="entity-empty-state">
                <p>Reading map…</p>
              </div>
            )}

            {cellMenu?.on === mapKey(map) ? (
              <PlayFromHereMenu
                at={cellMenu.at}
                cell={cellMenu.cell}
                group={map.group}
                number={map.number}
                onApply={
                  // What ⌘⏎ does: the reviewed patch if there is one, else stage and apply.
                  staged
                    ? applyPaint
                    : pendingEdits.size > 0
                      ? () => stagePaint(acceptShared, true)
                      : undefined
                }
                onClose={() => setCellMenu(null)}
                sessionId={sessionId}
              />
            ) : null}

            {/* Floats over the canvas rather than sitting under it. In the status
              bar it took a row of the stage, so the first stroke shrank the map
              under the cursor and Discard grew it back — the canvas moved on
              exactly the gesture that needs it still. */}
            {pendingEdits.size > 0 || staged || paintError || tidyNote ? (
              <PaintBar
                acceptShared={acceptShared}
                busy={busy}
                error={paintError}
                onAcceptShared={setAcceptShared}
                onApply={() => void applyPaint()}
                onCommit={() => void stagePaint(acceptShared, true)}
                onDiscard={() => {
                  setPendingEdits(new Map())
                  setStaged(null)
                  setPaintError(null)
                  setTidyNote(null)
                  setHeightsProblems([])
                  gestureTitle.current = null
                }}
                onStage={() => void stagePaint(acceptShared)}
                pending={pendingEdits.size}
                sharedBy={map.layoutSharedBy}
                staged={staged}
                waiting={awaitingEvidence.size > 0}
                hint={tidyNote ?? stairsHint}
              />
            ) : (
              <PaintNote
                busy={busy}
                hint={stairsHint}
                onBlock={blockWalls}
                onDismiss={() => setDismissedWalls(dismissWalls(wallsKey))}
                walls={wallsOffered}
                cutsOff={reach?.wallsCutOff ?? 0}
              />
            )}
          </div>

          {/* The colour key for the Understanding view. The materials themselves,
              to paint with, are in the side panel's palette; with the panel
              closed, an armed brush keeps its controls here. */}
          {senseOn || (brush && !props.inspectorOpen) ? (
            <SenseLegend
              error={tileSense.error}
              sense={tileSense.sense}
              brush={props.inspectorOpen ? null : brush}
              onBrush={props.paints && props.mode === 'paint' ? armBrush : null}
              onFixShapes={brush && props.paints ? fixShapes : null}
              lookup={senseOf}
              cells={shownCells}
            />
          ) : null}

          <div className="map-statusbar">
            <span className="map-statusbar-identity">
              {props.headline}
              {props.group} · {mapKey(map)} ·{' '}
              <button
                className="map-statusbar-resize"
                onClick={() => setResizeOpen(true)}
                title="Change how big this map is — also in the Layout panel"
                type="button"
              >
                {/* From the render, not from the map list: the render is what
                    re-reads after a change, and a size label that disagreed
                    with the canvas beside it would be worse than no label. */}
                {render?.status === 'ready' ? render.width : map.width} ×{' '}
                {render?.status === 'ready' ? render.height : map.height}
              </button>
            </span>
            {roughShown && rough.length > 0 ? (
              <button
                className="map-statusbar-resize map-statusbar-rough"
                onClick={nextRough}
                title="Cliff and coast squares joined in a way no other map on this tileset draws — the spots usually finished by hand. Click to go to the next one; scrub them with Tidy (T)."
                type="button"
              >
                {rough.length} rough {rough.length === 1 ? 'join' : 'joins'}
              </button>
            ) : null}
            {roughShown && reach?.areas.length ? (
              <button
                className="map-statusbar-resize map-statusbar-reach"
                onClick={nextReach}
                title={
                  'Land a player cannot walk to from where they arrive — the warps, the edges a connection crosses, the heal square' +
                  (reach.fromLargestGround
                    ? ' (nothing leads onto this map yet, so from its largest stretch of ground)'
                    : '') +
                  '. Ledges, stairs, levels and Surf follow the game. Click to go to the next one; add a path or stairs.'
                }
                type="button"
              >
                {reachLabel(reach)}
              </button>
            ) : null}
            {/* One line, clipped where it must be; the full sentence is a hover away. */}
            {(() => {
              const text = hover ? describeCell(hover, render, senseOn ? senseOf : null) : ''
              return <span title={text}>{text}</span>
            })()}
          </div>
        </section>
      ) : (
        <button
          className="map-stage-reveal"
          onClick={() => props.update({ showStage: true })}
          title="Show the map"
          type="button"
        >
          ▦ <span>{mapLabel(map)}</span>
        </button>
      )}

      {inspectorOpen ? (
        <>
          {preferences.showStage ? (
            <InspectorHandle onResize={props.setInspectorWidth} width={props.inspectorWidth} />
          ) : null}
          <aside
            className="map-inspector"
            // With the canvas away the panel is the workspace, so it takes the
            // width rather than keeping the one it was dragged to beside a map.
            style={preferences.showStage ? { width: props.inspectorWidth } : { flex: 1 }}
          >
            <MapInspector
              onStageCollision={stageCollision}
              levels={levels}
              terrain={terrain}
              onResize={() => setResizeOpen(true)}
              onShowNeighbours={props.showNeighbours}
              clipboard={props.clipboard}
              setClipboard={props.setClipboard}
              hover={inspected}
              maps={props.maps}
              map={map}
              metatileSelection={props.metatileSelection}
              setMetatileSelection={props.setMetatileSelection}
              mirrorSelection={props.mirrorSelection}
              recentMetatiles={props.recentMetatiles}
              mode={mode}
              onNavigate={props.onNavigate}
              onEditInCreator={props.onEditInCreator}
              onOpenScript={props.onOpenScript}
              onOpenPory={props.onOpenPory}
              onEditRegionPlacement={props.onEditRegionPlacement}
              onReload={reload}
              onSelectEvent={setSelectedEvent}
              eventsWhere={{ pressed: pressedCell, view: viewCells, range: selectedEvents }}
              onEventDraft={setEventDraft}
              eventDraft={eventDraft}
              draftSprites={draftSprites}
              facingByMovementType={render?.facingByMovementType ?? []}
              render={render}
              revision={props.romVersion}
              selectedEvent={selectedEvent}
              selectedMetatile={props.selectedMetatile}
              sessionId={sessionId}
              collisionValue={props.collisionValue}
              elevationValue={props.elevationValue}
              terrainKind={props.terrainKind}
              setTerrainKind={props.setTerrainKind}
              setCollisionValue={props.setCollisionValue}
              setElevationValue={props.setElevationValue}
              setSelectedMetatile={chooseBlock}
              palette={
                props.paints
                  ? {
                      kind: materialsShown ? 'materials' : 'blocks',
                      onKind: (kind) => {
                        setPaletteKind(kind)
                        if (kind === 'blocks') armBrush(null)
                      },
                      materials: materialsShown ? (
                        <MaterialPalette
                          fixScope={fixScope}
                          render={render}
                          brush={brush}
                          cells={shownCells}
                          error={tileSense.error}
                          lookup={senseOf}
                          onBrush={armBrush}
                          onFixShapes={brush ? fixShapes : null}
                          sense={tileSense.sense}
                          stairs={heightsOn}
                          onStairs={() => armStairs(!heightsOn)}
                        />
                      ) : null
                    }
                  : undefined
              }
              setView={(view) => props.update({ view })}
              view={preferences.view}
            />
          </aside>
        </>
      ) : null}
    </div>
  )
}

/**
 * The bar that turns a stroke into a reviewable change.
 *
 * Paint is never written straight through: it is staged as a ChangeSet whose
 * exact bytes can be inspected, then applied, then saved with Save As.
 *
 * What changed, and why: the shared-layout acknowledgement used to live here, in
 * state that was destroyed every time the bar unmounted — which is after every
 * single commit. 143 of 518 maps share a layout, so that meant re-ticking
 * the same box before every stroke. The warning is about the *map*, not about
 * the gesture, so it belongs to the map and is asked once.
 */
function PaintBar({
  hint,
  pending,
  staged,
  busy,
  error,
  sharedBy,
  acceptShared,
  onAcceptShared,
  onStage,
  onCommit,
  onApply,
  onDiscard,
  waiting
}: {
  /** Permissions are still to be planned: the map's tile sense has not arrived. */
  readonly waiting: boolean
  /** What Stairs says about the square under the pointer. */
  readonly hint: string | null
  readonly pending: number
  readonly staged: ChangeSetPreview | null
  readonly busy: boolean
  readonly error: string | null
  readonly sharedBy: number
  readonly acceptShared: boolean
  readonly onAcceptShared: (accepted: boolean) => void
  readonly onStage: () => void
  readonly onCommit: () => void
  readonly onApply: () => void
  readonly onDiscard: () => void
}): React.JSX.Element {
  const shared = sharedBy > 1
  const blocked = busy || waiting || pending === 0 || (shared && !acceptShared)

  return (
    <div className="paint-bar">
      <span className="paint-bar-count">
        {staged
          ? `${staged.changedByteCount} ${staged.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
          : `${pending} ${pending === 1 ? 'cell' : 'cells'} changed`}
      </span>

      {shared && !acceptShared ? (
        <label className="map-toggle paint-bar-shared">
          <input
            checked={acceptShared}
            onChange={(event) => onAcceptShared(event.target.checked)}
            type="checkbox"
          />
          <span title="These maps do not have copies of this grid — they point at the same one. Painting here paints all of them. To give this map its own copy, open Map → Layout and detach the layout first.">
            This layout is used by {sharedBy} maps — change all of them
          </span>
        </label>
      ) : null}

      {error ? <span className="map-head-problem">{error}</span> : null}
      {hint && !error ? <span className="crud-command-note">{hint}</span> : null}
      {waiting ? (
        <span className="crud-command-note paint-bar-waiting">
          Permissions not set yet: still reading this map&rsquo;s blocks
        </span>
      ) : null}

      <div className="paint-bar-actions">
        {staged ? (
          <button
            className="button button--primary"
            disabled={busy}
            onClick={onApply}
            type="button"
          >
            Apply
          </button>
        ) : (
          <>
            {/* Review is the old two-step, kept for anyone who wants to read the
                patch. It is the quiet button because wanting to read 40 bytes of
                metatile ids is the rarer intent. */}
            <button
              className="button button--quiet"
              disabled={blocked}
              onClick={onStage}
              title="Work out the bytes and show them, without applying. Same checks as Commit — this one just shows its working first."
              type="button"
            >
              Review
            </button>
            <button
              className="button button--primary"
              disabled={blocked}
              onClick={onCommit}
              title="Apply this stroke (⌘⏎). The change is written to a copy of the ROM, read back to check it came out right, and only then kept. Undo with ⌘Z; nothing reaches a file until Save As."
              type="button"
            >
              Commit
            </button>
          </>
        )}
        <button className="button button--quiet" disabled={busy} onClick={onDiscard} type="button">
          Discard
        </button>
      </div>
    </div>
  )
}

/**
 * The hovered cell, in words where the ROM has numbers.
 *
 * The behavior is the field that decides whether a tile is grass, water, or a
 * door — the thing a mapper is usually checking — and `metatileBehaviorName`
 * has been able to name it all along. Showing `0x02` when `MB_TALL_GRASS` was
 * one call away is the difference between a map editor and a hex editor with
 * pictures.
 *
 * The raw ids stay alongside the name: this ROM may have repurposed a behavior,
 * and the name describes what stock Emerald does with the value.
 */
function describeCell(
  hover: HoveredCell,
  render: MapRender | null,
  senseOf: ((metatileId: number) => SenseCell | null) | null
): string {
  const metatileId = hover.raw & 0x3ff
  const id = metatileId.toString(16).toUpperCase().padStart(3, '0')
  const parts = [
    `${hover.x}, ${hover.y}`,
    `tile 0x${id}`,
    `coll ${(hover.raw >> 10) & 3}`,
    `elev ${(hover.raw >> 12) & 15}`
  ]

  if (render?.status === 'ready') {
    const behavior = createMetatileReader(render)(metatileId)?.attributes.behavior
    if (behavior !== undefined) {
      const name = metatileBehaviorName(behavior)
      parts.push(name || `behavior 0x${behavior.toString(16).toUpperCase().padStart(2, '0')}`)

      // What the square is, from all three read together — the answer the raw
      // fields spell out but never state. Led with, because it is what a person
      // is actually asking when they point at a tile.
      const cell = {
        collision: (hover.raw >> 10) & 3,
        elevation: (hover.raw >> 12) & 15,
        behavior: name
      }
      parts.unshift(TERRAIN[terrainOf(cell)].label)
      const wrong = terrainMismatch(cell)
      if (wrong !== null) parts.push(`⚠ ${wrong}`)
    }
  }

  // With the Understanding view up, what the tile *is* leads: the question a
  // person pointing at a cliff edge is asking.
  const sense = senseOf?.(metatileId)
  if (sense) parts.unshift(describeSense(sense))
  return parts.join(' · ')
}

/** Where each tileset's reading comes from, in words. */
function senseSources(sense: MapTileSense): string[] {
  return [sense.primary, sense.secondary]
    .filter((side): side is TilesetSense => side !== null)
    .map(
      (side, k) =>
        `${k === 0 ? 'Main tileset' : 'Town tileset'}: ${
          side.source === 'verified'
            ? 'verified table'
            : side.inherited > 0
              ? `verified for ${side.inherited} blocks, the rest learned from ${side.mapsRead} maps`
              : `learned from ${side.mapsRead} maps`
        }`
    )
}

/** How the palette speaks about each kind of kit. */
const KIT_WORDS = {
  path: {
    heading: 'Paths',
    one: 'a path',
    title:
      'Edged ground you walk on: a path, a beach, a patch of grass. Painted only with walkable pieces, never a fence or a ledge.',
    how: 'Brush, rectangle or fill: each square takes the piece for what is beside it, and it joins any of this path already there. A one-square line becomes two wide. Only these pieces are ever painted.'
  },
  water: {
    heading: 'Water',
    one: 'water',
    title:
      'Ponds and sea: paint an area and it gets its banks, with the south shore on the land below as Game Freak draws it.',
    how: 'Paint the area the water should cover: the banks go round it, and its bottom row becomes the shore. It joins any of this water already there.'
  },
  mountain: {
    heading: 'Mountains',
    one: 'a mountain',
    title:
      'Raised ground: paint an area and it becomes a hill — rims on top, cliff faces at the bottom.',
    how: 'Paint the area the hill should cover: its top row becomes the rim, its sides and bottom the cliff faces. For a cliff drawn as a line with one block, use Fix shapes.'
  }
} as const

/**
 * A path kit drawn as Game Freak lays it: corners, edges and inside in a 3×3,
 * so a row reads as the path it paints rather than as its name.
 */
function KitPreview(props: {
  readonly kit: PieceSet
  readonly render: MapRender
  readonly scale: number
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  const { kit, render } = props
  useEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const grid = [
      [kit['corner-tl'], kit.top, kit['corner-tr']],
      [kit.left, kit.interior, kit.right],
      [kit['corner-bl'], kit.bottom, kit['corner-br']]
    ]
    const size = METATILE_PIXELS * 3
    const rgba = new Uint8ClampedArray(size * size * 4)
    const pair = tilesetPairOf(render)
    const capacities = capacitiesOf(render)
    const metatileFor = createMetatileReader(render)
    grid.forEach((line, y) =>
      line.forEach((id, x) => {
        const metatile = id === undefined ? null : metatileFor(id)
        if (metatile)
          composeMetatileRgba(
            metatile,
            pair,
            capacities,
            new Uint8Array(rgba.buffer),
            x * METATILE_PIXELS,
            y * METATILE_PIXELS,
            size
          )
      })
    )
    canvas.width = size
    canvas.height = size
    context.putImageData(new ImageData(rgba, size, size), 0, 0)
  }, [kit, render])
  const shown = METATILE_PIXELS * 3 * props.scale
  return (
    <canvas
      className="kit-preview"
      ref={ref}
      style={{ width: shown, height: shown, imageRendering: 'pixelated' }}
    />
  )
}

/**
 * The palette's other half: paint with a material instead of a block.
 *
 * It lives where the blocks do because it is the same choice — what the brush
 * puts down. It used to be a row of chips under the canvas, reached by turning
 * on the Understanding overlay first; nothing in the palette said it existed.
 */
function MaterialPalette(props: {
  /** Squares Fix would act on that you drew since the last commit; null = nothing drawn. */
  readonly fixScope: number | null
  readonly render: MapRender | null
  readonly sense: MapTileSense | null
  readonly error: string | null
  readonly brush: MaterialBrush | null
  readonly onBrush: (brush: MaterialBrush | null) => void
  readonly onFixShapes: (() => void) | null
  readonly lookup: (metatileId: number) => SenseCell | null
  readonly cells: Uint16Array | null
  /** Stairs is armed; `onStairs` toggles it. */
  readonly stairs: boolean
  readonly onStairs: () => void
}): React.JSX.Element {
  const entries = useMemo(
    () => (props.cells ? senseLegend(props.lookup, props.cells) : []),
    [props.lookup, props.cells]
  )
  if (props.error) return <p className="map-head-problem">{props.error}</p>
  if (!props.sense) return <p className="crud-command-note">Reading what the tiles are…</p>
  const { brush, onBrush } = props
  const onMap = new Set(entries.map((e) => `${e.side}:${e.index}`))
  const others = brushMaterials(props.sense).filter((m) => !onMap.has(`${m.side}:${m.index}`))
  const paths = pathKitBrushes(props.sense)
  // Fix acts on what you drew since the last commit, and only that: run over
  // a finished map it reworked art nobody asked it to touch.
  const fixLabel = (verb: string): string =>
    props.fixScope !== null ? `${verb}: what you drew (${props.fixScope})` : verb
  const fixWhat =
    props.fixScope !== null
      ? `the ${props.fixScope} squares you drew since your last commit`
      : `what you draw with ${brush?.name ?? 'it'} (draw first: it never touches the rest of the map)`
  const ready = props.render?.status === 'ready' ? props.render : null
  const pathRow = (m: MaterialBrush): React.JSX.Element => {
    const armed = sameBrush(brush, m)
    return (
      <button
        aria-pressed={armed}
        className={armed ? 'material-row material-row--armed' : 'material-row'}
        key={`${m.side}:${m.seed}`}
        onClick={() => onBrush(armed ? null : m)}
        title={
          armed
            ? 'Painting this — click to put it down'
            : `Paint ${KIT_WORDS[m.kind ?? 'path'].one}: ${m.name}`
        }
        type="button"
      >
        {ready && m.kit ? <KitPreview kit={m.kit} render={ready} scale={1} /> : null}
        <span>{m.name}</span>
      </button>
    )
  }
  const row = (m: MaterialBrush, count: number | null): React.JSX.Element => {
    const armed = sameBrush(brush, m)
    return (
      <button
        aria-pressed={armed}
        className={armed ? 'material-row material-row--armed' : 'material-row'}
        key={`${m.side}:${m.index}`}
        onClick={() => onBrush(armed ? null : m)}
        title={armed ? 'Painting with this — click to put it down' : `Paint with ${m.name}`}
        type="button"
      >
        <i style={{ background: m.color }} />
        <span>{m.name}</span>
        {count !== null ? <small>{count}</small> : null}
      </button>
    )
  }
  return (
    <div className="material-palette">
      {brush?.kit ? (
        <div className="material-armed">
          <div className="material-armed-name">
            <i style={{ background: brush.color }} />
            <span>
              Painting {KIT_WORDS[brush.kind ?? 'path'].one}: <b>{brush.name}</b>
            </span>
          </div>
          {ready ? <KitPreview kit={brush.kit} render={ready} scale={2} /> : null}
          <p>{KIT_WORDS[brush.kind ?? 'path'].how}</p>
          {props.onFixShapes ? (
            <>
              <button className="button button--primary" onClick={props.onFixShapes} type="button">
                {fixLabel(brush.kind === 'mountain' ? 'Fix shapes' : 'Fix edges')}
              </button>
              <p>
                {brush.kind === 'mountain'
                  ? 'Drew a cliff as a line with one block? This turns '
                  : 'Drew it with the inside piece alone? This gives '}
                {fixWhat}
                {brush.kind === 'mountain' ? ' into a cliff' : ' its edges and corners'}. You review
                it before anything is written.
              </p>
            </>
          ) : null}
        </div>
      ) : brush ? (
        <div className="material-armed">
          <div className="material-armed-name">
            <i style={{ background: brush.color }} />
            Painting <b>{brush.name}</b>
          </div>
          <p>Brush, fill or rectangle: edges, corners and bends are picked for you.</p>
          {props.onFixShapes ? (
            <>
              <button className="button button--primary" onClick={props.onFixShapes} type="button">
                {fixLabel('Fix shapes')}
              </button>
              <p>
                Drew it with one block — a whole cliff in &ldquo;bottom&rdquo;? This turns {fixWhat}{' '}
                into the right pieces. You review it before anything is written.
              </p>
            </>
          ) : null}
        </div>
      ) : props.stairs ? (
        <div className="material-armed">
          <div className="material-armed-name">
            Placing <b>Stairs</b>
          </div>
          <p>
            Hover the front of a cliff (its south face) to see where they go, click to put them
            across it. Click stairs to take them away.
          </p>
        </div>
      ) : (
        <p className="material-hint">
          Pick a path or a material, then paint with any tool: edges, corners and bends are picked
          for you. Right-click a square on the map to paint with what it is.
        </p>
      )}
      {(['path', 'water', 'mountain'] as const).map((kind) => {
        const kits = paths.filter((m) => (m.kind ?? 'path') === kind)
        return kits.length ? (
          <div className="material-group" key={kind}>
            <h4 title={KIT_WORDS[kind].title}>{KIT_WORDS[kind].heading}</h4>
            {kits.map(pathRow)}
            {kind === 'mountain' ? (
              <button
                aria-pressed={props.stairs}
                className={props.stairs ? 'material-row material-row--armed' : 'material-row'}
                onClick={props.onStairs}
                title={
                  props.stairs
                    ? 'Placing stairs — click to put it down'
                    : 'Click the front of a cliff to put stairs across it; click stairs to take them away'
                }
                type="button"
              >
                <span>Stairs</span>
              </button>
            ) : null}
          </div>
        ) : null
      })}
      {entries.length ? (
        <div className="material-group">
          <h4>On this map</h4>
          {entries.map((e) =>
            row({ side: e.side, index: e.index, name: e.name, color: e.color }, e.cells)
          )}
        </div>
      ) : null}
      {others.length ? (
        <div className="material-group">
          <h4>Also in these tilesets</h4>
          {others.map((m) => row(m, null))}
        </div>
      ) : null}
      <p className="material-source">{senseSources(props.sense).join(' · ')}</p>
    </div>
  )
}

/**
 * Which materials this map paints, and where the answers come from.
 *
 * Says "verified" only for the retail outdoor tileset, whose table was checked
 * block by block; everything else is learned live and labelled so.
 */
function SenseLegend(props: {
  readonly sense: MapTileSense | null
  readonly brush: MaterialBrush | null
  /** Arms a material as the brush; null where clicking should not paint. */
  readonly onBrush: ((brush: MaterialBrush | null) => void) | null
  /** Turns every square of the armed material into its right pieces. */
  readonly onFixShapes: (() => void) | null
  readonly error: string | null
  readonly lookup: (metatileId: number) => SenseCell | null
  readonly cells: Uint16Array | null
}): React.JSX.Element {
  const entries = useMemo(
    () => (props.cells ? senseLegend(props.lookup, props.cells) : []),
    [props.lookup, props.cells]
  )
  if (props.error)
    return <div className="map-sense-legend map-sense-legend--error">{props.error}</div>
  if (!props.sense) return <div className="map-sense-legend">Reading what the tiles are…</div>
  const sources = senseSources(props.sense)
  const { brush, onBrush } = props
  const armed = (side: string, index: number): boolean =>
    brush !== null && brush.side === side && brush.index === index
  const chip = (m: MaterialBrush, title: string): React.JSX.Element =>
    onBrush ? (
      <button
        aria-pressed={armed(m.side, m.index)}
        className={
          armed(m.side, m.index) ? 'map-sense-chip map-sense-chip--armed' : 'map-sense-chip'
        }
        key={`${m.side}:${m.index}`}
        onClick={() => onBrush(armed(m.side, m.index) ? null : m)}
        title={`${title} — click to paint with it`}
        type="button"
      >
        <i style={{ background: m.color }} />
        {m.name}
      </button>
    ) : (
      <span className="map-sense-chip" key={`${m.side}:${m.index}`} title={title}>
        <i style={{ background: m.color }} />
        {m.name}
      </span>
    )
  return (
    <div className="map-sense-legend" aria-label="What the tiles are">
      {brush ? (
        <div className="map-sense-brush">
          <i style={{ background: brush.color }} />
          <span>
            Painting <b>{brush.name}</b>: edges and corners are chosen for you. Pick a block in the
            palette to paint blocks again.
          </span>
          {props.onFixShapes ? (
            <button
              className="map-tool"
              onClick={props.onFixShapes}
              title={`Turn every square of ${brush.name} on this map into the right pieces: edges, corners and bends. Lines drawn with one edge block become a proper cliff; nothing is applied until you commit.`}
              type="button"
            >
              Fix shapes
            </button>
          ) : null}
          {onBrush ? (
            <button className="map-tool" onClick={() => onBrush(null)} type="button">
              Stop
            </button>
          ) : null}
        </div>
      ) : null}
      {entries.map((entry) =>
        chip(
          { side: entry.side, index: entry.index, name: entry.name, color: entry.color },
          `${entry.cells} squares on this map`
        )
      )}
      <span className="map-sense-source">{sources.join(' · ')}</span>
    </div>
  )
}

/** Heights paints one square at a time; the tools (fill, rectangle, line) give the shape. */
const HEIGHTS_STAMP: PaintPattern = singlePattern({})
