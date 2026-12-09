/**
 * How closely the map is being looked at.
 *
 * Zoom is a step on a ladder rather than a free number. Metatiles are pixel art
 * scaled by CSS, so 1x, 2x, and 4x are exact and anything between them resamples
 * — 1.5x is legible and 1.37x is mush. The ladder keeps the useful fractions and
 * throws away the rest, which is also what makes "one notch out" mean the same
 * thing everywhere instead of depending on where you started.
 *
 * Below 1x is on the ladder because Hoenn's largest maps are wider than any
 * window: without it, "fit the whole map on screen" would have no answer for the
 * maps that most need one.
 */
export const ZOOM_STEPS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8]

export const MIN_ZOOM = ZOOM_STEPS[0]
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1]

/** The rung nearest a zoom, for a value that arrived from somewhere else. */
export function nearestStep(zoom: number): number {
  let best = ZOOM_STEPS[0]
  for (const step of ZOOM_STEPS) {
    if (Math.abs(step - zoom) < Math.abs(best - zoom)) best = step
  }
  return best
}

/**
 * One notch in or out.
 *
 * Snapping to the nearest rung first means a zoom that came from `fitZoom` — or
 * from a slider, or from an older session — still steps predictably rather than
 * landing between rungs and staying there.
 */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const from = ZOOM_STEPS.indexOf(nearestStep(zoom))
  const to = Math.min(ZOOM_STEPS.length - 1, Math.max(0, from + direction))
  return ZOOM_STEPS[to]
}

/**
 * The largest rung that shows all of something in the space available.
 *
 * Falls back to the smallest rung when nothing fits, because a map too large for
 * any zoom should still be shown as small as possible rather than refusing.
 */
export function fitZoom(
  contentWidth: number,
  contentHeight: number,
  viewWidth: number,
  viewHeight: number
): number {
  if (contentWidth <= 0 || contentHeight <= 0 || viewWidth <= 0 || viewHeight <= 0) return 1

  let best: number | null = null
  for (const step of ZOOM_STEPS) {
    if (contentWidth * step <= viewWidth && contentHeight * step <= viewHeight) best = step
  }
  return best ?? MIN_ZOOM
}

/**
 * Where to scroll so the point under the cursor stays under the cursor.
 *
 * Zooming about the top-left corner is the difference between a usable editor
 * and one where every zoom is followed by hunting for what you were looking at.
 * The content point beneath the pointer is `(scroll + pointer) / zoom`; holding
 * it fixed across a zoom change gives the new scroll directly.
 */
export function zoomAnchoredScroll(
  scroll: { readonly left: number; readonly top: number },
  pointer: { readonly x: number; readonly y: number },
  fromZoom: number,
  toZoom: number
): { left: number; top: number } {
  const ratio = toZoom / fromZoom
  return {
    left: Math.max(0, (scroll.left + pointer.x) * ratio - pointer.x),
    top: Math.max(0, (scroll.top + pointer.y) * ratio - pointer.y)
  }
}
