import { useEffect, useMemo, useState } from 'react'
import {
  expressionChanges,
  velocityValue,
  type ExpressionChange,
  type ExpressionNote,
  type ExpressionSettings
} from './expression'

interface Props {
  readonly notes: readonly ExpressionNote[]
  readonly grid: number
  readonly busy: boolean
  readonly preview: (changes: readonly ExpressionChange[]) => () => void
  readonly apply: (changes: readonly ExpressionChange[]) => Promise<boolean>
  readonly close: () => void
}

/** One preview transaction, one Apply, one Undo. No score changes on Cancel. */
export function ExpressionEditor({
  notes,
  grid,
  busy,
  preview,
  apply,
  close
}: Props): React.JSX.Element {
  const [settings, setSettings] = useState<ExpressionSettings>({
    velocityStart: 60,
    velocityEnd: 110,
    velocityRamp: false,
    quantizeStrength: 0,
    swing: 0,
    grid,
    gate: 'original'
  })
  const [drawn, setDrawn] = useState<Record<string, number>>({})
  const [listening, setListening] = useState(true)
  const changes = useMemo(
    () =>
      expressionChanges(notes, { ...settings, grid }).map((change) => ({
        ...change,
        velocity: drawn[change.eventId] ?? change.velocity
      })),
    [notes, settings, grid, drawn]
  )
  useEffect(() => (listening ? preview(changes) : undefined), [changes, listening, preview])
  const changed = changes.some(
    (change, index) =>
      change.deltaTicks !== 0 ||
      change.gateTicks !== notes[index].ticks ||
      change.velocity !== notes[index].velocity
  )
  return (
    <fieldset disabled={busy} className="timeline-expression" aria-label="Expression preview">
      <div className="timeline-expression-controls">
        <strong>Expression · {notes.length} selected notes</strong>
        <label>
          <input
            type="checkbox"
            checked={listening}
            onChange={(e) => setListening(e.target.checked)}
          />{' '}
          Preview during playback
        </label>
        <button
          disabled={busy || !changed}
          onClick={() => {
            setListening(false)
            void apply(changes).then((accepted) => {
              if (accepted) close()
              else setListening(true)
            })
          }}
          type="button"
        >
          Apply expression
        </button>
        <button onClick={close} type="button">
          Cancel
        </button>
      </div>
      <div className="timeline-expression-controls">
        <label>
          <input
            type="checkbox"
            checked={settings.velocityRamp}
            onChange={(e) => {
              setDrawn({})
              setSettings({ ...settings, velocityRamp: e.target.checked })
            }}
          />{' '}
          Velocity ramp
        </label>
        <label>
          From{' '}
          <input
            aria-label="Ramp start velocity"
            type="number"
            min={1}
            max={127}
            value={settings.velocityStart}
            onChange={(e) => {
              setDrawn({})
              setSettings({ ...settings, velocityStart: velocityValue(Number(e.target.value)) })
            }}
          />
        </label>
        <label>
          To{' '}
          <input
            aria-label="Ramp end velocity"
            type="number"
            min={1}
            max={127}
            value={settings.velocityEnd}
            onChange={(e) => {
              setDrawn({})
              setSettings({ ...settings, velocityEnd: velocityValue(Number(e.target.value)) })
            }}
          />
        </label>
        <label>
          Quantise {settings.quantizeStrength}%{' '}
          <input
            aria-label="Quantise strength"
            type="range"
            min={0}
            max={100}
            disabled={grid <= 0}
            value={settings.quantizeStrength}
            onChange={(e) => setSettings({ ...settings, quantizeStrength: Number(e.target.value) })}
          />
        </label>
        <label>
          Swing {settings.swing}%{' '}
          <input
            aria-label="Swing"
            type="range"
            min={0}
            max={50}
            disabled={grid <= 0}
            value={settings.swing}
            onChange={(e) => setSettings({ ...settings, swing: Number(e.target.value) })}
          />
        </label>
        <label>
          Articulation{' '}
          <select
            value={settings.gate}
            onChange={(e) =>
              setSettings({ ...settings, gate: e.target.value as ExpressionSettings['gate'] })
            }
          >
            <option value="original">Original</option>
            <option value="legato">Legato to next selected onset</option>
            <option value="staccato">Staccato · half length</option>
          </select>
        </label>
      </div>
      <p>
        Adjust velocity bars individually, or shape the selection above. Preview affects future note
        attacks; Apply creates one undo step. Snap sets the quantize grid.
      </p>
      <div className="timeline-velocity-bars" aria-label="Selected note velocities">
        {changes.map((change, index) => (
          <label
            key={change.eventId}
            title={`Part ${notes[index].track + 1} · tick ${notes[index].tick} · velocity ${change.velocity}`}
          >
            <input
              aria-label={`Note ${index + 1} velocity`}
              type="range"
              min={1}
              max={127}
              value={change.velocity}
              onChange={(e) => setDrawn({ ...drawn, [change.eventId]: Number(e.target.value) })}
            />
            <span>{change.velocity}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
