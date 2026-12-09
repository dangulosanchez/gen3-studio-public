import { defaultPreferences, MAP_MODES, type MapMode, type MapViewPreferences } from './modes'
import { MAP_TOOLS, type MapTool } from './tools'

/**
 * Where you were in the map editor, kept across a trip to another studio.
 *
 * Switching editors unmounts this one, so every piece of view state went back
 * to its default: the map you were editing, the mode you were in, the zoom you
 * had set, the block you had picked. Opening a script to check something and
 * coming back to Petalburg Woods at 2× in Paint mode — from Littleroot, at the
 * default everything — is a small tax paid dozens of times an hour.
 *
 * Only *view* state lives here. Unapplied edits are not remembered on purpose:
 * they are already guarded by the confirmation that fires when you leave, and a
 * draft restored silently from a previous session is a change nobody remembers
 * making. What comes back is where you were standing, never what you had typed.
 */

export interface MapWorkspaceMemory {
  /** `group.number`, or null when nothing was open. */
  readonly selectedKey: string | null
  readonly mode: MapMode
  readonly zoom: number
  readonly tool: MapTool
  readonly selectedMetatile: number
  readonly collisionValue: number
  readonly elevationValue: number
  readonly inspectorOpen: boolean
  /**
   * The side panel's width, one per mode.
   *
   * Paint's panel is the palette, which a mapper scrolls all day and which
   * shows more of the sheet the wider it is; Events and Permissions hold a list
   * and a short form, and every pixel they do not need is canvas width taken
   * from the map you are placing things on. One number for all four meant
   * dragging the handle back and forth on every mode switch.
   *
   * Whether the panel is open stays one setting: hiding it is a statement about
   * the whole workspace ("give me the map"), and a panel that reappeared on
   * switching modes would undo it behind your back.
   */
  readonly inspectorWidths: Record<MapMode, number>
  readonly treePinned: boolean
  /** Paint mode writes each block's collision and elevation along with it. */
  readonly paintPermissions: boolean
  /** The corner overview, open or folded to a chip. */
  readonly minimapOpen: boolean
  readonly preferences: Record<MapMode, MapViewPreferences>
}

export function defaultWorkspaceMemory(): MapWorkspaceMemory {
  return {
    selectedKey: null,
    mode: 'paint',
    zoom: 2,
    tool: 'brush',
    selectedMetatile: 0,
    collisionValue: 1,
    elevationValue: 3,
    inspectorOpen: true,
    inspectorWidths: { ...DEFAULT_INSPECTOR_WIDTHS },
    treePinned: false,
    paintPermissions: true,
    minimapOpen: true,
    preferences: defaultPreferences()
  }
}

/**
 * First-run side panel widths, measured at 1600×1000 with the Explorer open.
 *
 * Paint is sized in palette strips, not columns. The palette draws whole
 * 8-wide strips so the tileset's drawings stay intact (`sheet-layout.ts`), so
 * only multiples of 8 columns count: the sheet loses 18 px to the panel's
 * border and padding, a column is 32 px at 2×, and 8 columns need 274. This
 * was 402 — "12 columns" — until the strips landed, after which it showed the
 * same 8 with 128 px of empty margin and a narrower map. 300 shows 8 at 2×
 * (26 px spare, under a column) and 16 at 1×; 16 at 2× would need 530, which
 * leaves a 1366-wide window too little map. Kept equal to the old single
 * default so nobody's Paint panel jumps.
 *
 * Events and Permissions at 260 hand 40 px back to the canvas over the old
 * width — 160 px more map than Paint — and still hold an event row (name,
 * position, Script, Remove) on one line. Tiles keeps the old 300: its panel is
 * the tileset inspector, which nobody asked to change.
 */
export const DEFAULT_INSPECTOR_WIDTHS: Readonly<Record<MapMode, number>> = {
  paint: 300,
  permissions: 260,
  events: 260,
  tiles: 300
}

/** The one width every mode shared before widths were per mode. */
const LEGACY_DEFAULT_WIDTH = 300

const STORAGE_KEY = 'gen3-studio.map-workspace.v1'

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function numberIn(value: unknown, minimum: number, maximum: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(minimum, Math.min(maximum, value))
    : fallback
}

/** A remembered `group.number`, or null if it is not one. */
function mapKey(value: unknown): string | null {
  return typeof value === 'string' && /^\d+\.\d+$/u.test(value) ? value : null
}

function viewPreferences(value: unknown, fallback: MapViewPreferences): MapViewPreferences {
  const candidate = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const view = candidate.view
  return {
    view:
      view === 'map' ||
      view === 'collision' ||
      view === 'elevation' ||
      view === 'levels' ||
      view === 'terrain' ||
      view === 'sense'
        ? view
        : fallback.view,
    showStage: boolean(candidate.showStage, fallback.showStage),
    showGrid: boolean(candidate.showGrid, fallback.showGrid),
    showEvents: boolean(candidate.showEvents, fallback.showEvents),
    showConnections: boolean(candidate.showConnections, fallback.showConnections),
    showNeighbours: boolean(candidate.showNeighbours, fallback.showNeighbours),
    showValues: boolean(candidate.showValues, fallback.showValues),
    showMarks: boolean(candidate.showMarks, fallback.showMarks)
  }
}

/**
 * Each mode's width, from either shape the store has held.
 *
 * Before widths were per mode there was one `inspectorWidth`. Someone who had
 * dragged it to 420 chose 420 for every mode, so it seeds all four. But it was
 * written on every mount whether or not anyone dragged, so a stored 300 says
 * nothing about a choice — that one gets the new per-mode defaults instead.
 */
function inspectorWidths(
  candidate: Record<string, unknown>,
  fallback: Record<MapMode, number>
): Record<MapMode, number> {
  const stored =
    candidate.inspectorWidths && typeof candidate.inspectorWidths === 'object'
      ? (candidate.inspectorWidths as Record<string, unknown>)
      : null
  const legacy = candidate.inspectorWidth
  const shared =
    !stored && typeof legacy === 'number' && legacy !== LEGACY_DEFAULT_WIDTH ? legacy : undefined
  return Object.fromEntries(
    MAP_MODES.map((mode) => [
      mode.id,
      numberIn(stored?.[mode.id] ?? shared, 220, 900, fallback[mode.id])
    ])
  ) as Record<MapMode, number>
}

/**
 * What was stored, made safe to use.
 *
 * Every field is validated rather than trusted. The store outlives the code
 * that wrote it — a value from an older build, a hand-edited entry, or a
 * half-written blob must degrade to the default rather than put the editor in
 * a state it cannot draw.
 */
export function parseWorkspaceMemory(value: unknown): MapWorkspaceMemory {
  const fallback = defaultWorkspaceMemory()
  const candidate = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

  const storedPreferences =
    candidate.preferences && typeof candidate.preferences === 'object'
      ? (candidate.preferences as Record<string, unknown>)
      : {}

  return {
    selectedKey: mapKey(candidate.selectedKey),
    mode: MAP_MODES.some((mode) => mode.id === candidate.mode)
      ? (candidate.mode as MapMode)
      : fallback.mode,
    zoom: numberIn(candidate.zoom, 0.25, 8, fallback.zoom),
    tool: MAP_TOOLS.some((tool) => tool.id === candidate.tool)
      ? (candidate.tool as MapTool)
      : fallback.tool,
    selectedMetatile: Math.trunc(numberIn(candidate.selectedMetatile, 0, 0x3ff, 0)),
    collisionValue: Math.trunc(numberIn(candidate.collisionValue, 0, 3, fallback.collisionValue)),
    elevationValue: Math.trunc(numberIn(candidate.elevationValue, 0, 15, fallback.elevationValue)),
    inspectorOpen: boolean(candidate.inspectorOpen, fallback.inspectorOpen),
    inspectorWidths: inspectorWidths(candidate, fallback.inspectorWidths),
    treePinned: boolean(candidate.treePinned, fallback.treePinned),
    paintPermissions: boolean(candidate.paintPermissions, fallback.paintPermissions),
    minimapOpen: boolean(candidate.minimapOpen, fallback.minimapOpen),
    preferences: Object.fromEntries(
      MAP_MODES.map((mode) => [
        mode.id,
        viewPreferences(storedPreferences[mode.id], fallback.preferences[mode.id])
      ])
    ) as Record<MapMode, MapViewPreferences>
  }
}

export function readWorkspaceMemory(): MapWorkspaceMemory {
  if (typeof window === 'undefined') return defaultWorkspaceMemory()
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    return stored ? parseWorkspaceMemory(JSON.parse(stored)) : defaultWorkspaceMemory()
  } catch {
    return defaultWorkspaceMemory()
  }
}

export function writeWorkspaceMemory(memory: MapWorkspaceMemory): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memory))
  } catch {
    // Remembering where you were is a convenience. A blocked or full store
    // must never stop the editor working.
  }
}

/**
 * The map to open, given what was remembered and what this ROM has.
 *
 * A remembered map is only reopened if this ROM still has it. Hacks get maps
 * added and removed, and a different ROM may not have 24.78 at all — reopening
 * a key that resolves to nothing would leave the editor on a blank map with no
 * way to tell why.
 */
export function mapToReopen(
  remembered: string | null,
  exists: (key: string) => boolean
): string | null {
  return remembered !== null && exists(remembered) ? remembered : null
}

const WALLS_KEY = 'gen3-studio.wall-repair-dismissed.v1'

/**
 * The wall repairs someone waved away, as `group.number:count`. Keyed by the
 * count too, so a map that gains more walkable trees asks again, and one
 * that does not stays quiet.
 */
export function readDismissedWalls(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(WALLS_KEY) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.filter((k) => typeof k === 'string') : [])
  } catch {
    return new Set()
  }
}

export function dismissWalls(key: string): ReadonlySet<string> {
  // The newest 200 are plenty; the store must not grow forever.
  const next = [...readDismissedWalls(), key].slice(-200)
  try {
    window.localStorage.setItem(WALLS_KEY, JSON.stringify(next))
  } catch {
    // A blocked store only means the chip asks again next time.
  }
  return new Set(next)
}
