import { scaleFiveBit } from '@gen3/gba-graphics/tiles'
import type { TitleScreenDraft } from './draft'

export const TITLE_SCREEN_WIDTH = 240
export const TITLE_SCREEN_HEIGHT = 160
export const TITLE_SCREEN_FINAL_PHASE_FRAME = 401
/** A final-phase frame where Press Start is visible. */
export const DEFAULT_TITLE_SCREEN_PREVIEW_FRAME = TITLE_SCREEN_FINAL_PHASE_FRAME + 15

export interface TitleScreenLayerVisibility {
  readonly rayquaza: boolean
  readonly clouds: boolean
  readonly pokemonLogo: boolean
  readonly emeraldVersion: boolean
  readonly prompt: boolean
  readonly copyright: boolean
  readonly shine: boolean
}

export interface TitleScreenShineState {
  /** Sprite centre, matching CreateSprite's coordinates. */
  readonly centerX: number
  readonly centerY: number
  /** GBA brightness coefficient, 0–16. Retail uses 12. */
  readonly brightness: number
}

/** Everything dynamic that affects one deterministic preview frame. */
export interface TitleScreenTimelineState {
  readonly frame: number
  readonly phase: 'logo' | 'version' | 'final'
  readonly layers: TitleScreenLayerVisibility
  /** BG2 affine reference coordinates in source pixels. */
  readonly logoSourceX: number
  readonly logoSourceY: number
  /** CreateSprite centre coordinate for both 64x32 halves. */
  readonly versionCenterY: number
  /** Independent GBA BLDALPHA coefficients; they need not sum to sixteen. */
  readonly versionBlendA: number
  readonly versionBlendB: number
  /** Convenience ratio for consumers that cannot model independent coefficients. */
  readonly versionAlpha: number
  readonly cloudScrollX: number
  readonly cloudScrollY: number
  /** 0–255 phase used by the four-pixel scanline wave. */
  readonly cloudWavePhase: number
  readonly cloudBlendA: number
  readonly cloudBlendB: number
  readonly promptVisible: boolean
  /**
   * Runtime BG palette entry zero. `null` preserves the ROM colour before the
   * first shine completes; later idle intervals are explicitly black.
   */
  readonly backdropColor: number | null
  /** Runtime replacement for combined BG palette entry 239. */
  readonly legendaryMarkingColor: number
  readonly shineSprites: readonly TitleScreenShineState[]
}

export interface ComposeTitleScreenOptions {
  readonly state?: TitleScreenTimelineState
  readonly layers?: Partial<TitleScreenLayerVisibility>
}

export interface TitleScreenFrame {
  readonly width: typeof TITLE_SCREEN_WIDTH
  readonly height: typeof TITLE_SCREEN_HEIGHT
  readonly rgba: Uint8Array
  readonly state: TitleScreenTimelineState
  readonly layers: TitleScreenLayerVisibility
}

/**
 * Stock Emerald timing measured from the first title task frame after fade-in.
 * Phase 1 lasts 256 frames. The counter reaches zero at frame 400 and the ready
 * phase is entered on the next task tick, frame 401. The
 * final phase scrolls clouds, blinks the prompt, and pulses palette entry 239.
 */
export function titleScreenTimelineStateAt(frame: number): TitleScreenTimelineState {
  const at = Math.max(0, Math.floor(Number.isFinite(frame) ? frame : 0))
  const phase: TitleScreenTimelineState['phase'] =
    at < 256 ? 'logo' : at < TITLE_SCREEN_FINAL_PHASE_FRAME ? 'version' : 'final'
  const versionFrame = Math.max(0, at - 256)
  const finalFrame = Math.max(0, at - TITLE_SCREEN_FINAL_PHASE_FRAME)
  const versionBlend = versionBlendAt(versionFrame, phase)
  const layers: TitleScreenLayerVisibility = {
    rayquaza: phase === 'final',
    clouds: phase === 'final',
    pokemonLogo: true,
    emeraldVersion: phase !== 'logo',
    prompt: phase === 'final',
    copyright: phase === 'final',
    shine: phase === 'logo'
  }

  return {
    frame: at,
    phase,
    layers,
    logoSourceX: -29,
    logoSourceY:
      phase === 'logo'
        ? -32
        : phase === 'version'
          ? Math.min(0, -32 + Math.floor(versionFrame / 2))
          : 0,
    versionCenterY: phase === 'logo' ? 2 : Math.min(66, 3 + versionFrame),
    versionBlendA: versionBlend.source,
    versionBlendB: versionBlend.destination,
    versionAlpha: versionBlend.source / 16,
    cloudScrollX: 0,
    cloudScrollY: Math.floor((finalFrame + 1) / 4),
    cloudWavePhase: at & 63,
    cloudBlendA: 6,
    cloudBlendB: 15,
    promptVisible: ((finalFrame + 1) & 16) !== 0,
    backdropColor: titleScreenBackdropColorAt(at),
    legendaryMarkingColor: legendaryMarkingColorAt(finalFrame),
    shineSprites: phase === 'logo' ? shineSpritesAt(at) : []
  }
}

/** Final-phase cosine pulse used for Rayquaza's palette index 15 marking. */
export function legendaryMarkingColorAt(finalPhaseFrame: number): number {
  const frame = Math.max(0, Math.floor(finalPhaseFrame))
  const quantized = (frame - (frame % 4)) & 0xff
  // Exact gSineTable samples for Cos(4n), avoiding host floating-point drift.
  const cosineQ8 = LEGENDARY_COSINE_Q8[quantized >>> 2]
  const intensityQ8 = ((128 * cosineQ8) >> 8) + 128
  const red = 31 - Math.trunc((intensityQ8 * 31) / 256)
  const green = 31 - Math.trunc((intensityQ8 * 22) / 256)
  const blue = 12
  return red | (green << 5) | (blue << 10)
}

/**
 * Palette-zero choreography driven by the three retail shine callbacks.
 *
 * The initial no-colour pass leaves the ROM value alone until it exits at tick
 * 68, when the shared destroy path resets it to black. The invisible backdrop
 * controllers created at ticks 80 and 192 brighten/darken in RGB5 and flash
 * green while their pre-movement X coordinate is 132–144.
 */
export function titleScreenBackdropColorAt(frame: number): number | null {
  const at = Math.max(0, Math.floor(Number.isFinite(frame) ? frame : 0))
  if (at < 68) return null
  if (at >= 80 && at < 148) return shineBackdropControllerColor(at - 80)
  if (at >= 192 && at < 260) return shineBackdropControllerColor(at - 192)
  return 0
}

/** Exact signed BG1 horizontal offset for one visible scanline. */
export function titleScreenCloudWaveOffsetAt(
  scanline: number,
  state: Pick<TitleScreenTimelineState, 'cloudWavePhase'>
): number {
  return CLOUD_WAVE[(Math.floor(scanline) + state.cloudWavePhase) & 63]
}

/**
 * Composes Mode 1's three backgrounds and title sprites at 240x160.
 *
 * The calculation stays in five-bit channels through alpha blending and
 * brightening, matching GBA rounding more closely than blending expanded CSS
 * colours. Layer overrides support solo/mute controls without changing timing.
 */
export function composeTitleScreen(
  draft: TitleScreenDraft,
  options: ComposeTitleScreenOptions = {}
): TitleScreenFrame {
  const state = options.state ?? titleScreenTimelineStateAt(DEFAULT_TITLE_SCREEN_PREVIEW_FRAME)
  const layers: TitleScreenLayerVisibility = { ...state.layers, ...options.layers }
  const combined = draft.palettes.combined.slice()
  if (combined.length > 239) combined[239] = state.legendaryMarkingColor & 0x7fff

  const channels = new Uint8Array(TITLE_SCREEN_WIDTH * TITLE_SCREEN_HEIGHT * 3)
  const backdrop = color5(state.backdropColor ?? combined[0] ?? 0)
  fill(channels, backdrop)

  if (layers.rayquaza) {
    drawTextBackground(
      channels,
      draft.assets.rayquaza,
      draft.tilemaps.rayquaza,
      combined,
      0,
      0,
      0,
      false,
      state
    )
  }
  if (layers.clouds) {
    drawTextBackground(
      channels,
      draft.assets.clouds,
      draft.tilemaps.clouds,
      combined,
      state.cloudScrollX,
      state.cloudScrollY,
      state.cloudWavePhase,
      true,
      state
    )
  }

  const logoOpaque = new Uint8Array(TITLE_SCREEN_WIDTH * TITLE_SCREEN_HEIGHT)
  if (layers.pokemonLogo) {
    drawAffineLogo(channels, logoOpaque, draft, combined, state)
  }
  if (layers.shine && state.shineSprites.length > 0) {
    applyLogoShine(channels, logoOpaque, draft.assets.shine, state.shineSprites)
  }

  if (layers.emeraldVersion && state.versionAlpha > 0) {
    const top = Math.round(state.versionCenterY - 16)
    drawSpriteTiles(
      channels,
      draft.assets.emeraldVersion,
      8,
      0,
      8,
      4,
      66,
      top,
      draft.palettes.version,
      state.versionBlendA,
      state.versionBlendB
    )
    drawSpriteTiles(
      channels,
      draft.assets.emeraldVersion,
      8,
      32,
      8,
      4,
      130,
      top,
      draft.palettes.version,
      state.versionBlendA,
      state.versionBlendB
    )
  }

  if (layers.prompt && state.promptVisible) {
    drawFivePartBanner(channels, draft, 0, 48, 104)
  }
  if (layers.copyright) {
    drawFivePartBanner(channels, draft, 5, 48, 144)
  }

  const rgba = new Uint8Array(TITLE_SCREEN_WIDTH * TITLE_SCREEN_HEIGHT * 4)
  for (let pixel = 0; pixel < TITLE_SCREEN_WIDTH * TITLE_SCREEN_HEIGHT; pixel += 1) {
    rgba[pixel * 4] = scaleFiveBit(channels[pixel * 3])
    rgba[pixel * 4 + 1] = scaleFiveBit(channels[pixel * 3 + 1])
    rgba[pixel * 4 + 2] = scaleFiveBit(channels[pixel * 3 + 2])
    rgba[pixel * 4 + 3] = 255
  }
  return { width: TITLE_SCREEN_WIDTH, height: TITLE_SCREEN_HEIGHT, rgba, state, layers }
}

function shineSpritesAt(frame: number): readonly TitleScreenShineState[] {
  const sprites: TitleScreenShineState[] = []
  addShine(sprites, frame, 0, 0, 4)
  // Counter 256 reaches 176 after eighty frames: two fast OBJ-window sprites.
  addShine(sprites, frame, 80, 0, 8)
  addShine(sprites, frame, 80, -80, 8)
  // Counter 64 is reached at frame 192: one regular-speed pass.
  addShine(sprites, frame, 192, 0, 4)
  return sprites
}

function addShine(
  output: TitleScreenShineState[],
  frame: number,
  start: number,
  initialX: number,
  speed: number
): void {
  const age = frame - start
  if (age < 0) return
  const centerX = initialX + (age + 1) * speed
  if (centerX >= TITLE_SCREEN_WIDTH + 32) return
  output.push({ centerX, centerY: 68, brightness: 12 })
}

function drawTextBackground(
  channels: Uint8Array,
  tiles: Uint8Array,
  tilemap: Uint8Array,
  palette: Uint16Array,
  scrollX: number,
  scrollY: number,
  wavePhase: number,
  blend: boolean,
  state: TitleScreenTimelineState
): void {
  for (let screenY = 0; screenY < TITLE_SCREEN_HEIGHT; screenY += 1) {
    const wave = blend ? titleScreenCloudWaveOffsetAt(screenY, { cloudWavePhase: wavePhase }) : 0
    const sourceY = positiveModulo(screenY + scrollY, 256)
    for (let screenX = 0; screenX < TITLE_SCREEN_WIDTH; screenX += 1) {
      const sourceX = positiveModulo(screenX + scrollX + wave, 256)
      const mapCell = (sourceY >>> 3) * 32 + (sourceX >>> 3)
      const mapOffset = mapCell * 2
      const raw = (tilemap[mapOffset] ?? 0) | ((tilemap[mapOffset + 1] ?? 0) << 8)
      const tile = raw & 0x03ff
      let pixelX = sourceX & 7
      let pixelY = sourceY & 7
      if (raw & 0x0400) pixelX = 7 - pixelX
      if (raw & 0x0800) pixelY = 7 - pixelY
      const byte = tiles[tile * 32 + pixelY * 4 + (pixelX >>> 1)] ?? 0
      const localIndex = pixelX & 1 ? byte >>> 4 : byte & 0x0f
      if (localIndex === 0) continue
      const paletteIndex = ((raw >>> 12) & 0x0f) * 16 + localIndex
      const source = color5(palette[paletteIndex] ?? 0)
      const destination = (screenY * TITLE_SCREEN_WIDTH + screenX) * 3
      if (blend) blendInto(channels, destination, source, state.cloudBlendA, state.cloudBlendB)
      else put(channels, destination, source)
    }
  }
}

function drawAffineLogo(
  channels: Uint8Array,
  opaque: Uint8Array,
  draft: TitleScreenDraft,
  palette: Uint16Array,
  state: TitleScreenTimelineState
): void {
  const tiles = draft.assets.pokemonLogo
  const tilemap = draft.tilemaps.pokemonLogo
  for (let screenY = 0; screenY < TITLE_SCREEN_HEIGHT; screenY += 1) {
    const sourceY = screenY + state.logoSourceY
    if (sourceY < 0 || sourceY >= 256) continue
    for (let screenX = 0; screenX < TITLE_SCREEN_WIDTH; screenX += 1) {
      const sourceX = screenX + state.logoSourceX
      // BG2CNT does not set affine overflow wrap, so out-of-range samples are transparent.
      if (sourceX < 0 || sourceX >= 256) continue
      const tile = tilemap[(sourceY >>> 3) * 32 + (sourceX >>> 3)] ?? 0
      const index = tiles[tile * 64 + (sourceY & 7) * 8 + (sourceX & 7)] ?? 0
      if (index === 0) continue
      const pixel = screenY * TITLE_SCREEN_WIDTH + screenX
      opaque[pixel] = 1
      put(channels, pixel * 3, color5(palette[index] ?? 0))
    }
  }
}

function applyLogoShine(
  channels: Uint8Array,
  logoOpaque: Uint8Array,
  shineTiles: Uint8Array,
  sprites: readonly TitleScreenShineState[]
): void {
  for (const sprite of sprites) {
    const left = Math.round(sprite.centerX - 32)
    const top = Math.round(sprite.centerY - 32)
    for (let y = 0; y < 64; y += 1) {
      const screenY = top + y
      if (screenY < 0 || screenY >= TITLE_SCREEN_HEIGHT) continue
      for (let x = 0; x < 64; x += 1) {
        const screenX = left + x
        if (screenX < 0 || screenX >= TITLE_SCREEN_WIDTH) continue
        const tile = (y >>> 3) * 8 + (x >>> 3)
        const inTile = (y & 7) * 8 + (x & 7)
        const packed = shineTiles[tile * 32 + (inTile >>> 1)] ?? 0
        const index = inTile & 1 ? packed >>> 4 : packed & 0x0f
        const pixel = screenY * TITLE_SCREEN_WIDTH + screenX
        if (index === 0 || logoOpaque[pixel] === 0) continue
        const destination = pixel * 3
        const amount = Math.min(16, Math.max(0, sprite.brightness))
        channels[destination] += ((31 - channels[destination]) * amount) >> 4
        channels[destination + 1] += ((31 - channels[destination + 1]) * amount) >> 4
        channels[destination + 2] += ((31 - channels[destination + 2]) * amount) >> 4
      }
    }
  }
}

function drawFivePartBanner(
  channels: Uint8Array,
  draft: TitleScreenDraft,
  firstFrame: number,
  left: number,
  top: number
): void {
  for (let part = 0; part < 5; part += 1) {
    // Retail animation offsets are 1, 5, …, 37. Each frame is four 4bpp tiles.
    const tileStart = 1 + (firstFrame + part) * 4
    drawSpriteTiles(
      channels,
      draft.assets.pressStartCopyright,
      4,
      tileStart,
      4,
      1,
      left + part * 32,
      top,
      draft.palettes.prompt,
      16,
      0
    )
  }
}

function drawSpriteTiles(
  channels: Uint8Array,
  tiles: Uint8Array,
  bpp: 4 | 8,
  firstTile: number,
  widthTiles: number,
  heightTiles: number,
  left: number,
  top: number,
  palette: Uint16Array,
  sourceWeight: number,
  destinationWeight: number
): void {
  for (let y = 0; y < heightTiles * 8; y += 1) {
    const screenY = top + y
    if (screenY < 0 || screenY >= TITLE_SCREEN_HEIGHT) continue
    for (let x = 0; x < widthTiles * 8; x += 1) {
      const screenX = left + x
      if (screenX < 0 || screenX >= TITLE_SCREEN_WIDTH) continue
      const tile = firstTile + (y >>> 3) * widthTiles + (x >>> 3)
      const inTile = (y & 7) * 8 + (x & 7)
      let index: number
      if (bpp === 8) {
        index = tiles[tile * 64 + inTile] ?? 0
      } else {
        const packed = tiles[tile * 32 + (inTile >>> 1)] ?? 0
        index = inTile & 1 ? packed >>> 4 : packed & 0x0f
      }
      if (index === 0) continue
      const source = color5(palette[index] ?? 0)
      const destination = (screenY * TITLE_SCREEN_WIDTH + screenX) * 3
      if (sourceWeight >= 16 && destinationWeight === 0) put(channels, destination, source)
      else blendInto(channels, destination, source, sourceWeight, destinationWeight)
    }
  }
}

interface Color5 {
  readonly red: number
  readonly green: number
  readonly blue: number
}

function color5(value: number): Color5 {
  return {
    red: value & 0x1f,
    green: (value >>> 5) & 0x1f,
    blue: (value >>> 10) & 0x1f
  }
}

function fill(channels: Uint8Array, color: Color5): void {
  for (let pixel = 0; pixel < TITLE_SCREEN_WIDTH * TITLE_SCREEN_HEIGHT; pixel += 1) {
    put(channels, pixel * 3, color)
  }
}

function put(channels: Uint8Array, destination: number, color: Color5): void {
  channels[destination] = color.red
  channels[destination + 1] = color.green
  channels[destination + 2] = color.blue
}

function blendInto(
  channels: Uint8Array,
  destination: number,
  source: Color5,
  sourceWeight: number,
  destinationWeight: number
): void {
  channels[destination] = Math.min(
    31,
    (source.red * sourceWeight + channels[destination] * destinationWeight) >> 4
  )
  channels[destination + 1] = Math.min(
    31,
    (source.green * sourceWeight + channels[destination + 1] * destinationWeight) >> 4
  )
  channels[destination + 2] = Math.min(
    31,
    (source.blue * sourceWeight + channels[destination + 2] * destinationWeight) >> 4
  )
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor
}

function versionBlendAt(
  versionFrame: number,
  phase: TitleScreenTimelineState['phase']
): { readonly source: number; readonly destination: number } {
  if (phase === 'logo') return { source: 0, destination: 16 }
  if (phase === 'final') return { source: 16, destination: 0 }
  const index = Math.max(0, 63 - versionFrame)
  if (index >= 32) return { source: 0, destination: 16 }
  if (index >= 16) return { source: 31 - index, destination: 16 }
  return { source: 16, destination: index }
}

function shineBackdropControllerColor(age: number): number {
  const preMovementX = age * 4
  if (preMovementX >= 132 && preMovementX <= 144) return 24 | (31 << 5) | (12 << 10)

  const intensity =
    preMovementX < 120 ? Math.min(31, (age + 1) * 2) : Math.max(0, 31 - (age - 29) * 2)
  return intensity | (intensity << 5) | (intensity << 10)
}

/** Exact Q8.8 gSineTable[(4n + 64) & 255] samples used by the pulse. */
const LEGENDARY_COSINE_Q8 = [
  256, 254, 251, 244, 236, 225, 212, 197, 181, 162, 142, 120, 97, 74, 49, 25, 0, -25, -49, -74, -97,
  -120, -142, -162, -181, -197, -212, -225, -236, -244, -251, -254, -256, -254, -251, -244, -236,
  -225, -212, -197, -181, -162, -142, -120, -97, -74, -49, -25, 0, 25, 49, 74, 97, 120, 142, 162,
  181, 197, 212, 225, 236, 244, 251, 254
] as const

/** Exact 64-scanline wave table produced by Emerald's scanline-effect task. */
const CLOUD_WAVE = [
  0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 4, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 1, 1, 1, 0, 0, 0,
  0, 0, -1, -1, -1, -2, -2, -2, -3, -3, -3, -3, -3, -3, -3, -4, -3, -3, -3, -3, -3, -3, -3, -2, -2,
  -2, -1, -1, -1, 0, 0
] as const
