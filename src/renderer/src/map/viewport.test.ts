import { describe, expect, it } from 'vitest'
import {
  fitZoom,
  MIN_ZOOM,
  nearestStep,
  stepZoom,
  ZOOM_STEPS,
  zoomAnchoredScroll
} from './viewport'

/**
 * The viewport arithmetic.
 *
 * Pure, and worth testing on its own for the same reason the grid tools are: an
 * off-by-one in the ladder or a sign error in the anchor is invisible in review
 * and immediately maddening in use.
 */

describe('stepZoom', () => {
  it('moves one rung at a time', () => {
    expect(stepZoom(1, 1)).toBe(1.5)
    expect(stepZoom(1, -1)).toBe(0.75)
  })

  it('stops at the ends rather than running off them', () => {
    expect(stepZoom(ZOOM_STEPS[0], -1)).toBe(ZOOM_STEPS[0])
    expect(stepZoom(ZOOM_STEPS[ZOOM_STEPS.length - 1], 1)).toBe(ZOOM_STEPS[ZOOM_STEPS.length - 1])
  })

  it('snaps a value between rungs before stepping', () => {
    // A zoom of 1.9 came from somewhere that did not use the ladder. Stepping
    // out of it must land on a rung, not on 2.9.
    expect(stepZoom(1.9, 1)).toBe(3)
    expect(stepZoom(1.9, -1)).toBe(1.5)
  })

  it('always lands on the ladder', () => {
    for (const start of [0.1, 0.3, 1.2, 3.7, 99]) {
      expect(ZOOM_STEPS).toContain(stepZoom(start, 1))
      expect(ZOOM_STEPS).toContain(stepZoom(start, -1))
    }
  })
})

describe('nearestStep', () => {
  it('picks the closer of two neighbours', () => {
    expect(nearestStep(1.6)).toBe(1.5)
    expect(nearestStep(1.9)).toBe(2)
  })

  it('clamps beyond either end', () => {
    expect(nearestStep(0.01)).toBe(ZOOM_STEPS[0])
    expect(nearestStep(1000)).toBe(ZOOM_STEPS[ZOOM_STEPS.length - 1])
  })
})

describe('fitZoom', () => {
  it('picks the largest rung that fits both axes', () => {
    // 320x320 of content in 700x700: 2x is 640 and fits, 3x is 960 and does not.
    expect(fitZoom(320, 320, 700, 700)).toBe(2)
  })

  it('is limited by the tighter axis', () => {
    // Wide enough for 8x and more; 140px of height allows 1x (100) but not the
    // next rung up (150).
    expect(fitZoom(100, 100, 10000, 140)).toBe(1)
  })

  it('goes below 1x for a map larger than the window', () => {
    // A 60x60 map is 960 native pixels; nothing at or above 1x shows it whole.
    expect(fitZoom(960, 960, 800, 600)).toBeLessThan(1)
  })

  it('falls back to the smallest rung rather than refusing', () => {
    expect(fitZoom(100000, 100000, 100, 100)).toBe(MIN_ZOOM)
  })

  it('is 1x for a viewport that has not been measured yet', () => {
    // Mounting before layout gives zeroes, and fitting to nothing must not
    // produce Infinity or 0.
    expect(fitZoom(320, 320, 0, 0)).toBe(1)
    expect(fitZoom(0, 0, 700, 700)).toBe(1)
  })
})

describe('zoomAnchoredScroll', () => {
  it('keeps the content point under the pointer where it was', () => {
    // The pointer is 100px into the view, scrolled 200px in: content point 300
    // at 1x. At 2x that point sits at 600, so the view must start at 500 for it
    // to still be 100px from the left edge.
    const next = zoomAnchoredScroll({ left: 200, top: 0 }, { x: 100, y: 0 }, 1, 2)

    expect(next.left).toBe(500)
  })

  it('is a no-op when the zoom did not change', () => {
    expect(zoomAnchoredScroll({ left: 40, top: 90 }, { x: 10, y: 10 }, 2, 2)).toEqual({
      left: 40,
      top: 90
    })
  })

  it('never scrolls to a negative offset', () => {
    // Zooming out at the top-left would otherwise ask the scroller for a
    // position it cannot hold, and browsers clamp it silently to 0 — which
    // shifts the anchor without saying so.
    const next = zoomAnchoredScroll({ left: 0, top: 0 }, { x: 20, y: 20 }, 4, 1)

    expect(next.left).toBeGreaterThanOrEqual(0)
    expect(next.top).toBeGreaterThanOrEqual(0)
  })

  it('round-trips a zoom in and back out', () => {
    const start = { left: 300, top: 150 }
    const pointer = { x: 80, y: 60 }

    const zoomed = zoomAnchoredScroll(start, pointer, 1, 2)
    const back = zoomAnchoredScroll(zoomed, pointer, 2, 1)

    expect(back).toEqual(start)
  })
})
