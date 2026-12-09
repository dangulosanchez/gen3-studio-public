import { unpackBgr555 } from '@gen3/gba-graphics/color'

/**
 * A trainer portrait stays one ordinary 64×64 indexed sprite in the ROM.
 * These values are editor-only ownership labels: every opaque source pixel
 * belongs to at most one anatomical/wardrobe part. Zero deliberately means
 * "not decided yet" rather than transparency; the source pixels remain the
 * authority for whether a cell is transparent.
 */
export const TRAINER_ANATOMY_LAYERS = [
  { id: 0, key: 'unassigned', label: 'Unassigned', color: '#eb5c71' },
  { id: 1, key: 'face', label: 'Face / head', color: '#ffd18d' },
  { id: 2, key: 'hair', label: 'Hair / hat', color: '#ba8cff' },
  { id: 3, key: 'torso', label: 'Torso / top', color: '#69d09b' },
  { id: 4, key: 'sleeves', label: 'Sleeves / arms', color: '#63b3ed' },
  { id: 5, key: 'hands', label: 'Hands / skin', color: '#f3a66f' },
  { id: 6, key: 'legs', label: 'Legs / pants', color: '#e5b45a' },
  { id: 7, key: 'shoes', label: 'Shoes', color: '#d6dde8' },
  { id: 8, key: 'accessory', label: 'Accessories', color: '#ef7ca9' }
] as const

export type TrainerAnatomyLayer = (typeof TRAINER_ANATOMY_LAYERS)[number]['id']

export interface TrainerAnatomyCounts {
  readonly opaque: number
  readonly assigned: number
  readonly unassigned: number
  readonly byLayer: readonly number[]
}

export interface ResolvedTrainerAnatomy {
  readonly ownership: Uint8Array
  readonly authored: boolean
}

export const EMERALD_TRAINER_PORTRAIT_NAMES = [
  'Hiker',
  'Aqua Grunt M',
  'Pokémon Breeder F',
  'Cooltrainer M',
  'Bird Keeper',
  'Collector',
  'Aqua Grunt F',
  'Swimmer M',
  'Magma Grunt M',
  'Expert M',
  'Aqua Admin M',
  'Black Belt',
  'Aqua Admin F',
  'Archie',
  'Hex Maniac',
  'Aroma Lady',
  'Ruin Maniac',
  'Interviewer',
  'Tuber F',
  'Tuber M',
  'Cooltrainer F',
  'Lady',
  'Beauty',
  'Rich Boy',
  'Expert F',
  'Pokémaniac',
  'Magma Grunt F',
  'Guitarist',
  'Kindler',
  'Camper',
  'Picnicker',
  'Bug Maniac',
  'Pokémon Breeder M',
  'Psychic M',
  'Psychic F',
  'Gentleman',
  'Sidney',
  'Phoebe',
  'Glacia',
  'Drake',
  'Roxanne',
  'Brawly',
  'Wattson',
  'Flannery',
  'Norman',
  'Winona',
  'Tate & Liza',
  'Juan',
  'School Kid M',
  'School Kid F',
  'Sr. & Jr.',
  'Pokéfan M',
  'Pokéfan F',
  'Youngster',
  'Wallace',
  'Fisherman',
  'Cycling Triathlete M',
  'Cycling Triathlete F',
  'Running Triathlete M',
  'Running Triathlete F',
  'Swimming Triathlete M',
  'Swimming Triathlete F',
  'Dragon Tamer',
  'Ninja Boy',
  'Battle Girl',
  'Parasol Lady',
  'Swimmer F',
  'Twins',
  'Sailor',
  'Magma Admin',
  'Wally',
  'Brendan',
  'May',
  'Bug Catcher',
  'Pokémon Ranger M',
  'Pokémon Ranger F',
  'Maxie',
  'Lass',
  'Young Couple',
  'Old Couple',
  'Sis & Bro',
  'Steven',
  'Anabel',
  'Tucker',
  'Spenser',
  'Greta',
  'Noland',
  'Lucy',
  'Brandon',
  'Red',
  'Leaf',
  'R/S Brendan',
  'R/S May'
] as const

export interface TrainerAnatomyStudySource {
  readonly id: number
  readonly family: string
  readonly reason: string
}

/**
 * A deliberately broad first study shelf. The workshop itself works for all
 * 93 portrait slots; these shortcuts cover different proportions and poses.
 */
export const TRAINER_ANATOMY_STUDY_SET: readonly TrainerAnatomyStudySource[] = [
  { id: 3, family: 'upright', reason: 'clean adult standing anatomy' },
  { id: 11, family: 'martial', reason: 'loose trousers and extreme limbs' },
  { id: 14, family: 'draped', reason: 'hair, dress, and hand overlap' },
  { id: 23, family: 'formal', reason: 'slim jacket and straight legs' },
  { id: 27, family: 'casual', reason: 'clear head boundary and asymmetric stance' },
  { id: 29, family: 'youth', reason: 'shorts and compact proportions' },
  { id: 35, family: 'formal', reason: 'coat merged with lower silhouette' },
  { id: 48, family: 'youth', reason: 'small body and large head ratio' },
  { id: 62, family: 'dynamic', reason: 'cape and airborne leg overlap' },
  { id: 68, family: 'workwear', reason: 'wide shoulders and uniform trousers' },
  { id: 74, family: 'athletic', reason: 'wide pose and layered utility clothing' },
  { id: 81, family: 'formal', reason: 'clean face and long split coat' }
]

interface Bounds {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

interface HorizontalRun {
  readonly left: number
  readonly right: number
}

interface OpaqueComponent {
  readonly offsets: readonly number[]
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

function opaqueBounds(pixels: readonly number[], width: number, height: number): Bounds | null {
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let offset = 0; offset < width * height; offset += 1) {
    if ((pixels[offset] ?? 0) === 0) continue
    const x = offset % width
    const y = Math.floor(offset / width)
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  return right < left
    ? null
    : { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1 }
}

function looksLikeSkin(color: number): boolean {
  const { red, green, blue } = unpackBgr555(color)
  // Deliberately permissive: this is a starting suggestion, not a semantic
  // promise. Warm highlights and shadows pass; grey, blue, and green clothes
  // do not. The per-pixel workshop is where edge cases are corrected.
  return red >= 14 && red >= green && green >= blue && red - blue >= 3 && green >= 6
}

function matchingComponentsInRows(
  width: number,
  height: number,
  firstY: number,
  lastY: number,
  included: (offset: number) => boolean,
  reach = 1
): OpaqueComponent[] {
  const seen = new Uint8Array(width * height)
  const components: OpaqueComponent[] = []
  const top = Math.max(0, firstY)
  const bottom = Math.min(height - 1, lastY)
  for (let y = top; y <= bottom; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const start = y * width + x
      if (seen[start] || !included(start)) continue
      const offsets: number[] = []
      const stack = [start]
      let left = x
      let right = x
      let componentTop = y
      let componentBottom = y
      while (stack.length > 0) {
        const at = stack.pop()!
        if (seen[at] || !included(at)) continue
        const atX = at % width
        const atY = Math.floor(at / width)
        if (atY < top || atY > bottom) continue
        seen[at] = 1
        offsets.push(at)
        left = Math.min(left, atX)
        right = Math.max(right, atX)
        componentTop = Math.min(componentTop, atY)
        componentBottom = Math.max(componentBottom, atY)
        for (let dy = -reach; dy <= reach; dy += 1) {
          for (let dx = -reach; dx <= reach; dx += 1) {
            if (dx === 0 && dy === 0) continue
            const nextX = atX + dx
            const nextY = atY + dy
            if (nextX < 0 || nextX >= width || nextY < top || nextY > bottom) continue
            stack.push(nextY * width + nextX)
          }
        }
      }
      components.push({ offsets, left, top: componentTop, right, bottom: componentBottom })
    }
  }
  return components
}

/**
 * Which palette slots are skin. Every Emerald portrait, and everything the
 * concept-art compiler writes, keeps a three-tone skin ramp in slots 1–3,
 * light to dark; FireRed's portraits keep the same ramp one slot later. So
 * the ramp's position is a far better witness than warmth: a red cap, a brown
 * suit and blond hair are all warm. Only a palette with no such ramp falls
 * back to the permissive colour test.
 */
function skinSlots(palette: readonly number[]): boolean[] {
  const brightness = (slot: number): number => {
    const { red, green, blue } = unpackBgr555(palette[slot] ?? 0)
    return red + green + blue
  }
  for (let first = 1; first <= 13; first += 1) {
    const light = unpackBgr555(palette[first] ?? 0)
    const peach =
      light.red >= 27 &&
      light.blue >= 16 &&
      light.red - light.green >= 2 &&
      light.red - light.green <= 7 &&
      light.green - light.blue >= 0 &&
      light.green - light.blue <= 7
    if (
      peach &&
      looksLikeSkin(palette[first + 1] ?? 0) &&
      looksLikeSkin(palette[first + 2] ?? 0) &&
      brightness(first) > brightness(first + 1) &&
      brightness(first + 1) > brightness(first + 2)
    ) {
      return Array.from({ length: 16 }, (_, slot) => slot >= first && slot <= first + 2)
    }
  }
  return Array.from({ length: 16 }, (_, slot) => slot > 0 && looksLikeSkin(palette[slot] ?? 0))
}

/**
 * Groups palette slots into shade ramps: runs of neighbouring slots that
 * darken step by step in one hue. Emerald palettes are written that way, and
 * a ramp is one material: the darker grey at a trouser hem is still the
 * trousers, where the next ramp along is the shoes. Each slot maps to the
 * first slot of its ramp.
 */
function shadeRamps(palette: readonly number[]): Uint8Array {
  const ramps = new Uint8Array(16)
  const describe = (slot: number): { sum: number; saturation: number; hue: number } => {
    const { red, green, blue } = unpackBgr555(palette[slot] ?? 0)
    const most = Math.max(red, green, blue)
    const spread = most - Math.min(red, green, blue)
    const sixth =
      spread === 0
        ? 0
        : most === red
          ? ((green - blue) / spread + 6) % 6
          : most === green
            ? (blue - red) / spread + 2
            : (red - green) / spread + 4
    return { sum: red + green + blue, saturation: most === 0 ? 0 : spread / most, hue: sixth * 60 }
  }
  for (let slot = 1; slot < 16; slot += 1) {
    ramps[slot] = slot
    if (slot === 1) continue
    const lighter = describe(slot - 1)
    const darker = describe(slot)
    const hueGap = Math.abs(lighter.hue - darker.hue)
    const sameHue =
      (lighter.saturation < 0.2 && darker.saturation < 0.2) ||
      (Math.abs(lighter.saturation - darker.saturation) <= 0.35 &&
        Math.min(hueGap, 360 - hueGap) <= 35)
    if (sameHue && darker.sum < lighter.sum && darker.sum * 2 >= lighter.sum) {
      ramps[slot] = ramps[slot - 1]
    }
  }
  return ramps
}

const NEIGHBOURS = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1]
] as const

/**
 * Where a figure's joints are, in sprite pixels. Two portraits drawn in
 * different places on their canvases can only exchange parts if each part is
 * moved so that its joint meets the other's: a head by its chin, a torso by
 * its neck, legs by the waist.
 */
export interface TrainerAnatomyLandmarks {
  /** The face's horizontal middle, and the row its skin ends on. */
  readonly faceCenter: number
  readonly chin: number
  readonly faceTop: number
  readonly faceWidth: number
  /** The row the eyes are on: where a fringe or a cap brim has to stop. */
  readonly eyeLine: number
  /** The waist: the first row of the legs, and their middle on that row. */
  readonly hipCenter: number
  readonly hipLine: number
  /** The first row of the shoes, and the last row of the feet. */
  readonly shoeLine: number
  readonly footRow: number
}

/**
 * Seeds one figure, writing only its own opaque pixels into `ownership`.
 *
 * The body is located from landmarks rather than from fixed fractions of the
 * bounding box, because a tall hat, a crouch or a fishing rod all move the
 * box without moving the anatomy: the face is found as skin, the chin ends
 * the head, and the waist and shoe lines sit where the clothing's colours
 * actually change. Proportions measured from the chin are only the fallback.
 */
function seedFigure(
  pixels: readonly number[],
  palette: readonly number[],
  width: number,
  height: number,
  ownership: Uint8Array,
  alone = false
): TrainerAnatomyLandmarks | null {
  const bounds = opaqueBounds(pixels, width, height)
  if (!bounds) return null
  const size = width * height
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : (pixels[y * width + x] ?? 0)
  const skinSlot = skinSlots(palette)
  const ramp = shadeRamps(palette)

  // A near-black colour draws the outlines; a near-white one draws eyes.
  // Art without either simply has none.
  let outline = -1
  let white = -1
  let darkest = 16
  let lightest = 86
  const opaqueXs: number[] = []
  const inUse = new Array<boolean>(16).fill(false)
  for (let offset = 0; offset < size; offset += 1) {
    const slot = pixels[offset] ?? 0
    if (slot === 0) continue
    inUse[slot] = true
    opaqueXs.push(offset % width)
  }
  for (let slot = 1; slot < 16; slot += 1) {
    if (!inUse[slot]) continue
    const { red, green, blue } = unpackBgr555(palette[slot] ?? 0)
    if (red + green + blue < darkest) {
      darkest = red + green + blue
      outline = slot
    }
    if (red + green + blue > lightest && !skinSlot[slot]) {
      lightest = red + green + blue
      white = slot
    }
  }
  opaqueXs.sort((left, right) => left - right)
  // Median rather than bounding-box centre: a fishing rod, cape, or guitar
  // can widen one side without moving the trainer's actual body axis.
  const center = opaqueXs[Math.floor(opaqueXs.length / 2)] ?? 0

  // --- Face: the skin island with hair over it and eyes in it. Size and
  // position only break ties, because a fist raised overhead is higher than
  // the face and a bare chest or a pair of bare legs is larger.
  const rowCount = new Uint8Array(height)
  const rowLeft = new Int16Array(height)
  const rowRight = new Int16Array(height)
  const measureRows = (offsets: readonly number[]): void => {
    rowCount.fill(0)
    rowLeft.fill(width)
    rowRight.fill(-1)
    for (const offset of offsets) {
      const x = offset % width
      const y = Math.floor(offset / width)
      rowCount[y] += 1
      rowLeft[y] = Math.min(rowLeft[y], x)
      rowRight[y] = Math.max(rowRight[y], x)
    }
  }
  interface FaceCandidate {
    readonly component: OpaqueComponent
    score: number
    readonly isHead: boolean
    readonly count: number
    readonly left: number
    readonly right: number
    readonly plainlyAFace: boolean
    readonly hairAbove: number
    readonly featureRows: number
  }
  const candidates: FaceCandidate[] = []
  for (const component of matchingComponentsInRows(
    width,
    height,
    bounds.top,
    bounds.bottom,
    (offset) => skinSlot[pixels[offset] ?? 0] === true
  )) {
    // A head starts in the upper half; white socks between bare shins look
    // too much like eyes to let legs compete.
    if (component.top > bounds.top + bounds.height * 0.5) continue
    measureRows(component.offsets)
    let count = 0
    let sumX = 0
    let featureRows = 0
    let eyeWhites = 0
    let darkFeatures = 0
    let left = width
    let right = -1
    for (let y = component.top; y <= Math.min(component.bottom, component.top + 13); y += 1) {
      count += rowCount[y]
      sumX += ((rowLeft[y] + rowRight[y]) / 2) * rowCount[y]
      if (y < component.top + 8) {
        left = Math.min(left, rowLeft[y])
        right = Math.max(right, rowRight[y])
      }
      if (rowRight[y] - rowLeft[y] + 1 > rowCount[y]) featureRows += 1
      for (let x = rowLeft[y] + 1; x < rowRight[y]; x += 1) {
        if (at(x, y) === white) eyeWhites += 1
        else if (at(x, y) === outline) darkFeatures += 1
      }
    }
    if (count < 12) continue
    let hairAbove = 0
    for (let y = component.top - 4; y <= component.top + 1; y += 1) {
      for (let x = left; x <= right; x += 1) {
        const slot = at(x, y)
        if (slot !== 0 && slot !== outline && !skinSlot[slot]) hairAbove += 1
      }
    }
    const score =
      3 * Math.min(hairAbove, 30) +
      (eyeWhites >= 2 ? 60 : 0) +
      6 * Math.min(featureRows, 4) +
      Math.min(count, 60) -
      5 * Math.abs(sumX / count - center) -
      2 * (component.top - bounds.top)
    candidates.push({
      component,
      score,
      isHead: hairAbove >= 15 && eyeWhites + darkFeatures >= 2,
      count,
      left,
      right,
      plainlyAFace: eyeWhites > 0 && hairAbove >= 15,
      hairAbove,
      featureRows
    })
  }
  // A bare chest or bare legs sit under a head; a head sits under nothing.
  // (Hair lit with skin tones sits over the face, but has no eyes in it.)
  for (const candidate of candidates) {
    const underAHead = candidates.some(
      (other) =>
        other.isHead &&
        other.component.top < candidate.component.top &&
        other.left <= candidate.right &&
        other.right >= candidate.left
    )
    if (underAHead) candidate.score -= 60
  }
  candidates.sort((first, second) => second.score - first.score)

  const first = candidates[0]

  // Two faces mean two people (Twins, Sr. and Jr.). Cut between them down
  // the emptiest column and seed each as a figure of its own. A second face
  // whose eyes are hidden (the Interviewer's cameraman) still counts when it
  // is a full head of hair level with the first; an arm or a knee is not.
  const partner = alone
    ? undefined
    : candidates.find(
        (other) =>
          other !== first &&
          (other.plainlyAFace ||
            (other.hairAbove >= 30 &&
              other.featureRows >= 3 &&
              other.count * 10 >= first.count * 7 &&
              Math.abs(other.component.top - first.component.top) <= 6)) &&
          other.count * 2 >= first.count &&
          (other.left > first.right + 2 || other.right < first.left - 2)
      )
  if (first && partner) {
    const from = Math.min(first.right, partner.right) + 1
    const to = Math.max(first.left, partner.left)
    let seam = from
    let fewest = Infinity
    for (let x = from; x <= to; x += 1) {
      let filled = 0
      for (let y = 0; y < height; y += 1) if (at(x, y) !== 0) filled += 1
      if (filled < fewest) {
        fewest = filled
        seam = x
      }
    }
    // The landmarks reported are those of whoever stands on the first face's
    // side: a portrait of two has one set of joints to offer a builder.
    const firstIsLeft = first.right < seam
    const [left, right] = [true, false].map((leftSide) =>
      seedFigure(
        pixels.map((slot, offset) => (offset % width < seam === leftSide ? slot : 0)),
        palette,
        width,
        height,
        ownership,
        true
      )
    )
    return (firstIsLeft ? left : right) ?? left ?? right ?? null
  }

  const face = new Uint8Array(size)
  // Without any skin to find, fall back to where a head normally sits.
  let faceTop = bounds.top + Math.round(bounds.height * 0.1)
  let chin = bounds.top + Math.floor(bounds.height * 0.3)
  let faceLeft = center - 5
  let faceRight = center + 5
  rowLeft.fill(width)
  rowRight.fill(-1)
  if (first) {
    // The face is all the skin in a column one face wide, from the top of
    // its island down. Sunglasses split it in two, so a gap of up to three
    // rows is stepped over; a lone pixel does not end a gap, because caps
    // and hats borrow the lightest skin tone for their highlights.
    rowCount.fill(0)
    for (let y = first.component.top; y < height; y += 1) {
      for (let x = first.left - 1; x <= first.right + 1; x += 1) {
        if (!skinSlot[at(x, y)]) continue
        rowCount[y] += 1
        rowLeft[y] = Math.min(rowLeft[y], x)
        rowRight[y] = Math.max(rowRight[y], x)
      }
    }
    faceTop = first.component.top
    // It ends where the skin does (a collar), or at the neck: the first
    // place it narrows and then widens again into bare shoulders. Measured
    // by extent, not pixel count, because eyes and beards thin a row of the
    // face without narrowing it, and only looked for below eye level,
    // because sunglasses narrow a row to nothing.
    chin = faceTop
    let widest = 0
    let neck = Infinity
    for (let y = faceTop, gap = 0; y <= Math.min(height - 1, faceTop + 13) && gap <= 3; y += 1) {
      if (rowCount[y] < 2) {
        gap += 1
        continue
      }
      gap = 0
      const extent = rowRight[y] - rowLeft[y] + 1
      if (y - faceTop < 8) widest = Math.max(widest, extent)
      if (y - faceTop >= 7) {
        if (extent <= widest * 0.45) neck = Math.min(neck, extent)
        else if (extent >= neck + 4) break
      }
      chin = y
    }
    faceLeft = width
    faceRight = -1
    for (let y = 0; y < height; y += 1) {
      if (y < faceTop || y > chin) {
        rowLeft[y] = width
        rowRight[y] = -1
        continue
      }
      for (let x = first.left - 1; x <= first.right + 1; x += 1) {
        if (skinSlot[at(x, y)]) face[y * width + x] = 1
      }
      faceLeft = Math.min(faceLeft, rowLeft[y])
      faceRight = Math.max(faceRight, rowRight[y])
    }
  }
  const faceCenter = Math.round((faceLeft + faceRight) / 2)

  // --- Hair and hat: the colours that sit over and beside the face.
  const capCount = new Array<number>(16).fill(0)
  for (let y = Math.max(bounds.top, faceTop - 10); y <= chin; y += 1) {
    for (let x = faceLeft - 4; x <= faceRight + 4; x += 1) {
      const overFace = x >= faceLeft && x <= faceRight
      if (overFace ? y >= faceTop + 2 : y > chin - 3) continue
      const slot = at(x, y)
      if (slot !== 0 && slot !== outline && !skinSlot[slot]) capCount[slot] += 1
    }
  }
  const cap = capCount.map((count) => count >= 3)

  // Eyes, mouth and glasses sit between the cheeks and are not hair colours.
  // The eyes are the busiest such row in the upper two thirds of the face.
  let eyeLine = faceTop + Math.round((chin - faceTop) * 0.4)
  let busiest = 0
  // The shadow under a fringe or a cap brim is the busiest row of many
  // faces, three rows above the eyes. An eye is more particular than that:
  // a white pixel with something drawn right beside it. Where a face shows
  // such whites in its upper half, the first row with the most of them is
  // the eye line; only without any (sunglasses, eyes shut) does the busiest
  // row stand in.
  let whitest = 0
  for (let y = faceTop; y <= chin; y += 1) {
    let features = 0
    let whites = 0
    for (let x = rowLeft[y] + 1; x < rowRight[y]; x += 1) {
      const slot = at(x, y)
      if (slot === 0 || !(slot === outline || slot === white || !cap[slot])) continue
      face[y * width + x] = 1
      if (!skinSlot[slot]) features += 1
      if (slot !== white) continue
      const drawnBeside = [at(x - 1, y), at(x + 1, y)].some(
        (beside) => beside !== 0 && beside !== white && !skinSlot[beside]
      )
      if (drawnBeside) whites += 1
    }
    if (y > faceTop + (chin - faceTop) * 0.67) continue
    // Lower than halfway down a face, a white with a line beside it is a
    // tooth; and a face is twelve rows however far a bare neck carries on.
    if (whites > whitest && y <= faceTop + Math.min(chin - faceTop, 11) * 0.55) {
      whitest = whites
      eyeLine = y
    } else if (whitest === 0 && features > busiest) {
      busiest = features
      eyeLine = y
    }
  }
  // The chin is 6 rows under the eyes in the median portrait and 9 in nine
  // out of ten. Skin that carries on further is a bare neckline (Leaf,
  // Shelly), and counting it as face hangs everything else too low.
  const lowestChin = Math.max(eyeLine + 8, faceTop + 11)
  for (let y = lowestChin + 1; y <= chin; y += 1) {
    for (let x = rowLeft[y]; x <= rowRight[y]; x += 1) face[y * width + x] = 0
    rowLeft[y] = width
    rowRight[y] = -1
  }
  chin = Math.min(chin, lowestChin)
  // Sunglasses are often drawn in the hair's own colour too. What tells them
  // from a fringe is the forehead: a fringe hangs from the hair with nothing
  // but hair above it, while glasses have skin over them.
  for (let x = faceLeft; x <= faceRight; x += 1) {
    let underSkin = false
    for (let y = faceTop; y <= chin; y += 1) {
      const slot = at(x, y)
      if (face[y * width + x] && skinSlot[slot]) underSkin = true
      else if (underSkin && slot !== 0 && x > rowLeft[y] && x < rowRight[y]) face[y * width + x] = 1
    }
  }
  // An iris is often drawn in the hair's own colour. Next to the white of an
  // eye it is still the eye, and has to travel with the face.
  for (let y = faceTop; y <= chin && white >= 0; y += 1) {
    for (let x = rowLeft[y] + 1; x < rowRight[y]; x += 1) {
      const slot = at(x, y)
      if (slot === 0 || skinSlot[slot] || face[y * width + x]) continue
      const besideWhite = NEIGHBOURS.some(
        ([dx, dy]) => at(x + dx, y + dy) === white && face[(y + dy) * width + x + dx] === 1
      )
      if (besideWhite) face[y * width + x] = 1
    }
  }

  // What the chest wears, so hair is only followed below the chin through
  // colours the clothes do not share (a purple hat over a purple robe stops).
  const chestCount = new Array<number>(16).fill(0)
  let chestTotal = 0
  for (let y = chin + 3; y <= chin + 9; y += 1) {
    for (let x = faceCenter - 6; x <= faceCenter + 6; x += 1) {
      const slot = at(x, y)
      if (slot === 0 || slot === outline || skinSlot[slot]) continue
      chestCount[slot] += 1
      chestTotal += 1
    }
  }
  // By material, not by slot: the shadow tone of a uniform is the uniform,
  // however little of that one tone the middle of the chest shows. A
  // material is a shade ramp; and the near-black greys of a dark uniform are
  // one material wherever the palette happens to keep them (a black cap over
  // a black shirt is drawn in the same three, in no particular order).
  const material = (slot: number): number => {
    const { red, green, blue } = unpackBgr555(palette[slot] ?? 0)
    const dark =
      red + green + blue <= 45 && Math.max(red, green, blue) - Math.min(red, green, blue) <= 4
    return dark ? 0 : ramp[slot]!
  }
  const chestWears = new Array<number>(16).fill(0)
  chestCount.forEach((count, slot) => (chestWears[material(slot)]! += count))
  const hairOnly = cap.map(
    (isCap, slot) =>
      isCap && slot !== white && chestTotal >= 8 && chestWears[material(slot)]! < chestTotal * 0.1
  )
  const touchesCap = (x: number, y: number): boolean =>
    NEIGHBOURS.some(([dx, dy]) => cap[at(x + dx, y + dy)])
  const isHair = (x: number, y: number): boolean => {
    const slot = at(x, y)
    if (slot === 0 || face[y * width + x]) return false
    // Hair is sometimes lit with the skin's own tones (Brandon, Misty).
    // Straight over the face, inside the hair, that is a highlight.
    if (skinSlot[slot]) return y < faceTop && x >= faceLeft - 2 && x <= faceRight + 2
    // Long hair hangs from the head; a net or a backpack of the same colour
    // is further off than hair reaches.
    if (y > chin) return hairOnly[slot] && x >= faceLeft - 7 && x <= faceRight + 7 && y <= chin + 18
    if (Math.abs(x - faceCenter) > 28) return false
    if (slot !== outline) return cap[slot]
    return (x >= faceLeft - 5 && x <= faceRight + 5 && y >= faceTop - 12) || touchesCap(x, y)
  }
  const stack: number[] = []
  for (let y = Math.max(0, faceTop - 6); y < chin; y += 1) {
    for (let x = faceLeft - 2; x <= faceRight + 2; x += 1) {
      if (isHair(x, y)) stack.push(y * width + x)
    }
  }
  while (stack.length > 0) {
    const offset = stack.pop()!
    if (ownership[offset] !== 0) continue
    ownership[offset] = 2
    const x = offset % width
    const y = Math.floor(offset / width)
    for (const [dx, dy] of NEIGHBOURS) {
      if (isHair(x + dx, y + dy)) stack.push((y + dy) * width + x + dx)
    }
  }
  // What the hair did not claim between the cheeks is a moustache or a pair
  // of glasses. Only between them: beside the jaw, inside the same box, sit
  // the corners of a collar, and a collar that travels with the face lands
  // on the next body as a beard spot.
  for (let y = faceTop; y <= chin; y += 1) {
    // One pixel beyond the skin on each side keeps the jaw's own outline.
    const from = rowRight[y] >= 0 ? rowLeft[y] - 1 : faceLeft
    const to = rowRight[y] >= 0 ? rowRight[y] + 1 : faceRight
    for (let x = from; x <= to; x += 1) {
      if (at(x, y) !== 0 && ownership[y * width + x] === 0) face[y * width + x] = 1
    }
  }

  // A white beard hangs from the chin over the collar and has to travel with
  // the face. Only pale, unsaturated tones are followed (long hair and
  // coloured collars hang there too), only a face wide and nine rows down,
  // and not when the chest lower down is that same pale cloth: a white robe
  // under a white beard cannot be told from it.
  const pale = (slot: number): boolean => {
    const { red, green, blue } = unpackBgr555(palette[slot] ?? 0)
    const most = Math.max(red, green, blue)
    return (
      slot !== 0 &&
      !skinSlot[slot] &&
      red + green + blue >= 60 &&
      most - Math.min(red, green, blue) <= most * 0.2
    )
  }
  let lowerChest = 0
  let lowerPale = 0
  for (let y = chin + 10; y <= chin + 16; y += 1) {
    for (let x = faceCenter - 6; x <= faceCenter + 6; x += 1) {
      const slot = at(x, y)
      if (slot === 0 || slot === outline || skinSlot[slot]) continue
      lowerChest += 1
      if (pale(slot)) lowerPale += 1
    }
  }
  const whisker = (x: number, y: number): boolean =>
    y > chin &&
    y <= chin + 9 &&
    x >= faceLeft - 2 &&
    x <= faceRight + 2 &&
    pale(at(x, y)) &&
    !face[y * width + x] &&
    ownership[y * width + x] === 0
  // A moustache is whiskers with a chin under them. Everything above was
  // read between the cheeks row by row, and a moustache that covers the whole
  // width of the mouth leaves a row no cheeks to be between: so it stayed
  // with the white coat below, and a new face was set down on top of the old
  // one's moustache. Between the eyes and the chin, inside the width of the
  // face, pale whiskers with skin of the face both over and under them are
  // a moustache, and so is the rest of that run of whiskers to either side.
  // (A white collar under a bare neck has skin over it and cloth under.)
  const moustache: number[] = []
  for (let x = faceLeft; x <= faceRight; x += 1) {
    let lowestSkin = -1
    for (let y = chin; y > eyeLine; y -= 1) {
      if (face[y * width + x] && skinSlot[at(x, y)]) {
        lowestSkin = y
        break
      }
    }
    let skinAbove = false
    for (let y = eyeLine + 1; y < lowestSkin; y += 1) {
      const offset = y * width + x
      if (face[offset] && skinSlot[at(x, y)]) skinAbove = true
      else if (skinAbove && !face[offset] && ownership[offset] === 0 && pale(at(x, y))) {
        face[offset] = 1
        moustache.push(offset)
      }
    }
  }
  while (moustache.length > 0) {
    const offset = moustache.pop()!
    for (const [dx, dy] of NEIGHBOURS) {
      const x = (offset % width) + dx
      const y = Math.floor(offset / width) + dy
      const next = y * width + x
      if (
        y <= eyeLine ||
        y >= chin ||
        x < faceLeft ||
        x > faceRight ||
        face[next] ||
        ownership[next] !== 0 ||
        !pale(at(x, y))
      ) {
        continue
      }
      face[next] = 1
      moustache.push(next)
    }
  }
  // A beard covers the jaw: the row under the chin is mostly whiskers and has
  // no neck in it. The two wings of a white collar have the neck between.
  const beard: number[] = []
  let neck = 0
  for (let x = faceLeft; x <= faceRight; x += 1) {
    if (skinSlot[at(x, chin + 1)]) neck += 1
    if (
      whisker(x, chin + 1) &&
      NEIGHBOURS.some(([dx, dy]) => face[(chin + 1 + dy) * width + x + dx])
    ) {
      beard.push((chin + 1) * width + x)
    }
  }
  if (lowerPale * 10 >= lowerChest || neck > 1 || beard.length * 2 < faceRight - faceLeft + 1) {
    beard.length = 0
  }
  while (beard.length > 0) {
    const offset = beard.pop()!
    if (face[offset]) continue
    face[offset] = 1
    for (const [dx, dy] of NEIGHBOURS) {
      const x = (offset % width) + dx
      const y = Math.floor(offset / width) + dy
      if (whisker(x, y)) beard.push(y * width + x)
    }
  }
  // What the face and its beard close in comes with them: a mouth inside a
  // beard is not whisker-coloured, and left out it is a hole in the face
  // that the next body's collar shows through.
  const beyond = new Uint8Array(size)
  const around: number[] = []
  const boxLeft = Math.max(0, faceLeft - 3)
  const boxRight = Math.min(width - 1, faceRight + 3)
  const boxTop = Math.max(0, faceTop - 1)
  const boxBottom = Math.min(height - 1, chin + 10)
  for (let x = boxLeft; x <= boxRight; x += 1)
    around.push(boxTop * width + x, boxBottom * width + x)
  for (let y = boxTop; y <= boxBottom; y += 1)
    around.push(y * width + boxLeft, y * width + boxRight)
  while (around.length > 0) {
    const offset = around.pop()!
    if (beyond[offset] || face[offset]) continue
    beyond[offset] = 1
    const x = offset % width
    const y = Math.floor(offset / width)
    if (x > boxLeft) around.push(offset - 1)
    if (x < boxRight) around.push(offset + 1)
    if (y > boxTop) around.push(offset - width)
    if (y < boxBottom) around.push(offset + width)
  }
  for (let y = boxTop; y <= boxBottom; y += 1) {
    for (let x = boxLeft; x <= boxRight; x += 1) {
      const offset = y * width + x
      if (!beyond[offset] && !face[offset] && at(x, y) !== 0 && ownership[offset] === 0) {
        face[offset] = 1
      }
    }
  }
  // An ear is drawn as a small island of skin beside the face, cut off from
  // it by the dark line of the cheek. Left out, it stays behind when the
  // head is moved and the new face has none. It is small, it sits at the
  // height of the eyes, and it lies right against the side of the face; a
  // hand raised to the cheek is larger and lower.
  for (const island of matchingComponentsInRows(
    width,
    height,
    faceTop,
    chin,
    (offset) => skinSlot[pixels[offset] ?? 0] === true && !face[offset] && ownership[offset] === 0
  )) {
    const middle = (island.top + island.bottom) / 2
    const besideTheFace =
      (island.left > faceRight && island.left <= faceRight + 3) ||
      (island.right < faceLeft && island.right >= faceLeft - 3)
    if (
      island.offsets.length <= 14 &&
      island.bottom - island.top <= 6 &&
      island.right - island.left <= 4 &&
      besideTheFace &&
      middle >= eyeLine - 2 &&
      middle <= eyeLine + 5
    ) {
      for (const offset of island.offsets) face[offset] = 1
    }
  }
  for (let offset = 0; offset < size; offset += 1) if (face[offset]) ownership[offset] = 1

  // --- Waist and shoe lines: a guess from proportion, moved to where the
  // colours above and below share almost nothing. The two fractions are the
  // medians over the Emerald portraits whose clothes show such a change: the
  // waist 39% and the ankle 84% of the way from chin to feet.
  const span = bounds.bottom - chin
  const hipGuess = chin + Math.round(span * 0.39)
  const shoeGuess = chin + Math.round(span * 0.84)
  // One histogram per row: classes 0-15, skin as 16, the row's total in 17.
  const colourRows = (classAt: (x: number, y: number) => number): Uint16Array[] => {
    const rows: Uint16Array[] = []
    for (let y = 0; y < height; y += 1) {
      const row = new Uint16Array(18)
      for (let x = 0; x < width; x += 1) {
        const colourClass = classAt(x, y)
        if (colourClass < 0) continue
        row[colourClass] += 1
        row[17] += 1
      }
      rows.push(row)
    }
    return rows
  }
  const shared = (first: ArrayLike<number>, second: ArrayLike<number>): number => {
    let overlap = 0
    for (let colourClass = 0; colourClass < 17; colourClass += 1)
      overlap += Math.min(first[colourClass] / first[17], second[colourClass] / second[17])
    return overlap
  }
  const colourBreak = (
    guess: number,
    before: number,
    after: number,
    reach: number,
    classAt: (x: number, y: number) => number,
    minimumBelow = 8
  ): number => {
    const rows = colourRows(classAt)
    let best = guess
    let bestOverlap = 0.35
    for (let row = guess - before; row <= guess + after; row += 1) {
      const above = new Float32Array(18)
      const below = new Float32Array(18)
      for (let y = Math.max(chin + 2, row - reach); y < row; y += 1)
        rows[y]?.forEach((count, colourClass) => (above[colourClass] += count))
      for (let y = row; y < Math.min(height, row + reach); y += 1)
        rows[y]?.forEach((count, colourClass) => (below[colourClass] += count))
      // A waist has cloth on both sides of it. One row of cuff over bare
      // legs is a hem, and legs hung from a hem leave their shorts behind.
      if (above[17] < 8 || below[17] < minimumBelow) continue
      const overlap = shared(above, below)
      if (
        overlap < bestOverlap - 0.02 ||
        (overlap < bestOverlap + 0.02 &&
          best !== guess &&
          Math.abs(row - guess) < Math.abs(best - guess))
      ) {
        best = row
        bestOverlap = Math.min(bestOverlap, overlap)
      }
    }
    return best
  }
  // Only where waists are found: between 31% and 52% of the way down in all
  // but one portrait in ten. A zip or a belt of a jumpsuit higher up is not
  // one, and legs hung from it sit a hand too high.
  const hipLine = colourBreak(
    hipGuess,
    Math.min(6, hipGuess - (chin + Math.ceil(span * 0.31))),
    Math.min(6, chin + Math.floor(span * 0.52) - hipGuess),
    8,
    (x, y) => {
      const slot = at(x, y)
      return Math.abs(x - center) > 4 ||
        slot === 0 ||
        slot === outline ||
        skinSlot[slot] ||
        ownership[y * width + x] !== 0
        ? -1
        : slot
    },
    20
  )

  // --- Legs: followed down from the waist. A run may widen only through the
  // colours the legs are made of, so a guitar, a cape or a rope hanging at
  // the hip is left out; below the ankle anything goes, because shoes are
  // their own colour and point outward.
  const legCount = new Array<number>(17).fill(0)
  let legTotal = 0
  for (let y = hipLine; y <= Math.min(hipLine + 9, shoeGuess - 1); y += 1) {
    for (let x = center - 5; x <= center + 5; x += 1) {
      const slot = at(x, y)
      if (slot === 0 || slot === outline || ownership[y * width + x] !== 0) continue
      legCount[skinSlot[slot] ? 16 : slot] += 1
      legTotal += 1
    }
  }
  const free = (x: number, y: number): boolean => at(x, y) !== 0 && ownership[y * width + x] === 0
  const widens = (x: number, y: number): boolean => {
    if (!free(x, y)) return false
    const slot = at(x, y)
    if (y >= shoeGuess - 2 || legTotal < 6 || slot === outline) return true
    return legCount[skinSlot[slot] ? 16 : slot] >= legTotal * 0.1
  }
  const lower = new Uint8Array(size)
  // A leg's edge may step one pixel sideways per row, but only into open
  // air: with something else drawn above it, that pixel is the top of a prop.
  const stepsOut = (x: number, y: number): boolean =>
    widens(x, y) || at(x, y - 1) === 0 || at(x, y - 1) === outline
  const descend = (y: number, from: readonly HorizontalRun[]): HorizontalRun[] => {
    const runs: HorizontalRun[] = []
    for (const prior of from) {
      for (let x = Math.max(0, prior.left - 1); x <= Math.min(width - 1, prior.right + 1); x += 1) {
        if (!free(x, y) || lower[y * width + x]) continue
        if ((x < prior.left || x > prior.right) && !stepsOut(x, y)) continue
        let left = x
        let right = x
        while (right + 1 <= prior.right && free(right + 1, y)) right += 1
        const reach = y >= shoeGuess - 2 ? 4 : width
        while (x - left < reach && widens(left - 1, y)) left -= 1
        const inside = right
        while (right - inside < reach && widens(right + 1, y)) right += 1
        for (let fill = left; fill <= right; fill += 1) lower[y * width + fill] = 1
        runs.push({ left, right })
        x = right
      }
    }
    return runs
  }
  const anchorRadius = Math.max(3, Math.round(bounds.width * 0.13))
  let active: HorizontalRun[] = []
  let anchorY = hipLine
  // Some poses have a one-row transparent notch at the nominal hip line.
  for (let y = hipLine; y <= Math.min(bounds.bottom, hipLine + 4) && active.length === 0; y += 1) {
    active = descend(y, [{ left: center - anchorRadius, right: center + anchorRadius }])
    anchorY = y
  }
  const hipCenter =
    active.length === 0
      ? center
      : (Math.min(...active.map((run) => run.left)) + Math.max(...active.map((run) => run.right))) /
        2
  for (let y = anchorY + 1; y <= bounds.bottom && active.length > 0; y += 1) {
    active = descend(y, active)
  }
  // --- Shoes: the highest place in the lower half of the leg where the
  // material changes. Rows are compared by shade ramp, so trousers that
  // darken toward the hem (Steven) are still trousers, while a boot is
  // followed up past its sole to its top. Knee socks that end inside that
  // half count as footwear for the same reason. With no change at all (bare
  // feet, black on black) the proportional guess stands.
  const legRows = colourRows((x, y) => {
    const slot = at(x, y)
    return !lower[y * width + x] || slot === outline ? -1 : skinSlot[slot] ? 16 : ramp[slot]
  })
  let footRow = bounds.bottom
  while (footRow > hipLine && legRows[footRow]![17] === 0) footRow -= 1
  let shoeLine = Math.max(hipLine + 1, Math.min(shoeGuess, footRow - 2))
  const pair = (y: number): Float32Array =>
    Float32Array.from(
      legRows[y]!,
      (count, colourClass) => count + (legRows[y + 1]?.[colourClass] ?? 0)
    )
  for (let top = footRow - 1; top >= footRow - Math.round((footRow - hipLine) * 0.5); top -= 1) {
    if (top < 2) break
    const above = pair(top - 2)
    const below = pair(top)
    if (above[17] >= 4 && below[17] >= 4 && shared(above, below) < 0.35) shoeLine = top
  }
  for (let offset = 0; offset < size; offset += 1) {
    if (lower[offset]) ownership[offset] = Math.floor(offset / width) >= shoeLine ? 7 : 6
  }

  // --- Torso: a column a little wider than the face, leaning from the chin
  // to the hips (the face measures 12 pixels across in the median Emerald
  // portrait, the chest about 14).
  // Sleeves are whatever cloth of the torso's own colours hangs off it; a
  // held ball or a bag is a different colour or lies beyond a hand.
  const torsoHalfWidth = Math.min(8, Math.max(5, Math.round((faceRight - faceLeft + 1) * 0.6)))
  const torsoCenterAt = (y: number): number =>
    Math.round(
      faceCenter +
        ((hipCenter - faceCenter) * Math.min(hipLine - chin, Math.max(0, y - chin))) /
          Math.max(1, hipLine - chin)
    )
  // --- Accessories exist. A cape, a backpack, a basket or a fishing rod is
  // a large piece of something the chest does not wear, and it is neither
  // torso nor sleeve however it lies against the body. What the chest wears
  // is read by shade ramp over its upper half, so a garment's shadows count
  // with it; a bare chest wears nothing. Small pieces of anything else are
  // trim (a belt, a badge, a strap) and stay with the clothes.
  const wornCount = new Array<number>(16).fill(0)
  let wornTotal = 0
  let chestSkin = 0
  const chestBottom = chin + Math.max(4, Math.round((hipLine - chin) * 0.55))
  for (let y = chin + 2; y <= Math.min(chestBottom, hipLine - 1); y += 1) {
    const torsoCenter = torsoCenterAt(y)
    for (let x = torsoCenter - torsoHalfWidth; x <= torsoCenter + torsoHalfWidth; x += 1) {
      const slot = at(x, y)
      if (!free(x, y) || slot === outline) continue
      if (skinSlot[slot]) {
        chestSkin += 1
        continue
      }
      wornCount[ramp[slot]] += 1
      wornTotal += 1
    }
  }
  // More skin than cloth up there is a bare chest, and whatever cloth does
  // show (an inner tube under the arms, a guitar) is not what it wears.
  const bare = wornTotal < 8 || chestSkin >= wornTotal
  const worn = (slot: number): boolean => !bare && wornCount[ramp[slot]] >= wornTotal * 0.1
  // How much cloth the torso column holds at all, to know what fills it.
  let torsoCloth = 0
  for (let y = chin + 1; y < hipLine; y += 1) {
    const torsoCenter = torsoCenterAt(y)
    for (let x = torsoCenter - torsoHalfWidth; x <= torsoCenter + torsoHalfWidth; x += 1) {
      const slot = at(x, y)
      if (free(x, y) && slot !== outline && !skinSlot[slot]) torsoCloth += 1
    }
  }
  // Shoulders are the top quarter of the torso: a child's are two rows deep.
  const shoulderDepth = Math.min(5, Math.max(2, Math.round((hipLine - chin) * 0.25)))
  const carried = new Uint8Array(size)
  const coatSleeve = new Uint8Array(size)
  for (const piece of matchingComponentsInRows(
    width,
    height,
    0,
    height - 1,
    (offset) => {
      const slot = pixels[offset] ?? 0
      return (
        slot !== 0 && ownership[offset] === 0 && slot !== outline && !skinSlot[slot] && !worn(slot)
      )
    },
    2
  )) {
    if (piece.offsets.length < 40) continue
    // The dark tone that outlines skin belongs to the skin's ramp. Where it
    // runs along skin it is that skin's outline, not part of the piece:
    // counted, the outline of a bare chest would put an inner tube "on the
    // shoulders", and marked, it would leave the chest without an edge.
    const cloth = piece.offsets.filter(
      (offset) =>
        !skinSlot[ramp[pixels[offset] ?? 0]] ||
        !NEIGHBOURS.some(
          ([dx, dy]) => skinSlot[at((offset % width) + dx, Math.floor(offset / width) + dy)]
        )
    )
    // An open coat is also a large piece the chest does not wear. It differs
    // from a cape or a bag in doing both things clothes do: it sits on the
    // shoulders, and a hand comes out of it.
    let onShoulders = 0
    let holdsAHand = false
    for (const offset of cloth) {
      const x = offset % width
      const y = Math.floor(offset / width)
      if (
        y >= chin - 1 &&
        y <= chin + shoulderDepth &&
        Math.abs(x - faceCenter) <= torsoHalfWidth + 6
      ) {
        onShoulders += 1
      }
      if (holdsAHand) continue
      for (let dy = -2; dy <= 2 && !holdsAHand; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const beside = (y + dy) * width + x + dx
          if (skinSlot[at(x + dx, y + dy)] && !face[beside] && ownership[beside] === 0) {
            holdsAHand = true
            break
          }
        }
      }
    }
    if (onShoulders >= 3 && holdsAHand) {
      // Clothing, then; but the flood below only follows what the chest
      // wears, and a shirt sleeve under a waistcoat is not that. So each
      // material of the piece that itself sits on the shoulders and reaches
      // a hand is remembered as a sleeve, for whatever the flood leaves of it.
      const ofThePiece = new Set(cloth)
      for (const material of new Set(cloth.map((offset) => ramp[pixels[offset] ?? 0]))) {
        for (const part of matchingComponentsInRows(
          width,
          height,
          piece.top,
          piece.bottom,
          (offset) => ofThePiece.has(offset) && ramp[pixels[offset] ?? 0] === material
        )) {
          let shoulders = 0
          let hand = false
          for (const offset of part.offsets) {
            const x = offset % width
            const y = Math.floor(offset / width)
            if (
              y >= chin - 1 &&
              y <= chin + shoulderDepth &&
              Math.abs(x - faceCenter) <= torsoHalfWidth + 6
            ) {
              shoulders += 1
            }
            hand ||= NEIGHBOURS.some(([dx, dy]) => {
              const beside = (y + dy) * width + x + dx
              return skinSlot[at(x + dx, y + dy)] && !face[beside] && ownership[beside] === 0
            })
          }
          if (shoulders >= 3 && hand) for (const offset of part.offsets) coatSleeve[offset] = 1
        }
      }
      continue
    }
    // Nor is whatever fills most of a clothed torso. A long beard can hide
    // the upper chest (Wattson) and make the jacket under it look unworn.
    let overTorso = 0
    for (const offset of cloth) {
      const y = Math.floor(offset / width)
      if (
        y > chin &&
        y < hipLine &&
        Math.abs((offset % width) - torsoCenterAt(y)) <= torsoHalfWidth
      ) {
        overTorso += 1
      }
    }
    if (!bare && overTorso >= torsoCloth * 0.4) continue
    // Nor is the top of a skirt or of trousers that shows above the waist
    // line: it is no wider than the hips and runs straight on into the legs.
    let intoLegs = 0
    for (const offset of cloth) {
      const below = offset + width
      if (lower[below] && ramp[pixels[below] ?? 0] === ramp[pixels[offset] ?? 0]) intoLegs += 1
    }
    if (
      intoLegs >= 6 &&
      piece.right - piece.left < torsoHalfWidth * 2 + 8 &&
      Math.abs((piece.left + piece.right) / 2 - hipCenter) <= torsoHalfWidth
    ) {
      for (const offset of cloth) {
        lower[offset] = 1
        ownership[offset] = Math.floor(offset / width) >= shoeLine ? 7 : 6
      }
      continue
    }
    // Nor is a skirt or a pair of trunks over bare legs. The legs under it
    // are another colour, so nothing ties it to them the way a trouser top
    // is tied; but it ends where they begin, it sits low on the torso, it is
    // no wider than the hips, and where it ends it is all the figure wears.
    // A basket in front of a dress has the dress on both sides of it, and a
    // pouch on a belt has trousers under it, which have a top of their own.
    if (
      legCount[16]! * 2 >= legTotal &&
      piece.bottom >= hipLine - 3 &&
      piece.bottom <= hipLine + 2 &&
      piece.top >= chin + Math.round((hipLine - chin) * 0.3) &&
      piece.right - piece.left < torsoHalfWidth * 2 + 8 &&
      Math.abs((piece.left + piece.right) / 2 - hipCenter) <= torsoHalfWidth
    ) {
      const ofThePiece = new Set(cloth)
      let mine = 0
      let others = 0
      // Measured over its last rows, right across the figure: higher up, the
      // hem of a blouse hangs over a skirt.
      for (let y = Math.max(piece.top, piece.bottom - 3); y <= piece.bottom; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const slot = at(x, y)
          if (!free(x, y) || slot === outline || skinSlot[slot]) continue
          if (ofThePiece.has(y * width + x)) mine += 1
          else others += 1
        }
      }
      if (mine >= 12 && mine >= (mine + others) * 0.6) {
        for (const offset of cloth) {
          lower[offset] = 1
          ownership[offset] = 6
        }
        continue
      }
    }
    for (const offset of cloth) carried[offset] = 1
    // A ring goes right round: where the piece shows on both sides of the
    // legs on one row, what lies between in its own colours is the front of
    // it, not trousers.
    const made = new Array<boolean>(16).fill(false)
    const rowFrom = new Int16Array(height).fill(width)
    const rowTo = new Int16Array(height).fill(-1)
    for (const offset of cloth) {
      const y = Math.floor(offset / width)
      made[ramp[pixels[offset] ?? 0]] = true
      rowFrom[y] = Math.min(rowFrom[y], offset % width)
      rowTo[y] = Math.max(rowTo[y], offset % width)
    }
    for (let y = 0; y < height; y += 1) {
      const between: number[] = []
      for (let x = rowFrom[y] + 1; x < rowTo[y]; x += 1) {
        const slot = at(x, y)
        if (lower[y * width + x] && (slot === outline || made[ramp[slot]]))
          between.push(y * width + x)
      }
      // Only a real crossing: most of the gap, not a stray pixel of the same colour.
      if (between.length * 2 < rowTo[y] - rowFrom[y] - 1) continue
      for (const offset of between) {
        lower[offset] = 0
        ownership[offset] = 8
      }
    }
  }
  const torsoColour = new Array<boolean>(16).fill(false)
  for (let y = chin + 1; y < hipLine; y += 1) {
    const torsoCenter = torsoCenterAt(y)
    for (let x = torsoCenter - torsoHalfWidth; x <= torsoCenter + torsoHalfWidth; x += 1) {
      if (!free(x, y) || carried[y * width + x]) continue
      ownership[y * width + x] = 3
      stack.push(y * width + x)
      const slot = at(x, y)
      if (slot !== outline && !skinSlot[slot]) torsoColour[slot] = true
    }
  }
  const solidOutline = (x: number, y: number): boolean =>
    NEIGHBOURS.filter(([dx, dy]) => at(x + dx, y + dy) === outline).length >= 5
  while (stack.length > 0) {
    const offset = stack.pop()!
    const x = offset % width
    const y = Math.floor(offset / width)
    for (const [dx, dy] of NEIGHBOURS) {
      const nextX = x + dx
      const nextY = y + dy
      if (!free(nextX, nextY) || carried[nextY * width + nextX]) continue
      const slot = at(nextX, nextY)
      if (!(slot === outline ? solidOutline(nextX, nextY) : torsoColour[slot])) continue
      ownership[nextY * width + nextX] =
        Math.abs(nextX - torsoCenterAt(nextY)) <= torsoHalfWidth ? 3 : 4
      stack.push(nextY * width + nextX)
    }
  }
  for (let offset = 0; offset < size; offset += 1) {
    const slot = pixels[offset] ?? 0
    if (slot === 0 || ownership[offset] !== 0) continue
    ownership[offset] = skinSlot[slot] ? 5 : coatSleeve[offset] ? 4 : 8
  }

  // --- Below the chin, hair in a colour the body is made of is the body's:
  // a collar, a lapel, a bow. Left with the hair it leaves with it, and the
  // head it leaves behind stands on a stalk.
  const bodyCount = new Array<number>(16).fill(0)
  for (let offset = 0; offset < size; offset += 1) {
    if (ownership[offset] === 3 || ownership[offset] === 4) bodyCount[pixels[offset] ?? 0] += 1
  }
  for (let y = chin + 3; y <= bounds.bottom; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const slot = at(x, y)
      if (ownership[y * width + x] !== 2 || slot === outline || bodyCount[slot] < 12) continue
      ownership[y * width + x] = Math.abs(x - torsoCenterAt(y)) <= torsoHalfWidth ? 3 : 4
    }
  }

  // --- Nor is a held thing hair. A net or a wand in the hat's colours is
  // followed as hair wherever the two touch. What gives it away is its
  // shape: hair is one mass with tips, and this is a second mass, well clear
  // of the face, joined to the first by a handle at most two pixels thick
  // and held in a hand. Taken with a 3×3 opening: what survives the opening
  // away from the head is the thing, and the thin run that reaches it is its
  // handle.
  // A sleeve lies between the shoulder and the hand; a held thing lies
  // beyond the hand. Measured from the base of the neck: how much further out
  // the middle of these pixels is than the hand skin they touch (null when
  // they touch none).
  const beyondTheHand = (offsets: Iterable<number>): number | null => {
    const fromNeck = (x: number, y: number): number => Math.hypot(x - faceCenter, y - (chin + 2))
    let sumX = 0
    let sumY = 0
    let count = 0
    let handX = 0
    let handY = 0
    let hand = 0
    const counted = new Set<number>()
    for (const offset of offsets) {
      const x = offset % width
      const y = Math.floor(offset / width)
      sumX += x
      sumY += y
      count += 1
      for (const [dx, dy] of NEIGHBOURS) {
        const beside = (y + dy) * width + x + dx
        if (at(x + dx, y + dy) === 0 || ownership[beside] !== 5 || counted.has(beside)) continue
        counted.add(beside)
        handX += x + dx
        handY += y + dy
        hand += 1
      }
    }
    return hand === 0 || count === 0
      ? null
      : fromNeck(sumX / count, sumY / count) - fromNeck(handX / hand, handY / hand)
  }
  const solidHair = new Uint8Array(size)
  for (let y = 0; y + 2 < height; y += 1) {
    for (let x = 0; x + 2 < width; x += 1) {
      let full = true
      for (let block = 0; block < 9 && full; block += 1) {
        const offset = (y + Math.floor(block / 3)) * width + x + (block % 3)
        // Only this figure's own pixels: a partner's hair is not ours.
        full = ownership[offset] === 2 && (pixels[offset] ?? 0) !== 0
      }
      if (!full) continue
      for (let block = 0; block < 9; block += 1) {
        solidHair[(y + Math.floor(block / 3)) * width + x + (block % 3)] = 1
      }
    }
  }
  const clearOfTheFace = (offset: number): boolean => {
    const x = offset % width
    const y = Math.floor(offset / width)
    return x < faceLeft - 6 || x > faceRight + 6 || y < faceTop - 6 || y > chin + 6
  }
  for (const mass of matchingComponentsInRows(
    width,
    height,
    0,
    height - 1,
    (offset) => solidHair[offset] === 1
  )) {
    if (!mass.offsets.every(clearOfTheFace)) continue
    // The mass with its handle: thin hair reached from it without coming
    // back to the head itself. An arm in the hat's colours is followed this
    // way to its shoulder, and so is found to be on the body.
    const besideTheHead = (offset: number): boolean => {
      const x = offset % width
      const y = Math.floor(offset / width)
      return x >= faceLeft - 6 && x <= faceRight + 6 && y >= faceTop - 6 && y <= chin
    }
    const thing = new Set<number>(mass.offsets)
    const pending = [...mass.offsets]
    while (pending.length > 0) {
      const offset = pending.pop()!
      for (const [dx, dy] of NEIGHBOURS) {
        const x = (offset % width) + dx
        const y = Math.floor(offset / width) + dy
        if (x < 0 || y < 0 || x >= width || y >= height) continue
        const next = y * width + x
        if (thing.has(next) || ownership[next] !== 2 || solidHair[next] || besideTheHead(next)) {
          continue
        }
        thing.add(next)
        pending.push(next)
      }
    }
    let onTheBody = false
    for (const offset of thing) {
      for (const [dx, dy] of NEIGHBOURS) {
        const x = (offset % width) + dx
        const y = Math.floor(offset / width) + dy
        if (at(x, y) === 0) continue
        const label = ownership[y * width + x]
        if (label === 3 || label === 4) onTheBody = true
      }
    }
    const reach = beyondTheHand(thing)
    if (!onTheBody && reach !== null && reach > 2) {
      for (const offset of thing) ownership[offset] = 8
    }
  }

  // --- A raised arm is not hair. Above the chin the hair's colours are
  // followed wherever they lead, and a sleeve lifted beside the head in a
  // coat the same colour as the hat leads them down the arm. Away from the
  // head, a stretch of "hair" that is made of what the torso wears and ends
  // in a hand is a sleeve.
  const headLeft = faceLeft - 6
  const headRight = faceRight + 6
  for (const stretch of matchingComponentsInRows(width, height, 0, height - 1, (offset) => {
    const x = offset % width
    return ownership[offset] === 2 && (x < headLeft || x > headRight)
  })) {
    let cloth = 0
    let ofTheTorso = 0
    let endsInAHand = false
    for (const offset of stretch.offsets) {
      const slot = pixels[offset] ?? 0
      if (slot !== outline) {
        cloth += 1
        if (worn(slot) || torsoColour[slot]) ofTheTorso += 1
      }
      endsInAHand ||= NEIGHBOURS.some(
        ([dx, dy]) =>
          ownership[offset + dy * width + dx] === 5 &&
          at((offset % width) + dx, Math.floor(offset / width) + dy) !== 0
      )
    }
    if (endsInAHand && cloth > 0 && ofTheTorso * 2 >= cloth) {
      for (const offset of stretch.offsets) ownership[offset] = 4
    }
  }

  // --- Outlines belong to what they outline. A line pixel whose own label
  // none of its coloured neighbours share takes theirs; solid dark clothing
  // (five or more dark neighbours) is a surface, not a line, and is left.
  const settled = Uint8Array.from(ownership)
  for (let offset = 0; offset < size; offset += 1) {
    if ((pixels[offset] ?? 0) !== outline) continue
    const x = offset % width
    const y = Math.floor(offset / width)
    const votes = new Array<number>(TRAINER_ANATOMY_LAYERS.length).fill(0)
    let dark = 0
    for (const [dx, dy] of NEIGHBOURS) {
      const slot = at(x + dx, y + dy)
      if (slot === outline) dark += 1
      else if (slot !== 0) votes[settled[(y + dy) * width + x + dx]] += 1
    }
    if (dark >= 5 || votes[settled[offset]] > 0) continue
    const winner = votes.indexOf(Math.max(...votes))
    if (votes[winner] > 0) ownership[offset] = winner
  }

  // --- Specks. A cap badge drawn in a skin tone is not a hand: an island of
  // four pixels or fewer takes the part that mostly surrounds it. Only the
  // two leftover labels are tidied this way; a small shoe is still a shoe.
  const before = Uint8Array.from(ownership)
  for (const layer of [5, 8]) {
    for (const island of matchingComponentsInRows(
      width,
      height,
      0,
      height - 1,
      (offset) => before[offset] === layer
    )) {
      if (island.offsets.length > 4) continue
      const votes = new Array<number>(TRAINER_ANATOMY_LAYERS.length).fill(0)
      let border = 0
      for (const offset of island.offsets) {
        for (const [dx, dy] of NEIGHBOURS) {
          const x = (offset % width) + dx
          const y = Math.floor(offset / width) + dy
          if (at(x, y) === 0 || before[y * width + x] === layer) continue
          votes[before[y * width + x]] += 1
          border += 1
        }
      }
      const winner = votes.indexOf(Math.max(...votes))
      if (border > 0 && votes[winner] * 5 >= border * 3) {
        for (const offset of island.offsets) ownership[offset] = winner
      }
    }
  }
  // --- Slivers. A trouser stripe or a hem in a colour of its own is left
  // over as an accessory; if every pixel of it lies against one garment, it
  // is that garment's trim.
  const settledAgain = Uint8Array.from(ownership)
  for (const island of matchingComponentsInRows(
    width,
    height,
    0,
    height - 1,
    (offset) => settledAgain[offset] === 8
  )) {
    if (island.offsets.length > 30) continue
    const votes = new Array<number>(TRAINER_ANATOMY_LAYERS.length).fill(0)
    for (const offset of island.offsets) {
      const seen = new Set<number>()
      for (const [dx, dy] of NEIGHBOURS) {
        const x = (offset % width) + dx
        const y = Math.floor(offset / width) + dy
        if (at(x, y) !== 0) seen.add(settledAgain[y * width + x])
      }
      for (const label of seen) votes[label] += 1
    }
    for (const garment of [3, 6, 7]) {
      if (votes[garment] === island.offsets.length) {
        for (const offset of island.offsets) ownership[offset] = garment
        break
      }
    }
  }
  // --- Rods, lines, canes, cables, spokes. Followed through the colours they
  // share with a sleeve or a trouser leg, a fishing rod ends up as part of
  // the arm that holds it. No limb is under four pixels thick with its
  // outline, and none stands alone in the air: a run that is both, and long
  // enough, is something carried.
  for (const limb of [[4], [6, 7]] as const) {
    const ofTheLimb = (offset: number): boolean =>
      (pixels[offset] ?? 0) !== 0 && (limb as readonly number[]).includes(ownership[offset] ?? 0)
    const thick = new Uint8Array(size)
    for (let y = 0; y + 3 < height; y += 1) {
      for (let x = 0; x + 3 < width; x += 1) {
        let full = true
        for (let block = 0; block < 16 && full; block += 1) {
          full = ofTheLimb((y + Math.floor(block / 4)) * width + x + (block % 4))
        }
        if (!full) continue
        for (let block = 0; block < 16; block += 1) {
          thick[(y + Math.floor(block / 4)) * width + x + (block % 4)] = 1
        }
      }
    }
    const runs = matchingComponentsInRows(
      width,
      height,
      0,
      height - 1,
      (offset) => ofTheLimb(offset) && !thick[offset]
    )
    for (const run of runs) {
      if (
        run.offsets.length < 12 ||
        Math.max(run.right - run.left, run.bottom - run.top) + 1 < 10
      ) {
        continue
      }
      const own = new Set(run.offsets)
      let alone = 0
      for (const offset of run.offsets) {
        const x = offset % width
        const y = Math.floor(offset / width)
        let clear = true
        for (let dy = -2; dy <= 2 && clear; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            if (at(x + dx, y + dy) !== 0 && !own.has((y + dy) * width + x + dx)) {
              clear = false
              break
            }
          }
        }
        if (clear) alone += 1
      }
      // A child's arm held out from the body is as thin as a cane, but it
      // is short and ends at its hand.
      const reach = beyondTheHand(run.offsets)
      if (alone >= 10 && (reach === null || reach > 2 || run.offsets.length >= 60)) {
        for (const offset of run.offsets) ownership[offset] = 8
      }
    }
  }
  // The waist is reported where the legs really begin, which a skirt top or
  // a pair of trunks may have moved above the line the trace started from:
  // legs joined to another torso by any other row leave a gap, or overlap.
  let waist = hipLine
  for (let y = chin + 1; y < hipLine; y += 1) {
    let legs = 0
    for (let x = 0; x < width; x += 1) {
      if (at(x, y) !== 0 && ownership[y * width + x] === 6) legs += 1
    }
    if (legs >= 3) {
      waist = y
      break
    }
  }
  return {
    faceCenter,
    chin,
    faceTop,
    faceWidth: faceRight - faceLeft + 1,
    eyeLine,
    // A cape or a prop at the hip can drag the measured middle sideways.
    hipCenter: Math.max(faceCenter - 5, Math.min(faceCenter + 5, Math.round(hipCenter))),
    hipLine: waist,
    shoeLine,
    footRow
  }
}

/**
 * Creates a broad, silhouette-aware first pass. It assigns only opaque pixels
 * and never destroys the source. Shoes and legs are separate from the start;
 * the head is split into the face (with its eyes) and the remaining hair/hat.
 */
export function seedTrainerAnatomy(
  pixels: readonly number[],
  palette: readonly number[],
  width: number,
  height: number
): Uint8Array {
  return measureTrainerAnatomy(pixels, palette, width, height).ownership
}

/**
 * A figure's joints as its mask alone shows them: the face is the largest
 * island of face, its top, chin and width are those of its skin, and the eyes
 * are its busiest row of anything else; the waist is the first row of the
 * legs and the ankle the first row of the shoes.
 *
 * This is a cruder reading than the automatic pass makes while it still has
 * its working (it cannot see a chin under a beard), so it is never used on
 * its own: see `trainerAnatomyLandmarks`, which uses only how far it moves.
 */
function landmarksReadFromMask(
  pixels: readonly number[],
  palette: readonly number[],
  ownership: ArrayLike<number>,
  width: number,
  height: number
): TrainerAnatomyLandmarks | null {
  const bounds = opaqueBounds(pixels, width, height)
  if (!bounds) return null
  const skinSlot = skinSlots(palette)
  const layerAt = (offset: number): number =>
    (pixels[offset] ?? 0) === 0 ? 0 : (ownership[offset] ?? 0)
  let outline = -1
  let darkest = 16
  const opaqueXs: number[] = []
  for (let offset = 0; offset < width * height; offset += 1) {
    const slot = pixels[offset] ?? 0
    if (slot === 0) continue
    opaqueXs.push(offset % width)
    const { red, green, blue } = unpackBgr555(palette[slot] ?? 0)
    if (red + green + blue < darkest) {
      darkest = red + green + blue
      outline = slot
    }
  }
  opaqueXs.sort((left, right) => left - right)
  const center = opaqueXs[Math.floor(opaqueXs.length / 2)] ?? 0

  // Without a face, where a head normally sits.
  let faceTop = bounds.top + Math.round(bounds.height * 0.1)
  let chin = bounds.top + Math.floor(bounds.height * 0.3)
  let faceLeft = center - 5
  let faceRight = center + 5
  let eyeLine = faceTop + Math.round((chin - faceTop) * 0.4)
  const face = matchingComponentsInRows(
    width,
    height,
    0,
    height - 1,
    (offset) => layerAt(offset) === 1
  ).reduce<OpaqueComponent | null>(
    (largest, island) =>
      largest && largest.offsets.length >= island.offsets.length ? largest : island,
    null
  )
  if (face) {
    const rowCount = new Uint8Array(height)
    const rowLeft = new Int16Array(height).fill(width)
    const rowRight = new Int16Array(height).fill(-1)
    const inFace = new Uint8Array(width * height)
    for (const offset of face.offsets) {
      inFace[offset] = 1
      if (!skinSlot[pixels[offset] ?? 0]) continue
      const x = offset % width
      const y = Math.floor(offset / width)
      rowCount[y] += 1
      rowLeft[y] = Math.min(rowLeft[y], x)
      rowRight[y] = Math.max(rowRight[y], x)
    }
    faceTop = face.top
    while (faceTop < face.bottom && rowCount[faceTop] === 0) faceTop += 1
    // The chin is the last row of skin, stepping over the up to three rows
    // that sunglasses or a moustache take out of a face.
    chin = faceTop
    for (let y = faceTop, gap = 0; y <= Math.min(face.bottom, faceTop + 13) && gap <= 3; y += 1) {
      if (rowCount[y] < 2) gap += 1
      else {
        gap = 0
        chin = y
      }
    }
    eyeLine = faceTop + Math.round((chin - faceTop) * 0.4)
    let busiest = 0
    for (let y = faceTop; y <= chin; y += 1) {
      let features = 0
      for (let x = rowLeft[y] + 1; x < rowRight[y]; x += 1) {
        if (inFace[y * width + x] && !skinSlot[pixels[y * width + x] ?? 0]) features += 1
      }
      if (features > busiest && y <= faceTop + (chin - faceTop) * 0.67) {
        busiest = features
        eyeLine = y
      }
    }
    // Skin that carries on more than eight rows under the eyes is a neck.
    chin = Math.min(chin, Math.max(eyeLine + 8, faceTop + 11))
    faceLeft = width
    faceRight = -1
    for (let y = faceTop; y <= chin; y += 1) {
      if (rowCount[y] === 0) continue
      faceLeft = Math.min(faceLeft, rowLeft[y])
      faceRight = Math.max(faceRight, rowRight[y])
    }
    if (faceRight < faceLeft) {
      faceLeft = face.left
      faceRight = face.right
    }
  }
  const faceCenter = Math.round((faceLeft + faceRight) / 2)

  const legLeft = new Int16Array(height).fill(width)
  const legRight = new Int16Array(height).fill(-1)
  const legCount = new Uint8Array(height)
  let shoeLine = -1
  let footRow = -1
  let lastLegRow = -1
  for (let offset = 0; offset < width * height; offset += 1) {
    const layer = layerAt(offset)
    if (layer !== 6 && layer !== 7) continue
    const x = offset % width
    const y = Math.floor(offset / width)
    legCount[y] += 1
    legLeft[y] = Math.min(legLeft[y], x)
    legRight[y] = Math.max(legRight[y], x)
    lastLegRow = y
    if (layer === 7 && shoeLine < 0) shoeLine = y
    // A sole is often one row of pure outline under the shoe.
    if ((pixels[offset] ?? 0) !== outline) footRow = y
  }
  if (footRow < 0) footRow = lastLegRow >= 0 ? lastLegRow : bounds.bottom
  let hipLine = legCount.findIndex((count) => count >= 3)
  if (hipLine < 0) hipLine = legCount.findIndex((count) => count > 0)
  const hipCenter = hipLine < 0 ? center : Math.round((legLeft[hipLine]! + legRight[hipLine]!) / 2)
  if (hipLine < 0) hipLine = chin + Math.round((bounds.bottom - chin) * 0.39)
  if (shoeLine < 0) shoeLine = Math.max(hipLine + 1, footRow - 2)
  return {
    faceCenter,
    chin,
    faceTop,
    faceWidth: faceRight - faceLeft + 1,
    eyeLine,
    // A cape or a prop at the hip can drag the measured middle sideways.
    hipCenter: Math.max(faceCenter - 5, Math.min(faceCenter + 5, hipCenter)),
    hipLine,
    shoeLine,
    footRow
  }
}

/**
 * The joints of a figure whose mask may have been corrected by hand.
 *
 * The automatic pass knows where it found the joints, and for its own mask
 * that is the answer. A corrected mask moves them: repaint the legs to start
 * three rows higher and the waist is three rows higher. So both masks are
 * read the same crude way and each joint is moved by the difference, which
 * keeps an untouched mask exactly where it was and lets a correction made in
 * the workshop reach the builder.
 */
export function trainerAnatomyLandmarks(
  pixels: readonly number[],
  palette: readonly number[],
  ownership: ArrayLike<number>,
  width: number,
  height: number
): TrainerAnatomyLandmarks | null {
  const automatic = measureTrainerAnatomy(pixels, palette, width, height)
  if (!automatic.landmarks || masksEqual(automatic.ownership, ownership)) {
    return automatic.landmarks
  }
  const before = landmarksReadFromMask(pixels, palette, automatic.ownership, width, height)
  const after = landmarksReadFromMask(pixels, palette, ownership, width, height)
  if (!before || !after) return automatic.landmarks
  const moved = (
    joint: keyof TrainerAnatomyLandmarks,
    least = 0,
    most = Math.max(width, height) - 1
  ): number =>
    Math.max(least, Math.min(most, automatic.landmarks![joint] + after[joint] - before[joint]))
  return {
    faceCenter: moved('faceCenter'),
    chin: moved('chin'),
    faceTop: moved('faceTop'),
    faceWidth: moved('faceWidth', 1),
    eyeLine: moved('eyeLine'),
    hipCenter: moved('hipCenter'),
    hipLine: moved('hipLine'),
    shoeLine: moved('shoeLine'),
    footRow: moved('footRow')
  }
}

/** The same first pass, together with where it found the figure's joints. */
export function measureTrainerAnatomy(
  pixels: readonly number[],
  palette: readonly number[],
  width: number,
  height: number
): { readonly ownership: Uint8Array; readonly landmarks: TrainerAnatomyLandmarks | null } {
  const ownership = new Uint8Array(width * height)
  const landmarks = seedFigure(pixels, palette, width, height, ownership)
  return { ownership, landmarks }
}

/** The original vertical-only seed, retained solely to migrate untouched v2 masks. */
function seedTrainerAnatomyV2(
  pixels: readonly number[],
  palette: readonly number[],
  width: number,
  height: number
): Uint8Array {
  const ownership = new Uint8Array(width * height)
  const bounds = opaqueBounds(pixels, width, height)
  if (!bounds) return ownership
  const center = (bounds.left + bounds.right) / 2
  const headEnd = bounds.top + Math.floor(bounds.height * 0.3)
  const hipLine = bounds.top + Math.floor(bounds.height * 0.56)
  const shoeLine = bounds.top + Math.floor(bounds.height * 0.87)
  const torsoHalfWidth = bounds.width * 0.2
  for (let offset = 0; offset < ownership.length; offset += 1) {
    const paletteIndex = pixels[offset] ?? 0
    if (paletteIndex === 0) continue
    const x = offset % width
    const y = Math.floor(offset / width)
    if (y <= headEnd) ownership[offset] = looksLikeSkin(palette[paletteIndex] ?? 0) ? 1 : 2
    else if (y >= shoeLine) ownership[offset] = 7
    else if (y >= hipLine) ownership[offset] = 6
    else if (Math.abs(x - center) > torsoHalfWidth) {
      ownership[offset] = looksLikeSkin(palette[paletteIndex] ?? 0) ? 5 : 4
    } else ownership[offset] = 3
  }
  return ownership
}

export function assignTrainerAnatomyBrush(
  ownership: ArrayLike<number>,
  pixels: readonly number[],
  width: number,
  height: number,
  start: number,
  layer: TrainerAnatomyLayer,
  radius: number
): Uint8Array {
  const next = Uint8Array.from(ownership)
  const centerX = start % width
  const centerY = Math.floor(start / width)
  for (let y = Math.max(0, centerY - radius); y <= Math.min(height - 1, centerY + radius); y += 1) {
    for (
      let x = Math.max(0, centerX - radius);
      x <= Math.min(width - 1, centerX + radius);
      x += 1
    ) {
      if ((x - centerX) ** 2 + (y - centerY) ** 2 > radius ** 2) continue
      const offset = y * width + x
      if ((pixels[offset] ?? 0) !== 0) next[offset] = layer
    }
  }
  return next
}

/**
 * Assigns one material of one part: the four-connected pixels that share the
 * clicked pixel's shade ramp and its present owner. A sleeve shaded in three
 * tones is one click, and the click stops where the sleeve does: at its
 * outline, or at the edge of what is already labelled as something else.
 * Outline pixels left with nothing of their old part beside them go along,
 * so the piece that moved does not leave its edge behind.
 */
export function floodAssignTrainerAnatomy(
  ownership: ArrayLike<number>,
  pixels: readonly number[],
  palette: readonly number[],
  width: number,
  height: number,
  start: number,
  layer: TrainerAnatomyLayer
): Uint8Array {
  const next = Uint8Array.from(ownership)
  const ramp = shadeRamps(palette)
  const material = ramp[pixels[start] ?? 0]
  const owner = ownership[start] ?? 0
  if ((pixels[start] ?? 0) === 0) return next
  const filled = new Uint8Array(width * height)
  const stack = [start]
  while (stack.length > 0) {
    const at = stack.pop()!
    const slot = pixels[at] ?? 0
    if (filled[at] || slot === 0 || ramp[slot] !== material || (ownership[at] ?? 0) !== owner) {
      continue
    }
    filled[at] = 1
    next[at] = layer
    const x = at % width
    if (x > 0) stack.push(at - 1)
    if (x + 1 < width) stack.push(at + 1)
    if (at >= width) stack.push(at - width)
    if (at + width < width * height) stack.push(at + width)
  }
  const isDark = (offset: number): boolean => {
    const slot = pixels[offset] ?? 0
    if (slot === 0) return false
    const { red, green, blue } = unpackBgr555(palette[slot] ?? 0)
    return red + green + blue <= 36
  }
  for (let at = 0; at < width * height; at += 1) {
    if (filled[at] || !isDark(at) || (ownership[at] ?? 0) !== owner) continue
    const x = at % width
    const y = Math.floor(at / width)
    let besideTheFill = false
    let besideItsOwn = false
    for (const [dx, dy] of NEIGHBOURS) {
      if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue
      const beside = (y + dy) * width + x + dx
      if (filled[beside]) besideTheFill = true
      else if (
        (pixels[beside] ?? 0) !== 0 &&
        !isDark(beside) &&
        (ownership[beside] ?? 0) === owner
      ) {
        besideItsOwn = true
      }
    }
    if (besideTheFill && !besideItsOwn) next[at] = layer
  }
  return next
}

/**
 * Assigns everything of one part that is joined to the clicked pixel: the
 * whole of a region the automatic pass gave the wrong name, in one click.
 */
export function floodAssignTrainerAnatomyPart(
  ownership: ArrayLike<number>,
  pixels: readonly number[],
  width: number,
  height: number,
  start: number,
  layer: TrainerAnatomyLayer
): Uint8Array {
  const next = Uint8Array.from(ownership)
  const owner = ownership[start] ?? 0
  const seen = new Uint8Array(width * height)
  const stack = [start]
  while (stack.length > 0) {
    const at = stack.pop()!
    if (seen[at] || (pixels[at] ?? 0) === 0 || (ownership[at] ?? 0) !== owner) continue
    seen[at] = 1
    next[at] = layer
    const x = at % width
    const y = Math.floor(at / width)
    for (const [dx, dy] of NEIGHBOURS) {
      if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue
      stack.push((y + dy) * width + x + dx)
    }
  }
  return next
}

export function clearTrainerAnatomyLayer(
  ownership: ArrayLike<number>,
  layer: TrainerAnatomyLayer
): Uint8Array {
  return Uint8Array.from(ownership, (owner) => (owner === layer ? 0 : owner))
}

export function pixelsForTrainerAnatomyLayer(
  pixels: readonly number[],
  ownership: ArrayLike<number>,
  layer: TrainerAnatomyLayer
): number[] {
  return pixels.map((pixel, offset) => (ownership[offset] === layer ? pixel : 0))
}

export function trainerAnatomyCounts(
  pixels: readonly number[],
  ownership: ArrayLike<number>
): TrainerAnatomyCounts {
  const byLayer = new Array<number>(TRAINER_ANATOMY_LAYERS.length).fill(0)
  let opaque = 0
  for (let offset = 0; offset < pixels.length; offset += 1) {
    if ((pixels[offset] ?? 0) === 0) continue
    opaque += 1
    const owner = ownership[offset] ?? 0
    byLayer[owner] = (byLayer[owner] ?? 0) + 1
  }
  return {
    opaque,
    assigned: opaque - byLayer[0],
    unassigned: byLayer[0],
    byLayer
  }
}

/** Stable enough to keep a mask attached to the exact source art in local storage. */
export function trainerAnatomyFingerprint(pixels: readonly number[]): string {
  let hash = 0x811c9dc5
  for (const pixel of pixels) {
    hash ^= pixel & 0xff
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function trainerAnatomyStorageKey(assetId: number, pixels: readonly number[]): string {
  return `gen3-studio:trainer-anatomy:v3:${assetId}:${trainerAnatomyFingerprint(pixels)}`
}

export function trainerAnatomyLegacyStorageKey(assetId: number, pixels: readonly number[]): string {
  return `gen3-studio:trainer-anatomy:v2:${assetId}:${trainerAnatomyFingerprint(pixels)}`
}

export interface TrainerAssemblyPartInput {
  readonly layer: Exclude<TrainerAnatomyLayer, 0>
  readonly pixels: readonly number[]
  readonly palette: readonly number[]
  readonly ownership: ArrayLike<number>
  readonly offsetX: number
  readonly offsetY: number
  /**
   * For a face: the row of its own portrait below which its skin is neck as
   * far as the body it is going onto is concerned. That skin is drawn only
   * where the body has left room for it, behind the collar, not over it.
   */
  readonly behindBelow?: number
}

export interface TrainerAssemblyComposite {
  readonly rgba: Uint8Array
  /**
   * 1 where the pixel was drawn from its portrait's skin ramp. Colour alone
   * cannot say: orange hair, khaki and a brown hat are all skin-warm, and a
   * compiler that guesses turns them into skin.
   */
  readonly skin: Uint8Array
  readonly placedPixels: number
  readonly overlapPixels: number
  readonly clippedPixels: number
  /** Outline pixels a part brought along from a neighbour it was cut from. */
  readonly outlinePixels: number
  /** Pixels painted in where a removed layer used to cover a part that stays. */
  readonly filledPixels: number
  readonly sourceColors: number
}

/** Back-to-front order used by both preview and final palette compilation. */
export const TRAINER_ASSEMBLY_LAYER_ORDER: readonly Exclude<TrainerAnatomyLayer, 0>[] = [
  6, 7, 3, 4, 5, 1, 2, 8
]

/**
 * Composes authored source parts in their native 64×64 coordinate system.
 * Offsets are explicit and clipping is reported; the function never scales a
 * body part because silent anatomical distortion is worse than a warning.
 */
export function composeTrainerAssembly(
  parts: readonly TrainerAssemblyPartInput[],
  width: number,
  height: number
): TrainerAssemblyComposite {
  const rgba = new Uint8Array(width * height * 4)
  const skin = new Uint8Array(width * height)
  const occupied = new Uint8Array(width * height)
  const sourceColors = new Set<number>()
  let placedPixels = 0
  let overlapPixels = 0
  let clippedPixels = 0
  let outlinePixels = 0
  const draw = (destination: number, color: number): void => {
    const { red, green, blue } = unpackBgr555(color)
    const at = destination * 4
    rgba[at] = Math.round((red * 255) / 31)
    rgba[at + 1] = Math.round((green * 255) / 31)
    rgba[at + 2] = Math.round((blue * 255) / 31)
    rgba[at + 3] = 255
  }
  const layerRank = new Map(TRAINER_ASSEMBLY_LAYER_ORDER.map((layer, rank) => [layer, rank]))
  const ordered = [...parts].sort(
    (left, right) => (layerRank.get(left.layer) ?? 0) - (layerRank.get(right.layer) ?? 0)
  )

  for (const part of ordered) {
    const skinSlot = skinSlots(part.palette)
    for (let source = 0; source < width * height; source += 1) {
      if ((part.ownership[source] ?? 0) !== part.layer) continue
      const paletteIndex = part.pixels[source] ?? 0
      if (paletteIndex === 0) continue
      const sourceX = source % width
      const sourceY = Math.floor(source / width)
      const destinationX = sourceX + part.offsetX
      const destinationY = sourceY + part.offsetY
      if (destinationX < 0 || destinationY < 0 || destinationX >= width || destinationY >= height) {
        clippedPixels += 1
        continue
      }
      const destination = destinationY * width + destinationX
      if (
        part.behindBelow !== undefined &&
        sourceY > part.behindBelow &&
        skinSlot[paletteIndex] &&
        occupied[destination]
      ) {
        continue
      }
      if (occupied[destination]) overlapPixels += 1
      occupied[destination] = 1
      // Hair is sometimes lit with the skin ramp's own slots (Misty, Brandon);
      // it is still hair, and so is anything carried.
      skin[destination] = skinSlot[paletteIndex] && part.layer !== 2 && part.layer !== 8 ? 1 : 0
      placedPixels += 1
      const color = part.palette[paletteIndex] ?? 0
      sourceColors.add(color)
      draw(destination, color)
    }
  }

  const isDark = (part: TrainerAssemblyPartInput, offset: number): boolean => {
    const slot = part.pixels[offset] ?? 0
    if (slot === 0) return false
    const { red, green, blue } = unpackBgr555(part.palette[slot] ?? 0)
    return red + green + blue <= 36
  }
  // A hairstyle comes with the head it sat on. A face is only what its own
  // hair left showing, so under a smaller hairstyle from someone else it
  // stops in a straight line where the old fringe was. The new hair's own
  // portrait shows the forehead and scalp that go with it: that skin is
  // drawn above the face in the face's own tones, with its outline. Hair
  // and face from one portrait already fit, and are left alone.
  let filledPixels = 0
  const facePart = ordered.find((part) => part.layer === 1)
  const hairPart = ordered.find((part) => part.layer === 2)
  if (facePart && hairPart && hairPart.pixels !== facePart.pixels) {
    const faceTones = skinSlots(facePart.palette).flatMap((isSkin, slot) => (isSkin ? [slot] : []))
    const hairSkin = skinSlots(hairPart.palette)
    const hairTones = hairSkin.flatMap((isSkin, slot) => (isSkin ? [slot] : []))
    // The first row of the face in each column it has been drawn in.
    const faceTopAt = new Int16Array(width).fill(-1)
    for (let source = 0; source < width * height; source += 1) {
      if ((facePart.ownership[source] ?? 0) !== 1 || (facePart.pixels[source] ?? 0) === 0) continue
      const x = (source % width) + facePart.offsetX
      const y = Math.floor(source / width) + facePart.offsetY
      if (x < 0 || x >= width || y < 0 || y >= height) continue
      if (faceTopAt[x] < 0 || y < faceTopAt[x]) faceTopAt[x] = y
    }
    const scalp = new Uint8Array(width * height)
    const above = (x: number, y: number): boolean =>
      [0, 1, -1, 2, -2].some(
        (aside) => x + aside >= 0 && x + aside < width && faceTopAt[x + aside] > y
      )
    for (const outlines of [false, true]) {
      if (faceTones.length === 0 || hairTones.length === 0) break
      for (let source = 0; source < width * height; source += 1) {
        const slot = hairPart.pixels[source] ?? 0
        if (slot === 0 || (hairPart.ownership[source] ?? 0) !== 1) continue
        if (outlines ? !isDark(hairPart, source) : !hairSkin[slot]) continue
        const x = (source % width) + hairPart.offsetX
        const y = Math.floor(source / width) + hairPart.offsetY
        if (x < 0 || x >= width || y < 0 || y >= height) continue
        // Skin only above the face; its outline wherever it lies against it.
        if (!outlines && !above(x, y)) continue
        const destination = y * width + x
        if (occupied[destination]) continue
        // Its outline is whatever dark line of that face lies against it.
        if (
          outlines &&
          !NEIGHBOURS.some(
            ([dx, dy]) => x + dx >= 0 && x + dx < width && scalp[(y + dy) * width + x + dx] === 1
          )
        ) {
          continue
        }
        const color = outlines
          ? (hairPart.palette[slot] ?? 0)
          : (facePart.palette[
              faceTones[Math.min(hairTones.indexOf(slot), faceTones.length - 1)]!
            ] ?? 0)
        occupied[destination] = 1
        if (!outlines) {
          scalp[destination] = 1
          skin[destination] = 1
        }
        filledPixels += 1
        sourceColors.add(color)
        draw(destination, color)
      }
    }
  }
  // An outline pixel between two parts is owned by only one of them. Taken
  // without its neighbour, the other part arrives with a bare edge: a hand
  // whose outline belonged to the ball it held. So each part also brings the
  // dark pixels that bordered it in its own portrait, wherever nothing else
  // has been drawn. A portrait rebuilt from its own parts gains nothing.
  for (const part of ordered) {
    for (let source = 0; source < width * height; source += 1) {
      if ((part.ownership[source] ?? 0) !== part.layer || (part.pixels[source] ?? 0) === 0) continue
      const sourceX = source % width
      const sourceY = Math.floor(source / width)
      for (const [dx, dy] of [
        [0, -1],
        [-1, 0],
        [1, 0],
        [0, 1]
      ] as const) {
        const besideX = sourceX + dx
        const besideY = sourceY + dy
        if (besideX < 0 || besideY < 0 || besideX >= width || besideY >= height) continue
        const beside = besideY * width + besideX
        const paletteIndex = part.pixels[beside] ?? 0
        if (paletteIndex === 0 || (part.ownership[beside] ?? 0) === part.layer) continue
        const color = part.palette[paletteIndex] ?? 0
        if (!isDark(part, beside)) continue
        // A line, not a surface: dark hair or a black coat beside the part
        // is the neighbour itself, and bringing its edge along would bring
        // back the hair that was taken off.
        let darkAround = 0
        for (const [aroundX, aroundY] of NEIGHBOURS) {
          const x = besideX + aroundX
          const y = besideY + aroundY
          if (x >= 0 && y >= 0 && x < width && y < height && isDark(part, y * width + x)) {
            darkAround += 1
          }
        }
        if (darkAround >= 5) continue
        const destinationX = besideX + part.offsetX
        const destinationY = besideY + part.offsetY
        if (
          destinationX < 0 ||
          destinationY < 0 ||
          destinationX >= width ||
          destinationY >= height
        ) {
          continue
        }
        const destination = destinationY * width + destinationX
        if (occupied[destination]) continue
        occupied[destination] = 1
        outlinePixels += 1
        sourceColors.add(color)
        draw(destination, color)
      }
    }
  }

  // What a removed layer was hiding is simply not in the art: a forehead
  // under someone else's fringe, the shirt behind a ball that is no longer
  // held. Where such a gap is closed in on all four sides by what has been
  // drawn, it is painted in from the nearest pixels of the part it belongs
  // to. Open edges are left alone: inventing a silhouette is not a repair.
  // A portrait rebuilt from its own parts has no such gaps.
  const repairOrder: readonly number[] = [1, 3, 6, 4, 5, 2, 7, 8]
  const menders = [...ordered].sort(
    (first, second) => repairOrder.indexOf(first.layer) - repairOrder.indexOf(second.layer)
  )
  // A gap is a hole only if it has no way out: flooded from the edge of the
  // canvas, the open air between a chin, a raised hand and a ball is outside,
  // however close they stand. And only a small pocket is mended; a large one
  // is a missing piece of art, not a gap.
  const outside = new Uint8Array(width * height)
  const edge: number[] = []
  for (let x = 0; x < width; x += 1) edge.push(x, (height - 1) * width + x)
  for (let y = 0; y < height; y += 1) edge.push(y * width, y * width + width - 1)
  while (edge.length > 0) {
    const at = edge.pop()!
    if (outside[at] || occupied[at]) continue
    outside[at] = 1
    const x = at % width
    if (x > 0) edge.push(at - 1)
    if (x + 1 < width) edge.push(at + 1)
    if (at >= width) edge.push(at - width)
    if (at + width < width * height) edge.push(at + width)
  }
  const pocket = new Uint8Array(width * height)
  for (let start = 0; start < width * height; start += 1) {
    if (occupied[start] || outside[start] || pocket[start]) continue
    const cells: number[] = []
    const pending = [start]
    while (pending.length > 0) {
      const at = pending.pop()!
      if (occupied[at] || outside[at] || pocket[at]) continue
      pocket[at] = 2
      cells.push(at)
      const x = at % width
      if (x > 0) pending.push(at - 1)
      if (x + 1 < width) pending.push(at + 1)
      if (at >= width) pending.push(at - width)
      if (at + width < width * height) pending.push(at + width)
    }
    // 1 a small pocket, 3 a larger one: mended only under a head that was
    // taken off (see below).
    if (cells.length <= 160) for (const at of cells) pocket[at] = cells.length <= 40 ? 1 : 3
  }
  for (const part of menders) {
    const skinSlot = skinSlots(part.palette)
    for (let source = 0; source < width * height; source += 1) {
      if ((part.pixels[source] ?? 0) === 0 || (part.ownership[source] ?? 0) === part.layer) continue
      const sourceX = source % width
      const sourceY = Math.floor(source / width)
      const destinationX = sourceX + part.offsetX
      const destinationY = sourceY + part.offsetY
      if (destinationX < 0 || destinationY < 0 || destinationX >= width || destinationY >= height) {
        continue
      }
      const destination = destinationY * width + destinationX
      // A beard or long hair covers far more of a chest than a held ball
      // does, and a new head without them leaves a hole one can see through
      // at the neck. So what the old head hid may be a larger pocket.
      const underTheHead =
        (part.ownership[source] ?? 0) === 1 || (part.ownership[source] ?? 0) === 2
      if (
        occupied[destination] ||
        !(pocket[destination] === 1 || (pocket[destination] === 3 && underTheHead))
      ) {
        continue
      }
      // The nearest pixel of this part, by rings; a lit colour before a dark one.
      const furthest = pocket[destination] === 3 ? 10 : 6
      let chosen = 0
      for (let reach = 1; reach <= furthest && chosen === 0; reach += 1) {
        let dark = 0
        for (let dy = -reach; dy <= reach && chosen === 0; dy += 1) {
          for (let dx = -reach; dx <= reach; dx += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== reach) continue
            const x = sourceX + dx
            const y = sourceY + dy
            if (x < 0 || y < 0 || x >= width || y >= height) continue
            const near = y * width + x
            const slot = part.pixels[near] ?? 0
            if (slot === 0 || (part.ownership[near] ?? 0) !== part.layer) continue
            const { red, green, blue } = unpackBgr555(part.palette[slot] ?? 0)
            if (red + green + blue > 36) {
              chosen = slot
              break
            }
            dark ||= slot
          }
        }
        chosen ||= reach === furthest ? dark : 0
      }
      if (chosen === 0) continue
      occupied[destination] = 1
      filledPixels += 1
      skin[destination] = skinSlot[chosen] && part.layer !== 2 && part.layer !== 8 ? 1 : 0
      draw(destination, part.palette[chosen] ?? 0)
    }
  }

  return {
    rgba,
    skin,
    placedPixels,
    overlapPixels,
    clippedPixels,
    outlinePixels,
    filledPixels,
    sourceColors: sourceColors.size
  }
}

/**
 * The fist on one side of a figure: the middle of the sixteen pixels of bare
 * skin furthest from the neck. A sleeved arm shows only its hand, a bare one
 * the whole arm, and a held thing has to follow the end of either.
 */
function fistOn(
  pixels: readonly number[],
  ownership: ArrayLike<number>,
  landmarks: TrainerAnatomyLandmarks,
  side: number,
  width: number,
  height: number
): { readonly x: number; readonly y: number } | null {
  const reach: { readonly offset: number; readonly far: number }[] = []
  for (let offset = 0; offset < width * height; offset += 1) {
    if ((ownership[offset] ?? 0) !== 5 || (pixels[offset] ?? 0) === 0) continue
    const x = offset % width
    if (Math.sign(x - landmarks.faceCenter) !== side) continue
    const y = Math.floor(offset / width)
    reach.push({ offset, far: (x - landmarks.faceCenter) ** 2 + (y - landmarks.chin) ** 2 })
  }
  if (reach.length === 0) return null
  reach.sort((first, second) => second.far - first.far || first.offset - second.offset)
  const end = reach.slice(0, 16)
  return {
    x: end.reduce((sum, { offset }) => sum + (offset % width), 0) / end.length,
    y: end.reduce((sum, { offset }) => sum + Math.floor(offset / width), 0) / end.length
  }
}

/**
 * How a figure holds itself, as far as its mask and joints show: enough to
 * put like beside like on a shelf of parts, and to say when legs come from a
 * stride and the body they are going under stands still. Measured, not
 * tagged, so a portrait nobody has looked at is sorted with the rest.
 */
export interface TrainerPose {
  readonly arms:
    'down' | 'bent' | 'both-bent' | 'out' | 'both-out' | 'raised' | 'both-raised' | 'hidden'
  readonly stance: 'together' | 'apart' | 'wide' | 'crouched'
  readonly hair: 'cropped' | 'short' | 'tall' | 'long'
}

export function trainerPose(
  pixels: readonly number[],
  ownership: ArrayLike<number>,
  landmarks: TrainerAnatomyLandmarks,
  width: number,
  height: number
): TrainerPose {
  const layerAt = (offset: number): number =>
    (pixels[offset] ?? 0) === 0 ? 0 : (ownership[offset] ?? 0)
  const torso = Math.max(8, landmarks.hipLine - landmarks.chin)

  // Each arm by where it ends: the sixteen pixels of sleeve or bare skin
  // furthest from the neck on that side. 0 hidden, 1 down, 2 bent, 3 out,
  // 4 raised.
  const arm = (side: number): number => {
    const reach: number[][] = []
    for (let offset = 0; offset < width * height; offset += 1) {
      const layer = layerAt(offset)
      if (layer !== 4 && layer !== 5) continue
      const dx = (offset % width) - landmarks.faceCenter
      if (Math.sign(dx) !== side) continue
      const dy = Math.floor(offset / width) - landmarks.chin
      reach.push([dx * dx + dy * dy, dx, dy])
    }
    if (reach.length === 0) return 0
    reach.sort((first, second) => second[0]! - first[0]!)
    const end = reach.slice(0, 16)
    const dx = Math.abs(end.reduce((sum, at) => sum + at[1]!, 0) / end.length)
    const dy = end.reduce((sum, at) => sum + at[2]!, 0) / end.length
    if (Math.hypot(dx, dy) < torso * 0.55) return 0
    if (dy <= 0) return 4
    // Out is a full reach. A hand a forearm from the body at chest height
    // (a ball held up, a fist raised) was out at 0.9 torso, and "one arm out"
    // swallowed 50 of 180 portraits; at 1.2 it holds the 28 that reach.
    if (dx >= torso * 1.2 && dy < torso * 0.8) return 3
    return dy < torso * 0.5 ? 2 : 1
  }
  const [lower, higher] = [arm(-1), arm(1)].sort((first, second) => first - second) as [
    number,
    number
  ]
  const both = lower === higher
  const arms: TrainerPose['arms'] =
    higher === 4
      ? both
        ? 'both-raised'
        : 'raised'
      : higher === 3
        ? both
          ? 'both-out'
          : 'out'
        : higher === 2
          ? both
            ? 'both-bent'
            : 'bent'
          : higher === 1
            ? 'down'
            : 'hidden'

  // The stance by how far apart the feet end, and a crouch by how little
  // leg there is between the waist and the ground.
  let footLeft = width
  let footRight = -1
  let hair = 0
  let hairAbove = 0
  let hairBelow = 0
  for (let offset = 0; offset < width * height; offset += 1) {
    const layer = layerAt(offset)
    const x = offset % width
    const y = Math.floor(offset / width)
    if ((layer === 6 || layer === 7) && y >= landmarks.footRow - 3) {
      footLeft = Math.min(footLeft, x)
      footRight = Math.max(footRight, x)
    }
    if (layer !== 2) continue
    hair += 1
    if (y < landmarks.faceTop - 6) hairAbove += 1
    if (y > landmarks.chin) hairBelow += 1
  }
  const spread = footRight - footLeft + 1
  const stance: TrainerPose['stance'] =
    landmarks.footRow - landmarks.hipLine < 16
      ? 'crouched'
      : spread >= 26
        ? 'wide'
        : spread >= 17
          ? 'apart'
          : 'together'
  return {
    arms,
    stance,
    hair: hair < 40 ? 'cropped' : hairBelow >= 25 ? 'long' : hairAbove >= 30 ? 'tall' : 'short'
  }
}

/** A colour's brightness, saturation and hue, for telling shades of one material. */
function shadeOf(color: number): { sum: number; saturation: number; hue: number } {
  const { red, green, blue } = unpackBgr555(color)
  const most = Math.max(red, green, blue)
  const spread = most - Math.min(red, green, blue)
  const sixth =
    spread === 0
      ? 0
      : most === red
        ? ((green - blue) / spread + 6) % 6
        : most === green
          ? (blue - red) / spread + 2
          : (red - green) / spread + 4
  return { sum: red + green + blue, saturation: most === 0 ? 0 : spread / most, hue: sixth * 60 }
}

/** Two colours are shades of one material: both grey, or close in hue and strength. */
function sameMaterial(first: number, second: number): boolean {
  const one = shadeOf(first)
  const other = shadeOf(second)
  const gap = Math.abs(one.hue - other.hue)
  return (
    (one.saturation < 0.2 && other.saturation < 0.2) ||
    (Math.abs(one.saturation - other.saturation) <= 0.35 && Math.min(gap, 360 - gap) <= 35)
  )
}

/**
 * The materials counted over some of a portrait's pixels: each is the
 * palette slots of one colour and its other shades, lightest first, the
 * commonest material first. Skin and the portrait's darkest colour (its
 * outline) are never part of one. Shades are told by hue, not by where the
 * palette keeps them, because FireRed's palettes do not keep a ramp together.
 */
function materialsIn(
  pixels: readonly number[],
  palette: readonly number[],
  counted: (offset: number) => boolean
): number[][] {
  const skin = skinSlots(palette)
  const count = new Array<number>(16).fill(0)
  let outline = -1
  let darkest = Infinity
  for (let offset = 0; offset < pixels.length; offset += 1) {
    const slot = pixels[offset] ?? 0
    if (slot === 0) continue
    const sum = shadeOf(palette[slot] ?? 0).sum
    if (sum < darkest) {
      darkest = sum
      outline = slot
    }
    if (!skin[slot] && counted(offset)) count[slot] += 1
  }
  if (outline >= 0) count[outline] = 0
  const materials: number[][] = []
  for (;;) {
    const main = count.indexOf(Math.max(...count))
    if (count[main]! < 2) return materials
    const slots = count
      .flatMap((used, slot) => (used >= 2 ? [slot] : []))
      .filter((slot) => sameMaterial(palette[main] ?? 0, palette[slot] ?? 0))
      .sort((first, second) => shadeOf(palette[second] ?? 0).sum - shadeOf(palette[first] ?? 0).sum)
    for (const slot of slots) count[slot] = 0
    materials.push(slots)
  }
}

/**
 * What one part of a portrait is mainly made of: hair is three or four tones
 * of one hue, and so is a coat. The slots, lightest first, and their colours.
 */
export function trainerPartMaterial(
  pixels: readonly number[],
  palette: readonly number[],
  ownership: ArrayLike<number>,
  layer: number
): { readonly slots: number[]; readonly colours: number[] } | null {
  const slots = materialsIn(pixels, palette, (offset) => (ownership[offset] ?? 0) === layer)[0]
  return slots ? { slots, colours: slots.map((slot) => palette[slot] ?? 0) } : null
}

/**
 * Every material a portrait is drawn in, as its shades lightest first, the
 * commonest first. These are the colours hair can be given at no cost: a
 * sprite has fifteen colours, a borrowed head of hair in a colour of its own
 * spends three of them, and what gives is the shading of everything else.
 * Hair recoloured into the shades of the coat or the tie spends none, which
 * is how the original artists kept their own palettes small.
 */
export function trainerPaletteRamps(
  pixels: readonly number[],
  palette: readonly number[]
): number[][] {
  return materialsIn(pixels, palette, () => true)
    .filter((slots) => slots.length >= 2)
    .map((slots) => slots.map((slot) => palette[slot] ?? 0))
}

/**
 * A palette with one material recoloured: its shades, lightest first, take
 * the given colours, lightest first, spread evenly when there are more of
 * one than the other. The pixels are untouched, so a part drawn with the new
 * palette keeps every highlight and shadow where the artist put it.
 */
export function recolourTrainerPalette(
  palette: readonly number[],
  slots: readonly number[],
  colours: readonly number[]
): number[] {
  const next = [...palette]
  if (colours.length === 0) return next
  slots.forEach((slot, rank) => {
    const at =
      slots.length === 1
        ? Math.floor((colours.length - 1) / 2)
        : Math.round((rank * (colours.length - 1)) / (slots.length - 1))
    next[slot] = colours[at]!
  })
  return next
}

/**
 * One part, or several together, cut out of a portrait and cropped to what
 * is there: the picture a shelf shows for it. Null when the portrait has
 * next to nothing of it.
 */
export function trainerPartCutout(
  pixels: readonly number[],
  ownership: ArrayLike<number>,
  layers: readonly number[],
  width: number,
  height: number
): { readonly pixels: number[]; readonly width: number; readonly height: number } | null {
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  let count = 0
  const mine = (offset: number): boolean =>
    (pixels[offset] ?? 0) !== 0 && layers.includes(ownership[offset] ?? 0)
  for (let offset = 0; offset < width * height; offset += 1) {
    if (!mine(offset)) continue
    count += 1
    left = Math.min(left, offset % width)
    right = Math.max(right, offset % width)
    top = Math.min(top, Math.floor(offset / width))
    bottom = Math.max(bottom, Math.floor(offset / width))
  }
  if (count < 6) return null
  const cutWidth = right - left + 1
  const cutHeight = bottom - top + 1
  return {
    width: cutWidth,
    height: cutHeight,
    pixels: Array.from({ length: cutWidth * cutHeight }, (_, at) => {
      const offset = (top + Math.floor(at / cutWidth)) * width + left + (at % cutWidth)
      return mine(offset) ? (pixels[offset] ?? 0) : 0
    })
  }
}

/**
 * One accessory: a ball, a scarf, a cape, a bag. A portrait's accessories are
 * separate things and are picked, moved and anchored one at a time; hung
 * together from the chin, a ball leaves the hand that held it and a scarf from
 * a crouching figure lands above the head.
 */
export interface TrainerAccessoryPiece {
  readonly id: number
  readonly size: number
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
  /** What it touches in its own portrait, and so what it follows in a new one. */
  readonly anchor: 'head' | 'hand' | 'body' | 'legs' | 'ground'
  /** For a held thing, the middle of the hand that holds it. */
  readonly holdX: number
  readonly holdY: number
  /** The piece alone: 8 on its pixels, 0 everywhere else. */
  readonly ownership: Uint8Array
}

export function trainerAccessoryPieces(
  pixels: readonly number[],
  ownership: ArrayLike<number>,
  landmarks: TrainerAnatomyLandmarks | null,
  width: number,
  height: number
): TrainerAccessoryPiece[] {
  const pieces: TrainerAccessoryPiece[] = []
  const islands = matchingComponentsInRows(
    width,
    height,
    0,
    height - 1,
    (offset) => (ownership[offset] ?? 0) === 8 && (pixels[offset] ?? 0) !== 0,
    2
  )
  for (const island of islands) {
    const alone = new Uint8Array(width * height)
    const touching = new Array<number>(TRAINER_ANATOMY_LAYERS.length).fill(0)
    const counted = new Uint8Array(width * height)
    let holdX = 0
    let holdY = 0
    for (const offset of island.offsets) {
      alone[offset] = 8
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const x = (offset % width) + dx
          const y = Math.floor(offset / width) + dy
          if (x < 0 || y < 0 || x >= width || y >= height) continue
          const beside = y * width + x
          const layer = ownership[beside] ?? 0
          if (counted[beside] || layer === 0 || layer === 8 || (pixels[beside] ?? 0) === 0) continue
          counted[beside] = 1
          touching[layer] += 1
          if (layer === 5) {
            holdX += x
            holdY += y
          }
        }
      }
    }
    const head = touching[1]! + touching[2]!
    const body = touching[3]! + touching[4]!
    const legs = touching[6]! + touching[7]!
    const held = touching[5]!
    const anchor: TrainerAccessoryPiece['anchor'] =
      held >= 2
        ? 'hand'
        : head + body + legs === 0
          ? landmarks && island.bottom >= landmarks.footRow - 3
            ? 'ground'
            : 'body'
          : head >= body && head >= legs
            ? 'head'
            : body >= legs
              ? 'body'
              : 'legs'
    // The hand is measured the way the builder measures the hand it will go
    // to: the fist on that side of the face. Measured only where the piece
    // touches it, the two would differ by the width of a finger.
    if (held > 0 && landmarks) {
      const side = Math.sign(holdX / held - landmarks.faceCenter)
      const fist = fistOn(pixels, ownership, landmarks, side, width, height)
      if (fist) {
        holdX = fist.x * held
        holdY = fist.y * held
      }
    }
    pieces.push({
      id: pieces.length,
      size: island.offsets.length,
      left: island.left,
      top: island.top,
      right: island.right,
      bottom: island.bottom,
      anchor,
      holdX: held > 0 ? holdX / held : 0,
      holdY: held > 0 ? holdY / held : 0,
      ownership: alone
    })
  }
  return pieces
}

/**
 * One part redrawn a little larger or smaller about a fixed point, for a head
 * that is too big or too small for the body it is put on. Pixel art does not
 * survive ordinary resampling: a one-pixel outline is the first thing a
 * shrink throws away. So when several source pixels land on one, the darkest
 * wins, which keeps the line; growing repeats the nearest pixel. The part
 * first takes the dark pixels that bordered it, as composing would, because
 * what comes back holds this part alone.
 */
export function scaleTrainerPart(
  pixels: readonly number[],
  palette: readonly number[],
  ownership: ArrayLike<number>,
  layer: Exclude<TrainerAnatomyLayer, 0>,
  aboutX: number,
  aboutY: number,
  percent: number,
  width: number,
  height: number,
  /**
   * Layers resized along with the part and kept under their own label, not
   * drawn with it: the face under a head of hair, so that composing can still
   * see the forehead that hairstyle sat on.
   */
  around: readonly number[] = []
): { readonly pixels: number[]; readonly ownership: Uint8Array } {
  const factor = percent / 100
  const darkness = (slot: number): number => {
    const { red, green, blue } = unpackBgr555(palette[slot] ?? 0)
    return red + green + blue
  }
  // What each source pixel is carried as: the part itself, or its surroundings.
  const mine = new Uint8Array(width * height)
  for (let offset = 0; offset < width * height; offset += 1) {
    if ((pixels[offset] ?? 0) !== 0 && around.includes(ownership[offset] ?? 0)) {
      mine[offset] = ownership[offset] ?? 0
    }
  }
  for (let offset = 0; offset < width * height; offset += 1) {
    if ((pixels[offset] ?? 0) === 0 || (ownership[offset] ?? 0) !== layer) continue
    mine[offset] = layer
    for (const [dx, dy] of NEIGHBOURS) {
      if (dx !== 0 && dy !== 0) continue
      const x = (offset % width) + dx
      const y = Math.floor(offset / width) + dy
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const beside = y * width + x
      const slot = pixels[beside] ?? 0
      if (slot !== 0 && (ownership[beside] ?? 0) !== layer && darkness(slot) <= 36) {
        mine[beside] = layer
      }
    }
  }
  const scaledPixels = new Array<number>(width * height).fill(0)
  const scaledOwnership = new Uint8Array(width * height)
  const put = (x: number, y: number, slot: number, as: number): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const at = y * width + x
    if (scaledPixels[at] !== 0) {
      // The part beats its surroundings; within either, the darkest wins.
      const held = scaledOwnership[at]
      if (held === layer && as !== layer) return
      if ((held === layer) === (as === layer) && darkness(scaledPixels[at]!) <= darkness(slot)) {
        return
      }
    }
    scaledPixels[at] = slot
    scaledOwnership[at] = as
  }
  if (factor <= 1) {
    for (let offset = 0; offset < width * height; offset += 1) {
      if (!mine[offset]) continue
      put(
        Math.round(aboutX + ((offset % width) - aboutX) * factor),
        Math.round(aboutY + (Math.floor(offset / width) - aboutY) * factor),
        pixels[offset] ?? 0,
        mine[offset]!
      )
    }
  } else {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const fromX = Math.round(aboutX + (x - aboutX) / factor)
        const fromY = Math.round(aboutY + (y - aboutY) / factor)
        if (fromX < 0 || fromY < 0 || fromX >= width || fromY >= height) continue
        const from = fromY * width + fromX
        if (mine[from]) put(x, y, pixels[from] ?? 0, mine[from]!)
      }
    }
  }
  return { pixels: scaledPixels, ownership: scaledOwnership }
}

export interface TrainerAssemblyAlignPart {
  readonly layer: Exclude<TrainerAnatomyLayer, 0>
  readonly pixels: readonly number[]
  readonly ownership: ArrayLike<number>
  readonly landmarks: TrainerAnatomyLandmarks | null
  /** For one accessory taken on its own: what it is anchored to. */
  readonly piece?: Pick<
    TrainerAccessoryPiece,
    'anchor' | 'holdX' | 'holdY' | 'left' | 'top' | 'right' | 'bottom'
  >
}

export interface TrainerAssemblyOffset {
  readonly offsetX: number
  readonly offsetY: number
  /** For the face only: see `TrainerAssemblyPartInput.behindBelow`. */
  readonly behindBelow?: number
}

/**
 * Where each part has to move so that parts from different portraits meet at
 * their joints. Two portraits put the same body in different places on the
 * canvas, so parts composed where they sit never touch: this is the offset a
 * person would otherwise find by trial.
 *
 * The base's head stays where it is and everything hangs from it. A face is
 * set chin to neck; hair and hats by the eye line, because a fringe or a cap
 * brim has to stop where the eyes start whatever the chin does; a torso (and
 * the arms that came with their own torso) by the neck; legs by the waist of
 * whichever torso is in use, so a longer shirt pushes them down; shoes by the
 * ankle of the legs in use. The whole figure then slides up or down together
 * if that keeps it on the canvas. A part with no landmarks does not move.
 *
 * An accessory given as a single piece follows what it touched in its own
 * portrait: the hand that held it (the hand on the same side in the new
 * figure), the head, the body, the legs, or the ground under the feet.
 *
 * The result has one offset per part, in the order the parts were given.
 */
export function alignTrainerAssembly(
  base: TrainerAnatomyLandmarks | null,
  parts: readonly TrainerAssemblyAlignPart[],
  width: number,
  height: number
): TrainerAssemblyOffset[] {
  const offsets = new Map<Exclude<TrainerAnatomyLayer, 0>, TrainerAssemblyOffset>()
  const still: TrainerAssemblyOffset = { offsetX: 0, offsetY: 0 }
  const marks = (layer: number): TrainerAnatomyLandmarks | null =>
    parts.find((part) => part.layer === layer)?.landmarks ?? null
  // Hung from the base's neck by its own.
  const hang = (own: TrainerAnatomyLandmarks | null): TrainerAssemblyOffset =>
    base && own
      ? { offsetX: base.faceCenter - own.faceCenter, offsetY: base.chin - own.chin }
      : still

  // A face hangs chin to neck, with one correction. "Chin" is where a face's
  // skin ends, and one portrait shows three rows of neck under the jaw where
  // another shows none: hung by that alone, a face with a neck floats above
  // the collar on a stalk. The eyes do not have that problem, so where they
  // say the head belongs lower, it goes lower, by up to four rows, and the
  // neck that then reaches past the base's chin is drawn behind the body.
  const faceOwn = marks(1)
  const face: TrainerAssemblyOffset =
    base && faceOwn
      ? {
          offsetX: base.faceCenter - faceOwn.faceCenter,
          offsetY:
            base.chin -
            faceOwn.chin +
            Math.max(0, Math.min(4, base.eyeLine - faceOwn.eyeLine - (base.chin - faceOwn.chin)))
        }
      : still
  const torso = hang(marks(3))
  const faceMarks = marks(1) ?? base
  const hairMarks = marks(2)
  const torsoMarks = marks(3) ?? base
  const legMarks = marks(6)
  const shoeMarks = marks(7)
  const legs: TrainerAssemblyOffset =
    torsoMarks && legMarks
      ? {
          offsetX: torsoMarks.hipCenter + torso.offsetX - legMarks.hipCenter,
          offsetY: torsoMarks.hipLine + torso.offsetY - legMarks.hipLine
        }
      : still
  offsets.set(1, face)
  offsets.set(
    2,
    base && faceMarks && hairMarks
      ? {
          offsetX: base.faceCenter - hairMarks.faceCenter,
          offsetY: faceMarks.eyeLine + face.offsetY - hairMarks.eyeLine
        }
      : still
  )
  offsets.set(3, torso)
  offsets.set(4, hang(marks(4)))
  offsets.set(5, hang(marks(5)))
  offsets.set(6, legs)
  offsets.set(
    7,
    legMarks && shoeMarks
      ? {
          offsetX: legMarks.hipCenter + legs.offsetX - shoeMarks.hipCenter,
          offsetY: legMarks.shoeLine + legs.offsetY - shoeMarks.shoeLine
        }
      : still
  )
  offsets.set(8, hang(marks(8)))

  // Where the hands of the figure being built are, by side, for held things.
  const handsPart = parts.find((part) => part.layer === 5)
  const handAt = (side: number): { x: number; y: number } | null => {
    if (!handsPart?.landmarks) return null
    const moved = offsets.get(5) ?? still
    const fist = fistOn(
      handsPart.pixels,
      handsPart.ownership,
      handsPart.landmarks,
      side,
      width,
      height
    )
    return fist ? { x: fist.x + moved.offsetX, y: fist.y + moved.offsetY } : null
  }
  const accessory = (part: TrainerAssemblyAlignPart): TrainerAssemblyOffset => {
    const own = part.landmarks
    const piece = part.piece
    if (!piece || !own || !base) return hang(own)
    if (piece.anchor === 'head') {
      return faceMarks
        ? {
            offsetX: base.faceCenter - own.faceCenter,
            offsetY: faceMarks.eyeLine + face.offsetY - own.eyeLine
          }
        : hang(own)
    }
    if (piece.anchor === 'hand') {
      const side = Math.sign(piece.holdX - own.faceCenter)
      // Held by the same side's hand if the new figure has one there,
      // otherwise by whichever hand it has.
      const hand = handAt(side) ?? handAt(-side) ?? handAt(0)
      return hand
        ? { offsetX: Math.round(hand.x - piece.holdX), offsetY: Math.round(hand.y - piece.holdY) }
        : hang(own)
    }
    if (piece.anchor === 'legs' && torsoMarks) {
      return {
        offsetX: torsoMarks.hipCenter + torso.offsetX - own.hipCenter,
        offsetY: torsoMarks.hipLine + torso.offsetY - own.hipLine
      }
    }
    if (piece.anchor === 'ground' && legMarks) {
      return {
        offsetX: base.faceCenter - own.faceCenter,
        offsetY: legMarks.footRow + legs.offsetY - own.footRow
      }
    }
    return hang(own)
  }
  // A net or a rod drawn far from its owner would land off the canvas on a
  // figure that stands somewhere else. It is kept whole inside the frame
  // instead: a piece in the wrong place can be nudged, a clipped one cannot.
  const kept = (
    part: TrainerAssemblyAlignPart,
    offset: TrainerAssemblyOffset
  ): TrainerAssemblyOffset =>
    part.piece
      ? {
          offsetX: Math.max(
            -part.piece.left,
            Math.min(width - 1 - part.piece.right, offset.offsetX)
          ),
          offsetY: Math.max(
            -part.piece.top,
            Math.min(height - 1 - part.piece.bottom, offset.offsetY)
          )
        }
      : offset
  const placed = parts.map((part): TrainerAssemblyOffset =>
    part.layer === 8
      ? kept(part, accessory(part))
      : part.layer === 1 && base
        ? { ...face, behindBelow: base.chin - face.offsetY }
        : (offsets.get(part.layer) ?? still)
  )

  // The feet stand where the base's stood. Shorter legs would otherwise
  // leave the figure hanging in the air above its own ground line, and a
  // longer body would sink through it.
  const standsOn = shoeMarks ?? legMarks
  const footNow = standsOn && standsOn.footRow + (offsets.get(shoeMarks ? 7 : 6) ?? still).offsetY
  const settle = base && footNow !== null ? base.footRow - footNow : 0
  if (settle !== 0) {
    placed.forEach((offset, index) => {
      placed[index] = { ...offset, offsetY: offset.offsetY + settle }
    })
  }

  let top = height
  let bottom = -1
  parts.forEach((part, index) => {
    const offset = placed[index]!
    for (let source = 0; source < width * height; source += 1) {
      if ((part.ownership[source] ?? 0) !== part.layer || (part.pixels[source] ?? 0) === 0) continue
      const y = Math.floor(source / width) + offset.offsetY
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  })
  const slide =
    bottom >= height
      ? -Math.min(bottom - (height - 1), Math.max(0, top))
      : top < 0
        ? Math.min(-top, Math.max(0, height - 1 - bottom))
        : 0
  return slide === 0
    ? placed
    : placed.map((offset) => ({ ...offset, offsetY: offset.offsetY + slide }))
}

export function parseStoredTrainerAnatomy(value: string | null, length: number): Uint8Array | null {
  if (!value) return null
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed) || parsed.length !== length) return null
    if (
      parsed.some(
        (owner) => !Number.isInteger(owner) || owner < 0 || owner >= TRAINER_ANATOMY_LAYERS.length
      )
    ) {
      return null
    }
    return Uint8Array.from(parsed as number[])
  } catch {
    return null
  }
}

export function serializeStoredTrainerAnatomy(
  ownership: ArrayLike<number>,
  authored: boolean
): string {
  return JSON.stringify({ version: 3, authored, ownership: [...Array.from(ownership)] })
}

function parseTrainerAnatomyRecord(
  value: string | null,
  length: number
): ResolvedTrainerAnatomy | null {
  if (!value) return null
  try {
    const parsed: unknown = JSON.parse(value)
    if (Array.isArray(parsed)) {
      const ownership = parseStoredTrainerAnatomy(value, length)
      return ownership ? { ownership, authored: true } : null
    }
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as { authored?: unknown; ownership?: unknown }
    const ownership = parseStoredTrainerAnatomy(JSON.stringify(record.ownership), length)
    return ownership ? { ownership, authored: record.authored === true } : null
  } catch {
    return null
  }
}

function masksEqual(left: ArrayLike<number>, right: ArrayLike<number>): boolean {
  if (left.length !== right.length) return false
  for (let offset = 0; offset < left.length; offset += 1) {
    if (left[offset] !== right[offset]) return false
  }
  return true
}

/**
 * Loads v3 metadata and safely migrates v2. An untouched old automatic seed
 * is regenerated with the improved geometry; any hand-edited v2 mask is kept.
 */
export function resolveStoredTrainerAnatomy(
  currentValue: string | null,
  legacyValue: string | null,
  pixels: readonly number[],
  palette: readonly number[],
  width: number,
  height: number
): ResolvedTrainerAnatomy {
  const current = parseTrainerAnatomyRecord(currentValue, pixels.length)
  if (current?.authored) return current
  if (current) {
    return { ownership: seedTrainerAnatomy(pixels, palette, width, height), authored: false }
  }
  const legacy = parseTrainerAnatomyRecord(legacyValue, pixels.length)
  if (legacy) {
    const oldSeed = seedTrainerAnatomyV2(pixels, palette, width, height)
    if (!masksEqual(legacy.ownership, oldSeed)) return { ...legacy, authored: true }
  }
  return { ownership: seedTrainerAnatomy(pixels, palette, width, height), authored: false }
}
