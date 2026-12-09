import { planMaterialPaint, type Autotiler, type MaterialEdit } from './autotile'
import { heightsVocabulary, JOIN_EVIDENCE, type HeightBlock } from './heights'
import { fixShape, type ShapeKnowledge } from './reshape'
import type { SenseGrid } from './tile-sense'

/**
 * Coasts: land against the sea, drawn the way the document's own maps draw it.
 *
 * Emerald draws a cliff twice — once over grass, once over the sea — and a
 * hack's maps carry both. Nothing names which is which; the maps say it. A
 * piece is sea-facing on a side when the document's maps put water across that
 * side, and a coast square takes the piece whose joins the maps vouch for
 * against what is actually round it: water where the sea is, the ground or the
 * next coast piece elsewhere. No block id is assumed.
 *
 * Joins are read with a water-aware token, as the defect check reads them:
 * water is one thing (any surfable block), a cliff piece is itself, a tree or
 * building is "something in the way", anything else is ground. Heights'
 * join check reads water as ground and so never sees a land rim drawn over
 * the sea.
 *
 * The map being edited is left out of its own evidence (`own`): it is the
 * layout being repaired. Including it could teach the solver to repeat the
 * same joins the edit is correcting.
 */

/** N S W E NW NE SW SE */
const N8: readonly (readonly [number, number])[] = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1]
]

/** The side facing back: N↔S, W↔E, NW↔SE, NE↔SW. */
const OPPOSITE = [1, 0, 3, 2, 7, 6, 5, 4]

/**
 * Tokens for what sits across a side; a cliff piece is its own id. Clear of
 * the tile sense's -1, "another tileset's block", which a diagonal is keyed by.
 */
const WATER = -10
const KEEPER = -11
const GROUND = -12
/** A shore square before its first decision. */
const UNDECIDED = -13
/** Stand-in ids for plain ground of a material (see `learnCoast`), down from here. */
const GROUND_IDS = -100000

/** One tileset's tile sense: its blocks and its block-to-block joins. */
export interface CoastSide {
  /** `wall`: a tree's or a cliff's own piece, never walkable (`SenseTile.wall`). */
  readonly tiles: readonly (HeightBlock & { readonly wall?: boolean })[]
  readonly pairs: {
    readonly right: readonly (readonly [number, number, number])[]
    readonly down: readonly (readonly [number, number, number])[]
    /** The diagonals, when the tile sense has them; else they are read by material. */
    readonly downRight?: readonly (readonly [number, number, number])[]
    readonly downLeft?: readonly (readonly [number, number, number])[]
  }
}

export interface Coast {
  /** Surfable water. */
  readonly water: (block: number) => boolean
  /** A cliff piece (Heights' vocabulary: the mountain's blocked, untagged blocks). */
  readonly cliff: (block: number) => boolean
  readonly tile: (block: number) => HeightBlock | undefined
  /** A tree's or a cliff's own piece: never walkable (`SenseTile.wall`). */
  readonly wall: (block: number) => boolean
  /**
   * A stand-in for plain ground of `block`'s material: it joins as all the
   * material's walkable blocks together, since the brush picks which one.
   */
  readonly groundOf: (block: number) => number
  /** The blocked pieces the document puts against water, by how often. */
  readonly pieces: readonly number[]
  /** Every cliff piece the document draws often enough to learn from. */
  readonly cliffs: readonly number[]
  /** A block whose joins are checked: a cliff piece or a sea-facing one. */
  readonly piece: (block: number) => boolean
  /**
   * How unlike the document it is to have water (or not) across side `k` of
   * `a`: minus the log of how often its placements do.
   */
  readonly shore: (a: number, k: number, isWater: boolean) => number
  /** How often the document puts what `b` stands for across side `k` of `a`. */
  readonly seen: (a: number, k: number, b: number) => number
  /** Everything it puts across side `k` of `a`. */
  readonly total: (a: number, k: number) => number
}

/** Joins with water across them fewer than this, and a piece is not sea-facing. */
const SEA_EVIDENCE = 4

/**
 * What the document says about coasts. `sides` are the map's two tilesets'
 * senses; `own` is the edited map as saved, whose joins are taken back out,
 * and its placements with them: how often a block is used and walked, which
 * decide what is a piece. Counted with the map in, a commit to the map could
 * tip a block over a bar and move a mark somewhere it never touched.
 */
export function learnCoast(senses: readonly (CoastSide | null)[], own?: SenseGrid | null): Coast {
  const sides = own ? senses.map((s) => s && { ...s, tiles: leaveOut(s.tiles, own) }) : senses
  const tiles = sides.flatMap((s) => s?.tiles ?? [])
  const byId = new Map(tiles.map((t) => [t.id, t]))
  const sideOf = new Map<number, number>()
  sides.forEach((s, n) => s?.tiles.forEach((t) => sideOf.set(t.id, n)))
  // Each tileset numbers its materials from 0; kept apart, or a town's
  // "Group 1" reads as the primary's mountain.
  const vocab = heightsVocabulary(
    sides.flatMap((s, n) =>
      (s?.tiles ?? []).map((t) => ({ ...t, material: t.material + n * 1000 }))
    ),
    []
  )
  const water = (b: number): boolean => byId.get(b)?.surf === true
  const cliff = (b: number): boolean => vocab.cliff.has(b)
  const token = (b: number): number =>
    water(b) ? WATER : cliff(b) ? b : vocab.keeper(b) ? KEEPER : GROUND
  // Each side's sea materials: mostly surfed.
  const seaMaterials = sides.map((s) => {
    const all = new Map<number, number>()
    const wet = new Map<number, number>()
    for (const t of s?.tiles ?? []) {
      all.set(t.material, (all.get(t.material) ?? 0) + t.uses)
      if (t.surf) wet.set(t.material, (wet.get(t.material) ?? 0) + t.uses)
    }
    return new Set([...wet].filter(([m, w]) => w * 2 > all.get(m)!).map(([m]) => m))
  })

  // Exact joins, by token, from the tile sense's pairs: across N S W E, and
  // the diagonals when it has them (by material when it does not).
  const exact = sides.every((side) => !side || side.pairs.downRight)
  const joins = [0, 1, 2, 3, 4, 5, 6, 7].map(() => new Map<number, Map<number, number>>())
  const add = (k: number, a: number, key: number, n: number): void => {
    const row = joins[k].get(a) ?? new Map<number, number>()
    row.set(key, (row.get(key) ?? 0) + n)
    joins[k].set(a, row)
  }
  // [list, side of the second block from the first]: down is S, right E,
  // down-right SE, down-left SW; the first block from the second is across
  // the opposite side.
  for (const side of sides) {
    const lists: [readonly (readonly [number, number, number])[] | undefined, number][] = [
      [side?.pairs.down, 1],
      [side?.pairs.right, 3],
      [exact ? side?.pairs.downRight : undefined, 7],
      [exact ? side?.pairs.downLeft : undefined, 6]
    ]
    for (const [list, k] of lists)
      for (const [a, b, n] of list ?? []) {
        add(k, a, token(b), n)
        add(OPPOSITE[k], b, token(a), n)
      }
  }
  // A block of the other tileset is -1 in the tile sense's tallies, and the
  // pairs never hold it.
  for (const t of tiles) {
    const sea = seaMaterials[sideOf.get(t.id)!]
    for (let k = 0; k < 8; k += 1)
      for (const [m, n] of t.neighbours?.[k] ?? [])
        if (m === -1) add(k, t.id, -1, n)
        else if (k >= 4 && !exact) add(k, t.id, sea.has(m) ? WATER : m, n)
  }
  // Plain ground of a material, whichever of its blocks the brush will pick:
  // a stand-in id (`groundOf`) whose joins are all its walkable blocks' joins.
  const groundIds = new Map<number, { side: number; material: number }>()
  const groundOf = (b: number): number => {
    const t = byId.get(b)
    const side = sideOf.get(b) ?? 0
    const id = GROUND_IDS - side * 10000 - (t?.material ?? 0)
    groundIds.set(id, { side, material: t?.material ?? 0 })
    return id
  }
  // What a neighbour `b` counts as across side `k` of `a`.
  const keyOf = (a: number, k: number, b: number): number => {
    if (water(b)) return WATER
    const g = groundIds.get(b)
    const t = byId.get(b)
    const sa = groundIds.get(a)?.side ?? sideOf.get(a)
    if (g) return g.side !== sa ? -1 : k < 4 || exact ? GROUND : g.material
    if (!t || sideOf.get(b) !== sa) return -1
    return k < 4 || exact ? token(b) : t.material
  }
  if (own) {
    const { width, height, cells } = own
    for (let i = 0; i < cells.length; i += 1) {
      const a = cells[i] & 0x3ff
      if (!byId.has(a)) continue
      const x = i % width
      const y = Math.floor(i / width)
      N8.forEach(([dx, dy], k) => {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) return
        const b = cells[ny * width + nx] & 0x3ff
        add(k, a, keyOf(a, k, b), -1)
      })
    }
  }
  for (const t of tiles) {
    if (t.walk < 0.5 || t.surf || t.tag) continue
    const id = groundOf(t.id)
    for (let k = 0; k < 8; k += 1)
      for (const [key, n] of joins[k].get(t.id) ?? []) add(k, id, key, n)
  }
  const totals = joins.map((side) => {
    const out = new Map<number, number>()
    for (const [a, row] of side) {
      let n = 0
      for (const c of row.values()) n += Math.max(0, c)
      out.set(a, n)
    }
    return out
  })
  // A join against -1 is not judged: it is seen as often as the bar asks.
  // -1 is the tile sense's lump of what it cannot name — the other tileset's
  // blocks, a block outside the verified table or too rare to group — kept
  // only in a by-material tally cut to its eight commonest, so the map's own
  // share of it cannot be taken back out exactly. Judged, a Tidy commit on
  // retail Route 104 (31,76) moved a mark to a square it never touched
  // (14,49: 0x88 over a secondary block, seen 2 times before, 1 after).
  const seen = (a: number, k: number, b: number): number => {
    const key = keyOf(a, k, b)
    const n = Math.max(0, joins[k].get(a)?.get(key) ?? 0)
    return key === -1 ? Math.max(n, JOIN_EVIDENCE) : n
  }
  const wetJoins = (a: number, k: number): number => Math.max(0, joins[k].get(a)?.get(WATER) ?? 0)
  const wet = (a: number): number => {
    let n = 0
    for (let k = 0; k < 8; k += 1) n += wetJoins(a, k)
    return n
  }
  // Sea-facing: blocked, nothing a player acts on, put against water often
  // enough, and kept in a cliff's company — half its joins across N S W E
  // are cliff pieces or water. That is the cliff rims drawn over the sea and
  // the bends where a coast steps (Emerald files 0x6c in a material of its
  // own), and not the rocks standing in the sea or a tree on the shore:
  // allowed those, the coast came out as a ring of boulders and trees,
  // every join of it seen somewhere.
  const company = (a: number): boolean => {
    let near = 0
    let all = 0
    for (let k = 0; k < 4; k += 1)
      for (const [key, n] of joins[k].get(a) ?? []) {
        if (n <= 0) continue
        all += n
        if (key === WATER || (key >= 0 && cliff(key))) near += n
      }
    return all > 0 && near * 2 >= all
  }
  const pieces = tiles
    .filter(
      (t) =>
        t.walk < 0.5 &&
        !t.tag &&
        !t.tree &&
        !t.surf &&
        t.uses >= SEA_EVIDENCE &&
        wet(t.id) >= SEA_EVIDENCE &&
        (cliff(t.id) || company(t.id))
    )
    .map((t) => t.id)
    .sort((a, b) => wet(b) - wet(a))
  const cliffs = [...vocab.cliff].filter((b) => (byId.get(b)?.uses ?? 0) >= SEA_EVIDENCE)
  const shaped = new Set([...pieces, ...vocab.cliff])
  return {
    water,
    cliff,
    piece: (b) => shaped.has(b),
    tile: (b) => byId.get(b),
    wall: (b) => byId.get(b)?.wall === true,
    groundOf,
    pieces,
    cliffs,
    seen,
    total: (a, k) => totals[k].get(a) ?? 0,
    shore: (a, k, isWater) => {
      const all = totals[k].get(a) ?? 0
      const w = wetJoins(a, k)
      return -Math.log(((isWater ? w : all - w) + 0.5) / (all + 1))
    }
  }
}

/**
 * The coast a map already draws, by shape: for each set of sides with water
 * across (N S W E as bits 1 2 4 8), what the map puts on such squares — a
 * piece by its id, or `GROUND` for walkable ground running into the water (a
 * grass shore, a beach). Trees, buildings and rocks say nothing.
 */
export type CoastStyle = ReadonlyMap<number, ReadonlyMap<number, number>>

/** Fewer squares of a shape than this, and the map has no style for it. */
const STYLE_EVIDENCE = 3
/** How much the map's own style weighs against the document's shape fit. */
const STYLE_WEIGHT = 4

/** Which of N S W E have water across (bits 1 2 4 8); off the map, the nearest square's. */
function wetMask(
  coast: Coast,
  width: number,
  height: number,
  blocks: ArrayLike<number>,
  i: number
): number {
  const x = i % width
  const y = Math.floor(i / width)
  let mask = 0
  for (let k = 0; k < 4; k += 1) {
    const nx = Math.min(width - 1, Math.max(0, x + N8[k][0]))
    const ny = Math.min(height - 1, Math.max(0, y + N8[k][1]))
    if (coast.water(blocks[ny * width + nx] & 0x3ff)) mask |= 1 << k
  }
  return mask
}

/**
 * The edited map's own coast style (`CoastStyle`), read off its finished
 * coast: the squares in `skip` (what is being drawn now) and those beside an
 * enclosed pocket (an outline not filled yet, `sketchShores`) left out. On
 * Route 7b the repo owner runs grass straight into the sea on the north
 * shores and puts the 0x73/0x75 sides and the 0x7c face on the rest; the
 * document's other maps, counted alone, said sea cliff everywhere.
 */
export function coastStyle(
  coast: Coast,
  grid: SenseGrid,
  skip: ReadonlySet<number> = new Set()
): CoastStyle {
  const { width, height, cells } = grid
  const sketch = sketchShores(coast, grid)
  const out = new Map<number, Map<number, number>>()
  for (let i = 0; i < cells.length; i += 1) {
    const b = cells[i] & 0x3ff
    if (skip.has(i) || sketch.has(i) || coast.water(b)) continue
    const t = coast.tile(b)
    if (!t) continue
    let key: number
    if (coast.piece(b)) key = b
    else if (t.tree || t.tag || t.walk < 0.5) continue
    else key = GROUND
    const mask = wetMask(coast, width, height, cells, i)
    if (!mask) continue
    const row = out.get(mask) ?? new Map<number, number>()
    row.set(key, (row.get(key) ?? 0) + 1)
    out.set(mask, row)
  }
  return out
}

/**
 * How unlike the map's own coast `a` is on a square of shape `mask`: minus the
 * log of the share of such squares the map draws that way, weighted; nothing
 * where the map has too few squares of the shape to say.
 */
function styleCost(style: CoastStyle | undefined, coast: Coast, mask: number, a: number): number {
  const row = style?.get(mask)
  if (!row) return 0
  let total = 0
  for (const n of row.values()) total += n
  if (total < STYLE_EVIDENCE) return 0
  const n = row.get(coast.piece(a) ? a : GROUND) ?? 0
  return STYLE_WEIGHT * -Math.log((n + 0.5) / (total + 1))
}

/**
 * Whether a square of shape `mask` may be ground: the map runs walkable
 * ground into the water on two of every three squares with water across one
 * of its wet sides alone. A side is read alone so that a bend between a
 * grass shore and a cliff may go either way, and one between two cliffs may
 * not: on Route 7b the north shores are grass (75%), the east and west sides
 * cliff (40%, 55%), and a south-east corner ground only by its own count
 * (7 of 10) would notch the face.
 */
function groundShore(style: CoastStyle | undefined, mask: number): boolean {
  for (let bit = 1; bit <= 8; bit <<= 1) {
    if (!(mask & bit)) continue
    const row = style?.get(bit)
    if (!row) continue
    let total = 0
    for (const n of row.values()) total += n
    if (total >= STYLE_EVIDENCE && (row.get(GROUND) ?? 0) * 3 >= total * 2) return true
  }
  return false
}

/**
 * A tileset's blocks with one map's placements taken out of `uses` and
 * `walk`. A block only that map uses keeps its walk share and has no uses.
 */
function leaveOut<T extends HeightBlock>(tiles: readonly T[], grid: SenseGrid): T[] {
  const uses = new Map<number, number>()
  const walked = new Map<number, number>()
  for (const c of grid.cells) {
    const b = c & 0x3ff
    uses.set(b, (uses.get(b) ?? 0) + 1)
    if (((c >> 10) & 3) === 0) walked.set(b, (walked.get(b) ?? 0) + 1)
  }
  return tiles.map((t) => {
    const n = uses.get(t.id)
    if (!n) return t
    const left = Math.max(0, t.uses - n)
    // A wall's walk is 0 whatever the maps do (`SenseTile.wall`).
    const walk =
      left > 0 && t.walk > 0
        ? Math.min(1, Math.max(0, (t.walk * t.uses - (walked.get(t.id) ?? 0)) / left))
        : t.walk
    return { ...t, uses: left, walk }
  })
}

/** Sweeps over the undecided squares, each re-picked against the others. */
const SWEEPS = 8
/** What one join no map draws costs, against the log fit of the rest. */
const UNSEEN = 100

/**
 * What a piece `a` at square `i` costs: each of its eight joins the
 * document never draws counts `UNSEEN`, and the rest by how unusual they are
 * (the log of how often the document puts that there, out of all it puts
 * there). Off the map the nearest square stands in, as the defect check reads
 * it.
 */
function pieceCost(
  coast: Coast,
  a: number,
  i: number,
  width: number,
  height: number,
  blocks: ArrayLike<number>,
  /** Count only the joins no map draws. */
  unseenOnly = false,
  /** Joins drawn fewer times than this count as unseen. */
  evidence = 1
): number {
  const x = i % width
  const y = Math.floor(i / width)
  let total = 0
  for (let k = 0; k < 8; k += 1) {
    const nx = Math.min(width - 1, Math.max(0, x + N8[k][0]))
    const ny = Math.min(height - 1, Math.max(0, y + N8[k][1]))
    const b = blocks[ny * width + nx]
    // A square still undecided says nothing yet.
    if (b === UNDECIDED) continue
    const n = coast.seen(a, k, b)
    if (!unseenOnly) total -= Math.log((n + 0.1) / (coast.total(a, k) + 1))
    if (n < evidence) total += UNSEEN
  }
  return total
}

/** Whether every join of the piece at `i` is one the document draws. */
export function joinsSeen(
  coast: Coast,
  i: number,
  width: number,
  height: number,
  blocks: ArrayLike<number>,
  /** Joins drawn fewer times than this are not seen. */
  evidence = 1
): boolean {
  const a = blocks[i]
  const x = i % width
  const y = Math.floor(i / width)
  for (let k = 0; k < 8; k += 1) {
    const nx = Math.min(width - 1, Math.max(0, x + N8[k][0]))
    const ny = Math.min(height - 1, Math.max(0, y + N8[k][1]))
    if (coast.seen(a, k, blocks[ny * width + nx]) < evidence) return false
  }
  return true
}

/**
 * Rough joins: the squares holding a piece (a cliff or a sea-facing piece)
 * with a join, of its eight, that the document draws fewer than
 * `JOIN_EVIDENCE` times. `coast` must be learned with this map as `own`, so
 * it is left out of its own evidence: a map cannot vouch for itself. These
 * are the spots a person finishes by hand.
 */
export function roughJoins(coast: Coast, grid: SenseGrid, evidence = JOIN_EVIDENCE): number[] {
  const { width, height, cells } = grid
  const blocks = Array.from(cells, (c) => c & 0x3ff)
  const out: number[] = []
  for (let i = 0; i < blocks.length; i += 1)
    if (coast.piece(blocks[i]) && !joinsSeen(coast, i, width, height, blocks, evidence)) out.push(i)
  return out
}

/**
 * The coast within `zone`. Every square there that is land with water within
 * one square, or a piece the document does not vouch for, is decided again:
 * a sea-facing piece or plain ground (`ground`).
 *
 * Two things are scored, both read off the document's maps. First, the shape:
 * for each of the eight sides, how often the candidate has water across it
 * when the square does, and land when it does not (`Coast.shore`). That alone
 * puts the sea rim along a run, the side pieces down a side and the bend
 * pieces at a step, and plain ground wherever there is no water: the ground
 * is never seen against the sea. Then the joins: every piece's eight
 * neighbours against what the document draws beside it, a join no map draws
 * counting `UNSEEN`. The first pass decides each square on its shape and the
 * squares already settled round it; later passes re-pick each square against
 * its neighbours' choices, counting what it does to their joins as well.
 * Picked against its neighbours from the start, the first square of a run
 * took a land rim (the strip's ground at both ends rules out the sea rim),
 * and the rest of the run followed it.
 *
 * A piece already there whose joins the document vouches for stays: an
 * existing cliff that already meets the sea properly is the person's. Trees,
 * buildings and anything a player acts on are never touched. Returns
 * square → block for every square decided, `ground` for plain ground.
 */
export function planCoast(input: {
  readonly width: number
  readonly height: number
  /** Blocks (ids only). */
  readonly blocks: ArrayLike<number>
  readonly zone: ReadonlySet<number>
  /** Pieces decided again even when every join of theirs is one the document draws. */
  readonly loose?: ReadonlySet<number>
  readonly coast: Coast
  /** Plain ground, as `Coast.groundOf` names it: what a square that is no piece becomes. */
  readonly ground: number
  /**
   * What a square with no water round it may become: plain ground (the
   * default), or for a cliff being drawn, any cliff piece.
   */
  readonly inland?: readonly number[]
  /** Start from the blocks there rather than deciding afresh: a repair. */
  readonly repair?: boolean
  /** Joins drawn fewer times than this count as unseen (1: never drawn). */
  readonly evidence?: number
  /**
   * The edited map's own coast (`coastStyle`): pieces it draws on a shape are
   * preferred there, and where it runs ground into the water a coast square
   * may be ground (when `inland` is not given: a fill, not a cliff).
   */
  readonly style?: CoastStyle
}): Map<number, number> {
  const { width, height, zone, coast, ground } = input
  const evidence = input.evidence ?? 1
  const blocks = Array.from(input.blocks)
  const at = (i: number, k: number): number | null => {
    const x = (i % width) + N8[k][0]
    const y = Math.floor(i / width) + N8[k][1]
    return x < 0 || y < 0 || x >= width || y >= height ? null : y * width + x
  }
  /** Water across each of the eight sides; off the map, the nearest square's. */
  const wetness = (i: number): boolean[] => {
    const x = i % width
    const y = Math.floor(i / width)
    return N8.map(([dx, dy]) => {
      const nx = Math.min(width - 1, Math.max(0, x + dx))
      const ny = Math.min(height - 1, Math.max(0, y + dy))
      return coast.water(blocks[ny * width + nx])
    })
  }
  const kept = (i: number): boolean => {
    const t = coast.tile(blocks[i])
    if (coast.water(blocks[i])) return true
    if (!t) return true
    if (t.tree || t.tag) return true
    // Blocked and not a piece: a rock, a sign, a building's wall.
    return !coast.piece(t.id) && t.walk < 0.5
  }
  // Land with water within one square, and loose pieces; a piece whose joins
  // the document vouches for stays. Allowed to put any cliff piece on the
  // squares inland of the shore, the plan built rock outcrops there to give
  // the rims something they are seen beside: every join vouched for, and
  // nothing a person drew.
  const order: number[] = []
  for (const i of zone) {
    if (kept(i)) continue
    const wet = wetness(i).some(Boolean)
    if (
      coast.piece(blocks[i]) &&
      !input.loose?.has(i) &&
      joinsSeen(coast, i, width, height, blocks, evidence)
    )
      continue
    if (wet || coast.piece(blocks[i])) order.push(i)
  }
  const shapeOf = new Map(order.map((i) => [i, wetness(i)]))
  // Across N S W E from water a square is coast, a piece and never ground;
  // with water only at a corner it is a bend, a piece or ground; inland, a
  // loose piece of the sketch becomes ground.
  const maskOf = new Map(order.map((i) => [i, wetMask(coast, width, height, blocks, i)]))
  const optionsOf = (i: number): readonly number[] => {
    const wet = shapeOf.get(i)!
    if (wet[0] || wet[1] || wet[2] || wet[3])
      return !input.inland && groundShore(input.style, maskOf.get(i)!)
        ? [ground, ...coast.pieces]
        : coast.pieces
    if (input.inland) return input.inland
    return wet.some(Boolean) ? [ground, ...coast.pieces] : [ground]
  }
  const shapeCost = (i: number, a: number): number => {
    const wet = shapeOf.get(i)!
    let total = styleCost(input.style, coast, maskOf.get(i)!, a)
    for (let k = 0; k < 8; k += 1) total += coast.shore(a, k, wet[k])
    return total
  }

  // What square i holding `a` costs: its shape, and the joins of every
  // square it touches that is being decided or is a piece, itself included.
  // Ground pays for a join no map draws as a piece does (free, it won every
  // shore: plain grass never has a join to be wrong about), but not for an
  // unusual one — the brush picks which grass block it is afterwards.
  const deciding = new Set(order)
  const scored = (j: number): boolean =>
    blocks[j] !== UNDECIDED && (deciding.has(j) || coast.piece(blocks[j]))
  const cost = (j: number): number =>
    pieceCost(coast, blocks[j], j, width, height, blocks, !coast.piece(blocks[j]), evidence)
  const local = (i: number, a: number): number => {
    const was = blocks[i]
    blocks[i] = a
    let total = shapeCost(i, a) + cost(i)
    for (let k = 0; k < 8; k += 1) {
      const j = at(i, k)
      if (j !== null && scored(j)) total += cost(j)
    }
    blocks[i] = was
    return total
  }
  if (!input.repair) {
    for (const i of order) blocks[i] = UNDECIDED
    // First pass, surest shape first: the run's middle before its ends.
    const sure = new Map(
      order.map((i) => [i, Math.min(...optionsOf(i).map((a) => shapeCost(i, a)))])
    )
    const first = [...order].sort((p, q) => sure.get(p)! - sure.get(q)!)
    for (const i of first) {
      let pick = optionsOf(i)[0]
      let cost = Infinity
      for (const a of optionsOf(i)) {
        const c = local(i, a)
        if (c < cost) {
          cost = c
          pick = a
        }
      }
      blocks[i] = pick
    }
  }
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    let moved = false
    for (const i of order) {
      let pick = blocks[i]
      let cost = local(i, pick)
      for (const a of optionsOf(i)) {
        if (a === pick) continue
        const c = local(i, a)
        if (c < cost) {
          cost = c
          pick = a
        }
      }
      if (pick !== blocks[i]) {
        blocks[i] = pick
        moved = true
      }
    }
    if (!moved) break
  }
  // Every square decided, ground as `ground`: which block of it is the
  // brush's to say.
  return new Map(order.map((i) => [i, blocks[i]]))
}

/** Past this share of the map, a "pocket" is the open sea. */
const MAX_POCKET = 0.6

/**
 * The water body holding `at`, four-connected, and whether it is enclosed —
 * a sketch's pocket rather than the sea: it touches at most one edge of the
 * map and is not most of it. `outlined` says, further, that no island
 * stands in it: land that touches no edge of the map and no other water.
 * An outline is the inside of a coast still to be filled, and nothing is
 * drawn in it yet; a sea has islands. Route 7b's sea, ringed by trees on
 * three sides and touching one edge, was read as a pocket before this, and
 * its whole coast hid as a sketch.
 */
function waterBody(
  width: number,
  height: number,
  cells: ArrayLike<number>,
  at: number,
  coast: Coast,
  seen = new Uint8Array(cells.length)
): { pocket: number[]; enclosed: boolean; outlined: boolean } {
  const pocket: number[] = []
  const queue = [at]
  seen[at] = 1
  const edges = new Set<string>()
  while (queue.length) {
    const i = queue.pop()!
    pocket.push(i)
    const x = i % width
    const y = Math.floor(i / width)
    if (x === 0) edges.add('W')
    if (y === 0) edges.add('N')
    if (x === width - 1) edges.add('E')
    if (y === height - 1) edges.add('S')
    for (let k = 0; k < 4; k += 1) {
      const nx = x + N8[k][0]
      const ny = y + N8[k][1]
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
      const j = ny * width + nx
      if (seen[j] || !coast.water(cells[j] & 0x3ff)) continue
      seen[j] = 1
      queue.push(j)
    }
  }
  const enclosed = edges.size <= 1 && pocket.length <= MAX_POCKET * cells.length
  if (!enclosed) return { pocket, enclosed, outlined: false }
  // The land round the pocket, a component at a time: an island is one
  // that reaches neither the map's edge nor any water but this.
  const inPocket = new Set(pocket)
  const land = new Uint8Array(cells.length)
  for (const i of pocket)
    for (let k = 0; k < 4; k += 1) {
      const sx = (i % width) + N8[k][0]
      const sy = Math.floor(i / width) + N8[k][1]
      if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue
      const start = sy * width + sx
      if (land[start] || coast.water(cells[start] & 0x3ff)) continue
      land[start] = 1
      const queue = [start]
      let island = true
      while (queue.length) {
        const j = queue.pop()!
        const x = j % width
        const y = Math.floor(j / width)
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) island = false
        for (let n = 0; n < 4; n += 1) {
          const nx = x + N8[n][0]
          const ny = y + N8[n][1]
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
          const o = ny * width + nx
          if (coast.water(cells[o] & 0x3ff)) {
            if (!inPocket.has(o)) island = false
          } else if (!land[o]) {
            land[o] = 1
            queue.push(o)
          }
        }
      }
      if (island) return { pocket, enclosed, outlined: false }
    }
  return { pocket, enclosed, outlined: true }
}

/**
 * The squares beside an enclosed pocket of water (`waterBody`): a sketch in
 * progress, an outline not filled yet, whose joins against the water are
 * not yet meant.
 */
export function sketchShores(coast: Coast, grid: SenseGrid): Set<number> {
  const { width, height, cells } = grid
  const seen = new Uint8Array(cells.length)
  const out = new Set<number>()
  for (let i = 0; i < cells.length; i += 1) {
    if (seen[i] || !coast.water(cells[i] & 0x3ff)) continue
    const body = waterBody(width, height, cells, i, coast, seen)
    if (!body.outlined) continue
    for (const j of body.pocket)
      for (const [dx, dy] of N8) {
        const x = (j % width) + dx
        const y = Math.floor(j / width) + dy
        if (x >= 0 && y >= 0 && x < width && y < height) out.add(y * width + x)
      }
  }
  return out
}

/**
 * The squares of a cliff line laid on the open sea whose land is still to
 * come: a piece with water across both of an opposite pair of sides — its
 * high side is open water as well as its foot — and the pieces round it, the
 * steps of the same line. A cliff pen line over the sea is drawn edge-first,
 * the fill north of it next; until then its joins against the water are not
 * meaningful, as with an enclosed pocket (`sketchShores`).
 */
export function seaLines(coast: Coast, grid: SenseGrid): Set<number> {
  const { width, height, cells } = grid
  const out = new Set<number>()
  const wet = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && coast.water(cells[y * width + x] & 0x3ff)
  for (let i = 0; i < cells.length; i += 1) {
    if (!coast.piece(cells[i] & 0x3ff)) continue
    const x = i % width
    const y = Math.floor(i / width)
    if (!((wet(x, y - 1) && wet(x, y + 1)) || (wet(x - 1, y) && wet(x + 1, y)))) continue
    for (let dy = -1; dy <= 1; dy += 1)
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        if (coast.piece(cells[ny * width + nx] & 0x3ff)) out.add(ny * width + nx)
      }
  }
  return out
}

export type SketchFill =
  | { readonly edits: MaterialEdit[]; readonly pocket: readonly number[] }
  | { readonly refused: string }

/**
 * Fill to the sketch: click the sea inside an outline drawn over it, and the
 * enclosed water becomes land of `material`, with a coast where the outline
 * meets open sea. The outline's squares — a one-square grass strip laid on
 * the water, a side piece left on its own — are re-picked: sea-facing pieces
 * where open water is across, the material's own edges where land is. An
 * existing cliff that bounds the water and already meets the sea properly is
 * kept. Nothing beyond the water and its one-square ring changes.
 *
 * Refused, with a reason, when the water is not enclosed: it touches more
 * than one edge of the map, or is most of the map.
 */
export function planFillToSketch(input: {
  readonly width: number
  readonly height: number
  readonly cells: Uint16Array
  /** The square clicked. */
  readonly at: number
  readonly material: number
  readonly tiler: Autotiler
  readonly coast: Coast
}): SketchFill | null {
  const { width, height, cells, coast } = input
  if (!coast.water(cells[input.at] & 0x3ff)) return null
  const { pocket, enclosed } = waterBody(width, height, cells, input.at, coast)
  if (!enclosed) return { refused: "This water isn't enclosed — close the outline first." }

  const zone = new Set(pocket)
  for (const i of pocket)
    for (let k = 0; k < 8; k += 1) {
      const x = (i % width) + N8[k][0]
      const y = Math.floor(i / width) + N8[k][1]
      if (x >= 0 && y >= 0 && x < width && y < height) zone.add(y * width + x)
    }
  const work = cells.slice()
  const apply = (edits: readonly MaterialEdit[]): void => {
    for (const e of edits)
      if (zone.has(e.index))
        work[e.index] = e.metatileId | (e.collision << 10) | (e.elevation << 12)
  }
  apply(
    planMaterialPaint({
      width,
      height,
      cells: work,
      painted: pocket,
      material: input.material,
      tiler: input.tiler
    })
  )
  const plain = input.tiler.pick(input.material, Array(8).fill(input.material))
  if (!plain) return null
  // The outline's own pieces with the water on two sides or more — a side
  // piece left at the end of a strip, a rim between two arms of the water —
  // are the sketch, not a cliff: each join of theirs may be one the document
  // draws, but the shape is not. A face with the water on one side only
  // (the cliff the land will stand on) is not loose.
  const inPocket = new Set(pocket)
  const loose = new Set<number>()
  for (const i of zone) {
    if (inPocket.has(i) || !coast.piece(cells[i] & 0x3ff)) continue
    let sides = 0
    for (let k = 0; k < 4; k += 1) {
      const x = (i % width) + N8[k][0]
      const y = Math.floor(i / width) + N8[k][1]
      if (x >= 0 && y >= 0 && x < width && y < height && inPocket.has(y * width + x)) sides += 1
    }
    if (sides >= 2) loose.add(i)
  }
  const ground = coast.groundOf(plain.id)
  const coastal = planCoast({
    width,
    height,
    blocks: Array.from(work, (c) => c & 0x3ff),
    zone,
    loose,
    coast,
    ground,
    style: coastStyle(coast, { width, height, cells }, zone)
  })
  const cleared: number[] = []
  for (const [i, b] of coastal) {
    if (b === ground) {
      // Ground that was ground keeps its block until the brush re-picks it.
      if (coast.piece(work[i] & 0x3ff))
        work[i] = plain.id | (plain.collision << 10) | (plain.elevation << 12)
      cleared.push(i)
      continue
    }
    const t = coast.tile(b)
    work[i] = b | ((t?.collision ?? 1) << 10) | ((t?.elevation ?? 0) << 12)
  }
  // What stopped being a cliff piece is the new land's ground, its edges
  // picked against the coast now round it.
  const settle = [...new Set([...cleared, ...pocket])].filter(
    (i) => !coast.piece(work[i] & 0x3ff) && !coast.water(work[i] & 0x3ff)
  )
  apply(
    planMaterialPaint({
      width,
      height,
      cells: work,
      painted: settle,
      material: input.material,
      tiler: input.tiler
    }).filter((e) => !coast.piece(work[e.index] & 0x3ff))
  )
  const edits: MaterialEdit[] = []
  for (const i of zone)
    if (work[i] !== cells[i])
      edits.push({
        index: i,
        metatileId: work[i] & 0x3ff,
        collision: (work[i] >> 10) & 3,
        elevation: work[i] >> 12
      })
  return { edits, pocket }
}

/**
 * The cliff pen over open sea: the south face of land still to come. A
 * person draws a coast edge-first — the line, then the fill north of it — so
 * the high side is taken to be north (west, for a line steeper than it is
 * long), the side stairs assume. The squares across the line's high side
 * are read as ground while the pieces are picked, so the coast engine lays
 * what the document draws with land behind and water at the foot: a run of
 * faces, bends at the steps. Read with water on both sides, as before, the
 * line came out a reef of rock corners. Only the line's squares change.
 */
function seaFace(
  width: number,
  height: number,
  cells: Uint16Array,
  line: readonly number[],
  seed: number,
  coast: Coast,
  style: CoastStyle
): MaterialEdit[] {
  const on = new Set(line)
  const xs = line.map((i) => i % width)
  const ys = line.map((i) => Math.floor(i / width))
  const steep = Math.max(...ys) - Math.min(...ys) > Math.max(...xs) - Math.min(...xs)
  // The line's nearest square on each column (row, when steep): what lies
  // before it, north (west), is the land to come.
  const front = new Map<number, number>()
  for (const i of line) {
    const [across, along] = steep
      ? [Math.floor(i / width), i % width]
      : [i % width, Math.floor(i / width)]
    front.set(across, Math.min(front.get(across) ?? Infinity, along))
  }
  const blocks = Array.from(cells, (c) => c & 0x3ff)
  const ground = coast.groundOf(seed)
  for (const i of line)
    for (const [dx, dy] of N8) {
      const x = (i % width) + dx
      const y = Math.floor(i / width) + dy
      const j = y * width + x
      if (x < 0 || y < 0 || x >= width || y >= height || on.has(j)) continue
      const [across, along] = steep ? [y, x] : [x, y]
      if (along < (front.get(across) ?? -Infinity) && coast.water(blocks[j])) blocks[j] = ground
    }
  // The face: of the pieces the document draws with ground across the high
  // side and themselves along the line, the one this map already puts with
  // water at its foot (`coastStyle`), else the one the document most often
  // uses against water.
  const [high, low, back, on2] = steep ? [2, 3, 0, 1] : [0, 1, 2, 3]
  const foot = 1 << low
  const sea = blocks[line.find((i) => coast.water(blocks[i])) ?? line[0]]
  const face =
    coast.pieces
      .filter(
        (a) =>
          coast.seen(a, high, ground) >= JOIN_EVIDENCE &&
          coast.seen(a, back, a) >= JOIN_EVIDENCE &&
          coast.seen(a, on2, a) >= JOIN_EVIDENCE
      )
      .sort(
        (a, b) =>
          styleCost(style, coast, foot, a) - styleCost(style, coast, foot, b) ||
          coast.seen(b, low, sea) - coast.seen(a, low, sea)
      )[0] ?? seed
  for (const i of line) blocks[i] = face
  // Then the steps and ends, as Tidy re-picks rough squares.
  const { after } = tidyBlocks(width, height, blocks, line, coast, style)
  const edits: MaterialEdit[] = []
  for (const i of line) {
    const b = after[i]
    const elevation = coast.tile(b)?.elevation ?? cells[i] >> 12
    if ((b | (1 << 10) | (elevation << 12)) !== cells[i])
      edits.push({ index: i, metatileId: b, collision: 1, elevation })
  }
  return edits
}

/**
 * The cliff pen: a line drawn with a cliff armed becomes a cliff as it is
 * drawn. It is Fix shapes scoped to the line: the squares take `seed`'s set of
 * pieces, the high side read as Fix shapes reads it — a horizontal or
 * diagonal line faces south, as stairs assume — and a straight line's free
 * ends take the corner pieces. A line that starts on a cliff piece continues
 * that piece's set. A line drawn directly beside an existing cliff takes that
 * cliff into the shape, so the two stack into a band. Then the joins are
 * repaired as the coast's are (`planCoast`): a square with water beside it
 * takes a sea-facing piece, the rest whichever cliff piece the document
 * draws beside what is there.
 *
 * Only the line's squares, the cliff beside it and the connectors a diagonal
 * step needs (all within one square of the line) change. Every square it
 * writes is blocked: a cliff a player could walk through is no cliff.
 */
export function planCliffPen(input: {
  readonly width: number
  readonly height: number
  readonly cells: Uint16Array
  /** The line's squares, in order from where it was started. */
  readonly line: readonly number[]
  /** The face to draw with when the line does not start on a cliff. */
  readonly seed: number
  readonly coast: Coast
  readonly knowledge: ShapeKnowledge
}): MaterialEdit[] {
  const { width, height, cells, coast, knowledge } = input
  if (!input.line.length) return []
  const EDGE = new Set(['top', 'bottom', 'left', 'right'])
  const start = cells[input.line[0]] & 0x3ff
  const seed = coast.cliff(start) && EDGE.has(knowledge.roleOf(start)) ? start : input.seed
  const line = new Set(input.line)
  // The map's own coast, the line and the squares round it left out.
  const ring = new Set<number>()
  for (const i of line)
    for (const [dx, dy] of [[0, 0], ...N8]) {
      const x = (i % width) + dx
      const y = Math.floor(i / width) + dy
      if (x >= 0 && y >= 0 && x < width && y < height) ring.add(y * width + x)
    }
  const style = coastStyle(coast, { width, height, cells }, ring)
  if (input.line.filter((i) => coast.water(cells[i] & 0x3ff)).length * 2 > input.line.length)
    return seaFace(width, height, cells, input.line, seed, coast, style)
  const beside = new Set<number>()
  for (const i of line)
    for (let k = 0; k < 4; k += 1) {
      const x = (i % width) + N8[k][0]
      const y = Math.floor(i / width) + N8[k][1]
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const j = y * width + x
      if (!line.has(j) && coast.cliff(cells[j] & 0x3ff)) beside.add(j)
    }
  const blocks = Array.from(cells, (c) => c & 0x3ff)
  for (const i of line) blocks[i] = seed
  const fixed = fixShape({
    width,
    height,
    blocks,
    targets: [...line],
    knowledge,
    capEnds: true
  })
  if (fixed) for (const [i, b] of fixed.blocks) blocks[i] = b
  const zone = new Set([...line, ...beside, ...(fixed?.added ?? [])])
  // The repair is for the shore: what has water within a square. On land Fix
  // shapes' pieces stand — repaired too, a wall's corner caps (0x78 and 0x7a
  // end 25 and 26 of the document's walls) were traded for more of its face.
  const wet = new Set(
    [...zone].filter(
      (i) =>
        beside.has(i) ||
        N8.some(([dx, dy]) => {
          const x = (i % width) + dx
          const y = Math.floor(i / width) + dy
          return x >= 0 && y >= 0 && x < width && y < height && coast.water(blocks[y * width + x])
        })
    )
  )
  const repaired = planCoast({
    width,
    height,
    blocks,
    zone: wet,
    loose: wet,
    coast,
    ground: coast.groundOf(seed),
    inland: coast.cliffs,
    repair: true,
    style
  })
  for (const [i, b] of repaired) blocks[i] = b
  const edits: MaterialEdit[] = []
  for (const i of zone) {
    const b = blocks[i]
    // Collision 1 always, elevation as the piece is commonly given.
    const elevation = coast.tile(b)?.elevation ?? cells[i] >> 12
    const cell = b | (1 << 10) | (elevation << 12)
    if (cell !== cells[i]) edits.push({ index: i, metatileId: b, collision: 1, elevation })
  }
  return edits
}

/** What a Tidy scrub does: the re-picked squares, and those it could not better. */
export interface TidyPlan {
  readonly edits: MaterialEdit[]
  /** Scrubbed squares still rough afterwards: no piece the document draws fits there. */
  readonly stuck: readonly number[]
}

/**
 * Tidy: the scrubbed squares' pieces re-picked into ones whose joins the
 * document draws, the art round them held as it is. It is the coast's repair
 * (`planCoast`) with the rough-join bar (`roughJoins`), scoped to the scrub.
 *
 * Only pieces are re-picked — the cliffs and sea-facing pieces — and only
 * into pieces, so walkable ground stays walkable and a blocked square stays
 * blocked; each square keeps its own collision and elevation, only the block
 * changes — except that a square given a wall piece (a cliff face, a rim) is
 * blocked, as Paint blocks one (`SenseTile.wall`). The repair preserves
 * stairs, grass, and trees by what they
 * are, which is what `keptByArea` keeps for an area stroke. A piece whose
 * joins are all drawn stays too, unless it touches a rough one: a scrub over
 * a finished terrace changes nothing. Nothing outside the scrub changes.
 */
export function planTidy(input: {
  readonly width: number
  readonly height: number
  readonly cells: Uint16Array
  readonly scrub: Iterable<number>
  /** Learned with this map as `own` (`learnCoast`). */
  readonly coast: Coast
}): TidyPlan {
  const { width, height, cells, coast } = input
  const blocks = Array.from(cells, (c) => c & 0x3ff)
  const { after, stuck } = tidyBlocks(width, height, blocks, input.scrub, coast)
  const edits: MaterialEdit[] = []
  for (let i = 0; i < blocks.length; i += 1)
    if (after[i] !== blocks[i])
      edits.push({
        index: i,
        metatileId: after[i],
        collision: coast.wall(after[i]) ? 1 : (cells[i] >> 10) & 3,
        elevation: cells[i] >> 12
      })
  return { edits, stuck }
}

/** Tidy on bare block ids (a ground stand-in allowed): the blocks after, and the stuck squares. */
function tidyBlocks(
  width: number,
  height: number,
  blocks: readonly number[],
  scrub: Iterable<number>,
  coast: Coast,
  style?: CoastStyle
): { after: number[]; stuck: number[] } {
  const zone = new Set([...scrub].filter((i) => coast.piece(blocks[i])))
  const rough = (b: ArrayLike<number>, i: number): boolean =>
    !joinsSeen(coast, i, width, height, b, JOIN_EVIDENCE)
  const loose = new Set<number>()
  for (const i of zone) {
    if (!rough(blocks, i)) continue
    loose.add(i)
    for (const [dx, dy] of N8) {
      const x = (i % width) + dx
      const y = Math.floor(i / width) + dy
      const j = y * width + x
      if (x >= 0 && y >= 0 && x < width && y < height && zone.has(j)) loose.add(j)
    }
  }
  if (!loose.size) return { after: blocks.slice(), stuck: [] }
  const shaped = [...new Set([...coast.pieces, ...coast.cliffs])]
  const picked = planCoast({
    width,
    height,
    blocks,
    zone: loose,
    loose,
    coast,
    ground: coast.groundOf(blocks[[...loose][0]]),
    inland: shaped,
    repair: true,
    evidence: JOIN_EVIDENCE,
    style
  })
  const after = blocks.slice()
  for (const [i, b] of picked) if (coast.piece(b)) after[i] = b
  // A square the sweeps leave rough may need its neighbour to move with it —
  // a bend is two pieces that are only seen together. Pairs are tried among
  // pieces each fine on every side but the one they share, and kept when
  // fewer squares round them are rough.
  const near = (i: number): number[] =>
    N8.flatMap(([dx, dy]) => {
      const x = (i % width) + dx
      const y = Math.floor(i / width) + dy
      return x >= 0 && y >= 0 && x < width && y < height ? [y * width + x] : []
    })
  const fineBut = (b: number[], i: number, skip: number): boolean => {
    const x = i % width
    const y = Math.floor(i / width)
    for (let k = 0; k < 8; k += 1) {
      if (k === skip) continue
      const nx = Math.min(width - 1, Math.max(0, x + N8[k][0]))
      const ny = Math.min(height - 1, Math.max(0, y + N8[k][1]))
      if (coast.seen(b[i], k, b[ny * width + nx]) < JOIN_EVIDENCE) return false
    }
    return true
  }
  for (const i of loose) {
    if (!rough(after, i)) continue
    for (const j of near(i)) {
      if (!loose.has(j)) continue
      const k = N8.findIndex(([dx, dy]) => i + dy * width + dx === j)
      const trial = after.slice()
      const fits = (at: number, side: number): number[] =>
        shaped.filter((a) => {
          trial[at] = a
          return fineBut(trial, at, side)
        })
      const firsts = fits(i, k)
      trial[i] = after[i]
      const seconds = fits(j, OPPOSITE[k])
      trial[j] = after[j]
      const around = [...new Set([i, j, ...near(i), ...near(j)])].filter((n) =>
        coast.piece(after[n])
      )
      const count = (b: number[]): number => around.filter((n) => rough(b, n)).length
      let best = count(after)
      let move: [number, number] | null = null
      for (const a of firsts)
        for (const c of seconds) {
          trial[i] = a
          trial[j] = c
          const n = count(trial)
          if (n < best) {
            best = n
            move = [a, c]
          }
        }
      if (move) {
        after[i] = move[0]
        after[j] = move[1]
        break
      }
    }
  }
  return { after, stuck: [...zone].filter((i) => rough(after, i)) }
}
