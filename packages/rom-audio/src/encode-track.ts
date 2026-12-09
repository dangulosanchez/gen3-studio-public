import { MP2K_COMMAND, MP2K_LENGTH_TABLE, type TrackEvent } from './track'

const WAIT_FIRST = 0x80
const NOTE_FIRST = 0xd0
/** Commands from here up set running status and may therefore be omitted. */
const RUNNING_STATUS_FLOOR = MP2K_COMMAND.voice

export class TrackEncodeError extends Error {
  constructor(detail: string) {
    super(`Cannot encode track: ${detail}`)
    this.name = 'TrackEncodeError'
  }
}

/** The longest wait a single command can express. */
export const MAXIMUM_WAIT = MP2K_LENGTH_TABLE[MP2K_LENGTH_TABLE.length - 1]
/** The longest gate time a single note command can express. */
export const MAXIMUM_GATE = MAXIMUM_WAIT + 0x7f

/**
 * Splits a wait into commands the format can express.
 *
 * The length table is sparse above 24 ticks, so an arbitrary rest usually needs
 * more than one wait. Taking the largest value that fits, repeatedly, is optimal
 * for this table and matches what the original data does.
 */
function waitBytes(ticks: number): number[] {
  const rounded = Math.max(0, Math.round(ticks))
  // A zero-tick wait is a real command in the original data, so it is preserved
  // rather than dropped: round-tripping has to be exact.
  if (rounded === 0) return [WAIT_FIRST]

  const bytes: number[] = []
  let remaining = rounded
  while (remaining > 0) {
    let index = 0
    for (let candidate = MP2K_LENGTH_TABLE.length - 1; candidate >= 1; candidate -= 1) {
      if (MP2K_LENGTH_TABLE[candidate] <= remaining) {
        index = candidate
        break
      }
    }
    if (index === 0) break
    bytes.push(WAIT_FIRST + index)
    remaining -= MP2K_LENGTH_TABLE[index]
  }
  return bytes
}

/**
 * Picks the note command and optional gate extension for a length.
 *
 * A note command carries a length from the table; anything between table values
 * is made up by a third argument byte the engine adds on.
 */
function noteLength(gateTicks: number): { readonly command: number; readonly extra: number } {
  const wanted = Math.min(MAXIMUM_GATE, Math.max(1, Math.round(gateTicks)))
  let index = 1
  for (let candidate = MP2K_LENGTH_TABLE.length - 1; candidate >= 1; candidate -= 1) {
    if (MP2K_LENGTH_TABLE[candidate] <= wanted) {
      index = candidate
      break
    }
  }
  // Note commands are offset by one: 0xD0 means table entry 1.
  return { command: NOTE_FIRST + index - 1, extra: wanted - MP2K_LENGTH_TABLE[index] }
}

/**
 * The argument list for a note or tie, honouring omitted values.
 *
 * Arguments are positional, so only a trailing run of them can be dropped. A
 * velocity without a key has nowhere to sit, and rather than silently writing
 * some invented key this refuses — an editor that wants to change velocity
 * alone must state the key it is changing it on.
 */
function noteArguments(key: number | null, velocity: number | null): number[] {
  if (key === null) {
    if (velocity !== null) {
      throw new TrackEncodeError('a note may not state a velocity without a key')
    }
    return []
  }
  return velocity === null ? [key] : [key, velocity]
}

function pointerBytes(pointer: number): number[] {
  return [pointer & 0xff, (pointer >>> 8) & 0xff, (pointer >>> 16) & 0xff, (pointer >>> 24) & 0xff]
}

/**
 * How many argument bytes a command will greedily consume when read back.
 *
 * Only the note family takes optional arguments, so only it can swallow bytes
 * it was not given. Everything else has a fixed count that is always written in
 * full, which is why they report no appetite at all.
 */
function greedyArity(command: number): number {
  if (command >= NOTE_FIRST) return 3
  if (command === MP2K_COMMAND.tie) return 2
  if (command === MP2K_COMMAND.endOfTie) return 1
  return 0
}

/**
 * Encodes track events back to MP2K bytes.
 *
 * The inverse of `readTrack`, and the piece every kind of editing needs. Two
 * things make it more than a lookup table.
 *
 * Running status: a command byte from 0xBD up may be omitted when it repeats the
 * last one, and that is most of why the format is compact. Omitting it is not
 * optional for round-tripping either — the original data leans on it heavily.
 *
 * Greedy arguments: a note may omit its key, its velocity, or both, so the
 * reader consumes argument bytes until it sees one with the high bit set. A
 * note that writes fewer than three would therefore swallow whatever follows,
 * which means the next event has to begin with a real command byte rather than
 * a running-status argument. In the original data a wait always sits in that
 * gap; here it is enforced, because getting it wrong desynchronises every byte
 * after it.
 */
export function encodeTrack(events: readonly TrackEvent[]): Uint8Array {
  const bytes: number[] = []
  let runningStatus = 0
  /** Argument slots the previous command would still swallow. */
  let openSlots = 0

  const emit = (command: number, args: readonly number[]): void => {
    const repeatable = command >= RUNNING_STATUS_FLOOR
    // Omitting the command byte is only safe when the previous command cannot
    // absorb our first argument, and only worth it when there is an argument to
    // write — dropping a bare command byte would drop the event entirely.
    const omit = repeatable && command === runningStatus && openSlots === 0 && args.length > 0

    if (!omit) {
      bytes.push(command)
      if (repeatable) runningStatus = command
    }
    // Fixed-arity commands are read without inspecting the byte, so their
    // arguments are written verbatim; only the note family is masked, because
    // there a high bit would end the argument list instead of being a value.
    const greedy = greedyArity(command)
    for (const arg of args) bytes.push(greedy > 0 ? arg & 0x7f : arg & 0xff)
    openSlots = Math.max(0, greedy - args.length)
  }

  /** For commands whose trailing bytes are read raw rather than as arguments. */
  const emitRaw = (...raw: number[]): void => {
    for (const byte of raw) bytes.push(byte)
    openSlots = 0
  }

  for (const event of events) {
    switch (event.kind) {
      case 'wait':
        // Waits carry no arguments and never disturb running status, but their
        // high bit does close any slots the previous command left open.
        for (const byte of waitBytes(event.ticks)) bytes.push(byte)
        openSlots = 0
        break

      case 'note': {
        const { command, extra } = noteLength(event.gateTime)
        const args = noteArguments(event.key, event.velocity)
        if (extra > 0) {
          // The extension is the third argument, so the two before it have to
          // be present for it to land in the right slot.
          if (args.length < 2) {
            throw new TrackEncodeError(
              'a note with an extended gate time must state its key and velocity'
            )
          }
          args.push(extra)
        }
        emit(command, args)
        break
      }

      case 'tie':
        emit(MP2K_COMMAND.tie, noteArguments(event.key, event.velocity))
        break

      case 'endOfTie':
        emit(MP2K_COMMAND.endOfTie, event.key === null ? [] : [event.key])
        break

      case 'tempo':
        // Stored halved, so a byte can reach 510 BPM.
        emit(MP2K_COMMAND.tempo, [Math.round(event.beatsPerMinute / 2)])
        break

      case 'voice':
        emit(MP2K_COMMAND.voice, [event.voice])
        break

      case 'volume':
        emit(MP2K_COMMAND.volume, [event.value])
        break

      case 'pan':
        // Stored biased so that 0x40 is centre.
        emit(MP2K_COMMAND.pan, [event.value + 0x40])
        break

      case 'keyShift':
        emit(MP2K_COMMAND.keyShift, [event.semitones & 0x7f])
        break

      case 'parameter':
        emit(event.command, [event.value])
        break

      case 'memoryAccess':
        emit(MP2K_COMMAND.memoryAccess, event.bytes)
        break

      case 'extended':
        emit(MP2K_COMMAND.extended, [event.subcommand, ...event.values])
        break

      case 'patternCall':
        emitRaw(MP2K_COMMAND.patternCall, ...pointerBytes(event.target))
        break

      case 'patternEnd':
        emitRaw(MP2K_COMMAND.patternEnd)
        break

      case 'repeat':
        emitRaw(MP2K_COMMAND.repeat, event.count & 0x7f, ...pointerBytes(event.target))
        break

      case 'goto':
        emitRaw(MP2K_COMMAND.goto, ...pointerBytes(event.target))
        break

      case 'end':
        emitRaw(MP2K_COMMAND.fine)
        break

      case 'unknown':
        // A byte the reader could not name cannot be written back safely:
        // emitting it blind would desynchronise everything after it.
        throw new TrackEncodeError(
          `event stream contains an unrecognised byte 0x${event.byte.toString(16)}`
        )

      default:
        throw new TrackEncodeError('event stream contains an unhandled event kind')
    }
  }

  return Uint8Array.from(bytes)
}

/** Bytes an event stream would occupy once encoded. */
export function encodedTrackLength(events: readonly TrackEvent[]): number {
  return encodeTrack(events).length
}
