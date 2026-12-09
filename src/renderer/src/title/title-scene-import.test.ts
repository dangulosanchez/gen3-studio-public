import { describe, expect, it } from 'vitest'
import { importTitleScene } from './title-scene-import'
import {
  fromBase64,
  type MaterializedTitleAsset,
  type MaterializedTitlePalette
} from './title-screen-model'

const WIDTH = 240
const HEIGHT = 160
const source = { offset: 0, length: 1, compressed: false, ownerOffsets: [] }

function textAsset(id: 'rayquaza' | 'clouds'): MaterializedTitleAsset {
  const scene = id === 'rayquaza'
  const tileCount = scene ? 256 : 112
  return {
    id,
    label: id,
    kind: 'text-bg',
    bitsPerPixel: 4,
    width: scene ? 128 : 128,
    height: scene ? 128 : 56,
    tileCount,
    maxTiles: scene ? 512 : 128,
    tilesBase64: '',
    tilemapBase64: '',
    tilemapWidth: 32,
    tilemapHeight: 32,
    paletteId: 'backgrounds',
    paletteBaseIndex: 224,
    tilesSource: source,
    tilemapSource: source,
    tiles: new Uint8Array(tileCount * 32),
    tilemap: new Uint8Array(32 * 32 * 2)
  }
}

function combinedPalette(): MaterializedTitlePalette {
  const colors = new Uint8Array(240 * 2)
  for (let index = 0; index < colors.length; index += 1) colors[index] = (index * 37) & 0xff
  return {
    id: 'backgrounds',
    label: 'Title backgrounds',
    colorsBase64: '',
    colorCount: 240,
    source,
    colors
  }
}

function image(color: readonly [number, number, number], alpha = 255): Uint8Array {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4)
  for (let at = 0; at < rgba.length; at += 4) {
    rgba[at] = color[0]
    rgba[at + 1] = color[1]
    rgba[at + 2] = color[2]
    rgba[at + 3] = alpha
  }
  return rgba
}

function setPixel(
  rgba: Uint8Array,
  x: number,
  y: number,
  color: readonly [number, number, number],
  alpha = 255
): void {
  const at = (y * WIDTH + x) * 4
  rgba[at] = color[0]
  rgba[at + 1] = color[1]
  rgba[at + 2] = color[2]
  rgba[at + 3] = alpha
}

function mapEntry(map: Uint8Array, tileX: number, tileY: number): number {
  const at = (tileY * 32 + tileX) * 2
  return map[at] | (map[at + 1] << 8)
}

function mappedPixel(tiles: Uint8Array, map: Uint8Array, screenX: number, screenY: number): number {
  const entry = mapEntry(map, Math.floor(screenX / 8), Math.floor(screenY / 8))
  const tileId = entry & 0x03ff
  let x = screenX & 7
  let y = screenY & 7
  if (entry & 0x0400) x = 7 - x
  if (entry & 0x0800) y = 7 - y
  const pixel = y * 8 + x
  const packed = tiles[tileId * 32 + (pixel >>> 1)]
  return pixel & 1 ? packed >>> 4 : packed & 0x0f
}

function twoBankScene(): Uint8Array {
  const colors: readonly (readonly [number, number, number])[] = Array.from(
    { length: 20 },
    (_, index) =>
      [12 + (index % 5) * 48, 10 + Math.floor(index / 5) * 60, 15 + ((index * 7) % 5) * 45] as const
  )
  const rgba = image(colors[0])
  for (let tileY = 0; tileY < 20; tileY += 1) {
    for (let tileX = 0; tileX < 30; tileX += 1) {
      const color = colors[(tileY * 30 + tileX) % colors.length]
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          setPixel(rgba, tileX * 8 + x, tileY * 8 + y, color)
        }
      }
    }
  }
  return rgba
}

function highColorScene(): Uint8Array {
  const rgba = image([0, 0, 0])
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      setPixel(rgba, x, y, [
        Math.round((x * 255) / (WIDTH - 1)),
        Math.round((y * 255) / (HEIGHT - 1)),
        (x * 7 + y * 11) & 0xff
      ])
    }
  }
  return rgba
}

/** Asymmetric marker + ten payload bits makes all 600 tiles flip-distinct. */
function uniqueTileScene(transparentBase: boolean): Uint8Array {
  const background: readonly [number, number, number] = [8, 16, 24]
  const one: readonly [number, number, number] = [235, 65, 90]
  const zero: readonly [number, number, number] = [35, 205, 130]
  const marker: readonly [number, number, number] = [90, 80, 235]
  const rgba = image(background, transparentBase ? 0 : 255)
  const bitPositions: readonly (readonly [number, number])[] = [
    [2, 1],
    [3, 1],
    [4, 1],
    [5, 1],
    [2, 2],
    [3, 2],
    [4, 2],
    [5, 2],
    [2, 3],
    [3, 3]
  ]

  for (let tile = 0; tile < 600; tile += 1) {
    const tileX = tile % 30
    const tileY = Math.floor(tile / 30)
    setPixel(rgba, tileX * 8, tileY * 8, marker)
    setPixel(rgba, tileX * 8 + 1, tileY * 8, one)
    setPixel(rgba, tileX * 8, tileY * 8 + 1, zero)
    bitPositions.forEach(([x, y], bit) => {
      setPixel(rgba, tileX * 8 + x, tileY * 8 + y, tile & (1 << bit) ? one : zero)
    })
  }
  return rgba
}

describe('full title scene import', () => {
  it('requires an exact native 240×160 input and complete RGBA buffers', () => {
    expect(() =>
      importTitleScene(
        textAsset('rayquaza'),
        textAsset('clouds'),
        combinedPalette(),
        image([0, 0, 0]),
        undefined,
        232,
        160
      )
    ).toThrow(/exactly 240×160/)

    expect(() =>
      importTitleScene(
        textAsset('rayquaza'),
        textAsset('clouds'),
        combinedPalette(),
        new Uint8Array(16),
        undefined,
        240,
        160
      )
    ).toThrow(/buffer is smaller/)
  })

  it('emits fixed expanded streams, 32×32 maps, and only palette banks 5 and 14', () => {
    const originalPalette = combinedPalette()
    const result = importTitleScene(
      textAsset('rayquaza'),
      textAsset('clouds'),
      originalPalette,
      twoBankScene(),
      undefined,
      WIDTH,
      HEIGHT
    )
    const scene = result.replacements[0]
    const overlay = result.replacements[1]
    const sceneTiles = fromBase64(scene.tilesBase64)
    const sceneMap = fromBase64(scene.tilemapBase64 ?? '')
    const overlayTiles = fromBase64(overlay.tilesBase64)
    const overlayMap = fromBase64(overlay.tilemapBase64 ?? '')
    const palette = fromBase64(scene.paletteBase64 ?? '')

    expect(scene.assetId).toBe('rayquaza')
    expect(overlay.assetId).toBe('clouds')
    expect(sceneTiles).toHaveLength(512 * 32)
    expect(overlayTiles).toHaveLength(128 * 32)
    expect(sceneMap).toHaveLength(32 * 32 * 2)
    expect(overlayMap).toEqual(new Uint8Array(32 * 32 * 2))
    expect(result.report.paletteBanks).toEqual([5, 14])

    const banks = new Set<number>()
    for (let y = 0; y < 32; y += 1) {
      for (let x = 0; x < 32; x += 1) {
        const bank = mapEntry(sceneMap, x, y) >>> 12
        banks.add(bank)
        if (x >= 30 || y >= 20) expect(bank).toBe(14)
      }
    }
    expect(banks).toEqual(new Set([5, 14]))

    for (let color = 0; color < 240; color += 1) {
      if ((color >= 5 * 16 && color < 6 * 16) || (color >= 14 * 16 && color < 15 * 16)) {
        continue
      }
      expect(palette.slice(color * 2, color * 2 + 2)).toEqual(
        originalPalette.colors.slice(color * 2, color * 2 + 2)
      )
    }
    expect(palette[5 * 32] | (palette[5 * 32 + 1] << 8)).toBe(0)
    expect(palette[14 * 32] | (palette[14 * 32 + 1] << 8)).toBe(0)
    expect(palette[239 * 2] | (palette[239 * 2 + 1] << 8)).toBe(0)

    for (let y = 0; y < 20; y += 1) {
      for (let x = 0; x < 30; x += 1) {
        const entry = mapEntry(sceneMap, x, y)
        if (entry >>> 12 !== 14) continue
        const tileId = entry & 0x03ff
        for (const packed of sceneTiles.slice(tileId * 32, tileId * 32 + 32)) {
          expect(packed & 0x0f).not.toBe(15)
          expect(packed >>> 4).not.toBe(15)
        }
      }
    }
  })

  it('retains an opaque top-left scene colour instead of treating it as a chroma key', () => {
    const result = importTitleScene(
      textAsset('rayquaza'),
      textAsset('clouds'),
      combinedPalette(),
      image([0, 0, 0]),
      null,
      WIDTH,
      HEIGHT
    )
    const tiles = fromBase64(result.replacements[0].tilesBase64)
    const map = fromBase64(result.replacements[0].tilemapBase64 ?? '')

    expect(mappedPixel(tiles, map, 0, 0)).toBeGreaterThan(0)
    expect(result.report.sceneTiles.used).toBe(1)
  })

  it('honours supplied overlay alpha and chroma-keys an otherwise opaque overlay', () => {
    const scene = image([20, 25, 45])
    for (let y = 0; y < HEIGHT; y += 1) {
      for (let x = WIDTH / 2; x < WIDTH; x += 1) setPixel(scene, x, y, [220, 55, 85])
    }

    const withAlpha = image([0, 0, 0], 0)
    setPixel(withAlpha, 0, 0, [220, 55, 85], 255)
    const alphaResult = importTitleScene(
      textAsset('rayquaza'),
      textAsset('clouds'),
      combinedPalette(),
      scene,
      withAlpha,
      WIDTH,
      HEIGHT
    )
    const alphaTiles = fromBase64(alphaResult.replacements[1].tilesBase64)
    const alphaMap = fromBase64(alphaResult.replacements[1].tilemapBase64 ?? '')
    expect(mappedPixel(alphaTiles, alphaMap, 0, 0)).toBeGreaterThan(0)
    expect(mappedPixel(alphaTiles, alphaMap, 1, 0)).toBe(0)
    const paddingTiles = new Set<number>()
    const paddingBanks = new Set<number>()
    for (let mapY = 0; mapY < 32; mapY += 1) {
      for (let mapX = 0; mapX < 32; mapX += 1) {
        if (mapX < 30 && mapY < 20) continue
        const padding = mapEntry(alphaMap, mapX, mapY)
        paddingTiles.add(padding & 0x03ff)
        paddingBanks.add(padding >>> 12)
      }
    }
    expect(paddingBanks).toEqual(new Set([14]))
    expect(paddingTiles.size).toBe(1)
    const [paddingTile] = paddingTiles
    expect(alphaTiles.slice(paddingTile * 32, paddingTile * 32 + 32)).toEqual(new Uint8Array(32))

    const opaque = image([1, 2, 3])
    setPixel(opaque, 1, 0, [220, 55, 85])
    const keyedResult = importTitleScene(
      textAsset('rayquaza'),
      textAsset('clouds'),
      combinedPalette(),
      scene,
      opaque,
      WIDTH,
      HEIGHT
    )
    const keyedTiles = fromBase64(keyedResult.replacements[1].tilesBase64)
    const keyedMap = fromBase64(keyedResult.replacements[1].tilemapBase64 ?? '')
    expect(mappedPixel(keyedTiles, keyedMap, 0, 0)).toBe(0)
    expect(mappedPixel(keyedTiles, keyedMap, 1, 0)).toBeGreaterThan(0)
  })

  it('folds closest scene and overlay patterns to the hard limits with visible diagnostics', () => {
    const scene = uniqueTileScene(false)
    const overlay = uniqueTileScene(true)
    const result = importTitleScene(
      textAsset('rayquaza'),
      textAsset('clouds'),
      combinedPalette(),
      scene,
      overlay,
      WIDTH,
      HEIGHT
    )

    expect(result.report.sceneTiles).toMatchObject({
      used: 512,
      available: 512,
      beforeFolding: 600,
      folded: 88
    })
    expect(result.report.overlayTiles).toMatchObject({
      used: 128,
      available: 128,
      beforeFolding: 601,
      folded: 473
    })
    expect(result.report.sceneTiles.shiftedPixels).toBeGreaterThan(0)
    expect(result.report.overlayTiles.worstPixelShift).toBeGreaterThan(0)
    expect(result.problems).toEqual([])
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('stationary scene needed 600 unique tile patterns'),
        expect.stringContaining('animated overlay needed 601 unique tile patterns')
      ])
    )
    expect(fromBase64(result.replacements[0].tilesBase64)).toHaveLength(512 * 32)
    expect(fromBase64(result.replacements[1].tilesBase64)).toHaveLength(128 * 32)
  })

  it('uses both representative palettes without catastrophically darkening high-colour art', () => {
    const result = importTitleScene(
      textAsset('rayquaza'),
      textAsset('clouds'),
      combinedPalette(),
      highColorScene(),
      null,
      WIDTH,
      HEIGHT
    )

    expect(result.report.scene.quantize.colorsAfter).toBeGreaterThanOrEqual(24)
    expect(result.report.scene.fit.tilesLosingColour).toBe(0)
    expect(result.report.finalMeanPixelShift).toBeLessThan(55)
    expect(result.report.finalRootMeanSquaredError).toBeLessThan(50)
    expect(result.report.finalPeakSignalToNoiseRatio).toBeGreaterThan(14)
    const luminanceRatio = result.report.renderedMeanLuminance / result.report.sourceMeanLuminance
    expect(luminanceRatio).toBeGreaterThan(0.8)
    expect(luminanceRatio).toBeLessThan(1.2)
  }, 30_000)
})
