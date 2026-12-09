import { afterEach, expect, it, vi } from 'vitest'
import { createHoverDwell } from './hover-dwell'
afterEach(() => vi.useRealTimers())
it('requires 1.5 seconds of stillness, allowing small hand jitter', () => {
  vi.useFakeTimers()
  const open = vi.fn(),
    dwell = createHoverDwell(open)
  dwell.move('a', 10, 10)
  vi.advanceTimersByTime(1000)
  dwell.move('a', 12, 11)
  vi.advanceTimersByTime(499)
  expect(open).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(open).toHaveBeenCalledExactlyOnceWith('a', 10, 10)
})
it('restarts after movement or changing notes, and cancels on exit/drag/disposal', () => {
  vi.useFakeTimers()
  const open = vi.fn(),
    dwell = createHoverDwell(open)
  dwell.move('a', 10, 10)
  vi.advanceTimersByTime(1400)
  dwell.move('a', 20, 10)
  vi.advanceTimersByTime(1400)
  expect(open).not.toHaveBeenCalled()
  dwell.move('b', 20, 10)
  vi.advanceTimersByTime(1400)
  expect(open).not.toHaveBeenCalled()
  dwell.cancel()
  vi.advanceTimersByTime(2000)
  expect(open).not.toHaveBeenCalled()
})
