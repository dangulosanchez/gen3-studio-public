import {
  fillDrumRow,
  shiftDrumRow,
  grooveDrumRow,
  drumStepTick,
  type DrumHit
} from './drum-pattern'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
interface DrumNote {
  readonly key: number
  readonly tick: number
  readonly velocity: number
  readonly ticks: number
}
interface Props {
  readonly stopSignal: number
  readonly drums: readonly { key: number; label: string }[]
  readonly notes: readonly DrumNote[]
  readonly startTick: number
  readonly ticksPerBeat: number
  readonly ticksPerBar: number
  readonly gridTicks: number
  readonly busy: boolean
  readonly velocity: number
  readonly endTick: number
  readonly replace: (
    keys: readonly number[] | null,
    hits: readonly DrumHit[],
    start: number,
    end: number,
    label: string
  ) => Promise<void>
  readonly listenGroove: (
    key: number,
    hits: readonly DrumHit[] | null,
    start: number,
    end: number
  ) => () => void
  readonly audition: (key: number) => void
  readonly release: (key: number) => void
}
export function DrumGrid({
  stopSignal,
  drums,
  notes,
  startTick,
  ticksPerBar,
  ticksPerBeat,
  gridTicks,
  busy,
  velocity,
  endTick,
  replace,
  listenGroove,
  audition,
  release
}: Props): React.JSX.Element {
  const root = useRef<HTMLElement>(null)
  const pendingFocus = useRef<{
    key: string
    tick: string
    original: Element | null
    ready: boolean
  } | null>(null)
  const restorePendingFocus = (): void => {
    const pending = pendingFocus.current
    if (!pending || !pending.ready) return
    const target = root.current?.querySelector<HTMLButtonElement>(
      `[data-drum-key="${pending.key}"][data-drum-tick="${pending.tick}"]`
    )
    if (target?.matches(':disabled')) return
    pendingFocus.current = null
    if (document.activeElement === document.body || document.activeElement === pending.original)
      target?.focus()
  }
  useLayoutEffect(restorePendingFocus)
  const cancelPaint = useRef<(() => void) | null>(null)
  const [preview, setPreview] = useState<readonly DrumHit[] | null>(null)
  const [groove, setGroove] = useState<{ key: number; hits: DrumHit[] } | null>(null)
  const [grooveContext, setGrooveContext] = useState('')
  const [grooveKey, setGrooveKey] = useState<number | null>(null)
  const [swing, setSwing] = useState(50)
  const [variation, setVariation] = useState(0)
  const grooveSeed = useRef(1)
  const [listening, setListening] = useState<'original' | 'groove' | null>(null)
  const [lastStop, setLastStop] = useState(stopSignal)
  if (stopSignal !== lastStop) {
    setLastStop(stopSignal)
    setListening(null)
  }
  const listenRef = useRef(listenGroove)
  useLayoutEffect(() => {
    listenRef.current = listenGroove
  })
  const [all, setAll] = useState(false)
  const [resolution, setResolution] = useState(6)
  const [strength, setStrength] = useState<{ key: number; tick: number } | null>(null)
  useEffect(() => () => cancelPaint.current?.(), [startTick, resolution, busy, gridTicks, endTick])
  const [copied, setCopied] = useState<DrumHit[] | null>(null)
  const known = drums.filter(
    (d) =>
      (!d.label.startsWith('Key ') && !d.label.includes('filler slot')) ||
      notes.some((n) => n.key === d.key)
  )
  const rows = all || known.length === 0 ? drums : known
  const step = Math.max(1, resolution || gridTicks || 6)
  const barEnd = Math.min(startTick + ticksPerBar, endTick)
  const barNotes = notes.filter((n) => n.tick >= startTick && n.tick < barEnd)
  const context = `${startTick}:${step}:${barNotes.map((n) => `${n.key},${n.tick},${n.velocity},${n.ticks}`).join(';')}`
  if (context !== grooveContext) {
    setGrooveContext(context)
    if (groove) setGroove(null)
  }
  useEffect(() => {
    if (!groove || !listening || busy) return
    return listenRef.current(
      groove.key,
      listening === 'groove' ? groove.hits : null,
      startTick,
      barEnd
    )
  }, [groove, listening, busy, startTick, barEnd])
  const cellOf = (n: DrumHit): number => drumStepTick(n.tick, startTick, step, barEnd)
  const shownNotes = groove
    ? [...barNotes.filter((n) => n.key !== groove.key), ...groove.hits]
    : barNotes
  const groovePart = grooveKey ?? rows[0]?.key
  const steps = Math.min(96, Math.ceil(ticksPerBar / step))
  const writeKeepingFocus = async (
    keys: readonly number[],
    hits: readonly DrumHit[],
    label: string
  ): Promise<void> => {
    const focused = document.activeElement as HTMLElement | null
    const k = focused?.dataset.drumKey,
      t = focused?.dataset.drumTick
    if (k !== undefined && t !== undefined)
      pendingFocus.current = { key: k, tick: t, original: focused, ready: false }
    await replace(keys, hits, startTick, barEnd, label)
    if (pendingFocus.current) pendingFocus.current.ready = true
    requestAnimationFrame(restorePendingFocus)
  }
  const paint = (event: React.PointerEvent<HTMLButtonElement>, key: number, tick: number): void => {
    if (event.button !== 0 || event.altKey || busy || groove) return
    event.preventDefault()
    event.currentTarget.focus()
    cancelPaint.current?.()
    const erase = barNotes.some((n) => n.key === key && cellOf(n) === tick)
    let hits = [...barNotes]
    const touched = new Set<string>()
    const keys = new Set<number>()
    let last = { key, tick }
    const visit = (k: number, t: number): void => {
      const id = `${k}:${t}`
      if (touched.has(id) || t < startTick || t >= barEnd) return
      touched.add(id)
      keys.add(k)
      if (erase) hits = hits.filter((n) => n.key !== k || cellOf(n) !== t)
      else if (!hits.some((n) => n.key === k && cellOf(n) === t))
        hits.push({ key: k, tick: t, velocity, ticks: Math.min(step, barEnd - t) })
      setPreview([...hits])
    }
    const move = (e: PointerEvent): void => {
      if (e.pointerId !== event.pointerId) return
      const cell = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLButtonElement>('[data-drum-key]')
      if (cell && root.current?.contains(cell)) {
        const k = Number(cell.dataset.drumKey),
          t = Number(cell.dataset.drumTick)
        if (k === last.key) {
          const direction = t >= last.tick ? step : -step
          for (let at = last.tick; direction > 0 ? at <= t : at >= t; at += direction) visit(k, at)
        } else visit(k, t)
        last = { key: k, tick: t }
      }
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', cancelled, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cleanup)
      cancelPaint.current = null
      setPreview(null)
    }
    const up = (e: PointerEvent): void => {
      if (e.pointerId !== event.pointerId) return
      move(e)
      cleanup()
      void writeKeepingFocus(
        [...keys],
        hits.filter((n) => keys.has(n.key)),
        erase ? 'Erase drum hits' : 'Paint drum hits'
      )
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
    cancelPaint.current = cleanup
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', cancelled, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cleanup)
    visit(key, tick)
  }
  return (
    <section ref={root} className="timeline-drum-grid" aria-label="Drum step editor">
      <div>
        <strong>Drums · click a name to hear it, drag across steps to paint or erase</strong>{' '}
        <label>
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All
          resolved keys
        </label>
      </div>
      <div className="timeline-expression-controls" aria-label="Drum groove controls">
        <label>
          Groove row{' '}
          <select
            aria-label="Groove drum row"
            value={groovePart}
            disabled={busy || !!groove}
            onChange={(e) => setGrooveKey(Number(e.target.value))}
          >
            {rows.map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Swing{' '}
          <input
            aria-label="Drum swing"
            type="range"
            min={50}
            max={75}
            value={swing}
            disabled={busy || !!groove}
            onChange={(e) => setSwing(Number(e.target.value))}
          />{' '}
          {swing}%
        </label>
        <label>
          Strength variation{' '}
          <input
            aria-label="Drum strength variation"
            type="range"
            min={0}
            max={30}
            value={variation}
            disabled={busy || !!groove}
            onChange={(e) => setVariation(Number(e.target.value))}
          />{' '}
          ±{variation}
        </label>
        <button
          type="button"
          disabled={busy || !!groove || !barNotes.some((n) => n.key === groovePart)}
          onClick={() => {
            setListening(null)
            setGroove({
              key: groovePart,
              hits: grooveDrumRow(
                barNotes.filter((n) => n.key === groovePart),
                startTick,
                barEnd,
                step,
                swing,
                variation,
                grooveSeed.current++
              )
            })
          }}
        >
          Preview drum groove
        </button>
        {groove && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                await replace([groove.key], groove.hits, startTick, barEnd, 'Apply drum groove')
                setGroove(null)
              }}
            >
              Apply drum groove
            </button>
            <button type="button" disabled={busy} onClick={() => setGroove(null)}>
              Cancel drum groove
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={listening === 'original'}
              onClick={() => setListening('original')}
            >
              Listen original
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={listening === 'groove'}
              onClick={() => setListening('groove')}
            >
              Listen groove
            </button>
            <button type="button" disabled={!listening} onClick={() => setListening(null)}>
              Stop groove preview
            </button>
            <span role="status">
              {listening
                ? `Looping this bar · ${listening === 'groove' ? 'candidate groove' : 'original'}.`
                : 'Listen to compare in context.'}{' '}
              Apply writes one undoable edit.
            </span>
          </>
        )}
      </div>
      <small>
        Swing delays straight offbeats in pairs of grid steps. Existing off-grid timing is
        preserved; strength variation is bounded. Preview before applying.
      </small>
      <fieldset className="timeline-drum-writing-controls" disabled={busy || !!groove}>
        <div className="timeline-expression-controls">
          <label>
            Drum grid{' '}
            <select
              aria-label="Drum grid"
              value={resolution}
              onChange={(e) => setResolution(Number(e.target.value))}
            >
              <option value={6}>1/16</option>
              <option value={12}>1/8</option>
              <option value={24}>1/4</option>
              <option value={4}>1/16 triplet</option>
              <option value={0}>Follow Snap</option>
            </select>
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => setCopied(barNotes.map((n) => ({ ...n, tick: n.tick - startTick })))}
          >
            Copy drum bar
          </button>
          <button
            type="button"
            disabled={busy || !copied}
            onClick={() => {
              if (copied)
                void replace(
                  null,
                  copied
                    .map((n) => ({ ...n, tick: startTick + n.tick }))
                    .filter((n) => n.tick < barEnd),
                  startTick,
                  barEnd,
                  'Paste drum bar'
                )
            }}
          >
            Paste drum bar
          </button>
          <button
            type="button"
            disabled={busy || startTick + ticksPerBar >= endTick || !barNotes.length}
            onClick={() =>
              void replace(
                null,
                barNotes
                  .map((n) => ({ ...n, tick: n.tick + ticksPerBar }))
                  .filter((n) => n.tick < endTick),
                startTick + ticksPerBar,
                Math.min(startTick + 2 * ticksPerBar, endTick),
                'Duplicate drum bar'
              )
            }
          >
            Duplicate into next bar
          </button>
          <span>
            Paste replaces this part’s current drum bar. Row fills preserve existing hits.
          </span>
        </div>
        {strength && barNotes.some((n) => n.key === strength.key && n.tick === strength.tick) && (
          <label>
            Hit strength{' '}
            <input
              aria-label="Drum hit strength"
              type="number"
              min={1}
              max={127}
              key={`${strength.key}:${strength.tick}:${barNotes.find((n) => n.key === strength.key && n.tick === strength.tick)?.velocity}`}
              defaultValue={
                barNotes.find((n) => n.key === strength.key && n.tick === strength.tick)?.velocity
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
              onBlur={(e) => {
                const value = Math.max(1, Math.min(127, Math.round(Number(e.target.value))))
                if (
                  e.target.value.trim() &&
                  Number.isFinite(value) &&
                  value !==
                    barNotes.find((n) => n.key === strength.key && n.tick === strength.tick)
                      ?.velocity
                )
                  void replace(
                    [strength.key],
                    barNotes
                      .filter((n) => n.key === strength.key)
                      .map((n) => (n.tick === strength.tick ? { ...n, velocity: value } : n)),
                    startTick,
                    barEnd,
                    'Change drum hit strength'
                  )
              }}
            />
          </label>
        )}
        <div className="timeline-drum-scroll">
          <table>
            <thead>
              <tr>
                <th>Drum</th>
                <th>Pattern</th>
                {Array.from({ length: steps }, (_, i) => (
                  <th
                    key={i}
                    className={(i * step) % ticksPerBeat === 0 ? 'drum-beat-start' : undefined}
                    title={`Step ${i + 1}`}
                  >
                    {(i * step) % ticksPerBeat === 0 ? 1 + (i * step) / ticksPerBeat : '·'}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => {
                const row = barNotes.filter((n) => n.key === d.key)
                const write = (hits: readonly DrumHit[], label: string): void => {
                  void writeKeepingFocus([d.key], hits, label)
                }
                return (
                  <tr key={d.key}>
                    <th>
                      <button
                        type="button"
                        onPointerDown={(e) => {
                          if (e.button !== 0) return
                          e.currentTarget.setPointerCapture(e.pointerId)
                          audition(d.key)
                        }}
                        onPointerUp={() => release(d.key)}
                        onPointerCancel={() => release(d.key)}
                        onLostPointerCapture={() => release(d.key)}
                        onBlur={() => release(d.key)}
                        onKeyDown={(e) => {
                          if (e.key === ' ' || e.key === 'Enter') {
                            e.preventDefault()
                            e.stopPropagation()
                            audition(d.key)
                          }
                        }}
                        onKeyUp={(e) => {
                          if (e.key === ' ' || e.key === 'Enter') {
                            e.preventDefault()
                            e.stopPropagation()
                            release(d.key)
                          }
                        }}
                      >
                        {d.label} <small>({d.key})</small>
                      </button>
                    </th>
                    <td className="drum-pattern-actions">
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Fill ${d.label}`}
                        title="Fill empty steps; keep existing hits and velocities"
                        onClick={() => {
                          const generated = fillDrumRow(
                            d.key,
                            startTick,
                            barEnd - startTick,
                            step,
                            velocity
                          ).filter((n) => !row.some((h) => cellOf(h) === n.tick))
                          write([...row, ...generated], 'Fill drum row')
                        }}
                      >
                        Fill
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Ending fill ${d.label}`}
                        title="Add a roll in the final beat, preserving existing hits"
                        onClick={() => {
                          const hits = fillDrumRow(
                            d.key,
                            Math.max(startTick, barEnd - ticksPerBeat),
                            Math.min(ticksPerBeat, barEnd - startTick),
                            step,
                            velocity
                          ).filter((n) => !row.some((h) => cellOf(h) === n.tick))
                          write([...row, ...hits], 'Add drum ending fill')
                        }}
                      >
                        Ending fill
                      </button>
                      <button
                        type="button"
                        disabled={busy || !row.length}
                        aria-label={`Clear ${d.label}`}
                        onClick={() => write([], 'Clear drum row')}
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        disabled={busy || !row.length}
                        aria-label={`Shift ${d.label} right`}
                        title="Shift this row one step, wrapping within the bar"
                        onClick={() =>
                          write(
                            shiftDrumRow(row, startTick, barEnd - startTick, step),
                            'Shift drum row'
                          )
                        }
                      >
                        →
                      </button>
                      <button
                        type="button"
                        disabled={busy || !row.length}
                        aria-label={`Accent ${d.label}`}
                        title="Accent each beat; soften subdivisions"
                        onClick={() =>
                          write(
                            row.map((n) => ({
                              ...n,
                              velocity: Math.min(
                                127,
                                Math.max(
                                  1,
                                  (n.tick - startTick) % ticksPerBeat === 0
                                    ? velocity
                                    : Math.round(velocity * 0.65)
                                )
                              )
                            })),
                            'Accent drum row'
                          )
                        }
                      >
                        Accent
                      </button>
                    </td>
                    {Array.from({ length: steps }, (_, i) => {
                      const tick = startTick + i * step
                      const hit = (preview ?? shownNotes).find(
                        (n) => n.key === d.key && cellOf(n) === tick
                      )
                      const active = Boolean(hit)
                      return (
                        <td
                          key={i}
                          className={
                            (i * step) % ticksPerBeat === 0 ? 'drum-beat-start' : undefined
                          }
                        >
                          <button
                            type="button"
                            data-drum-key={d.key}
                            data-drum-tick={tick}
                            onPointerDown={(e) => paint(e, d.key, tick)}
                            disabled={busy || tick >= endTick}
                            style={{
                              opacity: active ? 0.45 + (0.55 * (hit?.velocity ?? 100)) / 127 : 1
                            }}
                            aria-label={`${d.label}, step ${i + 1}`}
                            aria-pressed={active}
                            title={
                              hit
                                ? `Velocity ${hit.velocity} · onset ${hit.tick}${hit.tick !== tick ? ` (${hit.tick - tick > 0 ? '+' : ''}${hit.tick - tick} ticks from grid)` : ''}`
                                : 'Empty step'
                            }
                            onClick={(e) => {
                              if (e.altKey && hit) setStrength({ key: d.key, tick: hit.tick })
                              else if (e.detail === 0)
                                write(
                                  active
                                    ? row.filter((n) => cellOf(n) !== tick)
                                    : [
                                        ...row,
                                        {
                                          key: d.key,
                                          tick,
                                          ticks: Math.min(step, barEnd - tick),
                                          velocity
                                        }
                                      ],
                                  active ? 'Remove drum hit' : 'Write drum hit'
                                )
                            }}
                            onKeyDown={(e) => {
                              const rowIndex = rows.findIndex((r) => r.key === d.key)
                              let nextKey = d.key,
                                nextTick = tick
                              if (e.key === 'ArrowLeft') nextTick = Math.max(startTick, tick - step)
                              else if (e.key === 'ArrowRight')
                                nextTick = Math.min(startTick + (steps - 1) * step, tick + step)
                              else if (e.key === 'Home') nextTick = startTick
                              else if (e.key === 'End')
                                nextTick =
                                  startTick +
                                  (Math.min(steps, Math.ceil((barEnd - startTick) / step)) - 1) *
                                    step
                              else if (
                                (e.ctrlKey || e.metaKey) &&
                                (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                              )
                                nextKey =
                                  rows[
                                    Math.max(
                                      0,
                                      Math.min(
                                        rows.length - 1,
                                        rowIndex + (e.key === 'ArrowUp' ? -1 : 1)
                                      )
                                    )
                                  ].key
                              else if (e.key.toLowerCase() === 'g' || e.key.toLowerCase() === 'a') {
                                e.preventDefault()
                                e.stopPropagation()
                                const strength =
                                  e.key.toLowerCase() === 'g'
                                    ? Math.max(1, Math.round(velocity * 0.4))
                                    : Math.min(127, Math.round(velocity * 1.2))
                                write(
                                  [
                                    ...row.filter((n) => cellOf(n) !== tick),
                                    {
                                      key: d.key,
                                      tick: hit?.tick ?? tick,
                                      ticks: hit?.ticks ?? Math.min(step, barEnd - tick),
                                      velocity: strength
                                    }
                                  ],
                                  e.key.toLowerCase() === 'g'
                                    ? 'Write ghost hit'
                                    : 'Write accented hit'
                                )
                                return
                              } else if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                              else {
                                if (!active) return
                                nextKey = -1
                              }
                              if (nextKey !== -1) {
                                e.preventDefault()
                                e.stopPropagation()
                                root.current
                                  ?.querySelector<HTMLButtonElement>(
                                    `[data-drum-key="${nextKey}"][data-drum-tick="${nextTick}"]`
                                  )
                                  ?.focus()
                                return
                              }
                              e.preventDefault()
                              e.stopPropagation()
                              const delta = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)
                              write(
                                row.map((n) =>
                                  cellOf(n) === tick
                                    ? {
                                        ...n,
                                        velocity: Math.max(1, Math.min(127, n.velocity + delta))
                                      }
                                    : n
                                ),
                                'Change drum hit strength'
                              )
                            }}
                          >
                            {active ? (hit?.tick !== tick ? '◐' : '●') : '·'}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </fieldset>
      <small>
        Drag from an empty step to paint, or a hit to erase; Escape cancels. Left/Right navigate
        steps, Ctrl/⌘+Up/Down change rows, Space toggles. G writes a ghost hit; A writes an accent.
        Alt-click edits strength; Up/Down adjusts it (Shift: 10). Independent drum grid, up to 96
        steps per bar. Row operations affect only this bar. Numbered entries have no verified
        instrument name.
      </small>
    </section>
  )
}
