import { HeardClock, heardAudioTime } from './heard-clock'
import {
  packNotes,
  packSongBundle,
  sameScheduleStructure,
  sortScheduleNotes,
  HARDWARE_TIME_SCALE,
  type OutputMode,
  type SongBundle,
  type SynthEventPatch,
  type VoiceReplacement,
  type ActiveVoice
} from '@gen3/rom-audio'
import { useCallback, useEffect, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { requireAudioContext, unlockAudio } from './audio-context'
import { sameActiveVoices } from './sounding-notes'
// Vite bundles this as its own chunk and hands back a URL, which is what
// `addModule` needs: a worklet cannot share the main bundle's module graph.
import workletUrl from './mp2k-worklet?worker&url'

export type LiveStatus = 'idle' | 'loading' | 'ready' | 'counting' | 'playing' | 'unsupported'

/** A tiny external store lets a meter/readout update without redrawing its score. */
export interface LiveValueSource<T> {
  readonly getSnapshot: () => T
  readonly subscribe: (listener: () => void) => () => void
}

class LiveValueStore<T> implements LiveValueSource<T> {
  #value: T
  readonly #listeners = new Set<() => void>()
  readonly #equal: (left: T, right: T) => boolean

  /** `equal` lets a store whose reports arrive as fresh objects stay quiet when nothing changed. */
  constructor(value: T, equal: (left: T, right: T) => boolean = Object.is) {
    this.#value = value
    this.#equal = equal
  }

  readonly getSnapshot = (): T => this.#value

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  set(value: T): void {
    if (this.#equal(value, this.#value)) return
    this.#value = value
    for (const listener of this.#listeners) listener()
  }
}

interface WireSample {
  readonly pcmBase64: string
  readonly sampleRate: number
  readonly loopStart: number | null
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** The bundle as it crosses the bridge: typed arrays arrive as base64. */
type WireBundle = Omit<SongBundle, 'samples' | 'waveTables'> & {
  readonly samples: readonly WireSample[]
  readonly waveTables: readonly string[]
}

/** Turns the wire bundle back into the typed arrays the synth expects. */
function reviveBundle(wire: unknown): SongBundle {
  const raw = wire as WireBundle
  return {
    ...raw,
    samples: raw.samples.map((sample) => {
      const bytes = decodeBase64(sample.pcmBase64)
      return {
        data: new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length),
        sampleRate: sample.sampleRate,
        loopStart: sample.loopStart
      }
    }),
    waveTables: raw.waveTables.map((table) => decodeBase64(table))
  }
}

/**
 * Live synthesis of a song, on the audio thread.
 *
 * Replaces "render a whole WAV and ship it" with "ship the score and the samples
 * and play them here", which is what makes muting, seeking and looping possible
 * at all — none of those can be done to a finished file.
 *
 * If the worklet cannot be loaded the hook reports `unsupported` rather than
 * failing, so callers can keep their existing rendered-audio path as a fallback.
 */
export interface LiveSong {
  readonly status: LiveStatus
  /**
   * The live position, without re-rendering anything.
   *
   * The transport reports where it is dozens of times a second. Putting that
   * through React means redrawing every note in the score just as often, which
   * is most of why editing while listening feels bad — so the exact value lives
   * here and only a coarse copy reaches state.
   */
  readonly positionRef: React.MutableRefObject<number>
  /** Coarse position for a small readout; subscribing does not redraw the score. */
  readonly position: LiveValueSource<number>
  readonly resetDiagnostics: () => void
  readonly activeVoices: LiveValueSource<readonly ActiveVoice[]>
  readonly voiceReplacements: LiveValueSource<readonly VoiceReplacement[]>
  readonly voiceCuts: LiveValueSource<number>
  readonly clippedSamples: LiveValueSource<number>
  readonly outputPeak: LiveValueSource<number>
  /**
   * The score position a listener is hearing at `at`, a `performance.now()`
   * time (now by default), and — during a count-in — how many seconds before
   * the first beat that is.
   *
   * The worklet renders ahead of the speakers, so its own position is early.
   * This maps through the device's output timestamp instead, and is smooth
   * between the worklet's thirty reports a second. Given an input event's own
   * time it answers for the moment the key was struck, however late the
   * handler that asks happens to run.
   */
  readonly heardPosition: (at?: number) => { readonly tick: number; readonly beforeStart: number }
  /** How far ahead of the speakers the synthesiser is, in seconds. */
  readonly latencySeconds: number
  /**
   * The open ROM's `m4aSoundMode` DirectSound budget, once a bundle is loaded.
   *
   * An instrument may sound more than this while keys are held; this stays the
   * cartridge's number so the editor can say when a chord goes past it.
   */
  readonly maxDirectSoundVoices: number | null
  readonly error: string
  /** Loads samples and voice definitions without starting score transport. */
  readonly prepare: () => Promise<boolean>
  readonly play: (options?: { tick?: number; countInBeats?: number; bpm?: number }) => Promise<void>
  readonly setMetronome: (enabled: boolean, beatsPerBar: number) => void
  /** Builds a new bundle beside the sounding one, then atomically replaces it. */
  readonly refresh: () => Promise<void>
  readonly refreshAtLoop: () => Promise<void>
  readonly pause: () => void
  readonly seek: (tick: number) => void
  readonly setMutedTracks: (tracks: readonly number[]) => void
  readonly setSoloedTracks: (tracks: readonly number[]) => void
  readonly setSpeed: (speed: number) => void
  /**
   * How the synth presents the song: `mono` as the game's default options,
   * `hardware` for the engine's own 13379 Hz byte mix. Either may be left out
   * to keep its current value; held for the player's lifetime, stored nowhere.
   */
  readonly setOutputMode: (mode: OutputMode) => void
  readonly setLoopRange: (range: { start: number; end: number } | null) => void
  readonly setLoop: (loop: boolean) => void
  readonly setMeteringEnabled: (enabled: boolean) => void
  /** Temporarily silences score commands while an edit is being committed. */
  readonly setSuppressedEvents: (eventIds: readonly string[]) => void
  /** Previews timing, gate and velocity while an authoritative bundle rebuilds. */
  readonly setEventPatches: (patches: readonly SynthEventPatch[]) => void
  /** Manual editor note input, independent of scheduled score commands. */
  readonly auditionNoteOn: (
    id: string,
    track: number,
    key: number,
    velocity: number
  ) => Promise<boolean>
  readonly auditionNoteOff: (id: string) => void
  /** Peak levels live outside React's score tree. */
  readonly meters: LiveValueSource<readonly number[]>
  readonly teardown: () => void
}

/**
 * @param revision Bumped whenever the song's content changes underneath us.
 *
 * A bundle is cached against the song it was built from, so an edited song
 * needs a way to say that the cached copy is stale. Without it the synth would
 * happily keep playing the version from before the edit.
 */
/**
 * Live synthesis of whatever bundle a caller can fetch.
 *
 * The transport, the worklet and the autoplay dance are the same whether the
 * music comes from the song table or from a file somebody just imported, so
 * this holds all of it and the caller supplies only "how do I get the bundle".
 *
 * `key` identifies what is loaded. Changing it tears the node down and fetches
 * again, which is how an edit, a different song, or a different instrument
 * assignment all reach the audio thread.
 *
 * `role` says what the node is for. A `transport` plays the bundle's score. An
 * `instrument` is a keyboard someone is playing: its synth keeps no score
 * clock (so neither the song's automation nor its loop point can reach a held
 * key), it may use every sampled voice the engine has, and it rests once
 * silent instead of posting telemetry for as long as the editor is open.
 */
export function useLiveBundle(
  key: string | null,
  fetchBundle: () => Promise<{
    bundle: unknown
    reason: string
    maxDirectSoundVoices: number
  } | null>,
  role: 'transport' | 'instrument' = 'transport'
): LiveSong {
  const [status, setStatus] = useState<LiveStatus>('idle')
  const statusRef = useRef<LiveStatus>('idle')
  const positionRef = useRef(0)
  const reportedAtRef = useRef(0)
  const [heardClock] = useState(() => new HeardClock())
  const timingBundleRef = useRef<SongBundle | null>(null)
  const playRequestRef = useRef(0)
  const [clippedSamples] = useState(() => new LiveValueStore(0))
  const [outputPeak] = useState(() => new LiveValueStore(0))
  const [activeVoices] = useState(
    () => new LiveValueStore<readonly ActiveVoice[]>([], sameActiveVoices)
  )
  const [voiceReplacements] = useState(() => new LiveValueStore<readonly VoiceReplacement[]>([]))
  const [voiceCuts] = useState(() => new LiveValueStore(0))
  const [position] = useState(() => new LiveValueStore(0))
  const [meters] = useState(() => new LiveValueStore<readonly number[]>([]))
  const [latencySeconds, setLatencySeconds] = useState(0)
  const [maxDirectSoundVoices, setMaxDirectSoundVoices] = useState<number | null>(null)
  const [error, setErrorState] = useState('')
  // Mirrored so the note-on path can clear an error without scheduling a
  // render of the editor that owns this hook on every key press.
  const errorRef = useRef('')
  const setError = useCallback((message: string): void => {
    errorRef.current = message
    setErrorState(message)
  }, [])

  const nodeRef = useRef<{ node: AudioWorkletNode; gain: GainNode } | null>(null)
  const loadedKeyRef = useRef<string | null>(null)
  const preparingRef = useRef<{ key: string; promise: Promise<boolean> } | null>(null)
  const moduleReadyRef = useRef<Promise<void> | null>(null)
  const unsupportedRef = useRef(false)
  const generationRef = useRef(0)
  const mutedRef = useRef<readonly number[]>([])
  const soloedRef = useRef<readonly number[]>([])
  const speedRef = useRef(1)
  const outputModeRef = useRef<OutputMode>({})
  const loopRef = useRef(true)
  const loopRangeRef = useRef<{ start: number; end: number } | null>(null)
  const meteringRef = useRef(false)
  const metronomeRef = useRef({ enabled: false, beatsPerBar: 4 })
  const suppressedEventsRef = useRef<readonly string[]>([])

  const updateStatus = useCallback((next: LiveStatus): void => {
    statusRef.current = next
    setStatus(next)
  }, [])

  const teardown = useCallback((): void => {
    generationRef.current += 1
    playRequestRef.current += 1
    heardClock.reset(null)
    timingBundleRef.current = null
    loopRangeRef.current = null
    const active = nodeRef.current
    nodeRef.current = null
    loadedKeyRef.current = null
    preparingRef.current = null
    if (active) {
      active.node.port.postMessage({ type: 'dispose' })
      active.node.port.onmessage = null
      active.node.disconnect()
      active.gain.disconnect()
    }
    updateStatus('idle')
    setMaxDirectSoundVoices(null)
    positionRef.current = 0
    suppressedEventsRef.current = []
    position.set(0)
    meters.set([])
    voiceCuts.set(0)
    voiceReplacements.set([])
    activeVoices.set([])
    clippedSamples.set(0)
    outputPeak.set(0)
  }, [
    heardClock,
    meters,
    position,
    voiceCuts,
    activeVoices,
    voiceReplacements,
    clippedSamples,
    outputPeak,
    updateStatus
  ])

  useEffect(() => teardown, [teardown, key])

  /** Loads a replacement node silently, then crossfades it over the active one. */
  const install = useCallback(
    async (
      playing: boolean,
      preservePosition: boolean,
      preservePlaybackState = false
    ): Promise<boolean> => {
      if (!key) return false
      const generation = generationRef.current + 1
      generationRef.current = generation
      const context = requireAudioContext()
      let candidate: { node: AudioWorkletNode; gain: GainNode } | null = null
      let moduleLoaded = false

      try {
        moduleReadyRef.current ??= context.audioWorklet.addModule(workletUrl)
        await moduleReadyRef.current
        moduleLoaded = true
        unsupportedRef.current = false
        if (generation !== generationRef.current) return false

        const result = await fetchBundle()
        if (generation !== generationRef.current) return false
        if (!result || !result.bundle) {
          setError(result?.reason || 'That produced nothing to play')
          return false
        }

        const node = new AudioWorkletNode(context, 'mp2k-processor', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2]
        })
        const gain = context.createGain()
        const old = nodeRef.current
        gain.gain.value = old ? 0 : 1
        node.connect(gain)
        gain.connect(context.destination)
        candidate = { node, gain }

        const requestId = generation
        const loaded = new Promise<void>((resolve, reject) => {
          node.onprocessorerror = () => reject(new Error('The MP2K audio processor stopped'))
          node.port.onmessage = (event: MessageEvent) => {
            const message = event.data as
              | { type: 'loaded'; requestId: number }
              | { type: 'scheduleQueued'; requestId: string; accepted: boolean }
              | {
                  type: 'position'
                  activeVoices: readonly ActiveVoice[]
                  tick: number
                  audioTime: number
                  finished: boolean
                  voiceReplacements?: readonly VoiceReplacement[]
                  stolenVoices: number
                  clippedSamples: number
                  outputPeak: number
                }
              | { type: 'activity'; voices: readonly ActiveVoice[] }
              | { type: 'levels'; levels: number[] }
              | { type: 'started' }

            if (message.type === 'scheduleQueued') return
            if (message.type === 'loaded') {
              if (message.requestId === requestId) {
                node.onprocessorerror = null
                resolve()
              }
              return
            }
            // A retiring node may still have a final message in flight. Only
            // the active transport is allowed to move the shared UI stores.
            if (nodeRef.current?.node !== node) return
            if (message.type === 'started') {
              if (statusRef.current === 'counting') updateStatus('playing')
              return
            }
            if (message.type === 'activity') {
              activeVoices.set(message.voices)
              return
            }
            if (message.type === 'levels') {
              meters.set(message.levels)
              return
            }

            heardClock.record({ tick: message.tick, audioTime: message.audioTime })
            activeVoices.set(message.activeVoices)
            voiceCuts.set(message.stolenVoices)
            if (message.voiceReplacements) voiceReplacements.set(message.voiceReplacements)
            clippedSamples.set(message.clippedSamples)
            outputPeak.set(message.outputPeak)
            positionRef.current = message.tick
            const now = performance.now()
            if (now - reportedAtRef.current > 120) {
              reportedAtRef.current = now
              position.set(message.tick)
            }
            if (message.finished) updateStatus('ready')
          }
        })

        const revived = reviveBundle(result.bundle)
        // Packed and transferred, so the audio thread — shared with whatever the
        // player is holding on another node — rebuilds columns instead of
        // deserialising thousands of objects. The samples go with it: only the
        // timing fields of `revived` are read again on this side.
        const packed = packSongBundle(revived, { transferSamples: true })
        node.port.postMessage(
          {
            type: 'load',
            requestId,
            bundle: packed.bundle,
            packed: true,
            sampleRate: context.sampleRate,
            loop: loopRef.current,
            maxDirectSoundVoices: result.maxDirectSoundVoices,
            instrument: role === 'instrument'
          },
          packed.transfer
        )
        await loaded
        if (generation !== generationRef.current) {
          node.port.onmessage = null
          node.port.postMessage({ type: 'dispose' })
          node.disconnect()
          gain.disconnect()
          return false
        }

        const resumeAt = preservePosition ? positionRef.current : 0
        node.port.postMessage({ type: 'loopRange', range: loopRangeRef.current })
        node.port.postMessage({ type: 'mute', tracks: [...mutedRef.current] })
        node.port.postMessage({ type: 'solo', tracks: [...soloedRef.current] })
        node.port.postMessage({ type: 'speed', speed: speedRef.current })
        node.port.postMessage({ type: 'outputMode', ...outputModeRef.current })
        node.port.postMessage({ type: 'metering', enabled: meteringRef.current })
        node.port.postMessage({ type: 'metronome', ...metronomeRef.current })
        node.port.postMessage({ type: 'suppress', eventIds: [...suppressedEventsRef.current] })
        if (resumeAt > 0) node.port.postMessage({ type: 'seek', tick: resumeAt })
        const shouldPlay = preservePlaybackState ? statusRef.current === 'playing' : playing
        if (shouldPlay) node.port.postMessage({ type: 'play' })

        // The heard clock keeps its history: the replacement reports on the
        // same context clock, so moments heard from the old node still map.
        timingBundleRef.current = revived
        nodeRef.current = candidate
        voiceCuts.set(0)
        voiceReplacements.set([])
        activeVoices.set([])
        clippedSamples.set(0)
        outputPeak.set(0)
        loadedKeyRef.current = key
        setLatencySeconds((context.outputLatency || 0) + (context.baseLatency || 0))
        setMaxDirectSoundVoices(result.maxDirectSoundVoices)

        if (old) {
          const now = context.currentTime
          const end = now + 0.025
          old.gain.gain.cancelScheduledValues(now)
          old.gain.gain.setValueAtTime(old.gain.gain.value, now)
          old.gain.gain.linearRampToValueAtTime(0, end)
          gain.gain.setValueAtTime(0, now)
          gain.gain.linearRampToValueAtTime(1, end)
          window.setTimeout(() => {
            old.node.port.postMessage({ type: 'dispose' })
            old.node.port.onmessage = null
            old.node.disconnect()
            old.gain.disconnect()
          }, 50)
        }
        return true
      } catch (cause) {
        if (candidate && candidate !== nodeRef.current) {
          candidate.node.port.postMessage({ type: 'dispose' })
          candidate.node.port.onmessage = null
          candidate.node.disconnect()
          candidate.gain.disconnect()
        }
        if (!moduleLoaded) {
          moduleReadyRef.current = null
          unsupportedRef.current = true
        }
        setError(cause instanceof Error ? cause.message : String(cause))
        return false
      }
    },
    [
      heardClock,
      fetchBundle,
      key,
      role,
      meters,
      position,
      voiceCuts,
      activeVoices,
      voiceReplacements,
      clippedSamples,
      outputPeak,
      setError,
      updateStatus
    ]
  )

  /** Loads the song without starting transport. Safe to call repeatedly. */
  const prepare = useCallback((): Promise<boolean> => {
    if (!key) return Promise.resolve(false)
    if (loadedKeyRef.current === key && nodeRef.current) return Promise.resolve(true)
    if (preparingRef.current?.key === key) return preparingRef.current.promise
    setError('')
    updateStatus('loading')
    const promise = install(false, false)
      .then((installed) => {
        if (preparingRef.current?.promise === promise) {
          updateStatus(installed ? 'ready' : unsupportedRef.current ? 'unsupported' : 'idle')
        }
        return installed
      })
      .finally(() => {
        if (preparingRef.current?.promise === promise) preparingRef.current = null
      })
    preparingRef.current = { key, promise }
    return promise
  }, [install, key, setError, updateStatus])

  /** Loads the song and starts it. Safe to call repeatedly. */
  const play = useCallback(
    async (options?: { tick?: number; countInBeats?: number; bpm?: number }): Promise<void> => {
      if (!key) return
      const request = ++playRequestRef.current

      // Touch the context inside the gesture: everything after this awaits, and
      // autoplay permission does not survive an await.
      requireAudioContext()
      const unlocked = unlockAudio()
      setError('')

      if (loadedKeyRef.current !== key || !nodeRef.current) {
        updateStatus('loading')
        const installed = await install(false, false)
        if (!installed) {
          // A module failure means the rendered fallback should take over. Bundle
          // failures remain retryable in the live path.
          updateStatus(unsupportedRef.current ? 'unsupported' : 'idle')
          return
        }
      }

      await unlocked
      if (request !== playRequestRef.current) {
        updateStatus(nodeRef.current ? 'ready' : 'idle')
        return
      }
      if (options?.tick !== undefined) {
        nodeRef.current?.node.port.postMessage({ type: 'seek', tick: options.tick })
        positionRef.current = options.tick
        position.set(options.tick)
      }
      // Until the worklet reports, playback is known to start here, after any
      // count-in: a key struck in the count-in's last beat can then be placed
      // on the first one instead of being lost to the 'counting' state.
      // The count-in clicks at the console's pace, as the song then plays.
      const bpm = (options?.bpm ?? 120) / HARDWARE_TIME_SCALE
      const countIn = options?.countInBeats ? (options.countInBeats * 60) / Math.max(1, bpm) : 0
      heardClock.reset({
        tick: positionRef.current,
        audioTime: requireAudioContext().currentTime + countIn
      })
      nodeRef.current?.node.port.postMessage({ type: 'play', ...options, bpm })
      updateStatus(options?.countInBeats ? 'counting' : 'playing')
    },
    [heardClock, install, key, position, setError, updateStatus]
  )

  const refresh = useCallback(async (): Promise<void> => {
    if (!nodeRef.current || !key) return
    setError('')
    await install(false, true, true)
    // Deliberately leave the status alone: the old node remained authoritative
    // until the replacement was ready, so the transport never became loading.
  }, [install, key, setError])

  const refreshAtLoop = useCallback(async (): Promise<void> => {
    const active = nodeRef.current
    if (!active) return
    const result = await fetchBundle()
    if (nodeRef.current !== active) return
    if (!result?.bundle) throw new Error(result?.reason || 'Could not prepare the next loop')
    // Only the notes change between loops. Checking that, and sorting them,
    // happens here rather than on the audio thread, and the samples are never
    // decoded: the playing node already has them.
    const wire = result.bundle as WireBundle
    const playing = timingBundleRef.current
    if (!playing || !sameScheduleStructure(wire, playing)) {
      throw new Error('Playback structure changed; pause to load the updated score')
    }
    const packed = packNotes(sortScheduleNotes(wire.notes))
    const requestId = crypto.randomUUID()
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        window.clearTimeout(timeout)
        active.node.port.removeEventListener('message', receive)
      }
      const receive = (event: MessageEvent): void => {
        if (event.data.type !== 'scheduleQueued' || event.data.requestId !== requestId) return
        cleanup()
        if (event.data.accepted) resolve()
        else reject(new Error('Playback structure changed; pause to load the updated score'))
      }
      const timeout = window.setTimeout(() => {
        cleanup()
        reject(new Error('Timed out preparing the next loop; pause to refresh playback'))
      }, 5000)
      active.node.port.addEventListener('message', receive)
      active.node.port.postMessage(
        { type: 'queueNotes', requestId, notes: packed.notes },
        packed.transfer
      )
    })
  }, [fetchBundle])

  const pause = useCallback((): void => {
    playRequestRef.current += 1
    heardClock.reset(null)
    nodeRef.current?.node.port.postMessage({ type: 'pause' })
    if (statusRef.current === 'playing' || statusRef.current === 'counting') updateStatus('ready')
  }, [heardClock, updateStatus])

  const seek = useCallback(
    (tick: number): void => {
      heardClock.reset({ tick, audioTime: requireAudioContext().currentTime })
      nodeRef.current?.node.port.postMessage({ type: 'seek', tick })
      positionRef.current = tick
      position.set(tick)
    },
    [heardClock, position]
  )

  const setMutedTracks = useCallback((tracks: readonly number[]): void => {
    mutedRef.current = [...tracks]
    nodeRef.current?.node.port.postMessage({ type: 'mute', tracks: [...tracks] })
  }, [])

  const setSoloedTracks = useCallback((tracks: readonly number[]): void => {
    soloedRef.current = [...tracks]
    nodeRef.current?.node.port.postMessage({ type: 'solo', tracks: [...tracks] })
  }, [])

  const setSpeed = useCallback((speed: number): void => {
    speedRef.current = speed
    nodeRef.current?.node.port.postMessage({ type: 'speed', speed })
  }, [])

  const setOutputMode = useCallback((mode: OutputMode): void => {
    outputModeRef.current = { ...outputModeRef.current, ...mode }
    nodeRef.current?.node.port.postMessage({ type: 'outputMode', ...outputModeRef.current })
  }, [])

  const heardPosition = useCallback(
    (at?: number): { readonly tick: number; readonly beforeStart: number } => {
      const bundle = timingBundleRef.current
      const status = statusRef.current
      if (!bundle || (status !== 'playing' && status !== 'counting')) {
        return { tick: positionRef.current, beforeStart: 0 }
      }
      const now = performance.now()
      const range = loopRangeRef.current
      return (
        heardClock.tickAt(
          heardAudioTime(requireAudioContext(), at ?? now, now),
          range ? { ...bundle, loopStartTicks: range.start, loopTicks: range.end } : bundle,
          !!range || loopRef.current,
          speedRef.current
        ) ?? { tick: positionRef.current, beforeStart: 0 }
      )
    },
    [heardClock]
  )

  const setMetronome = useCallback((enabled: boolean, beatsPerBar: number): void => {
    metronomeRef.current = { enabled, beatsPerBar }
    nodeRef.current?.node.port.postMessage({ type: 'metronome', enabled, beatsPerBar })
  }, [])

  const setLoopRange = useCallback((range: { start: number; end: number } | null): void => {
    loopRangeRef.current = range
    nodeRef.current?.node.port.postMessage({ type: 'loopRange', range })
  }, [])

  const setLoop = useCallback((loop: boolean): void => {
    loopRef.current = loop
    nodeRef.current?.node.port.postMessage({ type: 'loop', loop })
  }, [])

  const setMeteringEnabled = useCallback(
    (enabled: boolean): void => {
      meteringRef.current = enabled
      nodeRef.current?.node.port.postMessage({ type: 'metering', enabled })
      if (!enabled) meters.set([])
    },
    [meters]
  )

  const setSuppressedEvents = useCallback((eventIds: readonly string[]): void => {
    suppressedEventsRef.current = [...eventIds]
    nodeRef.current?.node.port.postMessage({ type: 'suppress', eventIds: [...eventIds] })
  }, [])

  const setEventPatches = useCallback((patches: readonly SynthEventPatch[]): void => {
    // Unlike suppression, patches are not copied into a replacement node: the
    // replacement bundle already contains the accepted edit.
    nodeRef.current?.node.port.postMessage({ type: 'patchEvents', patches: [...patches] })
  }, [])

  const auditionNoteOn = useCallback(
    (id: string, track: number, noteKey: number, velocity: number): Promise<boolean> => {
      if (!key) return Promise.resolve(false)
      const context = requireAudioContext()
      const unlocked = unlockAudio()
      const postNote = (): boolean => {
        const node = nodeRef.current?.node
        if (!node) return false
        node.port.postMessage({
          type: 'auditionOn',
          id,
          track,
          key: noteKey,
          velocity
        })
        return true
      }

      // This is the normal performance path. Once the instrument is warm, do
      // not put an await/microtask between the physical key-down and the audio
      // worklet message. That delay also let a very quick key-up overtake its
      // note-on, making staccato taps effectively silent.
      if (loadedKeyRef.current === key && nodeRef.current && context.state === 'running') {
        const posted = postNote()
        if (errorRef.current) setError('')
        return Promise.resolve(posted)
      }

      return (async () => {
        setError('')
        if (!(await prepare())) return false
        await unlocked
        return postNote()
      })()
    },
    [key, prepare, setError]
  )

  const auditionNoteOff = useCallback((id: string): void => {
    nodeRef.current?.node.port.postMessage({ type: 'auditionOff', id })
  }, [])

  const resetDiagnostics = useCallback((): void => {
    nodeRef.current?.node.port.postMessage({ type: 'resetDiagnostics' })
    voiceCuts.set(0)
    voiceReplacements.set([])
    clippedSamples.set(0)
    outputPeak.set(0)
  }, [voiceCuts, voiceReplacements, clippedSamples, outputPeak])
  return {
    status,
    resetDiagnostics,
    activeVoices,
    positionRef,
    position,
    voiceCuts,
    voiceReplacements,
    clippedSamples,
    outputPeak,
    latencySeconds,
    heardPosition,
    maxDirectSoundVoices,
    meters,
    error,
    prepare,
    play,
    refresh,
    refreshAtLoop,
    pause,
    seek,
    setMutedTracks,
    setSoloedTracks,
    setSpeed,
    setOutputMode,
    setLoop,
    setLoopRange,
    setMetronome,
    setMeteringEnabled,
    setSuppressedEvents,
    setEventPatches,
    auditionNoteOn,
    auditionNoteOff,
    teardown
  }
}

/** One part's ROM-resolved keyboard instrument, loaded beside score transport. */
export function useTrackAudition(
  sessionId: string | null,
  songId: number,
  track: number | null,
  instrumentSignature: string
): LiveSong {
  return useLiveBundle(
    sessionId && track !== null ? `${sessionId}:${songId}:${track}:${instrumentSignature}` : null,
    useCallback(async () => {
      if (!sessionId || track === null) return null
      const result = await requireStudioApi().readSongAuditionBundle(sessionId, songId, track)
      return result.status === 'ready'
        ? {
            bundle: result.bundle,
            reason: '',
            maxDirectSoundVoices: result.maxDirectSoundVoices
          }
        : {
            bundle: null,
            reason: result.reason,
            maxDirectSoundVoices: result.maxDirectSoundVoices
          }
    }, [sessionId, songId, track]),
    'instrument'
  )
}

/** The song-table flavour, with a stable transport across score revisions. */
export function useLiveSong(sessionId: string | null, songId: number): LiveSong {
  return useLiveBundle(
    sessionId ? `${sessionId}:${songId}` : null,
    useCallback(async () => {
      if (!sessionId) return null
      const result = await requireStudioApi().readSongBundle(sessionId, songId)
      return result.status === 'ready'
        ? {
            bundle: result.bundle,
            reason: '',
            maxDirectSoundVoices: result.maxDirectSoundVoices
          }
        : {
            bundle: null,
            reason: result.reason || 'That song produced no bundle',
            maxDirectSoundVoices: result.maxDirectSoundVoices
          }
    }, [sessionId, songId])
  )
}
