import React from 'react'
import { AudioPreviewButton } from './AudioPreviewButton'
import { usePlayableAudio } from './usePlayableAudio'

export function RomAudioPlayer({
  value,
  label,
  className
}: {
  readonly value: string
  readonly label: string
  readonly className?: string
}): React.JSX.Element {
  const { state, toggle } = usePlayableAudio(value)
  const playable = value.startsWith('data:audio/')
  const classes = ['rom-audio', className].filter(Boolean).join(' ')

  if (!playable) {
    return (
      <span className={`${classes} rom-audio--empty`}>
        <i>No audio in this ROM</i>
      </span>
    )
  }

  return (
    <span className={classes}>
      <AudioPreviewButton errorDetail="Could not decode" label={label} onClick={toggle} state={state} />
    </span>
  )
}
