import { useState } from 'react'
import {
  KEYBOARD_MODES,
  KEYBOARD_ROOTS,
  keyboardScale,
  pianoKeyPosition,
  type KeyboardMode
} from './keyboard-scale'
import {
  COMPUTER_LAYOUTS,
  boundKeyboardBase,
  computerKeyLabel,
  keyboardSpan,
  type ComputerKeyboardLayout
} from './computer-keyboard'
import './computer-keyboard.css'

function pitchName(key: number): string {
  return `${['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][key % 12]}${Math.floor(key / 12) - 1}`
}

export function ComputerKeyboardRange({
  base,
  layout,
  expanded,
  held,
  setBase,
  setLayout,
  press,
  release,
  focusPlaying
}: {
  readonly base: number
  readonly layout: ComputerKeyboardLayout
  readonly expanded: boolean
  readonly held: readonly string[]
  readonly setBase: (base: number) => void
  readonly setLayout: (layout: ComputerKeyboardLayout) => void
  readonly press: (source: string, key: number) => void
  readonly release: (source: string) => void
  readonly focusPlaying: () => void
}): React.JSX.Element {
  const [scaleRoot, setScaleRoot] = useState(0)
  const [scaleMode, setScaleMode] = useState<KeyboardMode | 'off'>('off')
  const scale = scaleMode === 'off' ? [] : keyboardScale(scaleRoot, scaleMode)
  const overviewKeys = Array.from({ length: 128 }, (_, pitch) => ({
    pitch,
    ...pianoKeyPosition(pitch)
  }))
  const pickRange = (x: number, y: number): void => {
    const position = Math.max(0, Math.min(74.99, x * 75))
    const candidates = overviewKeys.filter((k) => position >= k.x && position < k.x + k.width)
    const picked =
      (y < 0.6 ? candidates.find((k) => k.black) : undefined) ?? candidates.find((k) => !k.black)
    if (picked) setBase(boundKeyboardBase(picked.pitch, layout))
  }
  const span = keyboardSpan(layout)
  const shift = (delta: number): void => {
    setBase(boundKeyboardBase(base + delta, layout))
    focusPlaying()
  }
  return (
    <div className="computer-keyboard-range">
      <div className="computer-keyboard-controls">
        <label>
          Layout{' '}
          <select
            aria-label="Computer keyboard layout"
            value={layout}
            onChange={(e) => {
              setLayout(e.target.value as ComputerKeyboardLayout)
              focusPlaying()
            }}
          >
            <option value="classic">A row · 18 notes</option>
            <option value="wide">Z + Q rows · 29 notes</option>
          </select>
        </label>
        <label>
          Lowest note{' '}
          <select
            aria-label="Keyboard lowest note"
            value={base}
            onChange={(e) => {
              setBase(Number(e.target.value))
              focusPlaying()
            }}
          >
            {Array.from({ length: 128 - span }, (_, key) => (
              <option key={key} value={key}>
                {pitchName(key)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          aria-label="Octave down"
          title={layout === 'classic' ? 'Octave down ([ or Z)' : 'Octave down ([)'}
          disabled={base === 0}
          onClick={() => shift(-12)}
        >
          − Octave
        </button>
        <button
          type="button"
          aria-label="Octave up"
          title={layout === 'classic' ? 'Octave up (] or X)' : 'Octave up (])'}
          disabled={base === 127 - span}
          onClick={() => shift(12)}
        >
          + Octave
        </button>
        <output aria-label="Keyboard playing range">
          {pitchName(base)}–{pitchName(base + span)}
        </output>
      </div>
      {expanded && (
        <>
          <div
            className="computer-range-strip"
            role="slider"
            tabIndex={0}
            aria-label="Choose keyboard playing range"
            aria-valuemin={0}
            aria-valuemax={127 - span}
            aria-valuenow={base}
            aria-valuetext={`${pitchName(base)} through ${pitchName(base + span)}`}
            onKeyDown={(e) => {
              const delta = (
                {
                  ArrowLeft: -1,
                  ArrowRight: 1,
                  ArrowDown: -12,
                  ArrowUp: 12,
                  PageDown: -12,
                  PageUp: 12
                } as Record<string, number>
              )[e.key]
              if (delta !== undefined || e.key === 'Home' || e.key === 'End') {
                e.preventDefault()
                e.stopPropagation()
                setBase(
                  boundKeyboardBase(
                    e.key === 'Home' ? 0 : e.key === 'End' ? 127 : base + delta,
                    layout
                  )
                )
              }
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.preventDefault()
              e.currentTarget.setPointerCapture(e.pointerId)
              const rect = e.currentTarget.getBoundingClientRect()
              pickRange((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height)
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
              const rect = e.currentTarget.getBoundingClientRect()
              pickRange((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height)
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                e.currentTarget.releasePointerCapture(e.pointerId)
              focusPlaying()
            }}
          >
            <svg viewBox="0 0 750 64" preserveAspectRatio="none" aria-hidden="true">
              {[...overviewKeys]
                .sort((a, b) => Number(a.black) - Number(b.black))
                .map((k) => (
                  <rect
                    key={k.pitch}
                    x={k.x * 10}
                    y={0}
                    width={k.width * 10 - 0.4}
                    height={k.black ? 36 : 60}
                    fill={k.black ? '#25323e' : '#dce3e8'}
                  />
                ))}
              <rect
                x={pianoKeyPosition(base).x * 10}
                y={0}
                width={
                  (pianoKeyPosition(base + span).x +
                    pianoKeyPosition(base + span).width -
                    pianoKeyPosition(base).x) *
                  10
                }
                height={62}
                fill="#49cda944"
                stroke="#49cda9"
                strokeWidth={1.5}
              />
              {Array.from({ length: 11 }, (_, i) => (
                <text key={i} x={i * 70 + 1} y={55} fontSize={10} fill="#17242d">
                  C{i - 1}
                </text>
              ))}
            </svg>
          </div>
          <small>
            Click or drag to choose your range. Shift-click a piano-roll key to start there. Held
            notes keep their original pitch.
          </small>
          <div className="computer-scale-controls">
            <label>
              Key{' '}
              <select
                aria-label="Piano helper key"
                value={scaleRoot}
                onChange={(e) => {
                  setScaleRoot(Number(e.target.value))
                  focusPlaying()
                }}
              >
                {KEYBOARD_ROOTS.map((name, pitch) => (
                  <option key={pitch} value={pitch}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Mode{' '}
              <select
                aria-label="Piano helper mode"
                value={scaleMode}
                onChange={(e) => {
                  setScaleMode(e.target.value as KeyboardMode | 'off')
                  focusPlaying()
                }}
              >
                <option value="off">Guide off</option>
                {Object.entries(KEYBOARD_MODES).map(([id, mode]) => (
                  <option key={id} value={id}>
                    {mode.label}
                  </option>
                ))}
              </select>
            </label>
            {scaleMode !== 'off' && (
              <span className="computer-scale-notes" aria-label="Scale notes">
                {scale.map((n) => n.name).join(' · ')}
              </span>
            )}
            <small>
              {scaleMode === 'off'
                ? 'Highlight a key and mode while you play.'
                : '1 = root · numbers = scale degrees · all notes remain playable'}
            </small>
          </div>
          <div className="computer-playing-keys" aria-label="Playable computer key map">
            {(layout === 'wide' ? [0, 12] : [0]).map((start) => {
              const entries = Object.entries(COMPUTER_LAYOUTS[layout]).filter(
                ([, offset]) => layout === 'classic' || (start === 0 ? offset < 12 : offset >= 12)
              )
              const left = pianoKeyPosition(base + entries[0][1]).x
              const last = pianoKeyPosition(base + entries[entries.length - 1][1])
              const width = last.x + last.width - left
              return (
                <div className="computer-key-bank" key={start}>
                  <small>
                    {layout === 'wide'
                      ? start === 0
                        ? 'Lower register · Z–M'
                        : 'Upper register · Q–P'
                      : 'A row'}
                  </small>
                  <div className="computer-key-bank-scroll">
                    <div className="computer-key-bank-keys" style={{ width: width * 40 }}>
                      {entries.map(([code, offset]) => {
                        const pitch = base + offset
                        const geometry = pianoKeyPosition(pitch)
                        const degree = scale.find((n) => n.pitch === pitch % 12)
                        const noteLabel = degree
                          ? `${degree.name}${Math.floor(pitch / 12) - 1 + (degree.name.startsWith('B♯') ? -1 : degree.name.startsWith('C♭') ? 1 : 0)}`
                          : pitchName(pitch)
                        return (
                          <button
                            key={code}
                            type="button"
                            className={`${geometry.black ? 'is-black' : ''} ${held.includes(code) || held.includes(`map:${code}`) ? 'is-held' : ''} ${scaleMode !== 'off' ? (degree ? (degree.degree === 1 ? 'is-root' : 'is-scale') : 'is-outside-scale') : ''}`}
                            style={{ left: (geometry.x - left) * 40, width: geometry.width * 40 }}
                            data-helper-pitch={pitch}
                            data-scale-degree={degree?.degree}
                            aria-label={`Play ${noteLabel} (${computerKeyLabel(code)})${degree ? ` · ${degree.degree === 1 ? 'root' : `degree ${degree.degree}`}` : scaleMode !== 'off' ? ' · outside scale' : ''}`}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return
                              e.preventDefault()
                              e.currentTarget.setPointerCapture(e.pointerId)
                              press(`map:${code}`, base + offset)
                              focusPlaying()
                            }}
                            onPointerUp={() => release(`map:${code}`)}
                            onPointerCancel={() => release(`map:${code}`)}
                            onLostPointerCapture={() => release(`map:${code}`)}
                            onBlur={() => release(`map:${code}`)}
                            onKeyDown={(e) => {
                              if (e.key === ' ' || e.key === 'Enter') {
                                e.preventDefault()
                                e.stopPropagation()
                                if (!e.repeat) press(`map:${code}`, base + offset)
                              }
                            }}
                            onKeyUp={(e) => {
                              if (e.key === ' ' || e.key === 'Enter') {
                                e.preventDefault()
                                e.stopPropagation()
                                release(`map:${code}`)
                              }
                            }}
                          >
                            <kbd>{computerKeyLabel(code)}</kbd>
                            <small>{noteLabel}</small>
                            {degree && (
                              <span className="computer-scale-degree">{degree.degree}</span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
          <small>
            {layout === 'wide'
              ? 'Z–M play the lower register; Q–P play the upper register. '
              : "A–' play the range; Z/X shift octaves. "}
            [ / ] shift octaves · Shift+[ / ] shift semitones · − / = change velocity.
          </small>
        </>
      )}
    </div>
  )
}
