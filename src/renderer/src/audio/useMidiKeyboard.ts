import { useEffect, useState } from 'react'
import { MidiPerformanceInput, type MidiPerformanceSink } from './midi-input'

/** One request per renderer: asking again would only repeat the same answer. */
let access: Promise<MIDIAccess | null> | null = null

function requestAccess(): Promise<MIDIAccess | null> {
  access ??=
    typeof navigator.requestMIDIAccess === 'function'
      ? navigator.requestMIDIAccess().catch(() => null)
      : Promise.resolve(null)
  return access
}

function connectedNames(midi: MIDIAccess): string[] {
  return [...midi.inputs.values()]
    .filter((input) => input.state === 'connected')
    .map((input) => input.name || 'MIDI input')
}

/**
 * Plays the editor keyboard from any connected MIDI input while `enabled`.
 *
 * Messages go straight to `sink`, which the caller keeps current through a
 * ref; nothing here enters React state except the list of input names, which
 * changes only when a device is plugged in or out. Unplugging a keyboard ends
 * whatever it was holding.
 */
export function useMidiKeyboard(
  enabled: boolean,
  sink: { readonly current: MidiPerformanceSink | null }
): readonly string[] {
  const [inputs, setInputs] = useState<readonly string[]>([])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let release: (() => void) | null = null

    void requestAccess().then((midi) => {
      if (cancelled || !midi) return
      const keyboard = new MidiPerformanceInput({
        press: (source, key, velocity, at) => sink.current?.press(source, key, velocity, at),
        release: (source, at) => sink.current?.release(source, at)
      })
      const listening = new Map<MIDIInput, (event: MIDIMessageEvent) => void>()
      const attach = (): void => {
        for (const input of midi.inputs.values()) {
          if (input.state !== 'connected' || listening.has(input)) continue
          const receive = (event: MIDIMessageEvent): void => {
            // The message's own time: a busy main thread hands it over late.
            if (event.data) keyboard.receive(input.id, event.data, event.timeStamp)
          }
          input.addEventListener('midimessage', receive)
          // Only an onmidimessage assignment opens a port by itself.
          void input.open().catch(() => undefined)
          listening.set(input, receive)
        }
        for (const [input, receive] of listening) {
          if (input.state === 'connected') continue
          input.removeEventListener('midimessage', receive)
          listening.delete(input)
          keyboard.releasePort(input.id)
        }
        setInputs(connectedNames(midi))
      }
      midi.addEventListener('statechange', attach)
      attach()
      release = () => {
        midi.removeEventListener('statechange', attach)
        for (const [input, receive] of listening) input.removeEventListener('midimessage', receive)
        listening.clear()
        keyboard.releaseAll()
      }
    })

    return () => {
      cancelled = true
      release?.()
      setInputs([])
    }
  }, [enabled, sink])

  return inputs
}
