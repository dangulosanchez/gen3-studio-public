import { encodeBgr555 } from '@gen3/gba-graphics/color'
import { decodeBgr555 } from '@gen3/gba-graphics/tiles'

/**
 * Preparing concept art for Emerald's trainer-portrait OBJ contract.
 *
 * This deliberately happens before the target-neutral tiled importer. A trainer
 * has one global 4bpp palette; asking every 8x8 cell to solve an over-capacity
 * source independently produces legal bytes but inconsistent, usually muddy
 * shading. Here the entire 64x64 portrait receives one semantic palette first.
 */

export type TrainerSkinProfile = 'emerald-three-tone' | 'classic' | 'pale' | 'warm' | 'medium'
export type TrainerEffectTheme = 'none' | 'ghost' | 'electric' | 'ice' | 'fire'

export interface TrainerPortraitImportOptions {
  readonly skinProfile: TrainerSkinProfile
  readonly effectTheme: TrainerEffectTheme
  readonly addElectricArcs: boolean
}

export interface TrainerPortraitImportReport {
  readonly sourceColors: number
  readonly paletteIndicesUsed: number
  readonly skinPixels: number
  readonly effectPixels: number
  readonly meanChannelShift: number
  readonly worstChannelShift: number
}

export interface TrainerPortraitImportResult {
  readonly indices: number[]
  readonly colors: number[]
  readonly report: TrainerPortraitImportReport
}

export interface PixelBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface BackgroundNormalizationResult {
  readonly rgba: Uint8Array
  readonly method: 'source-alpha' | 'edge-key' | 'opaque'
}

export const TRAINER_SKIN_RAMPS: Readonly<Record<TrainerSkinProfile, readonly number[]>> = {
  // Pike Queen Lucy and several other portraits construct readable faces with
  // these three tones plus the shared outline. The free fourth slot matters
  // for concepts whose hat, hair, or clothing carries more identity than an
  // additional one-pixel skin shadow.
  'emerald-three-tone': [0x677f, 0x4add, 0x3638],
  // The four values below occupy slots 1-4 together in 31 audited Emerald
  // portraits. The other profiles are also complete, co-occurring ROM ramps.
  classic: [0x677f, 0x4add, 0x3638, 0x252d],
  pale: [0x679f, 0x4f3e, 0x3a79, 0x214e],
  warm: [0x677f, 0x4a9b, 0x3a19, 0x296f],
  medium: [0x5f3e, 0x4a9b, 0x31f4, 0x18e9]
}

const rgb = (red: number, green: number, blue: number): number => encodeBgr555(red, green, blue)

/** Exact colors sampled from Emerald's battle-animation assets. */
export const TRAINER_EFFECT_RAMPS: Readonly<Record<TrainerEffectTheme, readonly number[]>> = {
  none: [],
  ghost: [rgb(238, 180, 255), rgb(180, 49, 255), rgb(106, 49, 255), rgb(49, 24, 180)],
  electric: [rgb(255, 255, 16), rgb(213, 222, 32), rgb(131, 164, 74)],
  // These are the cyan Blue Flames values rather than Emerald's lavender ice
  // crystal ramp. They read as ice beside dark clothing at trainer scale.
  ice: [rgb(172, 238, 255), rgb(90, 222, 255), rgb(8, 139, 255)],
  fire: [rgb(255, 255, 82), rgb(255, 180, 41), rgb(255, 74, 8), rgb(164, 0, 0)]
}

const WIDTH = 64
const HEIGHT = 64
const TRANSPARENT_COLOR = 0x530e
const WHITE = 0x7fff
const BLACK = 0x0000

/**
 * Uses meaningful source alpha when present. Otherwise it flood-fills only
 * top-left-like pixels connected to an image edge, preserving enclosed black
 * outlines that a global chroma key would erase.
 */
export function normalizeTrainerBackground(
  rgba: Uint8Array,
  width: number,
  height: number,
  removeEdgeBackground: boolean,
  tolerance = 16
): BackgroundNormalizationResult {
  assertRgbaSize(rgba, width, height)
  const next = Uint8Array.from(rgba)
  let transparentPixels = 0
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    if (next[pixel * 4 + 3] < 128) transparentPixels += 1
  }
  if (transparentPixels > 0) return { rgba: next, method: 'source-alpha' }
  if (!removeEdgeBackground) return { rgba: next, method: 'opaque' }

  const [backgroundRed, backgroundGreen, backgroundBlue] = next
  const visited = new Uint8Array(width * height)
  const queue = new Int32Array(width * height)
  let read = 0
  let write = 0

  const enqueue = (pixel: number): void => {
    if (visited[pixel]) return
    const at = pixel * 4
    const distance = Math.max(
      Math.abs(next[at] - backgroundRed),
      Math.abs(next[at + 1] - backgroundGreen),
      Math.abs(next[at + 2] - backgroundBlue)
    )
    if (distance > tolerance) return
    visited[pixel] = 1
    queue[write++] = pixel
  }

  for (let x = 0; x < width; x += 1) {
    enqueue(x)
    enqueue((height - 1) * width + x)
  }
  for (let y = 0; y < height; y += 1) {
    enqueue(y * width)
    enqueue(y * width + width - 1)
  }

  while (read < write) {
    const pixel = queue[read++]
    const x = pixel % width
    const y = Math.floor(pixel / width)
    next[pixel * 4 + 3] = 0
    if (x > 0) enqueue(pixel - 1)
    if (x + 1 < width) enqueue(pixel + 1)
    if (y > 0) enqueue(pixel - width)
    if (y + 1 < height) enqueue(pixel + width)
  }

  return { rgba: next, method: 'edge-key' }
}

export function opaquePixelBounds(
  rgba: Uint8Array,
  width: number,
  height: number,
  alphaThreshold = 128
): PixelBounds | null {
  assertRgbaSize(rgba, width, height)
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (rgba[(y * width + x) * 4 + 3] < alphaThreshold) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
    }
  }
  return right < left
    ? null
    : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/**
 * `skinMask`, when given, says which pixels are skin (1) instead of leaving
 * it to their colour. Concept art has no other witness than colour, but the
 * trainer builder knows: its pixels come from portraits whose skin ramp is
 * marked. Without it, orange hair, khaki trousers and a brown hat all pass
 * the warm-skin gate and are folded into the three skin tones.
 *
 * With it, the three skin tones are for skin alone. Cloth is clustered among
 * the remaining slots and may not be given a skin tone even when one is the
 * nearest colour: a khaki trouser leg a shade off is still trousers, while
 * the same leg in a skin tone reads as a bare leg. The ramp's fourth, dark
 * tone is the one Emerald outlines skin and hair with, and stays open to
 * everything.
 *
 * Every cloth slot also holds a colour that is really in the art, and cloth
 * colours are only merged when there are more of them than slots, the least
 * visible merge first (`mergeClothColours`). Averaged k-means slots turned a
 * pink ball orange and blond hair the colour of the jacket, and spent slots
 * on near-duplicates while a Poké Ball lost its shine.
 */
export function compileTrainerPortrait(
  rgba: Uint8Array,
  options: TrainerPortraitImportOptions,
  skinMask?: ArrayLike<number>
): TrainerPortraitImportResult {
  assertRgbaSize(rgba, WIDTH, HEIGHT)
  const skin = TRAINER_SKIN_RAMPS[options.skinProfile]
  const effect = TRAINER_EFFECT_RAMPS[options.effectTheme]
  const histogram = new Map<number, number>()
  const clothHistogram = new Map<number, number>()
  // Past the three skin tones; the dark outline tone, if the ramp has one.
  const clothStart = skinMask ? 4 : 1

  for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel += 1) {
    const at = pixel * 4
    if (rgba[at + 3] < 128) continue
    const color = rgb(rgba[at], rgba[at + 1], rgba[at + 2])
    histogram.set(color, (histogram.get(color) ?? 0) + 1)
    if (skinMask && skinMask[pixel] !== 1) {
      clothHistogram.set(color, (clothHistogram.get(color) ?? 0) + 1)
    }
  }
  if (histogram.size === 0) throw new Error('The prepared trainer image is entirely transparent.')

  const colors: Array<number | null> = new Array(16).fill(null)
  colors[0] = TRANSPARENT_COLOR
  skin.forEach((color, index) => {
    colors[index + 1] = color
  })
  const effectStart = 1 + skin.length
  effect.forEach((color, index) => {
    colors[index + effectStart] = color
  })
  colors[14] = WHITE
  colors[15] = BLACK

  const adaptiveSlots: number[] = []
  for (let slot = effectStart + effect.length; slot <= 13; slot += 1) adaptiveSlots.push(slot)
  const samples = [...histogram.entries()].map(([color, count]) => ({ color, count }))
  const totalOpaquePixels = samples.reduce((total, sample) => total + sample.count, 0)
  const minimumSeedPixels = Math.max(6, Math.ceil(totalOpaquePixels * 0.005))
  const nonSkinSamples = skinMask
    ? [...clothHistogram.entries()].map(([color, count]) => ({ color, count }))
    : samples.filter((sample) => !isSkinColor(sample.color))
  const seedSamples = nonSkinSamples.filter((sample) => sample.count >= minimumSeedPixels)
  const paletteSeeds =
    seedSamples.length > 0 ? seedSamples : nonSkinSamples.length > 0 ? nonSkinSamples : samples

  // With a skin mask the cloth colours are real colours from real portraits,
  // so each keeps a slot of its own while there are slots, and only an
  // over-budget figure merges anything: see `mergeClothColours`.
  const clothSlots = skinMask
    ? mergeClothColours(nonSkinSamples, colors, adaptiveSlots, clothStart)
    : null
  if (!clothSlots) {
    // Deterministic weighted farthest-point seeds keep rare highlights from
    // disappearing into the much larger dark-clothing clusters. A color still
    // has to cover a meaningful area before it may claim a whole palette slot:
    // a cigarette ember or isolated antialiasing pixel is fitted later instead.
    for (const slot of adaptiveSlots) {
      let selected = paletteSeeds[0].color
      let selectedScore = -1
      for (const sample of paletteSeeds) {
        let nearest = Number.POSITIVE_INFINITY
        colors.forEach((color, held) => {
          if (color === null || (held >= 1 && held < clothStart)) return
          nearest = Math.min(nearest, colorDistance(sample.color, color))
        })
        const score = nearest * Math.sqrt(sample.count)
        if (score > selectedScore) {
          selected = sample.color
          selectedScore = score
        }
      }
      colors[slot] = selected
    }

    // Fixed semantic slots never move. Only clothing/hair slots are rebuilt.
    for (let iteration = 0; iteration < 24; iteration += 1) {
      const accumulators = new Map<number, [number, number, number, number]>(
        adaptiveSlots.map((slot) => [slot, [0, 0, 0, 0]])
      )
      for (const sample of nonSkinSamples) {
        const slot = nearestPaletteSlot(sample.color, colors as number[], clothStart, 16)
        const accumulator = accumulators.get(slot)
        if (!accumulator) continue
        const decoded = decodeBgr555(sample.color)
        accumulator[0] += decoded.r * sample.count
        accumulator[1] += decoded.g * sample.count
        accumulator[2] += decoded.b * sample.count
        accumulator[3] += sample.count
      }

      let changed = false
      for (const slot of adaptiveSlots) {
        const [red, green, blue, count] = accumulators.get(slot)!
        if (count === 0) continue
        const next = rgb(red / count, green / count, blue / count)
        if (next !== colors[slot]) {
          colors[slot] = next
          changed = true
        }
      }
      if (!changed) break
    }
  }

  const palette = colors as number[]
  const indices = new Array<number>(WIDTH * HEIGHT).fill(0)
  for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel += 1) {
    const at = pixel * 4
    if (rgba[at + 3] < 128) continue
    const source = rgb(rgba[at], rgba[at + 1], rgba[at + 2])
    const isSkin = skinMask
      ? skinMask[pixel] === 1
      : isSkinPixel(rgba[at], rgba[at + 1], rgba[at + 2])
    if (isSkin) {
      indices[pixel] = nearestPaletteSlot(source, palette, 1, effectStart)
    } else if (isEffectPixel(options.effectTheme, rgba[at], rgba[at + 1], rgba[at + 2])) {
      indices[pixel] = nearestPaletteSlot(source, palette, effectStart, effectStart + effect.length)
    } else {
      indices[pixel] =
        clothSlots?.get(source) ?? nearestPaletteSlot(source, palette, clothStart, 16)
    }
  }

  if (options.effectTheme === 'electric' && options.addElectricArcs) {
    addElectricArcs(indices, rgba, effectStart)
  }

  const usage = new Array<number>(16).fill(0)
  let sumShift = 0
  let worstShift = 0
  let opaquePixels = 0
  for (let pixel = 0; pixel < indices.length; pixel += 1) {
    const index = indices[pixel]
    usage[index] += 1
    if (index === 0) continue
    opaquePixels += 1
    const at = pixel * 4
    const color = decodeBgr555(palette[index])
    const shift = Math.max(
      Math.abs(rgba[at] - color.r),
      Math.abs(rgba[at + 1] - color.g),
      Math.abs(rgba[at + 2] - color.b)
    )
    sumShift += shift
    worstShift = Math.max(worstShift, shift)
  }

  return {
    indices,
    colors: palette,
    report: {
      sourceColors: histogram.size,
      paletteIndicesUsed: usage.filter((count) => count > 0).length,
      skinPixels: usage.slice(1, effectStart).reduce((total, count) => total + count, 0),
      effectPixels: usage
        .slice(effectStart, effectStart + effect.length)
        .reduce((total, count) => total + count, 0),
      meanChannelShift: opaquePixels === 0 ? 0 : sumShift / opaquePixels,
      worstChannelShift: worstShift
    }
  }
}

/**
 * The cloth palette for a figure whose colours all come from real portraits.
 *
 * Every cloth colour starts as a slot of its own. While there are more of them
 * than slots, the one pair whose merge shows least is merged: the colour that
 * gives up its slot is the smaller one (or any colour joining a fixed slot,
 * white, black or an outline tone, which never moves), and what that costs is
 * how far it moves to the eye (CIELAB) times the number of pixels that move
 * to the power 0.75. Less than plain counting on purpose: counting pixels
 * made a two-pixel shine on a Poké Ball cheaper to lose than two near-black
 * greys of a hundred pixels each, which nobody can tell apart, and a
 * highlight is small by nature and still what makes a ball a ball. For a
 * colour of four pixels or fewer the lightness difference counts four times:
 * the eye resolves a speck by its lightness, hardly by its hue, so a shine is
 * worth keeping and a three-pixel tint in a shadow is not. Nothing is merged
 * while a slot is free.
 *
 * Measured on the lane's 52 regression designs against the k-means it
 * replaced: hue-shifted pixels 1,318 to 965, shade-shifted 1,328 to 1,171,
 * small colours lost 109 to 95, the ball's shine lost in 6 designs not 9.
 * A plain square root (power 0.5) shifted more shades than k-means did.
 *
 * Returns the slot each cloth colour is drawn with, and fills the adaptive
 * slots: each with the most common real colour among those it holds.
 */
function mergeClothColours(
  samples: readonly { color: number; count: number }[],
  colors: Array<number | null>,
  adaptiveSlots: readonly number[],
  clothStart: number
): Map<number, number> {
  interface Group {
    color: number
    count: number
    members: number[]
    fixedSlot: number | null
  }
  const groups: Group[] = []
  for (let slot = clothStart; slot < 16; slot += 1) {
    const fixed = colors[slot]
    if (fixed !== null && !adaptiveSlots.includes(slot)) {
      groups.push({ color: fixed, count: 0, members: [], fixedSlot: slot })
    }
  }
  const byCount = [...samples].sort(
    (left, right) => right.count - left.count || left.color - right.color
  )
  for (const sample of byCount) {
    const exact = groups.find((group) => group.fixedSlot !== null && group.color === sample.color)
    if (exact) {
      exact.count += sample.count
      exact.members.push(sample.color)
    } else {
      groups.push({
        color: sample.color,
        count: sample.count,
        members: [sample.color],
        fixedSlot: null
      })
    }
  }
  const free = (): number => groups.filter((group) => group.fixedSlot === null).length
  while (free() > adaptiveSlots.length) {
    let best: [Group, Group] | null = null
    let bestCost = Number.POSITIVE_INFINITY
    for (const loser of groups) {
      if (loser.fixedSlot !== null) continue
      for (const keeper of groups) {
        if (keeper === loser) continue
        if (keeper.fixedSlot === null && keeper.count < loser.count) continue
        const cost =
          labDistance(loser.color, keeper.color, loser.count <= 4 ? 4 : 1) *
          Math.pow(loser.count, 0.75)
        if (cost < bestCost) {
          best = [loser, keeper]
          bestCost = cost
        }
      }
    }
    const [loser, keeper] = best!
    keeper.count += loser.count
    keeper.members.push(...loser.members)
    groups.splice(groups.indexOf(loser), 1)
  }
  const slotOf = new Map<number, number>()
  const adaptive = groups.filter((group) => group.fixedSlot === null)
  adaptiveSlots.forEach((slot, rank) => {
    // An adaptive slot nothing needs still has to hold a colour.
    colors[slot] = adaptive[rank]?.color ?? BLACK
  })
  for (const group of groups) {
    const slot = group.fixedSlot ?? adaptiveSlots[adaptive.indexOf(group)]
    for (const member of group.members) slotOf.set(member, slot)
  }
  return slotOf
}

function isEffectPixel(
  theme: TrainerEffectTheme,
  red: number,
  green: number,
  blue: number
): boolean {
  if (theme === 'none') return false
  const { hue, saturation, value } = hsv(red, green, blue)
  if (theme === 'ghost') {
    return hue >= 220 && hue <= 315 && saturation > 0.18 && value > 55
  }
  if (theme === 'ice') {
    return hue >= 175 && hue <= 260 && saturation > 0.15 && value > 115
  }
  if (theme === 'electric') {
    return hue >= 45 && hue <= 90 && saturation > 0.22 && value > 90
  }
  return (hue < 55 || hue > 350) && saturation > 0.55 && value > 140
}

function isSkinColor(color: number): boolean {
  const decoded = decodeBgr555(color)
  return isSkinPixel(decoded.r, decoded.g, decoded.b)
}

/**
 * A deliberately conservative warm-skin gate. Bright orange-brown pixels in
 * faces and hands are constrained to the audited ramp; darker hair, leather,
 * khaki, red props, and low-saturation shoe highlights remain adaptive.
 */
function isSkinPixel(red: number, green: number, blue: number): boolean {
  const { hue, saturation, value } = hsv(red, green, blue)
  return (
    hue >= 8 &&
    hue <= 42 &&
    saturation >= 0.16 &&
    saturation <= 0.62 &&
    value >= 120 &&
    red - green >= 18 &&
    green - blue >= 10
  )
}

function addElectricArcs(indices: number[], rgba: Uint8Array, effectStart: number): void {
  const bounds = opaquePixelBounds(rgba, WIDTH, HEIGHT)
  if (!bounds) return
  const top = Math.max(2, bounds.y + Math.round(bounds.height * 0.18))
  const bottom = Math.min(61, bounds.y + Math.round(bounds.height * 0.48))
  const leftInner = Math.max(3, bounds.x - 1)
  const leftOuter = Math.max(1, leftInner - 4)
  const rightInner = Math.min(60, bounds.x + bounds.width)
  const rightOuter = Math.min(62, rightInner + 4)
  const middle = Math.round((top + bottom) / 2)

  drawLine(indices, leftInner, top, leftOuter, middle - 2, effectStart)
  drawLine(indices, leftOuter, middle - 2, leftInner + 2, middle, effectStart)
  drawLine(indices, leftInner + 2, middle, leftOuter, bottom, effectStart + 1)
  drawLine(indices, leftInner + 1, middle + 1, leftOuter + 1, bottom, effectStart + 2)
  drawLine(indices, rightInner, top, rightOuter, middle - 2, effectStart)
  drawLine(indices, rightOuter, middle - 2, rightInner - 2, middle, effectStart)
  drawLine(indices, rightInner - 2, middle, rightOuter, bottom, effectStart + 1)
  drawLine(indices, rightInner - 1, middle + 1, rightOuter - 1, bottom, effectStart + 2)
}

function drawLine(
  pixels: number[],
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  color: number
): void {
  let x = startX
  let y = startY
  const deltaX = Math.abs(endX - startX)
  const stepX = startX < endX ? 1 : -1
  const deltaY = -Math.abs(endY - startY)
  const stepY = startY < endY ? 1 : -1
  let error = deltaX + deltaY
  while (true) {
    if (x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT) pixels[y * WIDTH + x] = color
    if (x === endX && y === endY) break
    const doubled = error * 2
    if (doubled >= deltaY) {
      error += deltaY
      x += stepX
    }
    if (doubled <= deltaX) {
      error += deltaX
      y += stepY
    }
  }
}

function nearestPaletteSlot(
  source: number,
  palette: readonly number[],
  start: number,
  end: number,
  measure: (left: number, right: number) => number = colorDistance
): number {
  let selected = start
  let selectedDistance = Number.POSITIVE_INFINITY
  for (let index = start; index < end; index += 1) {
    const distance = measure(source, palette[index])
    if (distance < selectedDistance) {
      selected = index
      selectedDistance = distance
    }
  }
  return selected
}

function colorDistance(left: number, right: number): number {
  const first = decodeBgr555(left)
  const second = decodeBgr555(right)
  const red = first.r - second.r
  const green = first.g - second.g
  const blue = first.b - second.b
  return red * red * 2 + green * green * 4 + blue * blue
}

/**
 * Squared CIELAB difference: how different two colours look, which RGB
 * distances get wrong in the darks, where a
 * navy-black and a black differ a lot in numbers and not at all to the eye.
 * `lightnessWeight` scales the lightness term.
 */
function labDistance(left: number, right: number, lightnessWeight = 1): number {
  const lab = (color: number): [number, number, number] => {
    const decoded = decodeBgr555(color)
    const linear = (value: number): number =>
      value / 255 > 0.04045 ? ((value / 255 + 0.055) / 1.055) ** 2.4 : value / 255 / 12.92
    const [red, green, blue] = [linear(decoded.r), linear(decoded.g), linear(decoded.b)]
    const curve = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
    const x = curve((0.4124 * red + 0.3576 * green + 0.1805 * blue) / 0.9505)
    const y = curve(0.2126 * red + 0.7152 * green + 0.0722 * blue)
    const z = curve((0.0193 * red + 0.1192 * green + 0.9505 * blue) / 1.089)
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
  }
  const first = lab(left)
  const second = lab(right)
  return (
    lightnessWeight * (first[0] - second[0]) ** 2 +
    (first[1] - second[1]) ** 2 +
    (first[2] - second[2]) ** 2
  )
}

function hsv(
  red: number,
  green: number,
  blue: number
): { hue: number; saturation: number; value: number } {
  const maximum = Math.max(red, green, blue)
  const minimum = Math.min(red, green, blue)
  const delta = maximum - minimum
  const saturation = maximum === 0 ? 0 : delta / maximum
  let hue = 0
  if (delta > 0) {
    if (maximum === red) hue = 60 * (((green - blue) / delta) % 6)
    else if (maximum === green) hue = 60 * ((blue - red) / delta + 2)
    else hue = 60 * ((red - green) / delta + 4)
    if (hue < 0) hue += 360
  }
  return { hue, saturation, value: maximum }
}

function assertRgbaSize(rgba: Uint8Array, width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('Image dimensions must be positive integers.')
  }
  if (rgba.length !== width * height * 4) {
    throw new RangeError('RGBA data does not match the image dimensions.')
  }
}
