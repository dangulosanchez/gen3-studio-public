import { useEffect, useRef, useState, type RefObject } from 'react'
import type { SynthEventPatch } from '@gen3/rom-audio'
import { paintVelocity, type VelocityNote } from './velocity-lane'
interface Props {
  readonly notes: readonly VelocityNote[]
  readonly width: number
  readonly zoom: number
  readonly gutter: number
  /** The lane's height; the bars keep 12px under them and above full velocity. */
  readonly height: number
  readonly busy: boolean
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly initialScroll: number
  readonly onScroll: (left: number) => void
  readonly preview: (patches: readonly SynthEventPatch[]) => () => void
  readonly commit: (values: Readonly<Record<string, number>>) => Promise<void>
}
export function VelocityLane({
  notes,
  width,
  zoom,
  gutter,
  height,
  busy,
  scrollRef,
  initialScroll,
  onScroll,
  preview,
  commit
}: Props): React.JSX.Element {
  const [draft, setDraft] = useState<Record<string, number>>({})
  const base = height - 12
  const range = height - 24
  const drawing = useRef<{
    last: { tick: number; value: number }
    values: Record<string, number>
  } | null>(null)
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = initialScroll
  }, [initialScroll, scrollRef])
  useEffect(
    () => preview(Object.entries(draft).map(([eventId, velocity]) => ({ eventId, velocity }))),
    [draft, preview]
  )
  const point = (event: React.PointerEvent<SVGSVGElement>): { tick: number; value: number } => {
    const r = event.currentTarget.getBoundingClientRect()
    return {
      tick: (event.clientX - r.left) / zoom,
      value: Math.max(
        1,
        Math.min(127, Math.round(((base - (event.clientY - r.top)) * 127) / range))
      )
    }
  }
  const finish = (cancel: boolean): void => {
    const gesture = drawing.current
    drawing.current = null
    setDraft({})
    if (gesture && !cancel) void commit(gesture.values)
  }
  return (
    <div className="timeline-velocity-dock" aria-label="Time-aligned velocity lane">
      <div style={{ width: gutter, flexShrink: 0 }} className="timeline-velocity-label">
        <strong>Velocity</strong>
        <small>Selected notes or input part</small>
        <small>Drag to paint · Esc cancels</small>
      </div>
      <div
        className="timeline-velocity-scroll"
        ref={scrollRef}
        onScroll={(e) => onScroll(e.currentTarget.scrollLeft)}
      >
        <svg
          tabIndex={0}
          onBlur={() => finish(true)}
          width={width}
          height={height}
          onPointerDown={(e) => {
            if (busy || e.button !== 0) return
            e.preventDefault()
            e.stopPropagation()
            e.currentTarget.focus()
            e.currentTarget.setPointerCapture(e.pointerId)
            const p = point(e)
            const values = paintVelocity(notes, p, p, 5 / zoom)
            drawing.current = { last: p, values }
            setDraft(values)
          }}
          onPointerMove={(e) => {
            const g = drawing.current
            if (!g) return
            const p = point(e)
            g.values = { ...g.values, ...paintVelocity(notes, g.last, p, 5 / zoom) }
            g.last = p
            setDraft(g.values)
          }}
          onPointerUp={() => finish(false)}
          onPointerCancel={() => finish(true)}
          onLostPointerCapture={() => finish(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              finish(true)
            }
          }}
        >
          <rect width={width} height={height} fill="#111e28" />
          <line x1={0} x2={width} y1={base} y2={base} stroke="#607080" />
          {notes.map((n) => {
            const value = draft[n.eventId] ?? n.velocity
            return (
              <g key={n.eventId}>
                <line
                  x1={n.tick * zoom}
                  x2={n.tick * zoom}
                  y1={base}
                  y2={base - (value * range) / 127}
                  stroke="#8dccb7"
                  strokeWidth={3}
                />
                <circle
                  className="timeline-velocity-handle"
                  data-velocity-note={n.eventId}
                  cx={n.tick * zoom}
                  cy={base - (value * range) / 127}
                  r={4}
                  fill="#8dccb7"
                  role="slider"
                  tabIndex={0}
                  aria-label={`Key ${n.key}, tick ${n.tick} velocity`}
                  aria-valuemin={1}
                  aria-valuemax={127}
                  aria-valuenow={value}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault()
                      e.stopPropagation()
                      if (!busy)
                        void commit({
                          [n.eventId]: Math.max(
                            1,
                            Math.min(
                              127,
                              value + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)
                            )
                          )
                        })
                    }
                  }}
                >
                  <title>{`Key ${n.key} · velocity ${value}`}</title>
                </circle>
              </g>
            )
          })}
        </svg>
      </div>
    </div>
  )
}
