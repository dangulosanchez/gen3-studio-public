import React, { useMemo, useState } from 'react'
import {
  appendMovement,
  directional,
  directionOf,
  type Direction,
  type MovementStep
} from './pory-movement'

/**
 * A movement, edited as the path it is.
 *
 * The chips are the steps in order — which way, what kind, how many times —
 * and each can be counted up or down, moved, or taken out. The pad lays a
 * path down the way you would describe it: *up, up, left, face down*, each
 * press appended, a repeat folded into the step before it. Anything else the
 * project's `movement.inc` declares — a jump, an emote, a delay — is one pick
 * from the full list. The list is all this edits; the caller writes it back
 * into the file in the spelling that place already uses.
 */

const ARROWS: Readonly<Record<Direction, string>> = { up: '↑', down: '↓', left: '←', right: '→' }

/** `walk_fast_left` → `walk fast`, since the arrow already says left. */
function readable(name: string): string {
  return name.replace(/_(up|down|left|right)(?=_|$)/u, '').replace(/_/gu, ' ')
}

export function MovementEditor({
  steps,
  onChange,
  actions,
  disabled = false
}: {
  readonly steps: readonly MovementStep[]
  readonly onChange: (next: MovementStep[]) => void
  /** Every movement macro the project declares. */
  readonly actions: readonly string[]
  readonly disabled?: boolean
}): React.JSX.Element {
  const [other, setOther] = useState('')
  const pads = useMemo(
    () =>
      (['walk', 'face', 'walk_fast', 'jump'] as const)
        .map((verb) => ({ verb, keys: directional(actions, verb) }))
        .filter((pad) => Object.keys(pad.keys).length > 0),
    [actions]
  )
  const total = steps.reduce((sum, step) => sum + step.count, 0)

  const update = (index: number, step: MovementStep | null): void => {
    const next = [...steps]
    if (step === null) next.splice(index, 1)
    else next[index] = step
    onChange(next)
  }
  const move = (index: number, delta: -1 | 1): void => {
    const other = index + delta
    if (other < 0 || other >= steps.length) return
    const next = [...steps]
    ;[next[index], next[other]] = [next[other], next[index]]
    onChange(next)
  }

  return (
    <div className={disabled ? 'movement-editor is-disabled' : 'movement-editor'}>
      <ol className="movement-editor__steps" aria-label="The movement, in order">
        {steps.length === 0 ? <li className="movement-editor__empty">No steps yet.</li> : null}
        {steps.map((step, index) => {
          const direction = directionOf(step.name)
          return (
            <li className="movement-chip" key={index} title={step.name}>
              <span className="movement-chip__arrow" aria-hidden>
                {direction === null ? '•' : ARROWS[direction]}
              </span>
              <span className="movement-chip__name">{readable(step.name)}</span>
              {step.count > 1 ? <span className="movement-chip__count">×{step.count}</span> : null}
              <span className="movement-chip__controls">
                <button
                  aria-label="Once fewer"
                  disabled={disabled || step.count <= 1}
                  onClick={() => update(index, { ...step, count: step.count - 1 })}
                  type="button"
                >
                  −
                </button>
                <button
                  aria-label="Once more"
                  disabled={disabled}
                  onClick={() => update(index, { ...step, count: step.count + 1 })}
                  type="button"
                >
                  +
                </button>
                <button
                  aria-label="Earlier"
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                  type="button"
                >
                  ‹
                </button>
                <button
                  aria-label="Later"
                  disabled={disabled || index === steps.length - 1}
                  onClick={() => move(index, 1)}
                  type="button"
                >
                  ›
                </button>
                <button
                  aria-label="Remove"
                  disabled={disabled}
                  onClick={() => update(index, null)}
                  type="button"
                >
                  ✕
                </button>
              </span>
            </li>
          )
        })}
      </ol>
      <div className="movement-editor__add">
        {pads.map((pad) => (
          <div className="movement-pad" key={pad.verb} role="group" aria-label={readable(pad.verb)}>
            <span className="movement-pad__label">{readable(pad.verb)}</span>
            {(['up', 'left', 'down', 'right'] as const).map((direction) => {
              const name = pad.keys[direction]
              return (
                <button
                  className={`movement-pad__key is-${direction}`}
                  disabled={disabled || name === undefined}
                  key={direction}
                  onClick={() => name !== undefined && onChange(appendMovement(steps, name))}
                  title={name}
                  type="button"
                >
                  {ARROWS[direction]}
                </button>
              )
            })}
          </div>
        ))}
        <form
          className="movement-editor__other"
          onSubmit={(event) => {
            event.preventDefault()
            if (!actions.includes(other)) return
            onChange(appendMovement(steps, other))
            setOther('')
          }}
        >
          <input
            aria-label="Any other movement"
            disabled={disabled}
            list="movement-editor-actions"
            onChange={(event) => setOther(event.target.value)}
            placeholder="jump, emote, delay…"
            spellCheck={false}
            value={other}
          />
          <datalist id="movement-editor-actions">
            {actions.map((action) => (
              <option key={action} value={action} />
            ))}
          </datalist>
          <button
            className="button button--quiet"
            disabled={disabled || !actions.includes(other)}
            type="submit"
          >
            Add
          </button>
        </form>
        <span className="movement-editor__total">
          {total} {total === 1 ? 'step' : 'steps'}
        </span>
      </div>
    </div>
  )
}
