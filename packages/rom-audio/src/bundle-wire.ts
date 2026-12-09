import type { BundleNote, SongBundle } from './bundle'
import type { ControlChange, ControlKind } from './sequencer'

/**
 * A song bundle shaped for the trip to the audio thread.
 *
 * Structured clone is cheap for typed arrays and expensive for many small
 * objects, and a bundle is mostly small objects: a 4,000-note song with 3,000
 * controller points took about 6 ms to clone, against a 2.7 ms render quantum,
 * and the receiving half of that runs on the audio thread every node shares —
 * the one rendering a key the player is holding. Notes and controller points
 * travel here as columns of one Float64Array each, plus one array of event
 * ids, which clones in a fraction of the time and rebuilds in less.
 *
 * Only what the synth reads crosses. A controller point's `source`, which
 * says which MP2K command produced it, stays behind.
 */
export interface PackedNotes {
  readonly count: number
  /** `NOTE_FIELDS` numbers per note; a missing key is NaN. */
  readonly numbers: Float64Array
  readonly eventIds: readonly (string | null)[]
}

export interface PackedControls {
  readonly count: number
  /** `CONTROL_FIELDS` numbers per point; the kind is its index in `CONTROL_KINDS`. */
  readonly numbers: Float64Array
}

export interface PackedSongBundle extends Omit<SongBundle, 'notes' | 'controlChanges'> {
  readonly notes: PackedNotes
  readonly controlChanges: PackedControls
}

const NOTE_FIELDS = 6
const CONTROL_FIELDS = 4
const CONTROL_KINDS: readonly ControlKind[] = [
  'volume',
  'pan',
  'bend',
  'bendRange',
  'modulation',
  'modulationType',
  'lfoSpeed',
  'lfoDelay',
  'tune',
  'echoVolume',
  'echoLength',
  'priority'
]
const CONTROL_KIND_INDEX = new Map(CONTROL_KINDS.map((kind, index) => [kind, index]))

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export function packNotes(notes: readonly BundleNote[]): {
  readonly notes: PackedNotes
  readonly transfer: ArrayBuffer[]
} {
  const numbers = new Float64Array(notes.length * NOTE_FIELDS)
  const eventIds: (string | null)[] = new Array(notes.length)
  for (let index = 0; index < notes.length; index += 1) {
    const note = notes[index]
    const at = index * NOTE_FIELDS
    numbers[at] = note.track
    numbers[at + 1] = note.tick
    numbers[at + 2] = note.gateTicks
    numbers[at + 3] = note.velocity
    numbers[at + 4] = note.key ?? Number.NaN
    numbers[at + 5] = note.voiceRef
    eventIds[index] = note.eventId ?? null
  }
  return {
    notes: { count: notes.length, numbers, eventIds },
    transfer: [numbers.buffer]
  }
}

export function unpackNotes(packed: PackedNotes): BundleNote[] {
  const notes: BundleNote[] = new Array(packed.count)
  const numbers = packed.numbers
  for (let index = 0; index < packed.count; index += 1) {
    const at = index * NOTE_FIELDS
    const note: Mutable<BundleNote> = {
      track: numbers[at],
      tick: numbers[at + 1],
      gateTicks: numbers[at + 2],
      velocity: numbers[at + 3],
      voiceRef: numbers[at + 5]
    }
    const key = numbers[at + 4]
    if (!Number.isNaN(key)) note.key = key
    const eventId = packed.eventIds[index]
    if (eventId !== null) note.eventId = eventId
    notes[index] = note
  }
  return notes
}

function packControls(changes: readonly ControlChange[]): {
  readonly controls: PackedControls
  readonly transfer: ArrayBuffer[]
} {
  const numbers = new Float64Array(changes.length * CONTROL_FIELDS)
  for (let index = 0; index < changes.length; index += 1) {
    const change = changes[index]
    const at = index * CONTROL_FIELDS
    const kind = CONTROL_KIND_INDEX.get(change.kind)
    if (kind === undefined) throw new Error(`Unknown controller kind ${change.kind}`)
    numbers[at] = change.track
    numbers[at + 1] = change.tick
    numbers[at + 2] = kind
    numbers[at + 3] = change.value
  }
  return { controls: { count: changes.length, numbers }, transfer: [numbers.buffer] }
}

function unpackControls(packed: PackedControls): ControlChange[] {
  const changes: ControlChange[] = new Array(packed.count)
  const numbers = packed.numbers
  for (let index = 0; index < packed.count; index += 1) {
    const at = index * CONTROL_FIELDS
    changes[index] = {
      track: numbers[at],
      tick: numbers[at + 1],
      kind: CONTROL_KINDS[numbers[at + 2]],
      value: numbers[at + 3]
    }
  }
  return changes
}

/**
 * Packs a bundle, listing the buffers that can be transferred rather than copied.
 *
 * `transferSamples` hands the sample buffers over too, which leaves the
 * caller's copies empty: only for a bundle the caller will not play again,
 * and only for samples that own their whole buffer, so a view into something
 * larger (a ROM image) is never detached.
 */
export function packSongBundle(
  bundle: SongBundle,
  options: { readonly transferSamples?: boolean } = {}
): { readonly bundle: PackedSongBundle; readonly transfer: ArrayBuffer[] } {
  const notes = packNotes(bundle.notes)
  const controls = packControls(bundle.controlChanges)
  const transfer = new Set<ArrayBuffer>([...notes.transfer, ...controls.transfer])
  if (options.transferSamples) {
    for (const sample of bundle.samples) {
      const buffer = sample.data.buffer
      if (
        buffer instanceof ArrayBuffer &&
        sample.data.byteOffset === 0 &&
        sample.data.byteLength === buffer.byteLength
      ) {
        transfer.add(buffer)
      }
    }
  }
  return {
    bundle: { ...bundle, notes: notes.notes, controlChanges: controls.controls },
    transfer: [...transfer]
  }
}

export function unpackSongBundle(packed: PackedSongBundle): SongBundle {
  return {
    ...packed,
    notes: unpackNotes(packed.notes),
    controlChanges: unpackControls(packed.controlChanges)
  }
}

/** Score order, as the synth's cursor walks it. */
export function sortScheduleNotes(notes: readonly BundleNote[]): BundleNote[] {
  return [...notes].sort((left, right) => left.tick - right.tick || left.track - right.track)
}

/** The parts of a bundle that a notes-only replacement must leave alone. */
export type ScheduleStructure = Pick<
  SongBundle,
  | 'trackCount'
  | 'loopTicks'
  | 'loopStartTicks'
  | 'reverb'
  | 'ticksPerBeat'
  | 'tempoChanges'
  | 'controlChanges'
>

/**
 * Whether `next` can replace `current`'s notes without anything else changing.
 *
 * Tempo and controller points are compared by what the synth reads of them;
 * a controller's `source` is ignored, as it is everywhere on the audio side.
 */
export function sameScheduleStructure(
  next: ScheduleStructure,
  current: ScheduleStructure
): boolean {
  if (
    next.trackCount !== current.trackCount ||
    next.loopTicks !== current.loopTicks ||
    next.loopStartTicks !== current.loopStartTicks ||
    next.reverb !== current.reverb ||
    next.ticksPerBeat !== current.ticksPerBeat ||
    next.tempoChanges.length !== current.tempoChanges.length ||
    next.controlChanges.length !== current.controlChanges.length
  ) {
    return false
  }
  for (let index = 0; index < next.tempoChanges.length; index += 1) {
    const a = next.tempoChanges[index]
    const b = current.tempoChanges[index]
    if (a.tick !== b.tick || a.beatsPerMinute !== b.beatsPerMinute) return false
  }
  for (let index = 0; index < next.controlChanges.length; index += 1) {
    const a = next.controlChanges[index]
    const b = current.controlChanges[index]
    if (a.track !== b.track || a.tick !== b.tick || a.kind !== b.kind || a.value !== b.value) {
      return false
    }
  }
  return true
}
