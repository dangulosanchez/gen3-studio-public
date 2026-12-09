import { useEffect, useRef, useState } from 'react'

interface Props {
  readonly x: number
  readonly value: number
  readonly min: number
  readonly max: number
  readonly height: number
  readonly scale: (value: number) => number
  readonly color: string
  readonly label: string
  readonly disabled: boolean
  readonly select: () => void
  readonly commit: (value: number) => void
  readonly remove: () => void
}

/** One controller gesture is one history entry. Pointer cancellation never edits the score. */
export function AutomationPoint({
  x,
  value,
  min,
  max,
  height,
  scale,
  color,
  label,
  disabled,
  select,
  commit,
  remove
}: Props): React.JSX.Element {
  const [draft, setDraft] = useState<number | null>(null)
  const gesture = useRef<{ startY: number; startValue: number; value: number } | null>(null)
  const detach = useRef<() => void>(() => {})
  useEffect(() => () => detach.current(), [])
  const clamp = (n: number): number => Math.max(min, Math.min(max, Math.round(n)))
  const finish = (cancel: boolean): void => {
    detach.current()
    const current = gesture.current
    gesture.current = null
    setDraft(null)
    if (!cancel && current && current.value !== value) commit(current.value)
  }
  const shown = draft ?? value
  return (
    <g>
      <circle
        className="timeline-automation-point"
        cx={x}
        cy={scale(shown)}
        fill={color}
        r={5}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={shown}
        aria-disabled={disabled}
        onFocus={select}
        onBlur={() => finish(true)}
        onPointerDown={(event) => {
          event.stopPropagation()
          if (disabled || event.button !== 0) return
          event.preventDefault()
          event.currentTarget.focus()
          event.currentTarget.setPointerCapture(event.pointerId)
          select()
          gesture.current = { startY: event.clientY, startValue: value, value }
          const pointerId = event.pointerId
          const move = (e: PointerEvent): void => {
            const g = gesture.current
            if (!g || e.pointerId !== pointerId) return
            g.value = clamp(g.startValue - ((e.clientY - g.startY) * (max - min)) / height)
            setDraft(g.value)
          }
          const up = (e: PointerEvent): void => {
            if (e.pointerId === pointerId) finish(false)
          }
          const cancel = (): void => finish(true)
          window.addEventListener('pointermove', move, true)
          window.addEventListener('pointerup', up, true)
          window.addEventListener('pointercancel', cancel, true)
          window.addEventListener('blur', cancel)
          detach.current = () => {
            window.removeEventListener('pointermove', move, true)
            window.removeEventListener('pointerup', up, true)
            window.removeEventListener('pointercancel', cancel, true)
            window.removeEventListener('blur', cancel)
          }
        }}
        onDoubleClick={(event) => {
          event.stopPropagation()
          if (!disabled) remove()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            finish(true)
            return
          }
          if (disabled) return
          const step = event.shiftKey ? 10 : 1
          const next =
            event.key === 'ArrowUp'
              ? value + step
              : event.key === 'ArrowDown'
                ? value - step
                : event.key === 'Home'
                  ? min
                  : event.key === 'End'
                    ? max
                    : null
          if (next !== null) {
            event.preventDefault()
            event.stopPropagation()
            if (clamp(next) !== value) commit(clamp(next))
          } else if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault()
            event.stopPropagation()
            remove()
          }
        }}
      >
        <title>{`${label} · value ${shown}. Drag vertically or use Up/Down; Shift changes by 10. Delete removes. Esc cancels drag.`}</title>
      </circle>
      {draft !== null && (
        <text x={x + 9} y={scale(shown) - 5} fill={color} fontSize={12} pointerEvents="none">
          {shown}
        </text>
      )}
    </g>
  )
}
