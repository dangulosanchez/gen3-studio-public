import { GBA_ROM_BASE, type GbaPointer } from '@gen3/rom-core'
import {
  MP2K_TICKS_PER_BEAT,
  SYNTHETIC_BLOCK,
  type ControlChange,
  type ScheduledNote,
  type SequencedSong
} from './sequencer'
import type { SongHeader } from './song'

/**
 * Turning outside music into something MP2K can play.
 *
 * The engine is far less forgiving than a DAW: one voice per track in practice,
 * a 24-tick beat, and no way to express a note that overlaps its neighbour. A
 * MIDI written by a human for a sampler, or produced by a transcriber from
 * audio, breaks all three. Rather than fail on such a file, these helpers state
 * each concession explicitly and report what they had to change, so the loss is
 * visible instead of silent.
 */

/** A note as it arrives from outside, before any of the engine's rules apply. */
export interface ImportedNote {
  /** MIDI key number: 60 is middle C. */
  readonly key: number
  /** Onset in beats from the start. */
  readonly beat: number
  /** Sounding length in beats. */
  readonly beats: number
  /** MIDI velocity, 1 to 127. */
  readonly velocity: number
}

export interface ImportCleanup {
  /**
   * Pitch classes the music is known to use, as semitones from C.
   *
   * A transcriber that mistakes a harmonic for a fundamental invents notes
   * outside the piece's own scale, and those are the ones worth dropping. Leave
   * empty to keep every pitch.
   */
  readonly pitchClasses?: readonly number[]
  /** Lowest and highest key the part actually reaches. */
  readonly lowestKey?: number
  readonly highestKey?: number
  /**
   * Two notes an octave apart, starting within this many beats of each other,
   * are treated as one note plus a mis-heard harmonic; the upper is dropped.
   */
  readonly octaveWindowBeats?: number
  /** Notes shorter than this are treated as detection noise. */
  readonly shortestBeats?: number
  /** Grid to snap onsets to, in beats. A sixteenth is 0.25. */
  readonly quantiseBeats?: number
  /** Keep only what starts before this beat. */
  readonly untilBeat?: number
}

export interface ImportReport {
  readonly kept: number
  readonly droppedAsHarmonic: number
  readonly droppedOutOfScale: number
  readonly droppedTooShort: number
  readonly droppedOutOfRange: number
  /** Notes shortened so the part is monophonic, as the engine requires. */
  readonly shortenedForOverlap: number
  readonly notes: readonly ImportedNote[]
}

const DEFAULT_OCTAVE_WINDOW_BEATS = 1 / 16
const DEFAULT_SHORTEST_BEATS = 1 / 16

/** Snaps note onsets without changing chords, lengths, or note count. */
export function quantiseImportedNotes(
  input: readonly ImportedNote[],
  gridBeats: number
): ImportedNote[] {
  if (gridBeats <= 0) return [...input]
  return input.map((note) => ({
    ...note,
    beat: Math.round(note.beat / gridBeats) * gridBeats
  }))
}

/**
 * Reduces an imported part to something one MP2K track can play.
 *
 * The order matters. Harmonics are removed before quantising, because the pair
 * that reveals them is only recognisably simultaneous at the original timing;
 * monophony is enforced last, because quantising is itself capable of turning
 * two adjacent notes into overlapping ones.
 */
export function cleanImportedPart(
  input: readonly ImportedNote[],
  options: ImportCleanup = {}
): ImportReport {
  const octaveWindow = options.octaveWindowBeats ?? DEFAULT_OCTAVE_WINDOW_BEATS
  const shortest = options.shortestBeats ?? DEFAULT_SHORTEST_BEATS
  const allowed = options.pitchClasses?.length ? new Set(options.pitchClasses) : null

  const sorted = [...input].sort((left, right) => left.beat - right.beat || left.key - right.key)

  let droppedAsHarmonic = 0
  const withoutHarmonics = sorted.filter(
    (note) =>
      !sorted.some((other) => {
        const isOctaveBelow = other.key === note.key - 12
        const isSimultaneous = Math.abs(other.beat - note.beat) <= octaveWindow
        if (isOctaveBelow && isSimultaneous) {
          droppedAsHarmonic += 1
          return true
        }
        return false
      })
  )

  let droppedOutOfScale = 0
  let droppedTooShort = 0
  let droppedOutOfRange = 0
  const surviving = withoutHarmonics.filter((note) => {
    if (allowed && !allowed.has(((note.key % 12) + 12) % 12)) {
      droppedOutOfScale += 1
      return false
    }
    if (note.beats < shortest) {
      droppedTooShort += 1
      return false
    }
    if (options.lowestKey !== undefined && note.key < options.lowestKey) {
      droppedOutOfRange += 1
      return false
    }
    if (options.highestKey !== undefined && note.key > options.highestKey) {
      droppedOutOfRange += 1
      return false
    }
    return true
  })

  const quantised = quantiseImportedNotes(surviving, options.quantiseBeats ?? 0)

  const inWindow =
    options.untilBeat === undefined
      ? quantised
      : quantised.filter((note) => note.beat < options.untilBeat!)

  // Monophony: a track holds one voice, so a note has to end where the next
  // begins. Shortening rather than dropping keeps the line's rhythm intact.
  let shortenedForOverlap = 0
  const notes: ImportedNote[] = []
  for (let index = 0; index < inWindow.length; index += 1) {
    const note = inWindow[index]
    const next = inWindow[index + 1]
    if (next && note.beat + note.beats > next.beat) {
      const room = next.beat - note.beat
      if (room <= 0) continue // Landed on the same grid slot; the later note wins.
      shortenedForOverlap += 1
      notes.push({ ...note, beats: room })
    } else {
      notes.push(note)
    }
  }

  return {
    kept: notes.length,
    droppedAsHarmonic,
    droppedOutOfScale,
    droppedTooShort,
    droppedOutOfRange,
    shortenedForOverlap,
    notes
  }
}

export interface ImportedSongOptions {
  readonly voicegroup: GbaPointer
  readonly voice: number
  readonly beatsPerMinute?: number
  /** Where the song repeats to, in beats. Defaults to the whole part. */
  readonly loopBeats?: number
  readonly reverb?: number
}

/** One imported part and the instrument it should play through. */
export interface ImportedPart {
  readonly notes: readonly ImportedNote[]
  readonly voice: number
  /** Semitones to shift the whole part by, for parts written in another octave. */
  readonly transpose?: number
  readonly volume?: number
  readonly pan?: number
  /** Source-MIDI mix automation after the part's initial volume and pan. */
  readonly mixChanges?: readonly ImportedMixChange[]
  /** Pitch-wheel positions over time. Each one holds until the next. */
  readonly bends?: readonly ImportedBend[]
  /**
   * The `BENDR` to write, when the part already has one — a song read back from
   * the cartridge. Absent, the range is fitted to the bends.
   */
  readonly bendRange?: number
  /**
   * MP2K's own commands with no MIDI equivalent — vibrato, tuning, the track's
   * channel priority, pseudo-echo — as raw command bytes. Only a song read back
   * from the cartridge has them; they are carried so that rebuilding it keeps them.
   */
  readonly nativeControls?: readonly ImportedNativeControl[]
}

export type NativeControlKind =
  | 'modulation'
  | 'modulationType'
  | 'lfoSpeed'
  | 'lfoDelay'
  | 'tune'
  | 'priority'
  | 'echoVolume'
  | 'echoLength'

export const NATIVE_CONTROL_KINDS: ReadonlySet<string> = new Set<NativeControlKind>([
  'modulation',
  'modulationType',
  'lfoSpeed',
  'lfoDelay',
  'tune',
  'priority',
  'echoVolume',
  'echoLength'
])

export interface ImportedNativeControl {
  readonly beat: number
  readonly kind: NativeControlKind
  /** The command's own byte, exactly as the engine reads it. */
  readonly value: number
}

export interface ImportedBend {
  readonly beat: number
  /** Offset from the written pitch; fractional, since a bend glides. */
  readonly semitones: number
}

/** MP2K's `BEND` is one byte biased at 0x40, reaching -64..+63 steps of `BENDR / 64` semitones. */
const BEND_CENTRE = 0x40
const DEFAULT_BENDR = 2

export interface Mp2kBends {
  /** The `BENDR` the part needs: the smallest whole range its widest bend fits in. */
  readonly range: number
  /** Raw `BEND` bytes, one per tick at most, with repeats removed. */
  readonly points: readonly { readonly tick: number; readonly value: number }[]
}

/**
 * A part's bends in the engine's own terms, or null when it never bends.
 *
 * MP2K cannot state a bend in semitones: it states a range once (`BENDR`) and
 * then positions within it. Too wide a range makes a smooth guitar bend step
 * audibly, too narrow clips it, so the range is chosen per part from the bends
 * it actually makes. A whole-step bend gets `BENDR 3` — steps of under five
 * cents — where General MIDI's usual 24 would move in quarter-tones.
 *
 * Shared by the audition and the ROM writer, so what is heard is what is written.
 */
export function mp2kBendsOf(
  bends: readonly ImportedBend[] | undefined,
  statedRange?: number
): Mp2kBends | null {
  if (!bends?.some((bend) => Math.abs(bend.semitones) > 1e-6)) return null
  // The byte reaches -64 steps down but only +63 up, so the two sides fit differently.
  const highest = Math.max(0, ...bends.map((bend) => bend.semitones))
  const lowest = Math.max(0, ...bends.map((bend) => -bend.semitones))
  const fitted = Math.max(DEFAULT_BENDR, Math.ceil(Math.max((highest * 64) / 63, lowest) - 1e-9))
  // A range the part already states is kept whenever its bends fit in it: a song
  // read from the cartridge then writes back on the grid it was written on,
  // exactly, instead of being rounded onto a refitted one.
  const range =
    statedRange !== undefined && bendsFitRange(bends, statedRange) ? statedRange : fitted
  const byTick = new Map<number, number>()
  for (const bend of [...bends].sort((left, right) => left.beat - right.beat)) {
    const tick = Math.max(0, Math.round(bend.beat * MP2K_TICKS_PER_BEAT))
    const value = BEND_CENTRE + Math.round((bend.semitones / range) * 64)
    byTick.set(tick, Math.max(0, Math.min(127, value)))
  }
  const points: { tick: number; value: number }[] = []
  for (const [tick, value] of [...byTick].sort((left, right) => left[0] - right[0])) {
    if (points.at(-1)?.value !== value) points.push({ tick, value })
  }
  return { range, points }
}

/** Whether every bend lands inside the byte at this `BENDR`: -64 steps down, +63 up. */
export function bendsFitRange(bends: readonly ImportedBend[], range: number): boolean {
  if (range <= 0) return false
  return bends.every((bend) => {
    const steps = Math.round((bend.semitones / range) * 64)
    return steps >= -64 && steps <= 63
  })
}

/**
 * One track's bends as semitones plus the range to keep writing them on.
 *
 * Shared by `songToParts` (rebuilding a ROM song) and MIDI export, so both carry
 * a song's bends the same way. A part carries one range, so this keeps the
 * smallest one the track used that its bends still fit in — counting MP2K's
 * default of 2, in force until a track states otherwise. Positions on a coarser
 * range land exactly on a finer one that divides it (2 into 12 into 24), so the
 * original pitches come back; only a track that changes range and then bends
 * past the finer one is rounded.
 */
export function trackBendsOf(
  changes: readonly { readonly tick: number; readonly kind: string; readonly value: number }[]
): { readonly bends: ImportedBend[]; readonly bendRange: number | undefined } {
  const bends = bendsOfMp2k(changes)
  const stated = changes
    .filter((change) => change.kind === 'bendRange')
    .map((change) => change.value)
  const bendRange = [...new Set([DEFAULT_BENDR, ...stated])]
    .filter((range) => bendsFitRange(bends, range))
    .sort((left, right) => left - right)[0]
  return { bends, bendRange }
}

/**
 * The inverse of `mp2kBendsOf`: one track's `BENDR`/`BEND` stream back in semitones.
 *
 * A song read from the cartridge states its bends as positions within whatever
 * range the track last set, so the range has to be walked alongside them. A range
 * change while a bend is held moves the pitch too, and is kept as a point of its own.
 */
export function bendsOfMp2k(
  changes: readonly { readonly tick: number; readonly kind: string; readonly value: number }[]
): ImportedBend[] {
  let range = DEFAULT_BENDR
  let value = BEND_CENTRE
  const bends: ImportedBend[] = []
  for (const change of [...changes].sort((left, right) => left.tick - right.tick)) {
    if (change.kind === 'bendRange') {
      range = change.value
      if (value === BEND_CENTRE) continue
    } else if (change.kind === 'bend') value = change.value
    else continue
    bends.push({
      beat: change.tick / MP2K_TICKS_PER_BEAT,
      semitones: ((value - BEND_CENTRE) / 64) * range
    })
  }
  return bends
}

export interface ImportedMixChange {
  readonly beat: number
  readonly kind: 'volume' | 'pan'
  readonly value: number
}

export interface ImportedSongParts {
  readonly voicegroup: GbaPointer
  readonly beatsPerMinute?: number
  /** Zero writes a one-shot preview; absent loops at the last note. */
  readonly loopBeats?: number
  readonly reverb?: number
}

/**
 * Several imported parts as one playable song.
 *
 * A real piece is eight or ten parts, and hearing them one at a time says
 * nothing about whether they work together — which is the only question worth
 * asking of an arrangement. Each part becomes an MP2K track, so what plays here
 * is bounded by the same channel limits the cartridge would impose.
 */
export function importedSongOfParts(
  parts: readonly ImportedPart[],
  options: ImportedSongParts
): SequencedSong {
  const toTicks = (beats: number): number => Math.round(beats * MP2K_TICKS_PER_BEAT)

  const scheduled: ScheduledNote[] = []
  parts.forEach((part, track) => {
    part.notes.forEach((note, index) => {
      scheduled.push({
        track,
        startTick: toTicks(note.beat),
        gateTicks: Math.max(1, toTicks(note.beats)),
        key: Math.max(0, Math.min(127, Math.round(note.key + (part.transpose ?? 0)))),
        velocity: Math.max(1, Math.min(127, Math.round(note.velocity))),
        voice: part.voice,
        trackVolume: part.volume ?? 127,
        pan: part.pan ?? 0,
        tied: false,
        source: { blockOffset: SYNTHETIC_BLOCK, eventIndex: index }
      })
    })
  })
  scheduled.sort((left, right) => left.startTick - right.startTick || left.track - right.track)

  const lastTick = scheduled.reduce(
    (end, note) => Math.max(end, note.startTick + note.gateTicks),
    0
  )
  const loops = options.loopBeats !== 0
  const loopTicks = options.loopBeats === undefined ? lastTick : toTicks(options.loopBeats)

  // The synth reads mix state from control changes, so a part's volume and pan
  // must arrive as events — the bare fields on a scheduled note reach nothing.
  const controlChanges: ControlChange[] = []
  parts.forEach((part, track) => {
    if (part.volume !== undefined) {
      controlChanges.push({ track, tick: 0, kind: 'volume', value: part.volume })
    }
    if (part.pan !== undefined && part.pan !== 0) {
      controlChanges.push({ track, tick: 0, kind: 'pan', value: part.pan })
    }
    for (const change of part.mixChanges ?? []) {
      controlChanges.push({
        track,
        tick: toTicks(change.beat),
        kind: change.kind,
        value: change.value
      })
    }
    for (const control of part.nativeControls ?? []) {
      controlChanges.push({
        track,
        tick: toTicks(control.beat),
        kind: control.kind,
        value: control.value
      })
    }
    const bends = mp2kBendsOf(part.bends, part.bendRange)
    if (bends) {
      controlChanges.push({ track, tick: 0, kind: 'bendRange', value: bends.range })
      for (const point of bends.points) {
        controlChanges.push({ track, tick: point.tick, kind: 'bend', value: point.value })
      }
    }
  })
  controlChanges.sort((left, right) => left.tick - right.tick || left.track - right.track)

  const header: SongHeader = {
    trackCount: Math.max(1, parts.length),
    blockCount: 0,
    priority: 0,
    reverb: options.reverb ?? 0,
    voicegroup: options.voicegroup,
    tracks: parts.map(() => GBA_ROM_BASE)
  }

  return {
    header,
    notes: scheduled,
    tempoChanges: [{ tick: 0, beatsPerMinute: options.beatsPerMinute ?? 120 }],
    controlChanges,
    lengthTicks: lastTick + MP2K_TICKS_PER_BEAT,
    trackCount: Math.max(1, parts.length),
    loops,
    loopStartTick: loops ? 0 : null,
    trackLoops: loops ? parts.map((_, track) => ({ track, atTick: loopTicks, toTick: 0 })) : [],
    canonicalTicks: loops ? loopTicks : null,
    horizonTicks: lastTick + MP2K_TICKS_PER_BEAT
  }
}

/**
 * Wraps imported notes in the same `SequencedSong` a ROM song produces.
 *
 * Going through this shape rather than straight to a bundle means an imported
 * part is played by exactly the code that plays Emerald's own music — the same
 * envelopes, channel limits and resampling. What is heard here is therefore
 * what the engine would do with these notes, which is the only thing that makes
 * the preview worth trusting before anything is written to a cartridge.
 */
export function importedSong(
  notes: readonly ImportedNote[],
  options: ImportedSongOptions
): SequencedSong {
  const toTicks = (beats: number): number => Math.round(beats * MP2K_TICKS_PER_BEAT)

  const scheduled: ScheduledNote[] = notes.map((note, index) => ({
    track: 0,
    startTick: toTicks(note.beat),
    gateTicks: Math.max(1, toTicks(note.beats)),
    key: Math.max(0, Math.min(127, Math.round(note.key))),
    velocity: Math.max(1, Math.min(127, Math.round(note.velocity))),
    voice: options.voice,
    trackVolume: 127,
    pan: 0,
    tied: false,
    source: { blockOffset: SYNTHETIC_BLOCK, eventIndex: index }
  }))

  const lastTick = scheduled.reduce(
    (end, note) => Math.max(end, note.startTick + note.gateTicks),
    0
  )
  const loopTicks = options.loopBeats === undefined ? lastTick : toTicks(options.loopBeats)

  const header: SongHeader = {
    trackCount: 1,
    blockCount: 0,
    priority: 0,
    reverb: options.reverb ?? 0,
    voicegroup: options.voicegroup,
    tracks: [GBA_ROM_BASE]
  }

  return {
    header,
    notes: scheduled,
    tempoChanges: [{ tick: 0, beatsPerMinute: options.beatsPerMinute ?? 120 }],
    controlChanges: [],
    lengthTicks: lastTick + MP2K_TICKS_PER_BEAT,
    trackCount: 1,
    loops: true,
    loopStartTick: 0,
    trackLoops: [{ track: 0, atTick: loopTicks, toTick: 0 }],
    canonicalTicks: loopTicks,
    horizonTicks: lastTick + MP2K_TICKS_PER_BEAT
  }
}
