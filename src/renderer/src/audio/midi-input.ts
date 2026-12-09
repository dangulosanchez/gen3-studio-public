/**
 * A MIDI keyboard as one more source of press/release pairs.
 *
 * `PerformanceInputController` already treats every source the same way; this
 * turns raw MIDI messages into its calls. Notes from every channel of every
 * connected input play the input part: a keyboard is one instrument here.
 *
 * The score has no sustain pedal, so the pedal lengthens the notes it holds.
 * A key let go while the pedal is down keeps sounding until the pedal comes up,
 * and that is also when it ends in Step and Record — what is heard is what is
 * written. Striking a sustained key again ends its old note and starts a new one.
 */
/** `at` is the message's own `performance.now()` time, when it has one. */
export interface MidiPerformanceSink {
  readonly press: (sourceId: string, key: number, velocity: number, at?: number) => void
  readonly release: (sourceId: string, at?: number) => void
}

const NOTE_OFF = 0x80
const NOTE_ON = 0x90
const CONTROL_CHANGE = 0xb0
const SUSTAIN_PEDAL = 64
const ALL_SOUND_OFF = 120
const ALL_NOTES_OFF = 123

export class MidiPerformanceInput {
  readonly #sink: MidiPerformanceSink
  /** Sources the controller is holding, by id. */
  readonly #held = new Set<string>()
  /** Held sources whose key is up but whose pedal is still down. */
  readonly #sustained = new Set<string>()
  /** Pedal state per input port and channel. */
  readonly #pedals = new Set<string>()

  constructor(sink: MidiPerformanceSink) {
    this.#sink = sink
  }

  receive(portId: string, data: ArrayLike<number>, at?: number): void {
    if (data.length < 2) return
    // Port ids are opaque; encoding keeps one from reading as another's prefix.
    const port = encodeURIComponent(portId)
    const status = data[0] & 0xf0
    const channel = data[0] & 0x0f
    const first = data[1] & 0x7f
    const second = data.length > 2 ? data[2] & 0x7f : 0
    const pedal = `${port}:${channel}`
    const source = `midi:${port}:${channel}:${first}`

    if (status === NOTE_ON && second > 0) {
      if (this.#held.has(source)) this.#end(source, at)
      this.#held.add(source)
      this.#sink.press(source, first, second, at)
    } else if (status === NOTE_OFF || status === NOTE_ON) {
      if (!this.#held.has(source)) return
      if (this.#pedals.has(pedal)) this.#sustained.add(source)
      else this.#end(source, at)
    } else if (status === CONTROL_CHANGE && first === SUSTAIN_PEDAL) {
      if (second >= 64) {
        this.#pedals.add(pedal)
        return
      }
      this.#pedals.delete(pedal)
      const prefix = `midi:${pedal}:`
      for (const held of [...this.#sustained]) if (held.startsWith(prefix)) this.#end(held, at)
    } else if (status === CONTROL_CHANGE && (first === ALL_NOTES_OFF || first === ALL_SOUND_OFF)) {
      const prefix = `midi:${pedal}:`
      this.#pedals.delete(pedal)
      for (const held of [...this.#held]) if (held.startsWith(prefix)) this.#end(held, at)
    }
  }

  /** Ends everything one input is holding, for an unplugged keyboard. */
  releasePort(portId: string): void {
    const port = encodeURIComponent(portId)
    const prefix = `midi:${port}:`
    for (const pedal of [...this.#pedals])
      if (pedal.startsWith(`${port}:`)) this.#pedals.delete(pedal)
    for (const held of [...this.#held]) if (held.startsWith(prefix)) this.#end(held)
  }

  /** Ends every note and lifts every pedal, as when input is switched off. */
  releaseAll(): void {
    this.#pedals.clear()
    for (const held of [...this.#held]) this.#end(held)
  }

  #end(source: string, at?: number): void {
    this.#held.delete(source)
    this.#sustained.delete(source)
    this.#sink.release(source, at)
  }
}
