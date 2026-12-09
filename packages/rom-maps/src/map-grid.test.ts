import { describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import {
  COLLISION_MASK,
  decodeMapCell,
  ELEVATION_MASK,
  encodeMapCell,
  MapGrid,
  METATILE_ID_MASK,
  readMapBorder,
  readMapGrid
} from './map-grid'
import { MAP_LAYOUT_SIZE, type MapLayout } from './map-layout'

function layout(overrides: Partial<MapLayout> = {}): MapLayout {
  return {
    width: 2,
    height: 2,
    border: 0x08000100,
    map: 0x08000200,
    primaryTileset: 0,
    secondaryTileset: 0,
    raw: new Uint8Array(MAP_LAYOUT_SIZE),
    ...overrides
  }
}

function romWithCells(offset: number, cells: number[], size = 0x1000): RomImage {
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  cells.forEach((cell, index) => view.setUint16(offset + index * 2, cell, true))
  return RomImage.from(bytes)
}

describe('map cell packing', () => {
  it('splits a word into metatile, collision, and elevation', () => {
    // 0x35D5 is the tenth cell of Littleroot's top row in a clean ROM.
    expect(decodeMapCell(0x35d5)).toEqual({ metatileId: 469, collision: 1, elevation: 3 })
    expect(decodeMapCell(0x05d4)).toEqual({ metatileId: 468, collision: 1, elevation: 0 })
  })

  it('accounts for all sixteen bits, so there are none to preserve', () => {
    expect(METATILE_ID_MASK | COLLISION_MASK | ELEVATION_MASK).toBe(0xffff)
  })

  it('round-trips every representable cell', () => {
    for (const raw of [0x0000, 0x35d5, 0x03ff, 0x0c00, 0xf000, 0xffff]) {
      expect(encodeMapCell(decodeMapCell(raw)), `0x${raw.toString(16)}`).toBe(raw)
    }
  })

  it('paints a metatile without disturbing collision or elevation', () => {
    // The default paint mode changes only the metatile; this is what makes that
    // possible without a read-modify-write of the other fields.
    const cell = decodeMapCell(0x35d5)

    expect(encodeMapCell({ ...cell, metatileId: 1 })).toBe(0x3401)
  })
})

describe('MapGrid', () => {
  const grid = new MapGrid(2, 2, Uint16Array.from([1, 2, 3, 4]))

  it('indexes in row-major order', () => {
    expect(grid.raw(0, 0)).toBe(1)
    expect(grid.raw(1, 0)).toBe(2)
    expect(grid.raw(0, 1)).toBe(3)
    expect(grid.raw(1, 1)).toBe(4)
  })

  it('returns undefined outside its bounds instead of wrapping', () => {
    expect(grid.raw(2, 0)).toBeUndefined()
    expect(grid.raw(-1, 0)).toBeUndefined()
    expect(grid.get(0, 2)).toBeUndefined()
  })

  it('rejects a cell count that disagrees with its dimensions', () => {
    expect(() => new MapGrid(2, 2, Uint16Array.of(1, 2, 3))).toThrow(RangeError)
  })

  it('serialises back to little-endian ROM bytes', () => {
    expect([...new MapGrid(1, 2, Uint16Array.of(0x35d5, 0x05d4)).toBytes()]).toEqual([
      0xd5, 0x35, 0xd4, 0x05
    ])
  })
})

describe('readMapGrid', () => {
  it('reads width by height cells from the layout pointer', () => {
    const rom = romWithCells(0x200, [0x05d4, 0x05d5, 0x35d4, 0x35d5])

    const { grid, issues } = readMapGrid(rom, layout())

    expect(issues).toEqual([])
    expect(grid?.cellCount).toBe(4)
    expect(grid?.get(1, 1)).toEqual({ metatileId: 469, collision: 1, elevation: 3 })
  })

  it('reports implausible dimensions rather than allocating for them', () => {
    const rom = romWithCells(0x200, [])

    expect(readMapGrid(rom, layout({ width: 0 })).issues[0].detail).toMatch(/not a usable size/u)
    expect(readMapGrid(rom, layout({ width: -1 })).issues[0].detail).toMatch(/not a usable size/u)
    expect(readMapGrid(rom, layout({ width: 99_999 })).issues[0].detail).toMatch(
      /implausibly large/u
    )
  })

  it('reports a grid that runs past the end of the ROM', () => {
    const rom = romWithCells(0x200, [], 0x210)

    const { grid, issues } = readMapGrid(rom, layout({ width: 64, height: 64 }))

    expect(grid).toBeNull()
    expect(issues[0].detail).toMatch(/runs past the end of the ROM/u)
  })

  it('reports a grid pointer that does not address this ROM', () => {
    const rom = romWithCells(0x200, [])

    const { grid, issues } = readMapGrid(rom, layout({ map: 0 }))

    expect(grid).toBeNull()
    expect(issues[0].detail).toMatch(/does not address this ROM/u)
  })
})

describe('readMapBorder', () => {
  it('takes its dimensions from the profile, which Emerald does not store', () => {
    const rom = romWithCells(0x100, [0x0001, 0x0002, 0x0003, 0x0004])

    const { grid, issues } = readMapBorder(rom, layout(), EMERALD_US_MAP_PROFILE)

    expect(issues).toEqual([])
    expect([grid?.width, grid?.height]).toEqual([2, 2])
    expect(grid?.raw(1, 1)).toBe(0x0004)
  })

  it('reads the border separately from the grid', () => {
    const space = new GbaAddressSpace(0x1000)
    expect(space.toOffset(layout().border)).toBe(0x100)
    expect(space.toOffset(layout().map)).toBe(0x200)
  })
})
