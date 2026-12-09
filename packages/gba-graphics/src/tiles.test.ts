import { describe, expect, it } from 'vitest'
import {
  BYTES_PER_4BPP_TILE,
  BYTES_PER_8BPP_TILE,
  composeTilemap4bppRgba,
  composeTilemap8bppRgba,
  decodeBgr555,
  decodePalette,
  decodeTiled4bppIndices,
  decodeTiled4bppRgba,
  encodeTiled4bppIndices,
  scaleFiveBit,
  TILE_SIZE
} from './tiles'

/** A little-endian u16 text-mode tilemap entry: tile id + flip bits + palette bank. */
function textEntry(
  tileId: number,
  { flipH = false, flipV = false, bank = 0 } = {}
): [number, number] {
  const raw = (tileId & 0x03ff) | (flipH ? 0x0400 : 0) | (flipV ? 0x0800 : 0) | ((bank & 0xf) << 12)
  return [raw & 0xff, raw >>> 8]
}

/** One 8x8 4bpp tile where every pixel uses palette index `value`. */
function solidTile(value: number): Uint8Array {
  return new Uint8Array(32).fill((value << 4) | value)
}

/** 16 BGR555 colours, little-endian. */
function palette(colors: number[]): Uint8Array {
  const bytes = new Uint8Array(32)
  colors.forEach((color, index) => {
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = color >>> 8
  })
  return bytes
}

describe('BGR555 colour', () => {
  it('expands five-bit channels to eight bits', () => {
    expect(scaleFiveBit(0)).toBe(0)
    expect(scaleFiveBit(31)).toBe(255)
  })

  it('unpacks blue, green, and red from their bit positions', () => {
    // GBA packs blue high and red low, the opposite way round from RGB.
    expect(decodeBgr555(0x001f)).toEqual({ r: 255, g: 0, b: 0 })
    expect(decodeBgr555(0x03e0)).toEqual({ r: 0, g: 255, b: 0 })
    expect(decodeBgr555(0x7c00)).toEqual({ r: 0, g: 0, b: 255 })
  })

  it('reads a palette as little-endian pairs', () => {
    expect(decodePalette(palette([0x7c00, 0x001f]), 2)).toEqual([0x7c00, 0x001f])
  })
})

describe('decodeTiled4bppRgba', () => {
  it('renders a solid tile in its palette colour', () => {
    const rgba = decodeTiled4bppRgba(solidTile(1), palette([0, 0x001f]), TILE_SIZE, TILE_SIZE)

    expect(rgba.byteLength).toBe(TILE_SIZE * TILE_SIZE * 4)
    expect([...rgba.slice(0, 4)]).toEqual([255, 0, 0, 255])
  })

  it('treats the transparent index as fully transparent', () => {
    const rgba = decodeTiled4bppRgba(solidTile(0), palette([0x001f]), TILE_SIZE, TILE_SIZE)

    expect(rgba[3]).toBe(0)
  })

  it('honours a different transparent index', () => {
    const rgba = decodeTiled4bppRgba(solidTile(1), palette([0, 0x001f]), TILE_SIZE, TILE_SIZE, 1)

    expect(rgba[3]).toBe(0)
  })

  it('lays tiles out in tile-major order, not scanline order', () => {
    // Two tiles side by side: the second tile's colour must appear at x=8.
    const tiles = new Uint8Array([...solidTile(1), ...solidTile(2)])
    const rgba = decodeTiled4bppRgba(tiles, palette([0, 0x001f, 0x03e0]), TILE_SIZE * 2, TILE_SIZE)

    expect([...rgba.slice(0, 4)]).toEqual([255, 0, 0, 255])
    expect([...rgba.slice(8 * 4, 8 * 4 + 4)]).toEqual([0, 255, 0, 255])
  })

  it('rejects dimensions that are not whole tiles', () => {
    expect(() => decodeTiled4bppRgba(solidTile(1), palette([0]), 9, 8)).toThrow(RangeError)
  })

  it('rejects graphics or a palette smaller than the requested size', () => {
    expect(() => decodeTiled4bppRgba(new Uint8Array(4), palette([0]), 8, 8)).toThrow(RangeError)
    expect(() => decodeTiled4bppRgba(solidTile(1), new Uint8Array(8), 8, 8)).toThrow(RangeError)
  })
})

describe('4bpp palette indices', () => {
  it('round-trips a multi-tile row-major pixel grid without changing indices', () => {
    const pixels = Uint8Array.from(
      { length: TILE_SIZE * 2 * TILE_SIZE },
      (_, index) => (Math.floor(index / (TILE_SIZE * 2)) + index) & 0x0f
    )

    const packed = encodeTiled4bppIndices(pixels, TILE_SIZE * 2, TILE_SIZE)

    expect(packed).toHaveLength(BYTES_PER_4BPP_TILE * 2)
    expect(decodeTiled4bppIndices(packed, TILE_SIZE * 2, TILE_SIZE)).toEqual(pixels)
  })

  it('refuses the wrong pixel count or an index outside the 4bpp budget', () => {
    expect(() => encodeTiled4bppIndices([1], TILE_SIZE, TILE_SIZE)).toThrow(RangeError)
    expect(() =>
      encodeTiled4bppIndices(new Array(TILE_SIZE * TILE_SIZE).fill(16), TILE_SIZE, TILE_SIZE)
    ).toThrow(RangeError)
  })
})

/** One 8x8 8bpp tile where every pixel holds the same absolute palette index. */
function solid8bppTile(value: number): Uint8Array {
  return new Uint8Array(BYTES_PER_8BPP_TILE).fill(value)
}

describe('composeTilemap8bppRgba', () => {
  it('draws each tilemap entry with its tile, offsetting pixels into the palette window', () => {
    // Two tiles whose pixels index BG palette memory at 112 and 113, the way
    // the Emerald region map's do, drawn through a palette loaded at 112.
    const tiles = new Uint8Array([...solid8bppTile(112), ...solid8bppTile(113)])
    const rgba = composeTilemap8bppRgba(
      tiles,
      new Uint8Array([0, 1]),
      2,
      1,
      palette([0x001f, 0x03e0]),
      112
    )

    expect(rgba.byteLength).toBe(TILE_SIZE * 2 * TILE_SIZE * 4)
    expect([...rgba.slice(0, 4)]).toEqual([255, 0, 0, 255])
    expect([...rgba.slice(TILE_SIZE * 4, TILE_SIZE * 4 + 4)]).toEqual([0, 255, 0, 255])
  })

  it('leaves pixel value zero and out-of-window indices transparent', () => {
    // Value 0 is the hardware backdrop; value 200 is outside a 16-colour
    // window based at 112. Neither has a colour the viewer can honestly draw.
    const tiles = new Uint8Array([...solid8bppTile(0), ...solid8bppTile(200)])
    const rgba = composeTilemap8bppRgba(
      tiles,
      new Uint8Array([0, 1]),
      2,
      1,
      palette([0x001f, 0x03e0]),
      112
    )

    expect(rgba[3]).toBe(0)
    expect(rgba[TILE_SIZE * 4 + 3]).toBe(0)
  })

  it('repeats one tile wherever the tilemap names it', () => {
    const rgba = composeTilemap8bppRgba(
      solid8bppTile(1),
      new Uint8Array([0, 0, 0, 0]),
      2,
      2,
      palette([0, 0x7c00])
    )

    for (let pixel = 0; pixel < 16 * 16; pixel += 1) {
      expect(rgba[pixel * 4 + 2]).toBe(255)
    }
  })

  it('rejects a tilemap smaller than the requested dimensions', () => {
    expect(() =>
      composeTilemap8bppRgba(solid8bppTile(1), new Uint8Array(3), 2, 2, palette([0]))
    ).toThrow(RangeError)
  })
})

describe('composeTilemap4bppRgba', () => {
  it('draws each tilemap entry with its tile', () => {
    const tiles = new Uint8Array([...solidTile(1), ...solidTile(2)])
    const tilemap = new Uint8Array([...textEntry(0), ...textEntry(1)])
    const rgba = composeTilemap4bppRgba(tiles, tilemap, 2, 1, palette([0, 0x001f, 0x03e0]))

    expect(rgba.byteLength).toBe(TILE_SIZE * 2 * TILE_SIZE * 4)
    expect([...rgba.slice(0, 4)]).toEqual([255, 0, 0, 255])
    expect([...rgba.slice(TILE_SIZE * 4, TILE_SIZE * 4 + 4)]).toEqual([0, 255, 0, 255])
  })

  it('leaves local palette index zero transparent', () => {
    const tiles = solidTile(0)
    const tilemap = new Uint8Array(textEntry(0))
    const rgba = composeTilemap4bppRgba(tiles, tilemap, 1, 1, palette([0x001f]))

    expect(rgba[3]).toBe(0)
  })

  it('flips a tile horizontally and vertically per the tilemap entry', () => {
    // Corner pixel (0,0) is index 1 (red); every other pixel is index 2 (green).
    const corner = new Uint8Array(32).fill((2 << 4) | 2)
    corner[0] = (2 << 4) | 1
    const tiles = new Uint8Array([...corner, ...corner, ...corner, ...corner])
    const tilemap = new Uint8Array([
      ...textEntry(0),
      ...textEntry(1, { flipH: true }),
      ...textEntry(2, { flipV: true }),
      ...textEntry(3, { flipH: true, flipV: true })
    ])
    const rgba = composeTilemap4bppRgba(
      tiles,
      tilemap,
      4,
      1,
      palette([0, 0x001f, 0x03e0])
    )
    const width = TILE_SIZE * 4

    // Unflipped: red corner at local (0,0).
    expect([...rgba.slice(0, 4)]).toEqual([255, 0, 0, 255])
    // H-flipped: red corner moves to local (7,0) of the second tile.
    const hFlipped = (TILE_SIZE + 7) * 4
    expect([...rgba.slice(hFlipped, hFlipped + 4)]).toEqual([255, 0, 0, 255])
    // V-flipped: red corner moves to local (0,7) of the third tile.
    const vFlipped = ((7 * width + TILE_SIZE * 2) * 4)
    expect([...rgba.slice(vFlipped, vFlipped + 4)]).toEqual([255, 0, 0, 255])
    // Both flips: red corner moves to local (7,7) of the fourth tile.
    const bothFlipped = ((7 * width + TILE_SIZE * 3 + 7) * 4)
    expect([...rgba.slice(bothFlipped, bothFlipped + 4)]).toEqual([255, 0, 0, 255])
  })

  it('offsets into a non-zero palette bank', () => {
    const tiles = solidTile(1)
    const tilemap = new Uint8Array(textEntry(0, { bank: 1 }))
    // Two 16-colour banks: bank 0 is red at index 1, bank 1 is green at index 1.
    const twoBanks = new Uint8Array(64)
    twoBanks[2] = 0x1f // bank 0, index 1, low byte of 0x001f
    twoBanks[16 * 2 + 2] = 0xe0 // bank 1, index 1, low byte of 0x03e0
    twoBanks[16 * 2 + 3] = 0x03
    const rgba = composeTilemap4bppRgba(tiles, tilemap, 1, 1, twoBanks)

    expect([...rgba.slice(0, 4)]).toEqual([0, 255, 0, 255])
  })

  it('rejects a tilemap smaller than the requested dimensions', () => {
    expect(() =>
      composeTilemap4bppRgba(solidTile(1), new Uint8Array(2), 2, 2, palette([0]))
    ).toThrow(RangeError)
  })
})
