import { describe, expect, it } from 'vitest'
import { importOverworldSheet, POSE_HEIGHT, POSE_WIDTH } from './sheet-import'

/** Five-bit colour -> the eight-bit RGB gbagfx writes into a PNG. */
const rgb8 = (colour: number): [number, number, number] => [
  (((colour & 31) * 255) / 31) | 0,
  ((((colour >> 5) & 31) * 255) / 31) | 0,
  ((((colour >> 10) & 31) * 255) / 31) | 0
]

const PALETTE = [0x7c1f, 0x0000, 0x7fff, 0x001f, 0x03e0, 0x7c00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]

/** A sheet whose pose `p` has pixel (x, y) = palette index `pick(p, x, y)`. */
function sheet(
  layout: 'strip' | 'grid',
  pick: (pose: number, x: number, y: number) => number,
  palette = PALETTE,
  alphaBackground = false
): { width: number; height: number; rgba: Uint8Array } {
  const width = layout === 'strip' ? POSE_WIDTH * 9 : POSE_WIDTH * 3
  const height = layout === 'strip' ? POSE_HEIGHT : POSE_HEIGHT * 3
  const rgba = new Uint8Array(width * height * 4)
  for (let pose = 0; pose < 9; pose += 1) {
    const ox = layout === 'strip' ? pose * POSE_WIDTH : (pose % 3) * POSE_WIDTH
    const oy = layout === 'strip' ? 0 : Math.floor(pose / 3) * POSE_HEIGHT
    for (let y = 0; y < POSE_HEIGHT; y += 1) {
      for (let x = 0; x < POSE_WIDTH; x += 1) {
        const index = pick(pose, x, y)
        const offset = ((oy + y) * width + ox + x) * 4
        const [r, g, b] = rgb8(palette[index] ?? 0)
        rgba.set([r, g, b, index === 0 && alphaBackground ? 0 : 255], offset)
      }
    }
  }
  return { width, height, rgba }
}

// A little figure that differs per pose, so a pose read from the wrong place
// shows up as the wrong numbers.
const figure = (pose: number, x: number, y: number): number =>
  x >= 4 && x < 12 && y >= 8 && y < 31 ? 1 + ((pose + x + y) % 5) : 0

const expected = (pose: number): number[] =>
  Array.from({ length: POSE_WIDTH * POSE_HEIGHT }, (_, i) =>
    figure(pose, i % POSE_WIDTH, Math.floor(i / POSE_WIDTH))
  )

describe('importOverworldSheet', () => {
  it('reads the decomp strip onto the palette it already shares', () => {
    const result = importOverworldSheet(sheet('strip', figure), PALETTE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.layout).toBe('strip')
    expect(result.recoloured).toBe(false)
    expect(result.palette).toEqual(PALETTE)
    result.frames.forEach((frame, pose) => expect(frame).toEqual(expected(pose)))
  })

  it('reads the Export PNG grid in the same pose order', () => {
    const result = importOverworldSheet(sheet('grid', figure, PALETTE, true), PALETTE)
    expect(result.ok && result.layout).toBe('grid')
    if (!result.ok) return
    result.frames.forEach((frame, pose) => expect(frame).toEqual(expected(pose)))
  })

  it('brings its own colours when the picture does not fit the palette', () => {
    const own = [0x7c1f, 0x1111, 0x2222, 0x3333, 0x4444, 0x5555, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    const result = importOverworldSheet(sheet('strip', figure, own), PALETTE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.recoloured).toBe(true)
    // Whatever order the colours land in, every pixel must still show the
    // colour it was drawn in.
    result.frames.forEach((frame, pose) =>
      frame.forEach((index, i) =>
        expect(index === 0 ? 0 : result.palette[index]).toBe(
          index === 0 ? 0 : own[expected(pose)[i] ?? 0]
        )
      )
    )
  })

  it('refuses a picture of the wrong size or with too many colours', () => {
    expect(
      importOverworldSheet({ width: 32, height: 32, rgba: new Uint8Array(32 * 32 * 4) }, PALETTE)
    ).toMatchObject({ ok: false, reason: expect.stringContaining('32×32') })

    const many = sheet('strip', () => 0)
    for (let i = 0; i < 20; i += 1) many.rgba.set([i * 8, 0, 128, 255], (40 + i) * 4)
    expect(importOverworldSheet(many, PALETTE)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('20 colours')
    })
  })
})
