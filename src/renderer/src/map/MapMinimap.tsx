import { METATILE_PIXELS } from '@gen3/rom-maps'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/** Long edge of the overview, in pixels. */
const SIZE = 160

/**
 * The whole map, small, in the stage's corner, with the part on screen marked.
 * Click or drag on it to move the view there. Shown only when the map does not
 * fit, which is when "where am I" is a question.
 *
 * The picture is the main process's map thumbnail (both backends, cached by
 * map and revision), re-read whenever the map is re-read — so it shows applied
 * work, not the unapplied stroke under the brush.
 *
 * It must never cost a square of the map. While it shows, the scroller takes
 * overscroll room on the right as wide as it (`main.css`), so any square under
 * it can be scrolled out to the left; – folds it to a chip in the same corner;
 * and a stroke that began on the canvas passes straight under it.
 */
export function MapMinimap({
  sessionId,
  group,
  number,
  revision,
  stage,
  mapWidth,
  mapHeight,
  zoom,
  open,
  setOpen
}: {
  readonly sessionId: string
  readonly group: number
  readonly number: number
  /** Anything that changes when the map is re-read, so the picture follows. */
  readonly revision: unknown
  /**
   * What holds the map canvas. The scroller and the canvas belong to
   * `MapCanvas`, and are found in it rather than threaded out of it.
   */
  readonly stage: React.RefObject<HTMLElement | null>
  readonly mapWidth: number
  readonly mapHeight: number
  readonly zoom: number
  /** Open, or folded to a chip; remembered by the workspace. */
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
}): React.JSX.Element | null {
  const [url, setUrl] = useState<string | null>(null)
  /**
   * A press that began on the canvas is a stroke or a drag, and the button is
   * still down: the overview steps out of the pointer's way until it comes up,
   * so a brush dragged across this corner keeps painting what is under it.
   */
  const [passive, setPassive] = useState(false)
  useEffect(() => {
    const down = (event: MouseEvent): void => {
      if (event.target instanceof Element && event.target.closest('canvas.map-canvas'))
        setPassive(true)
    }
    const up = (): void => setPassive(false)
    window.addEventListener('mousedown', down, true)
    window.addEventListener('mouseup', up, true)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('mouseup', up, true)
    }
  }, [])
  /** The view as fractions of the map, or null when the whole map fits. */
  const [view, setView] = useState<{ x: number; y: number; w: number; h: number } | null>(null)

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readMapThumbnail(sessionId, group, number, SIZE)
      .then((thumbnail) => {
        if (!canceled) setUrl(thumbnail.status === 'ready' ? thumbnail.imageUrl : null)
      })
      .catch(() => undefined)
    return () => {
      canceled = true
    }
  }, [sessionId, group, number, revision])

  useEffect(() => {
    const outer = stage.current?.querySelector<HTMLDivElement>('.map-canvas-scroll')
    if (!outer) return undefined
    const follow = (): void => {
      const at = measure(stage.current, mapWidth, mapHeight)
      const frame = stage.current?.querySelector<HTMLElement>('.map-canvas-frame')
      if (!at || !frame) return
      // Whether the map fits, against the scroller's own padding and not the
      // overscroll room this overview adds while it shows — or it would hold
      // itself open after Fit.
      const pad = 2 * parseFloat(getComputedStyle(outer).paddingLeft)
      if (
        frame.offsetWidth + pad <= outer.clientWidth &&
        frame.offsetHeight + pad <= outer.clientHeight
      ) {
        setView(null)
        return
      }
      const clamp = (value: number): number => Math.min(1, Math.max(0, value))
      const x = clamp((at.left - at.mapLeft) / at.mapWidth)
      const y = clamp((at.top - at.mapTop) / at.mapHeight)
      const w = clamp((at.left + outer.clientWidth - at.mapLeft) / at.mapWidth) - x
      const h = clamp((at.top + outer.clientHeight - at.mapTop) / at.mapHeight) - y
      setView((was) =>
        was && was.x === x && was.y === y && was.w === w && was.h === h ? was : { x, y, w, h }
      )
    }
    // After the zoom has been laid out, not before.
    const frame = requestAnimationFrame(follow)
    outer.addEventListener('scroll', follow, { passive: true })
    const observer = new ResizeObserver(follow)
    observer.observe(outer)
    return () => {
      cancelAnimationFrame(frame)
      outer.removeEventListener('scroll', follow)
      observer.disconnect()
    }
  }, [stage, mapWidth, mapHeight, zoom, revision])

  /** Centres the view on the point of the map under the pointer. */
  const jump = (event: React.PointerEvent<HTMLDivElement>): void => {
    const at = measure(stage.current, mapWidth, mapHeight)
    if (!at) return
    const box = event.currentTarget.getBoundingClientRect()
    const fx = (event.clientX - box.left) / box.width
    const fy = (event.clientY - box.top) / box.height
    at.outer.scrollLeft += at.mapLeft + fx * at.mapWidth - (at.left + at.outer.clientWidth / 2)
    at.outer.scrollTop += at.mapTop + fy * at.mapHeight - (at.top + at.outer.clientHeight / 2)
  }

  if (!view) return null
  if (!open)
    return (
      <button
        className={passive ? 'map-minimap-chip map-minimap--passive' : 'map-minimap-chip'}
        onClick={() => setOpen(true)}
        title="Show the whole map in this corner"
        type="button"
      >
        Overview
      </button>
    )
  if (!url) return null
  return (
    <div
      aria-label="Map overview: click or drag to move the view"
      className={passive ? 'map-minimap map-minimap--passive' : 'map-minimap'}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        jump(event)
      }}
      onPointerMove={(event) => {
        if (event.buttons & 1) jump(event)
      }}
      role="presentation"
      title="The whole map. Click or drag to move the view there."
    >
      <img alt="" draggable={false} src={url} />
      <button
        aria-label="Fold the overview away"
        className="map-minimap-fold"
        onClick={() => setOpen(false)}
        // Its own press, not a jump to the corner of the map under it.
        onPointerDown={(event) => event.stopPropagation()}
        title="Fold the overview to a chip"
        type="button"
      >
        –
      </button>
      <span
        className="map-minimap-view"
        style={{
          left: `${view.x * 100}%`,
          top: `${view.y * 100}%`,
          width: `${view.w * 100}%`,
          height: `${view.h * 100}%`
        }}
      />
    </div>
  )
}

/** Where the map is on screen, in client pixels, and the scroller's inner box. */
function measure(
  stage: HTMLElement | null,
  mapWidth: number,
  mapHeight: number
): {
  outer: HTMLDivElement
  left: number
  top: number
  mapLeft: number
  mapTop: number
  mapWidth: number
  mapHeight: number
} | null {
  const outer = stage?.querySelector<HTMLDivElement>('.map-canvas-scroll')
  const inner = stage?.querySelector<HTMLCanvasElement>('canvas.map-canvas')
  if (!outer || !inner || inner.width === 0) return null
  const margin = {
    left: Number(inner.dataset.mapLeft ?? 0),
    top: Number(inner.dataset.mapTop ?? 0)
  }
  const box = outer.getBoundingClientRect()
  const drawn = inner.getBoundingClientRect()
  const scale = drawn.width / inner.width
  return {
    outer,
    left: box.left + outer.clientLeft,
    top: box.top + outer.clientTop,
    mapLeft: drawn.left + margin.left * scale,
    mapTop: drawn.top + margin.top * scale,
    mapWidth: mapWidth * METATILE_PIXELS * scale,
    mapHeight: mapHeight * METATILE_PIXELS * scale
  }
}
