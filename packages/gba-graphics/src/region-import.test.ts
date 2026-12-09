import { describe, expect, it } from 'vitest'
import { encodeBgr555 } from './color'
import {
  composeSheetTilemap,
  importRegionGraphics,
  importSheetGraphics,
  plausibleTilemapWidths,
  RegionImportError
} from './region-import'
import { BYTES_PER_8BPP_TILE, TILE_SIZE } from './tiles'

/** An RGBA buffer from a per-pixel colour function. */
function image(
  width: number,
  height: number,
  color: (x: number, y: number) => [number, number, number, number]
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [red, green, blue, alpha] = color(x, y)
      const at = (y * width + x) * 4
      rgba[at] = red
      rgba[at + 1] = green
      rgba[at + 2] = blue
      rgba[at + 3] = alpha
    }
  }
  return rgba
}

/** The colour the import would actually draw at one source pixel. */
function drawnAt(result: ReturnType<typeof importRegionGraphics>, x: number, y: number): number {
  const tile =
    result.tilemap[Math.floor(y / TILE_SIZE) * result.tilemapWidth + Math.floor(x / TILE_SIZE)]
  const within = (y % TILE_SIZE) * TILE_SIZE + (x % TILE_SIZE)
  return result.palette[result.tiles[tile * BYTES_PER_8BPP_TILE + within]]
}

describe('importRegionGraphics', () => {
  it('reproduces every source pixel exactly when the image fits', () => {
    // The property the whole pipeline exists to guarantee: within budget, the
    // only difference between source and result is BGR555 quantization. If this
    // fails, nothing downstream can be trusted no matter how good the report is.
    const width = 32
    const height = 24
    const source = (x: number, y: number): [number, number, number, number] => [
      (x % 4) * 64,
      (y % 3) * 64,
      ((x + y) % 2) * 128,
      255
    ]
    const rgba = image(width, height, source)

    const result = importRegionGraphics(rgba, {
      width,
      height,
      maxColors: 32,
      maxTiles: 256
    })

    expect(result.merges).toEqual([])
    expect(result.problems).toEqual([])

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const [red, green, blue] = source(x, y)
        expect(drawnAt(result, x, y)).toBe(encodeBgr555(red, green, blue))
      }
    }
  })

  it('collapses identical tiles and reports the ratio', () => {
    // Four tiles wide, two tall, every tile the same solid colour.
    const rgba = image(32, 16, () => [255, 0, 0, 255])
    const result = importRegionGraphics(rgba, {
      width: 32,
      height: 16,
      maxColors: 32,
      maxTiles: 233
    })

    expect(result.tileCount).toBe(1)
    expect(result.report.slice.tiles).toBe(8)
    expect(result.report.dedup.ratio).toBeCloseTo(1 - 1 / 8)
    expect([...result.tilemap]).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
  })

  it('spends a second slot on a mirrored tile, because entries have no flip bits', () => {
    // Left tile is a vertical bar on its left edge; right tile is its mirror.
    // The 4bpp pipeline would share one slot here. This format cannot, and a
    // future "optimization" that assumes otherwise would emit unreadable maps.
    const rgba = image(16, 8, (x) => {
      const withinTile = x % TILE_SIZE
      const solid = x < TILE_SIZE ? withinTile === 0 : withinTile === TILE_SIZE - 1
      return solid ? [255, 255, 255, 255] : [0, 0, 0, 255]
    })

    const result = importRegionGraphics(rgba, {
      width: 16,
      height: 8,
      maxColors: 32,
      maxTiles: 233
    })

    expect(result.tileCount).toBe(2)
    expect([...result.tilemap]).toEqual([0, 1])
  })

  it('folds the rarest colours first and names every one it cost', () => {
    // Three colours across three tiles; a budget of two forces one fold, and
    // the one that goes must be the least used.
    const rgba = image(24, 8, (x) => {
      if (x < 8) return [255, 0, 0, 255] // 64 pixels
      if (x < 16) return [250, 0, 0, 255] // 64 pixels, near-identical to the first
      return x === 16 ? [0, 0, 255, 255] : [255, 0, 0, 255] // 8 blue pixels
    })

    const result = importRegionGraphics(rgba, { width: 24, height: 8, maxColors: 2, maxTiles: 233 })

    expect(result.report.palette.used).toBe(2)
    expect(result.merges).toHaveLength(1)
    expect(result.merges[0].pixels).toBe(8)
    expect(result.merges[0].from).toBe(encodeBgr555(0, 0, 255))
    expect(result.problems).toHaveLength(1)
    expect(result.problems[0]).toContain('8 pixel(s)')
  })

  it('reports the one-byte ceiling separately from the target budget', () => {
    // 264 distinct tiles from two colours: each tile spells its own index in
    // binary across its pixels. Distinctness comes from the pattern, not the
    // palette, so five-bit quantization cannot collapse them.
    const tiles = 264
    const width = TILE_SIZE * tiles
    const rgba = image(width, TILE_SIZE, (x, y) => {
      const tile = Math.floor(x / TILE_SIZE)
      const bit = (y % TILE_SIZE) * TILE_SIZE + (x % TILE_SIZE)
      const set = bit < 16 && (tile & (1 << bit)) !== 0
      return set ? [255, 255, 255, 255] : [0, 0, 0, 255]
    })

    const result = importRegionGraphics(rgba, {
      width,
      height: TILE_SIZE,
      maxColors: 32,
      maxTiles: 233
    })

    expect(result.tileCount).toBeGreaterThan(256)
    expect(result.problems.some((problem) => problem.includes('one byte'))).toBe(true)
  })

  it('draws alpha-transparent pixels as entry 0 and says how many', () => {
    const rgba = image(8, 8, (x) => (x < 4 ? [0, 0, 0, 0] : [255, 0, 0, 255]))
    const result = importRegionGraphics(rgba, { width: 8, height: 8, maxColors: 32, maxTiles: 233 })

    expect(result.report.quantize.transparentPixels).toBe(32)
    expect(result.tiles[0]).toBe(0)
    expect(drawnAt(result, 4, 0)).toBe(encodeBgr555(255, 0, 0))
  })

  it('recovers a sheet through its tilemap, losslessly, when composed first', () => {
    // The workflow that matters: art arriving as a sheet plus a raw byte-per-
    // cell tilemap. Composing and then re-deduplicating must land on exactly
    // the tiles the sheet supplied, or the round trip through a flat image
    // would be lossy and the pair would have to keep its own import path.
    const sheet = image(16, 8, (x, y) => {
      const tile = Math.floor(x / TILE_SIZE)
      return tile === 0 ? [255, 0, 0, 255] : [(y % TILE_SIZE) * 32, 0, 255, 255]
    })
    // Four cells naming two tiles, one of them twice.
    const composed = composeSheetTilemap({
      sheet,
      sheetWidth: 16,
      sheetHeight: 8,
      tilemap: Uint8Array.of(0, 1, 1, 0),
      widthTiles: 2
    })

    expect(composed.width).toBe(16)
    expect(composed.height).toBe(16)
    expect(composed.referencedTiles).toBe(2)

    const result = importRegionGraphics(composed.rgba, {
      width: composed.width,
      height: composed.height,
      maxColors: 32,
      maxTiles: 233
    })

    expect(result.tileCount).toBe(2)
    expect([...result.tilemap]).toEqual([0, 1, 1, 0])
    expect(result.merges).toEqual([])
  })

  it('refuses a tilemap that names a tile the sheet does not hold', () => {
    // The signal that two files do not belong together, which is the most
    // likely mistake when both are picked by hand.
    expect(() =>
      composeSheetTilemap({
        sheet: image(16, 8, () => [0, 0, 0, 255]),
        sheetWidth: 16,
        sheetHeight: 8,
        tilemap: Uint8Array.of(0, 9),
        widthTiles: 2
      })
    ).toThrow(/only 2/)
  })

  it('refuses a tilemap length that does not divide into rows', () => {
    expect(() =>
      composeSheetTilemap({
        sheet: image(16, 8, () => [0, 0, 0, 255]),
        sheetWidth: 16,
        sheetHeight: 8,
        tilemap: Uint8Array.of(0, 1, 0),
        widthTiles: 2
      })
    ).toThrow(RegionImportError)
  })

  it('offers the widths a raw tilemap could have, screen width first', () => {
    // 600 bytes is the shape the GBA screen implies, but it is also 20x30 and
    // 24x25; the width is genuinely ambiguous and guessing silently is worse
    // than offering the divisors.
    const widths = plausibleTilemapWidths(600)

    expect(widths[0]).toBe(30)
    expect(widths).toContain(20)
    expect(widths).toContain(24)
    expect(widths.every((width) => 600 % width === 0)).toBe(true)
  })

  it('refuses dimensions that are not whole tiles', () => {
    expect(() =>
      importRegionGraphics(
        image(12, 8, () => [0, 0, 0, 255]),
        {
          width: 12,
          height: 8,
          maxColors: 32,
          maxTiles: 233
        }
      )
    ).toThrow(RegionImportError)
  })
})

describe('importSheetGraphics', () => {
  /** A 16x8 sheet: two tiles, red then green, with one magenta-keyed pixel. */
  function sheetRgba(): Uint8Array {
    const rgba = new Uint8Array(16 * 8 * 4)
    for (let pixel = 0; pixel < 16 * 8; pixel += 1) {
      const x = pixel % 16
      const at = pixel * 4
      rgba[at] = x < 8 ? 255 : 0
      rgba[at + 1] = x < 8 ? 0 : 255
      rgba[at + 3] = 255
    }
    // Top-left pixel of tile 1 is the magenta key.
    rgba.set([163, 73, 164, 255], 8 * 4)
    return rgba
  }

  it('keeps sheet order: cell N becomes tile N, no deduplication', () => {
    const sheet = importSheetGraphics(sheetRgba(), { width: 16, height: 8, maxColors: 32 })

    expect(sheet.tileCount).toBe(2)
    // Two identical solid tiles would dedup in the picture pipeline; here a
    // duplicate keeps its slot because a tilemap somewhere names the position.
    const first = sheet.palette[sheet.tiles[0]]
    const second = sheet.palette[sheet.tiles[BYTES_PER_8BPP_TILE]]
    expect(first).toBe(encodeBgr555(255, 0, 0))
    expect(second).not.toBe(first)
  })

  it('treats the key colour as empty only when asked', () => {
    const keyed = importSheetGraphics(sheetRgba(), {
      width: 16,
      height: 8,
      maxColors: 32,
      keyColor: { r: 163, g: 73, b: 164 }
    })
    const kept = importSheetGraphics(sheetRgba(), { width: 16, height: 8, maxColors: 32 })

    expect(keyed.keyedPixels).toBe(1)
    expect(keyed.tiles[BYTES_PER_8BPP_TILE]).toBe(0)
    expect(kept.keyedPixels).toBe(0)
    expect(kept.palette).toContain(encodeBgr555(163, 73, 164))
  })

  it('folds over-budget colours rarest first and says so', () => {
    const sheet = importSheetGraphics(sheetRgba(), { width: 16, height: 8, maxColors: 1 })

    expect(sheet.merges.length).toBeGreaterThan(0)
    expect(sheet.problems.some((problem) => problem.includes('folded'))).toBe(true)
  })

  it('rejects a sheet that is not whole tiles', () => {
    expect(() =>
      importSheetGraphics(new Uint8Array(9 * 8 * 4), { width: 9, height: 8, maxColors: 32 })
    ).toThrow(RegionImportError)
  })
})
