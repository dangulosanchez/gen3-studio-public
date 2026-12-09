import { useCallback, useEffect, useRef, useState } from 'react'
import { decodeDataUrl, requireAudioContext } from './audio-context'

export type PlayableAudioState = 'idle' | 'playing' | 'error'

/**
 * Decodes and plays a `data:audio/...` URL through the Web Audio API,
 * toggling between idle/playing. Extracted out of `RomAudioPlayer` so
 * `SongPlayer` can drive the same transport behind a single button instead
 * of a separate render step.
 */
export function usePlayableAudio(value: string): {
  readonly state: PlayableAudioState
  readonly play: () => Promise<void>
  readonly stop: () => void
  readonly toggle: () => void
} {
  const [state, setState] = useState<PlayableAudioState>('idle')
  /** Cached decode, keyed by the audio it came from so a new value re-decodes. */
  const decoded = useRef<{ key: string; buffer: AudioBuffer } | null>(null)
  const sourceRef = useRef<AudioBufferSourceNode | null>(null)

  const stop = useCallback((): void => {
    // `stop()` fires `onended`, which is what returns the player to idle. Doing
    // it there rather than here keeps every state change out of effect bodies
    // and off the render path.
    sourceRef.current?.stop()
  }, [])

  // Switching to a different value mid-playback should not leave the old one running.
  useEffect(() => stop, [stop, value])

  const play = useCallback(async (): Promise<void> => {
    stop()
    try {
      const context = requireAudioContext()
      // Suspended is the normal state after the page has been idle.
      if (context.state === 'suspended') await context.resume()

      if (decoded.current?.key !== value) {
        decoded.current = {
          key: value,
          buffer: await context.decodeAudioData(decodeDataUrl(value))
        }
      }

      const source = context.createBufferSource()
      source.buffer = decoded.current.buffer
      source.connect(context.destination)
      source.onended = () => {
        source.disconnect()
        // A source replaced by a newer one must not reset the newer one's state.
        if (sourceRef.current !== source) return
        sourceRef.current = null
        setState('idle')
      }
      sourceRef.current = source
      setState('playing')
      source.start()
    } catch {
      setState('error')
    }
  }, [stop, value])

  const toggle = useCallback((): void => {
    if (state === 'playing') stop()
    else void play()
  }, [state, stop, play])

  return { state, play, stop, toggle }
}
