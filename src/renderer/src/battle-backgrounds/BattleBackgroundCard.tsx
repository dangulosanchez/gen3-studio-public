import type { BattleBackgroundEntryPayload } from '@gen3/contracts'
import { useEffect, useMemo, useRef } from 'react'
import { composeBattleBackgroundRgba } from './battle-backgrounds-model'

/** One battle-move background, rendered exactly as the game composites it. */
export function BattleBackgroundCard({
  entry,
  onSelect,
  selected = false
}: {
  readonly entry: BattleBackgroundEntryPayload
  readonly onSelect?: () => void
  readonly selected?: boolean
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const width = entry.tilemapWidth * 8
  const height = entry.tilemapHeight * 8
  const rgba = useMemo(() => composeBattleBackgroundRgba(entry), [entry])

  useEffect(() => {
    const context = canvasRef.current?.getContext('2d')
    if (!context) return
    context.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
  }, [rgba, width, height])

  return (
    <figure className={selected ? 'battle-bg-card is-selected' : 'battle-bg-card'}>
      <canvas ref={canvasRef} className="battle-bg-canvas" width={width} height={height} />
      <figcaption>
        <span className="battle-bg-label">{entry.label}</span>
        <span className="battle-bg-symbol">{entry.symbol}</span>
        {entry.usedByMoves.length > 0 ? (
          <span className="battle-bg-moves">{entry.usedByMoves.join(', ')}</span>
        ) : (
          <span className="battle-bg-moves battle-bg-moves--generic">
            Default/fallback animation only
          </span>
        )}
        <span className="battle-bg-size">
          {width} × {height}
        </span>
        {onSelect && (
          <button onClick={onSelect} type="button">
            {selected ? 'Editing source' : 'Edit source'}
          </button>
        )}
      </figcaption>
    </figure>
  )
}
