import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { decodeMapCell, encodeMapCell } from './map-grid'
import { MAP_LAYOUT_SIZE, type MapLayout } from './map-layout'
import { cellWriteBytes, MapWriteError, prepareMapCellWrites } from './map-write'

const GRID_OFFSET = 0x200

function layout(width = 4, height = 4): MapLayout {
  return {
    width,
    height,
    border: 0x08000100,
    map: 0x08000000 + GRID_OFFSET,
    primaryTileset: 0,
    secondaryTileset: 0,
    raw: new Uint8Array(MAP_LAYOUT_SIZE)
  }
}

function romWith(cells: number[]): RomImage {
  const bytes = new Uint8Array(0x1000)
  const view = new DataView(bytes.buffer)
  cells.forEach((cell, index) => view.setUint16(GRID_OFFSET + index * 2, cell, true))
  return RomImage.from(bytes)
}

describe('prepareMapCellWrites', () => {
  it('changes only the metatile, keeping collision and elevation', () => {
    // 0x35D5 is metatile 469, collision 1, elevation 3.
    const rom = romWith([0x35d5])

    const [write] = prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, metatileId: 1 }], 1024)

    expect(decodeMapCell(write.after)).toEqual({ metatileId: 1, collision: 1, elevation: 3 })
    expect(write.before).toBe(0x35d5)
    expect(write.offset).toBe(GRID_OFFSET)
  })

  it('writes little-endian bytes', () => {
    const rom = romWith([0x0000])
    const [write] = prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, metatileId: 0x1d4 }], 1024)

    expect([...cellWriteBytes(write)]).toEqual([0xd4, 0x01])
  })

  it('addresses cells in row-major order', () => {
    const rom = romWith([0, 0, 0, 0, 0, 0, 0, 0])

    const [write] = prepareMapCellWrites(rom, layout(), [{ x: 2, y: 1, metatileId: 5 }], 1024)

    // Row 1, column 2 of a 4-wide grid is index 6, so twelve bytes in.
    expect(write.offset).toBe(GRID_OFFSET + 12)
  })

  it('drops an edit that would not change the cell', () => {
    const rom = romWith([0x35d5])

    expect(prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, metatileId: 469 }], 1024)).toEqual([])
  })

  it('keeps only the last edit to a cell, so a crossing drag stays non-overlapping', () => {
    const rom = romWith([0x0000])

    const writes = prepareMapCellWrites(
      rom,
      layout(),
      [
        { x: 0, y: 0, metatileId: 1 },
        { x: 0, y: 0, metatileId: 2 }
      ],
      1024
    )

    expect(writes).toHaveLength(1)
    expect(decodeMapCell(writes[0].after).metatileId).toBe(2)
  })

  it('returns writes sorted by offset', () => {
    const rom = romWith([0, 0, 0, 0, 0, 0, 0, 0])

    const writes = prepareMapCellWrites(
      rom,
      layout(),
      [
        { x: 3, y: 1, metatileId: 1 },
        { x: 0, y: 0, metatileId: 1 }
      ],
      1024
    )

    expect(writes.map((write) => write.offset)).toEqual([GRID_OFFSET, GRID_OFFSET + 14])
  })

  it('refuses a cell outside the map', () => {
    const rom = romWith([0])

    expect(() =>
      prepareMapCellWrites(rom, layout(), [{ x: 4, y: 0, metatileId: 1 }], 1024)
    ).toThrow(MapWriteError)
    expect(() =>
      prepareMapCellWrites(rom, layout(), [{ x: 0, y: -1, metatileId: 1 }], 1024)
    ).toThrow(MapWriteError)
  })

  it('refuses a metatile the tilesets do not supply', () => {
    const rom = romWith([0])

    // Ten bits would hold it, but this map's tilesets stop short.
    expect(() =>
      prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, metatileId: 700 }], 656)
    ).toThrow(/not supplied/u)
    expect(() =>
      prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, metatileId: 1024 }], 1024)
    ).toThrow(/ten bits/u)
  })

  it('refuses a grid that does not address the ROM', () => {
    const rom = romWith([0])

    expect(() =>
      prepareMapCellWrites(rom, { ...layout(), map: 0 }, [{ x: 0, y: 0, metatileId: 1 }], 1024)
    ).toThrow(MapWriteError)
  })

  it('refuses a grid that runs past the end of the ROM', () => {
    const rom = romWith([0])

    expect(() =>
      prepareMapCellWrites(rom, layout(512, 512), [{ x: 0, y: 0, metatileId: 1 }], 1024)
    ).toThrow(/past the end/u)
  })
})

describe('editing permissions', () => {
  /** A one-cell ROM plus the layout that addresses it. */
  function cellRom(metatileId: number, collision: number, elevation: number): RomImage {
    return romWith([encodeMapCell({ metatileId, collision, elevation })])
  }

  it('changes collision while keeping the metatile and elevation', () => {
    const rom = cellRom(0x123, 1, 3)

    const [write] = prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, collision: 2 }], 1024)

    expect(decodeMapCell(write.after)).toEqual({ metatileId: 0x123, collision: 2, elevation: 3 })
  })

  it('changes elevation while keeping the metatile and collision', () => {
    const rom = cellRom(0x123, 1, 3)

    const [write] = prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, elevation: 9 }], 1024)

    expect(decodeMapCell(write.after)).toEqual({ metatileId: 0x123, collision: 1, elevation: 9 })
  })

  it('sets collision and elevation together as one write', () => {
    const rom = cellRom(0x123, 0, 0)

    const writes = prepareMapCellWrites(
      rom,
      layout(),
      [{ x: 0, y: 0, collision: 3, elevation: 15 }],
      1024
    )

    // One cell is one u16, so both fields must land in a single patch or the
    // ChangeSet would contain overlapping writes.
    expect(writes).toHaveLength(1)
    expect(decodeMapCell(writes[0].after)).toEqual({
      metatileId: 0x123,
      collision: 3,
      elevation: 15
    })
  })

  it('paints art and permissions in the same edit', () => {
    const rom = cellRom(0x001, 0, 0)

    const [write] = prepareMapCellWrites(
      rom,
      layout(),
      [{ x: 0, y: 0, metatileId: 0x2ff, collision: 1, elevation: 4 }],
      1024
    )

    expect(decodeMapCell(write.after)).toEqual({
      metatileId: 0x2ff,
      collision: 1,
      elevation: 4
    })
  })

  it('refuses a collision that does not fit two bits', () => {
    expect(() =>
      prepareMapCellWrites(cellRom(0, 0, 0), layout(), [{ x: 0, y: 0, collision: 4 }], 1024)
    ).toThrow(MapWriteError)
  })

  it('refuses an elevation that does not fit four bits', () => {
    expect(() =>
      prepareMapCellWrites(cellRom(0, 0, 0), layout(), [{ x: 0, y: 0, elevation: 16 }], 1024)
    ).toThrow(MapWriteError)
  })

  it('refuses an edit that names no field at all', () => {
    expect(() => prepareMapCellWrites(cellRom(0, 0, 0), layout(), [{ x: 0, y: 0 }], 1024)).toThrow(
      MapWriteError
    )
  })

  it('drops an edit that sets a permission to what it already is', () => {
    const rom = cellRom(0x123, 2, 3)

    expect(prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, collision: 2 }], 1024)).toEqual([])
  })

  it('says what it kept as well as what it changed', () => {
    const rom = cellRom(0x123, 1, 3)

    const [write] = prepareMapCellWrites(rom, layout(), [{ x: 0, y: 0, collision: 2 }], 1024)

    expect(write.reason).toContain('collision 2')
    expect(write.reason).toContain('keeping')
    expect(write.reason).toContain('metatile 0x123')
  })
})
