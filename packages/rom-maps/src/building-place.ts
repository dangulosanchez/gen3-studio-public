import { makeAutotiler, planMaterialPaint, type AutotileBlock } from './autotile'
import { decodeMapCell, encodeMapCell } from './map-grid'
import { planPaintPermissions, type PermissionEvidence } from './paint-permissions'
import { findPathKits, planPathPaint, type PathBlock } from './path-kit'
import type { PairCounts } from './reshape'

/**
 * Putting a building down: the cells it needs, planned in one go.
 *
 * Stamping a building used to be a rectangle of blocks and four more tools: the
 * trees under it hand-cleared, a path drawn to the door, a warp added on it.
 * This plans the cells — clear, stamp, path — and says where the door is; the
 * warp and the interior are the caller's (`src/main/rom/map-buildings.ts`),
 * because they are writes of another kind on each backend.
 *
 * Every cell it changes is in the footprint, the one-cell margin round it, the
 * path to the door, or a tree the margin's edge cut (`trees`), and nothing
 * else: the map is the author's and the margin is what they asked to clear,
 * but half a tree left standing is a defect they did not ask for either.
 */

/** One tileset half, as tile sense reads it. A `SenseTile` list fits. */
export interface PlacementSense {
  readonly materials: readonly unknown[]
  readonly tiles: readonly (AutotileBlock & PathBlock & PermissionEvidence)[]
  readonly pairs: {
    readonly right: readonly (readonly [number, number, number])[]
    readonly down: readonly (readonly [number, number, number])[]
  }
}

export interface PlacementTemplate {
  readonly width: number
  readonly height: number
  /** Raw words, -1 where the box holds no part of the building. */
  readonly cells: readonly number[]
  readonly door: { readonly x: number; readonly y: number }
}

export interface PlacementRequest {
  readonly width: number
  readonly height: number
  readonly cells: Uint16Array
  readonly template: PlacementTemplate
  /** Where the template's top-left lands. */
  readonly x: number
  readonly y: number
  /** Every square an event stands on. A building is never put over one. */
  readonly occupied: readonly { readonly x: number; readonly y: number; readonly what: string }[]
  readonly sense: {
    readonly primary: PlacementSense | null
    readonly secondary: PlacementSense | null
  }
  /** How far to look for walkable ground to join the door to. */
  readonly reach?: number
}

export interface PlacementPlan {
  /** The cells that change, with what each will hold. */
  readonly edits: readonly {
    readonly index: number
    readonly metatileId: number
    readonly collision: number
    readonly elevation: number
  }[]
  /** The door, on the map. */
  readonly door: { readonly x: number; readonly y: number }
  /** The square the player stands on to go in. */
  readonly front: { readonly x: number; readonly y: number }
  readonly footprint: readonly number[]
  readonly margin: readonly number[]
  /** The squares the path was laid over (before a kit widens it). */
  readonly route: readonly number[]
  /**
   * Squares beyond the footprint, margin and path that hold part of a tree
   * the clearing cut: re-picked as the piece that fits, or cleared with it.
   */
  readonly trees: readonly number[]
  /**
   * How the door was joined to the map: with a path kit's pieces, by
   * clearing a way to walkable ground, or not at all beyond its front square
   * (nothing walkable within reach).
   */
  readonly joined: 'path' | 'cleared' | 'front-only'
  /** The cell the route ends beside: the walkable square it reached. */
  readonly reached: { readonly x: number; readonly y: number } | null
}

export type PlacementOutcome = { readonly plan: PlacementPlan } | { readonly refusal: string }

const DEFAULT_REACH = 16

export function planBuildingPlacement(request: PlacementRequest): PlacementOutcome {
  const { width, height, cells, template, x: left, y: top } = request
  const at = (x: number, y: number): number | null =>
    x < 0 || y < 0 || x >= width || y >= height ? null : y * width + x

  // --- The footprint, and the refusals that are about where it is.
  const footprint: number[] = []
  const stamp = new Map<number, number>()
  for (let dy = 0; dy < template.height; dy += 1)
    for (let dx = 0; dx < template.width; dx += 1) {
      const raw = template.cells[dy * template.width + dx]
      if (raw === undefined || raw < 0) continue
      const i = at(left + dx, top + dy)
      if (i === null) {
        return {
          refusal:
            `The building does not fit there: (${left + dx}, ${top + dy}) is off this ` +
            `${width}×${height} map.`
        }
      }
      footprint.push(i)
      stamp.set(i, raw)
    }
  const inside = new Set(footprint)
  for (const event of request.occupied) {
    const i = at(event.x, event.y)
    if (i !== null && inside.has(i)) {
      return {
        refusal: `The building would cover ${event.what} at (${event.x}, ${event.y}). Move it, or the building.`
      }
    }
  }
  const door = { x: left + template.door.x, y: top + template.door.y }
  const frontIndex = at(door.x, door.y + 1)
  if (frontIndex === null) {
    return { refusal: 'The door would open off the bottom of the map; there is nowhere to stand.' }
  }
  const front = { x: door.x, y: door.y + 1 }

  const margin: number[] = []
  const inMargin = new Set<number>()
  for (const i of footprint) {
    const x = i % width
    const y = Math.floor(i / width)
    for (let dy = -1; dy <= 1; dy += 1)
      for (let dx = -1; dx <= 1; dx += 1) {
        const j = at(x + dx, y + dy)
        if (j === null || inside.has(j) || inMargin.has(j)) continue
        inMargin.add(j)
        margin.push(j)
      }
  }

  // --- What the tile sense knows, both halves as one lookup.
  const sides = [request.sense.primary, request.sense.secondary].filter(
    (side): side is PlacementSense => side !== null
  )
  const tileOf = new Map<number, PlacementSense['tiles'][number]>()
  const sideOf = new Map<number, PlacementSense>()
  for (const side of sides)
    for (const tile of side.tiles) {
      tileOf.set(tile.id, tile)
      sideOf.set(tile.id, side)
    }
  const working = cells.slice()
  const blockAt = (i: number): number => working[i] & 0x3ff
  const isGround = (raw: number): boolean => {
    const cell = decodeMapCell(raw)
    const tile = tileOf.get(cell.metatileId)
    return cell.collision === 0 && cell.elevation !== 1 && !tile?.surf && !tile?.tag && !tile?.tree
  }
  const isObstacle = (i: number): boolean => {
    const cell = decodeMapCell(working[i])
    return cell.collision !== 0 || Boolean(tileOf.get(cell.metatileId)?.tree)
  }

  // --- The ground: the material most of the walkable land around it is.
  const encounters = (block: number): boolean => {
    const material = sideOf.get(block)?.materials[tileOf.get(block)?.material ?? -1]
    const name = (material as { name?: unknown } | undefined)?.name
    return typeof name === 'string' && /tall grass|long grass/i.test(name)
  }
  const ground = groundAround(working, width, height, footprint, tileOf, encounters)
  if (!ground) {
    return {
      refusal: 'There is no walkable ground near enough to tell what the building should stand on.'
    }
  }
  const groundSide = sideOf.get(ground.block)
  const tiler = groundSide ? makeAutotiler(groundSide) : null
  const groundMaterial = tileOf.get(ground.block)?.material ?? -1
  const planned = new Map<number, { metatileId: number; collision: number; elevation: number }>()
  const lay = (i: number, metatileId: number, collision: number, elevation: number): void => {
    planned.set(i, { metatileId, collision, elevation })
    working[i] = encodeMapCell({ metatileId, collision, elevation })
  }

  /** Paints ground over `squares`, keeping only edits to `allowed`. */
  const clear = (squares: readonly number[], allowed: ReadonlySet<number>): void => {
    if (!squares.length) return
    const edits =
      tiler && groundMaterial >= 0
        ? planMaterialPaint({
            width,
            height,
            cells: working,
            painted: squares,
            material: groundMaterial,
            tiler
          })
        : []
    const done = new Set<number>()
    for (const edit of edits) {
      if (!allowed.has(edit.index)) continue
      lay(edit.index, edit.metatileId, edit.collision, edit.elevation)
      done.add(edit.index)
    }
    // A square the brush had no block for still gets the plain ground.
    const plain = decodeMapCell(ground.raw)
    for (const i of squares)
      if (!done.has(i) && allowed.has(i)) lay(i, plain.metatileId, 0, plain.elevation)
  }

  // Under the building too, so the margin's ground is picked as if it ran on
  // under the walls — a building stands on its ground, it is not cut out of it.
  const clearable = new Set([...footprint, ...margin])
  clear([...footprint, ...margin.filter(isObstacle)], clearable)

  // --- The building.
  for (const [i, raw] of stamp) {
    const cell = decodeMapCell(raw)
    lay(i, cell.metatileId, cell.collision, cell.elevation)
  }

  // --- The way in: from the front square to the nearest walkable ground
  // outside the cleared area, through anything but the building.
  const reach = request.reach ?? DEFAULT_REACH
  const found = routeToGround(frontIndex, width, height, reach, (i) => {
    if (inside.has(i)) return 'wall'
    if (clearable.has(i)) return 'open'
    return isGround(working[i]) ? 'goal' : 'open'
  })
  let joined: PlacementPlan['joined'] = 'front-only'
  let route: number[] = []
  let reached: PlacementPlan['reached'] = null
  if (found) {
    route = found.route
    reached = { x: found.goal % width, y: Math.floor(found.goal / width) }
    const kit = kitOf(blockAt(found.goal), sideOf.get(blockAt(found.goal)) ?? null)
    if (kit) {
      joined = 'path'
      const edits = planPathPaint({
        width,
        height,
        cells: working,
        painted: route,
        kit,
        blockOf: (id) => tileOf.get(id)
      })
      for (const edit of edits)
        if (!inside.has(edit.index))
          lay(edit.index, edit.metatileId, edit.collision, edit.elevation)
    } else {
      joined = 'cleared'
      const blocked = route.filter((i) => !clearable.has(i) && isObstacle(i))
      clear(blocked, new Set(blocked))
    }
  }
  if (isObstacle(frontIndex)) clear([frontIndex], new Set([frontIndex]))

  // --- Whole trees. Clearing the margin cuts the trees that straddle its
  // edge, and a big tree is two squares wide and two tall. A tree square
  // beside a changed one is cut when Game Freak's maps never join its block
  // to what is now across: it is re-picked as the piece that does fit (the
  // forest's own edge, a tip with no crown above it), or cleared too. Cleared
  // squares can cut the next, so this runs until nothing is cut.
  const owned = new Set([...clearable, ...route, frontIndex])
  const trees: number[] = []
  const tilers = new Map<PlacementSense, ReturnType<typeof makeAutotiler>>()
  const tilerOf = (side: PlacementSense): ReturnType<typeof makeAutotiler> => {
    const held = tilers.get(side) ?? makeAutotiler(side)
    tilers.set(side, held)
    return held
  }
  const joins = new Map<PlacementSense, PairCounts>()
  const joinsOf = (side: PlacementSense): PairCounts => {
    const held = joins.get(side) ?? pairCountsOf(side)
    joins.set(side, held)
    return held
  }
  const SIDE_STEPS = [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0]
  ] as const
  // Whether `block` at `i` has ever sat with what is across side k (N S W E).
  // Blocks of the other tileset half are not in this half's joins: unknown,
  // so not held against it.
  const fits = (i: number, block: number, k: number): boolean => {
    const j = at((i % width) + SIDE_STEPS[k][0], Math.floor(i / width) + SIDE_STEPS[k][1])
    if (j === null) return true
    const side = sideOf.get(block)
    const other = blockAt(j)
    if (!side || sideOf.get(other) !== side) return true
    const { right, down } = joinsOf(side)
    if (k === 0) return (down.get(other)?.get(block) ?? 0) > 0
    if (k === 1) return (down.get(block)?.get(other) ?? 0) > 0
    if (k === 2) return (right.get(other)?.get(block) ?? 0) > 0
    return (right.get(block)?.get(other) ?? 0) > 0
  }
  const routed = new Set(route)
  // The walkable block of a tree's material Game Freak most often puts above
  // `block`: the tip of its crown over the ground.
  const tipFor = (block: number, side: PlacementSense): PlacementSense['tiles'][number] | null => {
    const material = tileOf.get(block)?.material
    let best: PlacementSense['tiles'][number] | null = null
    let most = 0
    for (const t of side.tiles) {
      if (t.material !== material || t.collision !== 0 || t.tag) continue
      const n = joinsOf(side).down.get(t.id)?.get(block) ?? 0
      if (n > most) {
        best = t
        most = n
      }
    }
    return best
  }
  for (let pass = 0; pass < 32; pass += 1) {
    const cut = new Set<number>()
    for (const i of planned.keys())
      for (let k = 0; k < 4; k += 1) {
        const j = at((i % width) + SIDE_STEPS[k][0], Math.floor(i / width) + SIDE_STEPS[k][1])
        if (j === null || owned.has(j) || inside.has(j)) continue
        const block = blockAt(j)
        const side = sideOf.get(block)
        const material = tileOf.get(block)?.material ?? -1
        if (!side || !tilerOf(side).twoWide(material)) continue
        // Across from j, i is on the opposite side.
        if (fits(j, block, k ^ 1)) continue
        // A crown whose tip stood in the cleared margin keeps it: the tip is
        // walked over (462 over grass), so the margin may hold it. Clearing
        // the crown instead took its trunk, then the tip under that, and so
        // on down a forest's whole column.
        if (k === 1 && inMargin.has(i) && !routed.has(i) && i !== frontIndex) {
          const tip = tipFor(block, side)
          if (tip) {
            lay(i, tip.id, tip.collision, tip.elevation)
            continue
          }
        }
        cut.add(j)
      }
    if (!cut.size) break
    const fell: number[] = []
    for (const j of cut) {
      owned.add(j)
      trees.push(j)
      const block = blockAt(j)
      const side = sideOf.get(block)!
      const tiler = tilerOf(side)
      const material = tileOf.get(block)!.material
      const x = j % width
      const y = Math.floor(j / width)
      const around = [
        [0, -1],
        [0, 1],
        [-1, 0],
        [1, 0],
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1]
      ].map(([dx, dy]) => {
        const n = at(x + dx, y + dy)
        return n === null ? null : tiler.materialOf(blockAt(n))
      })
      const across = SIDE_STEPS.map(([dx, dy]) => {
        const n = at(x + dx, y + dy)
        return n === null ? null : blockAt(n)
      })
      const piece = tiler.pick(material, around, across, tiler.half(block) ?? undefined)
      // Judged only against what changed round it; a neighbour being mended
      // in the same pass is judged again on the next.
      const judged = [0, 1, 2, 3].filter((k) => {
        const n = at(x + SIDE_STEPS[k][0], y + SIDE_STEPS[k][1])
        return n !== null && planned.has(n) && !cut.has(n)
      })
      if (piece && judged.every((k) => fits(j, piece.id, k))) {
        const was = decodeMapCell(working[j])
        lay(j, piece.id, was.collision, was.elevation)
      } else fell.push(j)
    }
    clear(fell, new Set(fell))
  }

  // --- Permissions: what each laid ground or path block walks like, levelled
  // from its walkable neighbours, by the same rule painting uses.
  const groundEdits = [...planned].filter(([i]) => !inside.has(i))
  const permissions = planPaintPermissions({
    width,
    height,
    cells,
    painted: groundEdits.map(([index, edit]) => ({ index, metatileId: edit.metatileId })),
    evidenceOf: (id) => tileOf.get(id)
  })
  for (const p of permissions) {
    const edit = planned.get(p.index)!
    lay(p.index, edit.metatileId, p.collision, p.elevation)
  }
  // The building's walkable squares — its door, a step — stand at the level
  // of the square in front of the door, or the player could not walk in.
  const level = decodeMapCell(working[frontIndex]).elevation
  for (const i of footprint) {
    const cell = decodeMapCell(working[i])
    if (cell.collision === 0) lay(i, cell.metatileId, 0, level)
  }

  const edits = [...planned]
    .filter(([i]) => working[i] !== cells[i])
    .map(([index]) => {
      const cell = decodeMapCell(working[index])
      return {
        index,
        metatileId: cell.metatileId,
        collision: cell.collision,
        elevation: cell.elevation
      }
    })
    .sort((a, b) => a.index - b.index)

  return { plan: { edits, door, front, footprint, margin, route, trees, joined, reached } }
}

/**
 * The commonest walkable ground block within a few squares of the building,
 * or the map's own when everything near is forest.
 *
 * Grass a wild Pokémon jumps out of is the last choice, not the first: the
 * first forest tried (Route 104's north) borders tall grass, and a house
 * cleared into an encounter patch is not what anyone clearing trees meant.
 * Tile sense names that material in both its readings — "Tall grass" in the
 * verified table, "… · mostly tall grass" when learned.
 */
function groundAround(
  cells: Uint16Array,
  width: number,
  height: number,
  footprint: readonly number[],
  tileOf: ReadonlyMap<number, PathBlock>,
  encounters: (block: number) => boolean
): { block: number; raw: number } | null {
  const xs = footprint.map((i) => i % width)
  const ys = footprint.map((i) => Math.floor(i / width))
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const tally = (pad: number | null, grass: boolean): { block: number; raw: number } | null => {
    const counts = new Map<number, { n: number; raw: number }>()
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1) {
        if (pad !== null && (x < x0 - pad || x > x1 + pad || y < y0 - pad || y > y1 + pad)) continue
        const raw = cells[y * width + x]
        const cell = decodeMapCell(raw)
        const tile = tileOf.get(cell.metatileId)
        if (!tile || cell.collision !== 0 || cell.elevation === 1) continue
        if (tile.surf || tile.tag || tile.tree) continue
        if (!grass && encounters(cell.metatileId)) continue
        const held = counts.get(cell.metatileId)
        counts.set(cell.metatileId, { n: (held?.n ?? 0) + 1, raw: held?.raw ?? raw })
      }
    const best = [...counts].sort((a, b) => b[1].n - a[1].n)[0]
    return best ? { block: best[0], raw: best[1].raw } : null
  }
  return tally(4, false) ?? tally(null, false) ?? tally(4, true) ?? tally(null, true)
}

/**
 * Breadth-first from the front square to the first `goal` square, never
 * through a `wall`. The route is the squares walked, the front included and
 * the goal not.
 */
function routeToGround(
  start: number,
  width: number,
  height: number,
  reach: number,
  kind: (i: number) => 'wall' | 'open' | 'goal'
): { route: number[]; goal: number } | null {
  const from = new Map<number, number>([[start, -1]])
  let frontier = [start]
  for (let step = 0; step <= reach && frontier.length; step += 1) {
    const next: number[] = []
    for (const i of frontier) {
      const x = i % width
      const y = Math.floor(i / width)
      // Down first, so a door in open country gets a path straight down from it.
      for (const [nx, ny] of [
        [x, y + 1],
        [x - 1, y],
        [x + 1, y],
        [x, y - 1]
      ]) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        const j = ny * width + nx
        if (from.has(j)) continue
        const what = kind(j)
        if (what === 'wall') continue
        from.set(j, i)
        if (what === 'goal') {
          const route: number[] = []
          for (let k = i; k !== -1; k = from.get(k)!) route.unshift(k)
          return { route, goal: j }
        }
        next.push(j)
      }
    }
    frontier = next
  }
  return null
}

/** The path kit a block is a piece of, if it is a path's. */
function kitOf(
  block: number,
  side: PlacementSense | null
): ReturnType<typeof findPathKits>[number]['pieces'] | null {
  if (!side) return null
  const kit = findPathKits(side.tiles, pairCountsOf(side)).find(
    (candidate) => candidate.kind === 'path' && Object.values(candidate.pieces).includes(block)
  )
  return kit?.pieces ?? null
}

/** A tileset half's block-to-block joins, as maps. */
function pairCountsOf(side: PlacementSense): PairCounts {
  const pairs: PairCounts = { right: new Map(), down: new Map() }
  for (const [key, list] of [
    ['right', side.pairs.right],
    ['down', side.pairs.down]
  ] as const) {
    const into = pairs[key] as Map<number, Map<number, number>>
    for (const [a, b, c] of list) {
      const row = into.get(a) ?? new Map<number, number>()
      row.set(b, c)
      into.set(a, row)
    }
  }
  return pairs
}
