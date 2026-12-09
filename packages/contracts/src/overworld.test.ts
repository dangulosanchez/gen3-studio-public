import { describe, expect, it } from 'vitest'
import { overworldSpriteEditRequestSchema } from './index'

function validRequest(): unknown {
  return {
    sessionId: '123e4567-e89b-42d3-a456-426614174000',
    graphicsId: 7,
    paletteTag: 0x1103,
    frames: Array.from({ length: 9 }, () => new Array(16 * 32).fill(0)),
    paletteColors: new Array(16).fill(0),
    acceptSharedGraphics: false,
    acceptSharedPalette: false
  }
}

describe('overworld sprite edit contract', () => {
  it('accepts nine indexed poses and one BGR555 palette', () => {
    expect(overworldSpriteEditRequestSchema.parse(validRequest())).toMatchObject({
      graphicsId: 7,
      paletteTag: 0x1103
    })
  })

  it('rejects an incomplete pose bundle', () => {
    const request = validRequest() as { frames: number[][] }
    request.frames.pop()

    expect(() => overworldSpriteEditRequestSchema.parse(request)).toThrow()
  })

  it('rejects a pose whose 16x32 canvas is incomplete', () => {
    const request = validRequest() as { frames: number[][] }
    request.frames[2]!.pop()

    expect(() => overworldSpriteEditRequestSchema.parse(request)).toThrow()
  })

  it('rejects pixel indices that cannot fit in 4bpp', () => {
    const request = validRequest() as { frames: number[][] }
    request.frames[0]![0] = 16

    expect(() => overworldSpriteEditRequestSchema.parse(request)).toThrow()
  })

  it('rejects colours with the unused high bit set', () => {
    const request = validRequest() as { paletteColors: number[] }
    request.paletteColors[1] = 0x8000

    expect(() => overworldSpriteEditRequestSchema.parse(request)).toThrow()
  })
})
