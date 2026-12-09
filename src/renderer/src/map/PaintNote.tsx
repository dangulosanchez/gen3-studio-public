import React from 'react'

/**
 * The quiet line where the paint bar sits when there is nothing to commit:
 * what Stairs says about the square under the pointer, or the one-time offer
 * to block the squares a player walks through trees or cliffs on.
 *
 * The offer only ever sets collision 1 on exactly those squares. Blocked
 * ground — collision 1 on plain grass — is never offered the other way: that
 * is how an invisible wall is drawn, on purpose.
 */
export function PaintNote(props: {
  readonly hint: string | null
  /** Squares whose art is a tree or a cliff piece but walk (collision 0). */
  readonly walls: number
  /** Areas walked to now that blocking those squares would leave unreachable on foot. */
  readonly cutsOff?: number
  readonly busy: boolean
  readonly onBlock: () => void
  readonly onDismiss: () => void
}): React.JSX.Element | null {
  if (props.hint) return <div className="paint-note">{props.hint}</div>
  if (props.walls === 0) return null
  const n = props.walls.toLocaleString('en-US')
  return (
    <div className="paint-note">
      <span>
        {n} {props.walls === 1 ? 'square walks' : 'squares walk'} through trees or cliffs
      </span>
      <button
        className="button button--quiet"
        disabled={props.busy}
        onClick={props.onBlock}
        title={
          'Set collision 1 on exactly those squares — their blocks and elevation stay as they are. One ⌘Z takes it back.' +
          (props.cutsOff
            ? ' Some ground is only reached through them now: afterwards the status bar shows where, so a path can go in.'
            : '')
        }
        type="button"
      >
        {props.cutsOff
          ? `Block (cuts off ${props.cutsOff} ${props.cutsOff === 1 ? 'area' : 'areas'})`
          : 'Block'}
      </button>
      <button
        aria-label="Not now"
        className="paint-note-dismiss"
        onClick={props.onDismiss}
        title="Leave them walkable; this map will not ask again unless the count changes"
        type="button"
      >
        ×
      </button>
    </div>
  )
}
