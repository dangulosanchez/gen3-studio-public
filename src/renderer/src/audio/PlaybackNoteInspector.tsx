import { createHoverDwell } from './hover-dwell'
import { useEffect, useState } from 'react'
import type { SongTimelineResult, VoicePaletteResult } from '@gen3/contracts'
import './player-inspection.css'

export function PlaybackNoteInspector({
  timeline,
  palette,
  beatsPerBar,
  onInspect
}: {
  readonly timeline: SongTimelineResult
  readonly palette: VoicePaletteResult | null
  readonly beatsPerBar: number
  readonly onInspect: () => void
}): React.JSX.Element | null {
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null)
  const [pinned, setPinned] = useState(false)
  const note = timeline.notes.find((n) => n.eventId === hover?.id)
  useEffect(() => {
    const root = document.querySelector('.song-timeline')
    const dwell = createHoverDwell((id, x, y) => {
      // Playback may move another note under a stationary pointer during the delay.
      const current = document
        .elementFromPoint(x, y)
        ?.closest('[data-note-event]')
        ?.getAttribute('data-note-event')
      if (current !== id) return
      setHover({
        id,
        x: Math.max(8, Math.min(innerWidth - 310, x + 18)),
        y: Math.max(8, Math.min(innerHeight - 190, y + 18))
      })
      onInspect()
    })
    const inspect = (event: Event): void => {
      if (pinned) return
      const pointer = event as PointerEvent
      if (pointer.buttons) {
        dwell.cancel()
        return
      }
      const id = (event.target as Element)
        ?.closest('[data-note-event]')
        ?.getAttribute('data-note-event')
      if (!id) {
        dwell.cancel()
        return
      }
      dwell.move(id, pointer.clientX, pointer.clientY)
    }
    const cancel = (): void => dwell.cancel()
    root?.addEventListener('pointermove', inspect)
    root?.addEventListener('pointerdown', cancel, true)
    root?.addEventListener('pointerleave', cancel)
    root?.addEventListener('scroll', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      dwell.cancel()
      root?.removeEventListener('pointermove', inspect)
      root?.removeEventListener('pointerdown', cancel, true)
      root?.removeEventListener('pointerleave', cancel)
      root?.removeEventListener('scroll', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  }, [pinned, onInspect])
  // An edit/removal may invalidate a pinned event. Never retain stale score values.
  if (hover && !note) {
    setHover(null)
    setPinned(false)
    return null
  }
  if (!hover || !note) return null
  const voice = palette?.voices.find((v) => v.voice === note.voice)
  const drum = voice?.drums?.find((d) => d.key === note.key)
  const pitch = `${['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][note.key % 12]}${Math.floor(note.key / 12) - 1}`
  const barTicks = timeline.ticksPerBeat * beatsPerBar
  return (
    <aside
      className="playback-note-inspector"
      aria-label="Playback note inspector"
      style={{ left: hover.x, top: hover.y }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          setPinned(false)
          setHover(null)
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <strong>
        {drum?.label ?? pitch} <span>· Part {note.track + 1}</span>
      </strong>
      <div>{voice?.label ?? `Voice ${note.voice}`}</div>
      <div>
        Bar {Math.floor(note.tick / barTicks) + 1} · beat{' '}
        {Number(((note.tick % barTicks) / timeline.ticksPerBeat + 1).toFixed(2))}
      </div>
      <div>
        {Number((note.ticks / timeline.ticksPerBeat).toFixed(2))} beats · velocity {note.velocity}
        {drum ? ` · ${pitch}` : ''}
      </div>
      <div className="playback-inspector-actions">
        <button type="button" aria-pressed={pinned} onClick={() => setPinned(!pinned)}>
          {pinned ? 'Unpin note' : 'Pin note'}
        </button>
        <button
          type="button"
          onClick={() => {
            setPinned(false)
            setHover(null)
          }}
        >
          Close inspector
        </button>
      </div>
    </aside>
  )
}
