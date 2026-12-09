import { PartSounding, SoundingNotes } from './SoundingNotes'
import { soundingLabeler } from './sounding-notes'
import { DrumPads } from './DrumPads'
import { drumPadBank } from './drum-pads'
import { PlaybackNoteInspector } from './PlaybackNoteInspector'
import { followedScroll } from './player-follow'
import { ComputerKeyboardRange } from './ComputerKeyboardRange'
import { COMPUTER_LAYOUTS, boundKeyboardBase, keyboardSpan, mappedComputerPitch, isComputerNoteCode, type ComputerKeyboardLayout } from './computer-keyboard'
import './composition-layout.css'
import { sectionMusicEdit } from './section-music'
import {
  sectionMusicHistory, applySectionChange, type SectionChange
} from './section-music-history'
import type { SongSection } from './sections'
import { useSongSections } from './use-song-sections'
import { SectionRibbon } from './SectionRibbon'
import { CompositionChecks } from './CompositionChecks'
import { compositionChecks } from './composition-checks'
import { recoverPerformance } from './retrospective'
import { captureAutomation, pasteAutomation, type AutomationEdit } from './phrase-automation'
import { AutomationPoint } from './AutomationPoint'
import { VelocityLane } from './VelocityLane'
import { PhraseEditor } from './PhraseEditor'
import { phraseClipboard } from './phrases'
import { DrumGrid } from './DrumGrid'
import { ExpressionEditor } from './ExpressionEditor'
import type { ExpressionChange } from './expression'
import type {
  ChangeSetPreview,
  SongAudioResult,
  SongEditPlanResult,
  SongNoteContextResult,
  SongLevelsResult,
  SongTimelineResult,
  SongVoiceCutsResult,
  VoicePaletteResult
} from '@gen3/contracts'
import { HARDWARE_TIME_SCALE, type SynthEventPatch } from '@gen3/rom-audio'
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { requireStudioApi } from '../studio-api'
import {
  GRID_CHOICES,
  LENGTH_CHOICES,
  barAndBeat,
  channelClashes,
  changeNoteSelection,
  clipboardInsertions,
  dragResult,
  duplicateTick,
  emptyScoreSelection,
  joinScoreSelections,
  gridLines,
  tempoAtTick,
  insertTimelineNotes,
  notesInMarquee,
  noteIntersectsTickWindow,
  patchTimelineNotes,
  retainScoreSelection,
  sameSource,
  scoreClipboardOf,
  scrollLeftAfterZoom,
  selectionForTrack,
  selectedEventNotes,
  snapTick,
  quantiseTick,
  summarizeSelection,
  trackFocusNoteRole,
  tickWindowForViewport,
  type NoteSourceRef,
  type OptimisticNotePatch,
  type ScoreClipboard,
  type ScoreSelection,
  type SelectionMode,
  type TickWindow
} from './song-editing'
import {
  readScoreEditorPreferences,
  writeScoreEditorPreferences,
  STUDIO_LAYOUT_DEFAULTS,
  PANEL_HEIGHT_RANGE,
  PARTS_WIDTH_RANGE,
  LANE_HEIGHT_RANGE,
  type StudioPanelTab
} from './score-editor-preferences'
import { decodeDataUrl, requireAudioContext, unlockAudio } from './audio-context'
import { EditorCommandRegistry } from './editor-command-registry'
import {
  PerformanceInputController,
  type PerformanceInputMode,
  type PerformanceInputSnapshot
} from './performance-input'
import { SearchableSongPicker } from './SearchableSongPicker'
import { ShortcutSheet } from './ShortcutSheet'
import { CutFixes } from './CutFixes'
import { usePlayableSongs } from './song-catalog'
import { useLiveSong, useTrackAudition, type LiveValueSource } from './useLiveSong'
import { useMidiKeyboard } from './useMidiKeyboard'
import { eventTime } from './heard-clock'
import {
  LOOP_LEAD_SECONDS,
  PendingNotesStore,
  pendingCommitDelay,
  type PendingNote
} from './pending-notes'
import type { MidiPerformanceSink } from './midi-input'

/**
 * One hue per track.
 *
 * Chosen to stay distinguishable on the dark workspace and to keep adjacent
 * tracks apart — a piano roll is read by colour before it is read by position.
 */
const TRACK_COLORS = [
  '#6ea8fe',
  '#f7a072',
  '#84d6a0',
  '#d99ae0',
  '#f2d06b',
  '#7fd4e8',
  '#e8879b',
  '#a5b4fc',
  '#b8d97a',
  '#f0a6ca',
  '#8fd3c7',
  '#c9a0dc',
  '#ffb37a',
  '#9ec5fe',
  '#d5e07a',
  '#e0a3a3'
]

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const BLACK_KEYS = new Set([1, 3, 6, 8, 10])

/**
 * How tall a pitch row is by default.
 *
 * Was seven, which makes a note five pixels of clickable height — small enough
 * that hitting one is a test of aim rather than of intent, and small enough
 * that dragging a semitone is a seven-pixel gesture. Anyone writing music needs
 * more than that, and the rest can be got back by zooming out.
 */
const ROW_HEIGHT = 13
const KEY_MARGIN = 2
/**
 * Width of the docked key column.
 *
 * It sits outside the scrolling roll rather than inside it, so the pitch you
 * are writing at stays readable however far across the song you have scrolled.
 */
const GUTTER = 118
const LANE_HEIGHT = 34
const LANE_GAP = 4
/** The measures strip above the roll. */
const RULER_HEIGHT = 20

/** Automation worth drawing, in the order the lanes appear. */
const AUTOMATION_KINDS = ['volume', 'pan', 'modulation', 'bend'] as const

function noteName(key: number): string {
  return `${NOTE_NAMES[key % 12]}${Math.floor(key / 12) - 1}`
}

/** Where a controller's values sit, so a lane can be scaled without guessing. */
function automationRange(kind: string): { readonly min: number; readonly max: number } {
  if (kind === 'pan') return { min: -64, max: 63 }
  return { min: 0, max: 127 }
}

type ViewMode = 'roll' | 'tracks'

/** Select moves what is there; draw adds; erase takes away. */
type Tool = 'select' | 'draw' | 'erase'

/** Where the pointer grabbed a note, which decides what the drag means. */
type DragKind = 'move' | 'resize'

/** One drawn note, as the timeline hands it over. */
type TimelineNoteView = SongTimelineResult['notes'][number]
type TimelineControlView = SongTimelineResult['controls'][number]

/** The edits a batch may contain, mirroring the contract's own union. */
type BatchEdit =
  | AutomationEdit
  | { operation: 'edit'; source: NoteSourceRef; key?: number; velocity?: number }
  | { operation: 'move'; source: NoteSourceRef; deltaTicks: number }
  | {
      operation: 'reassign'
      source: NoteSourceRef
      track: number
      localTick: number
      key: number
      velocity: number
      gateTicks: number
    }
  | { operation: 'length'; source: NoteSourceRef; ticks: number }
  | { operation: 'delete'; source: NoteSourceRef }
  | {
      operation: 'insert'
      track: number
      localTick: number
      key: number
      velocity: number
      gateTicks: number
    }

type ScoreCommandId =
  'notes.copy' | 'notes.cut' | 'notes.paste' | 'notes.duplicate' | 'notes.delete'

type SongEditBody =
  | Exclude<BatchEdit, AutomationEdit>
  | { operation: 'voice'; source: NoteSourceRef; voice: number }
  | { operation: 'control'; source: NoteSourceRef; value: number }
  | {
      operation: 'insertControl'
      track: number
      localTick: number
      kind: 'volume' | 'pan' | 'modulation' | 'bend'
      value: number
    }
  | { operation: 'deleteControl'; source: NoteSourceRef }
  | { operation: 'addTrack' }
  | { operation: 'removeTrack'; track: number }
  | { operation: 'loop'; startTick: number; endTick: number; enabled: boolean }
  | { operation: 'reverb'; value: number }
  | { operation: 'tempo'; value: number }
  | { operation: 'voicegroup'; donorSongId: number }
  | { operation: 'transposeTrack'; track: number; semitones: number }
  | {
      operation: 'insert'
      track: number
      localTick: number
      key: number
      velocity: number
      gateTicks: number
    }
  | { operation: 'batch'; label: string; historyGroup?: string; edits: BatchEdit[] }
  | { operation: 'undo' }
  | { operation: 'redo' }
  | { operation: 'revert' }

interface DragState {
  readonly kind: DragKind
  readonly source: NoteSourceRef
  readonly startTick: number
  readonly startKey: number
  readonly startLength: number
  readonly tick: number
  readonly key: number
  readonly length: number
}

export function SongTimeline({
  sessionId,
  songId,
  autoLoad = false,
  onContentChange,
  onTimelineChange,
  onDraftStateChange,
  onPlaybackStart,
  pauseSignal = 0,
  readOnlyReason,
  sourceDraft = false
}: {
  readonly sessionId: string | null
  readonly songId: number
  /** Import has already asked to edit; do not make it ask to reveal the score too. */
  readonly autoLoad?: boolean
  /** Fires for every accepted score edit, even while dirty stays true. */
  readonly onContentChange?: () => void
  /** Reports decoded structure after load, add/remove, undo and redo. */
  readonly onTimelineChange?: (timeline: SongTimelineResult) => void
  readonly onDraftStateChange?: (dirty: boolean) => void
  /** Lets a parent stop a reference player before this score starts. */
  readonly onPlaybackStart?: () => void
  /** A compiled project preview cannot edit the original MIDI source yet. */
  readonly sourceDraft?: boolean
  readonly readOnlyReason?: string
  /** A changed value stops both the live and rendered fallback transports. */
  readonly pauseSignal?: number
}): React.JSX.Element {
  const initialPreferences = useMemo(() => readScoreEditorPreferences(), [])
  const [timeline, setTimeline] = useState<SongTimelineResult | null>(null)
  const [grooveStopSignal, setGrooveStopSignal] = useState(0)
  const grooveStopRef = useRef(0)
  const [pickedSection, setPickedSection] = useState<SongSection | null>(null)
  /** The section being auditioned on a loop, by id; any other transport action ends it. */
  const [auditionedSection, setAuditionedSection] = useState<string | null>(null)
  const sectionHistory = useSongSections(
    timeline?.sectionKey ?? timeline?.arrangementKey ?? `${sessionId}:${songId}`
  )
  const musicalSections = useMemo(
    () => sectionMusicHistory(`${sessionId}:${timeline?.arrangementKey ?? songId}`),
    [timeline?.arrangementKey, sessionId, songId]
  )
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [muted, setMuted] = useState<ReadonlySet<number>>(new Set())
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set())
  const [zoom, setZoom] = useState(initialPreferences.zoom)
  const [tickWindow, setTickWindow] = useState<TickWindow>(() => ({
    startTick: 0,
    endTick: Math.ceil(1_200 / Math.max(0.01, initialPreferences.zoom))
  }))
  const [mode, setMode] = useState<ViewMode>(initialPreferences.mode)
  /** Sound design remains available after an import becomes an editable score. */
  const [panelTab, setPanelTab] = useState<StudioPanelTab>(initialPreferences.panelTab)
  const [panelOpen, setPanelOpen] = useState(initialPreferences.panelOpen)
  const [panelHeights, setPanelHeights] = useState(initialPreferences.panelHeights)
  const [partsWidth, setPartsWidth] = useState(initialPreferences.partsWidth)
  const [partsCollapsed, setPartsCollapsed] = useState(initialPreferences.partsCollapsed)
  const [velocityHeight, setVelocityHeight] = useState(initialPreferences.velocityHeight)
  const [automationHeight, setAutomationHeight] = useState(initialPreferences.automationHeight)
  const [outputMono, setOutputMono] = useState(initialPreferences.outputMono)
  const [outputHardware, setOutputHardware] = useState(initialPreferences.outputHardware)
  const [goToOpen, setGoToOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(autoLoad)
  const [showKeyMap, setShowKeyMap] = useState(false)
  const [soloed, setSoloed] = useState<ReadonlySet<number>>(new Set())
  const [speed, setSpeed] = useState(1)
  const [looping, setLooping] = useState(true)
  const velocityScrollRef = useRef<HTMLDivElement | null>(null)
  const [velocityOpen, setVelocityOpen] = useState(false)
  const shortcutSheetRef = useRef<HTMLDialogElement>(null)
  const [drumsOpen, setDrumsOpen] = useState(true)
  const [expressionOpen, setExpressionOpen] = useState(false)
  const [metronome, setMetronome] = useState(false)
  const [countInBars, setCountInBars] = useState(0)
  const [levels, setLevels] = useState<SongLevelsResult | null>(null)
  const songs = usePlayableSongs(sessionId)
  const [automationKind, setAutomationKind] = useState<
    'volume' | 'pan' | 'modulation' | 'bend' | null
  >(null)
  const [selectedControl, setSelectedControl] = useState<TimelineControlView | null>(null)

  /**
   * Editing state.
   *
   * A selection holds note *commands*, not drawn notes: one command inside a
   * pattern draws several rectangles and editing it moves all of them. Stable
   * event identities keep that selection attached while insertions and moves
   * change the command's byte-level address.
   */
  const [selection, setSelection] = useState<ScoreSelection>(emptyScoreSelection)
  /** Internal musical clipboard; normalized data, never stale event addresses. */
  const [clipboard, setClipboard] = useState<ScoreClipboard | null>(null)
  /** Where Paste lands. Score/ruler clicks move it even when playback is stopped. */
  const [editCursorTick, setEditCursorTick] = useState(0)
  const [clipboardNotice, setClipboardNotice] = useState('')

  /** Snap resolution in ticks; zero means no snapping at all. */
  const [gridTicks, setGridTicks] = useState(initialPreferences.gridTicks)
  /** Beats to a bar. The format records no time signature, so this is a choice. */
  const [beatsPerBar, setBeatsPerBar] = useState(initialPreferences.beatsPerBar)
  /** How long a newly drawn note is, in beats. */
  const [drawBeats, setDrawBeats] = useState(initialPreferences.drawBeats)
  const [keyboardInputMode, setKeyboardInputMode] = useState<PerformanceInputMode>('off')
  const [drumPadsEnabled, setDrumPadsEnabled] = useState(false)
  const [drumPadPage, setDrumPadPage] = useState(0)
  const [keyboardLayout, setKeyboardLayout] = useState<ComputerKeyboardLayout>('classic')
  const [keyboardBases, setKeyboardBases] = useState<Record<string, number>>({})
  const [inputVelocity, setInputVelocity] = useState(100)
  const [quantiseStrength, setQuantiseStrength] = useState(1)
  // Held keys are read by the few controls that show them, through
  // PerformanceInputState. Subscribing here would re-render the whole editor
  // on every key press and release, and the next key would wait behind it.
  const [performanceInput] = useState(() => new PerformanceInputController())
  const inputStructure = timeline?.tracks.length
  useEffect(() => {
    performanceInput.dispose()
    performanceInput.clearRecent()
  }, [performanceInput, sessionId, songId, timeline?.arrangementKey, inputStructure])

  /** Vertical zoom. A row you cannot hit is a row you cannot edit. */
  const [rowZoom, setRowZoom] = useState(initialPreferences.rowZoom)
  const [followSuspended, setFollowSuspended] = useState(false)
  const [followMode, setFollowMode] = useState<'page' | 'continuous'>('page')
  const suspendFollowing = useCallback(() => setFollowSuspended(true), [])
  const [followPlayhead, setFollowPlayhead] = useState(initialPreferences.followPlayhead)
  /**
   * True while an edit is crossing to the main process.
   *
   * Shown, never enforced. Refusing edits while one was in flight threw away
   * every click made in the meantime — and clicking quickly is exactly what
   * erasing is, so most of them vanished. The main process handles edits one at
   * a time on its own event loop, so there was nothing to protect against.
   */
  const [busy, setBusy] = useState(false)
  const [plan, setPlan] = useState<SongEditPlanResult | null>(null)
  useEffect(() => {
    if (!plan || plan.status !== 'ready') return
    const current = sectionHistory.snapshot().sections
    const next = musicalSections.reconcile(
      current,
      plan.undoEntryIds ?? [],
      plan.redoEntryIds ?? []
    )
    if (next !== current) sectionHistory.applyMusical(next)
  }, [plan, musicalSections, sectionHistory.snapshot, sectionHistory.applyMusical])
  /** A verified byte write, held for an explicit second-step apply. */
  const [writePreview, setWritePreview] = useState<ChangeSetPreview | null>(null)
  const [editError, setEditError] = useState('')
  const [exported, setExported] = useState('')
  /** Which track a new note goes on; -1 follows the selection. */
  const [writeTrack, setWriteTrack] = useState(-1)
  /**
   * One track, on its own and larger.
   *
   * Writing a part is a different activity from reading an arrangement: it
   * wants tall rows, only the notes being written, and the instrument to hand.
   * Same component and so the same transport, edit session and undo — a second
   * one would mean two synthesisers fighting over the speakers.
   */
  const [focusedTrack, setFocusedTrack] = useState<number | null>(null)
  /** Other parts remain visible but inert while one part is being composed. */
  const [showFocusedTrackContext, setShowFocusedTrackContext] = useState(true)
  /**
   * What a click on the roll does.
   *
   * Empty space has to mean several things — write a note, move the transport,
   * clear the selection — and a click cannot quietly be more than one of them.
   * Naming the tool makes the answer visible before the click rather than
   * surprising afterwards, which is how every editor of this kind works.
   */
  const [tool, setTool] = useState<Tool>('select')

  const [palette, setPalette] = useState<VoicePaletteResult | null>(null)
  /** Narrows the instrument list, because a bank holds more than fits an eye. */
  const [instrumentFilter, setInstrumentFilter] = useState('')
  /**
   * What the selected note's key means, tagged with the note it describes.
   *
   * Tagged rather than cleared on selection, so a description that arrives
   * after the selection has moved on is ignored instead of being shown against
   * the wrong note.
   */
  const [noteContext, setNoteContext] = useState<{
    key: string
    data: SongNoteContextResult
  } | null>(null)
  /** Bumped on every committed edit, so cached audio is rebuilt. */
  const [revision, setRevision] = useState(0)
  const hasDraftRef = useRef(false)
  hasDraftRef.current = plan?.hasChanges ?? false

  useEffect(() => {
    onDraftStateChange?.(plan?.hasChanges ?? false)
    return () => onDraftStateChange?.(false)
  }, [onDraftStateChange, plan?.hasChanges])

  const discardSectionCompanion = useMemo(
    () => ({ apply: (_result: SongEditPlanResult): void => {} }),
    [sessionId, songId]
  )
  discardSectionCompanion.apply = (result): void => {
    if (result.status !== 'ready') return
    const change = musicalSections.revertChange(sectionHistory.snapshot().sections)
    const id = result.undoEntryIds?.at(-1)
    if (!change || id === undefined) return
    musicalSections.record(id, change)
    sectionHistory.applyMusical(
      applySectionChange(sectionHistory.snapshot().sections, change, true)
    )
  }

  // App navigation asks before discarding an active draft. The edit session is
  // main-process state, so unmounting the React view would otherwise hide it
  // rather than discard it as promised by that confirmation.
  useEffect(
    () => () => {
      if (!sessionId || !hasDraftRef.current) return
      void requireStudioApi()
        .editSong({ sessionId, songId, operation: 'revert' })
        .then((result) => discardSectionCompanion.apply(result))
        .catch(() => undefined)
    },
    [sessionId, songId, discardSectionCompanion]
  )

  // Transport, so the score can be followed rather than only read.
  const [audio, setAudio] = useState<SongAudioResult | null>(null)
  const [loadingAudio, setLoadingAudio] = useState(false)
  const [playheadTick, setPlayheadTick] = useState<number | null>(null)
  const sourceRef = useRef<AudioBufferSourceNode | null>(null)
  const bufferRef = useRef<{ key: string; buffer: AudioBuffer } | null>(null)
  const frameRef = useRef<number | null>(null)
  /**
   * The scrolling roll, found by class rather than held in a ref.
   *
   * A ref would be tidier, but the lint rule that forbids reading refs during
   * render cannot tell that this is only ever read from an event handler — and
   * silencing it would hide the cases where it is right.
   */
  const scrollElement = (): HTMLElement | null =>
    document.querySelector('.song-timeline .timeline-scroll')
  const scoreRootRef = useRef<HTMLElement>(null)
  const studioMainRef = useRef<HTMLDivElement>(null)
  const panelBodyRef = useRef<HTMLDivElement>(null)

  const live = useLiveSong(sessionId, songId)

  // What the engine will cut, predicted from the song as it now stands: asked
  // for a moment after each edit, not during a Record take (the take's own
  // edits arrive faster than it is worth answering them).
  const [voiceCuts, setVoiceCuts] = useState<SongVoiceCutsResult | null>(null)
  const recordingLive = keyboardInputMode === 'record' && live.status === 'playing'
  useEffect(() => {
    if (!sessionId || timeline?.status !== 'ready' || recordingLive) return
    let current = true
    const timer = window.setTimeout(() => {
      requireStudioApi()
        .predictSongVoiceCuts(sessionId, songId)
        .then((result) => {
          if (current) setVoiceCuts(result.status === 'ready' ? result : null)
        })
        .catch(() => {
          // A prediction is a hint; failing to get one must not get in the way.
        })
    }, 350)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [sessionId, songId, timeline, recordingLive])
  // A note inside a repeated pattern shares its identity with every playing of
  // it, so a cut belongs to the playing that is sounding at the cut's tick.
  // Cuts at or past a note's written end (its frames outlast its ticks) are not
  // shortening anything you wrote, and are left out.
  const cutNotes = useMemo(() => {
    if (!voiceCuts || timeline?.status !== 'ready') return []
    const playings = new Map<string, TimelineNoteView[]>()
    for (const note of timeline.notes) {
      const list = playings.get(note.eventId)
      if (list) list.push(note)
      else playings.set(note.eventId, [note])
    }
    return voiceCuts.cuts.flatMap((cut) => {
      const note = playings
        .get(cut.eventId)
        ?.find(
          (candidate) => candidate.tick <= cut.tick && cut.tick < candidate.tick + candidate.ticks
        )
      return note ? [{ cut, note }] : []
    })
  }, [voiceCuts, timeline])
  const livePlayingRef = useRef(false)
  useEffect(() => {
    livePlayingRef.current = live.status === 'playing'
  }, [live.status])
  const setLiveMeteringEnabled = live.setMeteringEnabled
  /** Reference counts keep overlapping optimistic edits from unsilencing each other. */
  const suppressionCountsRef = useRef(new Map<string, number>())
  const audioPatchTransactionsRef = useRef(new Map<number, readonly SynthEventPatch[]>())
  const audioPatchTransactionIdRef = useRef(0)
  const optimisticInsertionIdRef = useRef(0)
  const recordingTakeRef = useRef<string | null>(null)
  // Where the take's last key was struck, to see the loop wrap between keys.
  const recordingPassTickRef = useRef<number | null>(null)
  // Queued and in-flight notes, drawn by PendingNotesLayer until their batch's
  // reload arrives; the timeline itself is left alone during entry.
  const [pendingNotes] = useState(() => new PendingNotesStore())
  // A score change the parent hears about once a take stops, not mid-take.
  const contentChangedDuringTakeRef = useRef(false)
  // Where a playing take would leave the edit cursor. Moving it per note
  // re-rendered the editor and scrolled the view between notes; every
  // explicit stop sets the cursor itself, so this applies only when a song
  // that does not loop simply ends.
  const takeCursorRef = useRef<number | null>(null)
  // The notes a playing take has sent so far, selected once it stops.
  // Selecting each batch as it landed re-rendered the score mid-phrase.
  const takeSelectionRef = useRef<ScoreSelection | null>(null)
  // When a playing take last sent its notes on the approach to a loop's end.
  const leadCommitAtRef = useRef(Number.NEGATIVE_INFINITY)
  const rapidInsertQueueRef = useRef<
    Array<{
      readonly optimistic: {
        readonly eventId: string
        readonly track: number
        readonly tick: number
        readonly ticks: number
        readonly key: number
        readonly velocity: number
      }
      readonly historyGroup?: string
      readonly edit: Extract<BatchEdit, { operation: 'insert' }>
      readonly queuedAt: number
    }>
  >([])
  const rapidInsertTimerRef = useRef<number | null>(null)
  const rapidDrainPromiseRef = useRef<Promise<void> | null>(null)
  const playbackBundleDirtyRef = useRef(false)
  const [playbackBundleDirty, setPlaybackBundleDirty] = useState(false)

  const suppressWhilePending = (eventIds: readonly string[]): (() => void) => {
    for (const eventId of eventIds) {
      suppressionCountsRef.current.set(
        eventId,
        (suppressionCountsRef.current.get(eventId) ?? 0) + 1
      )
    }
    live.setSuppressedEvents([...suppressionCountsRef.current.keys()])
    return () => {
      for (const eventId of eventIds) {
        const remaining = (suppressionCountsRef.current.get(eventId) ?? 1) - 1
        if (remaining > 0) suppressionCountsRef.current.set(eventId, remaining)
        else suppressionCountsRef.current.delete(eventId)
      }
      live.setSuppressedEvents([...suppressionCountsRef.current.keys()])
    }
  }

  const patchAudioWhilePending = useCallback(
    (patches: readonly SynthEventPatch[]): (() => void) => {
      if (patches.length === 0) return () => undefined
      const id = audioPatchTransactionIdRef.current + 1
      audioPatchTransactionIdRef.current = id
      audioPatchTransactionsRef.current.set(id, patches)

      const publish = (): void => {
        const merged = new Map<string, SynthEventPatch>()
        for (const transaction of audioPatchTransactionsRef.current.values()) {
          for (const patch of transaction) {
            const previous = merged.get(patch.eventId)
            merged.set(patch.eventId, {
              eventId: patch.eventId,
              deltaTicks: (previous?.deltaTicks ?? 0) + (patch.deltaTicks ?? 0),
              gateTicks: patch.gateTicks ?? previous?.gateTicks,
              velocity: patch.velocity ?? previous?.velocity
            })
          }
        }
        live.setEventPatches([...merged.values()])
      }

      publish()
      return () => {
        audioPatchTransactionsRef.current.delete(id)
        publish()
      }
    },
    [live.setEventPatches]
  )
  // Live synthesis is the real path; the rendered WAV stays as a fallback for
  // environments where the worklet cannot load.
  const liveUsable = live.status !== 'unsupported'

  // Meter traffic exists only while this score is visible, and its external
  // store updates the ten tiny fills rather than the thousands of score nodes.
  useEffect(() => {
    const enabled = timeline?.status === 'ready'
    setLiveMeteringEnabled(enabled)
    return () => setLiveMeteringEnabled(false)
  }, [setLiveMeteringEnabled, timeline?.status])

  useEffect(() => {
    writeScoreEditorPreferences({
      zoom,
      rowZoom,
      gridTicks,
      beatsPerBar,
      drawBeats,
      mode,
      followPlayhead,
      panelTab,
      panelOpen,
      panelHeights,
      partsWidth,
      partsCollapsed,
      velocityHeight,
      automationHeight,
      outputMono,
      outputHardware
    })
  }, [
    zoom,
    rowZoom,
    gridTicks,
    beatsPerBar,
    drawBeats,
    mode,
    followPlayhead,
    panelTab,
    panelOpen,
    panelHeights,
    partsWidth,
    partsCollapsed,
    velocityHeight,
    automationHeight,
    outputMono,
    outputHardware
  ])

  const key = `${sessionId ?? ''}:${songId}`
  const [shownKey, setShownKey] = useState(key)
  if (shownKey !== key) {
    setShownKey(key)
    setFollowSuspended(false)
    setTimeline(null)
    setLevels(null)
    setAudio(null)
    setHidden(new Set())
    setMuted(new Set())
    setSoloed(new Set())
    setPlayheadTick(null)
    setError('')
    setSelection(emptyScoreSelection())
    setPlan(null)
    setWritePreview(null)
    setEditError('')
    setExported('')
    setNoteContext(null)
    setFocusedTrack(null)
    setShowFocusedTrackContext(true)
    setTool('select')
    setEditCursorTick(0)
    setClipboardNotice('')
  }

  // The playhead follows the audio element rather than a timer of its own, so
  // it cannot drift away from what is actually sounding.
  useEffect(() => {
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
      const source = sourceRef.current
      sourceRef.current = null
      if (source) {
        source.onended = null
        source.stop()
        source.disconnect()
      }
    }
  }, [])

  /**
   * Keyboard editing, which is what makes this usable by ear.
   *
   * Bound to the panel rather than the window, and skipped while a form control
   * has focus, so typing a zoom value cannot transpose the selection instead.
   */
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (readOnlyReason && event.code !== 'Space') return
    const target = event.target as HTMLElement
    if (
      target.isContentEditable ||
      target.tagName === 'INPUT' ||
      target.tagName === 'SELECT' ||
      target.tagName === 'TEXTAREA'
    )
      return

    // Undo and redo work whether or not anything is selected.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      void commitEdit({ operation: event.shiftKey ? 'redo' : 'undo' })
      event.preventDefault()
      return
    }
    // A project song's draft saves into its .mid, as the popover's Save does.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && sourceDraft) {
      if (plan?.hasChanges && !busy) void saveSource()
      event.preventDefault()
      return
    }
    if (event.metaKey || event.ctrlKey) {
      if (event.key.toLowerCase() === 'a' && timeline?.status === 'ready') {
        const eventIds = [
          ...new Set(
            timeline.notes
              .filter(
                (note) =>
                  !hidden.has(note.track) && (focusedTrack === null || note.track === focusedTrack)
              )
              .map((note) => note.eventId)
          )
        ]
        setSelection((current) => changeNoteSelection(current, eventIds, timeline.notes, 'replace'))
        event.preventDefault()
        return
      }
      const command =
        event.key.toLowerCase() === 'c'
          ? 'notes.copy'
          : event.key.toLowerCase() === 'x'
            ? 'notes.cut'
            : event.key.toLowerCase() === 'v'
              ? 'notes.paste'
              : event.key.toLowerCase() === 'd'
                ? 'notes.duplicate'
                : null
      if (command && commands.execute(command)) {
        event.preventDefault()
        return
      }
      // Do not turn Cmd/Ctrl+B, F or V into editor tool/navigation shortcuts.
      return
    }

    // Shift+/ on most layouts; no note key is a slash, so it is free in every mode.
    if (event.key === '?') {
      shortcutSheetRef.current?.showModal()
      event.preventDefault()
      return
    }

    if (keyboardInputMode !== 'off') {
      const semitone = usingDrumPads
        ? activeDrumPads.find((p) => p.code === event.code)?.key
        : COMPUTER_LAYOUTS[keyboardLayout][event.code]
      if (semitone !== undefined) {
        if (!event.repeat)
          beginComputerNote(event.code, eventTime(event.timeStamp, performance.now()))
        event.preventDefault()
        return
      }
      const octaveDown =
        !usingDrumPads &&
        (event.code === 'BracketLeft' || (keyboardLayout === 'classic' && event.code === 'KeyZ'))
      const octaveUp =
        !usingDrumPads &&
        (event.code === 'BracketRight' || (keyboardLayout === 'classic' && event.code === 'KeyX'))
      if (octaveDown || octaveUp) {
        if (!event.repeat)
          setKeyboardBase(keyboardBase + (octaveDown ? -1 : 1) * (event.shiftKey ? 1 : 12))
        event.preventDefault()
        return
      }
      if (event.code === 'Minus' || event.code === 'Equal') {
        if (!event.repeat)
          setInputVelocity((value) =>
            Math.max(1, Math.min(127, value + (event.code === 'Minus' ? -16 : 16)))
          )
        event.preventDefault()
        return
      }
    }
    const lower = event.key.toLowerCase()
    if (lower === 'v' || lower === 'b' || lower === 'e') {
      setTool(lower === 'v' ? 'select' : lower === 'b' ? 'draw' : 'erase')
      event.preventDefault()
      return
    }

    if (event.key === ',') {
      stepBar(-1)
      event.preventDefault()
      return
    }
    if (event.key === '.') {
      stepBar(1)
      event.preventDefault()
      return
    }
    if (event.key === 'Home') {
      moveEditCursorTo(0)
      event.preventDefault()
      return
    }
    if (lower === 'f') {
      if (selection.noteEventIds.length > 0) zoomToSelection()
      else fitScore()
      event.preventDefault()
      return
    }
    if (event.key === ' ') {
      if (liveUsable) {
        if (live.status === 'playing' || live.status === 'counting') {
          setEditCursorTick(Math.round(live.positionRef.current))
          pauseTransport()
          void refreshDeferredPlayback()
        } else {
          onPlaybackStart?.()
          void refreshDeferredPlayback().then(() => startTransport())
        }
      } else if (playheadTick === null) void play()
      else stop()
      event.preventDefault()
      return
    }
    if (event.key === 'Escape') {
      setSelection(emptyScoreSelection())
      setSelectedControl(null)
      event.preventDefault()
      return
    }

    if (selection.noteEventIds.length === 0) {
      const timeStep = gridTicks > 0 ? gridTicks : 1
      if (event.key === 'ArrowRight') moveEditCursorTo(editCursorTick + timeStep)
      else if (event.key === 'ArrowLeft') moveEditCursorTo(editCursorTick - timeStep)
      else return
      event.preventDefault()
      return
    }

    const step = event.shiftKey ? 12 : 1
    const timeStep = gridTicks > 0 ? gridTicks : 1

    if (event.key === 'ArrowUp') transpose(step)
    else if (event.key === 'ArrowDown') transpose(-step)
    else if (event.key === 'ArrowRight') nudge(timeStep)
    else if (event.key === 'ArrowLeft') nudge(-timeStep)
    else if (event.key === '[') changeVelocity(-8)
    else if (event.key === ']') changeVelocity(8)
    else if (event.key === '-' || event.key === '_') stretch(0.5)
    else if (event.key === '=' || event.key === '+') stretch(2)
    else if (event.key === 'q' || event.key === 'Q') quantise()
    else if (event.key === 'Delete' || event.key === 'Backspace') commands.execute('notes.delete')
    else return

    event.preventDefault()
  }

  const onKeyUp = (event: React.KeyboardEvent): void => {
    if (!isComputerNoteCode(event.code)) return
    releaseComputerNote(event.code, eventTime(event.timeStamp, performance.now()))
    event.preventDefault()
  }

  /** Taller rows when one part has the floor, because notes get dragged. */
  const rowHeight = (focusedTrack === null ? ROW_HEIGHT : ROW_HEIGHT * 1.8) * rowZoom

  const geometry = useMemo(() => {
    if (timeline?.status !== 'ready') return null

    // A focused part is drawn across its own range rather than the whole
    // song's, so a bass line does not sit in a thin band under the piccolo.
    const focused =
      focusedTrack === null
        ? null
        : (timeline.tracks.find((track) => track.track === focusedTrack) ?? null)
    const focusLow = showFocusedTrackContext
      ? timeline.lowKey
      : (focused?.lowKey ?? timeline.lowKey)
    const focusHigh = showFocusedTrackContext
      ? timeline.highKey
      : (focused?.highKey ?? timeline.highKey)
    const low = (focused ? focusLow - 4 : timeline.lowKey) - 1
    const high = (focused ? focusHigh + 4 : timeline.highKey) + 1

    const visibleTracks = timeline.tracks.filter(
      (track) => (focusedTrack === null || track.track === focusedTrack) && !hidden.has(track.track)
    )
    const automation = AUTOMATION_KINDS.filter(
      (kind) =>
        kind === automationKind ||
        timeline.controls.some((change) => change.kind === kind && !hidden.has(change.track))
    )
    return {
      low,
      high,
      rows: high - low + 1,
      rollHeight: (high - low + 1) * rowHeight,
      laneHeight: Math.max(1, visibleTracks.length) * (LANE_HEIGHT + LANE_GAP),
      visibleTracks,
      automation,
      width: Math.max(320, timeline.loopTicks * zoom)
    }
  }, [timeline, zoom, hidden, focusedTrack, showFocusedTrackContext, rowHeight, automationKind])

  // ⌘/Ctrl+wheel zooms time and ⌥+wheel the rows, about the pointer, so the
  // note under it stays under it. A trackpad pinch arrives as Ctrl+wheel.
  // Native and not passive, unlike React's onWheel, so preventDefault holds
  // and the wheel does not also scroll the score.
  const pendingScrollRef = useRef<{ left?: number; top?: number } | null>(null)
  useEffect(() => {
    const scroll = scrollElement()
    if (!scroll || timeline?.status !== 'ready') return
    const wheel = (event: WheelEvent): void => {
      if (!(event.ctrlKey || event.metaKey || event.altKey)) return
      const svg = scroll.querySelector('.timeline-svg')
      if (!svg) return
      event.preventDefault()
      const bounds = svg.getBoundingClientRect()
      const factor = Math.exp(-event.deltaY * 0.002)
      if (event.altKey) {
        const next = Math.max(0.6, Math.min(2.2, rowZoom * factor))
        const y = event.clientY - bounds.top
        pendingScrollRef.current = { top: scroll.scrollTop + y * (next / rowZoom - 1) }
        setRowZoom(next)
      } else {
        const next = Math.max(0.1, Math.min(1.5, zoom * factor))
        const pointerOffset = event.clientX - bounds.left - scroll.scrollLeft
        pendingScrollRef.current = {
          left: scrollLeftAfterZoom(scroll.scrollLeft, pointerOffset, zoom, next)
        }
        setZoom(next)
      }
    }
    scroll.addEventListener('wheel', wheel, { passive: false })
    return () => scroll.removeEventListener('wheel', wheel)
  }, [zoom, rowZoom, timeline?.status])
  useLayoutEffect(() => {
    const pending = pendingScrollRef.current
    const scroll = scrollElement()
    if (!pending || !scroll) return
    pendingScrollRef.current = null
    if (pending.left !== undefined) scroll.scrollLeft = pending.left
    if (pending.top !== undefined) scroll.scrollTop = pending.top
  }, [zoom, rowZoom])

  const timelineLoopTicks = timeline?.status === 'ready' ? timeline.loopTicks : 0
  const updateTickWindow = useCallback(
    (scroll: HTMLElement): void => {
      if (timelineLoopTicks <= 0) return
      const next = tickWindowForViewport(
        scroll.scrollLeft,
        scroll.clientWidth,
        zoom,
        timelineLoopTicks
      )
      setTickWindow((current) =>
        current.startTick === next.startTick && current.endTick === next.endTick ? current : next
      )
    },
    [timelineLoopTicks, zoom]
  )

  useEffect(() => {
    const scroll = scrollElement()
    if (!scroll || timeline?.status !== 'ready') return
    const frame = requestAnimationFrame(() => updateTickWindow(scroll))
    const observer = new ResizeObserver(() => updateTickWindow(scroll))
    observer.observe(scroll)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [timeline?.status, geometry?.width, updateTickWindow])

  /**
   * The selected command, and every note it draws.
   *
   * Editing changes a command, so the count matters: a note inside a pattern
   * repeated four times sounds four times, and someone should know that before
   * they change it rather than after.
   */
  const selectedKeys = useMemo(() => new Set(selection.noteEventIds), [selection.noteEventIds])

  /** The one selected command, when exactly one is selected. */
  const selected = selection.noteEventIds.length === 1 ? selection.noteEventIds[0]! : null
  const selectedNote =
    timeline?.status === 'ready' && selected
      ? (timeline.notes.find((note) => note.eventId === selected) ?? null)
      : null
  const repeats =
    timeline?.status === 'ready' && selected
      ? timeline.notes.filter((note) => note.eventId === selected).length
      : 0

  /** One representative per selected command; repeated playings edit once. */
  const selectedNotes = useMemo(() => {
    if (timeline?.status !== 'ready') return []
    return selectedEventNotes(timeline.notes, selectedKeys)
  }, [timeline, selectedKeys])
  const selectionSummary = useMemo(() => summarizeSelection(selectedNotes), [selectedNotes])

  /** Drop only identities that genuinely disappeared from the reloaded score. */
  useEffect(() => {
    if (!timeline) return
    setSelection((current) =>
      retainScoreSelection(current, timeline.status === 'ready' ? timeline.notes : [])
    )
  }, [timeline])

  const focusedPart =
    timeline?.status === 'ready' && focusedTrack !== null
      ? (timeline.tracks.find((entry) => entry.track === focusedTrack) ?? null)
      : null

  // Entering focus can expand to the arrangement's full pitch range. Centre
  // the chosen part after that geometry lands instead of opening at whichever
  // register happens to be highest in the song.
  const inputTrack =
    timeline?.status === 'ready'
      ? writeTrack >= 0
        ? writeTrack
        : (focusedTrack ?? selectedNote?.track ?? timeline.tracks[0]?.track ?? null)
      : null
  const inputPart =
    timeline?.status === 'ready' && inputTrack !== null
      ? (timeline.tracks.find((entry) => entry.track === inputTrack) ?? null)
      : null
  const inputDrums = palette?.voices.find((voice) => voice.voice === inputPart?.voice)?.drums ?? []
  const usingDrumPads = drumPadsEnabled && inputDrums.length > 0
  const activeDrumPads = drumPadBank(inputDrums, drumPadPage)
  const focusedMeanKey = focusedPart?.meanKey ?? null
  const focusedGeometryHigh = geometry?.high ?? null
  useEffect(() => {
    if (focusedMeanKey === null || focusedGeometryHigh === null) return
    const frame = requestAnimationFrame(() => {
      const scroll = scrollElement()
      if (!scroll) return
      const targetY = (focusedGeometryHigh - focusedMeanKey) * rowHeight
      scroll.scrollTop = Math.max(0, targetY - scroll.clientHeight / 2)
    })
    return () => cancelAnimationFrame(frame)
  }, [
    focusedTrack,
    focusedMeanKey,
    focusedGeometryHigh,
    rowHeight,
    showFocusedTrackContext,
    inputTrack
  ])

  // Note edits must not replace the held-note synth. Only changes that alter
  // what this part sounds like belong in the audition node's identity.
  const auditionSignature =
    timeline?.status === 'ready'
      ? [
          timeline.voicegroup,
          timeline.reverb,
          inputPart?.voice ?? 'none',
          inputPart?.volume ?? 'none',
          inputPart?.pan ?? 'none'
        ].join(':')
      : 'unavailable'
  // Keep each part's chosen register during this editing session.
  const keyboardRegisterKey = `${key}:${inputTrack ?? 'none'}`
  const keyboardBase = boundKeyboardBase(keyboardBases[keyboardRegisterKey] ?? 60, keyboardLayout)
  const setKeyboardBase = (base: number): void => {
    setKeyboardBases((current) => ({
      ...current,
      [keyboardRegisterKey]: boundKeyboardBase(base, keyboardLayout)
    }))
  }
  const focusComputerPlaying = (): void => {
    document.querySelector<HTMLElement>('.song-timeline')?.focus({ preventScroll: true })
  }
  const audition = useTrackAudition(sessionId, songId, inputTrack, auditionSignature)
  // The song and the keys are two players; both hear the same way.
  const setLiveOutputMode = live.setOutputMode
  const setAuditionOutputMode = audition.setOutputMode
  useEffect(() => {
    const mode = { mono: outputMono, hardware: outputHardware }
    setLiveOutputMode(mode)
    setAuditionOutputMode(mode)
  }, [outputMono, outputHardware, setLiveOutputMode, setAuditionOutputMode])
  const prepareAudition = audition.prepare

  // Positions come from the heard clock at each key's own event time, so a
  // note's place and length are where it was played, however late its
  // handler ran behind a busy main thread.
  const releaseComputerNote = (code: string, at?: number): void => {
    performanceInput.release(code, live.heardPosition(at).tick, at)
  }

  const releaseAllComputerNotes = (): void => {
    performanceInput.releaseAll(live.heardPosition().tick)
  }

  const endSectionAudition = (): void => {
    if (auditionedSection === null) return
    live.setLoopRange(null)
    setAuditionedSection(null)
  }

  const pauseTransport = (): void => {
    endSectionAudition()
    grooveStopRef.current += 1
    setGrooveStopSignal(grooveStopRef.current)
    releaseAllComputerNotes()
    recordingTakeRef.current = null
    takeCursorRef.current = null
    live.pause()
    // The take is over, so its last notes need not wait for a rest.
    void flushRapidInsertions()
  }

  const beginComputerNote = (code: string, at?: number): void => {
    const key = usingDrumPads
      ? (activeDrumPads.find((p) => p.code === code)?.key ?? null)
      : mappedComputerPitch(code, keyboardBase, keyboardLayout)
    if (key !== null) beginPerformanceNote(code, key, keyboardInputMode, inputVelocity, at)
  }

  const beginPerformanceNote = (
    code: string,
    key: number,
    inputMode: PerformanceInputMode,
    velocity = inputVelocity,
    at?: number
  ): void => {
    if (inputMode === 'off' || inputTrack === null || timeline?.status !== 'ready') return
    const heard = live.heardPosition(at)
    // A key struck in the count-in's last beat is the take's first note,
    // played a hair early; earlier in the count-in it is only heard.
    const countInLastBeat =
      live.status === 'counting' &&
      (heard.beforeStart * tempoAtTick(heard.tick, timeline.tempoChanges) * speed) /
        (60 * HARDWARE_TIME_SCALE) <=
        1
    const capturing = inputMode === 'record' && (live.status === 'playing' || countInLastBeat)
    // Each loop pass is its own Undo step: a fluffed fourth pass can go
    // without the three before it. The playhead only moves backwards between
    // two keys of one take when it wrapped.
    if (
      capturing &&
      recordingPassTickRef.current !== null &&
      heard.tick < recordingPassTickRef.current - timeline.ticksPerBeat
    )
      recordingTakeRef.current = null
    if (capturing) recordingPassTickRef.current = heard.tick
    const historyGroup = capturing ? (recordingTakeRef.current ??= crypto.randomUUID()) : undefined
    const fixedGateTicks = Math.max(1, Math.round(drawBeats * timeline.ticksPerBeat))
    performanceInput.press({
      sourceId: code,
      key,
      track: inputTrack,
      velocity,
      mode: inputMode,
      playback: capturing
        ? {
            // Already the heard position, so nothing is left to subtract.
            reportedTick: heard.tick,
            latencySeconds: 0,
            tempoChanges: timeline.tempoChanges.map((change) => ({
              ...change,
              // The console's pace, not the written tempo's.
              beatsPerMinute: (change.beatsPerMinute * speed) / HARDWARE_TIME_SCALE
            })),
            ticksPerBeat: timeline.ticksPerBeat,
            gridTicks,
            loopTicks: timeline.loopTicks,
            loops: timeline.loops,
            loopLandingTick: timeline.loopLandingTick
          }
        : null,
      step: {
        cursorTick: editCursorTick,
        fixedGateTicks,
        advanceTicks: gridTicks,
        loopTicks: timeline.loopTicks,
        loops: timeline.loops
      },
      audition: {
        noteOn: audition.auditionNoteOn,
        noteOff: audition.auditionNoteOff
      },
      insert: (note) => enqueueRapidInsertion({ operation: 'insert', ...note }, historyGroup),
      moveCursor: capturing
        ? (tick) => {
            takeCursorRef.current = tick
          }
        : moveEditCursorTo,
      signalActivity: onPlaybackStart,
      reportError: setEditError,
      at
    })
  }

  useEffect(() => {
    if (keyboardInputMode === 'off' || inputTrack === null) return
    void prepareAudition()
  }, [keyboardInputMode, inputTrack, prepareAudition])

  // A MIDI keyboard is another source for the same controller, at the
  // velocity each key was struck. Its handler reads this ref, so it always
  // plays into the current part and mode without re-subscribing.
  const midiSink = useRef<MidiPerformanceSink | null>(null)
  useEffect(() => {
    midiSink.current = {
      press: (source, key, velocity, at) =>
        beginPerformanceNote(
          source,
          key,
          keyboardInputMode,
          velocity,
          at === undefined ? undefined : eventTime(at, performance.now())
        ),
      release: (source, at) =>
        releaseComputerNote(source, at === undefined ? undefined : eventTime(at, performance.now()))
    }
  })
  const midiInputs = useMidiKeyboard(keyboardInputMode !== 'off', midiSink)

  useEffect(() => {
    // Leaving the window loses the computer keys' keyups, so their holds end
    // here. A MIDI keyboard's note-offs keep arriving in the background, and
    // ending those holds cut sustained notes whenever another window took focus.
    const release = (): void => {
      const tick = live.heardPosition().tick
      for (const id of performanceInput.getSnapshot().heldSourceIds)
        if (!id.startsWith('midi:')) performanceInput.release(id, tick)
    }
    const releaseKey = (event: KeyboardEvent): void => {
      if (isComputerNoteCode(event.code)) {
        releaseComputerNote(event.code, eventTime(event.timeStamp, performance.now()))
      }
    }
    window.addEventListener('blur', release)
    window.addEventListener('keyup', releaseKey)
    return () => {
      window.removeEventListener('blur', release)
      window.removeEventListener('keyup', releaseKey)
      performanceInput.dispose()
    }
    // The controller stores the exact sink used by each held note, so ordinary
    // React renders and track changes cannot interrupt its physical lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [performanceInput, live.positionRef])

  const inputVoice = palette?.voices.find((voice) => voice.voice === inputPart?.voice) ?? null
  const inputVoiceLabel = inputVoice?.label.replace(/^\d+\s*·\s*/u, '').split(' · ')[0] ?? null
  // Notes an ordinary edit has drawn ahead of its reload. Step and Record
  // notes are counted from the pending-notes store, by the chip itself.
  const optimisticInputNotes =
    timeline?.status === 'ready'
      ? timeline.notes.filter((note) => note.eventId.startsWith('optimistic:')).length
      : 0
  const nextInputPosition =
    timeline?.status === 'ready'
      ? barAndBeat(editCursorTick, timeline.ticksPerBeat, beatsPerBar)
      : null
  const nextInputBeatOffset =
    timeline?.status === 'ready' ? editCursorTick % timeline.ticksPerBeat : 0
  const inputStatusTone = audition.error
    ? 'error'
    : audition.status === 'loading'
      ? 'loading'
      : audition.status === 'ready'
        ? 'ready'
        : 'idle'
  const inputStatusText = audition.error
    ? 'Instrument unavailable'
    : audition.status === 'loading'
      ? 'Loading instrument…'
      : audition.status === 'ready'
        ? 'Instrument ready'
        : 'Select a playable part'
  // Held keys may use all twelve of the engine's sampled voices, so a chord is
  // never cut under the player's fingers. The cartridge sounds only its own
  // budget, and saying so here is what keeps that honest while playing.
  const cgbInput = ['square1', 'square2', 'wave', 'noise'].includes(inputVoice?.kind ?? '')
  const heldKeyBudget = cgbInput ? null : audition.maxDirectSoundVoices

  // Sampled voices are counted against this ROM's own budget once playback
  // or the keyboard has read it, so a chord the game cannot sound is named.
  const directSoundBudget = live.maxDirectSoundVoices ?? audition.maxDirectSoundVoices
  const clashes = useMemo(
    () => (timeline?.status === 'ready' ? channelClashes(timeline, directSoundBudget) : []),
    [timeline, directSoundBudget]
  )

  // Asked of the main process on selection rather than shipped with every note:
  // it is one lookup per click, against thousands of notes per song.
  const contextKey = selectedNote
    ? `${selectedNote.eventId}:${selectedNote.voice}:${selectedNote.key}:${revision}`
    : ''

  useEffect(() => {
    if (!sessionId || !selectedNote) return
    let cancelled = false
    void requireStudioApi()
      .describeSongNote({
        sessionId,
        songId,
        voice: selectedNote.voice,
        key: selectedNote.key,
        blockOffset: selectedNote.source.blockOffset
      })
      .then((data) => {
        if (!cancelled) setNoteContext({ key: contextKey, data })
      })
      .catch(() => {
        // A description that cannot be fetched simply means no warnings, which
        // is a worse experience than being told, not a broken one.
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, songId, selectedNote, contextKey])

  /** Only trusted while it still describes what is selected. */
  const noteFacts = noteContext?.key === contextKey ? noteContext.data : null

  /**
   * Per-track loudness, fetched only where it is shown.
   *
   * It costs a full render of the song, which is fine once and ruinous per
   * edit — so it waits for the lane view to be looking at it.
   */
  useEffect(() => {
    if (!sessionId || mode !== 'tracks') return
    let cancelled = false
    void requireStudioApi()
      .readSongLevels(sessionId, songId)
      .then((result) => {
        if (!cancelled && result.status === 'ready') setLevels(result)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId, songId, mode, revision])

  useEffect(() => {
    if (!sessionId) return
    let cancelled = false
    void requireStudioApi()
      .readVoicePalette(sessionId, songId)
      .then((result) => {
        if (!cancelled && result.status === 'ready') setPalette(result)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId, songId, focusedTrack, panelTab, keyboardInputMode])

  const load = useCallback(async (): Promise<void> => {
    if (!sessionId) return
    setLoading(true)
    setError('')
    try {
      // The score only. Loudness is a whole-song render and is drawn nowhere in
      // the piano roll, so paying for it on every keystroke made writing a note
      // feel like the application had stalled.
      const [nextTimeline, nextPlan] = await Promise.all([
        requireStudioApi().readSongTimeline(sessionId, songId),
        requireStudioApi().readSongEditPlan(sessionId, songId)
      ])
      // Notes typed while a batch was rebuilding are not spliced in here: the
      // pending-notes layer draws them until their own batch has crossed the
      // main-process edit boundary.
      setTimeline(nextTimeline)
      setPlan(nextPlan)
      onTimelineChange?.(nextTimeline)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [sessionId, songId, onTimelineChange])

  useEffect(() => {
    if (autoLoad) void load()
  }, [autoLoad, load])

  /** Cheap visual previews for edits whose affected commands already exist. */
  const optimisticPatchesFor = (request: SongEditBody): readonly OptimisticNotePatch[] => {
    if (timeline?.status !== 'ready') return []
    const one = (edit: BatchEdit): OptimisticNotePatch | null => {
      if (
        edit.operation === 'insert' ||
        edit.operation === 'reassign' ||
        edit.operation === 'insertControl' ||
        edit.operation === 'deleteControl'
      )
        return null
      const note = timeline.notes.find((candidate) => sameSource(candidate.source, edit.source))
      if (!note) return null
      if (edit.operation === 'delete') return { eventId: note.eventId, remove: true }
      if (edit.operation === 'move') return { eventId: note.eventId, deltaTicks: edit.deltaTicks }
      if (edit.operation === 'length') return { eventId: note.eventId, ticks: edit.ticks }
      return { eventId: note.eventId, key: edit.key, velocity: edit.velocity }
    }

    if (request.operation === 'batch') {
      return request.edits.map(one).filter((patch): patch is OptimisticNotePatch => patch !== null)
    }
    if (
      request.operation === 'edit' ||
      request.operation === 'move' ||
      request.operation === 'length' ||
      request.operation === 'delete'
    ) {
      const patch = one(request)
      return patch ? [patch] : []
    }
    return []
  }

  /**
   * Sends one edit and reloads everything it could have changed.
   *
   * The score, the loudness and the audio all come from the same edited image
   * in the main process, so a single reload keeps them consistent — there is no
   * separate client-side model of the song to drift out of step. Playback
   * resumes where it was, because being thrown back to the top of the song on
   * every keystroke would make editing by ear impossible.
   */
  const commitEdit = async (
    request: SongEditBody,
    options: {
      readonly fromRapidQueue?: boolean
      readonly skipOptimistic?: boolean
      readonly sectionChange?: SectionChange
    } = {}
  ): Promise<SongEditPlanResult | null> => {
    if (readOnlyReason) {
      setError(readOnlyReason)
      return null
    }
    if (sourceDraft) {
      const operations =
        request.operation === 'batch'
          ? request.edits.map((edit) => edit.operation)
          : [request.operation]
      if (
        operations.some(
          (operation) =>
            ![
              'edit',
              'move',
              'length',
              'insert',
              'delete',
              'reassign',
              'voice',
              'transposeTrack',
              'addTrack',
              'control',
              'tempo',
              'loop',
              'removeTrack',
              'undo',
              'redo',
              'revert'
            ].includes(operation)
        )
      ) {
        setEditError(
          'Source drafts support notes, adding and removing parts, instruments, octave, volume, pan, tempo and loop. New automation points, reverb and the instrument bank are not connected yet.'
        )
        return null
      }
    }
    if (!sessionId) return null
    // A button/drag command after typed notes must observe those notes. Drain
    // the lightweight entry queue first instead of letting Undo or a mixer edit
    // race past music that is still only optimistic.
    if (!options.fromRapidQueue) {
      releaseAllComputerNotes()
      await flushRapidInsertions()
      recordingTakeRef.current = null
    }
    const optimisticPatches = options.skipOptimistic ? [] : optimisticPatchesFor(request)
    const insertionEdits = options.skipOptimistic
      ? []
      : request.operation === 'insert'
        ? [request]
        : request.operation === 'batch'
          ? request.edits.filter(
              (edit): edit is Extract<BatchEdit, { operation: 'insert' }> =>
                edit.operation === 'insert'
            )
          : []
    const insertionTransaction = optimisticInsertionIdRef.current + 1
    optimisticInsertionIdRef.current = insertionTransaction
    const optimisticInsertions = insertionEdits.map((edit, index) => ({
      eventId: `optimistic:${insertionTransaction}:${index}`,
      track: edit.track,
      tick: edit.localTick,
      ticks: edit.gateTicks,
      key: edit.key,
      velocity: edit.velocity
    }))
    const audioPatches: SynthEventPatch[] = optimisticPatches.flatMap((patch) => {
      if (
        patch.remove ||
        (patch.deltaTicks === undefined &&
          patch.ticks === undefined &&
          patch.velocity === undefined)
      ) {
        return []
      }
      return [
        {
          eventId: patch.eventId,
          ...(patch.deltaTicks === undefined ? {} : { deltaTicks: patch.deltaTicks }),
          ...(patch.ticks === undefined ? {} : { gateTicks: patch.ticks }),
          ...(patch.velocity === undefined ? {} : { velocity: patch.velocity })
        }
      ]
    })
    const releaseAudioPatches = patchAudioWhilePending(audioPatches)
    let audioPatchesReleased = false
    const releaseAudio = (): void => {
      if (audioPatchesReleased) return
      audioPatchesReleased = true
      releaseAudioPatches()
    }
    if (optimisticPatches.length > 0 || optimisticInsertions.length > 0) {
      setTimeline((current) => {
        if (current?.status !== 'ready') return current
        const patched = patchTimelineNotes(current, optimisticPatches)
        return insertTimelineNotes(patched, optimisticInsertions)
      })
      if (optimisticInsertions.length > 0 && tool !== 'draw') {
        setSelection({
          noteEventIds: optimisticInsertions.map((note) => note.eventId),
          trackIds: [...new Set(optimisticInsertions.map((note) => note.track))].sort(
            (left, right) => left - right
          ),
          timeRange: {
            startTick: Math.min(...optimisticInsertions.map((note) => note.tick)),
            endTick: Math.max(...optimisticInsertions.map((note) => note.tick + note.ticks))
          }
        })
      }
    }
    setBusy(true)
    setEditError('')

    try {
      // Any new score decision makes a previously prepared byte preview stale.
      setWritePreview(null)
      const sectionChange =
        options.sectionChange ??
        (request.operation === 'revert'
          ? musicalSections.revertChange(sectionHistory.snapshot().sections)
          : null)
      const result = await requireStudioApi().editSong({ sessionId, songId, ...request })
      if (result.status === 'ready' && sectionChange) {
        const id = result.undoEntryIds?.at(-1)
        if (id !== undefined) {
          musicalSections.record(id, sectionChange)
          sectionHistory.applyMusical(
            applySectionChange(sectionHistory.snapshot().sections, sectionChange, true)
          )
        }
      }
      setPlan(result)
      if (result.status === 'rejected') {
        setEditError(result.reason)
        releaseAudio()
        if (optimisticPatches.length > 0 || optimisticInsertions.length > 0) {
          await Promise.all([load(), audioPatches.length > 0 ? live.refresh() : Promise.resolve()])
        }
        return result
      }
      // The parent's reaction to a changed score (the voice list reloads)
      // waits for a playing take to stop, instead of landing between notes.
      if (options.fromRapidQueue && livePlayingRef.current) {
        contentChangedDuringTakeRef.current = true
      } else onContentChange?.()
      setSelectedControl(null)

      if (request.operation === 'removeTrack') {
        // Track numbers after the removed part shift down. Clearing transient
        // UI state is safer than muting or focusing a different part by index.
        setSelection(emptyScoreSelection())
        setHidden(new Set())
        setMuted(new Set())
        setSoloed(new Set())
        setFocusedTrack(null)
        setWriteTrack(-1)
        setSelectedControl(null)
        live.setMutedTracks([])
        live.setSoloedTracks([])
      }

      // A move is a removal and an insertion, so its source address changes;
      // its identity does not. The reload effect only removes identities whose
      // commands truly no longer exist.
      // Except while drawing: selecting each new note would change the panel's
      // contents on every click and shuffle the roll under the pointer.
      if (result.eventIds.length > 0 && request.operation === 'batch') {
        const inserted = request.edits.filter(
          (edit): edit is Extract<BatchEdit, { operation: 'insert' }> => edit.operation === 'insert'
        )
        const startTick = Math.min(...inserted.map((edit) => edit.localTick))
        const endTick = Math.max(...inserted.map((edit) => edit.localTick + edit.gateTicks))
        const batch: ScoreSelection = {
          noteEventIds: result.eventIds,
          trackIds: [...new Set(inserted.map((edit) => edit.track))].sort((a, b) => a - b),
          timeRange: inserted.length > 0 ? { startTick, endTick } : null
        }
        if (options.fromRapidQueue && livePlayingRef.current) {
          takeSelectionRef.current = joinScoreSelections(takeSelectionRef.current, batch)
        } else if (options.fromRapidQueue) {
          // A take's last batch, sent as it stopped: select the whole take.
          setSelection(joinScoreSelections(takeSelectionRef.current, batch) ?? batch)
          takeSelectionRef.current = null
        } else setSelection(batch)
      } else if (
        result.eventId &&
        tool !== 'draw' &&
        (request.operation === 'insert' ||
          request.operation === 'move' ||
          request.operation === 'reassign' ||
          request.operation === 'length' ||
          request.operation === 'edit')
      ) {
        setSelection({ noteEventIds: [result.eventId], trackIds: [], timeRange: null })
      } else if (request.operation === 'revert') setSelection(emptyScoreSelection())

      // Reloading replaces the whole score, and with it the element that was
      // scrolled — so where the user was looking is captured and put back.
      // Losing it mid-edit is what makes writing a passage feel like fighting
      // the tool.
      const view = scrollElement()
      const left = view?.scrollLeft ?? 0
      const top = view?.scrollTop ?? 0

      setRevision((current) => current + 1)
      // Replacing the transport synth in the middle of live entry drops the
      // tails of notes that began before the replacement's seek point. Keep
      // the sounding score stable; the monitored keyboard already supplied
      // immediate audio. Queue the latest schedule for the next loop boundary.
      const deferPlaybackRefresh = options.fromRapidQueue && livePlayingRef.current
      if (deferPlaybackRefresh) {
        playbackBundleDirtyRef.current = true
        setPlaybackBundleDirty(true)
      }
      await Promise.all([deferPlaybackRefresh ? live.refreshAtLoop() : live.refresh(), load()])
      releaseAudio()

      requestAnimationFrame(() => {
        const restored = scrollElement()
        if (!restored) return
        restored.scrollLeft = left
        restored.scrollTop = top
      })

      return result
    } catch (cause) {
      setEditError(cause instanceof Error ? cause.message : String(cause))
      releaseAudio()
      if (optimisticPatches.length > 0 || optimisticInsertions.length > 0) {
        await Promise.all([load(), audioPatches.length > 0 ? live.refresh() : Promise.resolve()])
      }
      return null
    } finally {
      releaseAudio()
      setBusy(false)
    }
  }

  /**
   * Crosses rapid note entry to the score in ordered, undoable batches.
   *
   * Audio and the optimistic rectangle happen before this. The short idle
   * window groups a played gesture and, more importantly, notes arriving while
   * a previous batch is rebuilding wait here rather than launching competing
   * bundle/timeline refreshes.
   */
  const flushRapidInsertions = async (): Promise<void> => {
    if (rapidInsertTimerRef.current !== null) {
      window.clearTimeout(rapidInsertTimerRef.current)
      rapidInsertTimerRef.current = null
    }
    if (rapidDrainPromiseRef.current) return rapidDrainPromiseRef.current
    if (rapidInsertQueueRef.current.length === 0) return

    const drain = async (): Promise<void> => {
      // Only what was queued when this flush began: notes played while a batch
      // is crossing wait for their own moment instead of chaining batches.
      let owed = rapidInsertQueueRef.current.length
      while (owed > 0 && rapidInsertQueueRef.current.length > 0) {
        const queue = rapidInsertQueueRef.current.slice(0, owed)
        const group = queue[0].historyGroup
        const boundary = queue.findIndex((entry) => entry.historyGroup !== group)
        const entries = rapidInsertQueueRef.current.splice(0, boundary < 0 ? owed : boundary)
        owed -= entries.length
        const sent = new Set(entries.map((entry) => entry.optimistic.eventId))
        const result = await commitEdit(
          {
            operation: 'batch',
            label: group
              ? 'Record take'
              : `Enter ${entries.length} note${entries.length === 1 ? '' : 's'}`,
            historyGroup: group,
            edits: entries.map((entry) => entry.edit)
          },
          { fromRapidQueue: true, skipOptimistic: true }
        )
        // A failed write must not leave pending rectangles pretending the
        // notes exist. Reload the authoritative score; newer entries that
        // arrived during the failed request stay pending.
        if (!result) {
          await load()
          pendingNotes.remove(sent)
          return
        }
        // The reload inside commitEdit now draws these notes for real.
        pendingNotes.remove(sent)
      }
    }

    const promise = drain().finally(() => {
      rapidDrainPromiseRef.current = null
      // Notes that arrived meanwhile wait for their own moment. Sending them
      // straight away chained one batch after another through a whole take.
      if (rapidInsertQueueRef.current.length > 0) scheduleRapidFlush()
    })
    rapidDrainPromiseRef.current = promise
    return promise
  }

  const enqueueRapidInsertion = (
    edit: Extract<BatchEdit, { operation: 'insert' }>,
    historyGroup?: string
  ): void => {
    const transaction = optimisticInsertionIdRef.current + 1
    optimisticInsertionIdRef.current = transaction
    const optimistic = {
      eventId: `rapid:${transaction}`,
      track: edit.track,
      tick: edit.localTick,
      ticks: edit.gateTicks,
      key: edit.key,
      velocity: edit.velocity
    }
    rapidInsertQueueRef.current.push({
      optimistic,
      edit,
      historyGroup,
      queuedAt: performance.now()
    })
    pendingNotes.add(optimistic)
    scheduleRapidFlush()
  }

  /** Arms the timer that sends queued notes; see pendingCommitDelay for when. */
  const scheduleRapidFlush = (): void => {
    if (rapidInsertTimerRef.current !== null) window.clearTimeout(rapidInsertTimerRef.current)
    rapidInsertTimerRef.current = null
    const queue = rapidInsertQueueRef.current
    if (queue.length === 0 || timeline?.status !== 'ready') return
    const secondsToLoopEnd = (): number => {
      if (!timeline.loops) return Number.POSITIVE_INFINITY
      const tick = live.heardPosition().tick
      const ticksPerSecond =
        (tempoAtTick(tick, timeline.tempoChanges) * timeline.ticksPerBeat * speed) /
        (60 * HARDWARE_TIME_SCALE)
      return (timeline.loopTicks - tick) / Math.max(1, ticksPerSecond)
    }
    const playing =
      livePlayingRef.current && queue.some((entry) => entry.historyGroup !== undefined)
    const keysHeld = (): boolean => performanceInput.getSnapshot().heldSourceIds.length > 0
    const leadWindowMs = (LOOP_LEAD_SECONDS + 0.5) * 1000
    const delay = pendingCommitDelay({
      playing,
      secondsToLoopEnd: playing ? secondsToLoopEnd() : Number.POSITIVE_INFINITY,
      leadAlreadySent: performance.now() - leadCommitAtRef.current < leadWindowMs,
      keysHeld: playing && keysHeld()
    })
    rapidInsertTimerRef.current = window.setTimeout(() => {
      rapidInsertTimerRef.current = null
      // Keys may have gone down since this was armed: a chord is the middle
      // of a phrase, so look again rather than send under the player's hands.
      // Letting go queues the chord's notes, which arms the rest afresh.
      if (playing && keysHeld()) {
        scheduleRapidFlush()
        return
      }
      if (playing && secondsToLoopEnd() <= LOOP_LEAD_SECONDS + 0.25) {
        leadCommitAtRef.current = performance.now()
      }
      void flushRapidInsertions()
    }, delay)
  }

  /** Installs all deferred live-entry edits while transport is safely silent. */
  const refreshDeferredPlayback = async (): Promise<void> => {
    if (!playbackBundleDirtyRef.current) return
    playbackBundleDirtyRef.current = false
    setPlaybackBundleDirty(false)
    await live.refresh()
  }

  useEffect(() => {
    if (live.status !== 'playing' && playbackBundleDirtyRef.current) {
      void refreshDeferredPlayback()
    }
    if (live.status !== 'playing' && contentChangedDuringTakeRef.current) {
      contentChangedDuringTakeRef.current = false
      onContentChange?.()
    }
    if (live.status !== 'playing' && live.status !== 'counting' && takeCursorRef.current !== null) {
      moveEditCursorTo(takeCursorRef.current)
      takeCursorRef.current = null
    }
    if (
      live.status !== 'playing' &&
      takeSelectionRef.current !== null &&
      rapidInsertQueueRef.current.length === 0 &&
      !rapidDrainPromiseRef.current
    ) {
      setSelection(takeSelectionRef.current)
      takeSelectionRef.current = null
    }
    // `live.refresh` is stable for one transport; the status transition is the
    // event this effect follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.status])

  /** Verifies the exact audible edit state and stages its byte-level write. */
  const prepareWrite = async (): Promise<void> => {
    if (!sessionId) return
    setBusy(true)
    setEditError('')
    try {
      setWritePreview(await requireStudioApi().previewSongEditCommit(sessionId, songId))
    } catch (cause) {
      setWritePreview(null)
      setEditError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  /** A project song: writes the MIDI source draft into the project's .mid. */
  const saveSource = async (): Promise<void> => {
    if (!sessionId) return
    releaseAllComputerNotes()
    await flushRapidInsertions()
    setBusy(true)
    setEditError('')
    try {
      setPlan(await requireStudioApi().saveProjectSong(sessionId, songId))
    } catch (cause) {
      setEditError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  /** Applies the already-reviewed write to the in-memory ROM document. */
  const applyWrite = async (): Promise<void> => {
    if (!sessionId || !writePreview) return
    setBusy(true)
    setEditError('')
    try {
      await requireStudioApi().applyChangeSet(sessionId, writePreview.id)
      setWritePreview(null)
      setSelection(emptyScoreSelection())
      setRevision((current) => current + 1)
      await Promise.all([live.refresh(), load()])
      setPlan(await requireStudioApi().readSongEditPlan(sessionId, songId))
    } catch (cause) {
      setEditError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Applies one change to every selected note, as a single undoable step.
   *
   * Transposing a phrase is one decision. Sending it as eleven edits would fill
   * the history with eleven entries and make taking it back eleven actions.
   */
  const commitBatch = async (
    label: string,
    make: (note: TimelineNoteView) => BatchEdit | null
  ): Promise<void> => {
    const edits = selectedNotes.map(make).filter((edit): edit is BatchEdit => edit !== null)
    if (edits.length === 0) return
    await commitEdit({ operation: 'batch', label, edits })
  }

  /** Applies the import setup's octave idea to every distinct note command in one part. */
  const transposePart = (track: number, semitones: number): void => {
    void commitEdit({ operation: 'transposeTrack', track, semitones })
  }

  const addTrack = (): void => {
    void commitEdit({ operation: 'addTrack' })
  }

  const removeTrack = (track: number): void => {
    const part = timeline?.status === 'ready' ? timeline.tracks[track] : null
    if (!part) return
    const detail = part.noteCount > 0 ? ` and its ${part.noteCount} notes` : ''
    if (!window.confirm(`Remove part ${track + 1}${detail}? You can undo this.`)) return
    void commitEdit({ operation: 'removeTrack', track })
  }

  const setScoreLoop = (startTick: number, endTick: number, enabled: boolean): void => {
    void commitEdit({ operation: 'loop', startTick, endTick, enabled })
  }

  const beginLoopMarkerDrag = (
    marker: 'start' | 'end',
    event: React.PointerEvent<SVGLineElement>
  ): void => {
    if (timeline?.status !== 'ready' || (marker === 'start' && !timeline.loops)) return
    event.preventDefault()
    event.stopPropagation()
    const line = event.currentTarget
    const bounds = line.ownerSVGElement?.getBoundingClientRect()
    if (!bounds) return
    let tick = marker === 'start' ? (timeline.loopLandingTick ?? 0) : timeline.loopTicks
    const onMove = (moveEvent: PointerEvent): void => {
      tick = snapTick((moveEvent.clientX - bounds.left) / zoom, gridTicks)
      tick =
        marker === 'start'
          ? Math.max(0, Math.min(timeline.loopTicks - 1, tick))
          : Math.max((timeline.loopLandingTick ?? 0) + 1, tick)
      line.setAttribute('x1', String(tick * zoom))
      line.setAttribute('x2', String(tick * zoom))
    }
    const finish = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      setScoreLoop(
        marker === 'start' ? tick : (timeline.loopLandingTick ?? 0),
        marker === 'end' ? tick : timeline.loopTicks,
        timeline.loops
      )
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish, { once: true })
  }

  const automationTrack =
    timeline?.status === 'ready'
      ? writeTrack >= 0
        ? writeTrack
        : (focusedTrack ?? selectedNote?.track ?? timeline.tracks[0]?.track ?? 0)
      : 0

  const insertAutomation = (
    kind: 'volume' | 'pan' | 'modulation' | 'bend',
    tick: number,
    value: number
  ): void => {
    void commitEdit({
      operation: 'insertControl',
      track: automationTrack,
      localTick: snapTick(tick, gridTicks),
      kind,
      value: Math.round(value)
    })
  }

  const transpose = (semitones: number): void => {
    void commitBatch(`Transpose ${semitones > 0 ? '+' : ''}${semitones}`, (note) => {
      const key = Math.max(0, Math.min(127, note.key + semitones))
      return key === note.key ? null : { operation: 'edit', source: note.source, key }
    })
  }

  const changeVelocity = (delta: number): void => {
    void commitBatch(delta > 0 ? 'Louder' : 'Quieter', (note) => {
      const velocity = Math.max(1, Math.min(127, note.velocity + delta))
      return velocity === note.velocity
        ? null
        : { operation: 'edit', source: note.source, velocity }
    })
  }

  /** Shifts the selection in time without changing anything else about it. */
  const nudge = (ticks: number): void => {
    void commitBatch(ticks > 0 ? 'Nudge later' : 'Nudge earlier', (note) => ({
      operation: 'move',
      source: note.source,
      deltaTicks: ticks
    }))
  }

  const stretch = (factor: number): void => {
    void commitBatch(factor > 1 ? 'Longer' : 'Shorter', (note) => {
      const ticks = Math.max(1, Math.round(note.ticks * factor))
      return ticks === note.ticks ? null : { operation: 'length', source: note.source, ticks }
    })
  }

  /**
   * Pulls the selection onto the grid.
   *
   * Onsets only. Quantising lengths as well turns a legato line into a staccato
   * one, which is rarely what anyone means by "tidy this up".
   */
  const quantise = (): void => {
    if (gridTicks <= 0) return
    const label = GRID_CHOICES.find((choice) => choice.ticks === gridTicks)?.label ?? 'grid'
    const strength = quantiseStrength < 1 ? ` ${Math.round(quantiseStrength * 100)}%` : ''
    void commitBatch(`Quantise${strength} to ${label}`, (note) => {
      const deltaTicks = quantiseTick(note.tick, gridTicks, quantiseStrength) - note.tick
      return deltaTicks === 0 ? null : { operation: 'move', source: note.source, deltaTicks }
    })
  }

  /**
   * Writes the song out as a MIDI file.
   *
   * From the same image the transport plays, so what leaves is what is being
   * heard — exporting the cartridge's version of a song somebody had just spent
   * an hour changing would be a quiet way to lose work.
   */
  /**
   * Starts the transport at a point in the score.
   *
   * Seeking a stopped player leaves nothing to hear, which is not what anyone
   * means by clicking on a bar. If it is already running the position simply
   * moves, so scrubbing while listening still works.
   */
  const startTransport = async (): Promise<void> => {
    endSectionAudition()
    releaseAllComputerNotes()
    await flushRapidInsertions()
    recordingTakeRef.current = null
    const changes = timeline?.tempoChanges ?? []
    const bpm =
      [...changes].reverse().find((change) => change.tick <= editCursorTick)?.beatsPerMinute ?? 120
    live.setMetronome(metronome, beatsPerBar)
    await live.play({
      tick: editCursorTick,
      countInBeats: keyboardInputMode === 'record' ? countInBars * beatsPerBar : 0,
      bpm: bpm * speed
    })
    // The first Play loads the transport, and its button is disabled while it
    // does, which drops keyboard focus to the page: keys then reached nothing
    // until the score was clicked. With keys armed, hand focus back.
    if (keyboardInputMode !== 'off' && document.activeElement === document.body) {
      focusComputerPlaying()
    }
  }

  const playFrom = async (tick: number): Promise<void> => {
    setEditCursorTick(snapTick(tick, gridTicks))
    if (live.status === 'playing') {
      live.seek(tick)
      return
    }
    releaseAllComputerNotes()
    await flushRapidInsertions()
    recordingTakeRef.current = null
    onPlaybackStart?.()
    await refreshDeferredPlayback()
    await live.play()
    live.seek(tick)
  }

  /**
   * Moves the transport a whole bar at a time.
   *
   * Checking a passage means going back to the top of it, and a bar is the unit
   * anyone thinks in — hunting for it with a slider is not the same thing.
   */
  const stepBar = (bars: number): void => {
    if (timeline?.status !== 'ready') return
    const perBar = timeline.ticksPerBeat * Math.max(1, beatsPerBar)
    if (live.status === 'playing') {
      // Snapped to the bar line so repeated presses walk bar by bar rather
      // than carrying an offset along with them.
      const target = (Math.round(live.positionRef.current / perBar) + bars) * perBar
      void playFrom(Math.max(0, Math.min(target, timeline.loopTicks)))
      return
    }
    // Stopped, it moves the cursor and nothing else: stepping to a bar to
    // write there used to start the song. From mid-bar, the first step lands
    // on the nearest bar line in that direction.
    const from = editCursorTick
    const target =
      bars > 0
        ? (Math.floor(from / perBar) + bars) * perBar
        : (Math.ceil(from / perBar) + bars) * perBar
    moveEditCursorTo(Math.max(0, Math.min(target, timeline.loopTicks)))
  }

  const moveEditCursorTo = (tick: number): void => {
    if (timeline?.status !== 'ready') return
    const target = Math.max(0, Math.min(timeline.loopTicks, Math.round(tick)))
    setEditCursorTick(target)
    const scroll = scrollElement()
    if (!scroll) return
    const x = target * zoom
    const left = scroll.scrollLeft
    const right = left + scroll.clientWidth
    if (x < left + 24) scroll.scrollLeft = Math.max(0, x - 24)
    else if (x > right - 24) scroll.scrollLeft = Math.max(0, x - scroll.clientWidth + 24)
  }

  const fitScore = (): void => {
    if (timeline?.status !== 'ready') return
    const scroll = scrollElement()
    if (!scroll) return
    const next = Math.max(0.1, Math.min(1.5, (scroll.clientWidth - 32) / timeline.loopTicks))
    setZoom(next)
    requestAnimationFrame(() => {
      scroll.scrollLeft = 0
    })
  }

  const zoomToSelection = (): void => {
    if (timeline?.status !== 'ready' || selectionSummary.count === 0) return
    const scroll = scrollElement()
    if (!scroll) return
    const span = Math.max(
      timeline.ticksPerBeat,
      selectionSummary.latestEndTick - selectionSummary.earliestTick
    )
    const next = Math.max(0.1, Math.min(1.5, (scroll.clientWidth - 64) / span))
    setZoom(next)
    requestAnimationFrame(() => {
      scroll.scrollLeft = Math.max(0, selectionSummary.earliestTick * next - 32)
    })
  }

  const exportMidi = async (): Promise<void> => {
    if (!sessionId) return
    setEditError('')
    try {
      const result = await requireStudioApi().exportSongMidi(sessionId, songId)
      if (result.status === 'unavailable') setEditError(result.reason)
      else if (result.status === 'saved') {
        setExported(
          `Wrote ${result.noteCount} notes across ${result.trackCount} parts. ${result.reason}`
        )
      }
    } catch (cause) {
      setEditError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  /** Gives every selected note an exact length rather than a dragged one. */
  const setLength = (beats: number): void => {
    if (timeline?.status !== 'ready') return
    const ticks = Math.max(1, Math.round(beats * timeline.ticksPerBeat))
    void commitBatch(`Length ${beats} beats`, (note) =>
      note.ticks === ticks ? null : { operation: 'length', source: note.source, ticks }
    )
  }

  const setSelectionKey = (key: number): void => {
    const exact = Math.max(0, Math.min(127, Math.round(key)))
    void commitBatch(`Set pitch ${noteName(exact)}`, (note) =>
      note.key === exact ? null : { operation: 'edit', source: note.source, key: exact }
    )
  }

  const setSelectionVelocity = (velocity: number): void => {
    const exact = Math.max(1, Math.min(127, Math.round(velocity)))
    void commitBatch(`Set velocity ${exact}`, (note) =>
      note.velocity === exact ? null : { operation: 'edit', source: note.source, velocity: exact }
    )
  }

  const setSelectionTrack = (track: number): void => {
    if (timeline?.status !== 'ready' || !timeline.tracks.some((part) => part.track === track))
      return
    void commitBatch(`Move to part ${track}`, (note) =>
      note.track === track
        ? null
        : {
            operation: 'reassign',
            source: note.source,
            track,
            localTick: note.tick,
            key: note.key,
            velocity: note.velocity,
            gateTicks: note.ticks
          }
    )
  }

  const setSelectionStartBeat = (beat: number): void => {
    if (timeline?.status !== 'ready') return
    const target = Math.max(0, Math.round(beat * timeline.ticksPerBeat))
    const anchor = selectionSummary.tick ?? selectionSummary.earliestTick
    const deltaTicks = target - anchor
    if (deltaTicks === 0) return
    void commitBatch(`Set start ${beat} beats`, (note) => ({
      operation: 'move',
      source: note.source,
      deltaTicks
    }))
  }

  const setSelectionLengthBeats = (beats: number): void => {
    if (timeline?.status !== 'ready') return
    const ticks = Math.max(1, Math.round(beats * timeline.ticksPerBeat))
    void commitBatch(`Set length ${beats} beats`, (note) =>
      note.ticks === ticks ? null : { operation: 'length', source: note.source, ticks }
    )
  }

  /** Runs a note up to where the next one on its part begins. */
  const fillToNext = (): void => {
    if (timeline?.status !== 'ready') return
    void commitBatch('Fill to next', (note) => {
      const next = timeline.notes
        .filter((other) => other.track === note.track && other.tick > note.tick)
        .reduce<number | null>(
          (nearest, other) => (nearest === null ? other.tick : Math.min(nearest, other.tick)),
          null
        )
      // Nothing after it means run to the end of the loop.
      const until = next ?? timeline.loopTicks
      const ticks = Math.max(1, until - note.tick)
      return ticks === note.ticks ? null : { operation: 'length', source: note.source, ticks }
    })
  }

  /**
   * Rubs out notes: one on a press, or a run of them on a sweep.
   *
   * Deleting note by note means a round trip each time, and a round trip is
   * long enough that the next click arrives while the last is still in flight
   * — which is why erasing felt like it was ignoring half of them. Sweeping
   * collects what the pointer crosses and removes the lot in one step, which is
   * also how anyone actually clears a bar.
   */
  const eraseSweep = (first: TimelineNoteView, event: React.PointerEvent): void => {
    if (timeline?.status !== 'ready') return
    const collected = new Map<string, TimelineNoteView>()
    const take = (note: TimelineNoteView): void => {
      collected.set(note.eventId, note)
    }
    take(first)
    // Gone from the score at once. The round trip catches up behind it, and a
    // failure puts it back when the score reloads.
    setTimeline((current) =>
      current && current.status === 'ready'
        ? {
            ...current,
            notes: current.notes.filter((entry) => !collected.has(entry.eventId))
          }
        : current
    )

    const onMove = (moveEvent: PointerEvent): void => {
      const element = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)
      const index = element?.getAttribute?.('data-note')
      if (index === null || index === undefined) return
      const note = timeline.notes[Number(index)]
      if (!note || collected.has(note.eventId)) return
      take(note)
      setTimeline((current) =>
        current && current.status === 'ready'
          ? {
              ...current,
              notes: current.notes.filter((entry) => !collected.has(entry.eventId))
            }
          : current
      )
    }

    const finish = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      const sources = [...collected.values()].map((note) => note.source)
      if (sources.length === 1) {
        void commitEdit({ operation: 'delete', source: sources[0]! })
        return
      }
      void commitEdit({
        operation: 'batch',
        label: `Erase ${sources.length} notes`,
        edits: sources.map((source) => ({ operation: 'delete' as const, source }))
      })
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    void event
  }

  const removeSelected = async (): Promise<void> => {
    if (timeline?.status !== 'ready' || selectedNotes.length === 0) return
    const eventIds = [...new Set(selectedNotes.map((note) => note.eventId))]
    const selectedSet = new Set(eventIds)
    const removed = timeline.notes.filter((note) => selectedSet.has(note.eventId))
    const releaseSuppression = suppressWhilePending(eventIds)

    // Visual and audible truth change together, before the IPC round trip. The
    // authoritative score still replaces this optimistic copy when ready.
    setTimeline(
      patchTimelineNotes(
        timeline,
        eventIds.map((eventId) => ({ eventId, remove: true }))
      )
    )
    setSelection(emptyScoreSelection())

    const result = await commitEdit({
      operation: 'batch',
      label: 'Delete notes',
      edits: selectedNotes.map((note) => ({ operation: 'delete', source: note.source }))
    })
    releaseSuppression()

    if (!result || result.status === 'rejected') {
      // Put only this transaction's notes back; another edit may have completed
      // while it was in flight, and restoring the whole old timeline would erase it.
      setTimeline((current) => {
        if (!current || current.status !== 'ready') return current
        const existing = new Set(
          current.notes.map(
            (note) => `${note.eventId}:${note.track}:${note.tick}:${note.key}:${note.ticks}`
          )
        )
        const restored = removed.filter(
          (note) =>
            !existing.has(`${note.eventId}:${note.track}:${note.tick}:${note.key}:${note.ticks}`)
        )
        return {
          ...current,
          notes: [...current.notes, ...restored].sort(
            (left, right) => left.tick - right.tick || left.track - right.track
          )
        }
      })
      setSelection({ noteEventIds: eventIds, trackIds: [], timeRange: null })
    }
  }

  const copySelected = (): ScoreClipboard | null => {
    const next = scoreClipboardOf(selectedNotes)
    if (!next) return null
    setClipboard(next)
    setClipboardNotice(
      `Copied ${next.notes.length} note${next.notes.length === 1 ? '' : 's'} from ${new Set(next.notes.map((note) => note.track)).size} part${new Set(next.notes.map((note) => note.track)).size === 1 ? '' : 's'}`
    )
    return next
  }

  const pasteClipboard = async (
    source: ScoreClipboard | null = clipboard,
    targetTick: number = editCursorTick,
    label = 'Paste notes'
  ): Promise<void> => {
    if (!source || timeline?.status !== 'ready') return
    const availableTracks = new Set(timeline.tracks.map((track) => track.track))
    const missing = [...new Set(source.notes.map((note) => note.track))].filter(
      (track) => !availableTracks.has(track)
    )
    if (missing.length > 0) {
      setEditError(`This score has no part ${missing.join(', ')}`)
      return
    }

    const insertions = clipboardInsertions(source, targetTick)
    if (timeline.loops && insertions.some((note) => note.localTick >= timeline.loopTicks)) {
      setEditError('Extend the score loop before pasting notes beyond its end')
      return
    }

    const result = await commitEdit({
      operation: 'batch',
      label,
      edits: insertions.map((note) => ({ operation: 'insert' as const, ...note }))
    })
    if (result?.status !== 'ready') return
    setEditCursorTick(Math.min(timeline.loopTicks, Math.round(targetTick) + source.spanTicks))
    setClipboardNotice(
      `${label.startsWith('Duplicate') ? 'Duplicated' : 'Pasted'} ${source.notes.length} note${source.notes.length === 1 ? '' : 's'}`
    )
  }

  const cutSelected = async (): Promise<void> => {
    if (!copySelected()) return
    await removeSelected()
  }

  const duplicateSelected = async (): Promise<void> => {
    const source = scoreClipboardOf(selectedNotes)
    if (!source) return
    await pasteClipboard(
      source,
      duplicateTick(source, gridTicks),
      `Duplicate ${source.notes.length} notes`
    )
  }

  const commands = new EditorCommandRegistry<ScoreCommandId>([
    {
      id: 'notes.copy',
      label: 'Copy notes',
      shortcut: '⌘C',
      canExecute: () => selectedNotes.length > 0,
      execute: () => {
        copySelected()
      }
    },
    {
      id: 'notes.cut',
      label: 'Cut notes',
      shortcut: '⌘X',
      canExecute: () => selectedNotes.length > 0,
      execute: cutSelected
    },
    {
      id: 'notes.paste',
      label: 'Paste notes',
      shortcut: '⌘V',
      canExecute: () => clipboard !== null && timeline?.status === 'ready',
      execute: pasteClipboard
    },
    {
      id: 'notes.duplicate',
      label: 'Duplicate notes',
      shortcut: '⌘D',
      canExecute: () => selectedNotes.length > 0,
      execute: duplicateSelected
    },
    {
      id: 'notes.delete',
      label: 'Delete notes',
      canExecute: () => selectedNotes.length > 0,
      execute: removeSelected
    }
  ])

  /**
   * Picking a note up, and putting it down somewhere else.
   *
   * One gesture covers both axes because that is how a piano roll is expected
   * to behave: sideways is when the note sounds, upwards is what it sounds.
   * Grabbing the last few pixels resizes it instead, which is the other thing
   * people reach for without being told.
   *
   * The drag is previewed and committed once on release. Every edit crosses to
   * the main process and rebuilds the song, so sending one per mouse move would
   * flood the bridge and fill the history with positions nobody chose.
   */
  const pickNote = (
    note: TimelineNoteView,
    index: number,
    kind: DragKind,
    event: React.PointerEvent
  ): void => {
    if (mode !== 'roll' || timeline?.status !== 'ready') return
    // A note's hit area is padded, and on short notes the padding overlaps the
    // neighbour's: whichever was drawn later took the click, even with the
    // pointer squarely on the other note. The note under the pointer wins.
    const svg = (event.currentTarget as Element).closest('svg')
    if (svg && geometry && kind === 'move') {
      const bounds = svg.getBoundingClientRect()
      const tick = (event.clientX - bounds.left) / zoom
      const key = geometry.high - Math.floor((event.clientY - bounds.top) / rowHeight)
      const under = timeline.notes.findIndex(
        (candidate) =>
          candidate.key === key &&
          candidate.tick <= tick &&
          tick < candidate.tick + candidate.ticks &&
          !hidden.has(candidate.track) &&
          (focusedTrack === null || candidate.track === focusedTrack)
      )
      if (under >= 0 && timeline.notes[under] !== note) {
        note = timeline.notes[under]
        index = under
      }
    }
    if (note.eventId.startsWith('optimistic:') || note.eventId.startsWith('rapid:')) return
    event.stopPropagation()
    setEditError('')

    if (tool === 'erase') {
      eraseSweep(note, event)
      return
    }

    const dragNotes = selectedKeys.has(note.eventId) ? selectedNotes : [note]

    setSelection((current) => {
      const mode: SelectionMode = event.shiftKey
        ? 'add'
        : event.metaKey || event.ctrlKey
          ? current.noteEventIds.includes(note.eventId)
            ? 'subtract'
            : 'add'
          : 'replace'
      return changeNoteSelection(current, [note.eventId], timeline.notes, mode)
    })

    // Draw always treats an existing note as something to move. Select exposes
    // a dedicated edge target, so resizing no longer depends on hitting an
    // invisible few-pixel zone.
    if (tool !== 'select') kind = 'move'
    const duplicate = kind === 'move' && event.altKey

    const startX = event.clientX
    const startY = event.clientY
    let moved = false
    let pending: DragState | null = null

    // The rectangle itself, moved directly. Putting a drag through React
    // redraws every note in the score on every mouse move, which is the whole
    // of the stutter — the score is not changing, one rectangle is.
    const rect = document.querySelector<SVGRectElement>(
      `.song-timeline .timeline-note[data-note="${index}"]`
    )
    const readout = document.querySelector<HTMLElement>('.song-timeline .timeline-drag-readout')

    const onMove = (moveEvent: PointerEvent): void => {
      const deltaX = moveEvent.clientX - startX
      const deltaY = moveEvent.clientY - startY
      if (!moved && Math.abs(deltaX) < 3 && Math.abs(deltaY) < 3) return
      moved = true

      const base = {
        kind,
        source: note.source,
        startTick: note.tick,
        startKey: note.key,
        startLength: note.ticks
      }

      if (kind === 'resize') {
        const raw = note.ticks + deltaX / Math.max(0.01, zoom)
        const activeGrid = moveEvent.metaKey || moveEvent.ctrlKey ? 0 : gridTicks
        const ticks =
          activeGrid > 0
            ? Math.max(activeGrid, snapTick(raw, activeGrid))
            : Math.max(1, Math.round(raw))
        pending = { ...base, tick: note.tick, key: note.key, length: ticks }
      } else {
        const activeGrid = moveEvent.metaKey || moveEvent.ctrlKey ? 0 : gridTicks
        const result = dragResult(note.tick, note.key, deltaX, deltaY, zoom, rowHeight, activeGrid)
        pending = { ...base, tick: result.tick, key: result.key, length: note.ticks }
      }

      if (rect && geometry) {
        rect.setAttribute('x', String(pending.tick * zoom))
        rect.setAttribute('y', String((geometry.high - pending.key) * rowHeight + KEY_MARGIN / 2))
        rect.setAttribute('width', String(Math.max(4, pending.length * zoom)))
        rect.setAttribute('opacity', '1')
      }
      if (readout) {
        readout.textContent =
          kind === 'resize'
            ? `Length ${(pending.length / (timeline?.ticksPerBeat ?? 24)).toFixed(2)} beats`
            : `${duplicate ? 'Copy · ' : ''}${noteName(pending.key)} · tick ${pending.tick}${moveEvent.metaKey || moveEvent.ctrlKey ? ' · snap bypassed' : ''}`
      }
    }

    const finish = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      if (readout) readout.textContent = ''
      const finished = pending
      if (finished && moved) void commitDrag(finished, dragNotes, duplicate)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
  }

  /**
   * Turns a finished drag into the smallest edit that expresses it.
   *
   * Pitch and position are separate operations in the model, so a diagonal drag
   * goes as a batch — one undoable step, rather than a transpose the user then
   * has to take back separately from the move.
   */
  const commitDrag = async (
    pending: DragState,
    dragNotes: readonly TimelineNoteView[],
    duplicate: boolean
  ): Promise<void> => {
    if (pending.kind === 'resize') {
      if (pending.length === pending.startLength) return
      await commitEdit({ operation: 'length', source: pending.source, ticks: pending.length })
      return
    }

    const deltaKey = pending.key - pending.startKey
    const deltaTicks = pending.tick - pending.startTick

    if (duplicate) {
      if (deltaKey === 0 && deltaTicks === 0) return
      if (
        timeline?.status === 'ready' &&
        timeline.loops &&
        dragNotes.some((note) => note.tick + deltaTicks >= timeline.loopTicks)
      ) {
        setEditError('The copied phrase starts past the end of this score')
        return
      }
      await commitEdit({
        operation: 'batch',
        label: `Duplicate ${dragNotes.length} note${dragNotes.length === 1 ? '' : 's'}`,
        edits: dragNotes.map((note) => ({
          operation: 'insert' as const,
          track: note.track,
          localTick: Math.max(0, note.tick + deltaTicks),
          key: Math.max(0, Math.min(127, note.key + deltaKey)),
          velocity: note.velocity,
          gateTicks: note.ticks
        }))
      })
      return
    }

    const edits: BatchEdit[] = []
    for (const note of dragNotes) {
      if (deltaKey !== 0) {
        edits.push({
          operation: 'edit',
          source: note.source,
          key: Math.max(0, Math.min(127, note.key + deltaKey))
        })
      }
      if (deltaTicks !== 0) {
        edits.push({ operation: 'move', source: note.source, deltaTicks })
      }
    }

    if (edits.length === 0) return
    const single = edits[0]
    if (edits.length === 1 && single && single.operation !== 'insertControl') {
      await commitEdit(single)
      return
    }
    await commitEdit({
      operation: 'batch',
      label: `Move ${dragNotes.length} note${dragNotes.length === 1 ? '' : 's'}`,
      edits
    })
  }

  // The score receives one stable event entry point. Playback/status renders
  // can therefore be rejected by React.memo without freezing drag behaviour at
  // an old selection or tool value.
  const pickNoteRef = useRef(pickNote)
  useEffect(() => {
    pickNoteRef.current = pickNote
  })
  const pickScoreNote = useCallback(
    (note: TimelineNoteView, index: number, kind: DragKind, event: React.PointerEvent): void =>
      pickNoteRef.current(note, index, kind, event),
    []
  )

  /**
   * Adds a note where the roll was pressed.
   *
   * Pitch comes from the row and position from the grid, so the note lands
   * where the pointer is rather than where a dialog would have put it.
   */
  const addNoteAt = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (mode !== 'roll' || !geometry || timeline?.status !== 'ready') return
    // Clicking a note means that note, not a new one on top of it. Stopping the
    // pointer event does not stop the click that follows, so the target is
    // checked here — otherwise a note can be selected but never re-selected,
    // because every attempt buries it under another.
    if ((event.target as Element | null)?.closest?.('[data-note]')) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const tick = snapTick((event.clientX - bounds.left) / zoom, gridTicks)
    const key = geometry.high - Math.floor((event.clientY - bounds.top) / rowHeight)
    if (tick < 0 || key < 0 || key > 127) return

    // Where the note goes: the chosen track, or whatever is selected, or the
    // first one there is. An empty track is a perfectly good answer — it is
    // where a second part gets written.
    const track = writeTrack >= 0 ? writeTrack : (selectedNote?.track ?? timeline.tracks[0]?.track)
    if (track === undefined) return

    void commitEdit({
      operation: 'insert',
      track,
      localTick: tick,
      key,
      // The same velocity the keys write with: one setting for new notes.
      velocity: inputVelocity,
      gateTicks: Math.max(1, Math.round(drawBeats * timeline.ticksPerBeat))
    })
  }

  /**
   * Empty-space selection: click seeks, while a drag draws a real note/time marquee.
   *
   * The rectangle itself is moved outside React so a sweep across a large score
   * does not redraw every note on every pointer event. Selection is committed
   * once, on release, with the same replace/add/subtract vocabulary used by
   * command selection everywhere else.
   */
  const beginScorePointer = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (mode !== 'roll' || !geometry || timeline?.status !== 'ready' || event.button !== 0) return
    const svg = event.currentTarget
    const bounds = svg.getBoundingClientRect()
    const point = (clientX: number, clientY: number): { x: number; y: number } => ({
      x: Math.max(0, Math.min(geometry.width, clientX - bounds.left)),
      y: Math.max(0, Math.min(geometry.rollHeight, clientY - bounds.top))
    })
    const start = point(event.clientX, event.clientY)
    const marquee = svg.querySelector<SVGRectElement>('.timeline-marquee')
    const selectionMode: SelectionMode = event.altKey
      ? 'subtract'
      : event.shiftKey || event.metaKey || event.ctrlKey
        ? 'add'
        : 'replace'
    let moved = false
    let end = start

    const onMove = (moveEvent: PointerEvent): void => {
      end = point(moveEvent.clientX, moveEvent.clientY)
      if (!moved && Math.abs(end.x - start.x) < 3 && Math.abs(end.y - start.y) < 3) return
      moved = true
      if (!marquee) return
      marquee.setAttribute('x', String(Math.min(start.x, end.x)))
      marquee.setAttribute('y', String(Math.min(start.y, end.y)))
      marquee.setAttribute('width', String(Math.abs(end.x - start.x)))
      marquee.setAttribute('height', String(Math.abs(end.y - start.y)))
    }

    const finish = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      if (marquee) {
        marquee.setAttribute('width', '0')
        marquee.setAttribute('height', '0')
      }

      if (!moved) {
        if (selectionMode === 'replace') setSelection(emptyScoreSelection())
        const tick = start.x / zoom
        setEditCursorTick(snapTick(tick, gridTicks))
        // Seeks a playing song; a stopped one only takes the cursor, and
        // Space plays from it.
        if (liveUsable && live.status === 'playing')
          void playFrom(Math.min(tick, timeline.loopTicks))
        return
      }

      const startTick = Math.round(start.x / zoom)
      const endTick = Math.round(end.x / zoom)
      const keyAt = (y: number): number =>
        Math.max(0, Math.min(127, geometry.high - Math.floor(y / rowHeight)))
      const range = {
        startTick: Math.min(startTick, endTick),
        endTick: Math.max(startTick, endTick)
      }
      const eventIds = notesInMarquee(
        timeline.notes,
        {
          startTick,
          endTick,
          lowKey: keyAt(start.y),
          highKey: keyAt(end.y)
        },
        new Set(geometry.visibleTracks.map((track) => track.track))
      )
      setSelection((current) =>
        changeNoteSelection(current, eventIds, timeline.notes, selectionMode, range)
      )
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    event.preventDefault()
  }

  /**
   * Converts elapsed seconds into a tick position, following the tempo map.
   *
   * A single average would drift on any song that changes tempo, and Lilycove
   * changes it fourteen times inside one loop.
   */
  const tickAtSecond = (timelineData: SongTimelineResult, seconds: number): number => {
    let elapsed = 0
    let tick = 0
    let cursor = 0
    let beatsPerMinute = timelineData.tempoChanges[0]?.beatsPerMinute ?? 150

    while (tick < timelineData.loopTicks) {
      while (
        cursor < timelineData.tempoChanges.length &&
        timelineData.tempoChanges[cursor].tick <= tick
      ) {
        beatsPerMinute = timelineData.tempoChanges[cursor].beatsPerMinute
        cursor += 1
      }
      const nextTick =
        cursor < timelineData.tempoChanges.length
          ? Math.min(timelineData.tempoChanges[cursor].tick, timelineData.loopTicks)
          : timelineData.loopTicks
      // Renders run at the console's 59.73 fps, a hair slower than the written tempo.
      const ticksPerSecond =
        (Math.max(1, beatsPerMinute) * timelineData.ticksPerBeat) / (60 * HARDWARE_TIME_SCALE)
      const spanSeconds = (nextTick - tick) / ticksPerSecond

      if (elapsed + spanSeconds >= seconds) return tick + (seconds - elapsed) * ticksPerSecond
      elapsed += spanSeconds
      tick = nextTick
    }
    return timelineData.loopTicks
  }

  const stop = (): void => {
    const source = sourceRef.current
    sourceRef.current = null
    if (source) {
      source.onended = null
      source.stop()
      source.disconnect()
    }
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    setPlayheadTick(null)
  }

  const seenPauseSignal = useRef(pauseSignal)
  useEffect(() => {
    if (seenPauseSignal.current === pauseSignal) return
    seenPauseSignal.current = pauseSignal
    pauseTransport()
    stop()
  }, [pauseSignal, live])

  const play = async (): Promise<void> => {
    if (!sessionId || timeline?.status !== 'ready') return
    onPlaybackStart?.()

    // Touch the audio context while the click is still in scope. Everything
    // below awaits, and by then the gesture that permits playback is gone.
    const context = requireAudioContext()
    const unlocked = unlockAudio()

    let ready = audio
    if (!ready) {
      setLoadingAudio(true)
      try {
        ready = await requireStudioApi().readSongAudio(sessionId, songId)
        setAudio(ready)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        return
      } finally {
        setLoadingAudio(false)
      }
    }
    if (ready.status !== 'ready') {
      setError(ready.reason || 'This song produced no audio')
      return
    }

    try {
      await unlocked
      const cacheKey = `${songId}:${ready.wavBase64.length}`
      if (bufferRef.current?.key !== cacheKey) {
        bufferRef.current = {
          key: cacheKey,
          buffer: await context.decodeAudioData(
            decodeDataUrl(`data:audio/wav;base64,${ready.wavBase64}`)
          )
        }
      }

      stop()
      const source = context.createBufferSource()
      source.buffer = bufferRef.current.buffer
      source.connect(context.destination)
      source.onended = () => {
        if (sourceRef.current !== source) return
        sourceRef.current = null
        setPlayheadTick(null)
      }
      sourceRef.current = source

      const startedAt = context.currentTime
      source.start()

      const follow = (): void => {
        if (sourceRef.current !== source) return
        setPlayheadTick(tickAtSecond(timeline, context.currentTime - startedAt))
        frameRef.current = requestAnimationFrame(follow)
      }
      frameRef.current = requestAnimationFrame(follow)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  /**
   * Gives one part the floor.
   *
   * Unhides it on the way in, because a focused part that was hidden shows an
   * empty roll — which reads as the feature being broken rather than as the
   * part being switched off.
   */
  const focusPart = (track: number): void => {
    setFocusedTrack(track)
    setWriteTrack(track)
    setMode('roll')
    if (timeline?.status === 'ready') {
      setSelection((current) => selectionForTrack(current, timeline.notes, track))
    }
    setHidden((current) => {
      if (!current.has(track)) return current
      const next = new Set(current)
      next.delete(track)
      return next
    })
  }

  const leavePartFocus = (): void => {
    setFocusedTrack(null)
    setWriteTrack(-1)
  }

  const toggleSolo = (track: number): void => {
    setSoloed((current) => {
      const next = new Set(current)
      if (next.has(track)) next.delete(track)
      else next.add(track)
      live.setSoloedTracks([...next])
      return next
    })
  }

  const toggleTrack = (track: number): void => {
    setMuted((current) => {
      const next = new Set(current)
      if (next.has(track)) next.delete(track)
      else next.add(track)
      live.setMutedTracks([...next])
      return next
    })
  }

  const cursorTick = liveUsable ? null : playheadTick

  /**
   * Moves the playhead without re-rendering the score.
   *
   * A playhead that travels through React redraws every note sixty times a
   * second, which is why the roll felt like treacle while listening. The line
   * is moved by writing its coordinates directly, and the score is left alone.
   *
   * The position is the one being heard, from the device's output timestamp,
   * because the synthesiser has already rendered audio the speakers have not
   * reached yet — without that the line runs ahead of the music. It is worked
   * out afresh every animation frame: drawn from the worklet's thirty reports
   * a second it moved in steps, and the whole roll stuttered with it while
   * following.
   */
  useEffect(() => {
    const root = scoreRootRef.current
    if (!liveUsable || timeline?.status !== 'ready' || !root) return
    let frame = 0
    // Live collections: they follow React replacing the elements, without a
    // query over the whole document every frame.
    const lines = root.getElementsByClassName('timeline-playhead')
    const scrolls = root.getElementsByClassName('timeline-scroll')

    const draw = (): void => {
      frame = requestAnimationFrame(draw)
      const tick = live.heardPosition().tick * zoom
      const x = String(tick)
      // Everything is read before anything is written, so a frame never
      // forces the browser to lay the score out again in the middle of it.
      const following = followPlayhead && !followSuspended && live.status === 'playing'
      const scroll = following ? (scrolls[0] as HTMLElement | undefined) : undefined
      const from = scroll?.scrollLeft ?? 0
      const to = scroll ? followedScroll(followMode, tick, from, scroll.clientWidth) : from
      // Compared with the element, not a cache: React rewrites the line when
      // the edit cursor moves, and a stopped transport should still win.
      for (const line of lines) {
        if (line.getAttribute('x1') === x) continue
        line.setAttribute('x1', x)
        line.setAttribute('x2', x)
      }
      if (scroll && Math.abs(to - from) > 1) scroll.scrollLeft = to
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [
    liveUsable,
    timeline,
    zoom,
    live.heardPosition,
    live.status,
    followPlayhead,
    followSuspended,
    followMode
  ])

  // The part the Part tab shows: the focused part, else the one being written.
  const panelPart = focusedPart ?? inputPart
  const panelVoice = palette?.voices.find((voice) => voice.voice === panelPart?.voice) ?? null
  const soundingLabel = useMemo(
    () => (timeline?.status === 'ready' ? soundingLabeler(timeline, palette) : () => ''),
    [timeline, palette]
  )
  // Worked out once, for the tab's count and the tab itself.
  const checkResult = useMemo(
    () =>
      timeline?.status === 'ready' ? compositionChecks(timeline.notes, timeline.loopTicks) : null,
    [timeline]
  )
  const hasDrums = inputDrums.length > 0 && inputTrack !== null
  const shownTab: StudioPanelTab = panelTab === 'drums' && !hasDrums ? 'selection' : panelTab
  const studioTabs: readonly { id: StudioPanelTab; label: string; count?: number }[] = [
    { id: 'selection', label: 'Selection', count: selectionSummary.count || undefined },
    {
      id: 'part',
      label: inputTrack === null ? 'Part' : `Part ${(focusedTrack ?? inputTrack) + 1}`
    },
    { id: 'mixer', label: 'Mixer' },
    { id: 'keyboard', label: 'Keyboard' },
    ...(hasDrums ? [{ id: 'drums' as const, label: 'Drums' }] : []),
    { id: 'arrange', label: 'Arrange' },
    {
      id: 'checks',
      label: 'Checks',
      count: (checkResult?.findings.length ?? 0) + clashes.length || undefined
    }
  ]

  // The studio's menus are <details>: one click outside, or Escape, closes
  // whichever is open.
  useEffect(() => {
    const root = scoreRootRef.current
    if (!root) return
    const close = (except: EventTarget | null): void => {
      for (const menu of root.querySelectorAll<HTMLDetailsElement>(
        'details.timeline-popover[open]'
      )) {
        if (!(except instanceof Node && menu.contains(except))) menu.open = false
      }
    }
    const pointer = (event: PointerEvent): void => close(event.target)
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close(null)
    }
    document.addEventListener('pointerdown', pointer, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [])

  if (!sessionId) return <></>

  return (
    <section
      ref={scoreRootRef}
      aria-label="Song score editor"
      className={`song-timeline${timeline?.status === 'ready' ? ' song-timeline--ready' : ''}${studioOpen ? ' song-timeline--studio' : ''}${panelOpen ? ' song-timeline--panel-open' : ''}`}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      // Focused on any interaction, because the editing keys are handled here
      // and a panel nobody focused never receives one.
      onPointerDown={(event) => {
        const target = event.target as Element
        if (!target.closest('button, input, select, textarea, summary, a, [contenteditable]'))
          event.currentTarget.focus({ preventScroll: true })
      }}
      // One tab stop for the score canvas itself; controls inside remain
      // independently reachable. Keyboard editing should not require a mouse.
      tabIndex={0}
    >
      <ShortcutSheet ref={shortcutSheetRef} />
      {!timeline ? (
        <div className="timeline-open-score">
          <button type="button" onClick={() => void load()} disabled={loading}>
            {loading ? 'Loading…' : 'Open score'}
          </button>
          <button
            type="button"
            disabled={Boolean(readOnlyReason)}
            title={readOnlyReason}
            onClick={() => setStudioOpen(!studioOpen)}
          >
            {studioOpen ? 'Close studio' : 'Open studio'}
          </button>
        </div>
      ) : null}
      {timeline?.status === 'unavailable' ? <p className="map-note">{timeline.reason}</p> : null}
      {error ? <p className="map-note map-note--error">{error}</p> : null}

      {timeline?.status === 'ready' ? (
        <>
          {/* 1 · The song: transport, tempo and metre, and the draft. */}
          <header className="timeline-control-bar" aria-label="Playback and song">
            <div className="timeline-control-group" aria-label="Transport">
              <button
                className="ghost-button timeline-play"
                title="Play or pause (Space)"
                disabled={loadingAudio || live.status === 'loading'}
                onClick={() => {
                  if (liveUsable) {
                    if (live.status === 'playing' || live.status === 'counting') {
                      setEditCursorTick(Math.round(live.positionRef.current))
                      pauseTransport()
                      void refreshDeferredPlayback()
                    } else {
                      onPlaybackStart?.()
                      void refreshDeferredPlayback().then(() => startTransport())
                    }
                    return
                  }
                  if (playheadTick === null) void play()
                  else stop()
                }}
                type="button"
              >
                {live.status === 'loading'
                  ? 'Loading…'
                  : loadingAudio
                    ? 'Rendering…'
                    : liveUsable
                      ? // Live playback keeps its position, so this is a pause and
                        // saying "stop" would promise something it does not do.
                        live.status === 'counting'
                        ? 'Cancel count-in'
                        : live.status === 'playing'
                          ? '⏸ Pause'
                          : '▶ Play'
                      : playheadTick !== null
                        ? '◼ Stop'
                        : '▶ Play'}
              </button>
              <button
                type="button"
                title="Stop and return to the beginning"
                onClick={() => {
                  releaseAllComputerNotes()
                  pauseTransport()
                  stop()
                  live.seek(0)
                  setEditCursorTick(0)
                  void refreshDeferredPlayback()
                }}
              >
                ■ Stop
              </button>
              {busy ? <span className="timeline-busy" title="Applying an edit" /> : null}
              <button
                className="ghost-button"
                onClick={() => stepBar(-1)}
                aria-label="Back a bar"
                title="Back a bar (,). Moves the cursor; seeks while playing"
                type="button"
              >
                ⏮
              </button>
              {goToOpen ? (
                <label className="interpolation-toggle">
                  <span>Go to bar</span>
                  {/* Typing a bar number is how anyone who reads music says where
                                  they want to be. */}
                  <input
                    autoFocus
                    onBlur={() => setGoToOpen(false)}
                    className="timeline-bar-input"
                    min={1}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setGoToOpen(false)
                      if (event.key !== 'Enter') return
                      const bar = Number((event.target as HTMLInputElement).value)
                      if (!Number.isFinite(bar) || bar < 1) return
                      const perBar = timeline.ticksPerBeat * Math.max(1, beatsPerBar)
                      moveEditCursorTo(Math.min((bar - 1) * perBar, timeline.loopTicks))
                      setGoToOpen(false)
                      event.preventDefault()
                    }}
                    placeholder="1"
                    type="number"
                  />
                </label>
              ) : (
                <button
                  className="timeline-position-button"
                  onClick={() => setGoToOpen(true)}
                  title="Go to a bar: click and type its number"
                  type="button"
                >
                  <TransportPosition
                    beatsPerBar={beatsPerBar}
                    editCursorTick={editCursorTick}
                    fallbackTick={cursorTick}
                    playing={live.status === 'playing'}
                    position={live.position}
                    ticksPerBeat={timeline.ticksPerBeat}
                  />
                </button>
              )}
              <button
                className="ghost-button"
                onClick={() => stepBar(1)}
                aria-label="On a bar"
                title="On a bar (.). Moves the cursor; seeks while playing"
                type="button"
              >
                ⏭
              </button>
              <label
                className="interpolation-toggle"
                title="Playback speed: slow a passage down to study it"
              >
                <span>{speed.toFixed(2)}×</span>
                <input
                  max="2"
                  min="0.25"
                  onChange={(event) => {
                    const next = Number(event.target.value)
                    setSpeed(next)
                    live.setSpeed(next)
                  }}
                  step="0.05"
                  type="range"
                  value={speed}
                />
              </label>
            </div>
            <div className="timeline-control-group" aria-label="Song">
              <label className="interpolation-toggle timeline-tempo-readout">
                <span>BPM</span>
                <input
                  aria-label="Song tempo"
                  className="timeline-mix-input"
                  defaultValue={timeline.tempoChanges[0]?.beatsPerMinute ?? 120}
                  key={`tempo-${timeline.tempoChanges[0]?.beatsPerMinute ?? 120}`}
                  max={400}
                  min={20}
                  onBlur={(event) => {
                    const value = Number(event.target.value)
                    const current = timeline.tempoChanges[0]?.beatsPerMinute ?? 120
                    if (!Number.isFinite(value) || value === current) return
                    void commitEdit({ operation: 'tempo', value })
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                  title="Change the score's initial MP2K tempo"
                  type="number"
                />
              </label>
              <label className="interpolation-toggle">
                <span>Metre</span>
                {/* The format records no time signature, so this is a choice
                rather than something that can be read off the track. */}
                <select
                  onChange={(event) => setBeatsPerBar(Number(event.target.value))}
                  value={beatsPerBar}
                >
                  {[2, 3, 4, 5, 6, 7].map((beats) => (
                    <option key={beats} value={beats}>
                      {beats}/4
                    </option>
                  ))}
                </select>
              </label>
              <label className="interpolation-toggle">
                <input
                  checked={looping}
                  onChange={(event) => {
                    setLooping(event.target.checked)
                    live.setLoop(event.target.checked)
                  }}
                  type="checkbox"
                />
                <span>Repeat</span>
              </label>
              <label className="interpolation-toggle">
                <input
                  type="checkbox"
                  checked={metronome}
                  disabled={!liveUsable}
                  onChange={(event) => {
                    setMetronome(event.target.checked)
                    live.setMetronome(event.target.checked, beatsPerBar)
                  }}
                />
                <span>Metronome</span>
              </label>
              <label
                className="interpolation-toggle"
                title="Counts in before a Record take, even with the metronome off. Arm Record to choose it."
              >
                <span>Count-in</span>
                <select
                  value={countInBars}
                  disabled={!liveUsable || keyboardInputMode !== 'record'}
                  onChange={(event) => setCountInBars(Number(event.target.value))}
                >
                  <option value={0}>None</option>
                  <option value={1}>1 bar</option>
                  <option value={2}>2 bars</option>
                </select>
              </label>
            </div>
            <div className="timeline-control-group timeline-control-group--end" aria-label="Draft">
              <details className="timeline-popover timeline-draft">
                <summary className={plan?.hasChanges ? 'has-changes' : undefined}>
                  {readOnlyReason
                    ? 'Last build'
                    : sourceDraft
                      ? plan?.hasChanges
                        ? 'Unsaved MIDI draft'
                        : 'MIDI source'
                      : plan?.hasChanges
                        ? plan.editedBlocks > 0
                          ? `${plan.editedBlocks} block${plan.editedBlocks === 1 ? '' : 's'} changed`
                          : 'Song settings changed'
                        : 'No changes'}
                </summary>
                <div className="timeline-popover-body timeline-edit-plan">
                  {sourceDraft ? (
                    <>
                      <span>
                        {plan?.hasChanges
                          ? 'Unsaved MIDI draft · recovery saved in Studio'
                          : plan?.status === 'ready' && plan.reason
                            ? plan.reason
                            : 'MIDI source · no changes'}
                      </span>
                      {plan?.hasChanges ? (
                        <button
                          className="timeline-save"
                          disabled={busy}
                          onClick={() => void saveSource()}
                          title="Write this draft into the project's .mid; Build to hear it in the game"
                          type="button"
                        >
                          Save to project
                        </button>
                      ) : null}
                    </>
                  ) : plan?.hasChanges ? (
                    <>
                      <strong>
                        {plan.editedBlocks > 0
                          ? `${plan.editedBlocks} block${plan.editedBlocks === 1 ? '' : 's'} changed${plan.headerChanged ? ' + song settings' : ''}`
                          : 'Song settings changed'}
                      </strong>
                      <span className="song-player-detail">
                        {plan.relocations === 0
                          ? 'fits in place · nothing to reserve'
                          : `${plan.relocations} needs moving · ${plan.bytesToReserve} B to reserve · ${plan.pointersToRewrite} pointers`}
                      </span>
                      {writePreview ? (
                        <>
                          <strong>{writePreview.changedByteCount} B verified</strong>
                          <button
                            disabled={busy || !writePreview.canApply}
                            onClick={() => void applyWrite()}
                            title={
                              writePreview.blockedReason ?? 'Apply these bytes to the open ROM'
                            }
                            type="button"
                          >
                            Apply to ROM
                          </button>
                        </>
                      ) : (
                        <button disabled={busy} onClick={() => void prepareWrite()} type="button">
                          Prepare write
                        </button>
                      )}
                      <button
                        onClick={() => void commitEdit({ operation: 'revert' })}
                        type="button"
                      >
                        Revert
                      </button>
                    </>
                  ) : (
                    <span className="song-player-detail">
                      No changes · nothing is written to the ROM
                    </span>
                  )}
                </div>
              </details>
              <details className="timeline-popover timeline-edit-options">
                <summary aria-label="More: reload and export" title="Reload and export">
                  ⋯
                </summary>
                <div className="timeline-popover-body timeline-edit-options-body">
                  <button
                    className="ghost-button"
                    disabled={loading}
                    onClick={() => void load()}
                    type="button"
                  >
                    {loading ? 'Reading…' : 'Reload score'}
                  </button>
                  <button
                    onClick={() => void exportMidi()}
                    title={
                      sourceDraft
                        ? 'Write the MIDI draft out to a file of your choosing, unsaved edits included; the project is not changed'
                        : 'Write this song out as a MIDI file, pending edits included'
                    }
                    type="button"
                  >
                    Export MIDI
                  </button>
                  <span className="song-player-detail">
                    {timeline.notes.length} notes ·{' '}
                    {Math.round(timeline.loopTicks / timeline.ticksPerBeat)} beats ·{' '}
                    {timeline.loopSeconds.toFixed(1)}s ·{' '}
                    {live.maxDirectSoundVoices !== null
                      ? `${live.maxDirectSoundVoices}-voice ROM ceiling · `
                      : ''}
                    {timeline.loops
                      ? timeline.loopLandingTick && timeline.loopLandingTick > 0
                        ? `score intro → loop at beat ${Math.round(timeline.loopLandingTick / timeline.ticksPerBeat) + 1}`
                        : 'score loops'
                      : 'one-shot score'}
                  </span>
                  <p className="song-player-detail timeline-edit-options-note">
                    Bars are {beatsPerBar} beats — MP2K stores no time signature. Amber dashes in
                    the score are tempo changes
                    {timeline.tempoChanges.length > 1 ? ` (${timeline.tempoChanges.length})` : ''}.
                    Click a part to write into it; ✎ focuses on it.
                  </p>
                </div>
              </details>
              <button
                type="button"
                disabled={Boolean(readOnlyReason)}
                title={readOnlyReason}
                onClick={() => setStudioOpen(!studioOpen)}
              >
                {studioOpen ? 'Close studio' : 'Open studio'}
              </button>
            </div>
          </header>

          <div
            className={`timeline-studio-main${partsCollapsed ? ' timeline-studio-main--parts-collapsed' : ''}`}
            ref={studioMainRef}
            style={{ '--parts-width': `${partsWidth}px` } as React.CSSProperties}
          >
            {/* 2 · Parts: which part is active, and how each one sounds. */}
            <aside className="timeline-parts" aria-label="Parts">
              <div className="timeline-parts-head">
                <button
                  aria-label={partsCollapsed ? 'Expand the parts list' : 'Collapse the parts list'}
                  className="timeline-parts-collapse"
                  onClick={() => setPartsCollapsed(!partsCollapsed)}
                  title={
                    partsCollapsed
                      ? 'Show each part’s name, sound and controls'
                      : 'Narrow the list to colours, mute and solo, and give the score the width'
                  }
                  type="button"
                >
                  {partsCollapsed ? '›' : '‹'}
                </button>
                <strong>Parts</strong>
                <span className="timeline-modes" role="group" aria-label="Parts on the score">
                  <button
                    aria-pressed={focusedTrack === null}
                    className={
                      focusedTrack === null ? 'timeline-mode timeline-mode--on' : 'timeline-mode'
                    }
                    onClick={leavePartFocus}
                    title="Every part on the score"
                    type="button"
                  >
                    All
                  </button>
                  <button
                    aria-pressed={focusedTrack !== null}
                    className={
                      focusedTrack !== null ? 'timeline-mode timeline-mode--on' : 'timeline-mode'
                    }
                    disabled={inputTrack === null}
                    onClick={() => {
                      if (inputTrack !== null) focusPart(inputTrack)
                    }}
                    title="Only the active part on the score, ready to edit"
                    type="button"
                  >
                    Active
                  </button>
                </span>
              </div>
              {focusedTrack !== null ? (
                <label
                  className="timeline-parts-option"
                  title="Show the arrangement behind this part as non-interactive ghost notes"
                >
                  <input
                    checked={showFocusedTrackContext}
                    onChange={(event) => setShowFocusedTrackContext(event.target.checked)}
                    type="checkbox"
                  />
                  <span>Other parts, faintly</span>
                </label>
              ) : null}
              <div className="timeline-part-list">
                <button
                  aria-pressed={writeTrack < 0}
                  className={`timeline-part-follow${writeTrack < 0 && focusedTrack === null ? ' is-on' : ''}`}
                  disabled={focusedTrack !== null}
                  onClick={() => {
                    releaseAllComputerNotes()
                    setWriteTrack(-1)
                  }}
                  title="New notes go to the selected note's part, or the first part"
                  type="button"
                >
                  Follow selection
                </button>
                {timeline.tracks.map((track) => {
                  const silenced =
                    soloed.size > 0 ? !soloed.has(track.track) : muted.has(track.track)
                  return (
                    <div
                      className={`timeline-chip timeline-part${silenced ? ' timeline-chip--off' : ''}${inputTrack === track.track ? ' timeline-chip--active' : ''}`}
                      key={track.track}
                    >
                      <button
                        className="timeline-chip-main"
                        onClick={() => {
                          releaseAllComputerNotes()
                          setWriteTrack(track.track)
                          if (focusedTrack !== null) focusPart(track.track)
                        }}
                        aria-pressed={inputTrack === track.track}
                        title="Make this the active part: the keys and Draw write into it"
                        type="button"
                      >
                        <span
                          className="timeline-swatch"
                          style={{
                            backgroundColor: TRACK_COLORS[track.track % TRACK_COLORS.length]
                          }}
                        />
                        <span className="timeline-part-name">
                          {track.track + 1} ·{' '}
                          {palette?.voices
                            .find((v) => v.voice === track.voice)
                            ?.label.replace(/^\d+\s*·\s*/u, '')
                            .split(' · ')[0] ?? track.kind}
                        </span>
                        <PartSounding
                          audition={audition.activeVoices}
                          idle={`${track.noteCount} notes`}
                          label={soundingLabel}
                          playback={live.activeVoices}
                          track={track.track}
                        />
                      </button>
                      <LiveTrackMeter
                        color={TRACK_COLORS[track.track % TRACK_COLORS.length]}
                        levels={live.meters}
                        track={track.track}
                      />
                      <span className="timeline-part-buttons">
                        <button
                          type="button"
                          className={
                            muted.has(track.track)
                              ? 'timeline-solo timeline-solo--on'
                              : 'timeline-solo'
                          }
                          aria-label={`Mute part ${track.track + 1}`}
                          aria-pressed={muted.has(track.track)}
                          title="Mute this part (notes remain visible)"
                          onClick={() => toggleTrack(track.track)}
                        >
                          M
                        </button>
                        <button
                          className={
                            soloed.has(track.track)
                              ? 'timeline-solo timeline-solo--on'
                              : 'timeline-solo'
                          }
                          aria-label={`Solo part ${track.track + 1}`}
                          aria-pressed={soloed.has(track.track)}
                          onClick={() => toggleSolo(track.track)}
                          title="Solo this part"
                          type="button"
                        >
                          S
                        </button>
                        <button
                          type="button"
                          className="timeline-solo timeline-visibility"
                          aria-label={`Hide part ${track.track + 1}`}
                          aria-pressed={hidden.has(track.track)}
                          title={
                            hidden.has(track.track)
                              ? 'Show this part’s notes'
                              : 'Hide this part’s notes without muting it'
                          }
                          onClick={() =>
                            setHidden((current) => {
                              const next = new Set(current)
                              if (next.has(track.track)) next.delete(track.track)
                              else next.add(track.track)
                              return next
                            })
                          }
                        >
                          {hidden.has(track.track) ? '◌' : '●'}
                        </button>
                      </span>
                    </div>
                  )
                })}
              </div>
              <button
                className="timeline-add-part"
                disabled={timeline.tracks.length >= timeline.trackCapacity}
                onClick={addTrack}
                title={
                  timeline.tracks.length >= timeline.trackCapacity
                    ? timeline.trackCapacity >= 10
                      ? 'The MP2K player supports at most ten parts'
                      : 'This ROM song has no reserved header slot; import it as an editable draft to add parts'
                    : 'Add an empty part as one undoable score edit'
                }
                type="button"
              >
                + Add part
              </button>
              {/* Lights the notes and keys that are sounding; it draws nothing itself. */}
              <SoundingNotes
                playback={live.activeVoices}
                audition={audition.activeVoices}
                timeline={timeline}
                inputTrack={inputTrack}
              />
            </aside>
            {partsCollapsed ? null : (
              <div
                aria-label="Parts list width"
                aria-orientation="vertical"
                aria-valuemax={PARTS_WIDTH_RANGE[1]}
                aria-valuemin={PARTS_WIDTH_RANGE[0]}
                aria-valuenow={partsWidth}
                className="timeline-parts-resize"
                onDoubleClick={() => setPartsWidth(STUDIO_LAYOUT_DEFAULTS.partsWidth)}
                onKeyDown={(event) => {
                  const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0
                  if (!step) return
                  event.preventDefault()
                  event.stopPropagation()
                  setPartsWidth(
                    Math.max(
                      PARTS_WIDTH_RANGE[0],
                      Math.min(PARTS_WIDTH_RANGE[1], partsWidth + step)
                    )
                  )
                }}
                onPointerDown={(event) =>
                  dragSize(
                    event,
                    partsWidth,
                    1,
                    'x',
                    PARTS_WIDTH_RANGE,
                    (width) =>
                      studioMainRef.current?.style.setProperty('--parts-width', `${width}px`),
                    setPartsWidth
                  )
                }
                role="separator"
                tabIndex={0}
                title="Drag to widen or narrow the parts list · double-click to reset"
              />
            )}

            <div className="timeline-work">
              {/* 3 · How new notes are made, and how the score is viewed. */}
              <div className="timeline-tool-bar" aria-label="Writing">
                <div
                  className="timeline-tool-group"
                  aria-label="Note editing"
                  style={readOnlyReason ? { display: 'none' } : undefined}
                  inert={Boolean(readOnlyReason)}
                >
                  <div className="timeline-modes">
                    {(
                      [
                        { id: 'select', label: 'Select', hint: 'Move and resize notes (V)' },
                        { id: 'draw', label: 'Draw', hint: 'Write notes (B)' },
                        {
                          id: 'erase',
                          label: 'Erase',
                          hint: 'Remove notes (E with keyboard input off)'
                        }
                      ] as const
                    ).map((choice) => (
                      <button
                        className={
                          tool === choice.id ? 'timeline-mode timeline-mode--on' : 'timeline-mode'
                        }
                        key={choice.id}
                        aria-pressed={tool === choice.id}
                        onClick={() => setTool(choice.id)}
                        title={choice.hint}
                        type="button"
                      >
                        {choice.label}
                      </button>
                    ))}
                  </div>
                  <label className="interpolation-toggle" title="Length of new notes">
                    <span>Length</span>
                    <select
                      onChange={(event) => setDrawBeats(Number(event.target.value))}
                      value={drawBeats}
                    >
                      {LENGTH_CHOICES.map((choice) => (
                        <option key={choice.label} value={choice.beats}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="interpolation-toggle" title="Snap grid">
                    <span>Snap</span>
                    <select
                      onChange={(event) => setGridTicks(Number(event.target.value))}
                      value={gridTicks}
                    >
                      {GRID_CHOICES.map((choice) => (
                        <option key={choice.label} value={choice.ticks}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label
                    className="interpolation-toggle"
                    title="Velocity of new notes, drawn or played on the computer keys. A MIDI keyboard sends its own."
                  >
                    <span>Velocity</span>
                    <input
                      aria-label="New note velocity"
                      className="timeline-mix-input"
                      max={127}
                      min={1}
                      onChange={(event) =>
                        setInputVelocity(
                          Math.max(1, Math.min(127, Number(event.target.value) || 1))
                        )
                      }
                      type="number"
                      value={inputVelocity}
                    />
                  </label>
                </div>
                <div
                  className={`timeline-keys-input timeline-keys-input--${keyboardInputMode}`}
                  aria-label="Computer keyboard input"
                >
                  <span className="timeline-keys-label">Keys</span>
                  <div
                    aria-label="Keyboard input mode"
                    className="timeline-input-modes"
                    role="group"
                  >
                    {(
                      [
                        { id: 'off', label: 'Off', hint: 'Disable musical computer keys' },
                        {
                          id: 'audition',
                          label: 'Listen',
                          hint: 'Hear the target part without changing the score'
                        },
                        {
                          id: 'step',
                          label: 'Step',
                          hint: 'Add a chord at the cursor; release to advance'
                        },
                        {
                          id: 'record',
                          label: 'Record',
                          hint: 'Arm this part, then press Play. Undo removes the whole take.'
                        }
                      ] as const
                    ).map((choice) => (
                      <button
                        aria-pressed={keyboardInputMode === choice.id}
                        className={keyboardInputMode === choice.id ? 'is-active' : ''}
                        key={choice.id}
                        onClick={() => {
                          releaseAllComputerNotes()
                          recordingTakeRef.current = null
                          if (choice.id !== 'off') {
                            // Mode selection is a trusted gesture: use it to
                            // unlock and warm the voice before the first note.
                            void unlockAudio()
                            void prepareAudition()
                          }
                          setKeyboardInputMode(choice.id)
                          if (choice.id === 'step' || choice.id === 'record') setTool('draw')
                          if (choice.id === 'off') void flushRapidInsertions()
                        }}
                        title={choice.hint}
                        type="button"
                      >
                        {choice.label}
                      </button>
                    ))}
                  </div>
                  {keyboardInputMode !== 'off' && !usingDrumPads ? (
                    <span className="timeline-keys-range">
                      <button
                        aria-label="Octave down"
                        disabled={keyboardBase === 0}
                        onClick={() => {
                          setKeyboardBase(boundKeyboardBase(keyboardBase - 12, keyboardLayout))
                          focusComputerPlaying()
                        }}
                        title="Octave down ([)"
                        type="button"
                      >
                        −
                      </button>
                      <output aria-label="Keyboard playing range">
                        {noteName(keyboardBase)}–
                        {noteName(keyboardBase + keyboardSpan(keyboardLayout))}
                      </output>
                      <button
                        aria-label="Octave up"
                        disabled={keyboardBase === 127 - keyboardSpan(keyboardLayout)}
                        onClick={() => {
                          setKeyboardBase(boundKeyboardBase(keyboardBase + 12, keyboardLayout))
                          focusComputerPlaying()
                        }}
                        title="Octave up (])"
                        type="button"
                      >
                        +
                      </button>
                    </span>
                  ) : null}
                  {keyboardInputMode !== 'off' ? (
                    <div className="timeline-keys-status timeline-input-statusbar">
                      {keyboardInputMode === 'record' ? (
                        <span className="timeline-session-state is-recording" role="status">
                          {live.status === 'counting'
                            ? '● Count-in…'
                            : live.status === 'playing'
                              ? '● Recording'
                              : '● Armed · press Play'}
                        </span>
                      ) : null}
                      <span className="timeline-input-destination">
                        {keyboardInputMode === 'record' && live.status === 'playing' ? (
                          <>
                            Writing <strong>at playback · hold sets length</strong>
                          </>
                        ) : (
                          <>
                            {keyboardInputMode === 'step' ? 'Next chord' : 'Cursor'}
                            <strong>
                              {nextInputPosition
                                ? ` ${nextInputPosition.bar}.${nextInputPosition.beat}${
                                    nextInputBeatOffset > 0 ? ` +${nextInputBeatOffset}t` : ''
                                  }`
                                : ' —'}
                            </strong>
                          </>
                        )}
                      </span>
                      <span
                        className={`timeline-input-state timeline-input-state--${inputStatusTone}`}
                        title={audition.error || undefined}
                      >
                        <span aria-hidden="true" />
                        {inputStatusText}
                      </span>
                      {midiInputs.length > 0 ? (
                        <span
                          className="timeline-input-midi"
                          title="These MIDI inputs play the input part at the velocity each key is struck. The sustain pedal holds notes, and lengthens what Step and Record write."
                        >
                          MIDI · {midiInputs.join(', ')}
                        </span>
                      ) : null}
                      {heldKeyBudget !== null ? (
                        <PerformanceInputState input={performanceInput}>
                          {({ heldSourceIds }) =>
                            heldSourceIds.length > heldKeyBudget ? (
                              <span
                                className="timeline-input-pending"
                                title="Every held key is sounding here. In the game, notes beyond the cartridge's sampled-voice budget would cut each other off."
                              >
                                {`${heldSourceIds.length} held · the game sounds ${heldKeyBudget} at once`}
                              </span>
                            ) : null
                          }
                        </PerformanceInputState>
                      ) : null}
                      {cgbInput ? (
                        // A chord on a square, wave or noise part is not a bug in
                        // the keyboard: the channel is one oscillator.
                        <PerformanceInputState input={performanceInput}>
                          {({ heldSourceIds }) =>
                            heldSourceIds.length > 1 ? (
                              <span
                                className="timeline-input-pending"
                                title="This part plays on a hardware channel that is one oscillator. A chord written here plays its last note only, in the game as here; spread a chord across parts, or use a sampled instrument."
                              >
                                {`${heldSourceIds.length} held · this channel sounds one note at a time`}
                              </span>
                            ) : null
                          }
                        </PerformanceInputState>
                      ) : null}
                      <SourceState source={pendingNotes}>
                        {(queued) => {
                          const count = queued.length + optimisticInputNotes
                          return count > 0 ? (
                            <span className="timeline-input-pending">
                              {count} pending {count === 1 ? 'note' : 'notes'}
                            </span>
                          ) : null
                        }}
                      </SourceState>
                      {playbackBundleDirty ? (
                        <span className="timeline-input-playback-pending">
                          {looping
                            ? 'Recorded notes join the next loop'
                            : 'Recorded notes ready for replay'}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {followSuspended && (
                  <button
                    type="button"
                    onClick={() => {
                      setFollowSuspended(false)
                      setFollowPlayhead(true)
                      const scroll = scrollElement()
                      if (scroll)
                        scroll.scrollLeft = Math.max(
                          0,
                          live.positionRef.current * zoom - scroll.clientWidth * 0.3
                        )
                    }}
                  >
                    Return to playhead
                  </button>
                )}
                <details className="timeline-popover timeline-view-menu">
                  <summary>View</summary>
                  <div className="timeline-popover-body">
                    <div className="timeline-modes">
                      <button
                        className={
                          mode === 'roll' ? 'timeline-mode timeline-mode--on' : 'timeline-mode'
                        }
                        onClick={() => setMode('roll')}
                        aria-pressed={mode === 'roll'}
                        type="button"
                      >
                        Piano roll
                      </button>
                      <button
                        className={
                          mode === 'tracks' ? 'timeline-mode timeline-mode--on' : 'timeline-mode'
                        }
                        onClick={() => setMode('tracks')}
                        aria-pressed={mode === 'tracks'}
                        type="button"
                      >
                        Part lanes
                      </button>
                    </div>
                    <button
                      type="button"
                      aria-pressed={velocityOpen}
                      onClick={() => {
                        setVelocityOpen(!velocityOpen)
                      }}
                    >
                      Velocity lane
                    </button>
                    <label className="interpolation-toggle">
                      <span>Automation</span>
                      <select
                        aria-label="Automation lane"
                        title="Edit automation for the input part; other parts remain visible as faint curves"
                        onChange={(event) => {
                          const kind = event.target.value
                          setAutomationKind(
                            kind === 'volume' ||
                              kind === 'pan' ||
                              kind === 'modulation' ||
                              kind === 'bend'
                              ? kind
                              : null
                          )
                          setSelectedControl(null)
                        }}
                        value={automationKind ?? ''}
                      >
                        <option value="">Existing lanes</option>
                        {AUTOMATION_KINDS.map((kind) => (
                          <option key={kind} value={kind}>
                            Draw {kind}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Follow{' '}
                      <select
                        aria-label="Playback follow mode"
                        value={followPlayhead ? followMode : 'off'}
                        onChange={(e) => {
                          setFollowPlayhead(e.target.value !== 'off')
                          if (e.target.value !== 'off')
                            setFollowMode(e.target.value as 'page' | 'continuous')
                          setFollowSuspended(false)
                        }}
                      >
                        <option value="off">Off</option>
                        <option value="page">Page</option>
                        <option value="continuous">Continuous</option>
                      </select>
                    </label>
                    <button
                      className="ghost-button"
                      onClick={fitScore}
                      title="Fit the whole score (F with keyboard input off)"
                      type="button"
                    >
                      Fit song
                    </button>
                    <button
                      className="ghost-button"
                      disabled={selectionSummary.count === 0}
                      onClick={zoomToSelection}
                      title="Fit selected notes (F with keyboard input off)"
                      type="button"
                    >
                      Fit selection
                    </button>
                    <label
                      className="interpolation-toggle"
                      title="Both channels as one, as the game sounds until a player picks Stereo in its options"
                    >
                      <input
                        checked={outputMono}
                        onChange={(event) => setOutputMono(event.target.checked)}
                        type="checkbox"
                      />
                      <span>Mono (the game&rsquo;s default)</span>
                    </label>
                    <label
                      className="interpolation-toggle"
                      title="Mix samples at the console's 13 kHz and hold them, with the grit that adds above 6 kHz"
                    >
                      <input
                        checked={outputHardware}
                        onChange={(event) => setOutputHardware(event.target.checked)}
                        type="checkbox"
                      />
                      <span>Hardware sound</span>
                    </label>
                    <button
                      className="ghost-button"
                      onClick={() => shortcutSheetRef.current?.showModal()}
                      title="Every keyboard shortcut (?)"
                      type="button"
                    >
                      Keyboard shortcuts
                    </button>
                    <button
                      className="ghost-button"
                      onClick={() => {
                        setPanelHeights(STUDIO_LAYOUT_DEFAULTS.panelHeights)
                        setPartsWidth(STUDIO_LAYOUT_DEFAULTS.partsWidth)
                        setPartsCollapsed(STUDIO_LAYOUT_DEFAULTS.partsCollapsed)
                        setVelocityHeight(STUDIO_LAYOUT_DEFAULTS.velocityHeight)
                        setAutomationHeight(STUDIO_LAYOUT_DEFAULTS.automationHeight)
                      }}
                      title="Put the panel, parts list and lanes back to their default sizes"
                      type="button"
                    >
                      Reset layout
                    </button>
                    <label className="interpolation-toggle">
                      <span>Rows</span>
                      <input
                        max="2.2"
                        min="0.6"
                        onChange={(event) => setRowZoom(Number(event.target.value))}
                        step="0.2"
                        type="range"
                        value={rowZoom}
                      />
                    </label>
                    <label className="interpolation-toggle">
                      <span>Zoom</span>
                      <input
                        max="1.5"
                        min="0.1"
                        onChange={(event) => setZoom(Number(event.target.value))}
                        step="0.05"
                        type="range"
                        value={zoom}
                      />
                    </label>
                  </div>
                </details>
              </div>

              {/* 4 and 5 · What is selected, then the score itself. */}
              <div className="timeline-body">
                {geometry ? (
                  <>
                    <div className="timeline-edit-bar">
                      {/* Written to directly while a drag is happening, so saying where a
                        note has got to costs nothing per frame. */}
                      <span className="timeline-edit-title timeline-drag-readout" />

                      {selection.noteEventIds.length > 1 ? (
                        <span className="timeline-edit-title">
                          {selection.noteEventIds.length} notes selected
                        </span>
                      ) : selectedNote ? (
                        <>
                          <span className="timeline-edit-title">
                            Part {selectedNote.track + 1} · {noteName(selectedNote.key)} ·{' '}
                            {`bar ${barAndBeat(selectedNote.tick, timeline.ticksPerBeat, beatsPerBar).bar} beat ${barAndBeat(selectedNote.tick, timeline.ticksPerBeat, beatsPerBar).beat}`}
                          </span>
                          <span className="song-player-detail">
                            {noteFacts?.instrument ? `${noteFacts.instrument} · ` : ''}
                            {selectedNote.ticks} ticks ·{' '}
                            {repeats > 1 ? `plays ${repeats}× in this loop` : 'plays once'}
                          </span>
                        </>
                      ) : (
                        <span className="song-player-detail">
                          {tool === 'draw'
                            ? 'Draw · click the roll to write a note at the chosen length'
                            : tool === 'erase'
                              ? 'Erase · click a note to remove it'
                              : 'Select · drag empty space for a marquee · drag notes to move · edge to resize'}
                          {' · '}
                          {keyboardInputMode === 'off'
                            ? 'V / B / E · select / draw / erase'
                            : 'Computer keys play notes · use the tool buttons to edit'}
                        </span>
                      )}

                      {selection.noteEventIds.length > 0 ? (
                        <div className="timeline-edit-actions">
                          <button
                            onClick={() => commands.execute('notes.copy')}
                            title="Copy (⌘C)"
                            type="button"
                          >
                            Copy
                          </button>
                          <button
                            onClick={() => commands.execute('notes.cut')}
                            title="Cut (⌘X)"
                            type="button"
                          >
                            Cut
                          </button>
                          <button
                            onClick={() => commands.execute('notes.duplicate')}
                            title="Duplicate after the selected phrase (⌘D)"
                            type="button"
                          >
                            Duplicate
                          </button>
                          <button
                            disabled={!commands.canExecute('notes.paste')}
                            onClick={() => commands.execute('notes.paste')}
                            title={`Paste at tick ${editCursorTick} (⌘V)`}
                            type="button"
                          >
                            Paste
                          </button>
                          <button
                            onClick={() => transpose(-12)}
                            title="Down an octave"
                            type="button"
                          >
                            −12
                          </button>
                          <button
                            onClick={() => transpose(-1)}
                            title="Down a semitone"
                            type="button"
                          >
                            −1
                          </button>
                          <button onClick={() => transpose(1)} title="Up a semitone" type="button">
                            +1
                          </button>
                          <button onClick={() => transpose(12)} title="Up an octave" type="button">
                            +12
                          </button>
                          <button onClick={() => changeVelocity(-8)} title="Quieter" type="button">
                            Vel −
                          </button>
                          <button onClick={() => changeVelocity(8)} title="Louder" type="button">
                            Vel +
                          </button>
                          <button
                            onClick={() => stretch(0.5)}
                            title="Halve the length"
                            type="button"
                          >
                            ÷2
                          </button>
                          <button
                            onClick={() => stretch(2)}
                            title="Double the length"
                            type="button"
                          >
                            ×2
                          </button>
                          {/* An exact length, for when the answer is known rather than
                            approached by dragging. */}
                          <select
                            onChange={(event) => {
                              setLength(Number(event.target.value))
                              event.currentTarget.selectedIndex = 0
                            }}
                            title="Set an exact length"
                            value=""
                          >
                            <option value="">Length…</option>
                            {LENGTH_CHOICES.map((choice) => (
                              <option key={choice.label} value={choice.beats}>
                                {choice.label}
                              </option>
                            ))}
                          </select>
                          <button
                            onClick={fillToNext}
                            title="Run each note up to the next one on its part"
                            type="button"
                          >
                            Fill
                          </button>
                          <button
                            disabled={gridTicks <= 0}
                            onClick={quantise}
                            title="Pull onsets toward the snap grid by the strength beside it (Q)"
                            type="button"
                          >
                            Quantise
                          </button>
                          <select
                            aria-label="Quantise strength"
                            onChange={(event) => setQuantiseStrength(Number(event.target.value))}
                            title="How far Quantise moves each onset toward the grid; below 100% keeps some of the playing's feel"
                            value={quantiseStrength}
                          >
                            {[1, 0.75, 0.5, 0.25].map((strength) => (
                              <option key={strength} value={strength}>
                                {strength * 100}%
                              </option>
                            ))}
                          </select>
                          <button
                            onClick={() => commands.execute('notes.delete')}
                            title="Delete (⌫)"
                            type="button"
                          >
                            Delete
                          </button>
                        </div>
                      ) : clipboard ? (
                        <button
                          onClick={() => commands.execute('notes.paste')}
                          title={`Paste at tick ${editCursorTick} (⌘V)`}
                          type="button"
                        >
                          Paste
                        </button>
                      ) : null}

                      {clipboardNotice ? (
                        <span className="song-player-detail">{clipboardNotice}</span>
                      ) : null}
                      <span className="timeline-edit-plan">
                        <button
                          disabled={busy || !plan?.canUndo}
                          onClick={() => void commitEdit({ operation: 'undo' })}
                          title="Undo (⌘Z)"
                          type="button"
                        >
                          Undo
                        </button>
                        <button
                          disabled={busy || !plan?.canRedo}
                          onClick={() => void commitEdit({ operation: 'redo' })}
                          title="Redo (⇧⌘Z)"
                          type="button"
                        >
                          Redo
                        </button>
                      </span>
                    </div>
                    <SectionRibbon
                      picked={
                        sectionHistory.sections.find((s) => s.id === pickedSection?.id) ?? null
                      }
                      auditioning={auditionedSection}
                      audition={(section) => {
                        if (!section) {
                          pauseTransport()
                          return
                        }
                        // Loops exactly the section, from its first bar, until stopped.
                        live.setLoopRange({ start: section.startTick, end: section.endTick })
                        setAuditionedSection(section.id)
                        void playFrom(section.startTick)
                      }}
                      history={sectionHistory}
                      songEnd={timeline.loopTicks}
                      ticksPerBar={timeline.ticksPerBeat * beatsPerBar}
                      cursor={editCursorTick}
                      busy={busy}
                      select={(section) => {
                        setPickedSection(section)
                        const notes = timeline.notes.filter(
                          (n) => n.tick >= section.startTick && n.tick < section.endTick
                        )
                        setSelection({
                          noteEventIds: [...new Set(notes.map((n) => n.eventId))],
                          trackIds: [...new Set(notes.map((n) => n.track))],
                          timeRange: { startTick: section.startTick, endTick: section.endTick }
                        })
                        moveEditCursorTo(section.startTick)
                      }}
                    />
                    <PlaybackNoteInspector
                      key={key}
                      timeline={timeline}
                      palette={palette}
                      beatsPerBar={beatsPerBar}
                      onInspect={suspendFollowing}
                    />
                    <div className="timeline-frame">
                      {/* Docked, and scrolled vertically in step with the roll — the one
                        thing you must be able to read at any zoom is which note a row
                        is. */}
                      <div className="timeline-keys" style={{ width: GUTTER }}>
                        <div className="timeline-keys-head" style={{ height: RULER_HEIGHT }} />
                        <div className="timeline-keys-body">
                          <svg
                            height={mode === 'roll' ? geometry.rollHeight : geometry.laneHeight}
                            width={GUTTER}
                          >
                            {mode === 'roll'
                              ? Array.from({ length: geometry.rows }, (_, row) => {
                                  const pitch = geometry.high - row
                                  const black = BLACK_KEYS.has(pitch % 12)
                                  return (
                                    <g
                                      key={pitch}
                                      role="button"
                                      aria-label={`Audition ${noteName(pitch)}`}
                                      data-piano-key={pitch}
                                      tabIndex={
                                        pitch === 60 ||
                                        (pitch === geometry.low && geometry.high < 60)
                                          ? 0
                                          : -1
                                      }
                                      onPointerDown={(event) => {
                                        if (event.button !== 0) return
                                        event.preventDefault()
                                        if (event.shiftKey) {
                                          setKeyboardBase(pitch)
                                          focusComputerPlaying()
                                          return
                                        }
                                        event.currentTarget.setPointerCapture(event.pointerId)
                                        beginPerformanceNote(`piano:${pitch}`, pitch, 'audition')
                                      }}
                                      onPointerUp={() => releaseComputerNote(`piano:${pitch}`)}
                                      onPointerCancel={() => releaseComputerNote(`piano:${pitch}`)}
                                      onLostPointerCapture={() =>
                                        releaseComputerNote(`piano:${pitch}`)
                                      }
                                      onBlur={() => releaseComputerNote(`piano:${pitch}`)}
                                      onKeyDown={(event) => {
                                        if (event.key === ' ' || event.key === 'Enter') {
                                          event.preventDefault()
                                          event.stopPropagation()
                                          beginPerformanceNote(`piano:${pitch}`, pitch, 'audition')
                                        }
                                        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                                          event.preventDefault()
                                          event.stopPropagation()
                                          const key = pitch + (event.key === 'ArrowUp' ? 1 : -1)
                                          event.currentTarget.parentElement
                                            ?.querySelector<SVGGElement>(
                                              `[data-piano-key="${key}"]`
                                            )
                                            ?.focus()
                                        }
                                      }}
                                      onKeyUp={(event) => {
                                        if (event.key === ' ' || event.key === 'Enter') {
                                          event.preventDefault()
                                          event.stopPropagation()
                                          releaseComputerNote(`piano:${pitch}`)
                                        }
                                      }}
                                    >
                                      <title>{`Play ${noteName(pitch)} on the input part · Shift-click to set keyboard range`}</title>
                                      <rect
                                        className={black ? 'timeline-key--black' : 'timeline-key'}
                                        height={rowHeight}
                                        width={GUTTER}
                                        x={0}
                                        y={row * rowHeight}
                                      />
                                      {focusedTrack !== null || pitch % 12 === 0 ? (
                                        <text
                                          className="timeline-key-label"
                                          x={8}
                                          y={row * rowHeight + rowHeight * 0.8}
                                        >
                                          {noteName(pitch)}
                                        </text>
                                      ) : null}
                                    </g>
                                  )
                                })
                              : geometry.visibleTracks.map((track, index) => (
                                  <text
                                    className="timeline-key-label"
                                    key={track.track}
                                    x={8}
                                    y={index * (LANE_HEIGHT + LANE_GAP) + LANE_HEIGHT / 2 + 3}
                                  >
                                    {track.track + 1} · {track.kind}
                                  </text>
                                ))}
                          </svg>
                        </div>
                      </div>

                      <div
                        className={`timeline-scroll timeline-scroll--${tool}`}
                        onWheel={suspendFollowing}
                        onPointerDownCapture={suspendFollowing}
                        onScroll={(event) => {
                          const body =
                            event.currentTarget.parentElement?.querySelector<HTMLElement>(
                              '.timeline-keys-body'
                            )
                          if (body) body.scrollTop = event.currentTarget.scrollTop
                          if (velocityScrollRef.current)
                            velocityScrollRef.current.scrollLeft = event.currentTarget.scrollLeft
                          updateTickWindow(event.currentTarget)
                        }}
                      >
                        {/* Measures. Sticky so it stays put while the roll scrolls under
                        it, and always a seek — a bar number is a place you want to
                        hear, never somewhere to write a note. */}
                        <div className="timeline-ruler">
                          <svg
                            height={RULER_HEIGHT}
                            onClick={(event) => {
                              const bounds = event.currentTarget.getBoundingClientRect()
                              const tick = (event.clientX - bounds.left) / zoom
                              if (tick >= 0) void playFrom(Math.min(tick, timeline.loopTicks))
                            }}
                            width={geometry.width}
                          >
                            <rect
                              className="timeline-ruler-back"
                              height={RULER_HEIGHT}
                              width={geometry.width}
                              x={0}
                              y={0}
                            />
                            {gridLines(timeline.loopTicks, timeline.ticksPerBeat, beatsPerBar)
                              .bars.filter(
                                (tick) => tick >= tickWindow.startTick && tick <= tickWindow.endTick
                              )
                              .map((tick) => {
                                const at = barAndBeat(tick, timeline.ticksPerBeat, beatsPerBar)
                                const x = tick * zoom
                                return (
                                  <g key={tick}>
                                    <line
                                      className="timeline-bar"
                                      x1={x}
                                      x2={x}
                                      y1={0}
                                      y2={RULER_HEIGHT}
                                    />
                                    <text
                                      className="timeline-ruler-label"
                                      x={x + 3}
                                      y={RULER_HEIGHT - 6}
                                    >
                                      {at.bar}
                                    </text>
                                  </g>
                                )
                              })}
                            {timeline.loops ? (
                              <line
                                className="timeline-loop-marker timeline-loop-marker--start"
                                onPointerDown={(event) => beginLoopMarkerDrag('start', event)}
                                x1={(timeline.loopLandingTick ?? 0) * zoom}
                                x2={(timeline.loopLandingTick ?? 0) * zoom}
                                y1={0}
                                y2={RULER_HEIGHT}
                              >
                                <title>Drag score loop start</title>
                              </line>
                            ) : null}
                            <line
                              className="timeline-loop-marker timeline-loop-marker--end"
                              onPointerDown={(event) => beginLoopMarkerDrag('end', event)}
                              x1={timeline.loopTicks * zoom}
                              x2={timeline.loopTicks * zoom}
                              y1={0}
                              y2={RULER_HEIGHT}
                            >
                              <title>Drag score end</title>
                            </line>
                            {cursorTick !== null || live.status === 'playing' ? (
                              <line
                                className="timeline-playhead"
                                x1={(cursorTick ?? editCursorTick) * zoom}
                                x2={(cursorTick ?? editCursorTick) * zoom}
                                y1={0}
                                y2={RULER_HEIGHT}
                              />
                            ) : (
                              <line
                                className={`timeline-edit-cursor${keyboardInputMode === 'step' ? ' timeline-edit-cursor--entry' : ''}`}
                                x1={editCursorTick * zoom}
                                x2={editCursorTick * zoom}
                                y1={0}
                                y2={RULER_HEIGHT}
                              />
                            )}
                          </svg>
                        </div>

                        <svg
                          className="timeline-svg"
                          onPointerDown={(event) => {
                            // Only the background: a press on a note is handled by the note
                            // itself and stops there.
                            //
                            // Everything happens on the press rather than on a click,
                            // because releasing a pointer *also* produces a click — and
                            // after dragging a note that click lands on whatever empty
                            // space it was dropped onto, which the draw tool would take as
                            // "write another note here". Never listening for it removes
                            // that whole class of surprise.
                            if (tool === 'erase') return
                            if (tool === 'draw') {
                              addNoteAt(event)
                              return
                            }
                            beginScorePointer(event)
                          }}
                          height={
                            (mode === 'roll' ? geometry.rollHeight : geometry.laneHeight) +
                            geometry.automation.length * (automationHeight + LANE_GAP)
                          }
                          width={geometry.width}
                        >
                          {mode === 'roll' ? (
                            <MemoizedRoll
                              beatsPerBar={beatsPerBar}
                              focusedTrack={focusedTrack}
                              geometry={geometry}
                              gridTicks={gridTicks}
                              hidden={hidden}
                              onPick={pickScoreNote}
                              rowHeight={rowHeight}
                              selectedKeys={selectedKeys}
                              showFocusedTrackContext={showFocusedTrackContext}
                              tickWindow={tickWindow}
                              timeline={timeline}
                              zoom={zoom}
                            />
                          ) : (
                            <MemoizedLanes
                              geometry={geometry}
                              levels={levels}
                              tickWindow={tickWindow}
                              timeline={timeline}
                              zoom={zoom}
                            />
                          )}
                          {cutNotes.length > 0 ? (
                            <CutNotesLayer
                              cuts={cutNotes}
                              geometry={geometry}
                              hidden={hidden}
                              mode={mode}
                              rowHeight={rowHeight}
                              zoom={zoom}
                            />
                          ) : null}
                          <PendingNotesLayer
                            geometry={geometry}
                            hidden={hidden}
                            mode={mode}
                            rowHeight={rowHeight}
                            store={pendingNotes}
                            zoom={zoom}
                          />

                          {renderAutomation(
                            timeline,
                            geometry,
                            zoom,
                            tickWindow,
                            mode === 'roll' ? geometry.rollHeight : geometry.laneHeight,
                            automationHeight,
                            {
                              onResize: (event) =>
                                dragSize(
                                  event,
                                  automationHeight,
                                  1,
                                  'y',
                                  LANE_HEIGHT_RANGE,
                                  setAutomationHeight
                                ),
                              activeKind: automationKind,
                              activeTrack: automationTrack,
                              onInsert: insertAutomation,
                              // Edited in the Selection tab: bring it up, or
                              // with the panel hidden a click would seem to do
                              // nothing.
                              onSelect: (control) => {
                                setSelectedControl(control)
                                if (!control) return
                                setPanelTab('selection')
                                setPanelOpen(true)
                              },
                              busy,
                              onChange: (control, value) => {
                                if (!control.source) return
                                void commitEdit({
                                  operation: 'control',
                                  source: control.source,
                                  value
                                })
                                setSelectedControl(null)
                              },
                              onDelete: (control) => {
                                if (!control.source) return
                                void commitEdit({
                                  operation: 'deleteControl',
                                  source: control.source
                                })
                                setSelectedControl(null)
                              }
                            }
                          )}

                          <rect className="timeline-marquee" height={0} width={0} x={0} y={0} />

                          {cursorTick !== null || live.status === 'playing' ? (
                            <line
                              className="timeline-playhead"
                              x1={(cursorTick ?? editCursorTick) * zoom}
                              x2={(cursorTick ?? editCursorTick) * zoom}
                              y1={0}
                              y2={
                                (mode === 'roll' ? geometry.rollHeight : geometry.laneHeight) +
                                geometry.automation.length * (automationHeight + LANE_GAP)
                              }
                            />
                          ) : (
                            <line
                              className={`timeline-edit-cursor${keyboardInputMode === 'step' ? ' timeline-edit-cursor--entry' : ''}`}
                              x1={editCursorTick * zoom}
                              x2={editCursorTick * zoom}
                              y1={0}
                              y2={
                                (mode === 'roll' ? geometry.rollHeight : geometry.laneHeight) +
                                geometry.automation.length * (automationHeight + LANE_GAP)
                              }
                            />
                          )}
                        </svg>
                      </div>
                    </div>
                    {velocityOpen ? (
                      <div
                        aria-label="Velocity lane height"
                        className="timeline-velocity-resize"
                        onDoubleClick={() =>
                          setVelocityHeight(STUDIO_LAYOUT_DEFAULTS.velocityHeight)
                        }
                        onPointerDown={(event) =>
                          dragSize(
                            event,
                            velocityHeight,
                            -1,
                            'y',
                            LANE_HEIGHT_RANGE,
                            setVelocityHeight
                          )
                        }
                        title="Drag to resize the velocity lane · double-click to reset"
                      />
                    ) : null}
                    {velocityOpen ? (
                      <VelocityLane
                        height={velocityHeight}
                        notes={(selectedNotes.length
                          ? selectedNotes
                          : timeline.notes.filter((n) => n.track === inputTrack)
                        ).filter(
                          (n) => n.tick >= tickWindow.startTick && n.tick <= tickWindow.endTick
                        )}
                        width={geometry.width}
                        zoom={zoom}
                        gutter={GUTTER}
                        busy={busy}
                        scrollRef={velocityScrollRef}
                        initialScroll={scrollElement()?.scrollLeft ?? 0}
                        onScroll={(left) => {
                          const scroll = scrollElement()
                          if (scroll && scroll.scrollLeft !== left) scroll.scrollLeft = left
                        }}
                        preview={patchAudioWhilePending}
                        commit={async (values) => {
                          const edits: BatchEdit[] = selectedEventNotes(
                            timeline.notes,
                            new Set(Object.keys(values))
                          )
                            .filter((n) => values[n.eventId] !== n.velocity)
                            .map((n) => ({
                              operation: 'edit',
                              source: n.source,
                              velocity: values[n.eventId]
                            }))
                          if (edits.length)
                            await commitEdit({ operation: 'batch', label: 'Paint velocity', edits })
                        }}
                      />
                    ) : null}
                    {(plan?.refusals ?? []).map((refusal) => (
                      <p className="map-note map-note--error" key={refusal}>
                        {refusal} — the change is in the score but cannot be heard until there is
                        room for it.
                      </p>
                    ))}
                    {editError ? <p className="map-note map-note--error">{editError}</p> : null}
                    {exported ? <p className="map-note">{exported}</p> : null}
                  </>
                ) : null}
              </div>
            </div>
          </div>

          {/* 6 · Detail, a tab at a time. Hidden, it gives the score its height. */}
          <section className="timeline-panel" aria-label="Details">
            {panelOpen ? (
              <div
                aria-label={`${studioTabs.find((tab) => tab.id === shownTab)?.label ?? 'Panel'} height`}
                aria-orientation="horizontal"
                aria-valuemax={PANEL_HEIGHT_RANGE[1]}
                aria-valuemin={PANEL_HEIGHT_RANGE[0]}
                aria-valuenow={panelHeights[shownTab]}
                className="timeline-panel-resize"
                onDoubleClick={() =>
                  setPanelHeights((current) =>
                    Object.fromEntries(Object.entries(current).filter(([tab]) => tab !== shownTab))
                  )
                }
                onKeyDown={(event) => {
                  const step = event.key === 'ArrowUp' ? 16 : event.key === 'ArrowDown' ? -16 : 0
                  if (!step) return
                  event.preventDefault()
                  event.stopPropagation()
                  const current =
                    panelHeights[shownTab] ?? panelBodyRef.current?.clientHeight ?? 230
                  setPanelHeights({
                    ...panelHeights,
                    [shownTab]: Math.max(
                      PANEL_HEIGHT_RANGE[0],
                      Math.min(PANEL_HEIGHT_RANGE[1], current + step)
                    )
                  })
                }}
                onPointerDown={(event) =>
                  dragSize(
                    event,
                    panelBodyRef.current?.getBoundingClientRect().height ?? 230,
                    -1,
                    'y',
                    PANEL_HEIGHT_RANGE,
                    (height) => {
                      if (panelBodyRef.current) panelBodyRef.current.style.height = `${height}px`
                    },
                    (height) => setPanelHeights((current) => ({ ...current, [shownTab]: height }))
                  )
                }
                role="separator"
                tabIndex={0}
                title="Drag to give this tab more or less height (each tab remembers its own) · double-click to reset"
              />
            ) : null}
            <div className="timeline-panel-tabs" role="tablist" aria-label="Detail panels">
              {studioTabs.map((tab) => (
                <button
                  aria-selected={panelOpen && shownTab === tab.id}
                  className={`timeline-panel-tab${panelOpen && shownTab === tab.id ? ' is-on' : ''}`}
                  key={tab.id}
                  onClick={() => {
                    if (panelOpen && shownTab === tab.id) setPanelOpen(false)
                    else {
                      setPanelTab(tab.id)
                      setPanelOpen(true)
                    }
                  }}
                  role="tab"
                  type="button"
                >
                  {tab.label}
                  {tab.count ? <span className="timeline-tab-count">{tab.count}</span> : null}
                </button>
              ))}
              <button
                aria-expanded={panelOpen}
                className="timeline-panel-toggle"
                onClick={() => setPanelOpen(!panelOpen)}
                title={
                  panelOpen ? 'Hide the panel and give the score its height' : 'Show the panel'
                }
                type="button"
              >
                {panelOpen ? 'Hide' : 'Show'}
              </button>
            </div>
            <div
              className="timeline-panel-body"
              hidden={!panelOpen}
              ref={panelBodyRef}
              style={{ height: panelHeights[shownTab] }}
            >
              {panelOpen && shownTab === 'selection' ? (
                <div className="timeline-panel-page" role="tabpanel" aria-label="Selection">
                  {selectedControl ? (
                    <div className="timeline-focus-bar">
                      <strong>{selectedControl.kind} automation</strong>
                      <span className="song-player-detail">
                        Part {selectedControl.track + 1} · beat{' '}
                        {(selectedControl.tick / timeline.ticksPerBeat).toFixed(2)}
                      </span>
                      <label className="interpolation-toggle">
                        <span>Value</span>
                        <input
                          className="timeline-mix-input"
                          defaultValue={selectedControl.value}
                          key={`${selectedControl.track}:${selectedControl.tick}:${selectedControl.value}`}
                          max={automationRange(selectedControl.kind).max}
                          min={automationRange(selectedControl.kind).min}
                          onBlur={(event) => {
                            if (!selectedControl.source) return
                            const value = Number(event.target.value)
                            if (!Number.isFinite(value) || value === selectedControl.value) return
                            void commitEdit({
                              operation: 'control',
                              source: selectedControl.source,
                              value
                            })
                            setSelectedControl(null)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                          }}
                          type="number"
                        />
                      </label>
                      <button
                        disabled={!selectedControl.source}
                        onClick={() => {
                          if (!selectedControl.source) return
                          void commitEdit({
                            operation: 'deleteControl',
                            source: selectedControl.source
                          })
                          setSelectedControl(null)
                        }}
                        type="button"
                      >
                        Delete point
                      </button>
                      <button onClick={() => setSelectedControl(null)} type="button">
                        Close
                      </button>
                    </div>
                  ) : automationKind ? (
                    <p className="song-player-detail">
                      Click the {automationKind} lane to add a point for part {automationTrack + 1}.
                      Drag points vertically to change their value; Up/Down also works, Shift
                      changes by 10. Delete removes a point. Select a point to enter an exact value;
                      double-click it to delete.
                    </p>
                  ) : null}
                  {selectionSummary.count > 0 ? (
                    <div
                      className="timeline-selection-inspector"
                      aria-label="Selected note properties"
                    >
                      <strong>
                        {selectionSummary.count === 1 ? 'Note' : `${selectionSummary.count} notes`}
                      </strong>
                      <label title="Move the selected notes to another part as one undoable edit">
                        <span>Part</span>
                        <select
                          aria-label="Selected note part"
                          onChange={(event) => setSelectionTrack(Number(event.target.value))}
                          value={
                            selectionSummary.tracks.length === 1 ? selectionSummary.tracks[0] : ''
                          }
                        >
                          {selectionSummary.tracks.length > 1 ? (
                            <option value="">Mixed</option>
                          ) : null}
                          {timeline.tracks.map((track) => (
                            <option key={track.track} value={track.track}>
                              {track.track + 1} · {track.kind}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label title="MIDI key, 0–127">
                        <span>Pitch</span>
                        <input
                          defaultValue={selectionSummary.key ?? ''}
                          key={`pitch-${selectionSummary.key ?? 'mixed'}-${selectionSummary.count}`}
                          max={127}
                          min={0}
                          onBlur={(event) => {
                            const value = Number(event.target.value)
                            if (event.target.value !== '' && Number.isFinite(value))
                              setSelectionKey(value)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                          }}
                          placeholder="Mixed"
                          type="number"
                        />
                        {selectionSummary.key !== null ? (
                          <small>{noteName(selectionSummary.key)}</small>
                        ) : null}
                      </label>
                      <label title="Beats from the beginning; a mixed selection moves as one phrase">
                        <span>Start</span>
                        <input
                          defaultValue={
                            selectionSummary.tick === null
                              ? ''
                              : selectionSummary.tick / timeline.ticksPerBeat
                          }
                          key={`start-${selectionSummary.tick ?? 'mixed'}-${selectionSummary.earliestTick}`}
                          min={0}
                          onBlur={(event) => {
                            const value = Number(event.target.value)
                            if (event.target.value !== '' && Number.isFinite(value)) {
                              setSelectionStartBeat(value)
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                          }}
                          placeholder="Mixed"
                          step={1 / timeline.ticksPerBeat}
                          type="number"
                        />
                        <small>beats</small>
                      </label>
                      <label>
                        <span>Length</span>
                        <input
                          defaultValue={
                            selectionSummary.ticks === null
                              ? ''
                              : selectionSummary.ticks / timeline.ticksPerBeat
                          }
                          key={`length-${selectionSummary.ticks ?? 'mixed'}-${selectionSummary.count}`}
                          min={1 / timeline.ticksPerBeat}
                          onBlur={(event) => {
                            const value = Number(event.target.value)
                            if (event.target.value !== '' && Number.isFinite(value)) {
                              setSelectionLengthBeats(value)
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                          }}
                          placeholder="Mixed"
                          step={1 / timeline.ticksPerBeat}
                          type="number"
                        />
                        <small>beats</small>
                      </label>
                      <label>
                        <span>Velocity</span>
                        <input
                          defaultValue={selectionSummary.velocity ?? ''}
                          key={`velocity-${selectionSummary.velocity ?? 'mixed'}-${selectionSummary.count}`}
                          max={127}
                          min={1}
                          onBlur={(event) => {
                            const value = Number(event.target.value)
                            if (event.target.value !== '' && Number.isFinite(value)) {
                              setSelectionVelocity(value)
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                          }}
                          placeholder="Mixed"
                          type="number"
                        />
                      </label>
                      <span className="song-player-detail">
                        Option-drag copies · ⌘/Ctrl-drag bypasses snap
                      </span>
                    </div>
                  ) : null}
                  {selectionSummary.count === 0 && !selectedControl ? (
                    <p className="song-player-detail">
                      Select notes to see and set their part, pitch, start, length and velocity.
                      Shift-click adds to a selection, ⌘A selects every note in view.
                    </p>
                  ) : null}
                  <div className="timeline-panel-actions">
                    <button
                      type="button"
                      aria-pressed={expressionOpen}
                      disabled={selectedNotes.length === 0}
                      onClick={() => {
                        setExpressionOpen(!expressionOpen)
                      }}
                    >
                      Expression
                    </button>
                  </div>
                  {expressionOpen && selectedNotes.length > 0 ? (
                    <ExpressionEditor
                      key={selectedNotes.map((n) => n.eventId).join(',')}
                      notes={selectedNotes}
                      grid={gridTicks}
                      busy={busy}
                      preview={patchAudioWhilePending}
                      close={() => setExpressionOpen(false)}
                      apply={async (changes: readonly ExpressionChange[]) => {
                        const edits: BatchEdit[] = []
                        for (const change of changes) {
                          const note = selectedNotes.find((n) => n.eventId === change.eventId)
                          if (!note) continue
                          if (change.velocity !== note.velocity)
                            edits.push({
                              operation: 'edit',
                              source: note.source,
                              velocity: change.velocity
                            })
                          if (change.gateTicks !== note.ticks)
                            edits.push({
                              operation: 'length',
                              source: note.source,
                              ticks: change.gateTicks
                            })
                          if (change.deltaTicks !== 0)
                            edits.push({
                              operation: 'move',
                              source: note.source,
                              deltaTicks: change.deltaTicks
                            })
                        }
                        if (edits.length > 4096) {
                          setEditError(
                            'Select a smaller phrase: expression supports up to 4,096 edit operations at once.'
                          )
                          return false
                        }
                        if (!edits.length) return true
                        const result = await commitEdit({
                          operation: 'batch',
                          label: 'Shape expression',
                          edits
                        })
                        return result !== null && result.status !== 'rejected'
                      }}
                    />
                  ) : null}
                  {selectedNote
                    ? renderNoteWarnings(
                        noteFacts,
                        repeats,
                        (() => {
                          const cut = cutNotes.find(
                            (entry) =>
                              entry.note.eventId === selectedNote.eventId &&
                              entry.note.tick === selectedNote.tick
                          )?.cut
                          return cut && voiceCuts
                            ? cutReason(
                                cut,
                                voiceCuts.maxDirectSoundVoices,
                                timeline.ticksPerBeat * beatsPerBar,
                                timeline.ticksPerBeat
                              )
                            : null
                        })()
                      )
                    : null}
                  {selectedNote &&
                  sessionId &&
                  cutNotes.some(
                    (entry) =>
                      entry.note.eventId === selectedNote.eventId &&
                      entry.note.tick === selectedNote.tick
                  ) ? (
                    <CutFixes
                      apply={async (fix) => {
                        const holder = timeline.notes.find(
                          (candidate) =>
                            candidate.eventId === fix.eventId && candidate.tick === fix.tick
                        )
                        if (!holder) return false
                        const result = await commitEdit({
                          operation: 'length',
                          source: holder.source,
                          ticks: fix.newGateTicks
                        })
                        return result !== null && result.status !== 'rejected'
                      }}
                      note={selectedNote}
                      noteKeyOf={(fix) =>
                        timeline.notes.find(
                          (candidate) =>
                            candidate.eventId === fix.eventId && candidate.tick === fix.tick
                        )?.key ?? null
                      }
                      sessionId={sessionId}
                      songId={songId}
                      ticksPerBar={timeline.ticksPerBeat * beatsPerBar}
                      ticksPerBeat={timeline.ticksPerBeat}
                    />
                  ) : null}
                </div>
              ) : null}
              {panelOpen && shownTab === 'part' ? (
                <div
                  className="timeline-panel-page timeline-part-page"
                  role="tabpanel"
                  aria-label="Part"
                >
                  {panelPart ? (
                    <>
                      <div className="timeline-part-page-head">
                        <span
                          className="timeline-swatch"
                          style={{
                            backgroundColor: TRACK_COLORS[panelPart.track % TRACK_COLORS.length]
                          }}
                        />
                        <strong>Part {panelPart.track + 1}</strong>
                        <span className="song-player-detail">
                          {panelPart.noteCount === 0 ? 'empty' : `${panelPart.noteCount} notes`}
                        </span>
                      </div>
                      <div className="timeline-part-controls">
                        <label className="interpolation-toggle">
                          <span>Find</span>
                          {/* Typing "flute" is how anyone looks for a lead. */}
                          <input
                            className="timeline-bar-input timeline-find"
                            onChange={(event) => setInstrumentFilter(event.target.value)}
                            placeholder="flute, bass…"
                            type="search"
                            value={instrumentFilter}
                          />
                        </label>
                        <label className="interpolation-toggle">
                          <span>Instrument</span>
                          <select
                            disabled={!panelPart.voiceSource || !palette}
                            onChange={(event) => {
                              if (!panelPart.voiceSource) return
                              void commitEdit({
                                operation: 'voice',
                                source: panelPart.voiceSource,
                                voice: Number(event.target.value)
                              })
                            }}
                            value={panelPart.voice ?? 0}
                          >
                            {palette ? (
                              palette.voices
                                .filter(
                                  (voice) =>
                                    instrumentFilter.trim() === '' ||
                                    voice.label
                                      .toLowerCase()
                                      .includes(instrumentFilter.trim().toLowerCase())
                                )
                                .map((voice) => (
                                  <option key={voice.voice} value={voice.voice}>
                                    {voice.label}
                                  </option>
                                ))
                            ) : (
                              <option value={panelPart.voice ?? 0}>Loading…</option>
                            )}
                          </select>
                        </label>
                        <label
                          className="interpolation-toggle"
                          title={
                            panelPart.volumeSource
                              ? 'Part volume: 0 silent … 127 full'
                              : 'This part has no volume command to edit yet'
                          }
                        >
                          <span>Volume</span>
                          <input
                            className="timeline-mix-input"
                            defaultValue={panelPart.volume ?? 100}
                            disabled={!panelPart.volumeSource}
                            key={`volume-${panelPart.track}-${panelPart.volume ?? 'default'}`}
                            max={127}
                            min={0}
                            onBlur={(event) => {
                              if (!panelPart.volumeSource) return
                              const value = Number(event.target.value)
                              if (!Number.isFinite(value) || value === panelPart.volume) return
                              void commitEdit({
                                operation: 'control',
                                source: panelPart.volumeSource,
                                value
                              })
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') event.currentTarget.blur()
                            }}
                            type="number"
                          />
                        </label>
                        <label
                          className="interpolation-toggle"
                          title={
                            panelPart.panSource
                              ? 'Stereo position: -64 left … +63 right'
                              : 'This part has no pan command to edit yet'
                          }
                        >
                          <span>Pan</span>
                          <input
                            className="timeline-mix-input"
                            defaultValue={panelPart.pan ?? 0}
                            disabled={!panelPart.panSource}
                            key={`pan-${panelPart.track}-${panelPart.pan ?? 'default'}`}
                            max={63}
                            min={-64}
                            onBlur={(event) => {
                              if (!panelPart.panSource) return
                              const value = Number(event.target.value)
                              if (!Number.isFinite(value) || value === panelPart.pan) return
                              void commitEdit({
                                operation: 'control',
                                source: panelPart.panSource,
                                value
                              })
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') event.currentTarget.blur()
                            }}
                            type="number"
                          />
                        </label>
                        {panelVoice && !panelVoice.pitched ? (
                          <span className="import-fit--drift">
                            {panelVoice.flags.includes('percussion')
                              ? 'A drum kit — the key picks the drum, not the pitch'
                              : 'Fixed pitch, so a melody will not be heard'}
                          </span>
                        ) : null}
                        {!panelPart.voiceSource ? (
                          <span className="song-player-detail">
                            This part never selects an instrument, so there is nothing to change
                          </span>
                        ) : null}
                        <span className="interpolation-toggle">
                          <span>Octave</span>
                          <span className="timeline-mix-stepper">
                            <button
                              aria-label={`Part ${panelPart.track + 1} octave down`}
                              onClick={() => transposePart(panelPart.track, -12)}
                              title="Transpose this entire part down one octave"
                              type="button"
                            >
                              −
                            </button>
                            <button
                              aria-label={`Part ${panelPart.track + 1} octave up`}
                              onClick={() => transposePart(panelPart.track, 12)}
                              title="Transpose this entire part up one octave"
                              type="button"
                            >
                              +
                            </button>
                          </span>
                        </span>
                        <button
                          disabled={timeline.tracks.length <= 1}
                          onClick={() => removeTrack(panelPart.track)}
                          title="Remove this part as one undoable edit"
                          type="button"
                        >
                          Remove part
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="song-player-detail">Choose a part in the list.</p>
                  )}
                </div>
              ) : null}
              {panelOpen && shownTab === 'mixer' ? (
                <div className="timeline-panel-page" role="tabpanel" aria-label="Mixer">
                  <section className="timeline-mixer" aria-label="Score mixer">
                    <div className="timeline-mixer-head">
                      <strong>Sound &amp; mixer</strong>
                      <span className="song-player-detail">
                        Every part at a glance. The Part tab edits the active part in detail; both
                        change the same song data.
                      </span>
                      <SearchableSongPicker
                        className="timeline-bank-picker"
                        label="Instrument bank"
                        onChange={(donorSongId) => {
                          if (donorSongId === null || donorSongId === timeline.voicegroupSongId)
                            return
                          void commitEdit({ operation: 'voicegroup', donorSongId })
                        }}
                        songs={songs}
                        value={timeline.voicegroupSongId}
                      />
                      <span className="song-player-detail">
                        voicegroup 0x{timeline.voicegroup.toString(16).toUpperCase()}
                      </span>
                      <label className="interpolation-toggle">
                        <span>Reverb</span>
                        <input
                          aria-label="Song reverb"
                          className="timeline-mix-input"
                          defaultValue={timeline.reverb}
                          key={`reverb-${timeline.reverb}`}
                          max={127}
                          min={0}
                          onBlur={(event) => {
                            const value = Number(event.target.value)
                            if (!Number.isFinite(value) || value === timeline.reverb) return
                            void commitEdit({ operation: 'reverb', value })
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                          }}
                          title="MP2K hardware reverb depth: 0 off … 127 maximum"
                          type="number"
                        />
                      </label>
                    </div>

                    <div className="timeline-mixer-scroll">
                      <table className="timeline-mixer-table">
                        <thead>
                          <tr>
                            <th>Part</th>
                            <th>Instrument</th>
                            <th>Volume</th>
                            <th>Pan</th>
                            <th>Octave</th>
                            <th>Level</th>
                            <th>Mute</th>
                            <th>Solo</th>
                            <th>Notes</th>
                            <th>Structure</th>
                          </tr>
                        </thead>
                        <tbody>
                          {timeline.tracks.map((track) => {
                            const color = TRACK_COLORS[track.track % TRACK_COLORS.length]
                            const isMuted = muted.has(track.track)
                            return (
                              <tr
                                className={isMuted ? 'timeline-mixer-row--muted' : ''}
                                key={track.track}
                              >
                                <td>
                                  <span className="timeline-mixer-part">
                                    <span
                                      className="timeline-swatch"
                                      style={{ backgroundColor: color }}
                                    />
                                    <strong>{track.track + 1}</strong>
                                    <span className="song-player-detail">{track.kind}</span>
                                  </span>
                                </td>
                                <td>
                                  <select
                                    aria-label={`Part ${track.track + 1} instrument`}
                                    disabled={!track.voiceSource || !palette}
                                    onChange={(event) => {
                                      if (!track.voiceSource) return
                                      void commitEdit({
                                        operation: 'voice',
                                        source: track.voiceSource,
                                        voice: Number(event.target.value)
                                      })
                                    }}
                                    value={track.voice ?? 0}
                                  >
                                    {palette ? (
                                      palette.voices.map((voice) => (
                                        <option key={voice.voice} value={voice.voice}>
                                          {voice.label}
                                        </option>
                                      ))
                                    ) : (
                                      <option value={track.voice ?? 0}>Loading…</option>
                                    )}
                                  </select>
                                </td>
                                <td>
                                  <input
                                    aria-label={`Part ${track.track + 1} volume`}
                                    className="timeline-mix-input"
                                    defaultValue={track.volume ?? 100}
                                    disabled={!track.volumeSource}
                                    key={`mixer-volume-${track.track}-${track.volume ?? 'default'}`}
                                    max={127}
                                    min={0}
                                    onBlur={(event) => {
                                      if (!track.volumeSource) return
                                      const value = Number(event.target.value)
                                      if (!Number.isFinite(value) || value === track.volume) return
                                      void commitEdit({
                                        operation: 'control',
                                        source: track.volumeSource,
                                        value
                                      })
                                    }}
                                    onKeyDown={(event) => {
                                      if (event.key === 'Enter') event.currentTarget.blur()
                                    }}
                                    type="number"
                                  />
                                </td>
                                <td>
                                  <input
                                    aria-label={`Part ${track.track + 1} pan`}
                                    className="timeline-mix-input"
                                    defaultValue={track.pan ?? 0}
                                    disabled={!track.panSource}
                                    key={`mixer-pan-${track.track}-${track.pan ?? 'default'}`}
                                    max={63}
                                    min={-64}
                                    onBlur={(event) => {
                                      if (!track.panSource) return
                                      const value = Number(event.target.value)
                                      if (!Number.isFinite(value) || value === track.pan) return
                                      void commitEdit({
                                        operation: 'control',
                                        source: track.panSource,
                                        value
                                      })
                                    }}
                                    onKeyDown={(event) => {
                                      if (event.key === 'Enter') event.currentTarget.blur()
                                    }}
                                    type="number"
                                  />
                                </td>
                                <td>
                                  <span className="timeline-mix-stepper">
                                    <button
                                      aria-label={`Part ${track.track + 1} octave down`}
                                      onClick={() => transposePart(track.track, -12)}
                                      title="Transpose this entire part down one octave"
                                      type="button"
                                    >
                                      −
                                    </button>
                                    <button
                                      aria-label={`Part ${track.track + 1} octave up`}
                                      onClick={() => transposePart(track.track, 12)}
                                      title="Transpose this entire part up one octave"
                                      type="button"
                                    >
                                      +
                                    </button>
                                  </span>
                                </td>
                                <td>
                                  <LiveTrackMeter
                                    color={color}
                                    label="Live level"
                                    levels={live.meters}
                                    track={track.track}
                                  />
                                </td>
                                <td>
                                  <button
                                    className={
                                      isMuted
                                        ? 'timeline-mix-button timeline-mix-button--on'
                                        : 'timeline-mix-button'
                                    }
                                    onClick={() => toggleTrack(track.track)}
                                    aria-label={`Mute part ${track.track + 1}`}
                                    aria-pressed={isMuted}
                                    type="button"
                                  >
                                    M
                                  </button>
                                </td>
                                <td>
                                  <button
                                    className={
                                      soloed.has(track.track)
                                        ? 'timeline-mix-button timeline-mix-button--solo'
                                        : 'timeline-mix-button'
                                    }
                                    aria-label={`Solo part ${track.track + 1}`}
                                    aria-pressed={soloed.has(track.track)}
                                    onClick={() => toggleSolo(track.track)}
                                    type="button"
                                  >
                                    S
                                  </button>
                                </td>
                                <td>
                                  <button onClick={() => focusPart(track.track)} type="button">
                                    Edit part
                                  </button>
                                </td>
                                <td>
                                  <button
                                    disabled={timeline.tracks.length <= 1}
                                    onClick={() => removeTrack(track.track)}
                                    title="Remove this part as one undoable edit"
                                    type="button"
                                  >
                                    Remove
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </div>
              ) : null}
              {/* Kept mounted, hidden: the scale guide and drum page live here. */}
              <div
                className={`timeline-panel-page timeline-computer-input timeline-computer-input--${keyboardInputMode}${showKeyMap ? ' timeline-computer-input--expanded' : ''}`}
                hidden={shownTab !== 'keyboard'}
                role="tabpanel"
                aria-label="Keyboard"
              >
                <div className="timeline-input-head">
                  <span aria-hidden="true" className="timeline-input-mark" />
                  <span className="timeline-input-title">
                    <strong>Computer keyboard</strong>
                    <span>
                      {keyboardInputMode === 'off'
                        ? 'Choose how your computer keys play notes.'
                        : keyboardInputMode === 'audition'
                          ? 'Play freely without adding notes.'
                          : keyboardInputMode === 'record'
                            ? live.status === 'playing'
                              ? 'Recording your performance into the selected part.'
                              : 'Ready to record. Press Play or Space to begin.'
                            : 'Hold a chord; release to advance. Playback does not change this mode.'}
                    </span>
                  </span>
                  <PerformanceInputState input={performanceInput}>
                    {({ recentCount }) => (
                      <div className="timeline-input-recover">
                        <button
                          type="button"
                          disabled={busy || recentCount === 0}
                          title={`Writes the last 30 seconds of Listen playing (up to 256 completed notes; ${recentCount} kept now) into the input part at the cursor, at the cursor's tempo. No tempo detection or quantisation.`}
                          onClick={async () => {
                            releaseAllComputerNotes()
                            const notes = performanceInput.recentNotes()
                            if (!notes.length) {
                              performanceInput.clearRecent()
                              setEditError(
                                'No completed Listen notes remain in the last 30 seconds.'
                              )
                              return
                            }
                            const bpm =
                              [...timeline.tempoChanges]
                                .reverse()
                                .find((t) => t.tick <= editCursorTick)?.beatsPerMinute ?? 120
                            const recovered = recoverPerformance(
                              notes,
                              editCursorTick,
                              bpm,
                              timeline.ticksPerBeat
                            )
                            if (
                              recovered.some((n) => n.localTick + n.gateTicks > timeline.loopTicks)
                            ) {
                              setEditError(
                                'Move the cursor earlier or extend the score before recovering this performance.'
                              )
                              return
                            }
                            if (
                              recovered.some(
                                (n) => !timeline.tracks.some((t) => t.track === n.track)
                              )
                            ) {
                              setEditError(
                                'A played part no longer exists. Clear the Listen buffer and play again.'
                              )
                              return
                            }
                            const result = await commitEdit({
                              operation: 'batch',
                              label: 'Recover Listen performance',
                              edits: recovered.map((n) => ({ operation: 'insert' as const, ...n }))
                            })
                            if (result?.status === 'ready') {
                              performanceInput.clearRecent()
                              setClipboardNotice(
                                `Recovered ${recovered.length} Listen notes at ${bpm} BPM`
                              )
                            }
                          }}
                        >
                          Recover Listen notes
                        </button>
                        <button
                          type="button"
                          disabled={!recentCount}
                          onClick={() => performanceInput.clearRecent()}
                        >
                          Clear Listen buffer
                        </button>
                      </div>
                    )}
                  </PerformanceInputState>
                </div>
                <div className="timeline-input-body">
                  <button
                    type="button"
                    className="timeline-key-map-toggle"
                    aria-expanded={showKeyMap}
                    onClick={() => setShowKeyMap(!showKeyMap)}
                  >
                    {usingDrumPads ? 'Pad map' : 'Key map & range'}
                  </button>
                  {inputDrums.length > 0 && (
                    <label>
                      <input
                        type="checkbox"
                        aria-label="Named drum pads"
                        checked={drumPadsEnabled}
                        onChange={(e) => {
                          setDrumPadsEnabled(e.target.checked)
                          if (e.target.checked) setShowKeyMap(true)
                          focusComputerPlaying()
                        }}
                      />{' '}
                      Named drum pads
                    </label>
                  )}
                  <PerformanceInputState input={performanceInput}>
                    {({ heldSourceIds }) =>
                      usingDrumPads ? (
                        <DrumPads
                          expanded={showKeyMap}
                          drums={inputDrums}
                          bank={drumPadPage}
                          setBank={setDrumPadPage}
                          held={heldSourceIds}
                          press={(source, pitch) =>
                            beginPerformanceNote(source, pitch, keyboardInputMode)
                          }
                          release={releaseComputerNote}
                          focus={focusComputerPlaying}
                        />
                      ) : (
                        <ComputerKeyboardRange
                          base={keyboardBase}
                          layout={keyboardLayout}
                          expanded={showKeyMap}
                          held={heldSourceIds}
                          setBase={setKeyboardBase}
                          setLayout={setKeyboardLayout}
                          press={(source, pitch) =>
                            beginPerformanceNote(source, pitch, keyboardInputMode)
                          }
                          release={releaseComputerNote}
                          focusPlaying={focusComputerPlaying}
                        />
                      )
                    }
                  </PerformanceInputState>
                  <div className="timeline-input-settings">
                    {keyboardInputMode !== 'audition' ? (
                      <span className="timeline-input-setting">
                        <span>{keyboardInputMode === 'record' ? 'Length' : 'Advance'}</span>
                        <strong>
                          {keyboardInputMode === 'record'
                            ? 'Held key'
                            : gridTicks > 0
                              ? `${gridTicks} ticks`
                              : `${drawBeats} beats`}
                        </strong>
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="timeline-input-statusbar">
                  <span className="timeline-input-target">
                    <span
                      aria-hidden="true"
                      className="timeline-swatch"
                      style={{
                        backgroundColor: TRACK_COLORS[(inputTrack ?? 0) % TRACK_COLORS.length]
                      }}
                    />
                    <strong>Part {inputTrack === null ? '—' : inputTrack + 1}</strong>
                    <span>
                      {inputVoiceLabel ??
                        (inputPart?.voice === null || inputPart?.voice === undefined
                          ? inputPart?.kind
                          : `Voice ${inputPart.voice}`)}
                    </span>
                  </span>
                  {midiInputs.length > 0 ? (
                    <span
                      className="timeline-input-midi"
                      title="These MIDI inputs play the input part at the velocity each key is struck. The sustain pedal holds notes, and lengthens what Step and Record write."
                    >
                      MIDI · {midiInputs.join(', ')}
                    </span>
                  ) : null}
                  <details className="timeline-input-help">
                    <summary>How this works</summary>
                    <div>
                      <p>
                        <strong>Input part</strong> chooses where your notes go. “Follow selection”
                        uses the focused part, selected note, or first part.
                      </p>
                      <p>
                        <strong>Listen</strong> plays the actual voicegroup instrument, including
                        percussion and key splits.
                      </p>
                      <p>
                        A connected <strong>MIDI keyboard</strong> plays too, at the velocity each
                        key is struck. The score has no pedal, so the sustain pedal lengthens the
                        notes it holds — in what you hear and in what Step and Record write.
                      </p>
                      <p>
                        <strong>Step</strong> enters chords at the cursor. <strong>Record</strong>{' '}
                        captures your timing and held lengths only while playback runs. A dashed
                        note is still joining the draft.
                      </p>
                      <p>
                        Captured notes join the next loop without interrupting the current pass.
                        Pause or replay also loads the latest score.
                      </p>
                    </div>
                  </details>
                </div>
              </div>
              {inputDrums.length > 0 && inputTrack !== null ? (
                <div
                  className="timeline-panel-page"
                  hidden={shownTab !== 'drums'}
                  role="tabpanel"
                  aria-label="Drums"
                >
                  <section className="timeline-drum-panel">
                    <div className="timeline-expression-controls">
                      <button
                        type="button"
                        aria-expanded={drumsOpen}
                        onClick={() => setDrumsOpen(!drumsOpen)}
                      >
                        Drum editor
                      </button>
                      <span>
                        Part {inputTrack + 1} · bar{' '}
                        {Math.floor(editCursorTick / (timeline.ticksPerBeat * beatsPerBar)) + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          moveEditCursorTo(
                            Math.max(0, editCursorTick - timeline.ticksPerBeat * beatsPerBar)
                          )
                        }
                      >
                        Previous drum bar
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          moveEditCursorTo(
                            Math.min(
                              timeline.loopTicks - 1,
                              editCursorTick + timeline.ticksPerBeat * beatsPerBar
                            )
                          )
                        }
                      >
                        Next drum bar
                      </button>
                    </div>
                    {drumsOpen ? (
                      <DrumGrid
                        key={`${timeline.arrangementKey ?? songId}:${inputTrack}`}
                        stopSignal={grooveStopSignal}
                        drums={inputDrums}
                        notes={timeline.notes.filter((n) => n.track === inputTrack)}
                        startTick={
                          Math.floor(editCursorTick / (timeline.ticksPerBeat * beatsPerBar)) *
                          timeline.ticksPerBeat *
                          beatsPerBar
                        }
                        ticksPerBar={timeline.ticksPerBeat * beatsPerBar}
                        ticksPerBeat={timeline.ticksPerBeat}
                        gridTicks={gridTicks}
                        busy={busy}
                        velocity={inputVelocity}
                        endTick={timeline.loopTicks}
                        replace={async (keys, hits, start, end, label) => {
                          const targets = timeline.notes.filter(
                            (n) =>
                              n.track === inputTrack &&
                              n.tick >= start &&
                              n.tick < end &&
                              (!keys || keys.includes(n.key))
                          )
                          const ids = new Set(targets.map((n) => n.eventId))
                          if (
                            timeline.notes.some((n) => ids.has(n.eventId) && !targets.includes(n))
                          ) {
                            setEditError(
                              'This drum command is shared outside the bar. Edit its pattern directly before replacing this row.'
                            )
                            return
                          }
                          const edits: BatchEdit[] = [
                            ...selectedEventNotes(targets, ids).map((n) => ({
                              operation: 'delete' as const,
                              source: n.source
                            })),
                            ...hits.map((n) => ({
                              operation: 'insert' as const,
                              track: inputTrack,
                              localTick: n.tick,
                              key: n.key,
                              velocity: n.velocity,
                              gateTicks: n.ticks
                            }))
                          ]
                          if (edits.length > 4096) {
                            setEditError(
                              'This drum pattern is too large for one edit. Work on a smaller range.'
                            )
                            return
                          }
                          if (edits.length) await commitEdit({ operation: 'batch', label, edits })
                        }}
                        listenGroove={(key, hits, start, end) => {
                          const stopSignal = grooveStopRef.current
                          let cancelled = false
                          let releasePatches = (): void => undefined
                          const returnTick = live.positionRef.current
                          live.pause()
                          void (async () => {
                            await refreshDeferredPlayback()
                            if (cancelled || !(await live.prepare()) || cancelled) return
                            if (hits) {
                              const originals = timeline.notes.filter(
                                (n) =>
                                  n.track === inputTrack &&
                                  n.key === key &&
                                  n.tick >= start &&
                                  n.tick < end
                              )
                              const ids = new Set(originals.map((n) => n.eventId))
                              if (
                                timeline.notes.some(
                                  (n) => ids.has(n.eventId) && !originals.includes(n)
                                )
                              ) {
                                setEditError(
                                  'This row shares commands outside the bar. Import it as an editable score before previewing its groove.'
                                )
                                return
                              }
                              releasePatches = patchAudioWhilePending(
                                originals.map((n, i) => ({
                                  eventId: n.eventId,
                                  deltaTicks: hits[i].tick - n.tick,
                                  velocity: hits[i].velocity,
                                  gateTicks: hits[i].ticks
                                }))
                              )
                            }
                            live.setLoopRange({ start, end })
                            await live.play({ tick: start })
                          })().catch((error) => setEditError(String(error)))
                          return () => {
                            cancelled = true
                            live.pause()
                            releasePatches()
                            live.setLoopRange(null)
                            if (grooveStopRef.current === stopSignal) live.seek(returnTick)
                          }
                        }}
                        audition={(key) => beginPerformanceNote(`drum:${key}`, key, 'audition')}
                        release={(key) => releaseComputerNote(`drum:${key}`)}
                      />
                    ) : null}
                  </section>
                </div>
              ) : null}
              {/* Kept mounted, hidden: the phrase shelf is held here. */}
              <div
                className="timeline-panel-page"
                hidden={shownTab !== 'arrange'}
                role="tabpanel"
                aria-label="Arrange"
              >
                <div className="timeline-arrange-loop">
                  <label className="interpolation-toggle" title="Whether the score itself repeats">
                    <input
                      checked={timeline.loops}
                      onChange={(event) =>
                        setScoreLoop(
                          timeline.loopLandingTick ?? 0,
                          timeline.loopTicks,
                          event.target.checked
                        )
                      }
                      type="checkbox"
                    />
                    <span>Score loop</span>
                  </label>
                  <label className="interpolation-toggle">
                    <span>Loop start</span>
                    <input
                      className="timeline-bar-input"
                      defaultValue={(timeline.loopLandingTick ?? 0) / timeline.ticksPerBeat}
                      disabled={!timeline.loops}
                      key={`loop-start-${timeline.loopLandingTick ?? 0}`}
                      min={0}
                      onBlur={(event) => {
                        const beats = Number(event.target.value)
                        if (!Number.isFinite(beats)) return
                        setScoreLoop(
                          Math.round(beats * timeline.ticksPerBeat),
                          timeline.loopTicks,
                          true
                        )
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                      }}
                      step={0.25}
                      type="number"
                    />
                  </label>
                  <label className="interpolation-toggle">
                    <span>Loop end</span>
                    <input
                      className="timeline-bar-input"
                      defaultValue={timeline.loopTicks / timeline.ticksPerBeat}
                      key={`loop-end-${timeline.loopTicks}`}
                      min={1 / timeline.ticksPerBeat}
                      onBlur={(event) => {
                        const beats = Number(event.target.value)
                        if (!Number.isFinite(beats)) return
                        setScoreLoop(
                          timeline.loopLandingTick ?? 0,
                          Math.round(beats * timeline.ticksPerBeat),
                          timeline.loops
                        )
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                      }}
                      step={0.25}
                      type="number"
                    />
                  </label>
                </div>
                <PhraseEditor
                  embedded
                  sectionHistory={sectionHistory}
                  pickSection={setPickedSection}
                  editSection={async (section, action, bar, mode) => {
                    try {
                      const edit = sectionMusicEdit(
                        timeline,
                        section,
                        action,
                        (bar - 1) * timeline.ticksPerBeat * beatsPerBar,
                        mode,
                        crypto.randomUUID()
                      )
                      const result = await commitEdit(
                        { operation: 'batch', label: edit.label, edits: edit.edits },
                        { sectionChange: edit.change }
                      )
                      if (result?.status !== 'ready') return false
                      setPickedSection(edit.change.after[0] ?? null)
                      moveEditCursorTo(
                        action === 'clear'
                          ? section.startTick
                          : (bar - 1) * timeline.ticksPerBeat * beatsPerBar
                      )
                      return true
                    } catch (error) {
                      setEditError(error instanceof Error ? error.message : String(error))
                      return false
                    }
                  }}
                  pickedSection={
                    sectionHistory.sections.find((s) => s.id === pickedSection?.id) ?? null
                  }
                  storageKey={timeline.arrangementKey ?? `${sessionId}:${songId}`}
                  ticksPerBar={timeline.ticksPerBeat * beatsPerBar}
                  songEnd={timeline.loopTicks}
                  selectTicks={(startTick, endTick) => {
                    const notes = timeline.notes.filter(
                      (n) => n.tick >= startTick && n.tick < endTick
                    )
                    setSelection({
                      noteEventIds: [...new Set(notes.map((n) => n.eventId))],
                      trackIds: [...new Set(notes.map((n) => n.track))],
                      timeRange: { startTick, endTick }
                    })
                    moveEditCursorTo(startTick)
                  }}
                  key={`${sessionId}:${songId}:${timeline.tracks.length}`}
                  bars={Math.ceil(timeline.loopTicks / (timeline.ticksPerBeat * beatsPerBar))}
                  currentPart={inputTrack}
                  busy={busy}
                  capture={(start, end, part) => {
                    const first = (start - 1) * timeline.ticksPerBeat * beatsPerBar
                    const last = Math.min(
                      timeline.loopTicks,
                      end * timeline.ticksPerBeat * beatsPerBar
                    )
                    const phrase = phraseClipboard(timeline.notes, first, last, part)
                    if (!phrase) return null
                    return {
                      ...phrase,
                      controls: captureAutomation(
                        timeline.controls,
                        timeline.tracks
                          .filter((t) => part === null || t.track === part)
                          .map((t) => t.track),
                        first,
                        last
                      )
                    }
                  }}
                  select={(start, end, part) => {
                    const first = (start - 1) * timeline.ticksPerBeat * beatsPerBar,
                      last = end * timeline.ticksPerBeat * beatsPerBar
                    const notes = timeline.notes.filter(
                      (n) => n.tick >= first && n.tick < last && (part === null || n.track === part)
                    )
                    setSelection({
                      noteEventIds: [...new Set(notes.map((n) => n.eventId))],
                      trackIds: [...new Set(notes.map((n) => n.track))],
                      timeRange: { startTick: first, endTick: last }
                    })
                    moveEditCursorTo(first)
                  }}
                  paste={async (phrase, bar, label, mode) => {
                    const target = (bar - 1) * timeline.ticksPerBeat * beatsPerBar
                    if (target + phrase.spanTicks > timeline.loopTicks) {
                      setEditError(
                        'Extend the score loop before copying this phrase beyond its end.'
                      )
                      return
                    }
                    try {
                      const tracks = new Set((phrase.controls ?? phrase.notes).map((n) => n.track))
                      const targets =
                        mode === 'replace'
                          ? timeline.notes.filter(
                              (n) =>
                                tracks.has(n.track) &&
                                n.tick >= target &&
                                n.tick < target + phrase.spanTicks
                            )
                          : []
                      const ids = new Set(targets.map((n) => n.eventId))
                      if (timeline.notes.some((n) => ids.has(n.eventId) && !targets.includes(n)))
                        throw new Error(
                          'Destination notes share commands outside this phrase. Import the song as an editable score before replacing them.'
                        )
                      const edits: BatchEdit[] = [
                        ...selectedEventNotes(targets, ids).map((n) => ({
                          operation: 'delete' as const,
                          source: n.source
                        })),
                        ...pasteAutomation(phrase, timeline.controls, target, timeline.loopTicks),
                        ...clipboardInsertions(phrase, target).map((n) => ({
                          operation: 'insert' as const,
                          ...n
                        }))
                      ]
                      if (edits.length > 4096) {
                        setEditError('Copy a smaller phrase: this edit exceeds 4096 events.')
                        return
                      }
                      const result = await commitEdit({ operation: 'batch', label, edits })
                      if (result?.status === 'ready') moveEditCursorTo(target)
                    } catch (error) {
                      setEditError(error instanceof Error ? error.message : String(error))
                    }
                  }}
                />
              </div>
              {panelOpen && shownTab === 'checks' ? (
                <div className="timeline-panel-page" role="tabpanel" aria-label="Checks">
                  {voiceCuts ? (
                    <p className="song-player-detail" aria-label="Predicted voice cuts">
                      {(() => {
                        const dropped = cutNotes.filter(({ cut }) => cut.dropped).length
                        const short = cutNotes.length - dropped
                        return cutNotes.length === 0
                          ? 'No note is lost to the voice limit'
                          : `${short} held note${short === 1 ? '' : 's'} cut short · ${dropped} never played (shaded in the score)`
                      })()}
                      {` · ${voiceCuts.tailCuts} release tails trimmed · predicted for ${voiceCuts.maxDirectSoundVoices} sampled voices, without playing`}
                    </p>
                  ) : null}
                  <CompositionChecks
                    embedded
                    checks={checkResult}
                    resetDiagnostics={live.resetDiagnostics}
                    voiceCuts={live.voiceCuts}
                    voiceReplacements={live.voiceReplacements}
                    beatsPerBar={beatsPerBar}
                    clippedSamples={live.clippedSamples}
                    outputPeak={live.outputPeak}
                    timeline={timeline}
                    ceiling={directSoundBudget}
                    clashes={clashes}
                    showTick={moveEditCursorTo}
                    select={(ids, tick) => {
                      setSelection({ noteEventIds: [...ids], trackIds: [], timeRange: null })
                      moveEditCursorTo(tick)
                      requestAnimationFrame(() => {
                        const scroll = scrollElement()
                        const note = scroll?.querySelector('.timeline-note--selected')
                        ;(note ?? scroll)?.scrollIntoView({ block: 'center', inline: 'nearest' })
                      })
                    }}
                  />
                </div>
              ) : null}
            </div>
          </section>
        </>
      ) : null}
    </section>
  )
}

/**
 * Held keys and the Listen buffer, for the few controls that show them.
 *
 * SongTimeline never subscribes to the input controller itself. If it did,
 * every key press and release would re-render the whole editor, and a fast
 * player's next key would wait on the main thread behind that render.
 */
function PerformanceInputState({
  input,
  children
}: {
  readonly input: PerformanceInputController
  readonly children: (snapshot: PerformanceInputSnapshot) => React.ReactNode
}): React.JSX.Element {
  const snapshot = useSyncExternalStore(input.subscribe, input.getSnapshot, input.getSnapshot)
  return <>{children(snapshot)}</>
}

/** Any external store's value, for a control that alone should follow it. */
function SourceState<T>({
  source,
  children
}: {
  readonly source: LiveValueSource<T>
  readonly children: (value: T) => React.ReactNode
}): React.JSX.Element {
  const value = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
  return <>{children(value)}</>
}

/**
 * Notes on their way into the score, drawn over it until their batch's reload.
 *
 * Only this layer re-renders as a take adds notes. It draws them as the roll
 * and the lanes do, so a note does not move when it becomes real.
 */
const PendingNotesLayer = React.memo(function PendingNotesLayer({
  store,
  geometry,
  zoom,
  rowHeight,
  mode,
  hidden
}: {
  readonly store: LiveValueSource<readonly PendingNote[]>
  readonly geometry: Geometry
  readonly zoom: number
  readonly rowHeight: number
  readonly mode: ViewMode
  readonly hidden: ReadonlySet<number>
}): React.JSX.Element | null {
  const notes = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  if (notes.length === 0) return null
  return (
    <g pointerEvents="none">
      {notes.map((note) => {
        if (hidden.has(note.track)) return null
        const fill = TRACK_COLORS[note.track % TRACK_COLORS.length]
        const opacity = 0.35 + (note.velocity / 127) * 0.65
        if (mode === 'roll') {
          return (
            <rect
              className="timeline-note timeline-note--pending"
              fill={fill}
              height={Math.max(2, rowHeight - KEY_MARGIN)}
              key={note.eventId}
              opacity={opacity}
              width={Math.max(4, note.ticks * zoom)}
              x={note.tick * zoom}
              y={(geometry.high - note.key) * rowHeight + KEY_MARGIN / 2}
            />
          )
        }
        const lane = geometry.visibleTracks.findIndex((track) => track.track === note.track)
        if (lane < 0) return null
        const track = geometry.visibleTracks[lane]
        const span = Math.max(1, track.highKey - track.lowKey)
        const top = lane * (LANE_HEIGHT + LANE_GAP)
        return (
          <rect
            className="timeline-note timeline-note--pending"
            fill={fill}
            height={3}
            key={note.eventId}
            opacity={opacity}
            width={Math.max(1.5, note.ticks * zoom)}
            x={note.tick * zoom}
            y={top + LANE_HEIGHT - 4 - ((note.key - track.lowKey) / span) * (LANE_HEIGHT - 10)}
          />
        )
      })}
    </g>
  )
})

/**
 * Where the engine will cut a held note short: the rest of the note after the
 * cut is hatched, with a mark where it stops. The prediction is the playback
 * code run without mixing (`predictSongVoiceCuts`), so this is what the game
 * does, not a rule of thumb about voice counts. It takes no pointer events, so
 * the note under it stays editable; selecting it says why in the Selection tab.
 */
const CutNotesLayer = React.memo(function CutNotesLayer({
  cuts,
  geometry,
  zoom,
  rowHeight,
  mode,
  hidden
}: {
  readonly cuts: readonly {
    readonly cut: SongVoiceCutsResult['cuts'][number]
    readonly note: TimelineNoteView
  }[]
  readonly geometry: Geometry
  readonly zoom: number
  readonly rowHeight: number
  readonly mode: ViewMode
  readonly hidden: ReadonlySet<number>
}): React.JSX.Element {
  return (
    <g className="timeline-cuts" pointerEvents="none">
      {cuts.map(({ cut, note }) => {
        if (hidden.has(note.track)) return null
        const end = note.tick + note.ticks
        let y: number
        let height: number
        if (mode === 'roll') {
          y = (geometry.high - note.key) * rowHeight + KEY_MARGIN / 2
          height = Math.max(2, rowHeight - KEY_MARGIN)
        } else {
          const lane = geometry.visibleTracks.findIndex((track) => track.track === note.track)
          if (lane < 0) return null
          const track = geometry.visibleTracks[lane]
          const span = Math.max(1, track.highKey - track.lowKey)
          const top = lane * (LANE_HEIGHT + LANE_GAP)
          y = top + LANE_HEIGHT - 4 - ((note.key - track.lowKey) / span) * (LANE_HEIGHT - 10)
          height = 3
        }
        const from = cut.dropped ? note.tick : cut.tick
        const x = from * zoom
        return (
          <g
            data-cut-note={cut.eventId}
            data-cut-tick={note.tick}
            data-cut-channel={cut.channel}
            key={`${cut.eventId}:${cut.tick}`}
          >
            <rect
              className="timeline-cut-rest"
              height={height}
              width={Math.max(2, (end - from) * zoom)}
              x={x}
              y={y}
            />
            <line className="timeline-cut-mark" x1={x} x2={x} y1={y - 2} y2={y + height + 2} />
          </g>
        )
      })}
    </g>
  )
})

/** The transport readout is the only React subtree that follows playback. */
const TransportPosition = React.memo(function TransportPosition({
  position,
  playing,
  fallbackTick,
  editCursorTick,
  ticksPerBeat,
  beatsPerBar
}: {
  readonly position: LiveValueSource<number>
  readonly playing: boolean
  readonly fallbackTick: number | null
  readonly editCursorTick: number
  readonly ticksPerBeat: number
  readonly beatsPerBar: number
}): React.JSX.Element {
  const liveTick = useSyncExternalStore(
    position.subscribe,
    position.getSnapshot,
    position.getSnapshot
  )
  const at = barAndBeat(
    playing ? liveTick : (fallbackTick ?? editCursorTick),
    ticksPerBeat,
    beatsPerBar
  )
  return (
    <span className="timeline-position">
      bar {at.bar} · beat {at.beat}
    </span>
  )
})

/** One isolated meter; level messages never enter SongTimeline's state. */
const LiveTrackMeter = React.memo(function LiveTrackMeter({
  levels,
  track,
  color,
  label
}: {
  readonly levels: LiveValueSource<readonly number[]>
  readonly track: number
  readonly color: string
  readonly label?: string
}): React.JSX.Element {
  const snapshot = useSyncExternalStore(levels.subscribe, levels.getSnapshot, levels.getSnapshot)
  return (
    <span className="timeline-meter" aria-hidden={label ? undefined : true} aria-label={label}>
      <span
        className="timeline-meter-fill"
        style={{
          backgroundColor: color,
          width: `${Math.min(100, (snapshot[track] ?? 0) * 140)}%`
        }}
      />
    </span>
  )
})

interface Geometry {
  readonly low: number
  readonly high: number
  readonly rows: number
  readonly rollHeight: number
  readonly laneHeight: number
  readonly visibleTracks: SongTimelineResult['tracks']
  readonly automation: readonly (typeof AUTOMATION_KINDS)[number][]
  readonly width: number
}

interface MemoizedRollProps {
  readonly timeline: SongTimelineResult
  readonly geometry: Geometry
  readonly hidden: ReadonlySet<number>
  readonly zoom: number
  readonly rowHeight: number
  readonly focusedTrack: number | null
  readonly beatsPerBar: number
  readonly gridTicks: number
  readonly selectedKeys: ReadonlySet<string>
  readonly showFocusedTrackContext: boolean
  readonly tickWindow: TickWindow
  readonly onPick: (
    note: TimelineNoteView,
    index: number,
    kind: DragKind,
    event: React.PointerEvent
  ) => void
}

/** The expensive SVG score survives unrelated transport and panel renders. */
function ScoreRoll(props: MemoizedRollProps): React.JSX.Element {
  const {
    timeline,
    geometry,
    hidden,
    zoom,
    rowHeight,
    focusedTrack,
    beatsPerBar,
    gridTicks,
    selectedKeys,
    showFocusedTrackContext,
    tickWindow,
    onPick
  } = props
  return renderRoll(timeline, geometry, hidden, zoom, tickWindow, {
    rowHeight,
    focusedTrack,
    beatsPerBar,
    gridTicks,
    showFocusedTrackContext,
    isSelected: (eventId) => selectedKeys.has(eventId),
    onPick
  })
}

const MemoizedRoll = React.memo(ScoreRoll)

interface MemoizedLanesProps {
  readonly timeline: SongTimelineResult
  readonly geometry: Geometry
  readonly zoom: number
  readonly levels: SongLevelsResult | null
  readonly tickWindow: TickWindow
}

function ScoreLanes(props: MemoizedLanesProps): React.JSX.Element {
  return renderLanes(props.timeline, props.geometry, props.zoom, props.levels, props.tickWindow)
}

const MemoizedLanes = React.memo(ScoreLanes)

/** Bar lines and tempo marks, shared by both views. */
function renderGrid(
  timeline: SongTimelineResult,
  height: number,
  zoom: number,
  beatsPerBar: number,
  gridTicks: number,
  tickWindow: TickWindow
): React.JSX.Element[] {
  const lines: React.JSX.Element[] = []
  const barTicks = timeline.ticksPerBeat * beatsPerBar
  const ticksInWindow = (step: number): number[] => {
    if (step <= 0) return []
    const ticks: number[] = []
    const first = Math.ceil(tickWindow.startTick / step) * step
    for (let tick = first; tick <= Math.min(timeline.loopTicks, tickWindow.endTick); tick += step) {
      ticks.push(tick)
    }
    return ticks
  }
  const bars = ticksInWindow(barTicks)
  const beats = ticksInWindow(timeline.ticksPerBeat).filter((tick) => tick % barTicks !== 0)

  // The snap grid is drawn faintest, then beats, then bars — so the eye reads
  // the metre first and the resolution only when it is looking for it.
  if (gridTicks > 0 && gridTicks * zoom > 3) {
    for (const tick of ticksInWindow(gridTicks)) {
      if (tick % timeline.ticksPerBeat === 0) continue
      const x = tick * zoom
      lines.push(
        <line
          className="timeline-subdivision"
          key={`sub-${tick}`}
          x1={x}
          x2={x}
          y1={0}
          y2={height}
        />
      )
    }
  }

  for (const tick of beats) {
    const x = tick * zoom
    lines.push(
      <line className="timeline-beat" key={`beat-${tick}`} x1={x} x2={x} y1={0} y2={height} />
    )
  }
  for (const tick of bars) {
    const x = tick * zoom
    lines.push(
      <line className="timeline-bar" key={`bar-${tick}`} x1={x} x2={x} y1={0} y2={height} />
    )
  }

  timeline.tempoChanges.forEach((change, index) => {
    if (change.tick < tickWindow.startTick || change.tick > tickWindow.endTick) return
    const x = change.tick * zoom
    lines.push(
      <line className="timeline-tempo" key={`tempo-${index}`} x1={x} x2={x} y1={0} y2={height}>
        <title>{`${change.beatsPerMinute} BPM at tick ${change.tick}`}</title>
      </line>
    )
  })
  return lines
}

/**
 * What a person needs to know before changing this note.
 *
 * Two things the piano roll cannot show by drawing a rectangle. A drum kit uses
 * the key to choose the drum, so transposing swaps the sound instead of moving
 * it up the scale — and a fixed-frequency voice ignores the key altogether. And
 * a note inside a called pattern sounds every time the pattern is called, so one
 * edit is heard many times over.
 *
 * Stated as facts rather than as obstacles: changing which drum plays is a
 * perfectly reasonable edit, and so is changing every repeat of a phrase. The
 * point is that neither should be a surprise.
 */
/** Why the engine cuts a note, in the words the Selection tab shows. */
function cutReason(
  cut: SongVoiceCutsResult['cuts'][number],
  maxDirectSoundVoices: number,
  ticksPerBar: number,
  ticksPerBeat: number
): string {
  const bar = Math.floor(cut.tick / ticksPerBar) + 1
  const beat = Math.floor((cut.tick % ticksPerBar) / ticksPerBeat) + 1
  const channel = ['square 1', 'square 2', 'wave', 'noise'][cut.channel]
  if (cut.dropped)
    return cut.channel < 0
      ? `The game never plays this note: all ${maxDirectSoundVoices} sampled voices are held by earlier parts, and the engine never takes one from an earlier part.`
      : `The game never plays this note: an earlier part is still holding the ${channel} channel.`
  const why =
    cut.channel < 0
      ? `the engine sounds at most ${maxDirectSoundVoices} sampled voices and part ${cut.incomingTrack + 1} needed one`
      : `part ${cut.incomingTrack + 1} takes the same ${channel} channel`
  return `The game cuts this note at bar ${bar} beat ${beat}: ${why}.`
}

function renderNoteWarnings(
  context: SongNoteContextResult | null,
  repeats: number,
  cut: string | null = null
): React.JSX.Element | null {
  const warnings: { readonly tone: string; readonly text: string }[] = []
  if (cut) warnings.push({ tone: 'warn', text: cut })

  if (context?.status === 'ready') {
    if (context.keyRole === 'percussion') {
      warnings.push({
        tone: 'warn',
        text:
          'This is a drum kit — the key picks which drum, not the pitch. ' +
          'Moving it up or down swaps the sound.'
      })
    } else if (context.keyRole === 'keySplit' && context.upOneEffect === 'instrument') {
      warnings.push({
        tone: 'warn',
        text: 'This voice is split across registers, and the next semitone crosses into another one.'
      })
    } else if (context.upOctaveEffect === 'instrument' && context.upOneEffect !== 'instrument') {
      warnings.push({
        tone: 'info',
        text: 'A semitone stays on this instrument, but an octave crosses into another.'
      })
    }

    if (context.fixedFrequency) {
      warnings.push({
        tone: 'warn',
        text: 'This voice plays at a fixed frequency, so transposing it changes nothing you can hear.'
      })
    }

    if (context.sharedWithTracks.length > 1) {
      warnings.push({
        tone: 'warn',
        text: `This command is shared with parts ${context.sharedWithTracks.join(', ')} — editing it changes all of them.`
      })
    }
  }

  if (repeats > 1) {
    warnings.push({
      tone: 'info',
      text: `This is one command inside a repeated pattern: editing it changes all ${repeats} playings.`
    })
  }

  if (warnings.length === 0) return null
  return (
    <ul className="timeline-note-warnings">
      {warnings.map((warning) => (
        <li
          className={`timeline-note-warning timeline-note-warning--${warning.tone}`}
          key={warning.text}
        >
          {warning.text}
        </li>
      ))}
    </ul>
  )
}

function renderRoll(
  timeline: SongTimelineResult,
  geometry: Geometry,
  hidden: ReadonlySet<number>,
  zoom: number,
  tickWindow: TickWindow,
  editing: {
    readonly rowHeight: number
    readonly focusedTrack: number | null
    readonly showFocusedTrackContext: boolean
    readonly beatsPerBar: number
    readonly gridTicks: number
    readonly isSelected: (eventId: string) => boolean
    readonly onPick: (
      note: TimelineNoteView,
      index: number,
      kind: DragKind,
      event: React.PointerEvent
    ) => void
  }
): React.JSX.Element {
  // A command inside a called pattern is one event heard at several ticks,
  // so the same identity can recur; repeats are numbered.
  const noteKeys = new Map<string, number>()
  return (
    <g>
      {Array.from({ length: geometry.rows }, (_, row) => {
        const pitch = geometry.high - row
        return (
          <rect
            className={BLACK_KEYS.has(pitch % 12) ? 'timeline-row--black' : 'timeline-row'}
            height={editing.rowHeight}
            key={pitch}
            width={geometry.width}
            x={0}
            y={row * editing.rowHeight}
          />
        )
      })}

      {renderGrid(
        timeline,
        geometry.rollHeight,
        zoom,
        editing.beatsPerBar,
        editing.gridTicks,
        tickWindow
      )}

      {editing.focusedTrack !== null && editing.showFocusedTrackContext
        ? timeline.notes.map((note, index) => {
            if (hidden.has(note.track)) return null
            if (
              trackFocusNoteRole(note.track, editing.focusedTrack, true) !== 'context' ||
              !noteIntersectsTickWindow(note, tickWindow)
            )
              return null
            const x = note.tick * zoom
            const y = (geometry.high - note.key) * editing.rowHeight + KEY_MARGIN / 2
            return (
              <rect
                className="timeline-note timeline-note--ghost"
                data-note-event={note.eventId}
              data-note-tick={note.tick}
                fill={TRACK_COLORS[note.track % TRACK_COLORS.length]}
                height={Math.max(2, editing.rowHeight - KEY_MARGIN)}
                key={`context-${index}`}
                pointerEvents="none"
                width={Math.max(4, note.ticks * zoom)}
                x={x}
                y={y}
              >
                <title>{`Context · Part ${note.track + 1} · ${noteName(note.key)} · tick ${note.tick}`}</title>
              </rect>
            )
          })
        : null}

      {timeline.notes.map((note, index) => {
        // Keyed by the note rather than its place in the list. A recorded
        // batch lands in the middle of the score, and index keys had React
        // rewrite every note after it — most of what a batch cost mid-take.
        const noteKey = `${note.eventId}@${note.track}:${note.tick}`
        const repeat = noteKeys.get(noteKey) ?? 0
        noteKeys.set(noteKey, repeat + 1)
        if (hidden.has(note.track)) return null
        if (
          trackFocusNoteRole(note.track, editing.focusedTrack, editing.showFocusedTrackContext) !==
          'active'
        )
          return null
        if (!noteIntersectsTickWindow(note, tickWindow)) return null
        const selected = editing.isSelected(note.eventId)
        const pending = note.eventId.startsWith('rapid:') || note.eventId.startsWith('optimistic:')

        const x = note.tick * zoom
        const y = (geometry.high - note.key) * editing.rowHeight + KEY_MARGIN / 2
        const width = Math.max(4, note.ticks * zoom)
        const hitWidth = Math.max(12, width)
        const resizeWidth = Math.min(8, Math.max(4, hitWidth * 0.3))
        const title = `Part ${note.track + 1} · ${noteName(note.key)} · tick ${note.tick} · ${note.ticks} ticks · velocity ${note.velocity}`

        return (
          <React.Fragment key={repeat === 0 ? noteKey : `${noteKey}#${repeat}`}>
            <rect
              className={`${
                selected
                  ? 'timeline-note timeline-note--selected'
                  : 'timeline-note timeline-note-hit timeline-note-hit--move'
              }${pending ? ' timeline-note--pending' : ''}`}
              aria-label={title}
              data-note={index}
              data-note-event={note.eventId}
              data-note-tick={note.tick}
              fill={TRACK_COLORS[note.track % TRACK_COLORS.length]}
              height={Math.max(2, editing.rowHeight - KEY_MARGIN)}
              onPointerDown={
                selected ? undefined : (event) => editing.onPick(note, index, 'move', event)
              }
              opacity={0.35 + (note.velocity / 127) * 0.65}
              // A transparent stroke enlarges the hit target without lying
              // about the note's duration or mounting a second rectangle.
              stroke={selected ? undefined : 'transparent'}
              strokeWidth={selected ? undefined : Math.max(4, hitWidth - width)}
              width={width}
              x={x}
              y={y}
            ></rect>
            {selected ? (
              <>
                <rect
                  className="timeline-note-hit timeline-note-hit--move"
                  aria-label={title}
              data-note={index}
              data-note-event={note.eventId}
              data-note-tick={note.tick}
                  fill="transparent"
                  height={Math.max(10, editing.rowHeight)}
                  onPointerDown={(event) => editing.onPick(note, index, 'move', event)}
                  width={Math.max(4, hitWidth - resizeWidth)}
                  x={x}
                  y={y - KEY_MARGIN / 2}
                >
                </rect>
                <rect
                  className="timeline-note-hit timeline-note-hit--resize"
                  aria-label={title}
              data-note={index}
              data-note-event={note.eventId}
              data-note-tick={note.tick}
                  fill="transparent"
                  height={Math.max(10, editing.rowHeight)}
                  onPointerDown={(event) => editing.onPick(note, index, 'resize', event)}
                  width={resizeWidth}
                  x={x + hitWidth - resizeWidth}
                  y={y - KEY_MARGIN / 2}
                />
              </>
            ) : null}
          </React.Fragment>
        )
      })}
    </g>
  )
}

/**
 * The arrangement view: one labelled lane per track.
 *
 * Each lane scales to its own pitch range, so a bass line and a piccolo both
 * fill their band. That makes contour and rhythm readable per part, at the cost
 * of pitches no longer being comparable between lanes — which is exactly the
 * trade the piano roll makes in reverse.
 */
function renderLanes(
  timeline: SongTimelineResult,
  geometry: Geometry,
  zoom: number,
  levels: SongLevelsResult | null,
  tickWindow: TickWindow
): React.JSX.Element {
  return (
    <g>
      {geometry.visibleTracks.map((track, index) => {
        const top = index * (LANE_HEIGHT + LANE_GAP)
        const color = TRACK_COLORS[track.track % TRACK_COLORS.length]
        const span = Math.max(1, track.highKey - track.lowKey)
        const notes = timeline.notes.filter(
          (note) => note.track === track.track && noteIntersectsTickWindow(note, tickWindow)
        )

        return (
          <g key={track.track}>
            <rect
              className="timeline-lane"
              height={LANE_HEIGHT}
              width={geometry.width}
              x={0}
              y={top}
            />
            {/* The track's loudness across the loop, behind its notes — which is
                how a DAW shows where a part is actually doing work. */}
            {(() => {
              const envelope = levels?.tracks.find((entry) => entry.track === track.track)
              if (!envelope || envelope.peaks.length === 0) return null
              const step = geometry.width / envelope.peaks.length
              const shape = envelope.peaks
                .map((peak, index) => {
                  const x = index * step
                  const height = Math.min(1, peak * 1.4) * (LANE_HEIGHT - 6)
                  return `${x},${top + LANE_HEIGHT - 3 - height}`
                })
                .join(' ')
              return (
                <polygon
                  className="timeline-loudness"
                  fill={color}
                  points={`${0},${top + LANE_HEIGHT - 3} ${shape} ${geometry.width},${top + LANE_HEIGHT - 3}`}
                />
              )
            })()}
            <rect
              className="timeline-lane-tab"
              height={LANE_HEIGHT}
              width={3}
              x={0}
              y={top}
              fill={color}
            />
            <text className="timeline-lane-name" x={10} y={top + 14}>
              {`${track.track + 1} · ${track.kind}`}
            </text>
            <text className="timeline-lane-detail" x={10} y={top + 26}>
              {`${noteName(track.lowKey)}–${noteName(track.highKey)} · ${track.density}/beat`}
            </text>

            {notes.map((note, noteIndex) => {
              const height = 3
              const pending =
                note.eventId.startsWith('rapid:') || note.eventId.startsWith('optimistic:')
              const y =
                top + LANE_HEIGHT - 4 - ((note.key - track.lowKey) / span) * (LANE_HEIGHT - 10)
              return (
                <rect
                  className={`timeline-note${pending ? ' timeline-note--pending' : ''}`}
                  fill={color}
                  height={height}
                  key={noteIndex}
                  data-note-event={note.eventId}
              data-note-tick={note.tick}
                  opacity={0.35 + (note.velocity / 127) * 0.65}
                  width={Math.max(1.5, note.ticks * zoom)}
                  x={note.tick * zoom}
                  y={y}
                >

                </rect>
              )
            })}
          </g>
        )
      })}

      {renderGrid(timeline, geometry.laneHeight, zoom, 4, 0, tickWindow)}
    </g>
  )
}

/**
 * Drags one size with the pointer, from `start`, growing with the pointer when
 * `sign` is 1 and against it when -1. `apply` runs on every move: the panel and
 * the parts column pass one that writes the element's style directly, so the
 * score is not re-rendered per frame, and `done` stores the size on release.
 */
function dragSize(
  event: React.PointerEvent<Element>,
  start: number,
  sign: 1 | -1,
  axis: 'x' | 'y',
  [min, max]: readonly [number, number],
  apply: (size: number) => void,
  done: (size: number) => void = apply
): void {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const target = event.currentTarget
  const origin = axis === 'x' ? event.clientX : event.clientY
  let size = start
  target.setPointerCapture(event.pointerId)
  const move = (moveEvent: Event): void => {
    const pointer = moveEvent as PointerEvent
    const at = axis === 'x' ? pointer.clientX : pointer.clientY
    size = Math.round(Math.max(min, Math.min(max, start + sign * (at - origin))))
    apply(size)
  }
  // A lost capture (another window, a button release the page never saw)
  // ends the drag too, keeping the size reached rather than a half-applied one.
  const ends = ['pointerup', 'pointercancel', 'lostpointercapture'] as const
  const end = (): void => {
    target.removeEventListener('pointermove', move)
    for (const type of ends) target.removeEventListener(type, end)
    done(size)
  }
  target.addEventListener('pointermove', move)
  for (const type of ends) target.addEventListener(type, end)
}

/**
 * Controller automation, one lane per kind.
 *
 * These are the fades and vibrato the sequencer already parses and the mixer
 * already applies, and they are otherwise invisible: a volume curve does not
 * appear anywhere in a note grid.
 */
function renderAutomation(
  timeline: SongTimelineResult,
  geometry: Geometry,
  zoom: number,
  tickWindow: TickWindow,
  offsetY: number,
  laneHeight: number,
  editing: {
    readonly onResize: (event: React.PointerEvent<SVGRectElement>) => void
    readonly activeKind: 'volume' | 'pan' | 'modulation' | 'bend' | null
    readonly activeTrack: number
    readonly onInsert: (
      kind: 'volume' | 'pan' | 'modulation' | 'bend',
      tick: number,
      value: number
    ) => void
    readonly busy: boolean
    readonly onChange: (control: TimelineControlView, value: number) => void
    readonly onSelect: (control: TimelineControlView) => void
    readonly onDelete: (control: TimelineControlView) => void
  }
): React.JSX.Element {
  return (
    <g>
      {geometry.automation.map((kind, laneIndex) => {
        const top = offsetY + LANE_GAP + laneIndex * (laneHeight + LANE_GAP)
        const { min, max } = automationRange(kind)
        const scale = (value: number): number =>
          top + laneHeight - ((value - min) / (max - min)) * (laneHeight - 4) - 2

        return (
          <g key={kind}>
            <rect
              className="timeline-automation"
              height={laneHeight}
              onPointerDown={(event) => {
                if (editing.busy || editing.activeKind !== kind || event.button !== 0) return
                event.stopPropagation()
                const bounds = event.currentTarget.getBoundingClientRect()
                const tick = (event.clientX - bounds.left) / zoom
                const ratio = Math.max(
                  0,
                  Math.min(1, 1 - (event.clientY - bounds.top - 2) / (laneHeight - 4))
                )
                editing.onInsert(kind, tick, min + ratio * (max - min))
              }}
              style={{ cursor: editing.activeKind === kind ? 'crosshair' : undefined }}
              width={geometry.width}
              x={0}
              y={top}
            />
            <text className="timeline-lane-name" x={10} y={top + 13}>
              {kind}
            </text>

            {geometry.visibleTracks.map((track) => {
              const allPoints = timeline.controls
                .filter((change) => change.kind === kind && change.track === track.track)
                .sort((left, right) => left.tick - right.tick)
              const before = allPoints.findLast((point) => point.tick <= tickWindow.startTick)
              const points = [
                ...(before ? [before] : []),
                ...allPoints.filter(
                  (point) => point.tick > tickWindow.startTick && point.tick <= tickWindow.endTick
                )
              ]
              if (points.length === 0) return null

              // Controllers hold their value until the next one, so the shape is
              // a staircase rather than a slope.
              let path = `M ${points[0].tick * zoom} ${scale(points[0].value)}`
              for (let index = 1; index < points.length; index += 1) {
                const x = points[index].tick * zoom
                path += ` H ${x} V ${scale(points[index].value)}`
              }
              path += ` H ${tickWindow.endTick * zoom}`

              return (
                <g key={track.track}>
                  <path
                    className="timeline-automation-line"
                    style={{ opacity: track.track === editing.activeTrack ? 1 : 0.3 }}
                    d={path}
                    stroke={TRACK_COLORS[track.track % TRACK_COLORS.length]}
                  />
                  {points.map((point, pointIndex) =>
                    track.track !== editing.activeTrack ||
                    point.tick < tickWindow.startTick ||
                    point.tick > tickWindow.endTick ? null : (
                      <AutomationPoint
                        key={`${point.tick}:${pointIndex}`}
                        x={point.tick * zoom}
                        value={point.value}
                        min={min}
                        max={max}
                        height={laneHeight - 4}
                        scale={scale}
                        color={TRACK_COLORS[track.track % TRACK_COLORS.length]}
                        label={`Part ${point.track + 1} · ${point.kind} · tick ${point.tick}`}
                        disabled={editing.busy || !point.source}
                        select={() => editing.onSelect(point)}
                        commit={(value) => editing.onChange(point, value)}
                        remove={() => editing.onDelete(point)}
                      />
                    )
                  )}
                </g>
              )
            })}
            {/* Drag a lane's bottom edge for room to shape a fade; all lanes share it. */}
            <rect
              aria-label="Automation lane height"
              className="timeline-lane-resize"
              height={6}
              onPointerDown={editing.onResize}
              width={geometry.width}
              y={top + laneHeight - 3}
            />
          </g>
        )
      })}
    </g>
  )
}
