import { scaleFiveBit } from '@gen3/gba-graphics/tiles'
import { describe, expect, it } from 'vitest'
import {
  composeTitleScreen,
  legendaryMarkingColorAt,
  TITLE_SCREEN_FINAL_PHASE_FRAME,
  titleScreenBackdropColorAt,
  titleScreenCloudWaveOffsetAt,
  titleScreenTimelineStateAt
} from './compositor'
import {
  applyTitleScreenEdits,
  draftFromTitleScreen,
  withTitlePaletteReplacement,
  withTitleTilePixels,
  withTitleTilemapReplacement,
  type TitleScreenDraft
} from './draft'
import { EMERALD_US_TITLE_SCREEN_PROFILE } from './emerald-us'
import { readTitleScreen } from './read'
import { makeSyntheticTitleRom } from './test-fixtures'

function blankDraft(): TitleScreenDraft {
  const { rom } = makeSyntheticTitleRom()
  const result = readTitleScreen(rom, EMERALD_US_TITLE_SCREEN_PROFILE)
  if (!result.model) throw new Error(result.issues.map((issue) => issue.detail).join('\n'))
  return draftFromTitleScreen(result.model)
}

function pixel(frame: ReturnType<typeof composeTitleScreen>, x: number, y: number): number[] {
  return [...frame.rgba.subarray((y * frame.width + x) * 4, (y * frame.width + x) * 4 + 4)]
}

function textMap(entry: number): Uint8Array {
  const bytes = new Uint8Array(0x800)
  for (let cell = 0; cell < 32 * 32; cell += 1) {
    bytes[cell * 2] = entry & 0xff
    bytes[cell * 2 + 1] = entry >>> 8
  }
  return bytes
}

describe('the stock title timeline', () => {
  it('matches task and sprite callback boundaries', () => {
    expect(titleScreenTimelineStateAt(0)).toMatchObject({
      phase: 'logo',
      logoSourceY: -32,
      shineSprites: [{ centerX: 4, centerY: 68 }]
    })
    expect(titleScreenTimelineStateAt(80).shineSprites.map((shine) => shine.centerX)).toEqual([
      8, -72
    ])
    expect(titleScreenTimelineStateAt(192).shineSprites.map((shine) => shine.centerX)).toEqual([4])
    expect(titleScreenTimelineStateAt(255).phase).toBe('logo')
    expect(titleScreenTimelineStateAt(256)).toMatchObject({
      phase: 'version',
      versionCenterY: 3,
      versionBlendA: 0,
      versionBlendB: 16,
      logoSourceY: -32
    })
    expect(titleScreenTimelineStateAt(319)).toMatchObject({
      versionCenterY: 66,
      versionBlendA: 16,
      versionBlendB: 0,
      logoSourceY: -1
    })
    expect(titleScreenTimelineStateAt(320).logoSourceY).toBe(0)
    expect(titleScreenTimelineStateAt(400).phase).toBe('version')
    expect(titleScreenTimelineStateAt(401)).toMatchObject({
      phase: 'final',
      promptVisible: false,
      cloudScrollY: 0
    })
    expect(titleScreenTimelineStateAt(416).promptVisible).toBe(true)
    expect(titleScreenTimelineStateAt(432).promptVisible).toBe(false)
    expect(TITLE_SCREEN_FINAL_PHASE_FRAME).toBe(401)
  })

  it('uses the exact fixed scanline wave and ready scroll cadence', () => {
    const state = titleScreenTimelineStateAt(401)
    const firstCycle = Array.from({ length: 64 }, (_, y) =>
      titleScreenCloudWaveOffsetAt(y, { cloudWavePhase: 0 })
    )
    expect(firstCycle).toEqual([
      0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 4, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 1, 1, 1, 0,
      0, 0, 0, 0, -1, -1, -1, -2, -2, -2, -3, -3, -3, -3, -3, -3, -3, -4, -3, -3, -3, -3, -3, -3,
      -3, -2, -2, -2, -1, -1, -1, 0, 0
    ])
    expect(titleScreenCloudWaveOffsetAt(0, state)).toBe(firstCycle[401 & 63])
    expect(titleScreenTimelineStateAt(403).cloudScrollY).toBe(0)
    expect(titleScreenTimelineStateAt(404).cloudScrollY).toBe(1)
    expect(titleScreenTimelineStateAt(407).cloudScrollY).toBe(1)
    expect(titleScreenTimelineStateAt(408).cloudScrollY).toBe(2)
  })

  it('matches the cardinal RGB5 values of the marking pulse', () => {
    const channels = (color: number): number[] => [
      color & 31,
      (color >>> 5) & 31,
      (color >>> 10) & 31
    ]
    expect(channels(legendaryMarkingColorAt(0))).toEqual([0, 9, 12])
    expect(channels(legendaryMarkingColorAt(64))).toEqual([16, 20, 12])
    expect(channels(legendaryMarkingColorAt(128))).toEqual([31, 31, 12])
    expect(channels(legendaryMarkingColorAt(192))).toEqual([16, 20, 12])
    expect(channels(legendaryMarkingColorAt(4))).toEqual([1, 10, 12])
    expect(channels(legendaryMarkingColorAt(68))).toEqual([18, 22, 12])
  })

  it('matches the shine backdrop controllers and their green flashes', () => {
    const gray = (value: number): number => value | (value << 5) | (value << 10)
    const greenFlash = 24 | (31 << 5) | (12 << 10)

    expect(titleScreenBackdropColorAt(67)).toBeNull()
    expect(titleScreenBackdropColorAt(68)).toBe(0)
    expect(titleScreenBackdropColorAt(79)).toBe(0)
    expect(titleScreenBackdropColorAt(80)).toBe(gray(2))
    expect(titleScreenBackdropColorAt(94)).toBe(gray(30))
    expect(titleScreenBackdropColorAt(95)).toBe(gray(31))
    expect(titleScreenBackdropColorAt(109)).toBe(gray(31))
    expect(titleScreenBackdropColorAt(110)).toBe(gray(29))
    expect(titleScreenBackdropColorAt(112)).toBe(gray(25))
    expect(titleScreenBackdropColorAt(113)).toBe(greenFlash)
    expect(titleScreenBackdropColorAt(116)).toBe(greenFlash)
    expect(titleScreenBackdropColorAt(117)).toBe(gray(15))
    expect(titleScreenBackdropColorAt(147)).toBe(0)
    expect(titleScreenBackdropColorAt(148)).toBe(0)
    expect(titleScreenBackdropColorAt(192)).toBe(gray(2))
    expect(titleScreenBackdropColorAt(225)).toBe(greenFlash)
    expect(titleScreenBackdropColorAt(228)).toBe(greenFlash)
    expect(titleScreenBackdropColorAt(229)).toBe(gray(15))
    expect(titleScreenBackdropColorAt(260)).toBe(0)
  })
})

describe('composeTitleScreen', () => {
  it('uses the ROM backdrop before the first reset, then the runtime shine colour', () => {
    let draft = blankDraft()
    const palette = new Uint16Array(240)
    palette[0] = 0x001f
    draft = withTitlePaletteReplacement(draft, 'combined', palette)
    const layers = {
      rayquaza: false,
      clouds: false,
      pokemonLogo: false,
      emeraldVersion: false,
      prompt: false,
      copyright: false,
      shine: false
    } as const

    expect(
      pixel(composeTitleScreen(draft, { state: titleScreenTimelineStateAt(67), layers }), 0, 0)
    ).toEqual([255, 0, 0, 255])
    expect(
      pixel(composeTitleScreen(draft, { state: titleScreenTimelineStateAt(68), layers }), 0, 0)
    ).toEqual([0, 0, 0, 255])
    expect(
      pixel(composeTitleScreen(draft, { state: titleScreenTimelineStateAt(80), layers }), 0, 0)
    ).toEqual([scaleFiveBit(2), scaleFiveBit(2), scaleFiveBit(2), 255])
    expect(
      pixel(composeTitleScreen(draft, { state: titleScreenTimelineStateAt(113), layers }), 0, 0)
    ).toEqual([scaleFiveBit(24), 255, scaleFiveBit(12), 255])
  })

  it('renders RGB5 cloud blending, logo priority, and affine no-wrap', () => {
    let draft = blankDraft()
    const palette = new Uint16Array(240)
    palette[1] = 0x03e0 // logo green
    palette[14 * 16 + 1] = 0x001f // ray red
    palette[14 * 16 + 2] = 0x7c00 // cloud blue
    draft = withTitlePaletteReplacement(draft, 'combined', palette)
    draft = withTitleTilePixels(draft, 'rayquaza', 0, new Uint8Array(64).fill(1))
    draft = withTitleTilePixels(draft, 'clouds', 0, new Uint8Array(64).fill(2))
    draft = withTitleTilePixels(draft, 'pokemonLogo', 0, new Uint8Array(64).fill(1))
    draft = withTitleTilemapReplacement(draft, 'rayquaza', textMap(0xe000))
    draft = withTitleTilemapReplacement(draft, 'clouds', textMap(0xe000))

    const frame = composeTitleScreen(draft, {
      state: titleScreenTimelineStateAt(416),
      layers: {
        emeraldVersion: false,
        prompt: false,
        copyright: false,
        shine: false
      }
    })
    expect(frame).toMatchObject({ width: 240, height: 160 })
    expect(frame.rgba).toHaveLength(240 * 160 * 4)
    // Before screen X 29, the non-wrapping affine logo is transparent.
    expect(pixel(frame, 28, 0)).toEqual([scaleFiveBit(29), 0, scaleFiveBit(11), 255])
    // Source column zero begins at X 29 and the priority-1 logo replaces both lower BGs.
    expect(pixel(frame, 29, 0)).toEqual([0, 255, 0, 255])

    const rayOnly = composeTitleScreen(draft, {
      state: titleScreenTimelineStateAt(416),
      layers: {
        clouds: false,
        pokemonLogo: false,
        emeraldVersion: false,
        prompt: false,
        copyright: false,
        shine: false
      }
    })
    expect(pixel(rayOnly, 0, 0)).toEqual([255, 0, 0, 255])
  })

  it('places both five-part banners at x 48 with their exact tile runs', () => {
    let draft = blankDraft()
    const promptPalette = new Uint16Array(16)
    promptPalette[1] = 0x7fff
    draft = withTitlePaletteReplacement(draft, 'prompt', promptPalette)
    draft = withTitleTilePixels(draft, 'pressStartCopyright', 1, new Uint8Array(64).fill(1))
    draft = withTitleTilePixels(draft, 'pressStartCopyright', 21, new Uint8Array(64).fill(1))
    const state = titleScreenTimelineStateAt(416)
    const frame = composeTitleScreen(draft, {
      state,
      layers: {
        rayquaza: false,
        clouds: false,
        pokemonLogo: false,
        emeraldVersion: false,
        prompt: true,
        copyright: true,
        shine: false
      }
    })

    expect(pixel(frame, 47, 104)).toEqual([0, 0, 0, 255])
    expect(pixel(frame, 48, 104)).toEqual([255, 255, 255, 255])
    expect(pixel(frame, 55, 104)).toEqual([255, 255, 255, 255])
    expect(pixel(frame, 56, 104)).toEqual([0, 0, 0, 255])
    expect(pixel(frame, 47, 144)).toEqual([0, 0, 0, 255])
    expect(pixel(frame, 48, 144)).toEqual([255, 255, 255, 255])
    expect(pixel(frame, 55, 144)).toEqual([255, 255, 255, 255])
    expect(pixel(frame, 56, 144)).toEqual([0, 0, 0, 255])
  })

  it('orders the two 8bpp version halves at x 66 and x 130', () => {
    let draft = blankDraft()
    const versionPalette = new Uint16Array(16)
    versionPalette[1] = 0x001f
    versionPalette[2] = 0x7c00
    draft = withTitlePaletteReplacement(draft, 'version', versionPalette)
    draft = applyTitleScreenEdits(draft, [
      {
        kind: 'tile-pixels',
        assetId: 'emeraldVersion',
        tile: 0,
        pixels: new Uint8Array(64).fill(1)
      },
      {
        kind: 'tile-pixels',
        assetId: 'emeraldVersion',
        tile: 32,
        pixels: new Uint8Array(64).fill(2)
      }
    ])
    const frame = composeTitleScreen(draft, {
      state: titleScreenTimelineStateAt(416),
      layers: {
        rayquaza: false,
        clouds: false,
        pokemonLogo: false,
        emeraldVersion: true,
        prompt: false,
        copyright: false,
        shine: false
      }
    })
    expect(pixel(frame, 65, 50)).toEqual([0, 0, 0, 255])
    expect(pixel(frame, 66, 50)).toEqual([255, 0, 0, 255])
    expect(pixel(frame, 130, 50)).toEqual([0, 0, 255, 255])
  })
})
