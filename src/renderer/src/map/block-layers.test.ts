import { describe, expect, it } from 'vitest'
import type { TilemapEntry } from '@gen3/rom-maps'
import { copyBlockLayer, pasteBlockLayer } from './block-layers'

function entry(tileId: number): TilemapEntry {
  return {
    raw: tileId,
    tileId,
    palette: tileId % 16,
    flipHorizontal: tileId % 2 === 0,
    flipVertical: tileId % 3 === 0
  }
}

describe('block layer clipboard', () => {
  it('copies all four tile references, palettes, and flips from one layer', () => {
    const source = Array.from({ length: 8 }, (_, index) => entry(index + 10))
    const copied = copyBlockLayer(source, 'top', 0x321)

    expect(copied.sourceMetatileId).toBe(0x321)
    expect(copied.entries).toEqual(source.slice(4, 8))
    expect(copied.entries[0]).not.toBe(source[4])
  })

  it('pastes a bottom layer without disturbing the destination top layer', () => {
    const source = Array.from({ length: 8 }, (_, index) => entry(index + 20))
    const destination = Array.from({ length: 8 }, (_, index) => entry(index + 100))
    const result = pasteBlockLayer(destination, 'bottom', copyBlockLayer(source, 'bottom', 7))

    expect(result.slice(0, 4)).toEqual(source.slice(0, 4))
    expect(result.slice(4, 8)).toEqual(destination.slice(4, 8))
  })

  it('pastes a top layer without disturbing the destination bottom layer', () => {
    const source = Array.from({ length: 8 }, (_, index) => entry(index + 30))
    const destination = Array.from({ length: 8 }, (_, index) => entry(index + 200))
    const result = pasteBlockLayer(destination, 'top', copyBlockLayer(source, 'top', 9))

    expect(result.slice(0, 4)).toEqual(destination.slice(0, 4))
    expect(result.slice(4, 8)).toEqual(source.slice(4, 8))
  })
})
