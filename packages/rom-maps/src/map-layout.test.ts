import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import type { MapHeader } from './map-header'
import {
  decodeMapLayout,
  encodeMapLayout,
  layoutForMap,
  MAP_LAYOUT_SIZE,
  mapCellCount,
  mapGridByteLength,
  readMapLayoutTable,
  type MapLayout
} from './map-layout'
import { buildSyntheticEmeraldRom, syntheticHeight, syntheticWidth } from './synthetic-rom.fixture'

function layoutBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(MAP_LAYOUT_SIZE)
  const view = new DataView(bytes.buffer)
  view.setInt32(0x00, width, true)
  view.setInt32(0x04, height, true)
  view.setUint32(0x08, 0x083e9f5c, true) // border
  view.setUint32(0x0c, 0x083e9f64, true) // grid
  view.setUint32(0x10, 0x083df704, true) // primary tileset
  view.setUint32(0x14, 0x083df71c, true) // secondary tileset
  return bytes
}

describe('MapLayout codec', () => {
  it('decodes dimensions and the four pointers', () => {
    const layout = decodeMapLayout(RomImage.from(layoutBytes(20, 20)), 0)

    expect(layout).toMatchObject({
      width: 20,
      height: 20,
      border: 0x083e9f5c,
      map: 0x083e9f64,
      primaryTileset: 0x083df704,
      secondaryTileset: 0x083df71c
    })
  })

  it('round-trips byte for byte', () => {
    const bytes = layoutBytes(40, 30)
    const layout = decodeMapLayout(RomImage.from(bytes), 0)

    expect([...encodeMapLayout(layout)]).toEqual([...bytes])
  })

  it('reads dimensions as signed, so corruption surfaces instead of wrapping', () => {
    const layout = decodeMapLayout(RomImage.from(layoutBytes(-1, 20)), 0)

    expect(layout.width).toBe(-1)
  })

  it('derives the grid payload size a resize would have to reallocate', () => {
    const layout = decodeMapLayout(RomImage.from(layoutBytes(20, 20)), 0)

    expect(mapCellCount(layout)).toBe(400)
    expect(mapGridByteLength(layout)).toBe(800)
  })
})

describe('readMapLayoutTable', () => {
  it('decodes every entry the profile declares', () => {
    const { rom, layoutCount } = buildSyntheticEmeraldRom()
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)

    expect(table.issues).toEqual([])
    expect(table.layouts).toHaveLength(layoutCount)
    expect(table.layouts[0]).toMatchObject({
      width: syntheticWidth(0),
      height: syntheticHeight(0)
    })
  })
})

describe('layoutForMap', () => {
  const table = {
    layouts: [layout(1), layout(2), layout(3)],
    issues: []
  }

  it('treats mapLayoutId as one-based', () => {
    // Verified across all 518 vanilla headers: gMapLayouts[layoutId - 1].
    expect(layoutForMap(table, header(1))?.width).toBe(1)
    expect(layoutForMap(table, header(3))?.width).toBe(3)
  })

  it('returns null for the reserved zero id rather than the first layout', () => {
    expect(layoutForMap(table, header(0))).toBeNull()
  })

  it('returns null when the id runs past the table', () => {
    expect(layoutForMap(table, header(4))).toBeNull()
  })
})

function layout(width: number): MapLayout {
  return {
    width,
    height: width,
    border: 0,
    map: 0,
    primaryTileset: 0,
    secondaryTileset: 0,
    raw: new Uint8Array(MAP_LAYOUT_SIZE)
  }
}

function header(layoutId: number): MapHeader {
  return {
    layout: 0,
    events: 0,
    scripts: 0,
    connections: 0,
    music: 0,
    layoutId,
    regionMapSectionId: 0,
    cave: 0,
    weather: 0,
    mapType: 0,
    allowCycling: false,
    allowEscaping: false,
    allowRunning: false,
    showMapName: false,
    battleType: 0,
    filler: new Uint8Array(2),
    flagsRaw: 0,
    raw: new Uint8Array(0x1c)
  }
}
