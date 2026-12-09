import { GBA_ROM_BASE, GbaAddressSpace, RomImage, type GbaPointer } from '@gen3/rom-core'
import { MAXIMUM_GATE, encodeTrack } from './encode-track'
import { MP2K_TICKS_PER_BEAT, type SequencedSong } from './sequencer'
import { SONG_HEADER_SIZE } from './song'
import { MP2K_COMMAND, XCMD, readTrack, type TrackEvent } from './track'
import {
  NATIVE_CONTROL_KINDS,
  mp2kBendsOf,
  trackBendsOf,
  type ImportedPart,
  type NativeControlKind
} from './song-import'

/**
 * Laying a song out as MP2K bytes.
 *
 * The step that turns imported music into something the rest of the studio can
 * treat as a song: once the bytes exist, the sequencer reads them, the piano
 * roll draws them, and the edit session changes them — none of which have to
 * know the music did not come from the cartridge.
 *
 * Nothing here decides *where* the bytes go. That is the allocator's job, and
 * until it can answer, callers put them somewhere that cannot be saved.
 */

/** Bytes a laid-out song occupies, so a caller can reserve before it writes. */
export interface SongLayout {
  readonly headerOffset: number
  readonly length: number
  /** Per track, the offset its events start at. */
  readonly trackOffsets: readonly number[]
  /** Notes whose length the format could not express and which were shortened. */
  readonly shortenedNotes: number
}

export interface SongWriteOptions {
  readonly voicegroup: GbaPointer
  readonly beatsPerMinute?: number
  /** Where the song loops back to, in ticks. Omit for a song that just ends. */
  readonly loopTicks?: number
  /**
   * Where the loop lands, in ticks. Defaults to 0 (the top). A nonzero value
   * plays everything before it exactly once — an intro outside the loop.
   */
  readonly loopStartTicks?: number
  readonly reverb?: number
  readonly priority?: number
  /** Reserved pointer slots for an editable scratch header; count stays actual. */
  readonly trackCapacity?: number
}

/**
 * Splits a track's events at a tick, on an exact event boundary.
 *
 * Waits carry the timeline, so a wait spanning the boundary is cut in two.
 * Everything at the boundary tick itself lands on the far side — a note on the
 * loop-start beat belongs to the loop. Each half is encoded separately, which
 * also guarantees the jump target begins with a full command byte: an encoder
 * run never leans on running status it has not itself established.
 */
function splitEventsAt(
  events: readonly TrackEvent[],
  tick: number
): { readonly pre: TrackEvent[]; readonly post: TrackEvent[] } {
  const pre: TrackEvent[] = []
  const post: TrackEvent[] = []
  let at = 0
  let crossed = false
  for (const event of events) {
    if (crossed) {
      post.push(event)
      continue
    }
    if (event.kind === 'wait') {
      if (at + event.ticks <= tick) {
        at += event.ticks
        pre.push(event)
        if (at === tick) crossed = true
      } else {
        const first = tick - at
        if (first > 0) pre.push({ kind: 'wait', ticks: first })
        post.push({ kind: 'wait', ticks: event.ticks - first })
        at += event.ticks
        crossed = true
      }
    } else if (at >= tick) {
      crossed = true
      post.push(event)
    } else {
      pre.push(event)
    }
  }
  return { pre, post }
}

const DEFAULT_TEMPO = 120
const DEFAULT_VOLUME = 110

type PartAction =
  | {
      readonly kind: 'control'
      readonly tick: number
      readonly control: 'volume' | 'pan'
      readonly value: number
      readonly order: number
    }
  /** A raw `BEND` byte; the part's `BENDR` is written once, up front. */
  | { readonly kind: 'bend'; readonly tick: number; readonly value: number; readonly order: number }
  /** One of MP2K's own commands, rewritten byte for byte. */
  | {
      readonly kind: 'native'
      readonly tick: number
      readonly control: NativeControlKind
      readonly value: number
      readonly order: number
    }
  | {
      readonly kind: 'note' | 'tie'
      readonly tick: number
      readonly gate: number
      readonly key: number
      readonly velocity: number
      readonly order: number
    }
  | { readonly kind: 'endTie'; readonly tick: number; readonly key: number; readonly order: number }

/**
 * One part as a track's worth of events.
 *
 * Notes carry no time of their own in this format — waits do — so a part
 * becomes an alternating stream of waits and notes. Two notes at the same tick
 * simply follow each other with no wait between, which is exactly how the
 * engine's own music writes a chord.
 */
function eventsForPart(
  part: ImportedPart,
  options: SongWriteOptions,
  withTempo: boolean
): { events: TrackEvent[]; shortened: number } {
  const events: TrackEvent[] = []
  const shortened = 0

  events.push({ kind: 'keyShift', semitones: 0 })
  if (withTempo) {
    // Tempo is global to the song but written on a track, so it goes on the
    // first one and nowhere else.
    events.push({
      kind: 'tempo',
      beatsPerMinute: Math.round(options.beatsPerMinute ?? DEFAULT_TEMPO)
    })
  }
  events.push({ kind: 'voice', voice: Math.max(0, Math.min(127, Math.round(part.voice))) })
  events.push({ kind: 'volume', value: Math.max(0, Math.min(127, part.volume ?? DEFAULT_VOLUME)) })
  if (part.pan) events.push({ kind: 'pan', value: Math.max(-64, Math.min(63, part.pan)) })
  const bends = mp2kBendsOf(part.bends, part.bendRange)
  if (bends) {
    events.push({ kind: 'parameter', command: MP2K_COMMAND.bendRange, value: bends.range })
  }

  const transpose = part.transpose ?? 0
  const scheduled: PartAction[] = [
    ...part.notes.flatMap((note, order): PartAction[] => {
      const tick = Math.max(0, Math.round(note.beat * MP2K_TICKS_PER_BEAT))
      const gate = Math.max(1, Math.round(note.beats * MP2K_TICKS_PER_BEAT))
      const key = Math.max(0, Math.min(127, Math.round(note.key + transpose)))
      const velocity = Math.max(1, Math.min(127, Math.round(note.velocity)))
      return gate > MAXIMUM_GATE
        ? [
            { kind: 'tie', tick, gate, key, velocity, order },
            { kind: 'endTie', tick: tick + gate, key, order }
          ]
        : [{ kind: 'note', tick, gate, key, velocity, order }]
    }),
    ...(part.mixChanges ?? []).map((change, order) => ({
      kind: 'control' as const,
      tick: Math.max(0, Math.round(change.beat * MP2K_TICKS_PER_BEAT)),
      control: change.kind,
      value:
        change.kind === 'volume'
          ? Math.max(0, Math.min(127, Math.round(change.value)))
          : Math.max(-64, Math.min(63, Math.round(change.value))),
      order
    })),
    ...(bends?.points ?? []).map((point, order) => ({
      kind: 'bend' as const,
      tick: point.tick,
      value: point.value,
      order
    })),
    ...(part.nativeControls ?? []).map((control, order) => ({
      kind: 'native' as const,
      tick: Math.max(0, Math.round(control.beat * MP2K_TICKS_PER_BEAT)),
      control: control.kind,
      value: control.value,
      order
    }))
  ].sort((left, right) => {
    if (left.tick !== right.tick) return left.tick - right.tick
    // A bend at a note's own tick is a pre-bend: it has to land before the note.
    const priority = (action: PartAction): number =>
      action.kind === 'control' || action.kind === 'bend' || action.kind === 'native'
        ? 0
        : action.kind === 'endTie'
          ? 1
          : 2
    const order = priority(left) - priority(right) || left.order - right.order
    if (order !== 0) return order
    return 'key' in left && 'key' in right ? left.key - right.key : 0
  })

  let tick = 0
  for (const action of scheduled) {
    if (action.tick > tick) {
      events.push({ kind: 'wait', ticks: action.tick - tick })
      tick = action.tick
    }
    if (action.kind === 'control') {
      events.push({ kind: action.control, value: action.value })
      continue
    }
    if (action.kind === 'bend') {
      events.push({ kind: 'parameter', command: MP2K_COMMAND.bend, value: action.value })
      continue
    }
    if (action.kind === 'native') {
      events.push(
        action.control === 'echoVolume' || action.control === 'echoLength'
          ? { kind: 'extended', subcommand: XCMD[action.control], values: [action.value] }
          : { kind: 'parameter', command: MP2K_COMMAND[action.control], value: action.value }
      )
      continue
    }
    if (action.kind === 'endTie') {
      events.push({ kind: 'endOfTie', key: action.key })
      continue
    }
    events.push(
      action.kind === 'tie'
        ? { kind: 'tie', key: action.key, velocity: action.velocity }
        : {
            kind: 'note',
            key: action.key,
            velocity: action.velocity,
            gateTime: action.gate
          }
    )
  }

  // Run on to the loop point so every track comes round together; a track that
  // ended early would fall silent while the others kept going.
  const end = options.loopTicks ?? tick
  if (end > tick) events.push({ kind: 'wait', ticks: end - tick })

  return { events, shortened }
}

/**
 * Writes a song into an image at a given offset.
 *
 * The layout is the engine's own: a header naming the voicegroup and pointing
 * at each track, then the tracks themselves. Written header-first so the
 * pointers can be filled in as each track lands.
 */
export function writeSongInto(
  bytes: Uint8Array,
  at: number,
  parts: readonly ImportedPart[],
  options: SongWriteOptions
): SongLayout {
  const trackCount = Math.max(1, parts.length)
  const headerCapacity = Math.max(trackCount, Math.min(10, options.trackCapacity ?? trackCount))
  const headerLength = SONG_HEADER_SIZE + headerCapacity * 4
  let cursor = at + headerLength
  const trackOffsets: number[] = []
  let shortenedNotes = 0

  parts.forEach((part, index) => {
    const { events, shortened } = eventsForPart(part, options, index === 0)
    shortenedNotes += shortened

    // A `GOTO` back to the track's own start is how the engine loops, and it
    // has to name an address, so the track's home is decided before it is
    // encoded rather than after. A nonzero loop start jumps into the middle of
    // the track instead: the intro before it plays exactly once.
    const start = cursor
    const loopStart = options.loopStartTicks ?? 0
    let encoded: Uint8Array
    if (options.loopTicks !== undefined && loopStart > 0) {
      const { pre, post } = splitEventsAt(events, loopStart)
      const preBytes = encodeTrack(pre)
      post.push({ kind: 'goto', target: (start + preBytes.length + GBA_ROM_BASE) >>> 0 })
      const postBytes = encodeTrack(post)
      encoded = new Uint8Array(preBytes.length + postBytes.length)
      encoded.set(preBytes, 0)
      encoded.set(postBytes, preBytes.length)
    } else {
      events.push(
        options.loopTicks === undefined
          ? { kind: 'end' }
          : { kind: 'goto', target: (start + GBA_ROM_BASE) >>> 0 }
      )
      encoded = encodeTrack(events)
    }
    bytes.set(encoded, start)
    trackOffsets.push(start)
    cursor += encoded.length
  })

  bytes[at] = trackCount
  bytes[at + 1] = 0
  bytes[at + 2] = Math.max(0, Math.min(255, options.priority ?? 0))
  bytes[at + 3] = Math.max(0, Math.min(255, options.reverb ?? 0))
  writeU32(bytes, at + 4, options.voicegroup >>> 0)
  trackOffsets.forEach((offset, index) => {
    writeU32(bytes, at + SONG_HEADER_SIZE + index * 4, (offset + GBA_ROM_BASE) >>> 0)
  })

  return { headerOffset: at, length: cursor - at, trackOffsets, shortenedNotes }
}

/**
 * A sequenced song back as parts, so it can be laid out again.
 *
 * The inverse of writing, and what makes a scratch song extensible: adding a
 * track means rebuilding the layout, and rebuilding needs the music that is
 * currently in it — edits included, since this reads whatever image it is
 * given. One traversal only, because a looping song repeats itself and the
 * repetitions are not extra music.
 */
export function songToParts(song: SequencedSong, sourceImage?: RomImage): ImportedPart[] {
  const clip = song.canonicalTicks ?? song.lengthTicks
  // A looping song repeats from its loop point, so an event *at* it belongs to the
  // next pass. A song that stops has no next pass: its length is the tick of its
  // last event, which has to be kept, or every rebuild loses its final note.
  const inSong = (tick: number): boolean =>
    song.canonicalTicks !== null ? tick < clip : tick <= clip
  const byTrack = new Map<number, ImportedPart>()
  const addressSpace = sourceImage ? new GbaAddressSpace(sourceImage.size) : null

  for (let track = 0; track < Math.max(1, song.trackCount); track += 1) {
    const notes = song.notes.filter((note) => note.track === track && inSong(note.startTick))
    const first = notes[0]
    const controls = song.controlChanges.filter(
      (change) =>
        change.track === track &&
        // A silent track has a zero-length clip, but its tick-zero mixer
        // commands are still real state that must survive a rebuild.
        (inSong(change.tick) || (clip === 0 && change.tick === 0)) &&
        (change.kind === 'volume' || change.kind === 'pan')
    )
    // Bends were once dropped here, so every rebuilt song lost its slides.
    const bendControls = song.controlChanges.filter(
      (change) =>
        change.track === track &&
        inSong(change.tick) &&
        (change.kind === 'bend' || change.kind === 'bendRange')
    )
    const { bends, bendRange } = trackBendsOf(bendControls)
    // Vibrato, tuning, PRIO and pseudo-echo used to be dropped here too.
    const nativeControls = song.controlChanges
      .filter(
        (change) =>
          change.track === track && inSong(change.tick) && NATIVE_CONTROL_KINDS.has(change.kind)
      )
      .map((change) => ({
        beat: change.tick / MP2K_TICKS_PER_BEAT,
        kind: change.kind as NativeControlKind,
        value: change.value
      }))
    let volume = first?.trackVolume ?? DEFAULT_VOLUME
    let pan = first?.pan ?? 0
    for (const change of controls) {
      if (change.tick > 0) continue
      if (change.kind === 'volume') volume = change.value
      else pan = change.value
    }
    const trackOffset = addressSpace?.tryToOffset(song.header.tracks[track] ?? 0) ?? null
    const initialVoice =
      trackOffset === null
        ? null
        : readTrack(sourceImage!, trackOffset).events.find((event) => event.kind === 'voice')
    byTrack.set(track, {
      // A track that plays nothing still keeps its place, so the parts above
      // and below it do not shuffle up when it is empty.
      notes: notes.map((note) => ({
        key: note.key,
        beat: note.startTick / MP2K_TICKS_PER_BEAT,
        beats: note.gateTicks / MP2K_TICKS_PER_BEAT,
        velocity: note.velocity
      })),
      voice: first?.voice ?? (initialVoice?.kind === 'voice' ? initialVoice.voice : 0),
      volume,
      pan,
      mixChanges: controls
        .filter((change) => change.tick > 0)
        .map((change) => ({
          beat: change.tick / MP2K_TICKS_PER_BEAT,
          kind: change.kind as 'volume' | 'pan',
          value: change.value
        })),
      ...(bends.length > 0 ? { bends } : {}),
      ...(bends.length > 0 && bendRange !== undefined ? { bendRange } : {}),
      ...(nativeControls.length > 0 ? { nativeControls } : {})
    })
  }

  return [...byTrack.entries()].sort((left, right) => left[0] - right[0]).map(([, part]) => part)
}

/** An empty part, for a track somebody is about to write into. */
export function emptyPart(voice = 0): ImportedPart {
  return { notes: [], voice, volume: DEFAULT_VOLUME, pan: 0 }
}

/** How much room a song would need, without writing it. */
export function songLayoutLength(
  parts: readonly ImportedPart[],
  options: SongWriteOptions
): number {
  const trackCount = Math.max(1, parts.length)
  const headerCapacity = Math.max(trackCount, Math.min(10, options.trackCapacity ?? trackCount))
  let total = SONG_HEADER_SIZE + headerCapacity * 4
  const loopStart = options.loopStartTicks ?? 0
  parts.forEach((part, index) => {
    const { events } = eventsForPart(part, options, index === 0)
    if (options.loopTicks !== undefined && loopStart > 0) {
      // Mirrors the split encoding: the far half re-establishes its own
      // command bytes, which can cost a little more than one straight run.
      const { pre, post } = splitEventsAt(events, loopStart)
      post.push({ kind: 'goto', target: GBA_ROM_BASE })
      total += encodeTrack(pre).length + encodeTrack(post).length
    } else {
      events.push(
        options.loopTicks === undefined ? { kind: 'end' } : { kind: 'goto', target: GBA_ROM_BASE }
      )
      total += encodeTrack(events).length
    }
  })
  return total
}

function writeU32(bytes: Uint8Array, at: number, value: number): void {
  bytes[at] = value & 0xff
  bytes[at + 1] = (value >>> 8) & 0xff
  bytes[at + 2] = (value >>> 16) & 0xff
  bytes[at + 3] = (value >>> 24) & 0xff
}
