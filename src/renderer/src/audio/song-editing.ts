import type { SongTimelineResult } from '@gen3/contracts'
import { HARDWARE_TIME_SCALE } from '@gen3/rom-audio'

/** Two computer-key rows arranged like the white and black keys of a piano. */
export const COMPUTER_KEY_SEMITONES: Readonly<Record<string, number>> = {
  KeyA: 0,
  KeyW: 1,
  KeyS: 2,
  KeyE: 3,
  KeyD: 4,
  KeyF: 5,
  KeyT: 6,
  KeyG: 7,
  KeyY: 8,
  KeyH: 9,
  KeyU: 10,
  KeyJ: 11,
  KeyK: 12
}

/** Resolves a physical computer key to a MIDI pitch, independent of keyboard layout. */
export function computerKeyboardPitch(code: string, octave: number): number | null {
  const semitone = COMPUTER_KEY_SEMITONES[code]
  if (semitone === undefined) return null
  const boundedOctave = Math.max(0, Math.min(8, Math.round(octave)))
  return Math.max(0, Math.min(127, (boundedOctave + 1) * 12 + semitone))
}

/**
 * The arithmetic behind the editing gestures.
 *
 * Kept apart from the component because it is the part that can be wrong in
 * ways a screenshot will not show: a snap that rounds the wrong way, a bar line
 * an eighth of a beat out, a channel clash nobody is warned about. All of it is
 * pure, so all of it is testable.
 */

/** A note command's address, as it crosses from the score to the editor. */
export interface NoteSourceRef {
  readonly blockOffset: number
  readonly eventIndex: number
}

export function sameSource(left: NoteSourceRef | null, right: NoteSourceRef | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.blockOffset === right.blockOffset &&
    left.eventIndex === right.eventIndex
  )
}

export function sourceKey(source: NoteSourceRef): string {
  return `${source.blockOffset}:${source.eventIndex}`
}

/** A command-level score change that can be shown before its ROM round trip. */
export interface OptimisticNotePatch {
  readonly eventId: string
  readonly remove?: boolean
  readonly deltaTicks?: number
  readonly key?: number
  readonly velocity?: number
  readonly ticks?: number
}

export interface OptimisticNoteInsertion {
  readonly eventId: string
  readonly track: number
  readonly tick: number
  readonly ticks: number
  readonly key: number
  readonly velocity: number
}

/**
 * Applies cheap note edits to the renderer's current authoritative snapshot.
 *
 * This is deliberately command-based: one pattern command may draw several
 * notes, and every one must move or disappear together. The main process still
 * verifies and replaces the result; this only removes interaction latency.
 */
export function patchTimelineNotes(
  timeline: SongTimelineResult,
  patches: readonly OptimisticNotePatch[]
): SongTimelineResult {
  if (timeline.status !== 'ready' || patches.length === 0) return timeline
  const byEvent = new Map<string, OptimisticNotePatch>()
  for (const patch of patches) {
    const previous = byEvent.get(patch.eventId)
    byEvent.set(
      patch.eventId,
      previous
        ? {
            eventId: patch.eventId,
            remove: previous.remove || patch.remove,
            deltaTicks: (previous.deltaTicks ?? 0) + (patch.deltaTicks ?? 0),
            key: patch.key ?? previous.key,
            velocity: patch.velocity ?? previous.velocity,
            ticks: patch.ticks ?? previous.ticks
          }
        : patch
    )
  }
  const notes = timeline.notes.flatMap((note) => {
    const patch = byEvent.get(note.eventId)
    if (!patch) return [note]
    if (patch.remove) return []
    return [
      {
        ...note,
        tick: Math.max(0, note.tick + (patch.deltaTicks ?? 0)),
        key: patch.key ?? note.key,
        velocity: patch.velocity ?? note.velocity,
        ticks: patch.ticks ?? note.ticks
      }
    ]
  })
  return { ...timeline, notes }
}

/** Adds not-yet-addressable notes to the visual score until IPC assigns real identities. */
export function insertTimelineNotes(
  timeline: SongTimelineResult,
  insertions: readonly OptimisticNoteInsertion[]
): SongTimelineResult {
  if (timeline.status !== 'ready' || insertions.length === 0) return timeline
  const notes = insertions.map((insertion, index) => {
    const track = timeline.tracks.find((candidate) => candidate.track === insertion.track)
    return {
      track: insertion.track,
      tick: Math.max(0, Math.round(insertion.tick)),
      ticks: Math.max(1, Math.round(insertion.ticks)),
      key: Math.max(0, Math.min(127, Math.round(insertion.key))),
      velocity: Math.max(1, Math.min(127, Math.round(insertion.velocity))),
      voice: track?.voice ?? track?.voices[0] ?? 0,
      eventId: insertion.eventId,
      // Negative synthetic addresses can never collide with ROM offsets and
      // are replaced before they are allowed to become edit targets.
      source: { blockOffset: -1, eventIndex: index }
    }
  })
  return {
    ...timeline,
    notes: [...timeline.notes, ...notes].sort(
      (left, right) => left.tick - right.tick || left.track - right.track || left.key - right.key
    )
  }
}

/** The complete selection vocabulary, independent of any one piano-roll gesture. */
export interface ScoreSelection {
  readonly noteEventIds: readonly string[]
  readonly trackIds: readonly number[]
  readonly timeRange: { readonly startTick: number; readonly endTick: number } | null
}

export type SelectionMode = 'replace' | 'add' | 'subtract'

export function emptyScoreSelection(): ScoreSelection {
  return { noteEventIds: [], trackIds: [], timeRange: null }
}

/**
 * Two selections as one: every note, every part, and the span covering both.
 * A take's batches are gathered this way and selected once it stops.
 */
export function joinScoreSelections(
  left: ScoreSelection | null,
  right: ScoreSelection | null
): ScoreSelection | null {
  if (!left || !right) return left ?? right
  const ranges = [left.timeRange, right.timeRange].filter((range) => range !== null)
  return {
    noteEventIds: [...new Set([...left.noteEventIds, ...right.noteEventIds])],
    trackIds: [...new Set([...left.trackIds, ...right.trackIds])].sort((a, b) => a - b),
    timeRange: ranges.length
      ? {
          startTick: Math.min(...ranges.map((range) => range.startTick)),
          endTick: Math.max(...ranges.map((range) => range.endTick))
        }
      : null
  }
}

function tracksForSelection(
  eventIds: readonly string[],
  notes: SongTimelineResult['notes']
): readonly number[] {
  const selected = new Set(eventIds)
  return [
    ...new Set(notes.filter((note) => selected.has(note.eventId)).map((note) => note.track))
  ].sort((left, right) => left - right)
}

/** Applies replace/add/subtract semantics and derives the tracks involved. */
export function changeNoteSelection(
  current: ScoreSelection,
  candidates: readonly string[],
  notes: SongTimelineResult['notes'],
  mode: SelectionMode,
  timeRange: ScoreSelection['timeRange'] = null
): ScoreSelection {
  const next = new Set(mode === 'replace' ? [] : current.noteEventIds)
  for (const eventId of candidates) {
    if (mode === 'subtract') next.delete(eventId)
    else next.add(eventId)
  }
  const noteEventIds = [...next]
  return {
    noteEventIds,
    trackIds: tracksForSelection(noteEventIds, notes),
    timeRange: mode === 'replace' ? timeRange : (timeRange ?? current.timeRange)
  }
}

/** Keeps selection identities through a score reload and re-derives its tracks. */
export function retainScoreSelection(
  selection: ScoreSelection,
  notes: SongTimelineResult['notes']
): ScoreSelection {
  const available = new Set(notes.map((note) => note.eventId))
  const noteEventIds = selection.noteEventIds.filter((eventId) => available.has(eventId))
  return {
    noteEventIds,
    trackIds: tracksForSelection(noteEventIds, notes),
    timeRange: selection.timeRange
  }
}

/** Keeps only the selected commands that belong to one focused part. */
export function selectionForTrack(
  selection: ScoreSelection,
  notes: SongTimelineResult['notes'],
  track: number
): ScoreSelection {
  const eventIdsOnTrack = new Set(
    notes.filter((note) => note.track === track).map((note) => note.eventId)
  )
  return changeNoteSelection(
    emptyScoreSelection(),
    selection.noteEventIds.filter((eventId) => eventIdsOnTrack.has(eventId)),
    notes,
    'replace'
  )
}

export type TrackFocusNoteRole = 'active' | 'context' | 'hidden'

/** Whether a note is editable, ghost context, or absent in a track-focus lens. */
export function trackFocusNoteRole(
  track: number,
  focusedTrack: number | null,
  showContext: boolean
): TrackFocusNoteRole {
  if (focusedTrack === null || track === focusedTrack) return 'active'
  return showContext ? 'context' : 'hidden'
}

export interface NoteMarquee {
  readonly startTick: number
  readonly endTick: number
  readonly lowKey: number
  readonly highKey: number
}

/** Selects every visible note rectangle intersecting a marquee, once per command. */
export function notesInMarquee(
  notes: SongTimelineResult['notes'],
  marquee: NoteMarquee,
  visibleTracks: ReadonlySet<number>
): readonly string[] {
  const startTick = Math.min(marquee.startTick, marquee.endTick)
  const endTick = Math.max(marquee.startTick, marquee.endTick)
  const lowKey = Math.min(marquee.lowKey, marquee.highKey)
  const highKey = Math.max(marquee.lowKey, marquee.highKey)
  const selected = new Set<string>()
  for (const note of notes) {
    if (!visibleTracks.has(note.track) || note.key < lowKey || note.key > highKey) continue
    if (note.tick >= endTick || note.tick + note.ticks <= startTick) continue
    selected.add(note.eventId)
  }
  return [...selected]
}

export interface ScoreClipboardNote {
  readonly track: number
  readonly offsetTick: number
  readonly key: number
  readonly velocity: number
  readonly ticks: number
}

export interface ScoreClipboard {
  readonly anchorTick: number
  readonly spanTicks: number
  readonly notes: readonly ScoreClipboardNote[]
}

/** A command-level note selection normalized around its first onset. */
export function scoreClipboardOf(notes: readonly TimelineClipboardNote[]): ScoreClipboard | null {
  if (notes.length === 0) return null
  const anchorTick = Math.min(...notes.map((note) => note.tick))
  const endTick = Math.max(...notes.map((note) => note.tick + note.ticks))
  return {
    anchorTick,
    spanTicks: Math.max(1, endTick - anchorTick),
    notes: notes
      .map((note) => ({
        track: note.track,
        offsetTick: note.tick - anchorTick,
        key: note.key,
        velocity: note.velocity,
        ticks: note.ticks
      }))
      .sort((left, right) =>
        left.offsetTick !== right.offsetTick
          ? left.offsetTick - right.offsetTick
          : left.track - right.track || left.key - right.key
      )
  }
}

interface TimelineClipboardNote {
  readonly track: number
  readonly tick: number
  readonly ticks: number
  readonly key: number
  readonly velocity: number
}

export interface ClipboardInsertion {
  readonly track: number
  readonly localTick: number
  readonly key: number
  readonly velocity: number
  readonly gateTicks: number
}

/** Materializes a normalized clipboard at an absolute score tick. */
export function clipboardInsertions(
  clipboard: ScoreClipboard,
  targetTick: number
): readonly ClipboardInsertion[] {
  const at = Math.max(0, Math.round(targetTick))
  return clipboard.notes.map((note) => ({
    track: note.track,
    localTick: at + note.offsetTick,
    key: note.key,
    velocity: note.velocity,
    gateTicks: note.ticks
  }))
}

/** Places Duplicate immediately after the selected phrase, aligned to the working grid. */
export function duplicateTick(clipboard: ScoreClipboard, gridTicks: number): number {
  const distance =
    gridTicks > 0
      ? Math.max(gridTicks, Math.ceil(clipboard.spanTicks / gridTicks) * gridTicks)
      : clipboard.spanTicks
  return clipboard.anchorTick + distance
}

/** One visible representative for each selected command, even when a pattern repeats it. */
export function selectedEventNotes(
  notes: SongTimelineResult['notes'],
  selectedEventIds: ReadonlySet<string>
): SongTimelineResult['notes'] {
  const unique = new Map<string, SongTimelineResult['notes'][number]>()
  for (const note of notes) {
    if (selectedEventIds.has(note.eventId) && !unique.has(note.eventId)) {
      unique.set(note.eventId, note)
    }
  }
  return [...unique.values()]
}

export interface SelectionSummary {
  readonly count: number
  readonly tracks: readonly number[]
  readonly key: number | null
  readonly tick: number | null
  readonly ticks: number | null
  readonly velocity: number | null
  readonly earliestTick: number
  readonly latestEndTick: number
}

interface SelectionSummaryNote {
  readonly track: number
  readonly tick: number
  readonly ticks: number
  readonly key: number
  readonly velocity: number
}

function commonValue(
  notes: readonly SelectionSummaryNote[],
  read: (note: SelectionSummaryNote) => number
): number | null {
  if (notes.length === 0) return null
  const first = read(notes[0]!)
  return notes.every((note) => read(note) === first) ? first : null
}

/** Exact and mixed values for the compact selection inspector. */
export function summarizeSelection(notes: readonly SelectionSummaryNote[]): SelectionSummary {
  return {
    count: notes.length,
    tracks: [...new Set(notes.map((note) => note.track))].sort((left, right) => left - right),
    key: commonValue(notes, (note) => note.key),
    tick: commonValue(notes, (note) => note.tick),
    ticks: commonValue(notes, (note) => note.ticks),
    velocity: commonValue(notes, (note) => note.velocity),
    earliestTick: notes.length === 0 ? 0 : Math.min(...notes.map((note) => note.tick)),
    latestEndTick: notes.length === 0 ? 0 : Math.max(...notes.map((note) => note.tick + note.ticks))
  }
}

/** Keeps the musical point under the pointer stationary while zooming. */
export function scrollLeftAfterZoom(
  scrollLeft: number,
  pointerOffset: number,
  currentZoom: number,
  nextZoom: number
): number {
  const tick = (Math.max(0, scrollLeft) + Math.max(0, pointerOffset)) / Math.max(0.01, currentZoom)
  return Math.max(0, tick * Math.max(0.01, nextZoom) - Math.max(0, pointerOffset))
}

export interface TickWindow {
  readonly startTick: number
  readonly endTick: number
}

/**
 * A buffered, quantized render window for a horizontally scrolling score.
 *
 * It spans roughly four viewports and advances in half-viewport buckets. That
 * means ordinary scrolling does not ask React for a new note tree every frame,
 * while fast scrollbar jumps still land inside mounted musical content.
 */
export function tickWindowForViewport(
  scrollLeft: number,
  clientWidth: number,
  zoom: number,
  loopTicks: number
): TickWindow {
  const width = Math.max(1, clientWidth)
  const scale = Math.max(0.01, zoom)
  const bucket = Math.max(256, width / 2)
  const anchor = Math.floor(Math.max(0, scrollLeft) / bucket) * bucket
  return {
    startTick: Math.max(0, Math.floor((anchor - width) / scale)),
    endTick: Math.max(
      0,
      Math.min(Math.max(0, loopTicks), Math.ceil((anchor + bucket + width * 2) / scale))
    )
  }
}

export function noteIntersectsTickWindow(
  note: { readonly tick: number; readonly ticks: number },
  window: TickWindow
): boolean {
  return note.tick < window.endTick && note.tick + Math.max(1, note.ticks) > window.startTick
}

/** Keeps a selection across a reload, dropping only commands that were deleted. */
export function retainEventSelection(
  selectedEventIds: readonly string[],
  notes: SongTimelineResult['notes']
): readonly string[] {
  const available = new Set(notes.map((note) => note.eventId))
  return selectedEventIds.filter((eventId) => available.has(eventId))
}

/**
 * Snap resolutions, in ticks, against MP2K's 24-tick beat.
 *
 * A triplet eighth is 8 ticks and a straight sixteenth is 6, so both divide the
 * beat exactly — which is why the engine's resolution is 24 rather than a power
 * of two, and why offering only halves would make swung and triplet music
 * unquantisable.
 */
export const GRID_CHOICES: readonly { readonly label: string; readonly ticks: number }[] = [
  { label: 'Off', ticks: 0 },
  { label: '1 bar', ticks: 96 },
  { label: '1/2', ticks: 48 },
  { label: '1/4', ticks: 24 },
  { label: '1/8', ticks: 12 },
  { label: '1/8 triplet', ticks: 8 },
  { label: '1/16', ticks: 6 },
  { label: '1/16 triplet', ticks: 4 },
  { label: '1/32', ticks: 3 },
  { label: 'Tick', ticks: 1 }
]

/**
 * Note lengths, as fractions of a bar written the way musicians say them.
 *
 * Offered as named values rather than only as a drag, because "make this a
 * quarter note" is a decision with an exact answer — and dragging an edge to
 * hit it precisely is a test of aim rather than of musicianship.
 */
export const LENGTH_CHOICES: readonly { readonly label: string; readonly beats: number }[] = [
  { label: '1/16', beats: 0.25 },
  { label: '1/8', beats: 0.5 },
  { label: '1/8.', beats: 0.75 },
  { label: '1/4', beats: 1 },
  { label: '1/4.', beats: 1.5 },
  { label: '1/2', beats: 2 },
  { label: '1/2.', beats: 3 },
  { label: '1 bar', beats: 4 }
]

/** Rounds a tick to the nearest grid line, or leaves it alone when off. */
export function snapTick(tick: number, gridTicks: number): number {
  if (gridTicks <= 0) return Math.max(0, Math.round(tick))
  return Math.max(0, Math.round(tick / gridTicks) * gridTicks)
}

/**
 * Moves a tick part of the way to its grid line: 1 lands on it, 0.5 halves
 * the distance. Below 1 a played part keeps some of its push and drag, which is
 * the point of quantising a performance rather than redrawing it.
 */
export function quantiseTick(tick: number, gridTicks: number, strength: number): number {
  return Math.max(0, Math.round(tick + (snapTick(tick, gridTicks) - tick) * strength))
}

/**
 * Bar and beat lines for the ruler.
 *
 * The metre is supplied rather than guessed. Emerald has pieces in 3/4 and 6/8
 * as well as 4/4, and there is no reliable way to read a time signature out of
 * an MP2K track — the format does not record one. Drawing four-beat bars over a
 * waltz would be worse than drawing none.
 */
export function gridLines(
  loopTicks: number,
  ticksPerBeat: number,
  beatsPerBar: number
): { readonly bars: readonly number[]; readonly beats: readonly number[] } {
  const bars: number[] = []
  const beats: number[] = []
  if (ticksPerBeat <= 0 || loopTicks <= 0) return { bars, beats }

  const perBar = Math.max(1, Math.round(beatsPerBar)) * ticksPerBeat
  for (let tick = 0; tick <= loopTicks; tick += ticksPerBeat) {
    if (tick % perBar === 0) bars.push(tick)
    else beats.push(tick)
  }
  return { bars, beats }
}

/** Bar and beat numbers for a tick, both counting from one as musicians do. */
export function barAndBeat(
  tick: number,
  ticksPerBeat: number,
  beatsPerBar: number
): { readonly bar: number; readonly beat: number } {
  const perBar = Math.max(1, Math.round(beatsPerBar))
  const beatIndex = Math.floor(tick / Math.max(1, ticksPerBeat))
  return { bar: Math.floor(beatIndex / perBar) + 1, beat: (beatIndex % perBar) + 1 }
}

export interface ChannelClash {
  /** The hardware channel, or 'sampled' for the software-mixed voices. */
  readonly channel: string
  /** How many notes sound together at the worst point. */
  readonly worst: number
  /** How many the hardware actually has. */
  readonly capacity: number
  readonly atTick: number
  readonly tracks: readonly number[]
}

/** Each CGB channel is one oscillator; the sampled voices are mixed in software. */
const CHANNEL_CAPACITY: Readonly<Record<string, number>> = {
  square1: 1,
  square2: 1,
  wave: 1,
  noise: 1,
  // The engine's channel array. What a game actually mixes is its own
  // m4aSoundMode budget, which callers pass when they know it.
  directSound: 12
}

/**
 * Where the song asks for more voices than the hardware has.
 *
 * The four CGB channels are single oscillators: two notes on `square1` at once
 * is not a chord, it is one note cutting the other off. Two *tracks* sharing a
 * channel collide just as surely as two notes on one track, which is why this
 * groups by channel rather than by track.
 *
 * Reported rather than prevented — the original music does this deliberately in
 * places, and the engine's note-stealing is part of how it sounds.
 */
export function channelClashes(
  timeline: SongTimelineResult,
  /**
   * The ROM's sampled-voice budget (5 in Emerald). A chord that takes the
   * song past it plays with notes stolen, in the game and in playback here.
   */
  directSoundBudget?: number | null
): readonly ChannelClash[] {
  if (timeline.status !== 'ready') return []
  const capacityOf = (channel: string): number =>
    channel === 'directSound' && directSoundBudget
      ? Math.max(1, Math.round(directSoundBudget))
      : CHANNEL_CAPACITY[channel]!

  const channelOf = new Map(timeline.tracks.map((track) => [track.track, track.kind]))
  const byChannel = new Map<string, { tick: number; end: number; track: number }[]>()

  for (const note of timeline.notes) {
    const channel = channelOf.get(note.track)
    if (!channel || !(channel in CHANNEL_CAPACITY)) continue
    const list = byChannel.get(channel) ?? []
    list.push({ tick: note.tick, end: note.tick + note.ticks, track: note.track })
    byChannel.set(channel, list)
  }

  const clashes: ChannelClash[] = []
  for (const [channel, notes] of byChannel) {
    const capacity = capacityOf(channel)
    let worst = 0
    let atTick = 0
    let tracks: number[] = []

    // Sweeping the onsets is enough: the most notes ever sounding together
    // begins at one of them. One pass in onset order, keeping only what is
    // still sounding; comparing every note with every other cost a recorded
    // batch 20 ms of main thread on a long song, mid-take.
    notes.sort((left, right) => left.tick - right.tick)
    const sounding: (typeof notes)[number][] = []
    for (let index = 0; index < notes.length;) {
      const tick = notes[index]!.tick
      let kept = 0
      for (const other of sounding) if (other.end > tick) sounding[kept++] = other
      sounding.length = kept
      for (; index < notes.length && notes[index]!.tick === tick; index++) {
        if (notes[index]!.end > tick) sounding.push(notes[index]!)
      }
      if (sounding.length > worst) {
        worst = sounding.length
        atTick = tick
        tracks = [...new Set(sounding.map((entry) => entry.track))].sort((a, b) => a - b)
      }
    }

    if (worst > capacity) clashes.push({ channel, worst, capacity, atTick, tracks })
  }
  return clashes.sort((left, right) => right.worst - left.worst)
}

/**
 * How far a drag moves a note, in ticks and semitones.
 *
 * Snapping is applied to the note's resulting position rather than to the
 * distance dragged, so a note that started off the grid lands *on* it instead
 * of staying off it by the same amount.
 */
export function dragResult(
  startTick: number,
  startKey: number,
  deltaX: number,
  deltaY: number,
  zoom: number,
  rowHeight: number,
  gridTicks: number
): { readonly tick: number; readonly key: number } {
  const rawTick = startTick + deltaX / Math.max(0.01, zoom)
  return {
    tick: snapTick(rawTick, gridTicks),
    key: Math.max(0, Math.min(127, startKey - Math.round(deltaY / rowHeight)))
  }
}

/**
 * Where the playhead should sit, given where the synthesiser has got to.
 *
 * The worklet renders into a buffer the device has not played yet, so its idea
 * of "now" runs ahead of what anyone can hear — by a few milliseconds on a good
 * machine and by rather more on a busy one. Drawing its raw position puts the
 * line ahead of the music, which is read as the player being out of time with
 * itself rather than as latency.
 *
 * Pulling it back by the output latency is the whole correction. Tempo decides
 * how far that is in ticks, so a fast piece needs a bigger adjustment than a
 * slow one for the same delay.
 */
export function heardTick(
  reportedTick: number,
  latencySeconds: number,
  beatsPerMinute: number,
  ticksPerBeat: number
): number {
  // The console's pace: the written tempo stretched by HARDWARE_TIME_SCALE.
  const ticksPerSecond =
    (Math.max(1, beatsPerMinute) * Math.max(1, ticksPerBeat)) / 60 / HARDWARE_TIME_SCALE
  return Math.max(0, reportedTick - Math.max(0, latencySeconds) * ticksPerSecond)
}

/** The tempo in force at one score position. */
export function tempoAtTick(
  tick: number,
  changes: readonly { readonly tick: number; readonly beatsPerMinute: number }[]
): number {
  let tempo = changes[0]?.beatsPerMinute ?? 150
  for (const change of changes) {
    if (change.tick > tick) break
    tempo = change.beatsPerMinute
  }
  return tempo
}

/**
 * Places a live key gesture where it was heard, optionally on the edit grid.
 *
 * The worklet position leads the speakers, and a nearest-grid quantise may land
 * exactly on the loop end. A looping score wraps that position to its landing;
 * a one-shot score keeps it inside the final editable tick.
 */
export function playbackCaptureTick(
  reportedTick: number,
  latencySeconds: number,
  tempoChanges: readonly { readonly tick: number; readonly beatsPerMinute: number }[],
  ticksPerBeat: number,
  gridTicks: number,
  loopTicks: number,
  loops: boolean,
  loopLandingTick: number | null
): number {
  const heard = heardTick(
    reportedTick,
    latencySeconds,
    tempoAtTick(reportedTick, tempoChanges),
    ticksPerBeat
  )
  const captured = snapTick(heard, gridTicks)
  if (loopTicks <= 0 || captured < loopTicks) return captured
  return loops ? Math.max(0, loopLandingTick ?? 0) : Math.max(0, loopTicks - 1)
}

/** Length between a captured note-on and note-off, including one loop wrap. */
export function playbackCaptureGate(
  startTick: number,
  endTick: number,
  loopTicks: number,
  loops: boolean,
  loopLandingTick: number | null,
  wrapped: boolean
): number {
  if (!wrapped) return Math.max(1, endTick - startTick)
  if (!loops || loopTicks <= startTick) return 1
  const landing = Math.max(0, loopLandingTick ?? 0)
  const afterLanding = Math.max(0, endTick - landing)
  return Math.max(1, loopTicks - startTick + afterLanding)
}
