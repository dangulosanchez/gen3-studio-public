import React from 'react'

export type AudioPreviewState = 'idle' | 'loading' | 'playing' | 'error'

/**
 * The one "play this audio" affordance for the whole app: an icon-only pill
 * button rather than a labeled ghost-button, so a map's five theme previews,
 * a trainer's two, and a species cry all read as the same control.
 */
export function AudioPreviewButton({
  state,
  onClick,
  label,
  /** Shown in the error-state tooltip in place of the usual "Play {label}". */
  errorDetail,
  disabled,
  className
}: {
  readonly state: AudioPreviewState
  readonly onClick: () => void
  readonly label: string
  readonly errorDetail?: string
  readonly disabled?: boolean
  readonly className?: string
}): React.JSX.Element {
  const verb =
    state === 'playing' ? 'Stop' : state === 'loading' ? 'Loading' : state === 'error' ? 'Retry' : 'Play'
  const title =
    state === 'error' ? `${errorDetail ?? 'Could not play'} — click to retry` : `${verb} ${label}`
  const classes = ['audio-preview-button', `audio-preview-button--${state}`, className]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      aria-label={`${verb} ${label}`}
      className={classes}
      disabled={disabled || state === 'loading'}
      onClick={onClick}
      title={title}
      type="button"
    >
      {state === 'loading' ? (
        <span aria-hidden="true" className="audio-preview-spinner" />
      ) : (
        <span aria-hidden="true">{state === 'playing' ? '◼' : state === 'error' ? '!' : '▶'}</span>
      )}
    </button>
  )
}
