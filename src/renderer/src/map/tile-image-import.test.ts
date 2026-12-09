import { describe, expect, it } from 'vitest'
import { encodeBgr555 } from '@gen3/gba-graphics/color'
import { fitImageTileToPalette, flipTile, floodFillTile } from './tile-image-import'

describe('fitImageTileToPalette', () => {
  it('keeps transparency at zero and exact opaque colours out of zero', () => {
    const rgba = new Uint8Array(8 * 8 * 4)
    rgba.set([255, 0, 0, 255], 4)
    const palette = new Array<number>(16).fill(0)
    palette[3] = encodeBgr555(255, 0, 0)

    const result = fitImageTileToPalette(rgba, 8, 8, 0, 0, palette)

    expect(result.pixels[0]).toBe(0)
    expect(result.pixels[1]).toBe(3)
    expect(result.transparentPixels).toBe(63)
    expect(result.exactOpaquePixels).toBe(1)
  })

  it('selects an 8x8 cell from a larger image', () => {
    const rgba = new Uint8Array(16 * 8 * 4)
    for (let pixel = 8; pixel < 16; pixel += 1) rgba.set([0, 255, 0, 255], pixel * 4)
    const palette = new Array<number>(16).fill(0)
    palette[5] = encodeBgr555(0, 255, 0)

    const result = fitImageTileToPalette(rgba, 16, 8, 1, 0, palette)

    expect(result.pixels.slice(0, 8)).toEqual(new Array(8).fill(5))
  })
})

describe('tile drawing tools', () => {
  it('flood fills only the connected region', () => {
    const pixels = new Array<number>(64).fill(1)
    pixels[1] = 2
    pixels[8] = 2
    pixels[63] = 2
    const filled = floodFillTile(pixels, 0, 3)
    expect(filled[0]).toBe(3)
    expect(filled[1]).toBe(2)
    expect(filled[63]).toBe(2)
  })

  it('flips horizontally without changing rows', () => {
    const pixels = Array.from({ length: 64 }, (_, index) => index)
    expect(flipTile(pixels, 'horizontal').slice(0, 8)).toEqual([7, 6, 5, 4, 3, 2, 1, 0])
    expect(flipTile(pixels, 'vertical').slice(0, 8)).toEqual(pixels.slice(56, 64))
  })
})
