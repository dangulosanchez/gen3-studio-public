/**
 * A picture somebody drew elsewhere, read back as the nine poses a walking
 * person is made of.
 *
 * The browser hands a PNG over as RGBA, so the indices its author chose are
 * gone by the time it arrives; what survives is colour. That is enough,
 * because a Gen III sheet never has two pixels of one colour meaning different
 * things — and it decides the one question that matters for a new character:
 * whether the picture fits the palette it already has. If every colour is one
 * the draft palette holds, the art keeps that palette and can go on sharing it
 * with the sprites that name it. If not, the picture brings its own sixteen
 * colours, and the caller has to give it a palette of its own.
 *
 * Two layouts are read, because two are in circulation: the 144×32 strip the
 * decomp keeps in `graphics/object_events/pics/people/`, and the 48×96 grid this
 * studio's own Export PNG writes.
 */

export const POSE_COUNT = 9
export const POSE_WIDTH = 16
export const POSE_HEIGHT = 32

export interface SheetImage {
  readonly width: number
  readonly height: number
  /** RGBA, row-major, as `ImageData.data` holds it. */
  readonly rgba: ArrayLike<number>
}

export type SheetImportResult =
  | {
      readonly ok: true
      readonly frames: number[][]
      readonly palette: number[]
      /** True when the picture needed colours the draft palette does not have. */
      readonly recoloured: boolean
      readonly layout: 'strip' | 'grid'
    }
  | { readonly ok: false; readonly reason: string }

export function importOverworldSheet(
  image: SheetImage,
  currentPalette: readonly number[]
): SheetImportResult {
  const layout =
    image.width === POSE_WIDTH * POSE_COUNT && image.height === POSE_HEIGHT
      ? 'strip'
      : image.width === POSE_WIDTH * 3 && image.height === POSE_HEIGHT * 3
        ? 'grid'
        : null
  if (!layout) {
    return {
      ok: false,
      reason:
        `This picture is ${image.width}×${image.height}. A walking person is nine 16×32 poses: ` +
        `a 144×32 strip (the decomp's own sheets) or a 48×96 grid (Export PNG).`
    }
  }

  // Index 0 is the see-through colour. A sheet marks it either with alpha or,
  // as every sheet gbagfx reads does, with one solid background colour — which
  // is the top-left pixel, because no pose reaches its frame's corner.
  const at = (x: number, y: number): number => (y * image.width + x) * 4
  const corner = at(0, 0)
  const background = (image.rgba[corner + 3] ?? 0) >= 128 ? bgr555(image.rgba, corner) : null
  const transparent = (offset: number): boolean =>
    (image.rgba[offset + 3] ?? 0) < 128 ||
    (background !== null && bgr555(image.rgba, offset) === background)

  // Colours in the order a reader meets them: pose by pose, top to bottom.
  const origin = (pose: number): [number, number] =>
    layout === 'strip'
      ? [pose * POSE_WIDTH, 0]
      : [(pose % 3) * POSE_WIDTH, Math.floor(pose / 3) * POSE_HEIGHT]
  const seen: number[] = []
  const colours: number[][] = []
  for (let pose = 0; pose < POSE_COUNT; pose += 1) {
    const [ox, oy] = origin(pose)
    const frame: number[] = []
    for (let y = 0; y < POSE_HEIGHT; y += 1) {
      for (let x = 0; x < POSE_WIDTH; x += 1) {
        const offset = at(ox + x, oy + y)
        if (transparent(offset)) {
          frame.push(-1)
          continue
        }
        const colour = bgr555(image.rgba, offset)
        if (!seen.includes(colour)) seen.push(colour)
        frame.push(colour)
      }
    }
    colours.push(frame)
  }

  // Index 0 is never a colour a pose can use, even when the palette holds one
  // there that happens to match.
  const usable = currentPalette.slice(1)
  const fits = seen.every((colour) => usable.includes(colour))
  if (!fits && seen.length > 15) {
    return {
      ok: false,
      reason:
        `This picture uses ${seen.length} colours. An overworld sprite has 15 and a ` +
        `see-through one — reduce it to 15 in your paint program and load it again.`
    }
  }

  const palette = fits
    ? [...currentPalette]
    : [
        background ?? currentPalette[0] ?? 0,
        ...seen,
        ...new Array<number>(15 - seen.length).fill(0)
      ]
  const indexOf = (colour: number): number =>
    colour < 0 ? 0 : fits ? usable.indexOf(colour) + 1 : seen.indexOf(colour) + 1

  return {
    ok: true,
    frames: colours.map((frame) => frame.map(indexOf)),
    palette,
    recoloured: !fits,
    layout
  }
}

/** Eight bits a channel down to the five the GBA keeps. */
function bgr555(rgba: ArrayLike<number>, offset: number): number {
  const r = (rgba[offset] ?? 0) >> 3
  const g = (rgba[offset + 1] ?? 0) >> 3
  const b = (rgba[offset + 2] ?? 0) >> 3
  return r | (g << 5) | (b << 10)
}
