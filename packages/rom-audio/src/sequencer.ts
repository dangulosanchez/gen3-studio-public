import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { readSongHeader, type SongHeader } from './song'
import { MP2K_COMMAND, XCMD, readTrack } from './track'

/** MP2K advances one tick per frame at the GBA's refresh rate. */
export const MP2K_TICKS_PER_BEAT = 24

/** The GBA's refresh rate: 16 777 216 cycles a second over 280 896 a frame, 59.7275 Hz. */
export const GBA_FRAME_RATE = 16_777_216 / 280_896

/**
 * Seconds the console takes over what the written tempo says, 1.00456.
 *
 * The engine advances `tempo / 150` ticks a frame — 24 ticks a beat as if
 * frames came 60 a second — and they come 59.7275 a second, so every song
 * plays 0.454% under its written tempo. Measured against the game in mGBA:
 * 409 ms late after 90 s, on every song (docs/research/audio-parity-2026-10-03).
 */
export const HARDWARE_TIME_SCALE = 60 / GBA_FRAME_RATE

/**
 * How deep pattern calls may nest.
 *
 * `ply_patt` refuses to push a fourth level and ends the track instead, so a
 * deeper stack would play music the engine never would.
 */
const MAXIMUM_PATTERN_DEPTH = 3

/** How long a tie is held when its track ends without closing it. */
const UNCLOSED_TIE_TICKS = MP2K_TICKS_PER_BEAT * 4

export interface ScheduledNote {
  readonly track: number
  readonly startTick: number
  readonly gateTicks: number
  readonly key: number
  readonly velocity: number
  readonly voice: number
  /** Track volume when the note began. Live changes arrive as control changes. */
  readonly trackVolume: number
  /** -64 (hard left) to 63 (hard right), when the note began. */
  readonly pan: number
  /** True for notes started by `TIE` and closed by an `EOT`. */
  readonly tied: boolean
  /**
   * The command that produced this note, so an editor can reach it.
   *
   * A pattern called four times yields four scheduled notes from one command,
   * and there is no other way back: the piano roll shows the performance, while
   * editing has to change the score. Anything edited through this address
   * changes every repetition, which is what the format actually means.
   */
  readonly source: NoteSource
}

/**
 * The block offset of a note that came from nowhere in the ROM.
 *
 * Imported and previewed songs are built in memory, so their notes have no
 * command to edit. Naming that explicitly stops an editor from mistaking offset
 * zero for a real address.
 */
export const SYNTHETIC_BLOCK = -1

/** A note command's address: which linear block, and where inside it. */
export interface NoteSource {
  /** ROM offset of the block being walked — a track head or a pattern body. */
  readonly blockOffset: number
  /** Index into that block's event list. */
  readonly eventIndex: number
}

export interface TempoChange {
  readonly tick: number
  readonly beatsPerMinute: number
}

/**
 * A volume or pan change, kept separately from notes.
 *
 * MP2K applies these to whatever is already sounding, so a fade is written as
 * one note followed by a stream of volume commands. Folding them into the note
 * that happened to be playing would silently drop every fade in the game.
 */
export type ControlKind =
  | 'volume'
  | 'pan'
  | 'bend'
  | 'bendRange'
  | 'modulation'
  | 'modulationType'
  | 'lfoSpeed'
  | 'lfoDelay'
  | 'tune'
  | 'echoVolume'
  | 'echoLength'
  /** `PRIO`: the track's claim on a channel when the engine runs out of them. */
  | 'priority'

export interface ControlChange {
  readonly track: number
  readonly tick: number
  readonly kind: ControlKind
  readonly value: number
  /** The MP2K command that produced this point; absent only for synthetic songs. */
  readonly source?: NoteSource
}

/** Which controller each parameter command byte drives. */
const PARAMETER_KINDS: Readonly<Record<number, ControlKind>> = {
  [MP2K_COMMAND.bend]: 'bend',
  [MP2K_COMMAND.bendRange]: 'bendRange',
  [MP2K_COMMAND.modulation]: 'modulation',
  [MP2K_COMMAND.modulationType]: 'modulationType',
  [MP2K_COMMAND.lfoSpeed]: 'lfoSpeed',
  [MP2K_COMMAND.lfoDelay]: 'lfoDelay',
  [MP2K_COMMAND.tune]: 'tune',
  [MP2K_COMMAND.priority]: 'priority'
}

/** Where one track's `GOTO` sent it back, and when. */
export interface TrackLoop {
  readonly track: number
  /** Tick the jump was taken at — the end of that track's first traversal. */
  readonly atTick: number
  /** Tick the jump landed on, converted from its target offset. */
  readonly toTick: number | null
}

export interface SequencedSong {
  readonly header: SongHeader
  readonly notes: readonly ScheduledNote[]
  readonly tempoChanges: readonly TempoChange[]
  readonly controlChanges: readonly ControlChange[]
  readonly lengthTicks: number
  readonly trackCount: number
  /** True when a track looped back rather than ending. */
  readonly loops: boolean
  /** Tick the first loop jumped from, for a player that wants to repeat. */
  readonly loopStartTick: number | null
  /**
   * Each track's first loop jump.
   *
   * Sequencing runs to `maximumTicks`, which for a looping song means the same
   * bars are walked several times. Anything counted over the whole run — notes,
   * tempo changes — is therefore multiplied by however many traversals fitted.
   * Use `canonicalTicks` to count one pass instead.
   */
  readonly trackLoops: readonly TrackLoop[]
  /**
   * Length of one traversal, or null when nothing looped.
   *
   * The earliest tick at which any track jumped back: past that point the song
   * is repeating material already seen.
   */
  readonly canonicalTicks: number | null
  /** The horizon sequencing stopped at, which is not the song's length. */
  readonly horizonTicks: number
}

interface MutableNote {
  track: number
  startTick: number
  gateTicks: number
  key: number
  velocity: number
  voice: number
  trackVolume: number
  pan: number
  tied: boolean
  source: NoteSource
}

interface TrackState {
  voice: number
  volume: number
  pan: number
  keyShift: number
  /**
   * The last key and velocity the track played.
   *
   * A note command may omit either argument, meaning "the same as before" — so
   * these are the values such a note actually sounds. They live here rather
   * than in the reader because a pattern call inherits the caller's state, and
   * only this walk knows who called whom.
   */
  key: number
  velocity: number
}

/**
 * Flattens a song's tracks into absolute-tick notes and control changes.
 *
 * Each track is walked independently because they run concurrently, but tempo
 * is global — the engine keeps one clock — so tempo changes are collected
 * across all of them and applied when the result is rendered.
 *
 * `maximumTicks` bounds songs that end in a `goto` loop, which is most of them.
 */
export function sequenceSong(
  rom: RomImage,
  headerOffset: number,
  // Twelve minutes at 60 BPM. The earlier eight-minute horizon truncated the
  // project's own 544-beat import before its first loop, so the editor,
  // exporter and round-trip verifier silently saw different songs.
  maximumTicks = 60 * MP2K_TICKS_PER_BEAT * 12
): SequencedSong {
  const header = readSongHeader(rom, headerOffset)
  const addressSpace = new GbaAddressSpace(rom.size)
  const notes: MutableNote[] = []
  const tempoChanges: TempoChange[] = []
  const controlChanges: ControlChange[] = []
  let lengthTicks = 0
  let loops = false
  let loopStartTick: number | null = null
  const trackLoops: TrackLoop[] = []

  header.tracks.forEach((pointer, trackIndex) => {
    const start = addressSpace.tryToOffset(pointer)
    if (start === null) return

    // Key and velocity start where the engine's own track init leaves them, so
    // a track whose first note omits its arguments behaves as the game does.
    const state: TrackState = {
      voice: 0,
      volume: 100,
      pan: 0,
      keyShift: 0,
      key: 60,
      velocity: 127
    }
    // Ties stay open until an EOT names their key, so they are held here rather
    // than being given a length at the moment they start.
    const openTies = new Map<number, MutableNote>()
    let tick = 0
    let offset = start
    const returnStack: number[] = []
    // A jump that lands somewhere it already reached at this same tick has made
    // no progress and never will, which is the only loop that truly runs away.
    const lastJumpTick = new Map<number, number>()
    const repeatCounts = new Map<number, number>()
    // Tick each event's byte was first reached at, so a backwards jump can name
    // the musical time it lands on, not just the address.
    const tickAtOffset = new Map<number, number>()

    const jumpMakesProgress = (target: number): boolean => {
      if (lastJumpTick.get(target) === tick) return false
      lastJumpTick.set(target, tick)
      return true
    }

    const closeTie = (note: MutableNote): void => {
      note.gateTicks = Math.max(1, tick - note.startTick)
    }

    for (let guard = 0; guard < 4096 && tick < maximumTicks; guard += 1) {
      const parse = readTrack(rom, offset)
      let jumped = false

      for (const [eventIndex, event] of parse.events.entries()) {
        if (tick >= maximumTicks) break
        const source: NoteSource = { blockOffset: offset, eventIndex }
        const eventOffset = parse.eventOffsets[eventIndex]
        if (eventOffset !== undefined && !tickAtOffset.has(eventOffset)) {
          tickAtOffset.set(eventOffset, tick)
        }

        switch (event.kind) {
          case 'wait':
            tick += event.ticks
            break
          case 'voice':
            state.voice = event.voice
            break
          case 'keyShift':
            state.keyShift = event.semitones
            break
          case 'tempo':
            tempoChanges.push({ tick, beatsPerMinute: event.beatsPerMinute })
            break
          case 'volume':
            state.volume = event.value
            controlChanges.push({
              track: trackIndex,
              tick,
              kind: 'volume',
              value: event.value,
              source
            })
            break
          case 'pan':
            state.pan = event.value
            controlChanges.push({
              track: trackIndex,
              tick,
              kind: 'pan',
              value: event.value,
              source
            })
            break
          case 'extended': {
            // Only the pseudo-echo pair changes what is heard here; the rest of
            // the extended space sets envelope fields we already read from the
            // voice, so applying them again would double up.
            if (event.subcommand === XCMD.echoVolume) {
              controlChanges.push({
                track: trackIndex,
                tick,
                kind: 'echoVolume',
                value: event.values[0] ?? 0,
                source
              })
            } else if (event.subcommand === XCMD.echoLength) {
              controlChanges.push({
                track: trackIndex,
                tick,
                kind: 'echoLength',
                value: event.values[0] ?? 0,
                source
              })
            }
            break
          }
          case 'parameter': {
            const kind = PARAMETER_KINDS[event.command]
            if (kind) {
              controlChanges.push({ track: trackIndex, tick, kind, value: event.value, source })
            }
            break
          }
          case 'note':
            // An omitted argument repeats the track's last one, and then
            // becomes the value the *next* note inherits in turn.
            state.key = event.key ?? state.key
            state.velocity = event.velocity ?? state.velocity
            notes.push(
              makeNote(trackIndex, tick, event.gateTime, state.key, state.velocity, state, source)
            )
            break
          case 'tie': {
            state.key = event.key ?? state.key
            state.velocity = event.velocity ?? state.velocity
            const note = makeNote(
              trackIndex,
              tick,
              UNCLOSED_TIE_TICKS,
              state.key,
              state.velocity,
              state,
              source
            )
            note.tied = true
            notes.push(note)
            openTies.set(note.key, note)
            break
          }
          case 'endOfTie': {
            if (event.key === null) {
              for (const note of openTies.values()) closeTie(note)
              openTies.clear()
              break
            }
            const key = clampKey(event.key + state.keyShift)
            const note = openTies.get(key)
            if (note) {
              closeTie(note)
              openTies.delete(key)
            }
            break
          }
          default:
            break
        }

        if (event.kind === 'patternCall') {
          const target = addressSpace.tryToOffset(event.target)
          // Past the engine's depth limit a pattern call ends the track.
          if (target === null || returnStack.length >= MAXIMUM_PATTERN_DEPTH) break
          // The return address is the next event *this call* consumed, not
          // wherever this pass of readTrack eventually stopped: patternCall and
          // patternEnd don't end a parse, so one call can decode straight
          // through to the track's final goto, and `endOffset` would then point
          // past all of it — a return address the composer never wrote. A
          // patternCall that is the last event *this* parse produced (e.g. the
          // decoder hit its event cap) has no next offset to fall back on, so
          // `endOffset` is correct only in that one case.
          returnStack.push(parse.eventOffsets[eventIndex + 1] ?? parse.endOffset)
          offset = target
          jumped = true
          break
        }
        if (event.kind === 'patternEnd') {
          const resume = returnStack.pop()
          // With nothing to return to the engine simply carries on, so the rest
          // of this block is still part of the track.
          if (resume === undefined) continue
          offset = resume
          jumped = true
          break
        }
        if (event.kind === 'repeat') {
          const target = addressSpace.tryToOffset(event.target)
          if (target === null) break
          if (event.count === 0) {
            // A count of zero is an unconditional loop.
            loops = true
            if (!jumpMakesProgress(target)) break
            offset = target
            jumped = true
            break
          }
          const seen = (repeatCounts.get(target) ?? 0) + 1
          if (seen < event.count) {
            repeatCounts.set(target, seen)
            if (!jumpMakesProgress(target)) break
            offset = target
            jumped = true
            break
          }
          // The block has played its full count, so fall through past it.
          repeatCounts.set(target, 0)
          continue
        }
        if (event.kind === 'goto') {
          const target = addressSpace.tryToOffset(event.target)
          loops = true
          if (target === null || !jumpMakesProgress(target)) break
          if (!trackLoops.some((entry) => entry.track === trackIndex)) {
            trackLoops.push({
              track: trackIndex,
              atTick: tick,
              toTick: tickAtOffset.get(target) ?? null
            })
          }
          if (loopStartTick === null) loopStartTick = tick
          offset = target
          jumped = true
          break
        }
      }

      if (!jumped) break
    }

    // A tie the track never closed still has to stop somewhere.
    for (const note of openTies.values()) closeTie(note)
    lengthTicks = Math.max(lengthTicks, tick)
  })

  notes.sort((left, right) => left.startTick - right.startTick)
  tempoChanges.sort((left, right) => left.tick - right.tick)
  controlChanges.sort((left, right) => left.tick - right.tick)

  return {
    header,
    notes,
    tempoChanges,
    controlChanges,
    lengthTicks,
    trackCount: header.trackCount,
    loops,
    loopStartTick,
    trackLoops,
    canonicalTicks: trackLoops.length > 0 ? Math.min(...trackLoops.map((l) => l.atTick)) : null,
    horizonTicks: maximumTicks
  }
}

/**
 * How long a span of ticks lasts, integrating every tempo change across it.
 *
 * A song's length in seconds cannot be derived from one tempo: Lilycove alone
 * changes tempo fourteen times inside a single loop. Anything that needs a
 * duration — deciding how much to render, showing a length — has to walk the
 * tempo map rather than divide by the first value.
 */
export function songSecondsForTicks(song: SequencedSong, ticks: number): number {
  if (ticks <= 0) return 0

  let seconds = 0
  let tick = 0
  let cursor = 0
  let beatsPerMinute = song.tempoChanges[0]?.beatsPerMinute ?? 150

  while (tick < ticks) {
    while (cursor < song.tempoChanges.length && song.tempoChanges[cursor].tick <= tick) {
      beatsPerMinute = song.tempoChanges[cursor].beatsPerMinute
      cursor += 1
    }
    const next =
      cursor < song.tempoChanges.length ? Math.min(song.tempoChanges[cursor].tick, ticks) : ticks
    seconds += ((next - tick) * 60) / (Math.max(1, beatsPerMinute) * MP2K_TICKS_PER_BEAT)
    tick = next
  }
  return seconds * HARDWARE_TIME_SCALE
}

function makeNote(
  track: number,
  startTick: number,
  gateTicks: number,
  key: number,
  velocity: number,
  state: TrackState,
  source: NoteSource
): MutableNote {
  return {
    track,
    startTick,
    gateTicks,
    key: clampKey(key + state.keyShift),
    velocity,
    voice: state.voice,
    trackVolume: state.volume,
    pan: state.pan,
    tied: false,
    source
  }
}

function clampKey(key: number): number {
  return key < 0 ? 0 : key > 127 ? 127 : key
}
