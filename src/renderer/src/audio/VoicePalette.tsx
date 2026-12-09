import type { SongVoicesResult, VoiceSummaryResult } from '@gen3/contracts'
import React, { useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { RomAudioPlayer } from './RomAudioPlayer'

/** A programmable wave voice's 32 steps, drawn small. */
function WaveShape({ steps }: { readonly steps: readonly number[] }): React.JSX.Element {
  const points = steps
    .map((value, index) => `${(index / (steps.length - 1)) * 64},${16 - (value / 15) * 16}`)
    .join(' ')
  return (
    <svg className="voice-wave" viewBox="0 0 64 16" aria-label="Programmable waveform">
      <polyline fill="none" points={points} stroke="currentColor" strokeWidth="1" />
    </svg>
  )
}

/** A sample's peak envelope, mirrored around a centre line. */
function SampleShape({ peaks }: { readonly peaks: readonly number[] }): React.JSX.Element {
  const step = 64 / peaks.length
  return (
    <svg className="voice-sample" viewBox="0 0 64 16" aria-label="Sample envelope">
      {peaks.map((peak, index) => (
        <rect
          height={Math.max(0.6, peak * 14)}
          key={index}
          width={Math.max(0.5, step - 0.3)}
          x={index * step}
          y={8 - Math.max(0.3, peak * 7)}
        />
      ))}
    </svg>
  )
}

function describe(voice: VoiceSummaryResult): string {
  const parts: string[] = [voice.kind]
  if (voice.typeFlags.length > 0) parts.push(voice.typeFlags.join(' + '))
  if (voice.sampleRate !== null) {
    parts.push(`${voice.sampleRate} Hz`)
    if (voice.sampleCount !== null) parts.push(`${voice.sampleCount} samples`)
    if (voice.looped) parts.push('looped')
  }
  return parts.join(' · ')
}

/**
 * The instruments a song actually uses, each auditionable.
 *
 * A preview renders the same way the song does — same envelopes, same channel
 * limits — so what you hear here is what the instrument sounds like in place,
 * not an approximation of it.
 */
export function VoicePalette({
  sessionId,
  songId
}: {
  readonly sessionId: string | null
  readonly songId: number
}): React.JSX.Element {
  const [voices, setVoices] = useState<SongVoicesResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [previews, setPreviews] = useState<Readonly<Record<number, string>>>({})
  const [busyVoice, setBusyVoice] = useState<number | null>(null)
  const [error, setError] = useState('')

  const key = `${sessionId ?? ''}:${songId}`
  const [shownKey, setShownKey] = useState(key)
  if (shownKey !== key) {
    setShownKey(key)
    setVoices(null)
    setPreviews({})
    setError('')
  }

  if (sessionId === null) return <></>

  const load = async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      setVoices(await requireStudioApi().readSongVoices(sessionId, songId))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }

  const preview = async (voice: number): Promise<void> => {
    setBusyVoice(voice)
    try {
      const result = await requireStudioApi().readVoicePreview(sessionId, songId, voice)
      if (result.status === 'ready') {
        setPreviews((current) => ({
          ...current,
          [voice]: `data:audio/wav;base64,${result.wavBase64}`
        }))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyVoice(null)
    }
  }

  return (
    <section className="voice-palette">
      <div className="song-player-controls">
        <button
          className="ghost-button"
          disabled={loading}
          onClick={() => void load()}
          type="button"
        >
          {loading ? 'Reading…' : voices ? 'Re-read instruments' : 'Show this song’s instruments'}
        </button>
        {voices?.status === 'ready' ? (
          <span className="song-player-detail">
            {voices.voices.length} instruments · voicegroup {voices.voicegroup}
          </span>
        ) : null}
      </div>

      {voices?.status === 'unavailable' ? <p className="map-note">{voices.reason}</p> : null}
      {error ? <p className="map-note map-note--error">{error}</p> : null}

      {voices?.status === 'ready' ? (
        <div className="voice-rows">
          {voices.voices.map((voice) => (
            <div className="voice-row" key={voice.voice}>
              <div className="voice-row-head">
                <strong>Voice {voice.voice}</strong>
                <span className="song-player-detail">{describe(voice)}</span>
              </div>

              <div className="voice-row-detail">
                <span className="song-player-detail">
                  base key {voice.baseKey} · ADSR {voice.attack}/{voice.decay}/{voice.sustain}/
                  {voice.release} · pan-sweep {voice.panSweep}
                </span>
                {voice.waveTable ? <WaveShape steps={voice.waveTable} /> : null}
                {voice.samplePeaks ? <SampleShape peaks={voice.samplePeaks} /> : null}
              </div>

              <div className="song-player-controls">
                <button
                  className="ghost-button"
                  disabled={busyVoice === voice.voice}
                  onClick={() => void preview(voice.voice)}
                  type="button"
                >
                  {busyVoice === voice.voice ? 'Rendering…' : 'Audition'}
                </button>
                {previews[voice.voice] ? (
                  <RomAudioPlayer label={`voice ${voice.voice}`} value={previews[voice.voice]} />
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}
