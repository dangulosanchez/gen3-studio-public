import { encodeBgr555 } from '@gen3/gba-graphics/color'
import { describe, expect, it } from 'vitest'
import {
  TRAINER_EFFECT_RAMPS,
  TRAINER_SKIN_RAMPS,
  compileTrainerPortrait,
  normalizeTrainerBackground,
  opaquePixelBounds
} from './trainer-image-import'

describe('trainer concept-art import', () => {
  it('removes only edge-connected background pixels', () => {
    const width = 5
    const height = 5
    const rgba = new Uint8Array(width * height * 4)
    for (let pixel = 0; pixel < width * height; pixel += 1) rgba[pixel * 4 + 3] = 255

    // A red ring encloses a black pixel. A global top-left key would erase the
    // center; edge flood-fill must preserve it as an intentional dark detail.
    for (let y = 1; y <= 3; y += 1) {
      for (let x = 1; x <= 3; x += 1) {
        if (x === 2 && y === 2) continue
        const at = (y * width + x) * 4
        rgba[at] = 200
      }
    }

    const result = normalizeTrainerBackground(rgba, width, height, true)
    expect(result.method).toBe('edge-key')
    expect(result.rgba[3]).toBe(0)
    expect(result.rgba[(2 * width + 2) * 4 + 3]).toBe(255)
  })

  it('trusts meaningful source alpha instead of chroma-keying opaque black', () => {
    const rgba = new Uint8Array(3 * 3 * 4)
    for (let pixel = 0; pixel < 9; pixel += 1) rgba[pixel * 4 + 3] = 255
    rgba[3] = 0

    const result = normalizeTrainerBackground(rgba, 3, 3, true)
    expect(result.method).toBe('source-alpha')
    expect(result.rgba[(1 * 3 + 1) * 4 + 3]).toBe(255)
  })

  it('measures the opaque subject', () => {
    const rgba = new Uint8Array(8 * 8 * 4)
    for (let y = 2; y <= 6; y += 1) {
      for (let x = 1; x <= 4; x += 1) rgba[(y * 8 + x) * 4 + 3] = 255
    }
    expect(opaquePixelBounds(rgba, 8, 8)).toEqual({ x: 1, y: 2, width: 4, height: 5 })
  })

  it('reserves Emerald skin, effect, white, and black slots', () => {
    const rgba = new Uint8Array(64 * 64 * 4)
    for (let y = 16; y < 48; y += 1) {
      for (let x = 20; x < 44; x += 1) {
        const at = (y * 64 + x) * 4
        if (x < 32) rgba.set([225, 170, 135, 255], at)
        else rgba.set([180, 49, 255, 255], at)
      }
    }

    const result = compileTrainerPortrait(rgba, {
      skinProfile: 'classic',
      effectTheme: 'ghost',
      addElectricArcs: false
    })
    expect(result.colors.slice(1, 5)).toEqual(TRAINER_SKIN_RAMPS.classic)
    expect(result.colors.slice(5, 9)).toEqual(TRAINER_EFFECT_RAMPS.ghost)
    expect(result.colors[14]).toBe(0x7fff)
    expect(result.colors[15]).toBe(0)
    expect(result.report.effectPixels).toBeGreaterThan(0)
    expect(result.indices.every((index) => index >= 0 && index <= 15)).toBe(true)
  })

  it("uses Lucy's three-tone face ramp and gives the freed slot back to the artwork", () => {
    const rgba = new Uint8Array(64 * 64 * 4)
    for (let y = 12; y < 52; y += 1) {
      for (let x = 16; x < 48; x += 1) {
        const at = (y * 64 + x) * 4
        rgba.set(x < 32 ? [238, 180, 148, 255] : [74, 57, 98, 255], at)
      }
    }

    const result = compileTrainerPortrait(rgba, {
      skinProfile: 'emerald-three-tone',
      effectTheme: 'none',
      addElectricArcs: false
    })
    expect(result.colors.slice(1, 4)).toEqual(TRAINER_SKIN_RAMPS['emerald-three-tone'])
    expect(result.colors[4]).not.toBeNull()
    expect(result.colors[14]).toBe(0x7fff)
    expect(result.colors[15]).toBe(0)
    for (let y = 12; y < 52; y += 1) {
      for (let x = 16; x < 32; x += 1) {
        expect(result.indices[y * 64 + x]).toBeGreaterThanOrEqual(1)
        expect(result.indices[y * 64 + x]).toBeLessThanOrEqual(3)
      }
    }
  })

  it('can add palette-native electric arcs outside the source silhouette', () => {
    const rgba = new Uint8Array(64 * 64 * 4)
    for (let y = 10; y < 58; y += 1) {
      for (let x = 24; x < 40; x += 1) rgba.set([90, 80, 70, 255], (y * 64 + x) * 4)
    }

    const withoutArcs = compileTrainerPortrait(rgba, {
      skinProfile: 'warm',
      effectTheme: 'electric',
      addElectricArcs: false
    })
    const withArcs = compileTrainerPortrait(rgba, {
      skinProfile: 'warm',
      effectTheme: 'electric',
      addElectricArcs: true
    })
    expect(withArcs.report.effectPixels).toBeGreaterThan(withoutArcs.report.effectPixels)
    expect(withArcs.indices.some((index, at) => index !== 0 && rgba[at * 4 + 3] === 0)).toBe(true)
  })

  it('keeps warm cloth out of the skin tones when told which pixels are skin', () => {
    const rgba = new Uint8Array(64 * 64 * 4)
    const skinMask = new Uint8Array(64 * 64)
    const fill = (top: number, bottom: number, colour: readonly number[], skin: boolean): void => {
      for (let y = top; y <= bottom; y += 1) {
        for (let x = 20; x <= 40; x += 1) {
          rgba.set([...colour, 255], (y * 64 + x) * 4)
          skinMask[y * 64 + x] = skin ? 1 : 0
        }
      }
    }
    // Ginger hair in three shades over a face: every one of them is skin-warm.
    fill(4, 9, [255, 190, 115], false)
    fill(10, 15, [240, 150, 80], false)
    fill(16, 19, [200, 110, 55], false)
    fill(20, 30, [248, 216, 200], true)
    const options = {
      skinProfile: 'emerald-three-tone',
      effectTheme: 'none',
      addElectricArcs: false
    } as const

    // Guessing from colour folds the hair into the three skin slots.
    const guessed = compileTrainerPortrait(rgba, options)
    expect(guessed.indices[6 * 64 + 30]).toBeLessThanOrEqual(3)

    const told = compileTrainerPortrait(rgba, options, skinMask)
    const hair = [told.indices[6 * 64 + 30], told.indices[12 * 64 + 30], told.indices[18 * 64 + 30]]
    expect(hair.every((slot) => slot > 3)).toBe(true)
    expect(new Set(hair).size).toBe(3)
    expect(told.indices[25 * 64 + 30]).toBeLessThanOrEqual(3)
  })

  it('gives cloth only colours that are really in the art, and keeps a small bright detail its hue', () => {
    const rgba = new Uint8Array(64 * 64 * 4)
    const skinMask = new Uint8Array(64 * 64)
    const colours = new Set<number>()
    const fill = (
      left: number,
      top: number,
      right: number,
      bottom: number,
      colour: readonly number[]
    ): void => {
      colours.add(encodeBgr555(colour[0]!, colour[1]!, colour[2]!))
      for (let y = top; y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) rgba.set([...colour, 255], (y * 64 + x) * 4)
      }
    }
    // Fourteen cloth colours for ten free slots: seven hues, a light and a
    // dark shade of each, and a small pink ball beside a large orange coat.
    const hues = [
      [255, 140, 40],
      [60, 90, 200],
      [70, 160, 80],
      [150, 70, 180],
      [200, 200, 60],
      [60, 170, 180],
      [120, 80, 50]
    ]
    hues.forEach(([red, green, blue], row) => {
      fill(2, row * 8, 30, row * 8 + 3, [red!, green!, blue!])
      fill(2, row * 8 + 4, 30, row * 8 + 7, [red! * 0.7, green! * 0.7, blue! * 0.7].map(Math.round))
    })
    fill(40, 4, 44, 8, [255, 130, 190])
    const result = compileTrainerPortrait(
      rgba,
      { skinProfile: 'emerald-three-tone', effectTheme: 'none', addElectricArcs: false },
      skinMask
    )
    const used = new Set(result.indices.filter((slot) => slot >= 4 && slot <= 13))
    for (const slot of used) expect(colours.has(result.colors[slot]!)).toBe(true)
    // The ball is still pink: more red than green, and more blue than the coat has.
    const ball = result.colors[result.indices[6 * 64 + 42]!]!
    expect(ball & 31).toBeGreaterThan((ball >> 5) & 31)
    expect((ball >> 10) & 31).toBeGreaterThan(15)
    // Nothing that is cloth sits in the three skin tones.
    expect(result.indices.some((slot) => slot >= 1 && slot <= 3)).toBe(false)
  })

  it('keeps every cloth colour while there are slots, and over budget merges what shows least', () => {
    const options = {
      skinProfile: 'emerald-three-tone',
      effectTheme: 'none',
      addElectricArcs: false
    } as const
    const skinMask = new Uint8Array(64 * 64)
    const build = (extra: boolean): Uint8Array => {
      const rgba = new Uint8Array(64 * 64 * 4)
      const fill = (
        left: number,
        top: number,
        right: number,
        bottom: number,
        colour: number[]
      ): void => {
        for (let y = top; y <= bottom; y += 1) {
          for (let x = left; x <= right; x += 1) rgba.set([...colour, 255], (y * 64 + x) * 4)
        }
      }
      // Nine well-separated cloth colours in big patches.
      const patches = [
        [200, 40, 40],
        [40, 60, 200],
        [60, 170, 70],
        [150, 70, 180],
        [210, 200, 60],
        [60, 170, 180],
        [120, 80, 50],
        [240, 150, 200],
        [130, 130, 130]
      ]
      patches.forEach((colour, row) => fill(2, row * 6, 40, row * 6 + 4, colour))
      // A red ball with a two-pixel shine.
      fill(50, 10, 55, 15, [200, 40, 40])
      fill(51, 11, 52, 11, [255, 150, 120])
      // A near-black and a black, a hundred pixels each.
      fill(44, 30, 53, 39, [0, 0, 0])
      fill(44, 40, 53, 49, extra ? [16, 16, 24] : [0, 0, 0])
      return rgba
    }
    // Eleven cloth colours (with black) fit in twelve slots: nothing merges.
    const fits = build(false)
    const roomy = compileTrainerPortrait(fits, options, skinMask)
    const shine = roomy.colors[roomy.indices[11 * 64 + 51]!]!
    expect(shine).toBe(encodeBgr555(255, 150, 120))
    // A twelfth colour, near black, is over budget: the near-black goes into
    // black and the two-pixel shine keeps its slot.
    const over = compileTrainerPortrait(build(true), options, skinMask)
    expect(over.colors[over.indices[11 * 64 + 51]!]).toBe(encodeBgr555(255, 150, 120))
    expect(over.indices[45 * 64 + 48]).toBe(15)
  })
})
