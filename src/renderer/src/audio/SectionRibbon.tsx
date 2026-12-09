import { useEffect, useRef, useState } from 'react'
import type { SectionHistory, SectionSnapshot } from './section-history'
import type { SongSection } from './sections'
interface Props {
  readonly history: SectionHistory & SectionSnapshot
  readonly songEnd: number
  readonly ticksPerBar: number
  readonly cursor: number
  readonly busy: boolean
  readonly select: (section: SongSection) => void
  /** The selected section, which the audition button plays. */
  readonly picked?: SongSection | null
  /** Id of the section looping now, if any. */
  readonly auditioning?: string | null
  /** Loops a section, or stops the audition when given null. */
  readonly audition?: (section: SongSection | null) => void
}
export function SectionRibbon({
  history,
  songEnd,
  ticksPerBar,
  cursor,
  busy,
  select,
  picked = null,
  auditioning = null,
  audition
}: Props): React.JSX.Element | null {
  const root = useRef<HTMLDivElement>(null)
  const cancel = useRef<(() => void) | null>(null)
  const [draft, setDraft] = useState<SongSection | null>(null)
  useEffect(() => () => cancel.current?.(), [history.sections, busy, songEnd])
  if (!history.sections.length || songEnd <= 0) return null
  const change = (section: SongSection, delta: number, resize: boolean): SongSection => {
    if (resize)
      return {
        ...section,
        endTick: Math.min(
          songEnd,
          Math.max(section.startTick + ticksPerBar, section.endTick + delta)
        )
      }
    const startTick = Math.max(
      0,
      Math.min(songEnd - (section.endTick - section.startTick), section.startTick + delta)
    )
    return { ...section, startTick, endTick: startTick + section.endTick - section.startTick }
  }
  const save = (next: SongSection): void => {
    history.save(history.sections.map((s) => (s.id === next.id ? next : s)))
  }
  const drag = (
    event: React.PointerEvent<HTMLButtonElement>,
    section: SongSection,
    resize: boolean
  ): void => {
    if (event.button !== 0 || busy) return
    event.preventDefault()
    event.currentTarget.focus()
    cancel.current?.()
    const width = root.current!.getBoundingClientRect().width
    let next = section,
      moved = false
    const move = (e: PointerEvent): void => {
      if (e.pointerId !== event.pointerId) return
      const distance = e.clientX - event.clientX
      moved ||= Math.abs(distance) > 4
      if (!moved) return
      next = change(
        section,
        Math.round(((distance / width) * songEnd) / ticksPerBar) * ticksPerBar,
        resize
      )
      setDraft(next)
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', cancelled, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cleanup)
      cancel.current = null
      setDraft(null)
    }
    const up = (e: PointerEvent): void => {
      if (e.pointerId !== event.pointerId) return
      move(e)
      cleanup()
      if (moved) save(next)
      else if (!resize) select(section)
    }
    const cancelled = (e: PointerEvent): void => {
      if (e.pointerId === event.pointerId) cleanup()
    }
    const escape = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cleanup()
      }
    }
    cancel.current = cleanup
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', cancelled, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cleanup)
  }
  const ends: number[] = []
  const placed = history.sections
    .filter((s) => s.startTick < songEnd)
    .map((original) => {
      const section = draft?.id === original.id ? draft : original
      let lane = ends.findIndex((end) => end <= section.startTick)
      if (lane === -1) lane = ends.length
      ends[lane] = section.endTick
      return { section, lane }
    })
  return (
    <section
      className="timeline-section-overview"
      aria-label="Song section overview"
      onKeyDown={(e) => {
        if (
          (e.metaKey || e.ctrlKey) &&
          e.key.toLowerCase() === 'z' &&
          (e.shiftKey ? history.canRedo : history.canUndo)
        ) {
          e.preventDefault()
          e.stopPropagation()
          if (!busy) {
            if (e.shiftKey) history.redo()
            else history.undo()
          }
        }
      }}
    >
      <div>
        <strong>Song sections</strong>
        <button type="button" disabled={busy || !history.canUndo} onClick={history.undo}>
          Undo marker
        </button>
        <button type="button" disabled={busy || !history.canRedo} onClick={history.redo}>
          Redo marker
        </button>
        {audition && picked ? (
          <button
            type="button"
            disabled={busy || picked.endTick > songEnd}
            onClick={() => audition(auditioning === picked.id ? null : picked)}
            title="Loop the selected section until stopped"
          >
            {auditioning === picked.id ? `◼ Stop ${picked.name}` : `▶ Play ${picked.name}`}
          </button>
        ) : null}{' '}
        <small>
          Click to select. Drag a marker or its right edge; arrows move, Shift+arrows resize.
          Markers do not move notes.
        </small>
      </div>
      <div
        className="timeline-section-ribbon"
        ref={root}
        style={{ height: Math.max(32, ends.length * 32) }}
      >
        {placed.map(({ section, lane }) => (
          <div
            key={section.id}
            className="timeline-section-marker"
            style={{
              left: `${(100 * section.startTick) / songEnd}%`,
              width: `${(100 * (Math.min(songEnd, section.endTick) - section.startTick)) / songEnd}%`,
              top: lane * 32
            }}
          >
            <button
              type="button"
              disabled={busy || section.endTick > songEnd}
              aria-label={`Select section ${section.name}`}
              aria-current={
                cursor >= section.startTick && cursor < section.endTick ? 'true' : undefined
              }
              title={`${section.name}: bars ${1 + section.startTick / ticksPerBar}–${Math.ceil(section.endTick / ticksPerBar)}`}
              onPointerDown={(e) => drag(e, section, false)}
              onClick={(e) => {
                if (e.detail === 0) select(section)
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  e.stopPropagation()
                  save(change(section, (e.key === 'ArrowLeft' ? -1 : 1) * ticksPerBar, e.shiftKey))
                }
              }}
            >
              {section.name}
            </button>
            <button
              type="button"
              className="timeline-section-resize"
              disabled={busy || section.endTick > songEnd}
              aria-label={`Resize section ${section.name}`}
              title="Drag to resize marker"
              onPointerDown={(e) => drag(e, section, true)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  e.stopPropagation()
                  save(change(section, (e.key === 'ArrowLeft' ? -1 : 1) * ticksPerBar, true))
                }
              }}
            >
              ⋮
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}
