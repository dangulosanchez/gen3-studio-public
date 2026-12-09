import type { BundleNote, BundleVoice, SongBundle } from './bundle'
import { sameScheduleStructure, sortScheduleNotes } from './bundle-wire'
import { GBA_FRAME_RATE } from './sequencer'

/**
 * MP2K steps its envelopes and reverb once per audio frame, at the GBA's
 * refresh rate (`GBA_FRAME_RATE`). That rate is the engine's clock, so the
 * synth advances in whole frames and hands out samples from them. (The LFO is
 * the sequencer's, and steps per tick.)
 *
 * Tempo is counted in nominal frames: the engine advances `tempo / 150` ticks
 * a frame, 24 ticks a beat as if frames came 60 a second.
 */
const TEMPO_FRAMES_PER_SECOND = 60

const SAMPLED_ENVELOPE_MAX = 255
const CGB_ENVELOPE_MAX = 15
/** gCgb3Vol: the wave channel's 0, 25, 50, 75 and 100% for envelope 0-15. */
const WAVE_VOLUMES = [
  0, 0, 0.25, 0.25, 0.25, 0.25, 0.5, 0.5, 0.5, 0.5, 0.75, 0.75, 0.75, 0.75, 1, 1
]
const WAVE_TABLE_STEPS = 32

/**
 * A full-goal PSG voice against a full sampled one, matching RMS, not peak.
 * Fitted to mGBA's output of MUS_WEATHER_GROUDON (444), which is nothing but
 * PSG: 0.517 puts it, and five mixed songs, within 0.2 dB of the game
 * (docs/research/audio-parity-2026-10-03). It was 0.383 against the old
 * 60 Hz, velocity-multiplied envelope.
 */
const CGB_MIX_LEVEL = 0.517

/**
 * How many sampled voices sound at once.
 *
 * `MAX_DIRECTSOUND_CHANNELS` in the decomp is 12, but that is the size of the
 * engine's channel array, not the number a game uses: `m4aSoundMode` sets the
 * working count, and **Emerald asks for 5**. Every vanilla song is written to
 * that: measured across the cartridge, none ever exceeds five sampled voices.
 * Rendering at 12 therefore flatters an arrangement — it plays notes the console
 * would steal — so the default here is what the cartridge actually does, and a
 * ROM patched at the `m4aSoundMode` call site (byte 0x2E0105 in Emerald US)
 * passes its own value instead.
 */
const DEFAULT_DIRECT_SOUND_VOICES = 5

/**
 * `MAX_DIRECTSOUND_CHANNELS`: the most sampled voices the engine can hold.
 *
 * A keyboard someone is playing may use all of them. What the cartridge will
 * actually sound is still the budget above, and the score is checked against
 * that; stealing a key the player is still holding only reads as a dropped
 * note.
 */
export const MAX_DIRECT_SOUND_CHANNELS = 12

/** Below this, an idle instrument's reverb tail is inaudible and it may stop. */
const SILENCE = 2 ** -16

/** `C_V`: the centre value for pan, bend and tune. */
const CONTROLLER_CENTRE = 0x40
const PITCH_UNITS_PER_SEMITONE = 256
const VIBRATO_UNITS_PER_MOD = 16
const DEFAULT_LFO_SPEED = 22
const DEFAULT_BEND_RANGE = 2

const REVERB_SHIFT = 512
/**
 * Frames in the engine's DMA ring: PCM_DMA_BUF_SIZE / samples a frame,
 * 1584 / 224 in Emerald. The ring is what the reverb reads, so the echo comes
 * back six and seven frames late, 100 to 117 ms.
 */
const DMA_RING_FRAMES = 7

/**
 * The hardware-sound option's constants: what Emerald's m4aSoundMode word
 * (0x0094C500, freq 4) sets up. Sampled voices are mixed 224 samples a frame
 * at 13379 Hz into signed bytes; the FIFOs hold each byte until the next.
 */
const ENGINE_FRAME_SAMPLES = 224
const ENGINE_PCM_RATE = 13_379
/** mGBA runs the PSG on a 512-cycle grid: 32768 Hz. */
const PSG_SAMPLE_RATE = 32_768
/**
 * Engine bytes per unit of this synth's sampled output at gain 1.
 *
 * A byte is `sample · envR >> 8`, with envR = rightVolume · ((masterVolume+1)
 * · envelope >> 4) >> 8, rightVolume = velocity · volMR / 128 and master volume
 * 12; this synth's sample is sample/128 · velocity/127 · volume/127 · pan ·
 * envelope/255. The ratio of the two is this constant, about 51: a full,
 * centred voice is ±50 of the byte's ±128.
 */
const BYTES_PER_UNIT = (13 * 128 * 127 * 127 * 128 * 255) / 2 ** 34
/**
 * Output level, chosen so a song plays as loud as the game: measured against
 * mGBA's output across eight songs (docs/research/audio-parity-2026-10-03),
 * 0.5 was 4.8 dB hot (4.3 to 5.3 by song). The ratio of sampled to PSG voices
 * already matched, so only this changes.
 */
const DEFAULT_GAIN = 0.287

type SampledStage = 'attack' | 'decay' | 'sustain' | 'echo'
type CgbStage = 'attack' | 'decay' | 'sustain' | 'release' | 'echo'

interface Voice {
  readonly tick?: number
  readonly key?: number
  readonly definition: BundleVoice
  readonly eventId?: string
  readonly auditionId?: string
  readonly track: number
  /** The engine channel a sampled voice occupies, which decides who is stolen. */
  slot: number
  /** The track's PRIO when the note started, which the channel keeps. */
  readonly priority: number
  readonly originalVelocity: number
  readonly originalGateTicks: number
  velocity: number
  /**
   * Ticks of gate still to run, counted down per tick as MPlayMain does — not
   * converted to frames at the start, which a tempo change would make wrong.
   */
  gateTicks: number
  /** Ticks counted off so far, so an edited gate can be applied mid-note. */
  ticksElapsed: number
  framesAlive: number
  releasing: boolean
  done: boolean
  level: number
  stage: SampledStage | CgbStage
  counter: number
  position: number
  phase: number
  lfsr: number
  readonly echoVolume: number
  echoFrames: number
  /** A PSG voice's envelope target and sustain, in hardware steps (CgbModVol). */
  cgbGoal: number
  cgbSustain: number
  /** CgbPan's routing: 1 right only, -1 left only, 0 both. */
  cgbRoute: number
  /**
   * This frame's mix, worked out when its envelope stepped.
   *
   * Score voices are mixed a whole frame at once. Audition voices are mixed a
   * render quantum at a time, so a key pressed or released mid-frame is heard
   * at the next quantum rather than the next frame; they keep their gains here
   * in between. `mixing` drops when the voice is cut, or its sample runs out.
   */
  mixing: boolean
  mixLeft: number
  mixRight: number
  mixStep: number
}

/** A key a player is holding down, which a monophonic channel may hand back to. */
interface HeldAudition {
  readonly track: number
  readonly key: number
  readonly velocity: number
  readonly voiceRef: number
  /** Its CGB channel was taken by a newer key while this one stayed down. */
  suspended: boolean
}

export interface SynthOptions {
  readonly sampleRate?: number
  readonly gain?: number
  readonly interpolation?: 'linear' | 'hardware'
  /** Restart from the loop point instead of stopping. */
  readonly loop?: boolean
  /** Sampled voices the mixer may sound at once. Emerald's own setting is 5. */
  readonly maxDirectSoundVoices?: number
  /**
   * Play the bundle's instrument, not its song.
   *
   * An audition bundle carries the song's tempo map, controllers and length so
   * its voices resolve exactly as playback resolves them. As a transport those
   * would keep running under a held key: the song's automation would reach the
   * player's notes, and reaching the song's end would loop and silence them.
   * An instrument keeps the controllers' opening state, never advances or
   * loops, and finishes once it has fallen silent so the audio thread can rest.
   */
  readonly instrument?: boolean
  /**
   * The options menu's Mono, which is the game's default: a new game, or no
   * save, plays every voice in both speakers. `setOutputMode` changes it live.
   */
  readonly mono?: boolean
  /**
   * Hardware sound: mix sampled voices the way the engine does, at 13379 Hz
   * into wrapping signed bytes held until the next, and hold the PSG on the
   * 32768 Hz grid mGBA runs it on. The game's grit and aliasing; off, the
   * synth interpolates cleanly at the output rate.
   */
  readonly hardware?: boolean
}

/** How the output is presented; either may change while playing. */
export interface OutputMode {
  readonly mono?: boolean
  readonly hardware?: boolean
}

/** A command-level preview applied while the edited bundle is being rebuilt. */
export interface SynthEventPatch {
  readonly eventId: string
  readonly deltaTicks?: number
  readonly gateTicks?: number
  readonly velocity?: number
}

export interface ActiveVoice {
  readonly eventId?: string
  readonly tick?: number
  readonly key?: number
  readonly track: number
  readonly releasing: boolean
}

/**
 * A note that lost its channel. When the engine has no channel it may take, the
 * incoming note is the one lost: it is reported as both victim and incoming.
 */
export interface VoiceReplacement {
  readonly tick: number
  readonly track: number
  readonly eventId?: string
  readonly incomingTrack: number
  readonly incomingEventId?: string
  readonly releasing: boolean
  readonly audition: boolean
  readonly channel: number
}

/**
 * A pull-model MP2K synthesiser.
 *
 * The offline renderer and the AudioWorklet drive the same instance of this;
 * the only difference is who asks for samples and how fast. Nothing here touches
 * a ROM — everything it needs was resolved into the bundle — which is what lets
 * it run on the audio thread.
 *
 * Per-track muting and seeking are possible here and were not possible against a
 * pre-rendered file: state lives in the synth, so it can be changed mid-flight.
 */
export class Mp2kSynth {
  readonly sampleRate: number
  #bundle: SongBundle
  #pendingSchedule: { bundle: SongBundle; notes: BundleNote[] } | null = null
  readonly #gain: number
  readonly #interpolate: boolean
  /** Samples in the frame being drained: 803 or 804 at 48 kHz, as the rate allows. */
  #samplesPerFrame = 0
  #sampleCarry = 0
  readonly #instrument: boolean

  /**
   * The frame being drained, as interleaved stereo: the sampled voices' ring
   * frame plus the PSG, which is hardware and never reaches the ring. Audition
   * voices join it one slice at a time just before each slice is handed out.
   */
  readonly #output: Float32Array
  #frameLength = 0
  #frameOffset = 0

  /**
   * The DirectSound ring the engine mixes into and the DMA plays from, which
   * is also what carries the reverb: each frame starts from an echo of the two
   * frames the ring still holds, six and seven frames old.
   */
  readonly #ring: Float32Array[]
  #frameIndex = 0

  #voices: Voice[] = []
  /** Audition voices still to be mixed into the rest of the current frame. */
  readonly #auditionMix: Voice[] = []
  readonly #held = new Map<string, HeldAudition>()
  #notes: BundleNote[]
  #noteCursor = 0
  #controlCursor = 0
  #tempoCursor = 0
  #tickPosition = 0
  /**
   * Score time that never jumps back: a loop moves `#tickPosition` but the
   * ticks the engine counts off gates keep coming. Whole ticks of it are what
   * each frame processes; it differs from the position by whole ticks only.
   */
  #tickClock = 0
  #lastWholeTick = 0
  /** The tick the frame being drained started at, and how far it advances. */
  #frameStartTick = 0
  #frameTickSpan = 0
  #beatsPerMinute: number
  #finished = false
  #stolenVoices = 0
  #replacementLog: VoiceReplacement[] = []
  #replacementCursor = 0
  /** Set only by `predictReplacements`: voices are stepped but never mixed. */
  #analysis: VoiceReplacement[] | null = null

  /** Latest 256 replacements, in playback order. Snapshot only at telemetry cadence. */
  get voiceReplacements(): readonly VoiceReplacement[] {
    return [
      ...this.#replacementLog.slice(this.#replacementCursor),
      ...this.#replacementLog.slice(0, this.#replacementCursor)
    ]
  }

  clearVoiceReplacements(): void {
    this.#replacementLog = []
    this.#replacementCursor = 0
  }

  /**
   * Every voice one pass of the song replaces, without mixing a sample.
   *
   * Notes start, envelopes step, one-shot samples run out and channels are
   * taken exactly as in playback — only the mixing is skipped — so a score can
   * show what the engine will cut while a part is still being written. It is
   * the playback code, not a model of it: a change to how voices are chosen
   * changes this too. Mute and solo are a listening aid and are ignored, as the
   * game has neither.
   */
  static predictReplacements(
    bundle: SongBundle,
    options: Pick<SynthOptions, 'sampleRate' | 'maxDirectSoundVoices'> = {}
  ): VoiceReplacement[] {
    const synth = new Mp2kSynth(bundle, { ...options, loop: false })
    const events: VoiceReplacement[] = []
    synth.#analysis = events
    // ponytail: one pass from the top; a voice still sounding across the loop
    // wrap into the landing is not counted. Run a second pass if that matters.
    while (!synth.#finished && synth.#tickPosition < bundle.loopTicks) synth.#renderFrame()
    return events
  }

  #recordReplacement(victim: Voice, incoming: Voice): void {
    this.#stolenVoices++
    if (this.#analysis) {
      this.#analysis.push({
        tick: this.#tickPosition,
        track: victim.track,
        eventId: victim.eventId,
        incomingTrack: incoming.track,
        incomingEventId: incoming.eventId,
        releasing: victim.releasing,
        audition: false,
        channel: incoming.definition.cgbChannel
      })
      return
    }
    this.#replacementLog[this.#replacementCursor] = {
      tick: this.#tickPosition,
      track: victim.track,
      eventId: victim.eventId,
      incomingTrack: incoming.track,
      incomingEventId: incoming.eventId,
      releasing: victim.releasing,
      audition: Boolean(victim.auditionId || incoming.auditionId),
      channel: incoming.definition.cgbChannel
    }
    this.#replacementCursor = (this.#replacementCursor + 1) % 256
  }

  readonly #volumes: Float64Array
  readonly #pans: Float64Array
  readonly #bends: Float64Array
  readonly #bendRanges: Float64Array
  readonly #tunes: Float64Array
  readonly #modulations: Float64Array
  readonly #modulationTypes: Float64Array
  readonly #lfoSpeeds: Float64Array
  readonly #lfoDelays: Float64Array
  /**
   * MPlayMain's per-track LFO: `lfoSpeedC`, `lfoDelayC` and the `modM` they
   * produce. A sequencer feature, stepped once per tick, not per frame.
   */
  readonly #lfoCounters: Float64Array
  readonly #lfoDelayCounts: Float64Array
  readonly #lfoModM: Float64Array
  #lfoTickCarry = 0
  readonly #echoVolumes: Float64Array
  readonly #echoLengths: Float64Array
  readonly #priorities: Float64Array
  #muted: Set<number> = new Set()
  #soloed: Set<number> = new Set()
  #suppressedEvents: Set<string> = new Set()
  #speed = 1
  #loopRange: { start: number; end: number } | null = null
  #loopEnabled: boolean
  #mono: boolean
  #hardware: boolean
  /** Hardware sound's ring, in engine bytes: 7 frames of 224 stereo samples. */
  readonly #engineRing: Int32Array[]
  /** Hardware sound's PSG, one frame on the 32768 Hz grid. */
  readonly #psg: Float32Array
  #psgCarry = 0
  readonly #maxDirectSoundVoices: number
  /** Peak level per track for the frame just rendered, for meters. */
  readonly #trackLevels: Float32Array

  constructor(bundle: SongBundle, options: SynthOptions = {}) {
    this.#bundle = bundle
    this.sampleRate = options.sampleRate ?? 32_768
    this.#gain = options.gain ?? DEFAULT_GAIN
    this.#interpolate = (options.interpolation ?? 'linear') === 'linear'
    this.#loopEnabled = options.loop ?? false
    this.#mono = options.mono ?? false
    this.#hardware = options.hardware ?? false
    this.#engineRing = Array.from(
      { length: DMA_RING_FRAMES },
      () => new Int32Array(ENGINE_FRAME_SAMPLES * 2)
    )
    this.#psg = new Float32Array((Math.ceil(PSG_SAMPLE_RATE / GBA_FRAME_RATE) + 1) * 2)
    this.#maxDirectSoundVoices = Math.max(
      1,
      Math.round(options.maxDirectSoundVoices ?? DEFAULT_DIRECT_SOUND_VOICES)
    )
    this.#instrument = options.instrument ?? false
    this.#notes = [...bundle.notes]

    const longest = Math.ceil(this.sampleRate / GBA_FRAME_RATE) * 2
    this.#ring = Array.from({ length: DMA_RING_FRAMES }, () => new Float32Array(longest))
    this.#output = new Float32Array(longest)

    const tracks = Math.max(1, bundle.trackCount)
    this.#volumes = new Float64Array(tracks).fill(100)
    this.#pans = new Float64Array(tracks)
    this.#bends = new Float64Array(tracks).fill(CONTROLLER_CENTRE)
    this.#bendRanges = new Float64Array(tracks).fill(DEFAULT_BEND_RANGE)
    this.#tunes = new Float64Array(tracks).fill(CONTROLLER_CENTRE)
    this.#modulations = new Float64Array(tracks)
    this.#modulationTypes = new Float64Array(tracks)
    this.#lfoSpeeds = new Float64Array(tracks).fill(DEFAULT_LFO_SPEED)
    this.#lfoDelays = new Float64Array(tracks)
    this.#lfoCounters = new Float64Array(tracks)
    this.#lfoDelayCounts = new Float64Array(tracks)
    this.#lfoModM = new Float64Array(tracks)
    this.#echoVolumes = new Float64Array(tracks)
    this.#echoLengths = new Float64Array(tracks)
    this.#priorities = new Float64Array(tracks)
    this.#trackLevels = new Float32Array(tracks)
    this.#beatsPerMinute = bundle.tempoChanges[0]?.beatsPerMinute ?? 150
  }

  get finished(): boolean {
    return this.#finished
  }

  /** Voices cut short to respect the engine's channel limits. */
  get stolenVoices(): number {
    return this.#stolenVoices
  }

  /** Actual audible engine voices, sampled at the UI telemetry cadence. */
  get activeVoices(): readonly ActiveVoice[] {
    return this.#voices
      .filter(
        (v) =>
          !v.done &&
          v.level > 0 &&
          v.velocity > 0 &&
          this.#volumes[v.track] > 0 &&
          this.#audible(v.track)
      )
      .map((v) => ({
        eventId: v.eventId,
        key: v.key,
        tick: v.tick,
        track: v.track,
        releasing: v.releasing
      }))
  }

  /** Where playback has reached, in ticks. */
  get positionTicks(): number {
    return this.#tickPosition
  }

  /**
   * The tick at the last sample handed out.
   *
   * `positionTicks` is where the next engine frame starts, which runs up to a
   * frame (16.7 ms) ahead of the audio a caller has actually received. A clock
   * that anchors a playhead or a recorded note to a block of output wants the
   * tick at the end of that block, so this interpolates within the frame.
   */
  get playheadTicks(): number {
    if (this.#frameLength === 0) return this.#frameStartTick
    return this.#frameStartTick + (this.#frameTickSpan * this.#frameOffset) / this.#frameLength
  }

  /** Silences a track without removing it from the score. */
  setTrackMuted(track: number, muted: boolean): void {
    if (muted) this.#muted.add(track)
    else this.#muted.delete(track)
  }

  setMutedTracks(tracks: Iterable<number>): void {
    this.#muted = new Set(tracks)
  }

  /**
   * Solo, which overrides mute while any track is soloed.
   *
   * Kept separate from mute rather than implemented as "mute everything else",
   * so clearing solo restores whatever was muted before rather than unmuting it.
   */
  setSoloedTracks(tracks: Iterable<number>): void {
    this.#soloed = new Set(tracks)
  }

  /**
   * Silences score commands immediately while their authoritative edit catches up.
   *
   * Pattern repetitions share an event id, so deleting one command suppresses
   * every place that command plays. Voices already sounding are stopped too;
   * future repetitions are skipped when the sequencer reaches them.
   */
  setSuppressedEvents(eventIds: Iterable<string>): void {
    this.#suppressedEvents = new Set(eventIds)
    for (const voice of this.#voices) {
      if (voice.eventId && this.#suppressedEvents.has(voice.eventId)) this.#cut(voice)
    }
  }

  /**
   * Previews edits against both future notes and voices that are already sounding.
   *
   * Rebuilding the small note schedule happens on the worklet's message turn,
   * never in its render callback. Timing edits may reorder notes, so a lookup
   * layered over the original sorted array would eventually play one late.
   */
  setEventPatches(patches: Iterable<SynthEventPatch>): void {
    const byEvent = new Map<string, SynthEventPatch>()
    for (const patch of patches) byEvent.set(patch.eventId, patch)

    this.#notes = this.#bundle.notes
      .map((note) => {
        const patch = note.eventId ? byEvent.get(note.eventId) : undefined
        if (!patch) return note
        return {
          ...note,
          tick: Math.max(0, note.tick + (patch.deltaTicks ?? 0)),
          gateTicks: Math.max(1, Math.round(patch.gateTicks ?? note.gateTicks)),
          velocity: Math.max(0, Math.min(127, Math.round(patch.velocity ?? note.velocity)))
        }
      })
      .sort((left, right) => left.tick - right.tick || left.track - right.track)

    // At tick zero, before the first frame, tick-zero notes still need to fire.
    // Once rendering has begun, only future events belong in the new cursor.
    const includeCurrentTick = this.#frameIndex === 0 && this.#tickPosition === 0
    this.#noteCursor = this.#notes.findIndex((note) =>
      includeCurrentTick ? note.tick >= this.#tickPosition : note.tick > this.#tickPosition
    )
    if (this.#noteCursor < 0) this.#noteCursor = this.#notes.length

    for (const voice of this.#voices) {
      const patch = voice.eventId ? byEvent.get(voice.eventId) : undefined
      if (patch?.deltaTicks) {
        // A sounding note cannot be moved backwards in time. Stopping it is the
        // honest preview; a future destination will be started by the schedule.
        this.#cut(voice)
        continue
      }
      voice.velocity = patch?.velocity ?? voice.originalVelocity
      const gateTicks = patch?.gateTicks ?? voice.originalGateTicks
      voice.gateTicks = Math.max(0, gateTicks - voice.ticksElapsed)
      if (voice.gateTicks === 0) voice.releasing = true
      else if (voice.stage !== 'echo') voice.releasing = false
    }
  }

  get scheduledNoteCount(): number {
    return this.#notes.length
  }

  /** Prepare a notes-only replacement without disturbing this pass's voices. */
  queueSchedule(bundle: SongBundle): boolean {
    if (!sameScheduleStructure(bundle, this.#bundle)) return false
    this.queueNotes(sortScheduleNotes(bundle.notes))
    return true
  }

  /**
   * Prepares replacement notes for the next seek or loop, as `queueSchedule`
   * does, for a caller that has already checked the structure and sorted them.
   *
   * The worklet takes this path: the check and the sort run on the main
   * thread, so the audio thread's message turn only swaps an array in.
   */
  queueNotes(notes: BundleNote[]): void {
    this.#pendingSchedule = { bundle: { ...this.#bundle, notes }, notes }
  }

  /** Starts a manually played editor note without advancing score transport. */
  auditionNoteOn(id: string, track: number, key: number, velocity: number): boolean {
    const mapped = (this.#bundle.auditionVoices ?? []).find(
      (candidate) => candidate.track === track && candidate.key === key
    )
    if (!mapped) return false

    // One physical key owns one voice. Re-triggering it replaces the old hold
    // instead of leaking a second voice that can never receive its note-off.
    for (const voice of this.#voices) {
      if (voice.auditionId === id) this.#cut(voice)
    }
    const held: HeldAudition = {
      track,
      key,
      velocity: Math.max(1, Math.min(127, Math.round(velocity))),
      voiceRef: mapped.voiceRef,
      suspended: false
    }
    // Re-inserting keeps the map in press order, which is what "the most
    // recent key still held" means when a monophonic channel is handed back.
    this.#held.delete(id)
    this.#held.set(id, held)
    this.#startAudition(id, held)
    return true
  }

  /**
   * Releases the envelope belonging to one manual key hold.
   *
   * A CGB channel sounds one note at a time, so a newer key takes it from an
   * older one that is still held. Letting go of the newer key hands the channel
   * back to the most recent key still down, re-attacked, as a monophonic
   * keyboard does — otherwise holding A, tapping B and releasing B leaves
   * silence under a finger that is still pressing A. Returns true when a held
   * key was started again, so a resting worklet knows to wake.
   */
  auditionNoteOff(id: string): boolean {
    this.#held.delete(id)
    let freedChannel = -1
    for (const voice of this.#voices) {
      if (voice.auditionId !== id || voice.done) continue
      if (!voice.releasing && voice.definition.cgbChannel >= 0) {
        freedChannel = voice.definition.cgbChannel
      }
      voice.gateTicks = 0
      voice.releasing = true
      // Mid-frame, step the release now instead of at the next frame, so a key
      // let go is heard letting go at the next render quantum.
      if (this.#frameInProgress && this.#auditionMix.includes(voice)) this.#stepVoice(voice, false)
    }
    if (freedChannel < 0) return false

    let resume: [string, HeldAudition] | null = null
    for (const entry of this.#held) {
      if (
        entry[1].suspended &&
        this.#bundle.voices[entry[1].voiceRef]?.cgbChannel === freedChannel
      ) {
        resume = entry
      }
    }
    if (!resume) return false
    resume[1].suspended = false
    this.#startAudition(resume[0], resume[1])
    return true
  }

  get #frameInProgress(): boolean {
    return this.#frameOffset < this.#frameLength
  }

  /**
   * Starts a held key's voice, audible from the next render quantum.
   *
   * Inside a frame the voice takes its first envelope step immediately and
   * joins the slices still to be mixed. Waiting for the frame boundary, as a
   * score note does, would put up to a whole engine frame (16.7 ms) between
   * the key and the sound, and an uneven amount each time.
   */
  #startAudition(id: string, held: HeldAudition): void {
    this.#finished = false
    const voice = this.#startVoice(
      held.voiceRef,
      held.track,
      held.velocity,
      1,
      undefined,
      id,
      held.key
    )
    if (voice && this.#frameInProgress) {
      this.#stepVoice(voice, true)
      this.#auditionMix.push(voice)
    }
  }

  /** Playback rate as a multiple of the score's own tempo. */
  setSpeed(speed: number): void {
    this.#speed = Math.max(0.05, Math.min(4, speed))
  }

  /** A temporary composing loop, independent of the song’s saved loop. */
  setLoopRange(range: { start: number; end: number } | null): void {
    if (
      range &&
      (!Number.isFinite(range.start) ||
        !Number.isFinite(range.end) ||
        range.start < 0 ||
        range.end <= range.start ||
        range.end > this.#bundle.loopTicks)
    ) {
      throw new Error('Invalid audition loop range')
    }
    this.#loopRange = range ? { ...range } : null
  }

  setLoop(loop: boolean): void {
    this.#loopEnabled = loop
  }

  /** Changes how the output is presented from the next engine frame. */
  setOutputMode(mode: OutputMode): void {
    if (mode.mono !== undefined) this.#mono = mode.mono
    if (mode.hardware !== undefined) this.#hardware = mode.hardware
  }

  /** Per-track levels for the last frame, for meters. Reused, so copy to keep. */
  get trackLevels(): Float32Array {
    return this.#trackLevels
  }

  #audible(track: number): boolean {
    if (this.#soloed.size > 0) return this.#soloed.has(track)
    return !this.#muted.has(track)
  }

  /**
   * Jumps to a tick.
   *
   * Controllers are replayed from the start rather than reset, because a track's
   * volume at bar 30 is whatever the last volume command before it said — seeking
   * without replaying them would play the passage at the wrong level.
   */
  seekToTick(tick: number): void {
    if (this.#pendingSchedule) {
      this.#bundle = this.#pendingSchedule.bundle
      this.#notes = this.#pendingSchedule.notes
      this.#pendingSchedule = null
    }
    const target = Math.max(0, Math.min(tick, this.#bundle.loopTicks))
    this.#voices = []
    this.#auditionMix.length = 0
    this.#tickPosition = target
    this.#tickClock = target
    this.#lastWholeTick = Math.floor(target)
    this.#frameStartTick = target
    this.#frameTickSpan = 0
    this.#finished = false
    this.#frameOffset = this.#frameLength
    // Frames fall on the same samples from a given tick, every time.
    this.#sampleCarry = 0
    for (const frame of this.#ring) frame.fill(0)
    for (const frame of this.#engineRing) frame.fill(0)

    this.#lfoModM.fill(0)
    this.#lfoCounters.fill(0)
    this.#lfoDelayCounts.fill(0)
    this.#lfoTickCarry = 0
    this.#jumpTo(target)
  }

  /**
   * The loop's jump: the score moves, the sound does not.
   *
   * The engine loops with a GOTO in each track, so what is sounding keeps
   * sounding into the repeat, release tails and reverb included, and the frame
   * just mixed is still heard. Only the cursors move — and controllers are
   * replayed to the landing, as a seek does.
   */
  #jumpTo(target: number): void {
    if (this.#pendingSchedule) {
      this.#bundle = this.#pendingSchedule.bundle
      this.#notes = this.#pendingSchedule.notes
      this.#pendingSchedule = null
    }
    this.#noteCursor = 0
    while (this.#noteCursor < this.#notes.length && this.#notes[this.#noteCursor].tick < target) {
      this.#noteCursor += 1
    }
    this.#controlCursor = 0
    this.#applyControlsUpTo(target)
    this.#tempoCursor = 0
    this.#beatsPerMinute = this.#bundle.tempoChanges[0]?.beatsPerMinute ?? 150
    while (
      this.#tempoCursor < this.#bundle.tempoChanges.length &&
      this.#bundle.tempoChanges[this.#tempoCursor].tick <= target
    ) {
      this.#beatsPerMinute = this.#bundle.tempoChanges[this.#tempoCursor].beatsPerMinute
      this.#tempoCursor += 1
    }
  }

  /**
   * Fills `output` with interleaved stereo samples.
   *
   * Callers ask for whatever block size suits them — 128 in a worklet, a whole
   * song offline — and the synth renders frames as needed and hands out the
   * remainder. Returns how many sample pairs were written.
   *
   * Each slice handed out is also the point where audition voices are mixed,
   * which is what lets a key land between two engine frames. Score voices
   * were mixed when their frame was rendered, exactly as before, so what a
   * score sounds like does not depend on the size of the slices asked for.
   */
  pull(output: Float32Array, frames = output.length / 2): number {
    let written = 0
    while (written < frames) {
      if (this.#frameOffset >= this.#frameLength) {
        if (this.#finished) break
        if (this.#instrument && this.#silent()) {
          this.#rest()
          break
        }
        this.#renderFrame()
      }
      const available = (this.#frameLength - this.#frameOffset) / 2
      const take = Math.min(available, frames - written)
      const from = this.#frameOffset / 2
      for (const voice of this.#auditionMix) {
        if (voice.mixing) this.#mixVoiceRange(voice, this.#output, from, from + take)
      }
      output.set(
        this.#output.subarray(this.#frameOffset, this.#frameOffset + take * 2),
        written * 2
      )
      this.#frameOffset += take * 2
      written += take
    }
    // Silence anything not filled, so a finished song does not repeat its tail.
    if (written < frames) output.fill(0, written * 2, frames * 2)
    return written
  }

  /** No voice left and a reverb tail too quiet to hear. Checked between frames. */
  #silent(): boolean {
    for (const voice of this.#voices) if (!voice.done) return false
    for (const buffer of [...this.#ring, ...this.#engineRing]) {
      for (let index = 0; index < buffer.length; index += 1) {
        if (Math.abs(buffer[index]) > SILENCE) return false
      }
    }
    return true
  }

  /** An idle instrument stops; the next key starts it from a clean silence. */
  #rest(): void {
    this.#finished = true
    this.#voices = []
    this.#auditionMix.length = 0
    for (const frame of this.#ring) frame.fill(0)
    for (const frame of this.#engineRing) frame.fill(0)
  }

  #applyControlsUpTo(tick: number): void {
    const targets: Readonly<Record<string, Float64Array>> = {
      volume: this.#volumes,
      pan: this.#pans,
      bend: this.#bends,
      bendRange: this.#bendRanges,
      tune: this.#tunes,
      modulation: this.#modulations,
      modulationType: this.#modulationTypes,
      lfoSpeed: this.#lfoSpeeds,
      lfoDelay: this.#lfoDelays,
      echoVolume: this.#echoVolumes,
      echoLength: this.#echoLengths,
      priority: this.#priorities
    }
    while (
      this.#controlCursor < this.#bundle.controlChanges.length &&
      this.#bundle.controlChanges[this.#controlCursor].tick <= tick
    ) {
      const change = this.#bundle.controlChanges[this.#controlCursor]
      this.#controlCursor += 1
      const target = targets[change.kind]
      if (target && change.track < target.length) target[change.track] = change.value
      // ply_mod and ply_lfos: turning either off resets the LFO (clear_modM).
      if ((change.kind === 'modulation' || change.kind === 'lfoSpeed') && change.value === 0) {
        this.#clearModM(change.track)
      }
    }
  }

  #clearModM(track: number): void {
    if (track >= this.#lfoModM.length) return
    this.#lfoModM[track] = 0
    this.#lfoCounters[track] = 0
  }

  /**
   * One tick of every track's LFO, as MPlayMain runs it after the tick's
   * commands: the delay counts down first, then the counter steps by the
   * speed and the triangle it walks is scaled by the depth.
   */
  #stepLfo(): void {
    for (let track = 0; track < this.#lfoModM.length; track += 1) {
      if (this.#lfoSpeeds[track] === 0 || this.#modulations[track] === 0) continue
      if (this.#lfoDelayCounts[track] > 0) {
        this.#lfoDelayCounts[track] -= 1
        continue
      }
      const counter = (this.#lfoCounters[track] + this.#lfoSpeeds[track]) & 0xff
      this.#lfoCounters[track] = counter
      const triangle =
        counter >= 64 && counter < 192 ? 128 - counter : counter < 128 ? counter : counter - 256
      this.#lfoModM[track] = (this.#modulations[track] * triangle) >> 6
    }
  }

  #renderFrame(): void {
    const bundle = this.#bundle
    const current = this.#ring[this.#frameIndex % DMA_RING_FRAMES]
    const following = this.#ring[(this.#frameIndex + 1) % DMA_RING_FRAMES]
    // A frame is 803.65 samples at 48 kHz: whole samples, the remainder carried.
    this.#sampleCarry += this.sampleRate / GBA_FRAME_RATE
    this.#samplesPerFrame = Math.max(1, Math.floor(this.#sampleCarry))
    this.#sampleCarry -= this.#samplesPerFrame
    this.#frameLength = this.#samplesPerFrame * 2

    while (
      this.#tempoCursor < bundle.tempoChanges.length &&
      bundle.tempoChanges[this.#tempoCursor].tick <= this.#tickPosition
    ) {
      this.#beatsPerMinute = bundle.tempoChanges[this.#tempoCursor].beatsPerMinute
      this.#tempoCursor += 1
    }
    const ticksPerSecond = (this.#beatsPerMinute * bundle.ticksPerBeat * this.#speed) / 60

    this.#applyControlsUpTo(this.#tickPosition)
    // Note-offs before note-ons, as each tick runs: a gate that ends this frame
    // has let its voice go before a new note looks for a channel.
    const wholeTick = Math.floor(this.#tickClock)
    this.#countGates(wholeTick - this.#lastWholeTick, false)
    this.#lastWholeTick = wholeTick

    while (
      this.#noteCursor < this.#notes.length &&
      this.#notes[this.#noteCursor].tick <= this.#tickPosition
    ) {
      const note = this.#notes[this.#noteCursor]
      this.#noteCursor += 1
      this.#startVoice(
        note.voiceRef,
        note.track,
        note.velocity,
        note.gateTicks,
        note.eventId,
        undefined,
        note.key,
        note.tick
      )
    }

    // The ticks this frame covers, each stepping the LFO once. An instrument
    // has no score clock but keeps the song's tempo for this.
    this.#lfoTickCarry += ticksPerSecond / TEMPO_FRAMES_PER_SECOND
    while (this.#lfoTickCarry >= 1) {
      this.#lfoTickCarry -= 1
      this.#stepLfo()
    }

    // Reverb before the frame's voices are mixed in, exactly as the engine does
    // (SoundMainRAM_Reverb): the ring frame being overwritten still holds the
    // audio of seven frames ago, the next one six, and both sides of both are
    // summed into the echo.
    if (this.#analysis) {
      // Nothing is heard, so there is no reverb to carry.
    } else if (bundle.reverb === 0) {
      current.fill(0)
    } else {
      for (let index = 0; index < this.#samplesPerFrame; index += 1) {
        const at = index * 2
        const echo =
          ((current[at] + current[at + 1] + following[at] + following[at + 1]) * bundle.reverb) /
          REVERB_SHIFT
        current[at] = echo
        current[at + 1] = echo
      }
      current.fill(0, this.#frameLength)
    }

    // Then the notes just started count the ticks after their own.
    this.#countGates(0, true)

    this.#trackLevels.fill(0)
    this.#auditionMix.length = 0
    for (const voice of this.#voices) {
      if (voice.done) continue
      this.#stepVoice(voice, true)
      // Audition voices are mixed as the frame is handed out, so a key can
      // still be released (or stolen) part-way through it.
      if (voice.auditionId !== undefined) this.#auditionMix.push(voice)
      else if (voice.mixing && voice.definition.cgbChannel < 0 && !this.#hardware) {
        this.#mixVoiceRange(voice, current, 0, this.#samplesPerFrame)
      }
    }
    // The PSG is the GBA's own sound hardware, beside the ring: no reverb.
    const output = this.#output
    if (this.#hardware && !this.#analysis) this.#renderHardwareFrame(output)
    else {
      output.set(current.subarray(0, this.#frameLength))
      for (const voice of this.#voices) {
        if (voice.mixing && voice.auditionId === undefined && voice.definition.cgbChannel >= 0) {
          this.#mixVoiceRange(voice, output, 0, this.#samplesPerFrame)
        }
      }
    }
    // A voice that finished this frame still sounds in it: removing it from the
    // list does not remove it from the slices still to be mixed.
    for (let index = this.#voices.length - 1; index >= 0; index -= 1) {
      if (this.#voices[index].done) this.#voices.splice(index, 1)
    }

    this.#frameOffset = 0
    this.#frameIndex += 1
    // An instrument has no score clock: nothing to reach, and nothing to loop.
    if (this.#instrument) return
    this.#frameStartTick = this.#tickPosition
    this.#frameTickSpan = ticksPerSecond / TEMPO_FRAMES_PER_SECOND
    this.#tickPosition += this.#frameTickSpan
    this.#tickClock += this.#frameTickSpan

    const loopEnd = this.#loopRange?.end ?? bundle.loopTicks
    if (this.#tickPosition >= loopEnd) {
      if (this.#loopRange || this.#loopEnabled) {
        // A song whose tracks jump into their own middle plays the music before
        // that point once; the repeat starts where the jump lands.
        const landing = this.#loopRange?.start ?? bundle.loopStartTicks
        const carry = this.#tickPosition - loopEnd
        this.#jumpTo(landing)
        this.#tickPosition = landing + carry
        this.#frameStartTick = this.#tickPosition
        this.#frameTickSpan = 0
      } else if (this.#voices.length === 0 && this.#noteCursor >= this.#notes.length) {
        this.#finished = true
      }
    }
  }

  #startVoice(
    voiceRef: number,
    track: number,
    velocity: number,
    gateTicks: number,
    eventId?: string,
    auditionId?: string,
    key?: number,
    tick?: number
  ): Voice | null {
    if (eventId && this.#suppressedEvents.has(eventId)) return null
    const definition = this.#bundle.voices[voiceRef]
    if (!definition) return null

    const voice: Voice = {
      key,
      tick,
      definition,
      ...(eventId ? { eventId } : {}),
      ...(auditionId ? { auditionId } : {}),
      track,
      slot: -1,
      priority: Math.min(255, this.#priorities[track] ?? 0),
      originalVelocity: velocity,
      originalGateTicks: gateTicks,
      velocity,
      gateTicks: auditionId ? Number.MAX_SAFE_INTEGER : Math.max(1, gateTicks),
      ticksElapsed: 0,
      framesAlive: 0,
      releasing: false,
      done: false,
      level: 0,
      stage: 'attack',
      counter: 0,
      position: 0,
      phase: 0,
      lfsr: 0x7fff,
      echoVolume: this.#echoVolumes[track] ?? 0,
      echoFrames: this.#echoLengths[track] ?? 0,
      cgbGoal: 0,
      cgbSustain: 0,
      cgbRoute: 0,
      mixing: false,
      mixLeft: 0,
      mixRight: 0,
      mixStep: 0
    }

    // Channel limits are audible, not pedantic: the engine drops a voice to
    // make room, so busy passages thin out instead of piling up. Which voice
    // goes is `ply_note`'s rule (m4a_1.s), and it is the score's, not the
    // clock's: priority first (PRIO), then a note never takes a channel from an
    // earlier track of the same priority that is still sounding. When nothing
    // may be taken, the new note is the one that is lost.
    const priority = voice.priority
    if (definition.cgbChannel >= 0) {
      for (const other of this.#voices) {
        if (!other.done && other.definition.cgbChannel === definition.cgbChannel) {
          if (
            !other.releasing &&
            (other.priority > priority || (other.priority === priority && other.track < track)) &&
            other.auditionId === undefined &&
            auditionId === undefined
          ) {
            this.#recordReplacement(voice, voice)
            return null
          }
          // A key still held keeps its claim, to be handed the channel back.
          if (other.auditionId !== undefined && !other.releasing) {
            const held = this.#held.get(other.auditionId)
            if (held) held.suspended = true
          }
          this.#cut(other)
          this.#recordReplacement(other, voice)
        }
      }
    } else {
      const channels = this.#maxDirectSoundVoices
      const occupant: Array<Voice | undefined> = new Array(channels)
      for (const other of this.#voices) {
        if (!other.done && other.definition.cgbChannel < 0 && other.slot >= 0) {
          occupant[other.slot] = other
        }
      }
      // The first free channel; failing that, a releasing one — the lowest
      // priority, then the latest track; failing that, a sounding one of lower
      // priority than this note, or of equal priority from this track or a
      // later one, again the lowest and latest. Ties go to the higher channel,
      // as the scan does.
      let victim: Voice | undefined
      let bestPriority = priority
      let bestTrack = track
      for (let slot = 0; slot < channels; slot += 1) {
        const other = occupant[slot]
        if (!other) {
          voice.slot = slot
          victim = undefined
          break
        }
        if (auditionId !== undefined || other.auditionId !== undefined) {
          // A keyboard is not a score: keep the old, simplest rule for it.
          if (!victim || (other.releasing && !victim.releasing)) victim = other
          continue
        }
        const first = other.releasing && !victim?.releasing
        if (!first && victim?.releasing && !other.releasing) continue
        if (
          first ||
          other.priority < bestPriority ||
          (other.priority === bestPriority && other.track >= bestTrack)
        ) {
          victim = other
          bestPriority = other.priority
          bestTrack = other.track
        }
      }
      if (voice.slot < 0) {
        if (!victim) {
          this.#recordReplacement(voice, voice)
          return null
        }
        voice.slot = victim.slot
        this.#cut(victim)
        this.#recordReplacement(victim, voice)
      }
    }

    // ply_note restarts the track's LFO delay once its note has a channel.
    if (track < this.#lfoDelays.length) {
      this.#lfoDelayCounts[track] = this.#lfoDelays[track]
      if (this.#lfoDelays[track] !== 0) this.#clearModM(track)
    }
    this.#voices.push(voice)
    return voice
  }

  /** Stops a voice outright, including the rest of a frame it is part-way through. */
  #cut(voice: Voice): void {
    voice.done = true
    voice.mixing = false
  }

  /**
   * One engine frame of a voice: its LFO delay, its envelope, and its mix.
   *
   * `newFrame` is false only when a released key re-steps part-way through a
   * frame. That extra step is what makes a release start at the next render
   * quantum; a release that ends the voice outright then stops it there too.
   */
  #stepVoice(voice: Voice, newFrame: boolean): void {
    if (newFrame) voice.framesAlive += 1
    const modulation = this.#modulationFor(voice)
    if (voice.definition.kind === 'sampled') this.#advanceSampledEnvelope(voice)
    else this.#advanceCgbEnvelope(voice, newFrame)
    voice.mixing = false
    if (!newFrame && voice.done) return
    if (this.#analysis) {
      this.#runOutOfSample(voice, modulation)
      return
    }
    // Silencing does not disturb timing, so unmuting mid-song lands in the
    // right place rather than restarting the part.
    if (!this.#audible(voice.track)) return
    this.#prepareMix(voice, modulation)
    // A PSG voice's level already carries its velocity and volume (CgbModVol).
    const level =
      voice.definition.cgbChannel >= 0
        ? voice.level / CGB_ENVELOPE_MAX
        : (voice.level / SAMPLED_ENVELOPE_MAX) *
          (voice.velocity / 127) *
          (this.#volumes[voice.track] / 127)
    if (level > this.#trackLevels[voice.track]) this.#trackLevels[voice.track] = level
  }

  #modulationFor(voice: Voice): {
    readonly pitchRatio: number
    readonly amplitude: number
    readonly panOffset: number
  } {
    const track = voice.track
    const bend = this.#bends[track] - CONTROLLER_CENTRE
    const tune = this.#tunes[track] - CONTROLLER_CENTRE
    let pitchUnits = (tune + bend * this.#bendRanges[track]) * 4
    let amplitude = 1
    let panOffset = 0

    const modM = this.#lfoModM[track] ?? 0
    if (modM !== 0) {
      const type = this.#modulationTypes[track]
      if (type === 1) amplitude = (modM + 128) / 128
      else if (type === 2) panOffset = modM / 2
      else pitchUnits += VIBRATO_UNITS_PER_MOD * modM
    }

    return {
      pitchRatio: Math.pow(2, pitchUnits / PITCH_UNITS_PER_SEMITONE / 12),
      amplitude: Math.max(0, amplitude),
      panOffset
    }
  }

  /**
   * One DirectSound envelope step. The gate has already been counted for the
   * frame (`#countGates`), as MPlayMain runs before SoundMainRAM.
   */
  #advanceSampledEnvelope(voice: Voice): void {
    if (voice.stage === 'echo') {
      voice.echoFrames -= 1
      if (voice.echoFrames <= 0) voice.done = true
      return
    }

    if (voice.releasing) {
      voice.level = Math.floor((voice.level * voice.definition.release) / 256)
      if (voice.level <= voice.echoVolume) {
        if (voice.echoVolume > 0 && voice.echoFrames > 0) {
          voice.level = voice.echoVolume
          voice.stage = 'echo'
          return
        }
        voice.done = true
      }
      return
    }

    if (voice.stage === 'attack') {
      voice.level += voice.definition.attack
      if (voice.definition.attack === 0 || voice.level >= SAMPLED_ENVELOPE_MAX) {
        voice.level = SAMPLED_ENVELOPE_MAX
        voice.stage = 'decay'
      }
    } else if (voice.stage === 'decay') {
      voice.level = Math.floor((voice.level * voice.definition.decay) / 256)
      if (voice.level <= voice.definition.sustain) {
        voice.level = voice.definition.sustain
        voice.stage = 'sustain'
        if (voice.level === 0) voice.done = true
      }
    } else {
      voice.level = voice.definition.sustain
    }
  }

  /**
   * One frame of a PSG envelope, as CgbSound runs it.
   *
   * The GBA's own envelope unit steps the volume at 64 Hz, and CgbSound
   * mirrors it with a counter it decrements once a frame and twice every
   * fifteenth (`c15`), which is 64 a second. The volume climbs to a goal of
   * `(left + right) / 16` (CgbModVol), so velocity and volume are whole steps
   * of it and a quiet note has fewer steps to fall; the sustain is
   * `(goal × sustain + 15) >> 4`. A note told to start and stop at once never
   * sounds; reaching a sustain or release of nothing hands over to the track's
   * pseudo-echo, or stops.
   */
  #advanceCgbEnvelope(voice: Voice, newFrame: boolean): void {
    if (voice.stage === 'echo') {
      if (!newFrame) return
      voice.echoFrames -= 1
      if (voice.echoFrames <= 0) voice.done = true
      return
    }
    const definition = voice.definition
    let steps = newFrame && this.#frameIndex % 15 === 14 ? 2 : 1
    if (voice.framesAlive === 1 && newFrame) {
      if (voice.releasing) {
        voice.done = true
        return
      }
      this.#cgbGoal(voice)
      voice.counter = definition.attack
      voice.level = 0
      if (definition.attack === 0 && this.#cgbDecayStart(voice)) return
    } else if (voice.releasing && voice.stage !== 'release') {
      voice.stage = 'release'
      voice.counter = definition.release
      if (definition.release === 0) {
        this.#cgbEcho(voice)
        return
      }
    } else if (!this.#cgbStep(voice)) return
    for (;;) {
      voice.counter = (voice.counter - 1) & 0xff
      steps -= 1
      if (steps <= 0) return
      if (!this.#cgbStep(voice)) return
    }
  }

  /** CgbModVol: the goal from the track's volume, pan and the note's velocity. */
  #cgbGoal(voice: Voice): void {
    const track = voice.track
    const modM = this.#lfoModM[track] ?? 0
    const modT = this.#modulationTypes[track] ?? 0
    let x = (this.#volumes[track] * 64) >> 5
    if (modT === 1) x = (x * (modM + 128)) >> 7
    const y = Math.max(-128, Math.min(127, 2 * this.#pans[track] + (modT === 2 ? modM : 0)))
    const drum = voice.definition.rhythmPan ?? 0
    const right = Math.min(255, (voice.velocity * (drum + 128) * (((y + 128) * x) >> 8)) >> 14)
    const left = Math.min(255, (voice.velocity * (127 - drum) * (((127 - y) * x) >> 8)) >> 14)
    voice.cgbGoal = Math.min(CGB_ENVELOPE_MAX, (left + right) >> 4)
    // CgbPan: one side only when it is at least twice the other.
    voice.cgbRoute = right >= left ? (right >> 1 >= left ? 1 : 0) : left >> 1 >= right ? -1 : 0
    voice.cgbSustain = (voice.cgbGoal * voice.definition.sustain + 15) >> 4
  }

  /**
   * One envelope step, when the counter has run out. Returns false when the
   * voice has stopped or gone over to its echo, which counts no further.
   */
  #cgbStep(voice: Voice): boolean {
    if (voice.counter !== 0) return true
    const definition = voice.definition
    this.#cgbGoal(voice)
    if (voice.stage === 'release') {
      voice.level -= 1
      if (voice.level <= 0) return this.#cgbEcho(voice)
      voice.counter = definition.release
    } else if (voice.stage === 'sustain') {
      voice.level = voice.cgbSustain
      voice.counter = 7
    } else if (voice.stage === 'decay') {
      voice.level -= 1
      if (voice.level <= voice.cgbSustain) return this.#cgbSustainStart(voice)
      voice.counter = definition.decay
    } else {
      voice.level += 1
      if (voice.level >= voice.cgbGoal) return !this.#cgbDecayStart(voice)
      voice.counter = definition.attack
    }
    return true
  }

  /** envelope_decay_start. True when the voice stopped on the way. */
  #cgbDecayStart(voice: Voice): boolean {
    voice.stage = 'decay'
    voice.counter = voice.definition.decay
    if (voice.counter !== 0) {
      voice.level = voice.cgbGoal
      return false
    }
    return !this.#cgbSustainStart(voice)
  }

  /** envelope_sustain_start: a sustain of nothing ends the note's own sound. */
  #cgbSustainStart(voice: Voice): boolean {
    if (voice.definition.sustain === 0) return this.#cgbEcho(voice)
    voice.stage = 'sustain'
    voice.level = voice.cgbSustain
    voice.counter = 7
    return true
  }

  /** envelope_pseudoecho_start. Always false: an echo counts frames, not steps. */
  #cgbEcho(voice: Voice): boolean {
    voice.level = (voice.cgbGoal * voice.echoVolume + 0xff) >> 8
    if (voice.level > 0 && voice.echoFrames > 0) voice.stage = 'echo'
    else {
      voice.level = 0
      voice.done = true
    }
    return false
  }

  /**
   * The frame's ticks, off every score voice's gate.
   *
   * MPlayMain counts a note's gate down once per tick, before that tick's
   * commands, and SoundMainRAM mixes after: a gate that runs out in a frame is
   * released in that frame's envelope step. A note started this frame counts
   * only the ticks after its own. One whose gate runs out before it is ever
   * mixed (several ticks a frame) never sounds, as START with STOP does not.
   */
  #countGates(crossed: number, started: boolean): void {
    const whole = Math.floor(this.#tickPosition)
    for (const voice of this.#voices) {
      if (voice.done || voice.auditionId !== undefined || voice.gateTicks <= 0) continue
      if ((voice.framesAlive === 0) !== started) continue
      const ticks = started ? Math.max(0, whole - (voice.tick ?? whole)) : crossed
      if (ticks === 0) continue
      voice.ticksElapsed += ticks
      voice.gateTicks -= ticks
      if (voice.gateTicks <= 0) {
        voice.gateTicks = 0
        voice.releasing = true
      }
    }
  }

  /**
   * Works out a voice's gains and step for the frame its envelope just reached.
   *
   * Kept apart from the per-sample loop so an audition voice can be mixed in
   * slices with exactly the values a whole-frame mix would have used.
   */
  #prepareMix(
    voice: Voice,
    modulation: { pitchRatio: number; amplitude: number; panOffset: number }
  ): void {
    const definition = voice.definition
    const isCgb = definition.cgbChannel >= 0
    // The wave channel has four volumes, not sixteen (gCgb3Vol).
    const cgbLevel =
      definition.kind === 'wave' ? WAVE_VOLUMES[voice.level] : voice.level / CGB_ENVELOPE_MAX
    const level = isCgb
      ? cgbLevel * this.#gain * CGB_MIX_LEVEL
      : (voice.level / SAMPLED_ENVELOPE_MAX) * this.#gain
    if (level <= 0) return

    const track = voice.track
    // A PSG voice's velocity and volume are already in its envelope's goal.
    const amplitude = isCgb
      ? 1
      : (voice.velocity / 127) * (this.#volumes[track] / 127) * modulation.amplitude
    // TrkVolPitSet: y = 2·pan, right = (y + 128) / 128, left = (127 − y) / 128.
    // Panning moves level from one side to the other, so the near side of a
    // hard-panned part is twice what each side of a centred one gets.
    const y = Math.max(
      -128,
      Math.min(127, Math.round(2 * (this.#pans[track] + modulation.panOffset)))
    )
    // ChnVolSetAsm: a drum's own pan from its kit entry scales the two sides
    // again, (rhythmPan + 128) and (127 − rhythmPan).
    const drum = definition.rhythmPan ?? 0
    let left = ((127 - y) / 128) * ((127 - drum) / 127)
    let right = ((y + 128) / 128) * ((drum + 128) / 128)
    if (isCgb) {
      // CgbModVol: a PSG channel's volume is both sides summed, and CgbPan only
      // routes it (worked out with its goal), to one side or to both.
      left = voice.cgbRoute === 1 ? 0 : 1
      right = voice.cgbRoute === -1 ? 0 : 1
    }
    if (this.#mono) {
      // SetPokemonCryStereo(0): both DirectSound FIFOs to both speakers at half
      // level, so each side hears the two sides' mix averaged; and CgbModVol
      // routes every PSG channel to both.
      const both = isCgb ? 1 : (left + right) / 2
      left = both
      right = both
    }
    voice.mixLeft = amplitude * left * level
    voice.mixRight = amplitude * right * level

    if (definition.kind === 'sampled') {
      if (!this.#bundle.samples[definition.sampleIndex]) return
      voice.mixStep = (definition.playbackRate * modulation.pitchRatio) / this.sampleRate
    } else {
      voice.mixStep = (definition.frequency * modulation.pitchRatio) / this.sampleRate
    }
    voice.mixing = true
  }

  /**
   * Analysis's stand-in for a frame of mixing: moves a sampled voice through
   * its sample and ends a one-shot on the same frame `#mixVoiceRange` would,
   * which checks the position before each output sample.
   */
  #runOutOfSample(
    voice: Voice,
    modulation: { pitchRatio: number; amplitude: number; panOffset: number }
  ): void {
    if (voice.done || voice.definition.kind !== 'sampled') return
    this.#prepareMix(voice, modulation)
    voice.mixing = false
    const sample = this.#bundle.samples[voice.definition.sampleIndex]
    const last = voice.position + (this.#samplesPerFrame - 1) * voice.mixStep
    if (sample.loopStart === null && last >= sample.data.length) voice.done = true
    else voice.position += this.#samplesPerFrame * voice.mixStep
  }

  /**
   * One frame of hardware sound into `output`: SoundMainRAM's byte mix and
   * reverb at the engine's rate, held across the output samples as the FIFO
   * holds them, then the PSG held on its own grid.
   */
  #renderHardwareFrame(output: Float32Array): void {
    const ring = this.#engineRing[this.#frameIndex % DMA_RING_FRAMES]
    const following = this.#engineRing[(this.#frameIndex + 1) % DMA_RING_FRAMES]
    const reverb = this.#bundle.reverb
    for (let index = 0; index < ring.length; index += 2) {
      let echo = 0
      if (reverb !== 0) {
        echo =
          ((ring[index] + ring[index + 1] + following[index] + following[index + 1]) * reverb) >> 9
        if (echo & 0x80) echo += 1
      }
      ring[index] = echo
      ring[index + 1] = echo
    }
    for (const voice of this.#voices) {
      if (voice.mixing && voice.auditionId === undefined && voice.definition.cgbChannel < 0) {
        this.#mixAtEngineRate(voice, ring)
      }
    }
    // Bytes wrap: the engine adds into them with no clamp.
    for (let index = 0; index < ring.length; index += 1)
      ring[index] = ((ring[index] + 128) & 0xff) - 128
    const unit = this.#gain / BYTES_PER_UNIT
    const samples = this.#samplesPerFrame
    for (let index = 0; index < samples; index += 1) {
      const held = Math.floor((index * ENGINE_FRAME_SAMPLES) / samples) * 2
      output[index * 2] = ring[held] * unit
      output[index * 2 + 1] = ring[held + 1] * unit
    }

    this.#psgCarry += PSG_SAMPLE_RATE / GBA_FRAME_RATE
    const steps = Math.floor(this.#psgCarry)
    this.#psgCarry -= steps
    const psg = this.#psg
    psg.fill(0)
    const toGrid = this.sampleRate / PSG_SAMPLE_RATE
    for (const voice of this.#voices) {
      if (voice.mixing && voice.auditionId === undefined && voice.definition.cgbChannel >= 0) {
        const step = voice.mixStep
        voice.mixStep = step * toGrid
        this.#mixVoiceRange(voice, psg, 0, steps)
        voice.mixStep = step
      }
    }
    for (let index = 0; index < samples; index += 1) {
      const held = Math.floor((index * steps) / samples) * 2
      output[index * 2] += psg[held]
      output[index * 2 + 1] += psg[held + 1]
    }
  }

  /**
   * A sampled voice's frame at 13379 Hz, as SoundMainRAM mixes it: the sample
   * interpolated between neighbours and truncated, scaled by the side's
   * envelope volume and truncated again, added into the byte.
   */
  #mixAtEngineRate(voice: Voice, ring: Int32Array): void {
    const sample = this.#bundle.samples[voice.definition.sampleIndex]
    if (!sample) return
    const data = sample.data
    const step = (voice.mixStep * this.sampleRate) / ENGINE_PCM_RATE
    const toBytes = BYTES_PER_UNIT / this.#gain / 128
    const left = voice.mixLeft * toBytes
    const right = voice.mixRight * toBytes
    for (let index = 0; index < ENGINE_FRAME_SAMPLES; index += 1) {
      let at = voice.position | 0
      if (at >= data.length) {
        if (sample.loopStart === null) {
          voice.done = true
          voice.mixing = false
          return
        }
        const span = data.length - sample.loopStart
        voice.position = sample.loopStart + ((voice.position - data.length) % span)
        at = voice.position | 0
      }
      const here = data[at]
      const next =
        at + 1 < data.length
          ? data[at + 1]
          : sample.loopStart !== null
            ? data[sample.loopStart]
            : here
      const value = here + Math.floor((voice.position - at) * (next - here))
      ring[index * 2] += Math.floor(value * left)
      ring[index * 2 + 1] += Math.floor(value * right)
      voice.position += step
    }
  }

  /** Mixes samples `from` to `to` of the current frame, continuing where the voice left off. */
  #mixVoiceRange(voice: Voice, output: Float32Array, from: number, to: number): void {
    const definition = voice.definition
    const left = voice.mixLeft
    const right = voice.mixRight

    if (definition.kind === 'sampled') {
      const sample = this.#bundle.samples[definition.sampleIndex]
      const step = voice.mixStep

      for (let index = from; index < to; index += 1) {
        let sampleIndex = voice.position | 0
        if (sampleIndex >= sample.data.length) {
          if (sample.loopStart === null) {
            voice.done = true
            voice.mixing = false
            return
          }
          const span = sample.data.length - sample.loopStart
          voice.position = sample.loopStart + ((voice.position - sample.data.length) % span)
          sampleIndex = voice.position | 0
        }

        const currentSample = sample.data[sampleIndex]
        let value = currentSample / 128
        if (this.#interpolate) {
          const next =
            sampleIndex + 1 < sample.data.length ? sample.data[sampleIndex + 1] : currentSample
          value = (currentSample + (next - currentSample) * (voice.position - sampleIndex)) / 128
        }

        const at = index * 2
        output[at] += value * left
        output[at + 1] += value * right
        voice.position += step
      }
      return
    }

    const waveTable =
      definition.waveTableIndex >= 0 ? this.#bundle.waveTables[definition.waveTableIndex] : null
    const phaseStep = voice.mixStep

    for (let index = from; index < to; index += 1) {
      let value = 0
      if (definition.kind === 'square') {
        value = voice.phase < definition.duty ? 1 : -1
        voice.phase += phaseStep
        if (voice.phase >= 1) voice.phase -= Math.floor(voice.phase)
      } else if (definition.kind === 'wave' && waveTable) {
        const step = Math.min(WAVE_TABLE_STEPS - 1, (voice.phase * WAVE_TABLE_STEPS) | 0)
        const byte = waveTable[step >> 1]
        value = (((step & 1) === 0 ? byte >> 4 : byte & 0x0f) - 7.5) / 7.5
        voice.phase += phaseStep
        if (voice.phase >= 1) voice.phase -= Math.floor(voice.phase)
      } else {
        voice.phase += phaseStep
        while (voice.phase >= 1) {
          voice.phase -= 1
          const bit = (voice.lfsr ^ (voice.lfsr >> 1)) & 1
          voice.lfsr = (voice.lfsr >> 1) | (bit << 14)
        }
        value = (voice.lfsr & 1) === 0 ? 1 : -1
      }

      const at = index * 2
      output[at] += value * left
      output[at + 1] += value * right
    }
  }
}
