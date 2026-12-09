import type { SongAudioResult } from '@gen3/contracts'
import React, { useEffect, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { AudioPreviewButton } from './AudioPreviewButton'
import { usePlayableAudio } from './usePlayableAudio'

/**
 * Renders one song from the open ROM and plays it back through a single
 * button: idle -> render (loading) -> auto-play -> playing -> stop.
 *
 * The render itself is deliberate rather than automatic — a song costs a
 * second of work and a few megabytes over the bridge — but once asked for,
 * hearing it shouldn't take a second click. Shared by the map workspace and
 * any editor that names a song.
 */
export function SongPlayer({
  sessionId,
  songId,
  caption,
  seconds
}: {
  readonly sessionId: string | null
  readonly songId: number | null
  /** Shown before the song has been rendered and its real name is known. */
  readonly caption: string
  readonly seconds?: number
}): React.JSX.Element {
  const [audio, setAudio] = useState<SongAudioResult | null>(null)
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState('')
  /**
   * Linear interpolation is smoother than the console ever was; `hardware`
   * truncates the way the engine does, aliasing and all. Kept as a per-render
   * choice because which one is "right" depends on what you are listening for.
   */
  const [interpolation, setInterpolation] = useState<'linear' | 'hardware'>('linear')

  // A different song must not keep showing the previous render. Adjusting during
  // render rather than in an effect avoids a pass where the two disagree.
  const key = `${sessionId ?? ''}:${songId ?? ''}`
  const [shownKey, setShownKey] = useState(key)
  if (shownKey !== key) {
    setShownKey(key)
    setAudio(null)
    setError('')
  }

  const dataUrl = audio?.status === 'ready' ? `data:audio/wav;base64,${audio.wavBase64}` : ''
  const player = usePlayableAudio(dataUrl)

  // The moment a render lands, play it — the render click already asked for
  // sound, so this is the only place `player.play()` needs to be called from.
  const autoplayedRef = useRef<SongAudioResult | null>(null)
  useEffect(() => {
    if (audio?.status === 'ready' && autoplayedRef.current !== audio) {
      autoplayedRef.current = audio
      void player.play()
    }
  }, [audio, player])

  if (sessionId === null || songId === null) {
    return <span className="song-player song-player--empty">No song for this entry</span>
  }

  const invalidate = (): void => {
    setAudio(null)
    autoplayedRef.current = null
  }

  const handleClick = (): void => {
    if (dataUrl) {
      player.toggle()
      return
    }
    setRendering(true)
    setError('')
    void requireStudioApi()
      .readSongAudio(sessionId, songId, seconds, interpolation)
      .then(setAudio, (cause) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setRendering(false))
  }

  const buttonState = rendering
    ? 'loading'
    : error || player.state === 'error'
      ? 'error'
      : player.state === 'playing'
        ? 'playing'
        : 'idle'

  return (
    <div className="song-player">
      <div className="song-player-controls">
        <AudioPreviewButton
          errorDetail={error || undefined}
          label={audio?.status === 'ready' ? audio.label : caption}
          onClick={handleClick}
          state={buttonState}
        />
        <label className="interpolation-toggle" title="Truncate samples the way the hardware does">
          <input
            checked={interpolation === 'hardware'}
            onChange={(event) => {
              setInterpolation(event.target.checked ? 'hardware' : 'linear')
              // A rendered buffer belongs to the interpolation it was rendered
              // with — flipping the toggle invalidates it so the next click
              // re-renders instead of replaying the stale one.
              invalidate()
            }}
            type="checkbox"
          />
          <span>Hardware interpolation</span>
        </label>
      </div>

      {audio?.status === 'ready' ? (
        <p className="song-player-detail">
          <strong>{audio.label}</strong> · song {audio.songId} · {audio.trackCount} tracks ·{' '}
          {audio.beatsPerMinute} BPM · {audio.notesRendered} notes
          {audio.notesSkipped > 0 ? ` (${audio.notesSkipped} skipped)` : ''} ·{' '}
          {audio.durationSeconds.toFixed(1)}s of a {audio.loopSeconds.toFixed(1)}s loop
        </p>
      ) : null}
      {audio?.status === 'ready' && audio.truncated ? (
        <p className="map-note">
          Cut short at the render ceiling — this loop is longer than the player will render in one
          go.
        </p>
      ) : null}
      {audio?.status === 'unavailable' ? <p className="map-note">{audio.reason}</p> : null}
      {error ? <p className="map-note map-note--error">{error}</p> : null}
    </div>
  )
}
