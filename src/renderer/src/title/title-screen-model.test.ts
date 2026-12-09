import { describe, expect, it } from 'vitest'
import {
  copyTilemapRegion,
  floodCells,
  materializeTitleScreen,
  rectangleCells,
  stampTilemapRegion,
  tilePixels,
  toBase64,
  upsertTitleEdits,
  type TitleScreenEdit
} from './title-screen-model'

describe('title tilemap tools', () => {
  it('floods only the connected matching region', () => {
    const entries = new Uint16Array([1, 1, 9, 1, 2, 9, 9, 9, 9])
    expect(floodCells(entries, 3, 3, 0, 0, 7)).toEqual([0, 1, 3])
  })

  it('copies and clips a repeated stamp at the map edge', () => {
    const entries = new Uint16Array([1, 2, 3, 4, 5, 6, 7, 8, 9])
    const copied = copyTilemapRegion(entries, 3, 3, 0, 0, 1, 1)
    expect(stampTilemapRegion(copied, 3, 3, 2, 1)).toEqual([
      { index: 5, entry: 1 },
      { index: 8, entry: 4 }
    ])
    expect(rectangleCells(3, 3, 2, 2, 1, 1)).toEqual([4, 5, 7, 8])
  })

  it('coalesces repeated semantic writes without reordering unrelated edits', () => {
    const first: TitleScreenEdit = {
      kind: 'tile-pixel',
      assetId: 'pokemon-logo',
      tileId: 4,
      x: 2,
      y: 3,
      paletteIndex: 5
    }
    const palette: TitleScreenEdit = {
      kind: 'palette-colour',
      paletteId: 'backgrounds',
      index: 6,
      color: 0x1234
    }
    const replacement = { ...first, paletteIndex: 9 }
    expect(upsertTitleEdits([first, palette], [replacement])).toEqual([palette, replacement])
  })

  it('updates the live tile count when a background replacement expands', () => {
    const stockTiles = new Uint8Array(0x2000)
    const expandedTiles = new Uint8Array(0x4000)
    expandedTiles.fill(0x11, 511 * 32)
    const source = { offset: 1, length: 4, compressed: true, ownerOffsets: [8] }
    const materialized = materializeTitleScreen(
      {
        status: 'ready',
        reason: '',
        profileId: 'emerald-us-1.0',
        assets: [
          {
            id: 'rayquaza',
            label: 'Scene',
            kind: 'text-bg',
            bitsPerPixel: 4,
            width: 128,
            height: 128,
            tileCount: 256,
            maxTiles: 512,
            tilesBase64: toBase64(stockTiles),
            tilemapBase64: toBase64(new Uint8Array(0x800)),
            tilemapWidth: 32,
            tilemapHeight: 32,
            paletteId: 'backgrounds',
            paletteBaseIndex: 224,
            tilesSource: source,
            tilemapSource: source
          }
        ],
        palettes: [
          {
            id: 'backgrounds',
            label: 'Backgrounds',
            colorsBase64: toBase64(new Uint8Array(480)),
            colorCount: 240,
            source
          }
        ],
        issues: []
      },
      [
        {
          kind: 'replace-asset',
          assetId: 'rayquaza',
          tilesBase64: toBase64(expandedTiles),
          tilemapBase64: null,
          paletteBase64: null
        }
      ]
    )
    const asset = materialized.assets.get('rayquaza')!
    expect(asset.tileCount).toBe(512)
    expect(tilePixels(asset, 511)).toEqual(new Array(64).fill(1))
  })
})
