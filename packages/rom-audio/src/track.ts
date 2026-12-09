import { GbaAddressSpace, RomImage, type GbaPointer } from '@gen3/rom-core'

/**
 * MP2K duration table, shared by wait and note commands.
 *
 * Waits index it directly (`0x80 + index`), so `W00` is a zero-tick wait. Notes
 * start one entry later (`0xD0 + index` means `table[index + 1]`), because the
 * shortest playable note is one tick rather than none.
 */
export const MP2K_LENGTH_TABLE: readonly number[] = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 28, 30,
  32, 36, 40, 42, 44, 48, 52, 54, 56, 60, 64, 66, 68, 72, 76, 78, 80, 84, 88, 90, 92, 96
]

const WAIT_FIRST = 0x80
const WAIT_LAST = 0xb0
const NOTE_FIRST = 0xd0

/** `gXcmdTable` indices worth naming; the rest are passed through untouched. */
export const XCMD = {
  wave: 1,
  attack: 4,
  decay: 5,
  sustain: 6,
  release: 7,
  echoVolume: 8,
  echoLength: 9
} as const

const XCMD_WAVE = XCMD.wave

export const MP2K_COMMAND = {
  fine: 0xb1,
  goto: 0xb2,
  patternCall: 0xb3,
  patternEnd: 0xb4,
  repeat: 0xb5,
  memoryAccess: 0xb9,
  priority: 0xba,
  tempo: 0xbb,
  keyShift: 0xbc,
  voice: 0xbd,
  volume: 0xbe,
  pan: 0xbf,
  bend: 0xc0,
  bendRange: 0xc1,
  lfoSpeed: 0xc2,
  lfoDelay: 0xc3,
  modulation: 0xc4,
  modulationType: 0xc5,
  tune: 0xc8,
  extended: 0xcd,
  endOfTie: 0xce,
  tie: 0xcf
} as const

export type TrackEvent =
  | { readonly kind: 'wait'; readonly ticks: number }
  /**
   * A null key or velocity means the byte was absent, not that it was zero.
   *
   * MP2K note arguments are positional and optional: a note may write a key and
   * omit the velocity, or omit both, in which case the engine reuses whatever
   * the track played last. Two thirds of Emerald's notes do exactly this, so
   * collapsing "absent" into a default here would both mis-pitch the music and
   * make the track impossible to write back at its original size. Resolving the
   * inheritance needs per-track state across pattern calls, which only the
   * sequencer has, so the reader reports absence and leaves it alone.
   */
  | {
      readonly kind: 'note'
      readonly key: number | null
      readonly velocity: number | null
      readonly gateTime: number
    }
  | { readonly kind: 'tie'; readonly key: number | null; readonly velocity: number | null }
  /** Null key means every tie sounding on this track ends. */
  | { readonly kind: 'endOfTie'; readonly key: number | null }
  /** Tempo is stored halved, so this carries the real beats per minute. */
  | { readonly kind: 'tempo'; readonly beatsPerMinute: number }
  | { readonly kind: 'voice'; readonly voice: number }
  | { readonly kind: 'volume'; readonly value: number }
  | { readonly kind: 'pan'; readonly value: number }
  | { readonly kind: 'keyShift'; readonly semitones: number }
  | { readonly kind: 'parameter'; readonly command: number; readonly value: number }
  | { readonly kind: 'memoryAccess'; readonly bytes: readonly number[] }
  /**
   * `XCMD`: a second command space reached through 0xCD.
   *
   * Subcommand 8 sets pseudo-echo volume and 9 its length, which together are
   * how a track asks a note to ring on after its release.
   */
  | {
      readonly kind: 'extended'
      readonly subcommand: number
      readonly values: readonly number[]
    }
  | { readonly kind: 'goto'; readonly target: GbaPointer }
  | { readonly kind: 'patternCall'; readonly target: GbaPointer }
  | { readonly kind: 'patternEnd' }
  /** `count` of zero repeats forever, matching the engine's `ply_rept`. */
  | { readonly kind: 'repeat'; readonly count: number; readonly target: GbaPointer }
  | { readonly kind: 'end' }
  | { readonly kind: 'unknown'; readonly byte: number }

export interface TrackParse {
  readonly events: readonly TrackEvent[]
  /**
   * ROM offset each event's first byte sits at, parallel to `events`.
   *
   * The format is variable-width and running status lets a command byte be
   * dropped entirely, so an event's position cannot be recomputed from the
   * events alone — it has to be recorded while walking. Anything that needs to
   * patch one command in place, rather than rewrite the whole block, needs this.
   */
  readonly eventOffsets: readonly number[]
  /** ROM offset just past the last byte consumed. */
  readonly endOffset: number
  /** True when the track ended with `FINE` or `GOTO` rather than running out. */
  readonly terminated: boolean
  readonly unknownBytes: readonly number[]
}

export class TrackParseError extends Error {
  constructor(romOffset: number, detail: string) {
    super(`Track at ROM offset 0x${romOffset.toString(16)}: ${detail}`)
    this.name = 'TrackParseError'
  }
}

/**
 * Walks one track's byte stream into events.
 *
 * The format uses running status: a command byte may be followed by more
 * argument sets, and any byte below 0x80 continues the previous command rather
 * than starting a new one. So the parser has to remember the last command and
 * decide argument counts by peeking, which is why arguments are read through
 * `takeArguments` rather than a fixed width per command.
 */
export function readTrack(rom: RomImage, romOffset: number, maximumEvents = 200_000): TrackParse {
  if (romOffset < 0 || romOffset >= rom.size) {
    throw new TrackParseError(romOffset, 'starts outside the ROM')
  }

  const addressSpace = new GbaAddressSpace(rom.size)
  const events: TrackEvent[] = []
  const eventOffsets: number[] = []
  const unknownBytes: number[] = []
  let cursor = romOffset
  let runningStatus = 0
  let terminated = false

  const peek = (): number | null => (cursor < rom.size ? rom.readU8(cursor) : null)

  /**
   * Consumes up to `limit` argument bytes, stopping at the next command.
   *
   * Only note, tie and end-of-tie take optional arguments, and this is how they
   * are recognised: the engine tests each candidate byte's high bit and stops
   * at the first command it finds.
   */
  const takeArguments = (limit: number): number[] => {
    const args: number[] = []
    while (args.length < limit) {
      const byte = peek()
      if (byte === null || byte >= 0x80) break
      args.push(byte)
      cursor += 1
    }
    return args
  }

  /**
   * Consumes exactly `count` argument bytes, whatever their high bit says.
   *
   * Every command apart from the note family has a fixed argument count and
   * reads it without looking, so a tempo of 0xD3 is a tempo of 422 BPM and not
   * a note command. Emerald has eight such arguments, all tempi in sound
   * effects, and treating them as commands turns a track's whole prologue into
   * nonsense — a tempo of zero followed by a note that was never written.
   */
  const takeFixedArguments = (count: number): number[] => {
    const args: number[] = []
    for (let index = 0; index < count; index += 1) {
      const byte = peek()
      if (byte === null) break
      args.push(byte)
      cursor += 1
    }
    return args
  }

  const readPointer = (): GbaPointer => {
    const pointer = rom.readU32LE(cursor)
    cursor += 4
    return pointer
  }

  while (events.length < maximumEvents) {
    const byte = peek()
    if (byte === null) break

    // Captured before anything is consumed, and padded out after each push, so
    // the two arrays stay in step however many events one pass appends.
    const eventStart = cursor
    const recordOffsets = (): void => {
      while (eventOffsets.length < events.length) eventOffsets.push(eventStart)
    }

    let command = byte
    if (byte < 0x80) {
      // Running status: reuse the previous command with fresh arguments.
      if (runningStatus === 0) {
        unknownBytes.push(byte)
        events.push({ kind: 'unknown', byte })
        recordOffsets()
        cursor += 1
        continue
      }
      command = runningStatus
    } else {
      cursor += 1
      // Running status is only ever set, never cleared. Commands from 0xBD up
      // become repeatable; everything below leaves the previous one standing.
      // Crucially that includes waits, so `note, wait, key velocity` is a
      // second note rather than a desync — which is how MP2K writes both
      // melodies and volume envelopes.
      if (command >= MP2K_COMMAND.voice) runningStatus = command
    }

    if (command >= WAIT_FIRST && command <= WAIT_LAST) {
      events.push({ kind: 'wait', ticks: MP2K_LENGTH_TABLE[command - WAIT_FIRST] })
      recordOffsets()
      continue
    }

    if (command >= NOTE_FIRST) {
      // key, velocity, and an optional addition to the gate time.
      const args = takeArguments(3)
      const gateIndex = command - NOTE_FIRST + 1
      events.push({
        kind: 'note',
        key: args.length > 0 ? args[0] : null,
        velocity: args.length > 1 ? args[1] : null,
        gateTime: (MP2K_LENGTH_TABLE[gateIndex] ?? 0) + (args[2] ?? 0)
      })
      recordOffsets()
      continue
    }

    switch (command) {
      case MP2K_COMMAND.fine:
        events.push({ kind: 'end' })
        recordOffsets()
        terminated = true
        return { events, eventOffsets, endOffset: cursor, terminated, unknownBytes }

      case MP2K_COMMAND.goto:
        events.push({ kind: 'goto', target: readPointer() })
        recordOffsets()
        terminated = true
        return { events, eventOffsets, endOffset: cursor, terminated, unknownBytes }

      case MP2K_COMMAND.patternCall:
        events.push({ kind: 'patternCall', target: readPointer() })
        break

      case MP2K_COMMAND.patternEnd:
        events.push({ kind: 'patternEnd' })
        break

      case MP2K_COMMAND.memoryAccess:
        events.push({ kind: 'memoryAccess', bytes: takeFixedArguments(3) })
        break

      case MP2K_COMMAND.tempo:
        // Stored halved so a byte can reach 510 BPM.
        events.push({ kind: 'tempo', beatsPerMinute: (takeFixedArguments(1)[0] ?? 0) * 2 })
        break

      case MP2K_COMMAND.voice:
        events.push({ kind: 'voice', voice: takeFixedArguments(1)[0] ?? 0 })
        break

      case MP2K_COMMAND.volume:
        events.push({ kind: 'volume', value: takeFixedArguments(1)[0] ?? 0 })
        break

      case MP2K_COMMAND.pan:
        // Stored biased so that 0x40 is centre.
        events.push({ kind: 'pan', value: (takeFixedArguments(1)[0] ?? 0x40) - 0x40 })
        break

      case MP2K_COMMAND.keyShift:
        events.push({ kind: 'keyShift', semitones: signed7(takeFixedArguments(1)[0] ?? 0) })
        break

      case MP2K_COMMAND.tie: {
        const args = takeArguments(2)
        events.push({
          kind: 'tie',
          key: args.length > 0 ? args[0] : null,
          velocity: args.length > 1 ? args[1] : null
        })
        break
      }

      case MP2K_COMMAND.endOfTie: {
        const args = takeArguments(1)
        events.push({ kind: 'endOfTie', key: args.length > 0 ? args[0] : null })
        break
      }

      case MP2K_COMMAND.repeat: {
        // Five argument bytes, not one: a count then a full pointer. Reading it
        // as a single parameter desynchronises the whole rest of the track.
        const count = takeFixedArguments(1)[0] ?? 0
        events.push({ kind: 'repeat', count, target: readPointer() })
        break
      }

      case MP2K_COMMAND.priority:
      case MP2K_COMMAND.bend:
      case MP2K_COMMAND.bendRange:
      case MP2K_COMMAND.lfoSpeed:
      case MP2K_COMMAND.lfoDelay:
      case MP2K_COMMAND.modulation:
      case MP2K_COMMAND.modulationType:
      case MP2K_COMMAND.tune:
        events.push({ kind: 'parameter', command, value: takeFixedArguments(1)[0] ?? 0 })
        break

      case MP2K_COMMAND.extended: {
        // The subcommand decides how many bytes follow: `xwave` carries a whole
        // pointer, everything else a single value.
        const subcommand = takeFixedArguments(1)[0] ?? 0
        const values = takeFixedArguments(subcommand === XCMD_WAVE ? 4 : 1)
        events.push({ kind: 'extended', subcommand, values })
        break
      }

      default:
        unknownBytes.push(command)
        events.push({ kind: 'unknown', byte: command })
        break
    }

    recordOffsets()
    if (cursor >= rom.size) break
  }

  // A goto target outside the ROM would have thrown at readPointer; reaching
  // here means the stream ran past its own end without a terminator.
  void addressSpace
  return { events, eventOffsets, endOffset: cursor, terminated, unknownBytes }
}

function signed7(value: number): number {
  return value >= 0x40 ? value - 0x80 : value
}
