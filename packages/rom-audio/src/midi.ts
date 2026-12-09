import type { ImportedBend, ImportedNote } from './song-import'

/**
 * Reading a Standard MIDI File.
 *
 * The way music gets into the studio from outside. Deliberately narrow: it
 * reads notes, tempo, track names, programs, pitch bend and the mix controllers
 * MP2K can represent. Unsupported controllers are still skipped rather than
 * guessed at.
 *
 * The one thing it must get exactly right is time. A MIDI file states its own
 * resolution and MP2K's is fixed at 24 ticks to a beat, so every onset has to
 * be converted rather than assumed — and how cleanly that conversion lands is
 * something the caller deserves to be told about.
 */

export class MidiReadError extends Error {
  constructor(detail: string) {
    super(`This does not look like a MIDI file: ${detail}`)
    this.name = 'MidiReadError'
  }
}

export interface MidiNote {
  readonly key: number
  /** Onset in beats from the start of the file. */
  readonly beat: number
  readonly beats: number
  readonly velocity: number
  /** 0–15, or -1 when the file never said. Channel 9 is the drum channel. */
  readonly channel: number
}

export interface MidiTrack {
  readonly name: string
  readonly notes: readonly MidiNote[]
  /** Instruments this track selected, as General MIDI program numbers. */
  readonly programs: readonly number[]
  /** Timed Program Change events, retained in source order. */
  readonly programChanges: readonly MidiProgramChange[]
  readonly channels: readonly number[]
  /** Track volume, stereo pan and expression, kept with their source timing. */
  readonly mixChanges: readonly MidiMixController[]
  /** Pitch-wheel movements, already converted from wheel units to semitones. */
  readonly pitchBends: readonly MidiPitchBend[]
}

/**
 * A pitch-wheel position, in semitones rather than wheel units.
 *
 * The wheel's 14 bits mean nothing without the range the file declared for
 * that channel — a guitar-tab export commonly says 24 semitones, General MIDI
 * assumes 2 — so the conversion happens here, where that declaration is read.
 */
export interface MidiPitchBend {
  readonly beat: number
  readonly channel: number
  readonly semitones: number
}

export interface MidiProgramChange {
  readonly beat: number
  readonly channel: number
  readonly program: number
}

export interface MidiMixController {
  /** Onset in beats from the start of the file. */
  readonly beat: number
  readonly channel: number
  readonly kind: 'volume' | 'pan' | 'expression'
  readonly value: number
}

export interface MidiMixChange {
  readonly beat: number
  readonly kind: 'volume' | 'pan'
  readonly value: number
}

export interface MidiTrackMix {
  readonly volume: number
  readonly pan: number
  /** Changes after beat zero; the values above describe the initial state. */
  readonly changes: readonly MidiMixChange[]
}

export interface MidiTempo {
  readonly beat: number
  readonly beatsPerMinute: number
}

/** A named point in the music: a marker or cue-point meta event. */
export interface MidiMarker {
  readonly beat: number
  readonly text: string
}

/** mid2agb's loop and label instructions, which are text events but not names. */
const MID2AGB_INSTRUCTIONS = new Set(['[', ']', '][', ':'])

export interface MidiFile {
  readonly format: number
  readonly ticksPerBeat: number
  readonly tracks: readonly MidiTrack[]
  readonly tempoChanges: readonly MidiTempo[]
  /** Marker and cue-point names in time order, from every track. */
  readonly markers: readonly MidiMarker[]
  /** Beats per bar, from the first time signature; 4 when none is given. */
  readonly beatsPerBar: number
  readonly lengthBeats: number
  /**
   * Anything that went wrong in a track that could still be partly read.
   *
   * Files arrive from transcription tools and elderly sequencers, and a single
   * malformed event near the end is not a reason to refuse the other three
   * minutes of music. What was salvaged is kept; what was lost is said out loud.
   */
  readonly warnings: readonly string[]
}

/** MIDI's drum channel, where the key selects an instrument rather than a pitch. */
export const MIDI_DRUM_CHANNEL = 9

const HEADER = 0x4d546864 // 'MThd'
const TRACK = 0x4d54726b // 'MTrk'
const DEFAULT_TEMPO_MICROSECONDS = 500_000
/** General MIDI's pitch-bend range when a file never states one; MP2K's default `BENDR` agrees. */
const DEFAULT_BEND_RANGE_SEMITONES = 2
/** mid2agb reads controller 20 as MP2K's `BENDR`, so the decomp's own MIDIs state their range that way. */
const MID2AGB_BEND_RANGE_CONTROLLER = 20
export const DEFAULT_IMPORTED_VOLUME = 110
export const DEFAULT_IMPORTED_PAN = 0

class Cursor {
  #at = 0

  constructor(private readonly bytes: Uint8Array) {}

  get at(): number {
    return this.#at
  }

  get done(): boolean {
    return this.#at >= this.bytes.length
  }

  seek(to: number): void {
    this.#at = to
  }

  u8(): number {
    if (this.#at >= this.bytes.length) throw new MidiReadError('it ends in the middle of an event')
    return this.bytes[this.#at++]!
  }

  peek(): number {
    return this.#at < this.bytes.length ? this.bytes[this.#at]! : 0
  }

  u16(): number {
    return (this.u8() << 8) | this.u8()
  }

  u32(): number {
    return ((this.u8() << 24) | (this.u8() << 16) | (this.u8() << 8) | this.u8()) >>> 0
  }

  bytesOf(length: number): Uint8Array {
    const slice = this.bytes.slice(this.#at, this.#at + length)
    this.#at += length
    return slice
  }

  /** MIDI's variable-length quantity: seven bits per byte, high bit continues. */
  varInt(): number {
    let value = 0
    for (let read = 0; read < 4; read += 1) {
      const byte = this.u8()
      value = (value << 7) | (byte & 0x7f)
      if ((byte & 0x80) === 0) return value
    }
    throw new MidiReadError('a length field runs past four bytes')
  }
}

interface PendingNote {
  readonly tick: number
  readonly velocity: number
}

export function readMidi(bytes: Uint8Array): MidiFile {
  const cursor = new Cursor(bytes)
  if (cursor.u32() !== HEADER) throw new MidiReadError('it does not start with MThd')

  const headerLength = cursor.u32()
  const headerEnd = cursor.at + headerLength
  const format = cursor.u16()
  const trackCount = cursor.u16()
  const division = cursor.u16()

  if ((division & 0x8000) !== 0) {
    // SMPTE timing states frames per second rather than divisions of a beat, so
    // there is no beat to convert against without inventing one.
    throw new MidiReadError('it uses SMPTE timecode, which has no musical beat')
  }
  if (division === 0) throw new MidiReadError('it claims zero ticks to a beat')
  cursor.seek(headerEnd)

  const tracks: MidiTrack[] = []
  const tempoChanges: MidiTempo[] = []
  const markers: MidiMarker[] = []
  const warnings: string[] = []
  let skippedControllers = 0
  let beatsPerBar = 4
  let sawTimeSignature = false

  for (let index = 0; index < trackCount && !cursor.done; index += 1) {
    if (cursor.u32() !== TRACK) throw new MidiReadError(`track ${index} does not start with MTrk`)
    const length = cursor.u32()
    const end = cursor.at + length

    let tick = 0
    let runningStatus = 0
    let name = ''
    const notes: MidiNote[] = []
    const programs = new Set<number>()
    const programsByChannel = new Map<number, Set<number>>()
    const programChanges: MidiProgramChange[] = []
    const channels = new Set<number>()
    const mixChanges: MidiMixController[] = []
    const pitchBends: MidiPitchBend[] = []
    // Per channel: the bend range in force, and which registered parameter
    // CC101/CC100 last selected (a data entry only means "bend range" for 0/0).
    const bendRanges = new Map<number, number>()
    const registered = new Map<number, [number, number]>()
    // Keyed by channel and key together: the same key on two channels is two
    // notes, and folding them together loses one.
    const sounding = new Map<number, PendingNote[]>()

    try {
      while (cursor.at < end) {
        tick += cursor.varInt()
        let status = cursor.peek()
        if ((status & 0x80) !== 0) cursor.u8()
        else status = runningStatus
        if ((status & 0x80) === 0) throw new MidiReadError('an event arrives with no status byte')
        if (status < 0xf0) runningStatus = status

        if (status === 0xff) {
          const meta = cursor.u8()
          const payload = cursor.bytesOf(cursor.varInt())
          if (meta === 0x03 && name === '') name = decodeText(payload)
          else if (meta === 0x51 && payload.length === 3) {
            const microseconds = (payload[0]! << 16) | (payload[1]! << 8) | payload[2]!
            tempoChanges.push({
              beat: tick / division,
              beatsPerMinute: 60_000_000 / Math.max(1, microseconds)
            })
          } else if (meta === 0x06 || meta === 0x07) {
            const text = decodeText(payload)
            if (text && !MID2AGB_INSTRUCTIONS.has(text))
              markers.push({ beat: tick / division, text })
          } else if (meta === 0x58 && payload.length >= 2 && !sawTimeSignature) {
            // Beats per bar in quarter notes, which is what a 24-tick beat is.
            beatsPerBar = (payload[0]! * 4) / Math.pow(2, payload[1]!)
            sawTimeSignature = true
          }
          continue
        }

        if (status === 0xf0 || status === 0xf7) {
          cursor.bytesOf(cursor.varInt())
          continue
        }

        const channel = status & 0x0f
        const kind = status & 0xf0
        channels.add(channel)

        if (kind === 0x90 || kind === 0x80) {
          const key = cursor.u8()
          const velocity = cursor.u8()
          const id = channel * 128 + key
          // A note-on with zero velocity is how most files write a note-off.
          if (kind === 0x90 && velocity > 0) {
            const pending = sounding.get(id) ?? []
            pending.push({ tick, velocity })
            sounding.set(id, pending)
            continue
          }
          // MIDI note-offs identify a channel/key, not a particular onset.
          // Pair repeated overlapping onsets oldest-first instead of losing one.
          const pending = sounding.get(id)
          const started = pending?.shift()
          if (!started) continue
          if (!pending?.length) sounding.delete(id)
          notes.push({
            key,
            beat: started.tick / division,
            beats: Math.max(1 / 64, (tick - started.tick) / division),
            velocity: started.velocity,
            channel
          })
          continue
        }

        if (kind === 0xc0) {
          const program = cursor.u8()
          programs.add(program)
          programChanges.push({ beat: tick / division, channel, program })
          const forChannel = programsByChannel.get(channel)
          if (forChannel) forChannel.add(program)
          else programsByChannel.set(channel, new Set([program]))
          continue
        }
        if (kind === 0xd0) {
          cursor.u8()
          continue
        }
        // MP2K has direct equivalents for volume and pan. Expression shares
        // its volume command, so it is combined with CC7 after parsing.
        if (kind === 0xb0) {
          const controller = cursor.u8()
          const value = cursor.u8()
          const mixKind =
            controller === 7
              ? 'volume'
              : controller === 10
                ? 'pan'
                : controller === 11
                  ? 'expression'
                  : null
          if (mixKind) mixChanges.push({ beat: tick / division, channel, kind: mixKind, value })
          else if (controller === 101 || controller === 100) {
            const selected = registered.get(channel) ?? [127, 127]
            selected[controller === 101 ? 0 : 1] = value
            registered.set(channel, selected)
          } else if (controller === 6 || controller === 38) {
            // Data entry: whole semitones on CC6, cents on CC38, but only while
            // registered parameter 0/0 (pitch-bend sensitivity) is selected.
            const [msb, lsb] = registered.get(channel) ?? [127, 127]
            if (msb !== 0 || lsb !== 0) skippedControllers += 1
            else if (controller === 6) bendRanges.set(channel, value)
            else
              bendRanges.set(
                channel,
                Math.floor(bendRanges.get(channel) ?? DEFAULT_BEND_RANGE_SEMITONES) + value / 100
              )
          } else if (controller === MID2AGB_BEND_RANGE_CONTROLLER) bendRanges.set(channel, value)
          else skippedControllers += 1
          continue
        }
        if (kind === 0xe0) {
          const least = cursor.u8()
          const most = cursor.u8()
          const wheel = ((most << 7) | least) - 8192
          const range = bendRanges.get(channel) ?? DEFAULT_BEND_RANGE_SEMITONES
          pitchBends.push({ beat: tick / division, channel, semitones: (wheel / 8192) * range })
          continue
        }
        // Polyphonic aftertouch carries two bytes that MP2K has no use for.
        cursor.u8()
        cursor.u8()
      }
    } catch (cause) {
      warnings.push(
        `track ${index}${name ? ` (${name})` : ''} stopped early: ` +
          (cause instanceof Error ? cause.message : String(cause))
      )
    }

    // A note still held when the track ends is closed there rather than dropped.
    for (const [id, pending] of sounding) {
      for (const started of pending)
        notes.push({
          key: id % 128,
          beat: started.tick / division,
          beats: Math.max(1 / 64, (tick - started.tick) / division),
          velocity: started.velocity,
          channel: Math.floor(id / 128)
        })
    }

    cursor.seek(end)
    notes.sort((left, right) => left.beat - right.beat || left.key - right.key)

    // A format-0 file (and the occasional format-1 export from an older
    // sequencer) packs every part into one track, told apart only by channel.
    // One program per track is all the importer downstream can act on, so a
    // track carrying several channels is split here into one per channel —
    // otherwise every part but the first silently vanishes into whichever
    // program happened to load first.
    if (channels.size > 1) {
      for (const channel of [...channels].sort((left, right) => left - right)) {
        const channelNotes = notes.filter((note) => note.channel === channel)
        if (channelNotes.length === 0) continue
        const channelPrograms = [...(programsByChannel.get(channel) ?? [])]
        tracks.push({
          name: name ? `${name} (ch ${channel + 1})` : `Channel ${channel + 1}`,
          notes: channelNotes,
          programs: channelPrograms,
          programChanges: programChanges.filter((change) => change.channel === channel),
          channels: [channel],
          mixChanges: mixChanges.filter((change) => change.channel === channel),
          pitchBends: pitchBends.filter((bend) => bend.channel === channel)
        })
      }
      continue
    }

    tracks.push({
      name,
      notes,
      // Set iteration preserves the file's first-use order. Import uses the
      // first program as the initial instrument, so numeric sorting would turn
      // a later low-numbered change into a false tick-zero choice.
      programs: [...programs],
      programChanges,
      channels: [...channels].sort((left, right) => left - right),
      mixChanges,
      pitchBends
    })
  }

  if (tempoChanges.length === 0) {
    tempoChanges.push({ beat: 0, beatsPerMinute: 60_000_000 / DEFAULT_TEMPO_MICROSECONDS })
  }
  tempoChanges.sort((left, right) => left.beat - right.beat)
  if (skippedControllers > 0) {
    warnings.push(
      `${skippedControllers} unsupported MIDI controller event${skippedControllers === 1 ? ' was' : 's were'} skipped. CC7 volume, CC10 pan and CC11 expression are preserved.`
    )
  }

  const lengthBeats = tracks.reduce(
    (longest, track) =>
      track.notes.reduce((end, note) => Math.max(end, note.beat + note.beats), longest),
    0
  )

  return {
    format,
    ticksPerBeat: division,
    tracks,
    tempoChanges,
    markers: markers.sort((left, right) => left.beat - right.beat),
    beatsPerBar,
    lengthBeats,
    warnings
  }
}

/**
 * Reduces MIDI's CC7/CC10/CC11 state to the controls MP2K can carry.
 *
 * CC7 and CC11 multiply in MIDI. MP2K has one volume command, so every change
 * to either becomes the equivalent effective volume. Beat-zero events seed the
 * import controls; later events remain automation in the editable score.
 */
export function midiTrackMix(
  track: MidiTrack,
  fallbackVolume = DEFAULT_IMPORTED_VOLUME,
  fallbackPan = DEFAULT_IMPORTED_PAN
): MidiTrackMix {
  let channelVolume = Math.max(0, Math.min(127, Math.round(fallbackVolume)))
  let expression = 127
  let pan = Math.max(-64, Math.min(63, Math.round(fallbackPan)))
  let effectiveVolume = channelVolume

  const changes: MidiMixChange[] = []
  const ordered = [...track.mixChanges].sort((left, right) => left.beat - right.beat)
  for (const change of ordered) {
    const beforeVolume = effectiveVolume
    const beforePan = pan
    if (change.kind === 'volume') channelVolume = change.value
    else if (change.kind === 'expression') expression = change.value
    else pan = Math.max(-64, Math.min(63, change.value - 64))
    effectiveVolume = Math.max(0, Math.min(127, Math.round((channelVolume * expression) / 127)))

    if (change.beat <= 0) continue
    if (effectiveVolume !== beforeVolume) {
      changes.push({ beat: change.beat, kind: 'volume', value: effectiveVolume })
    }
    if (pan !== beforePan) changes.push({ beat: change.beat, kind: 'pan', value: pan })
  }

  return {
    volume: effectiveVolumeAtStart(track, fallbackVolume),
    pan: panAtStart(track, fallbackPan),
    changes
  }
}

function effectiveVolumeAtStart(track: MidiTrack, fallback: number): number {
  let volume = Math.max(0, Math.min(127, Math.round(fallback)))
  let expression = 127
  for (const change of track.mixChanges) {
    if (change.beat > 0) continue
    if (change.kind === 'volume') volume = change.value
    else if (change.kind === 'expression') expression = change.value
  }
  return Math.max(0, Math.min(127, Math.round((volume * expression) / 127)))
}

function panAtStart(track: MidiTrack, fallback: number): number {
  let pan = Math.max(-64, Math.min(63, Math.round(fallback)))
  for (const change of track.mixChanges) {
    if (change.beat <= 0 && change.kind === 'pan') pan = change.value - 64
  }
  return Math.max(-64, Math.min(63, pan))
}

function decodeText(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return text.trim()
}

export interface TimingFit {
  /** Onsets that land exactly on an MP2K tick. */
  readonly exact: number
  readonly total: number
  /** The worst rounding any onset needs, in MP2K ticks. */
  readonly worstDriftTicks: number
  /** Notes too short for the engine's one-tick minimum. */
  readonly tooShort: number
}

/**
 * How cleanly a part lands on MP2K's 24-tick beat.
 *
 * Worth reporting rather than silently rounding. A file written at 480 ticks to
 * the quarter converts exactly — every sixteenth is 6 ticks — but one exported
 * from a performance, or written in triplets against a grid that cannot express
 * them, will drift. The person who wrote the music is the one who should decide
 * whether that matters.
 */
export function timingFit(notes: readonly ImportedNote[], ticksPerBeat = 24): TimingFit {
  let exact = 0
  let worstDriftTicks = 0
  let tooShort = 0

  for (const note of notes) {
    const ticks = note.beat * ticksPerBeat
    const drift = Math.abs(ticks - Math.round(ticks))
    if (drift < 1e-6) exact += 1
    if (drift > worstDriftTicks) worstDriftTicks = drift
    if (note.beats * ticksPerBeat < 1) tooShort += 1
  }

  return { exact, total: notes.length, worstDriftTicks, tooShort }
}

/** The notes of one MIDI track, in the shape the import pipeline expects. */
export function importedNotesOf(track: MidiTrack): ImportedNote[] {
  return track.notes.map((note) => ({
    key: note.key,
    beat: note.beat,
    beats: note.beats,
    velocity: note.velocity
  }))
}

/**
 * The pitch bends of one MIDI track, in the shape the import pipeline expects.
 *
 * Only meaningful for a single-channel track — which is what `readMidi` hands
 * back after splitting — because MP2K bends a whole track at once, while MIDI
 * bends one channel.
 */
export function importedBendsOf(track: MidiTrack): ImportedBend[] {
  return track.pitchBends.map((bend) => ({ beat: bend.beat, semitones: bend.semitones }))
}
