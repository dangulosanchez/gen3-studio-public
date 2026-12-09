/// <reference lib="dom" />
import { BeatClick } from './beat-click'
import {
  MAX_DIRECT_SOUND_CHANNELS,
  Mp2kSynth,
  unpackNotes,
  unpackSongBundle,
  type PackedNotes,
  type PackedSongBundle,
  type SongBundle,
  type SynthEventPatch
} from '@gen3/rom-audio'

/** The keyboard's ceiling: -1 dBFS. */
const KEYBOARD_CEILING = 0.891
/** How fast the keyboard limiter lets go once a chord has passed. */
const KEYBOARD_RELEASE_SECONDS = 0.08

/**
 * The MP2K synthesiser, running on the audio thread.
 *
 * `process` is called every 128 samples and must never allocate or block — a
 * single slow call is an audible dropout. So the bundle is decoded once when it
 * arrives, the synth keeps its own buffers, and everything here only copies.
 */
class Mp2kProcessor extends AudioWorkletProcessor {
  #synth: Mp2kSynth | null = null
  #scratch: Float32Array = new Float32Array(0)
  #click: BeatClick | null = null
  #metronome = false
  #sampleRate = 48000
  #ticksPerBeat = 24
  #beatsPerBar = 4
  #lastBeat = -1
  #playing = false
  #disposed = false
  #metering = false
  #reportedVoiceCuts = -1
  #voiceCutBaseline = 0
  #clippedSamples = 0
  #outputPeak = 0
  /**
   * An editor keyboard's safety limiter.
   *
   * Every held key is mixed at its own full level, so a four-note chord on a
   * loud part goes past full scale and the output clips: chords crackled.
   * This holds the keyboard under -1 dBFS with no look-ahead (the browser's
   * compressor would add 6 ms between key and sound), and leaves it untouched
   * below that. It is the keyboard only: score playback keeps its real level
   * and still reports when it clips.
   */
  #instrument = false
  #limiterGain = 1
  #limiterRecovery = 0
  #positionFrames = 0
  #meterFrames = 0
  #positionIntervalFrames = 1
  #meterIntervalFrames = 1

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent): void => {
      const message = event.data as
        | {
            type: 'load'
            /** Packed, as the editor sends it; a plain bundle is accepted too. */
            bundle: PackedSongBundle | SongBundle
            packed?: boolean
            sampleRate: number
            loop: boolean
            /** The cartridge's budget. An instrument may use the engine's full 12. */
            maxDirectSoundVoices: number
            /** An editor keyboard: no score clock, and it rests once silent. */
            instrument?: boolean
            requestId: number
          }
        | { type: 'queueNotes'; notes: PackedNotes; requestId: string }
        | { type: 'play'; countInBeats?: number; bpm?: number }
        | { type: 'metronome'; enabled: boolean; beatsPerBar: number }
        | { type: 'pause' }
        | { type: 'dispose' }
        | { type: 'seek'; tick: number }
        | { type: 'mute'; tracks: number[] }
        | { type: 'solo'; tracks: number[] }
        | { type: 'speed'; speed: number }
        | { type: 'outputMode'; hardware?: boolean; mono?: boolean }
        | { type: 'loop'; loop: boolean }
        | { type: 'loopRange'; range: { start: number; end: number } | null }
        | { type: 'metering'; enabled: boolean }
        | { type: 'resetDiagnostics' }
        | { type: 'suppress'; eventIds: string[] }
        | { type: 'patchEvents'; patches: SynthEventPatch[] }
        | { type: 'auditionOn'; id: string; track: number; key: number; velocity: number }
        | { type: 'auditionOff'; id: string }

      if (message.type === 'dispose') {
        this.#disposed = true
        this.#playing = false
        this.#synth = null
        return
      }
      if (this.#disposed) return
      if (message.type === 'load') {
        this.#reportedVoiceCuts = -1
        this.#voiceCutBaseline = 0
        this.#clippedSamples = 0
        this.#outputPeak = 0
        const bundle = message.packed
          ? unpackSongBundle(message.bundle as PackedSongBundle)
          : (message.bundle as SongBundle)
        this.#synth = new Mp2kSynth(bundle, {
          sampleRate: message.sampleRate,
          loop: message.loop,
          maxDirectSoundVoices: message.instrument
            ? MAX_DIRECT_SOUND_CHANNELS
            : message.maxDirectSoundVoices,
          instrument: message.instrument ?? false
        })
        this.#sampleRate = message.sampleRate
        this.#instrument = message.instrument ?? false
        this.#limiterGain = 1
        this.#limiterRecovery = 1 - Math.exp(-1 / (KEYBOARD_RELEASE_SECONDS * message.sampleRate))
        this.#click = new BeatClick(message.sampleRate)
        this.#ticksPerBeat = bundle.ticksPerBeat
        this.#lastBeat = -1
        this.#playing = false
        this.#positionIntervalFrames = Math.max(1, Math.round(message.sampleRate / 30))
        this.#meterIntervalFrames = Math.max(1, Math.round(message.sampleRate / 15))
        this.#positionFrames = 0
        this.#meterFrames = 0
        this.port.postMessage({ type: 'loaded', requestId: message.requestId })
        return
      }
      if (!this.#synth) return

      if (message.type === 'resetDiagnostics') {
        this.#clippedSamples = 0
        this.#outputPeak = 0
        this.#voiceCutBaseline = this.#synth.stolenVoices
        this.#synth.clearVoiceReplacements()
        this.#reportedVoiceCuts = -1
      } else if (message.type === 'queueNotes') {
        // Checked against the playing structure and sorted on the main thread;
        // all that is left here is rebuilding the notes from their columns.
        this.#synth.queueNotes(unpackNotes(message.notes))
        this.port.postMessage({
          type: 'scheduleQueued',
          requestId: message.requestId,
          accepted: true
        })
      } else if (message.type === 'play') {
        this.#click?.startCount(message.countInBeats ?? 0, message.bpm ?? 120, this.#beatsPerBar)
        const beat = this.#synth.positionTicks / this.#ticksPerBeat
        this.#lastBeat = Number.isInteger(beat) ? -1 : Math.floor(beat)
        this.#playing = true
      } else if (message.type === 'metronome') {
        this.#metronome = message.enabled
        this.#beatsPerBar = Math.max(1, message.beatsPerBar)
      } else if (message.type === 'pause') {
        this.#playing = false
        this.port.postMessage({ type: 'activity', voices: [] })
        this.#click?.reset()
      } else if (message.type === 'seek') {
        this.#synth.seekToTick(message.tick)
        this.port.postMessage({ type: 'activity', voices: [] })
        const beat = message.tick / this.#ticksPerBeat
        this.#lastBeat = Number.isInteger(beat) ? -1 : Math.floor(beat)
      } else if (message.type === 'mute') this.#synth.setMutedTracks(message.tracks)
      else if (message.type === 'solo') this.#synth.setSoloedTracks(message.tracks)
      else if (message.type === 'speed') this.#synth.setSpeed(message.speed)
      else if (message.type === 'outputMode') this.#synth.setOutputMode(message)
      else if (message.type === 'loopRange') this.#synth.setLoopRange(message.range)
      else if (message.type === 'loop') this.#synth.setLoop(message.loop)
      else if (message.type === 'metering') this.#metering = message.enabled
      else if (message.type === 'suppress') this.#synth.setSuppressedEvents(message.eventIds)
      else if (message.type === 'patchEvents') this.#synth.setEventPatches(message.patches)
      else if (message.type === 'auditionOn') {
        if (this.#synth.auditionNoteOn(message.id, message.track, message.key, message.velocity)) {
          this.#playing = true
        }
      } else if (message.type === 'auditionOff') {
        // Releasing a key can hand a monophonic channel back to one still held,
        // which must sound even if the instrument had come to rest.
        if (this.#synth.auditionNoteOff(message.id)) this.#playing = true
      }
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#disposed) {
      for (const output of outputs) for (const channel of output) channel.fill(0)
      return false
    }
    const output = outputs[0]
    if (!output || output.length === 0) return true
    const frames = output[0].length

    if (!this.#synth || !this.#playing) {
      for (const channel of output) channel.fill(0)
      return true
    }

    // The synth speaks interleaved stereo; the worklet wants planar channels.
    if (this.#scratch.length < frames * 2) this.#scratch = new Float32Array(frames * 2)
    const scratch = this.#scratch
    let preRoll = 0
    const wasCounting = this.#click?.counting
    while (preRoll < frames && this.#click?.counting) {
      const value = this.#click.countSample()
      for (const channel of output) channel[preRoll] = value
      preRoll++
    }
    if (wasCounting && !this.#click?.counting) {
      this.#click?.reset()
      this.port.postMessage({ type: 'started' })
    }
    if (preRoll === frames) return true
    const beat = Math.floor(this.#synth.positionTicks / this.#ticksPerBeat)
    if (this.#metronome && beat !== this.#lastBeat)
      this.#click?.trigger(beat % this.#beatsPerBar === 0)
    this.#lastBeat = beat
    this.#synth.pull(scratch, frames - preRoll)

    const left = output[0]
    const right = output.length > 1 ? output[1] : output[0]
    for (let index = 0; index < frames - preRoll; index += 1) {
      const click = this.#metronome ? (this.#click?.sample() ?? 0) : 0
      left[index + preRoll] = scratch[index * 2] + click
      right[index + preRoll] = scratch[index * 2 + 1] + click
      const l = Math.abs(left[index + preRoll]),
        r = Math.abs(right[index + preRoll])
      this.#outputPeak = Math.max(this.#outputPeak, l, r)
      if (l >= 1) this.#clippedSamples++
      if (r >= 1) this.#clippedSamples++
      if (this.#instrument) {
        const peak = Math.max(l, r)
        const recovered = this.#limiterGain + (1 - this.#limiterGain) * this.#limiterRecovery
        const gain = peak * recovered > KEYBOARD_CEILING ? KEYBOARD_CEILING / peak : recovered
        this.#limiterGain = gain
        if (gain < 1) {
          left[index + preRoll] *= gain
          right[index + preRoll] *= gain
        }
      }
    }

    // Position is deliberately clocked by audio frames rather than MIDI ticks.
    // Fast songs otherwise make the real-time thread allocate and post more
    // often merely because their tempo is higher. Thirty small messages a
    // second keeps the playhead fluid without tying UI traffic to the score.
    this.#positionFrames -= frames
    if (this.#positionFrames <= 0 || this.#synth.finished) {
      this.#positionFrames += this.#positionIntervalFrames
      this.port.postMessage({
        type: 'position',
        activeVoices: this.#synth.activeVoices,
        ...(this.#reportedVoiceCuts !== this.#synth.stolenVoices
          ? { voiceReplacements: this.#synth.voiceReplacements }
          : {}),
        stolenVoices: this.#synth.stolenVoices - this.#voiceCutBaseline,
        clippedSamples: this.#clippedSamples,
        outputPeak: this.#outputPeak,
        noteCount: this.#synth.scheduledNoteCount,
        // The tick and the time both describe the end of this block of
        // output, so the main thread can map any later moment onto the score.
        tick: this.#synth.playheadTicks,
        audioTime: currentTime + frames / this.#sampleRate,
        finished: this.#synth.finished
      })
      this.#reportedVoiceCuts = this.#synth.stolenVoices
    }

    // Meters are optional and slower. The only allocation left in the process
    // callback happens while somebody can actually see a meter.
    if (this.#metering) {
      this.#meterFrames -= frames
      if (this.#meterFrames <= 0) {
        this.#meterFrames += this.#meterIntervalFrames
        this.port.postMessage({ type: 'levels', levels: Array.from(this.#synth.trackLevels) })
      }
    }
    if (this.#synth.finished) this.#playing = false

    return true
  }
}

registerProcessor('mp2k-processor', Mp2kProcessor)
