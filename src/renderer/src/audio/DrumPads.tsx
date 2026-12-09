import { computerKeyLabel } from './computer-keyboard'
import { drumPadBank } from './drum-pads'
import './sounding-notes.css'
export function DrumPads({
  expanded,
  drums,
  bank,
  setBank,
  held,
  press,
  release,
  focus
}: {
  readonly expanded: boolean
  readonly drums: readonly { key: number; label: string }[]
  readonly bank: number
  readonly setBank: (bank: number) => void
  readonly held: readonly string[]
  readonly press: (source: string, key: number) => void
  readonly release: (source: string) => void
  readonly focus: () => void
}): React.JSX.Element {
  return (
    <div className="named-drum-pads">
      <label>
        Kit bank{' '}
        <select
          aria-label="Drum pad bank"
          value={Math.min(bank, Math.ceil(drums.length / 16) - 1)}
          onChange={(e) => {
            setBank(Number(e.target.value))
            focus()
          }}
        >
          {Array.from({ length: Math.ceil(drums.length / 16) }, (_, i) => (
            <option key={i} value={i}>
              Bank {i + 1}
            </option>
          ))}
        </select>
      </label>
      {expanded && (
        <div className="named-drum-pad-grid">
          {drumPadBank(drums, bank).map((pad) => (
            <button
              type="button"
              key={pad.code}
              data-helper-pitch={pad.key}
              data-drum-pad={pad.key}
              aria-label={`${computerKeyLabel(pad.code)} · ${pad.label} · MIDI ${pad.key}`}
              className={
                held.includes(pad.code) || held.includes(`pad:${pad.code}`) ? 'is-held' : ''
              }
              onPointerDown={(e) => {
                if (e.button !== 0) return
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
                press(`pad:${pad.code}`, pad.key)
                focus()
              }}
              onPointerUp={() => release(`pad:${pad.code}`)}
              onPointerCancel={() => release(`pad:${pad.code}`)}
              onLostPointerCapture={() => release(`pad:${pad.code}`)}
              onBlur={() => release(`pad:${pad.code}`)}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  if (!e.repeat) press(`pad:${pad.code}`, pad.key)
                }
              }}
              onKeyUp={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  release(`pad:${pad.code}`)
                }
              }}
            >
              <kbd>{computerKeyLabel(pad.code)}</kbd>
              <span>{pad.label.replace(' (fixed pitch)', '')}</span>
              <small>MIDI {pad.key}</small>
            </button>
          ))}
        </div>
      )}
      <small>
        A–K and Q–I play the labeled pads. Bank changes affect new hits; held hits retain their
        original note. − / = adjusts velocity.
      </small>
    </div>
  )
}
