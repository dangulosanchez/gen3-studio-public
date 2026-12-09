import { expect, it } from 'vitest'
import { followedScroll } from './player-follow'
it('pages only when the playhead leaves the reading area, including loop wrap', () => {
  expect(followedScroll('page', 300, 0, 1000)).toBe(0)
  expect(followedScroll('page', 900, 0, 1000)).toBe(750)
  expect(followedScroll('page', 10, 750, 1000)).toBe(0)
})
it('continuous following anchors the playhead without negative scrolling', () => {
  expect(followedScroll('continuous', 900, 0, 1000)).toBe(600)
  expect(followedScroll('continuous', 10, 600, 1000)).toBe(0)
  expect(followedScroll('continuous', 10, 50, 0)).toBe(50)
})
