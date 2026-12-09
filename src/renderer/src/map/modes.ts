import type { MapViewMode } from './overlays'

/**
 * What the editor is being used for right now.
 *
 * The mode decides the whole workspace: which layers the canvas draws, what the
 * side panel holds, and what a click does. Before this existed the same screen
 * carried every tool's chrome at once, so painting competed with event markers,
 * neighbour previews, and a metatile palette nobody was using.
 */
export type MapMode = 'paint' | 'permissions' | 'events' | 'tiles'

export interface MapModeDefinition {
  readonly id: MapMode
  readonly label: string
  readonly glyph: string
  readonly hint: string
  /** What clicking the canvas does in this mode. */
  readonly click:
    'paint' | 'permission' | 'select-event' | 'select-connection' | 'select-metatile' | 'inspect'
  /** Defaults applied on entering the mode; the user can still change them. */
  readonly defaults: MapViewPreferences
  /** Toggles worth offering here. Anything absent is not relevant to the task. */
  readonly options: readonly ViewOption[]
}

export type ViewOption = 'grid' | 'events' | 'connections' | 'neighbours' | 'values' | 'marks'

/**
 * Per-mode view state.
 *
 * Held per mode rather than globally so the overlays set up for painting are
 * still there after a trip through Events.
 *
 * Zoom is deliberately *not* here. It is not a property of the task but of how
 * closely you are looking at the map, and that does not change because you
 * switched from placing tiles to placing people.
 */
export interface MapViewPreferences {
  readonly view: MapViewMode
  /** Whether the canvas is on screen at all. Data has no use for it. */
  readonly showStage: boolean
  readonly showGrid: boolean
  readonly showEvents: boolean
  readonly showConnections: boolean
  readonly showNeighbours: boolean
  readonly showValues: boolean
  /** Rough-join and can't-reach outlines; their counts stay in the status bar either way. */
  readonly showMarks: boolean
}

const BASE: MapViewPreferences = {
  view: 'map',
  showStage: true,
  showGrid: false,
  showEvents: false,
  showConnections: false,
  showNeighbours: false,
  showValues: false,
  showMarks: false
}

export const MAP_MODES: readonly MapModeDefinition[] = [
  {
    id: 'paint',
    label: 'Paint',
    glyph: '✎',
    hint: 'Draw metatiles from the palette',
    click: 'paint',
    defaults: { ...BASE, showGrid: true, showMarks: true },
    options: ['grid', 'events', 'neighbours', 'connections', 'marks']
  },
  {
    id: 'permissions',
    label: 'Permissions',
    glyph: '⊞',
    hint: 'Set collision and elevation',
    click: 'permission',
    // The digits are off by default: the colour already says what each
    // square is, and a 0 or 1 on every cell hid the art being diagnosed. They
    // are one tick away in Show for anyone reading the raw numbers.
    defaults: { ...BASE, view: 'collision', showGrid: true },
    options: ['grid', 'values', 'neighbours', 'connections']
  },
  {
    id: 'events',
    label: 'Events',
    glyph: '☻',
    hint: 'Place and edit people, warps, triggers, and signs',
    click: 'select-event',
    defaults: { ...BASE, showEvents: true },
    options: ['grid', 'events', 'neighbours', 'connections']
  },
  {
    id: 'tiles',
    label: 'Tiles',
    glyph: '▨',
    hint: 'Inspect the tilesets this map is built from',
    click: 'select-metatile',
    // The stage shows the metatile sheet rather than the map, so the map's own
    // overlays have nothing to draw on.
    defaults: { ...BASE },
    options: []
  }
]

export function modeDefinition(mode: MapMode): MapModeDefinition {
  return MAP_MODES.find((candidate) => candidate.id === mode) ?? MAP_MODES[0]
}

/** Starting preferences for every mode. */
export function defaultPreferences(): Record<MapMode, MapViewPreferences> {
  return Object.fromEntries(MAP_MODES.map((mode) => [mode.id, mode.defaults])) as Record<
    MapMode,
    MapViewPreferences
  >
}
