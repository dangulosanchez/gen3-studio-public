import React, { useRef } from 'react'

export const INSPECTOR_MIN = 220
export const INSPECTOR_MAX = 640

/**
 * The drag handle between a canvas and its side panel.
 *
 * Pointer capture rather than window listeners, so a drag that leaves the
 * handle keeps tracking and always ends on release.
 *
 * Shared by the map and region-map workspaces: both put a wide subject on the
 * left and a list on the right, and both are worth widening when the list is
 * what you are reading.
 */
export function InspectorHandle({
  width,
  onResize
}: {
  readonly width: number
  readonly onResize: (width: number) => void
}): React.JSX.Element {
  const origin = useRef<{ x: number; width: number } | null>(null)

  return (
    <div
      className="map-inspector-handle"
      onPointerDown={(event) => {
        origin.current = { x: event.clientX, width }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!origin.current) return
        // The panel is on the right, so dragging left widens it.
        const next = origin.current.width - (event.clientX - origin.current.x)
        onResize(Math.min(INSPECTOR_MAX, Math.max(INSPECTOR_MIN, next)))
      }}
      onPointerUp={(event) => {
        origin.current = null
        event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      role="separator"
    />
  )
}
