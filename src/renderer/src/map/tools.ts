import { decodeMapCell } from '@gen3/rom-maps'
import { cellOfId, idAtCell, stripOf, type SheetLayout } from './sheet-layout'

/** What a click does to the grid. */
export type MapTool = 'brush' | 'line' | 'fill' | 'rectangle' | 'picker' | 'select' | 'tidy'

/**
 * An unapplied change to one cell.
 *
 * Mirrors `MapCellEdit` in the domain: absent means "leave it alone", so paint
 * mode supplies a metatile and permissions mode supplies a collision or an
 * elevation, and neither disturbs the other.
 */
export interface PendingCell {
  readonly metatileId?: number
  readonly collision?: number
  readonly elevation?: number
}

/**
 * What a gesture paints with: a rectangle of cell edits.
 *
 * Everything a tool can write is one of these, which is the point. A single
 * selected metatile is a 1x1 pattern; a block dragged out of the palette is an
 * NxM one; a region lifted off the map is an NxM one carrying whole cells. The
 * three used to be separate paths — a `metatileId`, a `PendingCell`, and a
 * `CellClipboard` with its own paste routine — and every tool had to know which
 * it was holding.
 *
 * Cells are whole rather than metatile-only because copying a stretch of cliff
 * and stamping it elsewhere should bring its collision and elevation along, or
 * the copy looks right and walks wrong. A cell may also be empty, meaning
 * "leave this one alone" — which is how a selection that overhangs the end of a
 * tileset stays rectangular without inventing blocks that do not exist.
 */
export interface PaintPattern {
  readonly width: number
  readonly height: number
  /** Row-major, exactly `width * height` entries. */
  readonly cells: readonly PendingCell[]
  /**
   * Set when the stamp is a building from the catalogue: placing it clears,
   * paths and wires a door instead of painting cells (`previewPlaceBuilding`).
   */
  readonly building?: {
    readonly key: string
    readonly name: string
    readonly makeInterior: boolean
  }
}

/** The 1x1 pattern a single value paints as. */
export function singlePattern(value: PendingCell): PaintPattern {
  return { width: 1, height: 1, cells: [value] }
}

/** True for the degenerate pattern, which several affordances hide themselves for. */
export function isSingle(pattern: PaintPattern): boolean {
  return pattern.width === 1 && pattern.height === 1
}

/** Which part of a cell a tool is acting on. */
/**
 * The packed field a gesture writes.
 *
 * `terrain` is the odd one: it writes collision *and* elevation together,
 * because the two decide one thing between them and setting either alone is
 * half a decision. Water is elevation 1 *and* collision 0; a wall is collision
 * 1 *and* elevation 0. Every other entry owns exactly one field.
 */
export type CellField = 'metatileId' | 'collision' | 'elevation' | 'terrain'

export const MAP_TOOLS: readonly {
  readonly id: MapTool
  readonly glyph: string
  readonly label: string
  /** The unmodified key that arms it, shown in the tooltip. */
  readonly key: string
}[] = [
  { id: 'brush', glyph: '✎', label: 'Brush', key: 'B' },
  { id: 'line', glyph: '╱', label: 'Line', key: 'L' },
  { id: 'fill', glyph: '◆', label: 'Fill', key: 'F' },
  { id: 'rectangle', glyph: '▭', label: 'Rectangle', key: 'R' },
  { id: 'picker', glyph: '⊙', label: 'Eyedropper', key: 'E' },
  { id: 'select', glyph: '⬚', label: 'Select and copy', key: 'S' },
  { id: 'tidy', glyph: '✧', label: 'Tidy — scrub over rough cliffs and coasts', key: 'T' }
]

/** Lifts a rectangle of cells off the map as a pattern. */
export function patternFromRegion(
  cells: Uint16Array,
  width: number,
  height: number,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): PaintPattern | null {
  const left = Math.max(0, Math.min(fromX, toX))
  const right = Math.min(width - 1, Math.max(fromX, toX))
  const top = Math.max(0, Math.min(fromY, toY))
  const bottom = Math.min(height - 1, Math.max(fromY, toY))
  if (right < left || bottom < top) return null

  const patternWidth = right - left + 1
  const patternHeight = bottom - top + 1
  const copied: PendingCell[] = []

  for (let y = 0; y < patternHeight; y += 1) {
    for (let x = 0; x < patternWidth; x += 1) {
      copied.push(cellToPending(cells[(top + y) * width + left + x]))
    }
  }

  return { width: patternWidth, height: patternHeight, cells: copied }
}

/**
 * A rectangle dragged out of a metatile sheet.
 *
 * The sheet is laid out in strips (`sheet-layout.ts`), so a rectangle on screen
 * is a rectangle of cells and *not* a contiguous run of ids — which is why this
 * takes the layout rather than a range. Inside one strip the ids come out
 * exactly as they would at eight columns, which is the point of strips.
 *
 * A rectangle that spans two strips is refused (null): the strips are separate
 * runs of the tileset's rows, so the blocks side by side across the gap are
 * not neighbours in any drawing. The palette holds a drag inside the strip it
 * began in, so this is the backstop rather than the rule a person meets.
 *
 * Cells with no block become empty cells rather than shrinking the pattern. A
 * drag across a ragged last row stays the shape it was drawn as, and painting
 * it leaves those cells untouched instead of writing a block that does not
 * exist.
 */
export function patternFromSheet(
  layout: SheetLayout,
  fromId: number,
  toId: number
): PaintPattern | null {
  const from = cellOfId(layout, fromId)
  const to = cellOfId(layout, toId)
  if (!from || !to) return null
  if (stripOf(layout, from.column) !== stripOf(layout, to.column)) return null

  const left = Math.min(from.column, to.column)
  const right = Math.max(from.column, to.column)
  const top = Math.min(from.row, to.row)
  const bottom = Math.max(from.row, to.row)

  const cells: PendingCell[] = []
  for (let row = top; row <= bottom; row += 1) {
    for (let column = left; column <= right; column += 1) {
      const id = idAtCell(layout, column, row)
      cells.push(id === null ? {} : { metatileId: id })
    }
  }

  return { width: right - left + 1, height: bottom - top + 1, cells }
}

/**
 * Keeps only the field a mode is editing.
 *
 * A region copied off the map carries all three fields, which is right in Paint
 * — the art and how it walks belong together. In Permissions it is wrong:
 * stamping a copied collision shape would silently repaint the ground under it.
 */
export function restrictPattern(pattern: PaintPattern, field: CellField): PaintPattern {
  if (field === 'terrain') {
    // Both fields survive, and the art does not. Stamping a copied shape then
    // carries how the ground walks without repainting what it looks like —
    // the same promise the single-field cases make, over a pair.
    return {
      width: pattern.width,
      height: pattern.height,
      cells: pattern.cells.map((cell) => ({
        ...(cell.collision === undefined ? {} : { collision: cell.collision }),
        ...(cell.elevation === undefined ? {} : { elevation: cell.elevation })
      }))
    }
  }
  return {
    width: pattern.width,
    height: pattern.height,
    cells: pattern.cells.map((cell) =>
      cell[field] === undefined ? {} : ({ [field]: cell[field] } as PendingCell)
    )
  }
}

/**
 * The cells a stamp covers, with the pattern's top-left at `atX`/`atY`.
 *
 * Clipped to the map rather than wrapped: a stamp near the right edge writes
 * the part that fits and drops the rest, which is what a user expects and what
 * keeps every produced index inside the grid.
 */
export function patternFootprint(
  pattern: PaintPattern,
  width: number,
  height: number,
  atX: number,
  atY: number
): number[] {
  return rectangleCells(width, height, atX, atY, atX + pattern.width - 1, atY + pattern.height - 1)
}

/**
 * Lays a pattern over a set of cells, repeating it from an origin.
 *
 * One rule serves every tool, and the tool chooses only where the repeat starts:
 *
 * - **Brush** passes the cell under the cursor and its own footprint, so the
 *   pattern lands exactly once — a stamp is a tiling of one tile.
 * - **Rectangle** passes the corner the drag began from, so a 4x4 drag with a
 *   2x2 pattern tiles it evenly from the corner rather than from wherever the
 *   pointer entered.
 * - **Fill** passes the map origin, so an irregular region tiles coherently and
 *   two fills of neighbouring regions line up. Anchoring a fill to the click
 *   would make the same region paint differently depending on where it was hit.
 */
export function tilePattern(
  pattern: PaintPattern,
  indices: readonly number[],
  mapWidth: number,
  originX: number,
  originY: number
): { index: number; value: PendingCell }[] {
  const placed: { index: number; value: PendingCell }[] = []

  for (const index of indices) {
    const x = index % mapWidth
    const y = Math.floor(index / mapWidth)
    const column = wrap(x - originX, pattern.width)
    const row = wrap(y - originY, pattern.height)
    placed.push({ index, value: pattern.cells[row * pattern.width + column] })
  }

  return placed
}

/** A modulo that stays positive, because cells left of the origin have to wrap. */
function wrap(value: number, span: number): number {
  return ((value % span) + span) % span
}

/** The three fields a copied cell carries, unpacked for an edit. */
export function cellToPending(cell: number): Required<PendingCell> {
  const decoded = decodeMapCell(cell)
  return {
    metatileId: decoded.metatileId,
    collision: decoded.collision,
    elevation: decoded.elevation
  }
}

/**
 * The field's value in a raw cell word.
 *
 * `terrain` has no single value, so the pair is packed into one — elevation is
 * four bits, so collision above it is unambiguous. Fill and select then match
 * on the pair, which is what makes "fill this whole lake" stop at the shore
 * instead of running up the beach: shore and open water share a collision and
 * differ by elevation.
 */
export function fieldOf(raw: number, field: CellField): number {
  const cell = decodeMapCell(raw)
  if (field === 'terrain') return (cell.collision << 4) | cell.elevation
  return cell[field]
}

/**
 * Every cell reachable from a start cell through neighbours that match it.
 *
 * Four-connected, matching on one field: filling by metatile ignores collision
 * and vice versa, which is what makes "fill this whole lake with deep water"
 * work regardless of which water tiles were used.
 *
 * Iterative rather than recursive — a 60x60 map is 3,600 cells and a recursive
 * fill would risk the stack for no benefit.
 */
export function floodFill(
  cells: Uint16Array,
  width: number,
  height: number,
  startX: number,
  startY: number,
  field: CellField
): number[] {
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) return []

  const start = startY * width + startX
  const target = fieldOf(cells[start], field)
  const seen = new Uint8Array(width * height)
  const filled: number[] = []
  const queue = [start]
  seen[start] = 1

  while (queue.length > 0) {
    const index = queue.pop() as number
    if (fieldOf(cells[index], field) !== target) continue

    filled.push(index)
    const x = index % width
    const y = Math.floor(index / width)

    const push = (nextX: number, nextY: number): void => {
      if (nextX < 0 || nextY < 0 || nextX >= width || nextY >= height) return
      const next = nextY * width + nextX
      if (seen[next]) return
      seen[next] = 1
      queue.push(next)
    }

    push(x - 1, y)
    push(x + 1, y)
    push(x, y - 1)
    push(x, y + 1)
  }

  return filled
}

/** Every cell in the rectangle two corners describe, in either drag order. */
export function rectangleCells(
  width: number,
  height: number,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): number[] {
  const left = Math.max(0, Math.min(fromX, toX))
  const right = Math.min(width - 1, Math.max(fromX, toX))
  const top = Math.max(0, Math.min(fromY, toY))
  const bottom = Math.min(height - 1, Math.max(fromY, toY))
  if (right < left || bottom < top) return []

  const cells: number[] = []
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) cells.push(y * width + x)
  }
  return cells
}

/**
 * Every cell on the line between two cells.
 *
 * Bresenham, eight-connected: a diagonal steps corner to corner. The region
 * map paints with this. The map's Line tool and shift-click do not — see
 * `walkLine`, which a player has to be able to walk along.
 */
export function lineCells(
  width: number,
  height: number,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): number[] {
  // Walked from a canonical end, because Bresenham breaks ties by direction:
  // drawn one way it takes one cell of an ambiguous step, drawn the other way it
  // takes the neighbour. Shift-clicking back and forth along the same path would
  // otherwise paint two slightly different lines and leave a fringe between them.
  if (toY < fromY || (toY === fromY && toX < fromX)) {
    ;[fromX, toX] = [toX, fromX]
    ;[fromY, toY] = [toY, fromY]
  }

  const cells: number[] = []
  const stepX = fromX < toX ? 1 : -1
  const stepY = fromY < toY ? 1 : -1
  const spanX = Math.abs(toX - fromX)
  // Negative, which is what lets one error term serve both axes.
  const spanY = -Math.abs(toY - fromY)

  let x = fromX
  let y = fromY
  let error = spanX + spanY

  for (;;) {
    if (x >= 0 && y >= 0 && x < width && y < height) cells.push(y * width + x)
    if (x === toX && y === toY) break

    const doubled = 2 * error
    if (doubled >= spanY) {
      error += spanY
      x += stepX
    }
    if (doubled <= spanX) {
      error += spanX
      y += stepY
    }
  }

  return cells
}

/**
 * Every cell on the line between two cells, four-connected: each cell shares a
 * side with the last, so a diagonal comes out as a staircase.
 *
 * Why not Bresenham's eight-connected corner-to-corner steps: a player walks in
 * four directions only. A path drawn corner to corner cannot be walked along at
 * all, and a path kit or a material brush reads neighbours by side, so its edges
 * would never join. A wall is the other half of the question, and a staircase
 * blocks it with room to spare (an eight-connected wall would also stop a
 * four-way walker, but its art reads as a broken fence). One rule serves both.
 *
 * Each step goes along whichever axis keeps the walk nearer the true line,
 * ties going to y, so a 45° line alternates y then x. Walked from a canonical
 * end, as `lineCells` is, so shift-clicking back over a line paints the same
 * cells. Endpoints are always included; cells off the map are dropped.
 */
export function walkLine(
  width: number,
  height: number,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): number[] {
  return linePoints(fromX, fromY, toX, toY)
    .filter(({ x, y }) => x >= 0 && y >= 0 && x < width && y < height)
    .map(({ x, y }) => y * width + x)
}

/** `walkLine`'s points, unclipped. */
function linePoints(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): { x: number; y: number }[] {
  if (toY < fromY || (toY === fromY && toX < fromX)) {
    ;[fromX, toX] = [toX, fromX]
    ;[fromY, toY] = [toY, fromY]
  }
  const spanX = Math.abs(toX - fromX)
  const spanY = toY - fromY
  const stepX = toX < fromX ? -1 : 1
  const points = [{ x: fromX, y: fromY }]
  for (let ix = 0, iy = 0; ix < spanX || iy < spanY;) {
    // (ix + ½) / spanX < (iy + ½) / spanY, without the division.
    if (iy === spanY || (ix < spanX && (1 + 2 * ix) * spanY < (1 + 2 * iy) * spanX)) ix += 1
    else iy += 1
    points.push({ x: fromX + ix * stepX, y: fromY + iy })
  }
  return points
}

/**
 * A line's far end pulled onto the nearest of horizontal, vertical or 45°, for
 * Shift. Within 22.5° of an axis it snaps to the axis; otherwise to the
 * diagonal, at the longer of the two spans so it covers what the pointer
 * passed — shortened to stay on the map, since a diagonal clamped on one axis
 * only would stop being 45°.
 */
export function constrainLine(
  width: number,
  height: number,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): { x: number; y: number } {
  const dx = toX - fromX
  const dy = toY - fromY
  // tan 22.5° ≈ 0.4142
  if (Math.abs(dy) <= Math.abs(dx) * 0.4142) return { x: toX, y: fromY }
  if (Math.abs(dx) <= Math.abs(dy) * 0.4142) return { x: fromX, y: toY }
  const stepX = dx < 0 ? -1 : 1
  const stepY = dy < 0 ? -1 : 1
  const room = Math.min(
    stepX < 0 ? fromX : width - 1 - fromX,
    stepY < 0 ? fromY : height - 1 - fromY
  )
  const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), Math.max(0, room))
  return { x: fromX + side * stepX, y: fromY + side * stepY }
}

/**
 * The cells a line of stamps covers, to be tiled from `from`.
 *
 * A `w × h` stamp steps along the line by its own size: the line is walked on a
 * grid of stamp-sized cells anchored at the start, and every coarse cell it
 * enters gets one whole stamp. Stamps therefore never overlap — an overlap
 * would cut the previous one — and a diagonal comes out as a staircase of
 * whole stamps, side to side, for the same reason `walkLine` is a staircase.
 * A 1×1 stamp is exactly `walkLine`. Tiling the union from `from` with
 * `tilePattern` puts each stamp down whole, because the grid is anchored there.
 */
export function lineStroke(
  width: number,
  height: number,
  stampWidth: number,
  stampHeight: number,
  from: { x: number; y: number },
  to: { x: number; y: number }
): number[] {
  const covered = new Set<number>()
  const coarse = linePoints(
    0,
    0,
    Math.floor((to.x - from.x) / stampWidth),
    Math.floor((to.y - from.y) / stampHeight)
  )
  for (const step of coarse) {
    const atX = from.x + step.x * stampWidth
    const atY = from.y + step.y * stampHeight
    for (const index of rectangleCells(
      width,
      height,
      atX,
      atY,
      atX + stampWidth - 1,
      atY + stampHeight - 1
    ))
      covered.add(index)
  }
  return [...covered].sort((a, b) => a - b)
}

/**
 * Every cell anywhere on the map whose field matches the one clicked.
 *
 * The global half of fill. `floodFill` answers "this puddle"; this answers "all
 * the water", which is what you want for "replace every one of these grass
 * blocks" and which is otherwise dozens of separate fills.
 *
 * Deliberately not four-connected: reaching cells a flood cannot is the entire
 * point, so the two share a name in the interface and nothing in the code.
 */
export function matchingCells(
  cells: Uint16Array,
  width: number,
  height: number,
  atX: number,
  atY: number,
  field: CellField
): number[] {
  if (atX < 0 || atY < 0 || atX >= width || atY >= height) return []

  const target = fieldOf(cells[atY * width + atX], field)
  const found: number[] = []
  for (let index = 0; index < width * height; index += 1) {
    if (fieldOf(cells[index], field) === target) found.push(index)
  }
  return found
}

/**
 * A drag corner pulled onto the diagonal, for shift-constrained rectangles.
 *
 * The longer axis wins, so the square always covers everything the pointer has
 * passed rather than snapping smaller than the gesture. Clamped to the map,
 * which can make it a rectangle again near an edge — a square that ran off the
 * map would be a square the user cannot see.
 */
export function squareCorner(
  width: number,
  height: number,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): { x: number; y: number } {
  const side = Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY))
  const stepX = toX < fromX ? -1 : 1
  const stepY = toY < fromY ? -1 : 1

  return {
    x: Math.max(0, Math.min(width - 1, fromX + side * stepX)),
    y: Math.max(0, Math.min(height - 1, fromY + side * stepY))
  }
}
