import React, { useEffect, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/** Long edge of a tree thumbnail, in pixels. */
const MAX_SIZE = 48

/**
 * One map, drawn small.
 *
 * Rendered lazily and only once it is actually on screen. The tree holds 518
 * rows and rendering every map would compose several million metatiles for
 * pictures nobody scrolled to; an `IntersectionObserver` means the cost tracks
 * what was looked at.
 *
 * The main process caches by map and ROM revision, so scrolling back over a row
 * costs one bridge call and no rendering at all.
 */
export function MapThumbnail({
  sessionId,
  group,
  number
}: {
  readonly sessionId: string
  readonly group: number
  readonly number: number
}): React.JSX.Element {
  const [url, setUrl] = useState<string | null>(null)
  const [visible, setVisible] = useState(false)
  const holder = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const element = holder.current
    if (!element || visible) return () => undefined

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true)
      },
      // A little ahead of the viewport, so a thumbnail is usually ready by the
      // time a scroll brings its row into view.
      { rootMargin: '200px' }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible) return () => undefined

    let canceled = false
    void requireStudioApi()
      .readMapThumbnail(sessionId, group, number, MAX_SIZE)
      .then((thumbnail) => {
        if (!canceled && thumbnail.status === 'ready') setUrl(thumbnail.imageUrl)
      })
      // A map that cannot be drawn simply has no picture; the row still works.
      .catch(() => undefined)

    return () => {
      canceled = true
    }
  }, [visible, sessionId, group, number])

  return (
    <span className="map-thumbnail" ref={holder}>
      {url ? <img alt="" src={url} /> : null}
    </span>
  )
}
