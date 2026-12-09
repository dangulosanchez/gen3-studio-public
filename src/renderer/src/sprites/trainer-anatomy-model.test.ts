import { describe, expect, it } from 'vitest'
import {
  EMERALD_TRAINER_PORTRAIT_NAMES,
  TRAINER_ANATOMY_STUDY_SET,
  alignTrainerAssembly,
  assignTrainerAnatomyBrush,
  clearTrainerAnatomyLayer,
  composeTrainerAssembly,
  floodAssignTrainerAnatomy,
  floodAssignTrainerAnatomyPart,
  measureTrainerAnatomy,
  parseStoredTrainerAnatomy,
  pixelsForTrainerAnatomyLayer,
  recolourTrainerPalette,
  resolveStoredTrainerAnatomy,
  scaleTrainerPart,
  seedTrainerAnatomy,
  serializeStoredTrainerAnatomy,
  trainerAccessoryPieces,
  trainerAnatomyCounts,
  trainerAnatomyFingerprint,
  trainerAnatomyLandmarks,
  trainerPaletteRamps,
  trainerPartCutout,
  trainerPartMaterial,
  trainerPose,
  type TrainerAnatomyLandmarks
} from './trainer-anatomy-model'

function loweredHandsFixture(): {
  pixels: number[]
  palette: number[]
  oldSeed: Uint8Array
} {
  const pixels = new Array<number>(64 * 64).fill(0)
  const oldSeed = new Uint8Array(64 * 64)
  const palette = [0, 0x021f, 0x7c00]
  for (let y = 10; y <= 55; y += 1) {
    for (let x = 30; x <= 34; x += 1) {
      const at = y * 64 + x
      pixels[at] = 2
      oldSeed[at] = y <= 23 ? 2 : y <= 34 ? 3 : y <= 49 ? 6 : 7
    }
  }
  for (const x of [12, 52]) {
    pixels[40 * 64 + x] = 1
    oldSeed[40 * 64 + x] = 6
  }
  pixels[53 * 64 + 12] = 2
  oldSeed[53 * 64 + 12] = 7
  return { pixels, palette, oldSeed }
}

const bgr = (red: number, green: number, blue: number): number => red | (green << 5) | (blue << 10)

/**
 * Laid out the way Emerald lays a portrait palette out: the skin ramp in
 * slots 1-3, its dark outline tone in 4, white in 14 and black in 15. Slot 5
 * is a warm red, the kind of cap colour a warmth test mistakes for skin.
 * Slots 10-11 and 12-13 are two-shade ramps: one cloth, lit and in shadow.
 */
const EMERALD_STYLE_PALETTE = [
  0,
  bgr(31, 27, 25),
  bgr(29, 22, 18),
  bgr(24, 17, 13),
  bgr(13, 9, 9),
  bgr(31, 12, 11),
  bgr(11, 16, 23),
  bgr(17, 17, 16),
  bgr(7, 11, 5),
  bgr(31, 29, 13),
  bgr(25, 25, 24),
  bgr(15, 15, 14),
  bgr(27, 10, 12),
  bgr(23, 7, 9),
  bgr(31, 31, 31),
  bgr(0, 0, 0)
]

/** A plain upright trainer: cap, face with eyes, shirt, sleeves, hands, legs, shoes. */
function drawTrainer(pixels: number[], center: number, { hatTop = 8 } = {}): void {
  const fill = (left: number, top: number, right: number, bottom: number, slot: number): void => {
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) pixels[y * 64 + x] = slot
    }
  }
  fill(center - 5, hatTop, center + 5, 11, 5)
  fill(center - 4, 12, center + 4, 21, 1)
  for (const eye of [center - 2, center + 2]) {
    pixels[14 * 64 + eye] = 15
    pixels[15 * 64 + eye] = 14
  }
  fill(center - 6, 22, center + 6, 35, 6)
  for (const arm of [center - 9, center + 7]) {
    fill(arm, 23, arm + 2, 34, 6)
    fill(arm, 35, arm + 2, 37, 2)
  }
  fill(center - 6, 36, center + 6, 39, 7)
  fill(center - 6, 40, center - 1, 53, 7)
  fill(center + 1, 40, center + 6, 53, 7)
  fill(center - 7, 54, center - 1, 58, 8)
  fill(center + 1, 54, center + 7, 58, 8)
}

describe('trainer anatomy ownership', () => {
  it('names every Emerald portrait and keeps a broad multi-pose study shelf', () => {
    expect(EMERALD_TRAINER_PORTRAIT_NAMES).toHaveLength(93)
    expect(TRAINER_ANATOMY_STUDY_SET).toHaveLength(12)
    expect(new Set(TRAINER_ANATOMY_STUDY_SET.map((source) => source.family)).size).toBeGreaterThan(
      8
    )
  })

  it('seeds only opaque source pixels and keeps shoes separate from legs', () => {
    const pixels = [0, 1, 1, 0, 0, 1, 1, 0, 0, 2, 2, 0, 0, 3, 3, 0]
    const palette = [0, 0x021f, 0x03e0, 0x7c00]
    const mask = seedTrainerAnatomy(pixels, palette, 4, 4)
    expect(mask[0]).toBe(0)
    expect(mask[13]).toBe(7)
    expect(mask[9]).toBe(6)
    expect(trainerAnatomyCounts(pixels, mask).opaque).toBe(8)
  })

  it('uses horizontal body corridors to separate lowered hands from legs', () => {
    const { pixels, palette } = loweredHandsFixture()
    const mask = seedTrainerAnatomy(pixels, palette, 64, 64)
    expect(mask[40 * 64 + 12]).toBe(5)
    expect(mask[40 * 64 + 52]).toBe(5)
    expect(mask[40 * 64 + 32]).toBe(6)
    expect(mask[53 * 64 + 12]).toBe(8)
    expect(mask[53 * 64 + 32]).toBe(7)
  })

  it('separates a raised hand from the head even when they share the same rows', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    const palette = [0, 0x021f, 0x7c00]
    for (let y = 10; y <= 55; y += 1) {
      for (let x = 30; x <= 34; x += 1) pixels[y * 64 + x] = 2
    }
    for (let y = 13; y <= 19; y += 1) {
      for (let x = 31; x <= 33; x += 1) pixels[y * 64 + x] = 1
    }
    for (let y = 15; y <= 17; y += 1) {
      for (let x = 50; x <= 52; x += 1) pixels[y * 64 + x] = 1
    }
    // A non-skin sleeve joins the raised hand to the head's opaque component;
    // the face must still be found as its own skin island.
    for (let x = 35; x <= 49; x += 1) pixels[16 * 64 + x] = 2

    const mask = seedTrainerAnatomy(pixels, palette, 64, 64)
    expect(mask[16 * 64 + 32]).toBe(1)
    expect(mask[10 * 64 + 32]).toBe(2)
    expect(mask[16 * 64 + 51]).toBe(5)
    // The sleeve itself is a sleeve: cloth of the torso that ends in a hand.
    expect(mask[16 * 64 + 48]).toBe(4)
  })

  it('traces wide leg branches instead of treating their outer pixels as accessories', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    const palette = [0, 0x021f, 0x7c00]
    for (let y = 10; y <= 34; y += 1) {
      for (let x = 30; x <= 34; x += 1) pixels[y * 64 + x] = 2
    }
    for (let x = 28; x <= 36; x += 1) pixels[35 * 64 + x] = 2
    for (let y = 36; y <= 49; y += 1) {
      const shift = y - 36
      for (let x = 28 - shift; x <= 31 - shift; x += 1) pixels[y * 64 + x] = 2
      for (let x = 33 + shift; x <= 36 + shift; x += 1) pixels[y * 64 + x] = 2
    }
    for (let y = 50; y <= 55; y += 1) {
      for (let x = 15; x <= 18; x += 1) pixels[y * 64 + x] = 2
      for (let x = 46; x <= 49; x += 1) pixels[y * 64 + x] = 2
    }
    pixels[42 * 64 + 8] = 1
    pixels[42 * 64 + 56] = 1

    const mask = seedTrainerAnatomy(pixels, palette, 64, 64)
    expect(mask[49 * 64 + 15]).toBe(6)
    expect(mask[49 * 64 + 49]).toBe(6)
    expect(mask[53 * 64 + 16]).toBe(7)
    expect(mask[53 * 64 + 48]).toBe(7)
    expect(mask[42 * 64 + 8]).toBe(5)
    expect(mask[42 * 64 + 56]).toBe(5)
  })

  it('reads skin from the palette ramp, so a warm cap is hat and the eyes are face', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    // The cap is a warm red: the old colour test called it skin.
    expect(mask[9 * 64 + 32]).toBe(2)
    expect(mask[18 * 64 + 32]).toBe(1)
    expect(mask[15 * 64 + 30]).toBe(1)
    expect(mask[14 * 64 + 30]).toBe(1)
    expect(mask[30 * 64 + 32]).toBe(3)
    expect(mask[28 * 64 + 24]).toBe(4)
    expect(mask[36 * 64 + 24]).toBe(5)
    expect(mask[45 * 64 + 29]).toBe(6)
    expect(mask[56 * 64 + 28]).toBe(7)
  })

  it('measures the body from the chin, so a tall hat does not move the waist', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32, { hatTop: 0 })
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[2 * 64 + 32]).toBe(2)
    expect(mask[18 * 64 + 32]).toBe(1)
    expect(mask[34 * 64 + 32]).toBe(3)
    expect(mask[37 * 64 + 29]).toBe(6)
    expect(mask[53 * 64 + 29]).toBe(6)
    expect(mask[54 * 64 + 29]).toBe(7)
  })

  it('leaves a prop hanging at the hip out of the legs', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    for (let y = 38; y <= 46; y += 1) {
      for (let x = 19; x <= 25; x += 1) pixels[y * 64 + x] = 9
    }
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[42 * 64 + 22]).toBe(8)
    expect(mask[42 * 64 + 28]).toBe(6)
    expect(mask[36 * 64 + 24]).toBe(5)
  })

  it('seeds two people as two figures', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 16)
    drawTrainer(pixels, 47)
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    for (const center of [16, 47]) {
      expect(mask[9 * 64 + center]).toBe(2)
      expect(mask[18 * 64 + center]).toBe(1)
      expect(mask[30 * 64 + center]).toBe(3)
      expect(mask[45 * 64 + center - 3]).toBe(6)
      expect(mask[56 * 64 + center - 4]).toBe(7)
    }
  })

  it('finds the skin ramp one slot later, where FireRed keeps it', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // Slot 1 becomes the outline colour and the ramp moves to slots 2-4.
    const shifted = pixels.map((slot) => (slot >= 1 && slot <= 3 ? slot + 1 : slot))
    const palette = [...EMERALD_STYLE_PALETTE]
    palette.splice(1, 4, bgr(2, 2, 2), ...EMERALD_STYLE_PALETTE.slice(1, 4))
    const mask = seedTrainerAnatomy(shifted, palette, 64, 64)
    expect(mask[18 * 64 + 32]).toBe(1)
    expect(mask[9 * 64 + 32]).toBe(2)
    expect(mask[36 * 64 + 24]).toBe(5)
  })

  it('seeds a second person whose eyes are hidden', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 16)
    drawTrainer(pixels, 47)
    // Dark glasses over one face: no eye whites left to find. It is the one
    // further from the picture's middle, so the other is found first and this
    // one has to be recognised as its partner.
    for (let y = 14; y <= 16; y += 1) {
      for (let x = 13; x <= 19; x += 1) pixels[y * 64 + x] = 6
    }
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[19 * 64 + 16]).toBe(1)
    expect(mask[30 * 64 + 16]).toBe(3)
    expect(mask[45 * 64 + 13]).toBe(6)
    expect(mask[30 * 64 + 47]).toBe(3)
  })

  it('does not take trousers that darken toward the hem for a boot', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // Trousers in a two-shade ramp, the darker shade from the knee down.
    for (let y = 36; y <= 53; y += 1) {
      for (let x = 26; x <= 38; x += 1) {
        if (pixels[y * 64 + x] === 7) pixels[y * 64 + x] = y >= 50 ? 11 : 10
      }
    }
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[51 * 64 + 29]).toBe(6)
    expect(mask[56 * 64 + 28]).toBe(7)
  })

  it('follows a boot up past its darker sole', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // Knee boots in a two-shade ramp: the shaft from row 47, the sole darker.
    for (let y = 47; y <= 58; y += 1) {
      for (let x = 25; x <= 39; x += 1) {
        if (pixels[y * 64 + x] !== 0) pixels[y * 64 + x] = y >= 57 ? 13 : 12
      }
    }
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[45 * 64 + 29]).toBe(6)
    expect(mask[49 * 64 + 29]).toBe(7)
    expect(mask[58 * 64 + 28]).toBe(7)
  })

  it('keeps an eye whole when its iris is drawn in the hair colour', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // A strand of fringe hangs from the cap straight down onto the iris.
    for (let y = 12; y <= 15; y += 1) pixels[y * 64 + 31] = 5
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[13 * 64 + 31]).toBe(2)
    expect(mask[15 * 64 + 31]).toBe(1)
  })

  it('calls a large piece of something the chest does not wear an accessory', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // A cape off one shoulder, in the colour of a small badge on the chest.
    pixels[28 * 64 + 31] = pixels[28 * 64 + 32] = pixels[29 * 64 + 31] = pixels[29 * 64 + 32] = 9
    for (let y = 23; y <= 31; y += 1) {
      for (let x = 42; x <= 50; x += 1) pixels[y * 64 + x] = 9
    }
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[27 * 64 + 46]).toBe(8)
    // The badge is trim: it stays with the shirt it is pinned to.
    expect(mask[28 * 64 + 31]).toBe(3)
    expect(mask[28 * 64 + 40]).toBe(4)
  })

  it('keeps an open coat as clothing: it sits on the shoulders and holds a hand', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    pixels[28 * 64 + 31] = pixels[28 * 64 + 32] = pixels[29 * 64 + 31] = pixels[29 * 64 + 32] = 9
    // The same cloth, but reaching down beside the hand like a sleeve.
    for (let y = 23; y <= 37; y += 1) {
      for (let x = 42; x <= 50; x += 1) pixels[y * 64 + x] = 9
    }
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[27 * 64 + 46]).toBe(4)
  })

  it('reports where the joints are', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    const { landmarks } = measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(landmarks).toMatchObject({
      faceCenter: 32,
      chin: 21,
      eyeLine: 14,
      hipCenter: 32,
      hipLine: 36,
      shoeLine: 54,
      footRow: 58
    })
  })

  it('lines parts from different portraits up at the neck, the eyes, the waist and the ankle', () => {
    const marks = (patch: Partial<TrainerAnatomyLandmarks>): TrainerAnatomyLandmarks => ({
      faceCenter: 30,
      chin: 20,
      faceTop: 10,
      faceWidth: 9,
      eyeLine: 14,
      hipCenter: 30,
      hipLine: 35,
      shoeLine: 54,
      footRow: 58,
      ...patch
    })
    const base = marks({})
    const head = marks({ faceCenter: 40, chin: 26, eyeLine: 21 })
    const hat = marks({ faceCenter: 50, chin: 22, eyeLine: 19 })
    const legs = marks({ hipCenter: 25, hipLine: 30, shoeLine: 50 })
    const part = (
      layer: 1 | 2 | 3 | 6 | 7,
      landmarks: TrainerAnatomyLandmarks,
      row: number
    ): Parameters<typeof alignTrainerAssembly>[1][number] => {
      const pixels = new Array<number>(64 * 64).fill(0)
      const ownership = new Uint8Array(64 * 64)
      pixels[row * 64 + 30] = 1
      ownership[row * 64 + 30] = layer
      return { layer, pixels, ownership, landmarks }
    }
    const offsets = alignTrainerAssembly(
      base,
      [
        part(1, head, 24),
        part(2, hat, 18),
        part(3, base, 28),
        part(6, legs, 40),
        part(7, legs, 52)
      ],
      64,
      64
    )
    // These legs are five rows longer than the base's, and the feet stand
    // where the base's stood: so the legs stay put and everything above
    // them is five rows higher than its joint alone would put it.
    expect(offsets[3]).toEqual({ offsetX: 5, offsetY: 0 })
    expect(offsets[4]).toEqual({ offsetX: 5, offsetY: 0 })
    expect(offsets[2]).toEqual({ offsetX: 0, offsetY: -5 })
    // The face hangs chin to neck (6 rows up to the neck, 5 more with it).
    // Its eyes sit a row higher over its chin than the base's, which never
    // raises a face; nothing of it reaches below the base's chin (its own
    // row 26), so nothing has to go behind the body.
    expect(offsets[0]).toEqual({ offsetX: -10, offsetY: -11, behindBelow: 26 })
    // The hat is set by the eyes of the face it now sits on, not by its own chin.
    expect(offsets[1]).toEqual({ offsetX: -20, offsetY: -9 })

    // A figure that would then run off the top slides down as one piece.
    const tall = alignTrainerAssembly(
      base,
      [part(1, base, 2), part(3, base, 28), part(6, legs, 50)],
      64,
      64
    )
    expect(tall[0]).toMatchObject({ offsetX: 0, offsetY: -2 })
    expect(tall[2]).toEqual({ offsetX: 5, offsetY: 3 })
  })

  it('says which composed pixels are skin, so warm cloth is not mistaken for it', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    const ownership = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    const result = composeTrainerAssembly(
      ([1, 2, 3, 4, 5, 6, 7, 8] as const).map((layer) => ({
        layer,
        pixels,
        palette: EMERALD_STYLE_PALETTE,
        ownership,
        offsetX: 0,
        offsetY: 0
      })),
      64,
      64
    )
    // The cheek is skin; the warm red cap over it is not, whatever its colour.
    expect(result.skin[18 * 64 + 32]).toBe(1)
    expect(result.skin[9 * 64 + 32]).toBe(0)
    expect(result.skin[36 * 64 + 24]).toBe(1)
    // A portrait rebuilt from its own parts is exact: nothing added at seams.
    expect(result.outlinePixels).toBe(0)
    expect(result.placedPixels).toBe(pixels.filter((slot) => slot !== 0).length)
  })

  it('lets a part bring the outline that bordered it in its own portrait', () => {
    // A hand (5) whose black outline was given to the ball it holds (8).
    const pixels = [0, 0, 0, 0, 0, 2, 15, 9, 0, 0, 0, 0, 0, 0, 0, 0]
    const ownership = Uint8Array.from([0, 0, 0, 0, 0, 5, 8, 8, 0, 0, 0, 0, 0, 0, 0, 0])
    const hand = {
      layer: 5 as const,
      pixels,
      palette: EMERALD_STYLE_PALETTE,
      ownership,
      offsetX: 0,
      offsetY: 0
    }
    // Without the ball, the hand keeps its edge and nothing of the ball.
    const alone = composeTrainerAssembly([hand], 4, 4)
    expect(alone.outlinePixels).toBe(1)
    expect([...alone.rgba.slice(6 * 4, 6 * 4 + 4)]).toEqual([0, 0, 0, 255])
    expect(alone.rgba[7 * 4 + 3]).toBe(0)
    // With the ball, the outline is the ball's own pixel and is not doubled.
    const together = composeTrainerAssembly([hand, { ...hand, layer: 8 as const }], 4, 4)
    expect(together.outlinePixels).toBe(0)
    expect(together.placedPixels).toBe(3)
  })

  it('does not call an arm raised beside the head hair', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // A shirt-coloured collar beside the cheek, then the right sleeve lifted
    // from the shoulder up past the head, ending in a hand.
    for (let y = 17; y <= 21; y += 1) pixels[y * 64 + 37] = 6
    for (let y = 8; y <= 22; y += 1) {
      for (let x = 38; x <= 46; x += 1) pixels[y * 64 + x] = 6
    }
    for (let y = 5; y <= 7; y += 1) {
      for (let x = 42; x <= 46; x += 1) pixels[y * 64 + x] = 2
    }
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[12 * 64 + 45]).toBe(4)
    expect(mask[6 * 64 + 44]).toBe(5)
    expect(mask[9 * 64 + 32]).toBe(2)
  })

  it('takes accessories one at a time and anchors each to what it touched', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // A ball in the right hand, and a pebble on the ground away from the feet.
    for (let y = 36; y <= 39; y += 1) {
      for (let x = 43; x <= 46; x += 1) pixels[y * 64 + x] = 9
    }
    for (let y = 57; y <= 58; y += 1) {
      for (let x = 10; x <= 13; x += 1) pixels[y * 64 + x] = 9
    }
    const { ownership, landmarks } = measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    const pieces = trainerAccessoryPieces(pixels, ownership, landmarks, 64, 64)
    expect(pieces.map((piece) => piece.anchor).sort()).toEqual(['ground', 'hand'])
    const ball = pieces.find((piece) => piece.anchor === 'hand')!
    expect(ball.size).toBe(16)
    expect(ball.ownership[37 * 64 + 44]).toBe(8)
    expect(ball.ownership[57 * 64 + 11]).toBe(0)

    // The same trainer drawn 12 pixels to the left offers the hands; the ball
    // goes to the hand on the same side there, wherever its own chin was.
    const other = new Array<number>(64 * 64).fill(0)
    drawTrainer(other, 20)
    const body = measureTrainerAnatomy(other, EMERALD_STYLE_PALETTE, 64, 64)
    const offsets = alignTrainerAssembly(
      body.landmarks,
      [
        { layer: 5, pixels: other, ownership: body.ownership, landmarks: body.landmarks },
        { layer: 8, pixels, ownership: ball.ownership, landmarks, piece: ball }
      ],
      64,
      64
    )
    expect(offsets[1]).toEqual({ offsetX: -12, offsetY: 0 })
  })

  it('paints in what a removed layer was hiding, but only where it is closed in', () => {
    // A 3x3 shirt (torso, slot 6) with a hand (slot 2) covering its middle and
    // another hand hanging off its right edge.
    const pixels = [6, 6, 6, 0, 6, 2, 6, 2, 6, 6, 6, 0, 0, 0, 0, 0]
    const ownership = Uint8Array.from([3, 3, 3, 0, 3, 5, 3, 5, 3, 3, 3, 0, 0, 0, 0, 0])
    const shirt = {
      layer: 3 as const,
      pixels,
      palette: EMERALD_STYLE_PALETTE,
      ownership,
      offsetX: 0,
      offsetY: 0
    }
    const alone = composeTrainerAssembly([shirt], 4, 4)
    expect(alone.filledPixels).toBe(1)
    // The middle is shirt again, in the shirt's own colour, and is not skin.
    expect(alone.rgba[5 * 4 + 3]).toBe(255)
    expect([...alone.rgba.slice(5 * 4, 5 * 4 + 3)]).toEqual([...alone.rgba.slice(4 * 4, 4 * 4 + 3)])
    expect(alone.skin[5]).toBe(0)
    // The hand off the edge was not inside anything: nothing is invented there.
    expect(alone.rgba[7 * 4 + 3]).toBe(0)
    // With the hands drawn there is nothing to repair.
    expect(
      composeTrainerAssembly([shirt, { ...shirt, layer: 5 as const }], 4, 4).filledPixels
    ).toBe(0)
  })

  it('resizes a head without losing its outline', () => {
    // A 10x10 block with a one-pixel black outline, standing on row 29.
    const pixels = new Array<number>(64 * 64).fill(0)
    const ownership = new Uint8Array(64 * 64)
    for (let y = 20; y <= 29; y += 1) {
      for (let x = 20; x <= 29; x += 1) {
        pixels[y * 64 + x] = x === 20 || x === 29 || y === 20 || y === 29 ? 15 : 6
        ownership[y * 64 + x] = 1
      }
    }
    const same = scaleTrainerPart(pixels, EMERALD_STYLE_PALETTE, ownership, 1, 25, 29, 100, 64, 64)
    expect(same.pixels).toEqual(pixels)

    // At 80% about the bottom row it is 8 wide and 8 tall, still on row 29,
    // and still outlined all the way round: where two rows fold into one,
    // the darker pixel is the one kept.
    const small = scaleTrainerPart(pixels, EMERALD_STYLE_PALETTE, ownership, 1, 25, 29, 80, 64, 64)
    const filled = small.pixels.flatMap((slot, offset) => (slot === 0 ? [] : [offset]))
    expect(Math.min(...filled.map((offset) => Math.floor(offset / 64)))).toBe(22)
    expect(Math.max(...filled.map((offset) => Math.floor(offset / 64)))).toBe(29)
    expect(Math.min(...filled.map((offset) => offset % 64))).toBe(21)
    expect(Math.max(...filled.map((offset) => offset % 64))).toBe(28)
    for (let x = 21; x <= 28; x += 1) {
      expect(small.pixels[22 * 64 + x]).toBe(15)
      expect(small.pixels[29 * 64 + x]).toBe(15)
    }
    for (let y = 22; y <= 29; y += 1) {
      expect(small.pixels[y * 64 + 21]).toBe(15)
      expect(small.pixels[y * 64 + 28]).toBe(15)
    }
    expect(small.pixels[25 * 64 + 24]).toBe(6)
    expect(small.ownership[25 * 64 + 24]).toBe(1)
  })

  it('brings back a thin outline but not the dark hair that was taken off', () => {
    // A face (slot 1) with a thick block of black hair (slot 15) on top of it.
    const pixels = new Array<number>(8 * 8).fill(0)
    const ownership = new Uint8Array(8 * 8)
    for (let y = 0; y <= 3; y += 1) {
      for (let x = 1; x <= 6; x += 1) {
        pixels[y * 8 + x] = 15
        ownership[y * 8 + x] = 2
      }
    }
    for (let y = 4; y <= 6; y += 1) {
      for (let x = 2; x <= 5; x += 1) {
        pixels[y * 8 + x] = 1
        ownership[y * 8 + x] = 1
      }
    }
    const face = {
      layer: 1 as const,
      pixels,
      palette: EMERALD_STYLE_PALETTE,
      ownership,
      offsetX: 0,
      offsetY: 0
    }
    // The hair is a surface, not a line: none of it comes with the face.
    expect(composeTrainerAssembly([face], 8, 8).outlinePixels).toBe(0)
  })

  it('does not paint open air between parts that merely stand close', () => {
    // Two columns of shirt with a gap between them that is open at the top:
    // in the portrait the gap held a hand, but it is not a hole in the shirt.
    const pixels = [6, 2, 6, 0, 6, 2, 6, 0, 6, 6, 6, 0, 0, 0, 0, 0]
    const ownership = Uint8Array.from([3, 5, 3, 0, 3, 5, 3, 0, 3, 3, 3, 0, 0, 0, 0, 0])
    const shirt = {
      layer: 3 as const,
      pixels,
      palette: EMERALD_STYLE_PALETTE,
      ownership,
      offsetX: 0,
      offsetY: 0
    }
    expect(composeTrainerAssembly([shirt], 4, 4).filledPixels).toBe(0)
  })

  it('keeps an accessory whole inside the frame rather than clipping it', () => {
    const marks: TrainerAnatomyLandmarks = {
      faceCenter: 10,
      chin: 20,
      faceTop: 10,
      faceWidth: 9,
      eyeLine: 14,
      hipCenter: 10,
      hipLine: 35,
      shoeLine: 54,
      footRow: 58
    }
    // A net drawn at the far right of its own portrait, taken by a figure
    // that stands 30 pixels further right: unkept, it would leave the canvas.
    const pixels = new Array<number>(64 * 64).fill(0)
    const ownership = new Uint8Array(64 * 64)
    for (let y = 2; y <= 9; y += 1) {
      for (let x = 50; x <= 60; x += 1) {
        pixels[y * 64 + x] = 9
        ownership[y * 64 + x] = 8
      }
    }
    const [net] = trainerAccessoryPieces(pixels, ownership, marks, 64, 64)
    const [offset] = alignTrainerAssembly(
      { ...marks, faceCenter: 40 },
      [{ layer: 8, pixels, ownership: net!.ownership, landmarks: marks, piece: net }],
      64,
      64
    )
    expect(offset).toEqual({ offsetX: 3, offsetY: 0 })
  })

  it('lets a white beard travel with the face, but not a white collar', () => {
    const bearded = new Array<number>(64 * 64).fill(0)
    drawTrainer(bearded, 32)
    // A beard right across the jaw, hanging five rows over the shirt.
    for (let y = 22; y <= 26; y += 1) {
      for (let x = 28; x <= 36; x += 1) bearded[y * 64 + x] = 14
    }
    // A mouth in the middle of it is not whisker-coloured, but it is closed
    // in by the beard and comes with it.
    bearded[23 * 64 + 31] = bearded[23 * 64 + 32] = bearded[23 * 64 + 33] = 5
    const beardMask = seedTrainerAnatomy(bearded, EMERALD_STYLE_PALETTE, 64, 64)
    expect(beardMask[25 * 64 + 32]).toBe(1)
    expect(beardMask[23 * 64 + 32]).toBe(1)

    const collared = new Array<number>(64 * 64).fill(0)
    drawTrainer(collared, 32)
    // Two collar wings with the neck showing between them.
    for (let y = 22; y <= 24; y += 1) {
      for (const x of [28, 29, 30, 34, 35, 36]) collared[y * 64 + x] = 14
      for (const x of [31, 32, 33]) collared[y * 64 + x] = 2
    }
    expect(seedTrainerAnatomy(collared, EMERALD_STYLE_PALETTE, 64, 64)[23 * 64 + 29]).not.toBe(1)
  })

  it('calls a net held up beside the hat an accessory, not hair', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // A bare arm raised from the right shoulder, a handle in the cap's own
    // colour running from the cap past the fist, and the net at its end.
    for (let y = 12; y <= 22; y += 1) {
      for (let x = 42; x <= 44; x += 1) pixels[y * 64 + x] = 2
    }
    for (let x = 38; x <= 47; x += 1) pixels[10 * 64 + x] = pixels[11 * 64 + x] = 5
    for (let y = 4; y <= 12; y += 1) {
      for (let x = 48; x <= 56; x += 1) pixels[y * 64 + x] = 5
    }
    const { ownership, landmarks } = measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(ownership[8 * 64 + 52]).toBe(8)
    expect(ownership[10 * 64 + 46]).toBe(8)
    expect(ownership[9 * 64 + 32]).toBe(2)
    expect(ownership[16 * 64 + 43]).toBe(5)
    const net = trainerAccessoryPieces(pixels, ownership, landmarks, 64, 64).find(
      (piece) => piece.ownership[8 * 64 + 52] === 8
    )
    expect(net?.anchor).toBe('hand')
  })

  it('calls a rod that runs out of a sleeve an accessory, but not the sleeve', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // One pixel wide, in the shirt's colour, from the right sleeve up and out.
    for (let step = 0; step <= 20; step += 1) pixels[(33 - step) * 64 + 42 + step] = 6
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[25 * 64 + 50]).toBe(8)
    expect(mask[30 * 64 + 40]).toBe(4)
    expect(mask[30 * 64 + 24]).toBe(4)
  })

  /** drawTrainer with a band of another cloth round the hips, over legs of the given colour. */
  function drawWithBand(legs: number): number[] {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    for (let y = 30; y <= 53; y += 1) {
      for (let x = 25; x <= 39; x += 1) {
        if (y <= 32) pixels[y * 64 + x] = 12
        else if (x >= 26 && x <= 38) pixels[y * 64 + x] = x === 32 && y > 35 ? 0 : legs
      }
    }
    return pixels
  }

  it('calls a skirt over bare legs legs, and puts the waist at its top', () => {
    const pixels = drawWithBand(2)
    const { ownership, landmarks } = measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(ownership[31 * 64 + 32]).toBe(6)
    expect(ownership[45 * 64 + 29]).toBe(6)
    expect(landmarks?.hipLine).toBe(30)
  })

  it('leaves a pouch over trousers an accessory: trousers have a top of their own', () => {
    const { ownership, landmarks } = measureTrainerAnatomy(
      drawWithBand(7),
      EMERALD_STYLE_PALETTE,
      64,
      64
    )
    expect(ownership[31 * 64 + 32]).toBe(8)
    expect(landmarks?.hipLine).toBe(33)
  })

  it('puts the eye line on the eyes, not on the shadow of a fringe', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // A fringe shadow across the forehead: the busiest row of the face.
    for (let x = 29; x <= 35; x += 1) pixels[13 * 64 + x] = 15
    // Eyes two rows lower, each a white with its pupil beside it.
    pixels[14 * 64 + 30] = pixels[14 * 64 + 34] = 1
    pixels[16 * 64 + 29] = pixels[16 * 64 + 34] = 15
    pixels[16 * 64 + 30] = pixels[16 * 64 + 33] = 14
    pixels[15 * 64 + 30] = pixels[15 * 64 + 34] = 1
    expect(measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64).landmarks?.eyeLine).toBe(16)
  })

  it('calls a shirt sleeve under a waistcoat a sleeve, though the chest does not wear it', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // The right sleeve in a cloth of its own, from the shoulder to the hand.
    for (let y = 23; y <= 34; y += 1) {
      for (let x = 39; x <= 42; x += 1) pixels[y * 64 + x] = 10
    }
    const mask = seedTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(mask[28 * 64 + 41]).toBe(4)
    expect(mask[36 * 64 + 40]).toBe(5)
  })

  it('moves a joint as far as a hand correction moved it, and no further', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    const automatic = measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(
      trainerAnatomyLandmarks(pixels, EMERALD_STYLE_PALETTE, automatic.ownership, 64, 64)
    ).toEqual(automatic.landmarks)
    // The last three rows of the shirt repainted as legs: the waist is three
    // rows higher, and nothing else has moved.
    const corrected = Uint8Array.from(automatic.ownership)
    for (let y = 33; y <= 35; y += 1) {
      for (let x = 26; x <= 38; x += 1) corrected[y * 64 + x] = 6
    }
    expect(trainerAnatomyLandmarks(pixels, EMERALD_STYLE_PALETTE, corrected, 64, 64)).toEqual({
      ...automatic.landmarks,
      hipLine: 33
    })
  })

  it('draws the scalp a hairstyle sat on when it goes onto another face', () => {
    // 8x8. One portrait has a low fringe: hair on rows 2-3, face on rows 4-6.
    // The other has a high hairline: hair on row 0 only, face from row 1 down.
    const fringed = new Array<number>(64).fill(0)
    const fringedMask = new Uint8Array(64)
    const high = new Array<number>(64).fill(0)
    const highMask = new Uint8Array(64)
    for (let x = 2; x <= 5; x += 1) {
      for (let y = 0; y <= 6; y += 1) {
        fringed[y * 8 + x] = y < 2 ? 0 : y <= 3 ? 5 : 1
        fringedMask[y * 8 + x] = y < 2 ? 0 : y <= 3 ? 2 : 1
        high[y * 8 + x] = y === 0 ? 5 : 2
        highMask[y * 8 + x] = y === 0 ? 2 : 1
      }
    }
    const part = (
      layer: 1 | 2,
      pixels: number[],
      ownership: Uint8Array
    ): Parameters<typeof composeTrainerAssembly>[0][number] => ({
      layer,
      pixels,
      palette: EMERALD_STYLE_PALETTE,
      ownership,
      offsetX: 0,
      offsetY: 0
    })
    const mixed = composeTrainerAssembly(
      [part(1, fringed, fringedMask), part(2, high, highMask)],
      8,
      8
    )
    // Rows 1-3 over the face are skin now, in the face's own tone for the
    // tone the scalp had (the second of the ramp).
    expect(mixed.filledPixels).toBe(12)
    expect(mixed.skin[2 * 8 + 3]).toBe(1)
    expect([...mixed.rgba.slice((2 * 8 + 3) * 4, (2 * 8 + 3) * 4 + 3)]).toEqual([
      Math.round((29 * 255) / 31),
      Math.round((22 * 255) / 31),
      Math.round((18 * 255) / 31)
    ])
    // Its own hair needs nothing: the portrait rebuilds exactly.
    expect(
      composeTrainerAssembly([part(1, fringed, fringedMask), part(2, fringed, fringedMask)], 8, 8)
        .filledPixels
    ).toBe(0)
  })

  it('keeps the face beside resized hair, for the scalp to be read from', () => {
    const pixels = new Array<number>(64).fill(0)
    const ownership = new Uint8Array(64)
    for (let x = 2; x <= 5; x += 1) {
      pixels[x] = 5
      ownership[x] = 2
      pixels[8 + x] = 1
      ownership[8 + x] = 1
    }
    const alone = scaleTrainerPart(pixels, EMERALD_STYLE_PALETTE, ownership, 2, 3, 0, 100, 8, 8)
    const withFace = scaleTrainerPart(
      pixels,
      EMERALD_STYLE_PALETTE,
      ownership,
      2,
      3,
      0,
      100,
      8,
      8,
      [1]
    )
    expect(alone.ownership[8 + 3]).toBe(0)
    expect(withFace.ownership[8 + 3]).toBe(1)
    expect(withFace.ownership[3]).toBe(2)
  })

  it('hangs a face with a long neck by its eyes and tucks the neck behind the body', () => {
    const marks = (patch: Partial<TrainerAnatomyLandmarks>): TrainerAnatomyLandmarks => ({
      faceCenter: 4,
      chin: 5,
      faceTop: 1,
      faceWidth: 3,
      eyeLine: 2,
      hipCenter: 4,
      hipLine: 9,
      shoeLine: 12,
      footRow: 13,
      ...patch
    })
    // 8 wide. The base: a collar on rows 6-7. The newcomer: a face whose skin
    // runs three rows further under the eyes than the base's did (a neck).
    const body = new Array<number>(8 * 16).fill(0)
    const bodyMask = new Uint8Array(8 * 16)
    const head = new Array<number>(8 * 16).fill(0)
    const headMask = new Uint8Array(8 * 16)
    for (let x = 3; x <= 5; x += 1) {
      for (const y of [6, 7]) {
        body[y * 8 + x] = 6
        bodyMask[y * 8 + x] = 3
      }
      for (let y = 1; y <= 8; y += 1) {
        head[y * 8 + x] = 1
        headMask[y * 8 + x] = 1
      }
    }
    const base = marks({})
    const own = marks({ chin: 8 })
    const [face] = alignTrainerAssembly(
      base,
      [{ layer: 1, pixels: head, ownership: headMask, landmarks: own }],
      8,
      16
    )
    // By the chin alone it would sit three rows up; the eyes bring it back.
    expect(face).toEqual({ offsetX: 0, offsetY: 0, behindBelow: 5 })
    const built = composeTrainerAssembly(
      [
        {
          layer: 3,
          pixels: body,
          palette: EMERALD_STYLE_PALETTE,
          ownership: bodyMask,
          offsetX: 0,
          offsetY: 0
        },
        { layer: 1, pixels: head, palette: EMERALD_STYLE_PALETTE, ownership: headMask, ...face! }
      ],
      8,
      16
    )
    // The collar is still collar on rows 6-7; the neck shows only below it.
    expect(built.skin[6 * 8 + 4]).toBe(0)
    expect(built.skin[5 * 8 + 4]).toBe(1)
    expect(built.skin[8 * 8 + 4]).toBe(1)
  })

  it('finds what hair is made of and redraws it in another material', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    // Shade the cap with its darker red, and shadow the grey trousers.
    for (let x = 27; x <= 37; x += 1) pixels[11 * 64 + x] = 13
    for (let x = 26; x <= 38; x += 1) pixels[39 * 64 + x] = 11
    const { ownership } = measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    // The cap is slot 5 with slot 13 as its shadow: one hue, lightest first.
    const hair = trainerPartMaterial(pixels, EMERALD_STYLE_PALETTE, ownership, 2)
    expect(hair?.slots).toEqual([5, 13])
    // The portrait's materials offer themselves as colours. The greys are
    // one of them (the white of the eyes with the two trouser greys),
    // lightest first; skin and the outline never are.
    const ramps = trainerPaletteRamps(pixels, EMERALD_STYLE_PALETTE)
    const greys = ramps.find((ramp) => ramp.includes(EMERALD_STYLE_PALETTE[7]!))!
    expect(greys.indexOf(EMERALD_STYLE_PALETTE[7]!)).toBeLessThan(
      greys.indexOf(EMERALD_STYLE_PALETTE[11]!)
    )
    expect(ramps.flat()).not.toContain(EMERALD_STYLE_PALETTE[1])
    expect(ramps.flat()).not.toContain(EMERALD_STYLE_PALETTE[15])
    // Redrawn: only the hair's two slots change, light to light, dark to dark.
    const redrawn = recolourTrainerPalette(EMERALD_STYLE_PALETTE, hair!.slots, greys)
    expect(redrawn[5]).toBe(greys[0])
    expect(redrawn[13]).toBe(greys[greys.length - 1])
    expect(redrawn.filter((color, slot) => color !== EMERALD_STYLE_PALETTE[slot])).toHaveLength(2)
  })

  it('says how a figure stands and holds its arms', () => {
    const pixels = new Array<number>(64 * 64).fill(0)
    drawTrainer(pixels, 32)
    const still = measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(trainerPose(pixels, still.ownership, still.landmarks!, 64, 64)).toEqual({
      arms: 'down',
      stance: 'together',
      hair: 'short'
    })
    // The right arm lifted past the head, and the feet set wide apart.
    for (let y = 23; y <= 37; y += 1) {
      for (let x = 39; x <= 41; x += 1) pixels[y * 64 + x] = 0
    }
    for (let y = 8; y <= 22; y += 1) {
      for (let x = 39; x <= 44; x += 1) pixels[y * 64 + x] = 6
    }
    for (let y = 5; y <= 7; y += 1) {
      for (let x = 41; x <= 44; x += 1) pixels[y * 64 + x] = 2
    }
    for (let y = 54; y <= 58; y += 1) {
      for (let x = 17; x <= 24; x += 1) pixels[y * 64 + x] = 8
      for (let x = 40; x <= 47; x += 1) pixels[y * 64 + x] = 8
    }
    const moving = measureTrainerAnatomy(pixels, EMERALD_STYLE_PALETTE, 64, 64)
    expect(trainerPose(pixels, moving.ownership, moving.landmarks!, 64, 64)).toMatchObject({
      arms: 'raised',
      stance: 'wide'
    })
  })

  it('calls an arm out only when the hand is well clear of the body', () => {
    const landmarks: TrainerAnatomyLandmarks = {
      faceCenter: 32,
      chin: 15,
      faceTop: 4,
      faceWidth: 12,
      eyeLine: 9,
      hipCenter: 32,
      hipLine: 35,
      shoeLine: 55,
      footRow: 60
    }
    // A torso of twenty rows; one sleeve ending in a 4x4 hand at chest
    // height, `reach` pixels to the right of the face's middle.
    const pose = (reach: number): string => {
      const pixels = new Array<number>(64 * 64).fill(0)
      const ownership = new Uint8Array(64 * 64)
      for (let x = 32; x <= 32 + reach; x += 1) {
        for (let y = 20; y <= 23; y += 1) {
          pixels[y * 64 + x] = 1
          ownership[y * 64 + x] = x > 32 + reach - 4 ? 5 : 4
        }
      }
      return trainerPose(pixels, ownership, landmarks, 64, 64).arms
    }
    // A ball held at the chest a forearm from the body is a bent arm (May,
    // the FRLG Camper); a full reach is out (the Expert, the Interviewer).
    expect(pose(21)).toBe('bent')
    expect(pose(27)).toBe('out')
  })

  it('cuts one part out of a portrait, cropped to what is there', () => {
    const pixels = [0, 0, 0, 0, 0, 5, 5, 5, 0, 5, 5, 5, 0, 1, 1, 0]
    const ownership = Uint8Array.from([0, 0, 0, 0, 0, 2, 2, 2, 0, 2, 2, 2, 0, 1, 1, 0])
    expect(trainerPartCutout(pixels, ownership, [2], 4, 4)).toEqual({
      width: 3,
      height: 2,
      pixels: [5, 5, 5, 5, 5, 5]
    })
    // Next to nothing of a part is not worth a picture.
    expect(trainerPartCutout(pixels, ownership, [1], 4, 4)).toBeNull()
  })

  it('brushes opaque pixels without claiming transparent neighbours', () => {
    const pixels = [1, 0, 1, 1, 1, 0, 1, 1, 1]
    const mask = assignTrainerAnatomyBrush(new Uint8Array(9), pixels, 3, 3, 4, 6, 1)
    expect([...mask]).toEqual([0, 0, 0, 6, 6, 0, 0, 6, 0])
  })

  it('fills one material of one part, shading and outline included', () => {
    // Two rows of four. Grey cloth in two shades (10, 11) beside red cloth
    // (12), with a black outline pixel under it.
    const pixels = [10, 11, 12, 10, 10, 11, 15, 12]
    const before = Uint8Array.from([3, 3, 6, 6, 4, 3, 3, 6])
    const mask = floodAssignTrainerAnatomy(before, pixels, EMERALD_STYLE_PALETTE, 4, 2, 0, 8)
    // Both shades of the grey labelled torso go; the grey that was a sleeve,
    // the red, and the grey beyond the red stay. The outline, left with no
    // torso beside it, follows.
    expect([...mask]).toEqual([8, 8, 6, 6, 4, 8, 8, 6])
    // With torso still beside it, the outline stays where it was.
    const kept = Uint8Array.from([3, 3, 3, 6, 4, 3, 3, 6])
    expect(floodAssignTrainerAnatomy(kept, pixels, EMERALD_STYLE_PALETTE, 4, 2, 0, 8)[6]).toBe(3)
  })

  it('fills a whole region of one part whatever it is made of', () => {
    const pixels = [10, 11, 12, 10, 10, 11, 15, 12]
    const before = Uint8Array.from([3, 3, 6, 6, 4, 3, 3, 6])
    expect([...floodAssignTrainerAnatomyPart(before, pixels, 4, 2, 2, 8)]).toEqual([
      3, 3, 8, 8, 4, 3, 3, 8
    ])
  })

  it('isolates and clears one layer without disturbing another', () => {
    const pixels = [0, 2, 3, 4]
    const mask = Uint8Array.from([0, 5, 6, 5])
    expect(pixelsForTrainerAnatomyLayer(pixels, mask, 5)).toEqual([0, 2, 0, 4])
    expect([...clearTrainerAnatomyLayer(mask, 5)]).toEqual([0, 0, 6, 0])
  })

  it('round-trips valid stored masks and rejects malformed data', () => {
    expect([...parseStoredTrainerAnatomy('[0,1,8]', 3)!]).toEqual([0, 1, 8])
    expect(parseStoredTrainerAnatomy('[0,9,1]', 3)).toBeNull()
    expect(parseStoredTrainerAnatomy('nope', 3)).toBeNull()
    expect(trainerAnatomyFingerprint([0, 1, 2])).toBe(trainerAnatomyFingerprint([0, 1, 2]))
    expect(trainerAnatomyFingerprint([0, 1, 2])).not.toBe(trainerAnatomyFingerprint([0, 1, 3]))
  })

  it('regenerates untouched vertical-only masks but preserves edited masks', () => {
    const { pixels, palette, oldSeed } = loweredHandsFixture()
    const migrated = resolveStoredTrainerAnatomy(
      null,
      JSON.stringify([...oldSeed]),
      pixels,
      palette,
      64,
      64
    )
    expect(migrated.authored).toBe(false)
    expect(migrated.ownership[40 * 64 + 12]).toBe(5)

    const edited = Uint8Array.from(oldSeed)
    edited[40 * 64 + 32] = 3
    const preserved = resolveStoredTrainerAnatomy(
      null,
      JSON.stringify([...edited]),
      pixels,
      palette,
      64,
      64
    )
    expect(preserved.authored).toBe(true)
    expect(preserved.ownership[40 * 64 + 32]).toBe(3)
    expect(preserved.ownership[40 * 64 + 12]).toBe(6)
  })

  it('round-trips v3 ownership provenance', () => {
    const { pixels, palette } = loweredHandsFixture()
    const ownership = seedTrainerAnatomy(pixels, palette, 64, 64)
    const resolved = resolveStoredTrainerAnatomy(
      serializeStoredTrainerAnatomy(ownership, true),
      null,
      pixels,
      palette,
      64,
      64
    )
    expect(resolved.authored).toBe(true)
    expect([...resolved.ownership]).toEqual([...ownership])
  })

  it('refreshes an automatic v3 mask when the seed algorithm improves', () => {
    const { pixels, palette, oldSeed } = loweredHandsFixture()
    const resolved = resolveStoredTrainerAnatomy(
      serializeStoredTrainerAnatomy(oldSeed, false),
      null,
      pixels,
      palette,
      64,
      64
    )
    expect(resolved.authored).toBe(false)
    expect(resolved.ownership[40 * 64 + 12]).toBe(5)
  })

  it('composes owned parts in layer order and reports clipping and overlap', () => {
    const lower = {
      layer: 6 as const,
      pixels: [1, 0, 0, 0],
      palette: [0, 0x001f],
      ownership: Uint8Array.from([6, 0, 0, 0]),
      offsetX: 1,
      offsetY: 0
    }
    const upper = {
      layer: 2 as const,
      pixels: [0, 2, 0, 2],
      palette: [0, 0, 0x7c00],
      ownership: Uint8Array.from([0, 2, 0, 2]),
      offsetX: 0,
      offsetY: -1
    }
    const result = composeTrainerAssembly([upper, lower], 2, 2)
    expect(result.placedPixels).toBe(2)
    expect(result.overlapPixels).toBe(1)
    expect(result.clippedPixels).toBe(1)
    expect(result.sourceColors).toBe(2)
    expect([...result.rgba.slice(4, 8)]).toEqual([0, 0, 255, 255])
  })
})
