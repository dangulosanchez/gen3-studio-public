import { describe, expect, it } from 'vitest'
import { composeCreatorFrames, createCreatorDocument } from './creator-model'
import { analyzePaletteIndexUsage } from './palette-usage'

describe('palette index usage', () => {
  it('separates owned writes from the component visible in the final frames', () => {
    const frames = Array.from({ length: 9 }, () => new Array<number>(16 * 32).fill(0))
    frames[0]![10] = 5
    const base = createCreatorDocument(7, frames)
    const document = {
      ...base,
      components: [
        ...base.components,
        {
          id: 'coat',
          label: 'Coat',
          slot: 'accessory',
          layer: 99,
          visible: true,
          provenance: { kind: 'custom' as const },
          layers: Array.from({ length: 9 }, (_, frame) => {
            const layer = new Array<number>(16 * 32).fill(-1)
            if (frame === 0) layer[10] = 6
            return layer
          })
        }
      ]
    }
    const composed = composeCreatorFrames(document)

    const red = analyzePaletteIndexUsage(document, composed, 5)
    expect(red.total).toBe(0)
    expect(red.contributors.find((part) => part.id === 'zone.upper')).toMatchObject({
      ownedCount: 1,
      visibleCount: 0
    })

    const coat = analyzePaletteIndexUsage(document, composed, 6)
    expect(coat.total).toBe(1)
    expect(coat.poses[0]?.count).toBe(1)
    expect(coat.contributors.find((part) => part.id === 'coat')).toMatchObject({
      ownedCount: 1,
      visibleCount: 1
    })
  })

  it('rejects values that cannot exist in 4bpp art', () => {
    const frames = Array.from({ length: 9 }, () => new Array<number>(16 * 32).fill(0))
    expect(() => analyzePaletteIndexUsage(createCreatorDocument(1, frames), frames, 16)).toThrow(
      'outside 0..15'
    )
  })
})
