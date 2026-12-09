/**
 * Moved to `@gen3/gba-graphics`.
 *
 * Tile decoding is shared with the map renderer. Note that `renderTiled4bppPng`
 * pulls in PNG encoding, which depends on Node; renderer-side code should use
 * `decodeTiled4bppRgba` from `@gen3/gba-graphics` instead.
 */
export { renderTiled4bppPng } from '@gen3/gba-graphics'
