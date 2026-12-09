import { MIDI_DRUM_CHANNEL } from './midi'
import { MP2K_TICKS_PER_BEAT, type SequencedSong } from './sequencer'
import { mp2kBendsOf, trackBendsOf, type ImportedBend } from './song-import'

/**
 * Writing a Standard MIDI File.
 *
 * The way music gets *out* — into a notation program, a DAW, or back to whoever
 * wrote it. The engine's own music can leave this way too, which makes the
 * studio a reasonable place to study Hoenn's soundtrack rather than only to
 * change it.
 *
 * Deliberately plain. No running status, no compression tricks: a MIDI file is
 * read by other people's software, and the failure mode of being clever is that
 * something somewhere refuses to open it. Size is not a constraint here the way
 * it is inside a cartridge.
 */

/** The resolution written by default: divides MP2K's 24-tick beat exactly. */
export const DEFAULT_TICKS_PER_BEAT = 480

export interface MidiOutNote {
  readonly key: number
  /** Onset in beats from the start. */
  readonly beat: number
  readonly beats: number
  readonly velocity: number
}

export interface MidiOutTrack {
  readonly name: string
  /** 0–15. Channel 9 is where a General MIDI player expects drums. */
  readonly channel: number
  readonly notes: readonly MidiOutNote[]
  /**
   * 0–127, written as a Program Change at tick 0.
   *
   * Without one, every track opens on whatever a player defaults an
   * unspecified channel to -- piano, almost everywhere -- which is not a
   * hint about the instrument so much as an absence of one. Left undefined
   * for channel 9, where General MIDI's convention is drums regardless of
   * program.
   */
  readonly program?: number
  /** Tick-zero CC7, in MIDI/MP2K's shared 0–127 range. */
  readonly volume?: number
  /** Tick-zero CC10, expressed in MP2K's -64–63 range. */
  readonly pan?: number
  /** Instrument changes after the initial state, including one at beat zero. */
  readonly programChanges?: readonly MidiOutProgramChange[]
  /** Timed volume and pan automation. */
  readonly mixChanges?: readonly MidiOutMixChange[]
  /** Pitch-wheel positions in semitones; each holds until the next. */
  readonly bends?: readonly ImportedBend[]
  /** The bend range to state, when the part already has one; fitted to the bends otherwise. */
  readonly bendRange?: number
}

export interface MidiOutProgramChange {
  readonly beat: number
  readonly program: number
}

export interface MidiOutMixChange {
  readonly beat: number
  readonly kind: 'volume' | 'pan'
  readonly value: number
}

export interface MidiOut {
  readonly ticksPerBeat?: number
  readonly beatsPerMinute: number
  /** Full tempo map; `beatsPerMinute` remains the tick-zero fallback. */
  readonly tempoChanges?: readonly { beat: number; beatsPerMinute: number }[]
  readonly beatsPerBar?: number
  readonly tracks: readonly MidiOutTrack[]
}

function varInt(value: number): number[] {
  const clamped = Math.max(0, Math.round(value))
  const out = [clamped & 0x7f]
  let rest = Math.floor(clamped / 128)
  while (rest > 0) {
    out.unshift((rest & 0x7f) | 0x80)
    rest = Math.floor(rest / 128)
  }
  return out
}

function chunk(tag: string, body: readonly number[]): number[] {
  const length = body.length
  return [
    ...[...tag].map((character) => character.charCodeAt(0)),
    (length >>> 24) & 0xff,
    (length >>> 16) & 0xff,
    (length >>> 8) & 0xff,
    length & 0xff,
    ...body
  ]
}

function textEvent(meta: number, text: string): number[] {
  const bytes = [...text].map((character) => character.charCodeAt(0) & 0x7f)
  return [0x00, 0xff, meta, ...varInt(bytes.length), ...bytes]
}

/** A note-on and its note-off, as absolute-tick events to be merged and sorted. */
interface TimedEvent {
  readonly tick: number
  /** Note-off, state change, note-on: retrigger and new state both happen correctly. */
  readonly order: number
  readonly bytes: readonly number[]
}

export function writeMidi(out: MidiOut): Uint8Array {
  const ticksPerBeat = out.ticksPerBeat ?? DEFAULT_TICKS_PER_BEAT
  const beatsPerBar = Math.max(1, Math.round(out.beatsPerBar ?? 4))
  // Track zero carries the conductor's information and nothing else, which is
  // what a format-1 file means by it.
  const conductor: number[] = [
    ...textEvent(0x03, 'Conductor'),
    0x00,
    0xff,
    0x58,
    0x04,
    beatsPerBar,
    2,
    24,
    8
  ]

  const suppliedTempos = [...(out.tempoChanges ?? [])]
    .filter((change) => Number.isFinite(change.beat) && Number.isFinite(change.beatsPerMinute))
    .sort((left, right) => left.beat - right.beat)
  if (suppliedTempos.length === 0 || suppliedTempos[0]!.beat > 0) {
    suppliedTempos.unshift({ beat: 0, beatsPerMinute: out.beatsPerMinute })
  }

  let previousTempoTick = 0
  for (const change of suppliedTempos) {
    const tick = Math.max(0, Math.round(change.beat * ticksPerBeat))
    const microseconds = Math.max(
      1,
      Math.min(0xff_ffff, Math.round(60_000_000 / Math.max(1, change.beatsPerMinute)))
    )
    conductor.push(
      ...varInt(tick - previousTempoTick),
      0xff,
      0x51,
      0x03,
      (microseconds >>> 16) & 0xff,
      (microseconds >>> 8) & 0xff,
      microseconds & 0xff
    )
    previousTempoTick = tick
  }
  conductor.push(0x00, 0xff, 0x2f, 0x00)

  const trackChunks = out.tracks.map((track) => {
    const channel = Math.max(0, Math.min(15, Math.round(track.channel)))
    const events: TimedEvent[] = []

    for (const note of track.notes) {
      const key = Math.max(0, Math.min(127, Math.round(note.key)))
      const velocity = Math.max(1, Math.min(127, Math.round(note.velocity)))
      const start = Math.max(0, Math.round(note.beat * ticksPerBeat))
      // At least one tick, so a note that rounds to nothing still exists.
      const end = start + Math.max(1, Math.round(note.beats * ticksPerBeat))

      events.push({ tick: start, order: 2, bytes: [0x90 | channel, key, velocity] })
      events.push({ tick: end, order: 0, bytes: [0x80 | channel, key, 0x40] })
    }

    const programAt = (beat: number, value: number): void => {
      const tick = Math.max(0, Math.round(beat * ticksPerBeat))
      const program = Math.max(0, Math.min(127, Math.round(value)))
      events.push({ tick, order: 1, bytes: [0xc0 | channel, program] })
    }
    const mixAt = (change: MidiOutMixChange): void => {
      const tick = Math.max(0, Math.round(change.beat * ticksPerBeat))
      const controller = change.kind === 'volume' ? 7 : 10
      const raw = change.kind === 'volume' ? change.value : change.value + 64
      const value = Math.max(0, Math.min(127, Math.round(raw)))
      events.push({ tick, order: 1, bytes: [0xb0 | channel, controller, value] })
    }

    if (track.program !== undefined && channel !== MIDI_DRUM_CHANNEL) {
      programAt(0, track.program)
    }
    for (const change of track.programChanges ?? []) programAt(change.beat, change.program)
    if (track.volume !== undefined) mixAt({ beat: 0, kind: 'volume', value: track.volume })
    if (track.pan !== undefined) mixAt({ beat: 0, kind: 'pan', value: track.pan })
    for (const change of track.mixChanges ?? []) mixAt(change)

    // Bends go out on the engine's own grid, the same `BENDR` and positions the
    // ROM writer would choose. The range is declared twice because two readers
    // need it: RPN 0/0 for the studio and any ordinary sequencer, controller 20
    // for mid2agb, which reads that as `BENDR` and keeps only the wheel's high
    // byte, which is why each position is a whole multiple of 128.
    const bends = mp2kBendsOf(track.bends, track.bendRange)
    if (bends) {
      for (const [controller, value] of [
        [101, 0],
        [100, 0],
        [6, bends.range],
        [38, 0],
        [20, bends.range]
      ] as const) {
        events.push({ tick: 0, order: 1, bytes: [0xb0 | channel, controller, value] })
      }
      for (const point of bends.points) {
        const wheel = (point.value - 0x40) * 128 + 8192
        events.push({
          tick: Math.round((point.tick / MP2K_TICKS_PER_BEAT) * ticksPerBeat),
          order: 1,
          bytes: [0xe0 | channel, wheel & 0x7f, (wheel >> 7) & 0x7f]
        })
      }
    }

    events.sort((left, right) => left.tick - right.tick || left.order - right.order)

    const body: number[] = [...textEvent(0x03, track.name)]
    let previous = 0
    for (const event of events) {
      body.push(...varInt(event.tick - previous), ...event.bytes)
      previous = event.tick
    }
    body.push(0x00, 0xff, 0x2f, 0x00)
    return chunk('MTrk', body)
  })

  const header = chunk('MThd', [
    0,
    1,
    (trackChunks.length + 1) >>> 8,
    (trackChunks.length + 1) & 0xff,
    (ticksPerBeat >> 8) & 0xff,
    ticksPerBeat & 0xff
  ])

  return Uint8Array.from([...header, ...chunk('MTrk', conductor), ...trackChunks.flat()])
}

/**
 * One of the engine's songs, as a MIDI file.
 *
 * Each MP2K track becomes a MIDI track, because that is what they are: parallel
 * parts. The engine's 24-tick beat converts exactly into the 480 written here,
 * so no note timing is lost on the way out — which is worth knowing before
 * anyone edits the result and brings it back.
 *
 * Program numbers are MP2K voicegroup slots. They are exact when this file is
 * brought back with the same voicegroup selected and merely a General MIDI
 * approximation elsewhere. Volume, pan, pitch bend and the complete tempo map
 * use their ordinary Standard MIDI representations.
 */
export function songToMidi(song: SequencedSong, name = 'Song'): Uint8Array {
  const trackCount = Math.max(1, song.trackCount)
  const clip = song.canonicalTicks ?? song.lengthTicks

  const soundingTracks = Array.from({ length: trackCount }, (_, track) => track).filter((track) =>
    song.notes.some((note) => note.track === track && note.startTick < clip)
  )
  // Reserving channel 9 keeps ordinary melodic tracks out of General MIDI's
  // drum kit. A sixteenth sounding melodic part has no distinct channel left;
  // refusing is safer than exporting channel-wide state that silently bleeds.
  if (soundingTracks.length > 15) {
    throw new RangeError('A MIDI export can carry at most 15 distinct non-drum parts')
  }

  const tracks: MidiOutTrack[] = []
  for (let track = 0; track < trackCount; track += 1) {
    const scheduled = song.notes
      .filter((note) => note.track === track && note.startTick < clip)
      .sort(
        (left, right) =>
          left.startTick - right.startTick ||
          left.source.blockOffset - right.source.blockOffset ||
          left.source.eventIndex - right.source.eventIndex
      )
    const notes = scheduled.map((note) => ({
      key: note.key,
      beat: note.startTick / MP2K_TICKS_PER_BEAT,
      beats: note.gateTicks / MP2K_TICKS_PER_BEAT,
      velocity: note.velocity
    }))
    if (notes.length === 0) continue

    const programChanges: MidiOutProgramChange[] = []
    let currentVoice: number | null = null
    for (const note of scheduled) {
      if (note.voice === currentVoice) continue
      currentVoice = note.voice
      programChanges.push({
        beat: note.startTick / MP2K_TICKS_PER_BEAT,
        program: note.voice
      })
    }

    const mixChanges: MidiOutMixChange[] = song.controlChanges
      .filter(
        (change) =>
          change.track === track &&
          change.tick < clip &&
          (change.kind === 'volume' || change.kind === 'pan')
      )
      .map((change) => ({
        beat: change.tick / MP2K_TICKS_PER_BEAT,
        kind: change.kind as 'volume' | 'pan',
        value: change.value
      }))

    const first = scheduled[0]!
    if (!mixChanges.some((change) => change.kind === 'volume')) {
      mixChanges.push({ beat: 0, kind: 'volume', value: first.trackVolume })
    }
    if (!mixChanges.some((change) => change.kind === 'pan')) {
      mixChanges.push({ beat: 0, kind: 'pan', value: first.pan })
    }

    const { bends, bendRange } = trackBendsOf(
      song.controlChanges.filter(
        (change) =>
          change.track === track &&
          change.tick < clip &&
          (change.kind === 'bend' || change.kind === 'bendRange')
      )
    )

    const midiPart = tracks.length

    tracks.push({
      name: `${name} ${track}`,
      // Channel 9 is General MIDI's drum channel, and handing an ordinary part
      // to it would make every note a percussion hit in whatever opens the file.
      channel: midiPart < 9 ? midiPart : midiPart + 1,
      notes,
      programChanges,
      mixChanges,
      ...(bends.length > 0 ? { bends, ...(bendRange !== undefined ? { bendRange } : {}) } : {})
    })
  }

  return writeMidi({
    beatsPerMinute: song.tempoChanges[0]?.beatsPerMinute ?? 120,
    tempoChanges: song.tempoChanges
      .filter((change) => change.tick < clip)
      .map((change) => ({
        beat: change.tick / MP2K_TICKS_PER_BEAT,
        beatsPerMinute: change.beatsPerMinute
      })),
    tracks
  })
}

/** Explain real conversion losses alongside a successful general MIDI export. */
export function midiExportLimitations(
  song: Pick<SequencedSong, 'loops' | 'controlChanges'>
): string[] {
  const omitted = [
    ...new Set(
      song.controlChanges
        .filter((c) => !['volume', 'pan', 'bend', 'bendRange'].includes(c.kind))
        .map((c) => c.kind)
    )
  ]
  return [
    'Instrument numbers refer to the ROM bank; samples and native effects are not embedded.',
    ...(song.loops ? ['One loop traversal is exported; game loop markers are not included.'] : []),
    ...(omitted.length ? [`Native controller data not exported: ${omitted.join(', ')}.`] : [])
  ]
}
