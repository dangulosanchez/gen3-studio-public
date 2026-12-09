import { describe, expect, it } from 'vitest'
import { importTiledGraphics } from '@gen3/gba-graphics/import'
import {
  compareSheets,
  expandImportedSheet,
  extractFrame,
  floodFill,
  indicesFromTiles,
  remapToPalette,
  replaceFrame,
  tileFrameDown,
  tilesFromIndices
} from './sprite-model'

describe('flood fill', () => {
  it('fills a bounded region without crossing its border', () => {
    // A 4×4 sheet: a ring of 1s with a 0 hole in the middle-left.
    const pixels = [1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1]
    const filled = floodFill(pixels, 4, 4, 5, 7)
    expect(filled).toEqual([1, 1, 1, 1, 1, 7, 7, 1, 1, 7, 7, 1, 1, 1, 1, 1])
  })

  it('returns the input unchanged when the target already matches', () => {
    const pixels = [2, 2, 2, 2]
    expect(floodFill(pixels, 2, 2, 0, 2)).toEqual(pixels)
  })
})

describe('packed-tile round trip', () => {
  it('recovers row-major indices through the 4bpp tile layout', () => {
    const indices = Array.from({ length: 16 * 8 }, (_, at) => at % 16)
    const tiles = tilesFromIndices(indices, 16, 8)
    expect(indicesFromTiles(tiles, 16, 8)).toEqual(indices)
  })
})

describe('expanding an import back into a sheet', () => {
  it('reproduces the source pixels through dedup and flips', () => {
    // 16×8: the left tile has one red pixel in its top-left corner, the right
    // tile has it top-right — a horizontal mirror the importer deduplicates
    // into one tile plus a flip entry, which the expansion must undo.
    const width = 16
    const height = 8
    const rgba = new Uint8Array(width * height * 4)
    const paint = (x: number, y: number): void => {
      const at = (y * width + x) * 4
      rgba[at] = 255
      rgba[at + 3] = 255
    }
    paint(0, 0)
    paint(15, 0)

    const imported = importTiledGraphics(rgba, {
      width,
      height,
      maxBanks: 1,
      maxTiles: 2,
      reserveTransparent: true
    })
    const sheet = expandImportedSheet(imported, width, height)

    const red = sheet.indices[0]
    expect(red).toBeGreaterThan(0)
    expect(sheet.indices[15]).toBe(red)
    expect(sheet.indices.filter((index) => index === red).length).toBe(2)
    expect(sheet.colors.length).toBe(16)
  })
})

describe('frames of a stacked sheet', () => {
  it('extracts and replaces one frame without touching the others', () => {
    // 2×2 frames on a 2×6 sheet: three frames of four pixels.
    const sheet = [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]
    expect(extractFrame(sheet, 2, 2, 1)).toEqual([2, 2, 2, 2])

    const replaced = replaceFrame(sheet, 2, 2, 1, [9, 8, 7, 6])
    expect(replaced).toEqual([1, 1, 1, 1, 9, 8, 7, 6, 3, 3, 3, 3])
    expect(sheet[4]).toBe(2)
  })

  it('refuses a frame of the wrong size', () => {
    expect(() => replaceFrame([0, 0, 0, 0], 2, 2, 0, [1])).toThrow(/exactly 4 pixels/)
  })
})

describe('comparing a draft sheet to the ROM', () => {
  it('classifies erased, added, and recoloured pixels', () => {
    const stored = [0, 3, 5, 5]
    const draft = [2, 0, 5, 7]
    const result = compareSheets(draft, stored)
    expect([...result.kinds]).toEqual([2, 1, 0, 3])
    expect(result.changed).toBe(3)
  })
})

describe('remapping indices onto a fixed palette', () => {
  it('maps each colour to its nearest target and keeps transparency', () => {
    // Source: 1 = pure red, 2 = pure blue. Target: 1 = dark red, 2 = white,
    // 3 = blue-ish. Red lands on dark red, blue on blue-ish, 0 stays 0.
    const source = [0, 0b11111, 0b1111100000000000]
    const target = [0x7fff, 0b01111, 0x7fff, 0b1110000000000000]
    const remapped = remapToPalette([0, 1, 2, 1], source, target)
    expect(remapped).toEqual([0, 1, 3, 1])
  })
})

describe('repeating one frame down a sheet', () => {
  it('tiles a frame into every frame slot', () => {
    const frame = [1, 2, 3, 4]
    expect(tileFrameDown(frame, 2, 2, 6)).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4])
  })
})
