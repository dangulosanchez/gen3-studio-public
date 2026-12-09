import { describe, expect, it } from 'vitest'
import { encodeBgr555 } from './color'
import { importTiledGraphics, ImportError, type ImportOptions } from './import'
import { decodeTiled4bppRgba } from './tiles'

/**
 * Turning an image into tiles.
 *
 * The properties that matter are the ones a user would never catch by eye: that
 * deduplication really is lossless once flips are accounted for, that no tile
 * ends up drawing from two palette banks, and that a loss of fidelity is
 * reported rather than absorbed.
 */

const BASE: ImportOptions = {
  width: 8,
  height: 8,
  maxBanks: 6,
  maxTiles: 512,
  reserveTransparent: true
}

/** An RGBA buffer from a function of tile-grid position. */
function image(
  tilesWide: number,
  tilesTall: number,
  colorAt: (x: number, y: number) => [number, number, number, number]
): Uint8Array {
  const width = tilesWide * 8
  const height = tilesTall * 8
  const rgba = new Uint8Array(width * height * 4)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [red, green, blue, alpha] = colorAt(x, y)
      const at = (y * width + x) * 4
      rgba[at] = red
      rgba[at + 1] = green
      rgba[at + 2] = blue
      rgba[at + 3] = alpha
    }
  }

  return rgba
}

const RED: [number, number, number, number] = [255, 0, 0, 255]
const GREEN: [number, number, number, number] = [0, 255, 0, 255]
const BLUE: [number, number, number, number] = [0, 0, 255, 255]
const CLEAR: [number, number, number, number] = [0, 0, 0, 0]

describe('validating the image', () => {
  it('refuses dimensions that are not whole tiles', () => {
    expect(() =>
      importTiledGraphics(new Uint8Array(9 * 8 * 4), { ...BASE, width: 9, height: 8 })
    ).toThrow(ImportError)
  })

  it('refuses pixel data smaller than the dimensions claim', () => {
    expect(() => importTiledGraphics(new Uint8Array(16), BASE)).toThrow(ImportError)
  })

  it('refuses an import with no palette bank to put anything in', () => {
    expect(() =>
      importTiledGraphics(
        image(1, 1, () => RED),
        { ...BASE, maxBanks: 0 }
      )
    ).toThrow(ImportError)
  })
})

describe('quantizing', () => {
  it('reports how many colours survived the narrowing to fifteen bits', () => {
    // Two 8-bit reds that collapse onto one 5-bit red.
    const result = importTiledGraphics(
      image(1, 1, (x) => (x < 4 ? [255, 0, 0, 255] : [252, 0, 0, 255])),
      BASE
    )

    expect(result.report.quantize.colorsBefore).toBe(2)
    expect(result.report.quantize.colorsAfter).toBe(1)
  })

  it('reports the worst channel shift so a lossy import is visible', () => {
    const result = importTiledGraphics(
      image(1, 1, () => [4, 0, 0, 255]),
      BASE
    )

    // 4 quantizes to 0, so the channel moved by 4.
    expect(result.report.quantize.worstShift).toBe(4)
  })

  it('treats a transparent pixel as index 0 rather than as a colour', () => {
    const result = importTiledGraphics(
      image(1, 1, (x) => (x < 4 ? RED : CLEAR)),
      BASE
    )

    expect(result.report.quantize.colorsAfter).toBe(1)
    expect(result.palettes[0]).toBe(0)
  })
})

describe('fitting palettes', () => {
  it('puts an image that fits one bank into one bank', () => {
    const result = importTiledGraphics(
      image(2, 2, (x, y) => ((x + y) % 2 === 0 ? RED : GREEN)),
      BASE
    )

    expect(result.report.fit.banksUsed).toBe(1)
    expect(result.entries.every((entry) => entry.palette === 0)).toBe(true)
  })

  it('never lets a tile draw from more than one bank', () => {
    // The format's hard constraint. Each tile gets exactly one palette, and
    // every colour it uses must live in that palette.
    const result = importTiledGraphics(
      image(4, 4, (x, y) => {
        const tile = Math.floor(y / 8) * 4 + Math.floor(x / 8)
        return [(tile * 17) & 0xff, (tile * 53) & 0xff, (tile * 91) & 0xff, 255]
      }),
      { ...BASE, width: 32, height: 32 }
    )

    for (const entry of result.entries) {
      expect(entry.palette).toBeLessThan(result.report.fit.banksUsed)
    }
  })

  it('merges a colour set that is a subset of another for free', () => {
    // One tile uses red and green, another only red: they can share a bank
    // without either losing anything.
    const result = importTiledGraphics(
      image(2, 1, (x) => (x < 8 ? (x < 4 ? RED : GREEN) : RED)),
      { ...BASE, width: 16, height: 8 }
    )

    expect(result.report.fit.banksUsed).toBe(1)
    expect(result.problems).toEqual([])
  })

  it('reduces to the bank budget when there are more colour sets than banks', () => {
    const result = importTiledGraphics(
      image(4, 1, (x) => [((x >> 3) + 1) * 40, 0, 0, 255]),
      { ...BASE, width: 32, height: 8, maxBanks: 2 }
    )

    expect(result.report.fit.banksUsed).toBeLessThanOrEqual(2)
    expect(result.report.fit.merges).toBeGreaterThan(0)
  })

  it('reserves index 0 when transparency is needed, costing one colour', () => {
    const opaque = importTiledGraphics(
      image(1, 1, () => RED),
      {
        ...BASE,
        reserveTransparent: false
      }
    )
    const overlay = importTiledGraphics(
      image(1, 1, () => RED),
      BASE
    )

    // With transparency reserved the first real colour lands at index 1.
    expect(opaque.palettes[0]).toBe(encodeBgr555(255, 0, 0))
    expect(overlay.palettes[0]).toBe(0)
    expect(overlay.palettes[1]).toBe(encodeBgr555(255, 0, 0))
  })

  it('says which tiles lost colour rather than absorbing the loss', () => {
    // Seventeen distinct colours in one tile cannot fit fifteen slots.
    const result = importTiledGraphics(
      image(1, 1, (x, y) => [((y * 8 + x) * 8) & 0xff, 0, 0, 255]),
      BASE
    )

    expect(result.report.fit.tilesLosingColour).toBeGreaterThan(0)
    expect(result.problems.join(' ')).toContain('fidelity')
  })

  it('orders each bank by luminance, so shapes in different hues share tiles', () => {
    // Two tiles: the same pattern in reds and in blues. Ordered consistently,
    // both index identically and collapse to one stored tile.
    const result = importTiledGraphics(
      image(2, 1, (x, y) => {
        const dark = (x % 8) + y < 8
        if (x < 8) return dark ? [80, 0, 0, 255] : [240, 0, 0, 255]
        return dark ? [0, 0, 80, 255] : [0, 0, 240, 255]
      }),
      { ...BASE, width: 16, height: 8, maxBanks: 2 }
    )

    expect(result.report.dedup.unique).toBe(1)
    expect(result.entries[0].palette).not.toBe(result.entries[1].palette)
  })
})

describe('deduplicating', () => {
  it('collapses identical tiles', () => {
    const result = importTiledGraphics(
      image(3, 1, () => RED),
      {
        ...BASE,
        width: 24,
        height: 8
      }
    )

    expect(result.report.dedup.unique).toBe(1)
    expect(result.report.dedup.ratio).toBeCloseTo(2 / 3)
    expect(result.entries.map((entry) => entry.tileId)).toEqual([0, 0, 0])
  })

  it('reuses a tile through a horizontal flip', () => {
    // Left tile: red then green. Right tile: green then red — the same tile
    // mirrored, which costs no extra slot.
    const result = importTiledGraphics(
      image(2, 1, (x) => {
        const withinTile = x % 8
        return x < 8 ? (withinTile < 4 ? RED : GREEN) : withinTile < 4 ? GREEN : RED
      }),
      { ...BASE, width: 16, height: 8 }
    )

    expect(result.report.dedup.unique).toBe(1)
    expect(result.report.dedup.flipped).toBe(1)
    expect(result.entries[0].tileId).toBe(result.entries[1].tileId)
  })

  it('reuses a tile through a vertical flip', () => {
    const result = importTiledGraphics(
      image(1, 2, (_, y) => {
        const withinTile = y % 8
        return y < 8 ? (withinTile < 4 ? RED : GREEN) : withinTile < 4 ? GREEN : RED
      }),
      { ...BASE, width: 8, height: 16 }
    )

    expect(result.report.dedup.unique).toBe(1)
    expect(result.entries[1].flipVertical || result.entries[0].flipVertical).toBe(true)
  })

  it('reproduces every source tile exactly from its entry', () => {
    // The property that makes deduplication safe: applying an entry's flips to
    // the stored tile must give back the pixels that went in.
    const source = image(3, 3, (x, y) => {
      if ((x + y) % 5 === 0) return RED
      if ((x * y) % 7 === 0) return GREEN
      return BLUE
    })
    const result = importTiledGraphics(source, { ...BASE, width: 24, height: 24 })

    for (let tile = 0; tile < result.entries.length; tile += 1) {
      const entry = result.entries[tile]
      const stored = result.tiles.subarray(entry.tileId * 32, entry.tileId * 32 + 32)
      const palette = paletteBytes(result.palettes, entry.palette)
      const decoded = decodeTiled4bppRgba(stored, palette, 8, 8)

      const originX = (tile % 3) * 8
      const originY = Math.floor(tile / 3) * 8

      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          // Undo the entry's flips to find which stored pixel this is.
          const sourceX = entry.flipHorizontal ? 7 - x : x
          const sourceY = entry.flipVertical ? 7 - y : y
          const at = (sourceY * 8 + sourceX) * 4
          const want = (originY + y) * 24 + originX + x

          expect(
            [decoded[at], decoded[at + 1], decoded[at + 2]],
            `tile ${tile} at ${x},${y}`
          ).toEqual([source[want * 4], source[want * 4 + 1], source[want * 4 + 2]])
        }
      }
    }
  })

  it('reports being over the tile budget instead of truncating', () => {
    const result = importTiledGraphics(
      image(4, 4, (x, y) => [(x * 8) & 0xff, (y * 8) & 0xff, 0, 255]),
      { ...BASE, width: 32, height: 32, maxTiles: 4 }
    )

    expect(result.report.dedup.unique).toBeGreaterThan(4)
    expect(result.problems.join(' ')).toContain('more than the 4 available')
    // Nothing was dropped — the caller decides what to do about it.
    expect(result.entries).toHaveLength(16)
  })
})

describe('the report', () => {
  it('counts the tiles the image was cut into', () => {
    const result = importTiledGraphics(
      image(5, 3, () => RED),
      {
        ...BASE,
        width: 40,
        height: 24
      }
    )

    expect(result.report.slice).toEqual({ tilesWide: 5, tilesTall: 3, tiles: 15 })
  })

  it('emits one entry per tile position, row-major', () => {
    const result = importTiledGraphics(
      image(3, 2, () => RED),
      {
        ...BASE,
        width: 24,
        height: 16
      }
    )

    expect(result.entries).toHaveLength(6)
  })

  it('has no problems for an image that fits comfortably', () => {
    const result = importTiledGraphics(
      image(2, 2, (x, y) => ((x + y) % 2 === 0 ? RED : GREEN)),
      { ...BASE, width: 16, height: 16 }
    )

    expect(result.problems).toEqual([])
  })
})

/** One bank as the little-endian bytes the tile decoder expects. */
function paletteBytes(palettes: Uint16Array, bank: number): Uint8Array {
  const bytes = new Uint8Array(32)
  for (let index = 0; index < 16; index += 1) {
    const color = palettes[bank * 16 + index]
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = (color >> 8) & 0xff
  }
  return bytes
}
