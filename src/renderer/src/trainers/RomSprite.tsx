import React from 'react'

/**
 * A ROM-rendered picture beside the control it belongs to.
 *
 * An empty box rather than nothing when the ROM cannot supply one, so a card
 * does not reflow the moment a species has no sprite.
 */
export function RomSprite({
  source,
  label,
  className = ''
}: {
  readonly source: string
  readonly label: string
  readonly className?: string
}): React.JSX.Element {
  const classes = `trainer-rom-sprite ${className}`.trim()
  if (!source.startsWith('data:image/')) return <i aria-hidden="true" className={classes} />
  return <img alt={label} className={classes} src={source} />
}
