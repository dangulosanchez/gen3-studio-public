/**
 * Resizing a map from any edge: the arithmetic both backends and the dialog
 * share, so the picture a person approves and the writes each backend makes
 * cannot disagree about where anything lands.
 *
 * Pure — no ROM, no project, no files. The ROM resize (`map-layout-resize.ts`)
 * and the project one (`expansion-edits.ts`) each turn these answers into their
 * own writes.
 */

/** The corner or edge that stays put — the same nine words as the request contract. */
export type ResizeAnchor =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'center'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right'

export interface ResizeShift {
  /** How far everything on the map moves right; negative is left. */
  readonly dx: number
  /** How far everything moves down; negative is up. */
  readonly dy: number
}

export const NO_SHIFT: ResizeShift = { dx: 0, dy: 0 }

export interface ResizeSize {
  readonly width: number
  readonly height: number
}

/**
 * Where the old top-left corner lands, for an anchor.
 *
 * Growing a map three columns from its centre cannot split evenly; the odd one
 * goes to the right (and an odd row to the bottom), and cropping takes the odd
 * one from the same side. `Math.trunc` gives both: 3 → 1 on the left, 2 on the
 * right; −3 → 1 off the left, 2 off the right. The `+ 0` turns the `-0` that
 * `trunc(-0.5)` returns into a zero nothing will print as "-0".
 */
export function anchorShift(
  anchor: ResizeAnchor | undefined,
  from: ResizeSize,
  to: ResizeSize
): ResizeShift {
  const chosen = anchor ?? 'top-left'
  const along = (side: 'start' | 'middle' | 'end', delta: number): number =>
    side === 'start' ? 0 : side === 'end' ? delta : Math.trunc(delta / 2) + 0
  const horizontal = chosen.endsWith('left') ? 'start' : chosen.endsWith('right') ? 'end' : 'middle'
  const vertical = chosen.startsWith('top')
    ? 'start'
    : chosen.startsWith('bottom')
      ? 'end'
      : 'middle'
  return {
    dx: along(horizontal, to.width - from.width),
    dy: along(vertical, to.height - from.height)
  }
}

/** Something that stands somewhere on the map, named the way a refusal names it. */
export interface PlacedOnMap {
  readonly name: string
  readonly x: number
  readonly y: number
}

export type MapEdge = 'North' | 'South' | 'West' | 'East'

/**
 * A neighbour joined along one edge.
 *
 * `offset` is where the neighbour starts along that edge, measured from this
 * map's top-left — so it is a coordinate like any other, on one axis: x for
 * north and south, y for west and east. That is why adding rows on top moves
 * the west and east offsets and leaves north and south alone.
 */
export interface EdgeSeam {
  readonly name: string
  readonly edge: MapEdge
  readonly offset: number
  /** The neighbour's own width (north/south) or height (west/east). */
  readonly neighbourLength: number
}

/** How far a connection's offset moves when the map's content moves. */
export function seamShift(edge: MapEdge, shift: ResizeShift): number {
  return edge === 'West' || edge === 'East' ? shift.dy : shift.dx
}

/**
 * Everything the resize would push off the map, by name.
 *
 * Only what is on the map now can be pushed off it. A hack with an event
 * already outside the grid (Route 18 in the user's hack has three) moves it
 * with the rest and is not refused for a state it was already in. A seam is
 * off when the neighbour no longer shares a single tile of edge with the map:
 * the connection would still be stored and would lead nowhere.
 */
export function resizeBlockers(
  from: ResizeSize,
  to: ResizeSize,
  shift: ResizeShift,
  placed: readonly PlacedOnMap[],
  seams: readonly EdgeSeam[]
): string[] {
  const inside = (size: ResizeSize, x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < size.width && y < size.height
  const touches = (size: ResizeSize, seam: EdgeSeam, offset: number): boolean => {
    const length = seam.edge === 'West' || seam.edge === 'East' ? size.height : size.width
    return offset < length && offset + seam.neighbourLength > 0
  }

  const blockers: string[] = []
  for (const thing of placed) {
    if (inside(from, thing.x, thing.y) && !inside(to, thing.x + shift.dx, thing.y + shift.dy)) {
      blockers.push(`${thing.name} at ${thing.x}, ${thing.y}`)
    }
  }
  for (const seam of seams) {
    if (
      touches(from, seam, seam.offset) &&
      !touches(to, seam, seam.offset + seamShift(seam.edge, shift))
    ) {
      blockers.push(`the ${seam.edge.toLowerCase()} connection to ${seam.name}`)
    }
  }
  return blockers
}

/** The refusal a crop gets, in one sentence a person can act on. */
export function describeBlockers(blockers: readonly string[]): string {
  const one = blockers.length === 1
  return (
    `This resize would leave ${one ? 'one thing' : `${blockers.length} things`} off the map: ` +
    `${blockers.join('; ')}. Move ${one ? 'it' : 'them'} first, or keep a different edge fixed.`
  )
}
