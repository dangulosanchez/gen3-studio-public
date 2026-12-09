/**
 * What a grown map's new squares hold.
 *
 * Resize used to fill new ground with metatile 0, which in Emerald's primary
 * tilesets is void: a map grown by four columns got four columns of black
 * nobody can stand on. Each new square now repeats the cell it grew from —
 * the nearest square of the old map, clamped onto its edge, so a column added
 * on the right repeats the old right-hand column and a new corner repeats the
 * old corner — when that cell walks (collision 0: ground, or surfable water,
 * so a sea carries on as sea). A blocked edge (a tree line, a cliff, a wall)
 * is not stretched outward; those squares take the map's commonest walkable
 * cell instead, which is what New Map makes a blank map of. A map with no
 * walkable cell falls back to its commonest cell.
 *
 * Whole cells, so collision and elevation come with the block.
 */

const COLLISION_MASK = 0x0c00

/**
 * The resized grid: the old one moved by `shift` (where its top-left lands)
 * and clipped, every uncovered square filled as above.
 */
export function growGrid(
  old: Uint16Array,
  oldWidth: number,
  oldHeight: number,
  width: number,
  height: number,
  shift: { readonly dx: number; readonly dy: number } = { dx: 0, dy: 0 }
): Uint16Array {
  const cells = new Uint16Array(width * height)
  const left = Math.max(0, shift.dx)
  const top = Math.max(0, shift.dy)
  const right = Math.min(width, oldWidth + shift.dx)
  const bottom = Math.min(height, oldHeight + shift.dy)
  const fallback = commonestWalkable(old)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const kept = x >= left && x < right && y >= top && y < bottom
      if (kept) {
        cells[y * width + x] = old[(y - shift.dy) * oldWidth + (x - shift.dx)]
        continue
      }
      if (right <= left || bottom <= top) {
        cells[y * width + x] = fallback
        continue
      }
      const fromX = Math.min(Math.max(x, left), right - 1) - shift.dx
      const fromY = Math.min(Math.max(y, top), bottom - 1) - shift.dy
      const edge = old[fromY * oldWidth + fromX]
      cells[y * width + x] = (edge & COLLISION_MASK) === 0 ? edge : fallback
    }
  }
  return cells
}

/** The commonest cell that walks, or the commonest cell when none does. */
export function commonestWalkable(cells: Uint16Array): number {
  const counts = new Map<number, number>()
  for (const raw of cells) counts.set(raw, (counts.get(raw) ?? 0) + 1)
  let best = cells[0] ?? 0
  let bestCount = -1
  let walk = -1
  let walkCount = -1
  for (const [raw, count] of counts) {
    if (count > bestCount) [best, bestCount] = [raw, count]
    if ((raw & COLLISION_MASK) === 0 && count > walkCount) [walk, walkCount] = [raw, count]
  }
  return walk >= 0 ? walk : best
}
