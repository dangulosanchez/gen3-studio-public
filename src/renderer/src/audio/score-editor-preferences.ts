/** The studio's detail panel: which tab, and whether it is showing. */
export const STUDIO_PANEL_TABS = [
  'selection',
  'part',
  'mixer',
  'keyboard',
  'drums',
  'arrange',
  'checks'
] as const
export type StudioPanelTab = (typeof STUDIO_PANEL_TABS)[number]

export interface ScoreEditorPreferences {
  readonly zoom: number
  readonly rowZoom: number
  readonly gridTicks: number
  readonly beatsPerBar: number
  readonly drawBeats: number
  readonly mode: 'roll' | 'tracks'
  readonly followPlayhead: boolean
  readonly panelTab: StudioPanelTab
  readonly panelOpen: boolean
  /** Dragged heights, per tab: the key map wants room that Selection does not. */
  readonly panelHeights: Partial<Readonly<Record<StudioPanelTab, number>>>
  readonly partsWidth: number
  readonly partsCollapsed: boolean
  readonly velocityHeight: number
  readonly automationHeight: number
  /** Listen as the game's default sound setting does, and with its 13 kHz grit. */
  readonly outputMono: boolean
  readonly outputHardware: boolean
}

/** The sizes a layout reset returns to; the panel's default height is in CSS. */
export const STUDIO_LAYOUT_DEFAULTS = {
  panelHeights: {},
  partsWidth: 228,
  partsCollapsed: false,
  velocityHeight: 112,
  automationHeight: 30
} as const satisfies Pick<
  ScoreEditorPreferences,
  'panelHeights' | 'partsWidth' | 'partsCollapsed' | 'velocityHeight' | 'automationHeight'
>

export const DEFAULT_SCORE_EDITOR_PREFERENCES: ScoreEditorPreferences = {
  zoom: 0.35,
  rowZoom: 1,
  gridTicks: 6,
  beatsPerBar: 4,
  drawBeats: 0.5,
  mode: 'roll',
  followPlayhead: true,
  panelTab: 'selection',
  // Hidden until asked for: the score is what a session opens on.
  panelOpen: false,
  ...STUDIO_LAYOUT_DEFAULTS,
  outputMono: false,
  outputHardware: false
}

export const PANEL_HEIGHT_RANGE = [100, 900] as const
export const PARTS_WIDTH_RANGE = [160, 420] as const
export const LANE_HEIGHT_RANGE = [24, 240] as const

const STORAGE_KEY = 'gen3-studio.score-editor-preferences.v1'

function finiteIn(value: unknown, minimum: number, maximum: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(minimum, Math.min(maximum, value))
    : fallback
}

export function parseScoreEditorPreferences(value: unknown): ScoreEditorPreferences {
  const candidate = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    zoom: finiteIn(candidate.zoom, 0.1, 1.5, DEFAULT_SCORE_EDITOR_PREFERENCES.zoom),
    rowZoom: finiteIn(candidate.rowZoom, 0.6, 2.2, DEFAULT_SCORE_EDITOR_PREFERENCES.rowZoom),
    gridTicks: finiteIn(candidate.gridTicks, 0, 24, DEFAULT_SCORE_EDITOR_PREFERENCES.gridTicks),
    beatsPerBar: finiteIn(
      candidate.beatsPerBar,
      2,
      7,
      DEFAULT_SCORE_EDITOR_PREFERENCES.beatsPerBar
    ),
    drawBeats: finiteIn(candidate.drawBeats, 0.25, 4, DEFAULT_SCORE_EDITOR_PREFERENCES.drawBeats),
    mode: candidate.mode === 'tracks' ? 'tracks' : 'roll',
    followPlayhead:
      typeof candidate.followPlayhead === 'boolean'
        ? candidate.followPlayhead
        : DEFAULT_SCORE_EDITOR_PREFERENCES.followPlayhead,
    panelTab: STUDIO_PANEL_TABS.includes(candidate.panelTab as StudioPanelTab)
      ? (candidate.panelTab as StudioPanelTab)
      : DEFAULT_SCORE_EDITOR_PREFERENCES.panelTab,
    panelOpen:
      typeof candidate.panelOpen === 'boolean'
        ? candidate.panelOpen
        : DEFAULT_SCORE_EDITOR_PREFERENCES.panelOpen,
    panelHeights: Object.fromEntries(
      STUDIO_PANEL_TABS.flatMap((tab) => {
        const heights = candidate.panelHeights as Record<string, unknown> | undefined
        const height = heights && typeof heights === 'object' ? heights[tab] : undefined
        return typeof height === 'number' && Number.isFinite(height)
          ? [[tab, finiteIn(height, PANEL_HEIGHT_RANGE[0], PANEL_HEIGHT_RANGE[1], 230)]]
          : []
      })
    ),
    partsWidth: finiteIn(
      candidate.partsWidth,
      PARTS_WIDTH_RANGE[0],
      PARTS_WIDTH_RANGE[1],
      STUDIO_LAYOUT_DEFAULTS.partsWidth
    ),
    partsCollapsed: candidate.partsCollapsed === true,
    velocityHeight: finiteIn(
      candidate.velocityHeight,
      LANE_HEIGHT_RANGE[0],
      LANE_HEIGHT_RANGE[1],
      STUDIO_LAYOUT_DEFAULTS.velocityHeight
    ),
    automationHeight: finiteIn(
      candidate.automationHeight,
      LANE_HEIGHT_RANGE[0],
      LANE_HEIGHT_RANGE[1],
      STUDIO_LAYOUT_DEFAULTS.automationHeight
    ),
    outputMono: candidate.outputMono === true,
    outputHardware: candidate.outputHardware === true
  }
}

export function readScoreEditorPreferences(): ScoreEditorPreferences {
  if (typeof window === 'undefined') return DEFAULT_SCORE_EDITOR_PREFERENCES
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    return stored
      ? parseScoreEditorPreferences(JSON.parse(stored))
      : DEFAULT_SCORE_EDITOR_PREFERENCES
  } catch {
    return DEFAULT_SCORE_EDITOR_PREFERENCES
  }
}

export function writeScoreEditorPreferences(preferences: ScoreEditorPreferences): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
  } catch {
    // Preferences are a convenience. A blocked/full store must not block editing.
  }
}
