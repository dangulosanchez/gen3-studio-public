import { useEffect, useState } from 'react'
import type { PlayFromHereResult } from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'
import { playAfterApply } from './play-after-apply'

/**
 * The map's right-click menu: Play from here.
 *
 * A playtest plays what is applied — the project's files, or the ROM's
 * session image — so paint still on the canvas would be missing from it.
 * When the map has some (`onApply` is set), the default entry is Apply and
 * play, which commits it through the editor's ordinary apply first, and the
 * second is Play saved version. With nothing pending there is one entry.
 *
 * It owns the whole round trip — asking, waiting, and saying what happened —
 * because the answer can take minutes on a project's first playtest and the
 * person needs to see that something is still happening. Main decides
 * everything else, including whether the cell can be stood on.
 */
export function PlayFromHereMenu(props: {
  readonly sessionId: string
  readonly group: number
  readonly number: number
  readonly cell: { readonly x: number; readonly y: number }
  readonly at: { readonly x: number; readonly y: number }
  /** Applies the map's pending edits; resolves false when they were not applied. */
  readonly onApply?: () => Promise<boolean>
  readonly onClose: () => void
}): React.JSX.Element {
  const { sessionId, group, number, cell, onApply, onClose } = props
  const [asked, setAsked] = useState(false)
  const [result, setResult] = useState<PlayFromHereResult | null>(null)
  const [seconds, setSeconds] = useState(0)
  const busy = asked && result === null

  useEffect(() => {
    if (!busy) return undefined
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000)
    return () => clearInterval(timer)
  }, [busy])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const play = (apply?: () => Promise<boolean>): void => {
    setAsked(true)
    void playAfterApply(apply, () =>
      requireStudioApi().playFromHere({ sessionId, group, number, x: cell.x, y: cell.y })
    ).then(setResult)
  }

  return (
    <div
      className="map-play-menu"
      data-state={result ? (result.launched ? 'launched' : 'refused') : busy ? 'busy' : 'menu'}
      role="menu"
      style={{ left: props.at.x, top: props.at.y }}
    >
      {!asked && onApply ? (
        <>
          <button
            className="map-play-menu-item"
            onClick={() => play(onApply)}
            role="menuitem"
            title="Apply the paint on this map, as the paint bar's Apply does, then build a throwaway copy where New Game puts you on this cell and open it in mGBA."
            type="button"
          >
            ▶ Apply and play from here ({cell.x}, {cell.y})
          </button>
          <button
            className="map-play-menu-item"
            onClick={() => play()}
            role="menuitem"
            title="Play without the unapplied paint: what is applied is what plays. The paint stays on the canvas."
            type="button"
          >
            Play saved version
          </button>
        </>
      ) : !asked ? (
        <button
          className="map-play-menu-item"
          onClick={() => play()}
          role="menuitem"
          title="Build a throwaway copy where New Game puts you on this cell, and open it in mGBA. Your project or ROM is not changed; what is saved is what plays."
          type="button"
        >
          ▶ Play from here ({cell.x}, {cell.y})
        </button>
      ) : result === null ? (
        <p className="map-play-menu-status">
          Building a playtest… {seconds}s
          <br />
          <small>A project’s first playtest builds the whole game; later ones are quick.</small>
        </p>
      ) : (
        <div className="map-play-menu-status">
          <p className="map-play-menu-message">{result.message}</p>
          {result.launched ? <small>Ready in {Math.round(result.elapsedMs / 1000)}s.</small> : null}
          {result.notes.map((note) => (
            <small key={note}>{note}</small>
          ))}
          {result.logTail ? <pre className="map-play-menu-log">{result.logTail}</pre> : null}
        </div>
      )}
      {busy ? null : (
        <button className="button button--quiet" onClick={onClose} type="button">
          Close
        </button>
      )}
    </div>
  )
}
