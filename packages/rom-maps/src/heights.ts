import type { MaterialEdit } from './autotile'
import { planPaintPermissions } from './paint-permissions'
import { groundVariants, type PathBlock } from './path-kit'
import { roleFromShares, type SenseGrid } from './tile-sense'

/**
 * Heights: a map as terraces. Every square has a level (0, 1, 2…) and the
 * cliffs are drawn wherever two levels meet, so a person paints levels and the
 * cliffs follow.
 *
 * Two directions, one rule. `inferHeights` reads the levels out of the cliffs
 * a map already draws; `planHeights` draws the cliffs that a set of levels
 * calls for. They agree by construction, because both rest on the same
 * footprint rule:
 *
 *   **a square is cliff when one of its eight neighbours is lower.**
 *
 * The cliff takes the high side's squares, one deep — the face of a terrace
 * belongs to the terrace. A diagonal edge therefore becomes a staircase two
 * squares thick per row (a corner and the step beside it), which is how Gen 3
 * draws one: the squares that close a one-tile diagonal step come for free.
 * A cliff two levels tall stacks two cliff faces, one row each.
 *
 * Obstacles — trees, rocks, signs, anything a player cannot walk through that
 * is not a cliff — are "keepers": they never become cliff and they never make
 * a neighbour one. A level change may stop at a forest without cutting its trees.
 *
 * Which block goes on each cliff square is learned, not listed: every cliff
 * square on every map of the document is read with the levels inferred around
 * it, and the block it holds is counted against that shape (`learnHeights`).
 * A shape is looked up at the most specific scale the document has seen —
 * the 5×5 around it, then the 3×3, then coarser — so a document that stacks
 * its cliffs, draws its staircases two thick or ends its lines with a
 * particular corner gets exactly that back. A shape it never draws is
 * reported as a problem rather than guessed silently.
 *
 * What is learned, for the record (`HeightsSense`): the cliff material (the
 * material of the commonest blocked cliff face, as `findPathKits` seeds a
 * mountain), the stairs (walkable blocks the maps put inside cliff lines),
 * the stairs' width and pieces, and the shape → block tables.
 */

/** What Heights needs to know about a block: a `SenseTile` fits. */
export interface HeightBlock extends PathBlock {
  /** Share of placements that are walkable (collision 0). */
  readonly walk: number
}

/** A square's kind, read from its block. */
const GROUND = 0
const KEEPER = 1
const CLIFF = 2
const STAIRS = 3

/** N S W E NW NE SW SE, as `roleFromShares` reads them. */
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

/**
 * Which of N S W E an edge piece has high (1) and low (-1) ground across.
 * The verified roles name the piece by its place on a hill's outline: a
 * "bottom" is the south face, high ground north of it; a top-left corner has
 * the hill to its south-east. Inside bends and plain rock say nothing.
 */
const ROLE_SIDES: Readonly<Record<string, readonly [number, number, number, number]>> = {
  bottom: [1, -1, 0, 0],
  top: [-1, 1, 0, 0],
  left: [0, 0, -1, 1],
  right: [0, 0, 1, -1],
  'corner-tl': [-1, 1, -1, 1],
  'corner-tr': [-1, 1, 1, -1],
  'corner-bl': [1, -1, -1, 1],
  'corner-br': [1, -1, 1, -1]
}

/**
 * How much a piece is held to saying what the levels say (see \`says\` in
 * \`planHeights\`). This balances observed joins with the inferred edge
 * direction, so a raised patch’s north edge keeps the intended orientation.
 */
const SAYS = 0.3

const SIDE_INDEX = { N: 0, S: 1, W: 2, E: 3 } as const

/** What a piece with no outline role is taken to be: a south face. */
const SOUTH_FACING: readonly [number, number, number, number] = [1, -1, 0, 0]

/** The blocks Heights tells apart. */
export interface HeightsVocabulary {
  /** Cliff pieces: the mountain material's blocked, untagged blocks. */
  readonly cliff: ReadonlySet<number>
  /** Walkable blocks the maps put inside cliff lines. */
  readonly stairs: ReadonlySet<number>
  /**
   * Blocks a level change may hide behind: trees, rocks, buildings. Undefined
   * for a block the tile sense never saw (another map's secondary); the
   * square's own collision decides then.
   */
  readonly keeper: (block: number) => boolean | undefined
  readonly blockOf: (block: number) => HeightBlock | undefined
}

/** Everything learned from a document, built once by `learnHeights`. */
export interface HeightsSense extends HeightsVocabulary {
  /** Shape → block → times, most specific scale first (5×5, 3×3, coarser). */
  readonly shapes: readonly ReadonlyMap<string, ReadonlyMap<number, number>>[]
  /** The commonest block for each outline role, the last resort. */
  readonly byRole: ReadonlyMap<string, number>
  /**
   * The cliff blocks whose own role (tile sense) is each outline role,
   * commonest first: the rim for a hill's north edge, should the style's
   * maps never draw one.
   */
  readonly outline: ReadonlyMap<string, readonly number[]>
  /** How wide the document's stairs are, commonly. */
  readonly stairsWidth: number
  /** The most rows of cliff the document's stairs climb. */
  readonly stairsHeight: number
  /** Stairs pieces by place in the run: column (L M R S) and row (T M B O). */
  readonly stairsPieces: ReadonlyMap<string, ReadonlyMap<number, number>>
  /** Rows of cliff a south face takes, commonly — measured, for the record. */
  readonly faceRows: number
  /** Materials of surfable water. */
  readonly seaMaterials: ReadonlySet<number>
  /** Edge pieces' variants for the ground beside them (`groundVariant`). */
  readonly variants: ReadonlyMap<number, readonly PathBlock[]>
  /**
   * How the pieces join, read off the maps: for each cliff block, what sits
   * across each of its eight sides (cliff and stairs by block, ground by
   * material in `pairs`, as plain ground in `coarse`, keepers as one), style-
   * weighted; `seen` counts the coarse pairs plainly and `contexts` whole
   * coarse 3×3s, for the defect check (`joinDefect`).
   */
  readonly joins: {
    readonly pairs: ReadonlyMap<string, number>
    readonly coarse: ReadonlyMap<string, number>
    readonly seen: ReadonlyMap<string, number>
    readonly contexts: ReadonlyMap<string, number>
    /** Per block and side, all its coarse joins together (style-weighted). */
    readonly totals: ReadonlyMap<string, number>
  }
  /** Cliff squares learned from, and those the levels did not explain. */
  readonly learnedFrom: {
    readonly maps: number
    readonly squares: number
    readonly unexplained: number
  }
}

/** Something the inference could not settle, with the squares involved. */
export interface HeightsAmbiguity {
  readonly kind: 'disputed-side' | 'conflict' | 'unexplained-cliff' | 'unexplained-ground'
  readonly squares: readonly number[]
  readonly note: string
  /**
   * Where to ask: a cliff square of the cluster, and the axis across it a
   * person picks the high side on — north or south across a line running
   * east–west, west or east across one running north–south. Absent for
   * ground (a ramp has no cliff to ask about).
   */
  readonly ask?: { readonly at: number; readonly axis: 'ns' | 'we' }
}

/**
 * A person's answer to an ambiguity: at this cliff square, the ground on
 * this side is the high side. Stored in the document's sidecar, per layout;
 * `inferHeights` honours answers before anything the pieces say.
 */
export interface HeightsAnswer {
  readonly x: number
  readonly y: number
  readonly high: 'N' | 'S' | 'W' | 'E'
}

/** The answers with this one recorded, replacing any earlier answer for the same square. */
export function settleSide(
  answers: readonly HeightsAnswer[],
  x: number,
  y: number,
  high: HeightsAnswer['high']
): HeightsAnswer[] {
  return [...answers.filter((a) => a.x !== x || a.y !== y), { x, y, high }]
}

export interface HeightsInference {
  readonly width: number
  readonly height: number
  /** A level per square, lowest 0 within each set of connected terraces. */
  readonly levels: Int16Array
  /** 1 where the square holds a cliff piece. */
  readonly cliff: Uint8Array
  /** 1 where the square holds a stairs piece. */
  readonly stairs: Uint8Array
  /** 1 where a plan may not redraw: cliff the inference could not read (`lockedSquares`). */
  readonly locked: Uint8Array
  /** 1 where the square is a keeper (a tree, a rock): its level is the nearest ground's guess. */
  readonly keeper: Uint8Array
  readonly ambiguities: readonly HeightsAmbiguity[]
}

/** A square the plan could not draw well, for the canvas to outline. */
export interface HeightsProblem {
  readonly kind:
    'too-close' | 'unseen-shape' | 'locked-seam' | 'reads-back-differently' | 'no-stairs-here'
  readonly squares: readonly number[]
  readonly note: string
}

export interface HeightsPlan {
  readonly edits: MaterialEdit[]
  readonly problems: readonly HeightsProblem[]
}

// ---------------------------------------------------------------------------
// Vocabulary

/** The cliff, stairs and keeper blocks of a tileset, from its tile sense. */
export function heightsVocabulary(
  tiles: readonly HeightBlock[],
  /** The document's maps, where stairs are found. */
  grids: readonly SenseGrid[]
): HeightsVocabulary {
  const byId = new Map(tiles.map((t) => [t.id, t]))
  // The mountain is the material of the commonest blocked cliff face, the way
  // `findPathKits` seeds a mountain kit; no block id is assumed.
  const face = tiles
    .filter((t) => t.role === 'bottom' && t.walk < 0.5 && !t.tree && t.tag === '' && !t.surf)
    .sort((a, b) => b.uses - a.uses)[0]
  const cliff = new Set<number>()
  if (face)
    for (const t of tiles)
      if (t.material === face.material && t.tag === '' && !t.tree && !t.surf && t.walk < 0.75)
        cliff.add(t.id)
  // Stairs are walkable blocks the maps put *inside* a cliff line: in a run
  // of at most four walkable squares with a cliff piece at both ends, in
  // half their placements or more. Read from the maps rather than from the
  // neighbour tallies, because by material a pond's corner or a path's edge
  // sits beside a cliff just as often.
  const inRun = new Map<number, number>()
  for (const { width, height, cells } of grids)
    for (let y = 0; y < height; y += 1) {
      let x = 0
      while (x < width) {
        const start = x
        while (x < width && !cliff.has(cells[y * width + x] & 0x3ff)) x += 1
        const closed = start > 0 && x < width && x - start >= 1 && x - start <= 4
        if (closed)
          for (let k = start; k < x; k += 1) {
            const b = cells[y * width + k] & 0x3ff
            inRun.set(b, (inRun.get(b) ?? 0) + 1)
          }
        x += 1
      }
    }
  const stairs = new Set<number>()
  for (const t of tiles) {
    const n = inRun.get(t.id) ?? 0
    if (t.walk >= 0.9 && !t.surf && t.tag === '' && !cliff.has(t.id) && n >= 10 && n * 2 >= t.uses)
      stairs.add(t.id)
  }
  return {
    cliff,
    stairs,
    keeper: (b) => {
      if (cliff.has(b) || stairs.has(b)) return false
      const t = byId.get(b)
      return t === undefined ? undefined : t.walk < 0.5
    },
    blockOf: (b) => byId.get(b)
  }
}

function classify(grid: SenseGrid, vocab: HeightsVocabulary): Uint8Array {
  const kinds = new Uint8Array(grid.cells.length)
  for (let i = 0; i < kinds.length; i += 1) {
    const b = grid.cells[i] & 0x3ff
    kinds[i] = vocab.cliff.has(b)
      ? CLIFF
      : vocab.stairs.has(b)
        ? STAIRS
        : (vocab.keeper(b) ?? (grid.cells[i] & 0x0c00) !== 0)
          ? KEEPER
          : GROUND
  }
  return kinds
}

// ---------------------------------------------------------------------------
// The rule

/** Squares the footprint rule makes cliff: not a keeper, with a lower neighbour. */
function cliffByRule(
  width: number,
  height: number,
  levels: ArrayLike<number>,
  kinds: Uint8Array
): Uint8Array {
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x
      if (kinds[i] === KEEPER) continue
      for (const [dx, dy] of N8) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        const j = ny * width + nx
        if (levels[j] < levels[i]) {
          out[i] = 1
          break
        }
      }
    }
  return out
}

/**
 * The shape round a square, at four scales, for the shape → block tables.
 * Each neighbour is read relative to the square: lower, higher, a keeper, or
 * level with it — and then cliff, stairs or plain ground. Off the map the
 * nearest square stands in, so a band running off the edge reads as carrying
 * on.
 */
function shapeKeys(
  i: number,
  width: number,
  height: number,
  levels: ArrayLike<number>,
  kinds: Uint8Array,
  rule: Uint8Array
): string[] {
  const x = i % width
  const y = Math.floor(i / width)
  const state = (dx: number, dy: number): string => {
    const nx = Math.min(width - 1, Math.max(0, x + dx))
    const ny = Math.min(height - 1, Math.max(0, y + dy))
    const j = ny * width + nx
    if (kinds[j] === KEEPER) return 'k'
    if (levels[j] < levels[i]) return 'l'
    if (levels[j] > levels[i]) return 'h'
    if (!rule[j]) return 's'
    return kinds[j] === STAIRS ? 't' : 'c'
  }
  let wide = ''
  for (let dy = -2; dy <= 2; dy += 1)
    for (let dx = -2; dx <= 2; dx += 1) if (dx || dy) wide += state(dx, dy)
  const near = N8.map(([dx, dy]) => state(dx, dy))
  return [
    wide,
    near.join(''),
    near.map((s) => (s === 'l' || s === 'k' ? s : 'n')).join(''),
    near.map((s) => (s === 'l' ? 'l' : 'n')).join('')
  ]
}

/** The outline role a shape has, with lower ground as the outside. */
function roleOfShape(coarse: string): string {
  return roleFromShares([...coarse].map((s) => (s === 'l' ? 0 : 1)))
}

// ---------------------------------------------------------------------------
// Inference

interface Inferred {
  readonly kinds: Uint8Array
  readonly levels: Int16Array
  readonly rule: Uint8Array
  readonly ambiguities: HeightsAmbiguity[]
}

/**
 * The last few readings, by what was read: a drag asks for a plan on every
 * square it crosses, always against the same map, and the plan reads that map
 * once and the drawing it produced once. Readings are pure, so a reading of
 * the same cells with the same answers is the same reading.
 */
const READINGS: { key: string; vocab: HeightsVocabulary; core: Inferred }[] = []

function readingKey(grid: SenseGrid, answers: readonly HeightsAnswer[]): string {
  let hash = 0x811c9dc5
  for (const cell of grid.cells) hash = Math.imul(hash ^ cell, 0x01000193)
  return `${grid.width}x${grid.height}:${hash >>> 0}:${JSON.stringify(answers)}`
}

function inferCore(
  grid: SenseGrid,
  vocab: HeightsVocabulary,
  answers: readonly HeightsAnswer[] = []
): Inferred {
  const key = readingKey(grid, answers)
  const known = READINGS.find((r) => r.key === key && r.vocab === vocab)
  if (known) return known.core
  const core = readCore(grid, vocab, answers)
  READINGS.unshift({ key, vocab, core })
  READINGS.length = Math.min(READINGS.length, 6)
  return core
}

function readCore(
  grid: SenseGrid,
  vocab: HeightsVocabulary,
  answers: readonly HeightsAnswer[]
): Inferred {
  const { width, height } = grid
  const n = width * height
  const kinds = classify(grid, vocab)
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= height ? -1 : y * width + x
  const blob = (i: number): boolean => kinds[i] === CLIFF || kinds[i] === STAIRS

  // Regions: walkable ground, four-connected. Keepers join the nearest region
  // they reach without crossing a cliff, so a forest beside a cliff is on a
  // side of it, and a forest where a cliff line ends is split between its
  // sides rather than joining them into one. Keepers no ground reaches (the
  // trees on top of a wooded hill) are regions of their own.
  const region = new Int32Array(n).fill(-1)
  let regions = 0
  const queue: number[] = []
  for (let s = 0; s < n; s += 1) {
    if (kinds[s] !== GROUND || region[s] >= 0) continue
    region[s] = regions
    const stack = [s]
    while (stack.length) {
      const i = stack.pop()!
      queue.push(i)
      for (let k = 0; k < 4; k += 1) {
        const j = at((i % width) + N8[k][0], Math.floor(i / width) + N8[k][1])
        if (j >= 0 && kinds[j] === GROUND && region[j] < 0) {
          region[j] = regions
          stack.push(j)
        }
      }
    }
    regions += 1
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q]
    for (let k = 0; k < 4; k += 1) {
      const j = at((i % width) + N8[k][0], Math.floor(i / width) + N8[k][1])
      if (j >= 0 && kinds[j] === KEEPER && region[j] < 0) {
        region[j] = region[i]
        queue.push(j)
      }
    }
  }
  for (let s = 0; s < n; s += 1) {
    if (kinds[s] !== KEEPER || region[s] >= 0) continue
    region[s] = regions
    const stack = [s]
    while (stack.length) {
      const i = stack.pop()!
      for (let k = 0; k < 4; k += 1) {
        const j = at((i % width) + N8[k][0], Math.floor(i / width) + N8[k][1])
        if (j >= 0 && kinds[j] === KEEPER && region[j] < 0) {
          region[j] = regions
          stack.push(j)
        }
      }
    }
    regions += 1
  }

  // A person's answer may name two sides the ground joins round the cliff's
  // end. Then that ground is two terraces with a ramp between, and it is
  // split where each square is nearer (walking) one side of the answered
  // cliff than the other.
  for (const a of answers) {
    const i = at(a.x, a.y)
    if (i < 0 || !blob(i)) continue
    const k = SIDE_INDEX[a.high]
    const end = (dir: number): number => {
      let x = i % width
      let y = Math.floor(i / width)
      for (;;) {
        x += N8[dir][0]
        y += N8[dir][1]
        const j = at(x, y)
        if (j < 0 || !blob(j)) return j
      }
    }
    const hiSquare = end(k)
    const loSquare = end(k ^ 1)
    if (hiSquare < 0 || loSquare < 0 || region[hiSquare] !== region[loSquare]) continue
    const r = region[hiSquare]
    const owner = new Map<number, number>([
      [hiSquare, 0],
      [loSquare, 1]
    ])
    const order = [hiSquare, loSquare]
    for (let q = 0; q < order.length; q += 1) {
      const j = order[q]
      for (let d = 0; d < 4; d += 1) {
        const o = at((j % width) + N8[d][0], Math.floor(j / width) + N8[d][1])
        if (o >= 0 && region[o] === r && !owner.has(o)) {
          owner.set(o, owner.get(j)!)
          order.push(o)
        }
      }
    }
    for (const [j, side] of owner) if (side === 0) region[j] = regions
    regions += 1
  }

  // Which side is high: each edge piece looks straight across itself, through
  // any cliff stacked on it, to the region on each side, and votes for the
  // pair. A whole pair is decided by its votes together, so one odd piece in
  // a line cannot flip it.
  const touching = new Map<number, number[]>()
  for (let i = 0; i < n; i += 1) {
    if (!blob(i)) continue
    const set: number[] = []
    for (const [dx, dy] of N8) {
      const j = at((i % width) + dx, Math.floor(i / width) + dy)
      if (j >= 0 && !blob(j) && !set.includes(region[j])) set.push(region[j])
    }
    touching.set(i, set)
  }
  const walk = (i: number, k: number): number => {
    let x = i % width
    let y = Math.floor(i / width)
    for (;;) {
      x += N8[k][0]
      y += N8[k][1]
      const j = at(x, y)
      if (j < 0) return -1
      if (!blob(j)) return region[j]
    }
  }
  // How far apart the two sides are where the piece stands: the fewest cliff
  // squares on a path from the low side to the high one near it, each a
  // level. Near it, because one cliff network joins many terraces: a doubled
  // band that narrows to a single line where it bends would otherwise be
  // measured at the bend.
  const NEAR = 3
  const steps = (c: number, hi: number, lo: number): number => {
    const cx = c % width
    const cy = Math.floor(c / width)
    const near = (j: number): boolean =>
      Math.abs((j % width) - cx) <= NEAR && Math.abs(Math.floor(j / width) - cy) <= NEAR
    const dist = new Map<number, number>()
    const frontier: number[] = []
    for (let dy = -NEAR; dy <= NEAR; dy += 1)
      for (let dx = -NEAR; dx <= NEAR; dx += 1) {
        const j = at(cx + dx, cy + dy)
        if (j >= 0 && touching.get(j)?.includes(lo)) {
          dist.set(j, 1)
          frontier.push(j)
        }
      }
    for (let q = 0; q < frontier.length; q += 1) {
      const i = frontier[q]
      if (touching.get(i)!.includes(hi)) return dist.get(i)!
      for (const [dx, dy] of N8) {
        const j = at((i % width) + dx, Math.floor(i / width) + dy)
        if (j >= 0 && blob(j) && near(j) && !dist.has(j)) {
          dist.set(j, dist.get(i)! + 1)
          frontier.push(j)
        }
      }
    }
    return 0
  }
  const votes = new Map<
    number,
    { hi: number; lo: number; times: number; squares: number[]; apart: Map<number, number> }
  >()
  for (let i = 0; i < n; i += 1) {
    if (kinds[i] !== CLIFF) continue
    // A piece whose role says nothing (bare rock, an inside bend, the two
    // rows of a tall face) still faces south: Gen 3 draws every cliff from
    // the south, so its high side is north — a weak vote, which any edge
    // piece of the same pair outweighs.
    const named = ROLE_SIDES[vocab.blockOf(grid.cells[i] & 0x3ff)?.role ?? '']
    const sides = named ?? SOUTH_FACING
    const pieceWeight = named ? 1 : 0.25
    for (const [a, b] of [
      [0, 1],
      [2, 3]
    ]) {
      if (!sides[a]) continue
      const up = sides[a] > 0 ? a : b
      const hi = walk(i, up)
      const lo = walk(i, up ^ 1)
      if (hi < 0 || lo < 0 || hi === lo) continue
      const weight = pieceWeight
      const key = hi * regions + lo
      const v = votes.get(key) ?? {
        hi,
        lo,
        times: 0,
        squares: [] as number[],
        apart: new Map<number, number>()
      }
      v.times += weight
      if (v.squares.length < 64) v.squares.push(i)
      const d = steps(i, hi, lo)
      if (d) v.apart.set(d, (v.apart.get(d) ?? 0) + 1)
      votes.set(key, v)
    }
  }

  // A person's answers outvote every piece: the pair they name is decided.
  const ANSWER = 1e6
  const answered = new Set<number>()
  for (const a of answers) {
    const i = at(a.x, a.y)
    if (i < 0 || !blob(i)) continue
    const k = SIDE_INDEX[a.high]
    const hi = walk(i, k)
    const lo = walk(i, k ^ 1)
    if (hi < 0 || lo < 0 || hi === lo) continue
    const key = hi * regions + lo
    const v = votes.get(key) ?? {
      hi,
      lo,
      times: 0,
      squares: [] as number[],
      apart: new Map<number, number>()
    }
    v.times += ANSWER
    v.squares.push(i)
    const d = steps(i, hi, lo)
    if (d) v.apart.set(d, (v.apart.get(d) ?? 0) + ANSWER)
    votes.set(key, v)
    answered.add(key)
    answered.add(lo * regions + hi)
  }

  const ambiguities: HeightsAmbiguity[] = []
  const edges: { hi: number; lo: number; diff: number; weight: number; squares: number[] }[] = []
  for (const v of votes.values()) {
    const back = votes.get(v.lo * regions + v.hi)
    if (back && (back.times > v.times || (back.times === v.times && v.hi > v.lo))) continue
    const against = back?.times ?? 0
    if (against > 0 && against * 3 > v.times + against && !answered.has(v.hi * regions + v.lo))
      ambiguities.push({
        kind: 'disputed-side',
        squares: [...v.squares, ...back!.squares],
        note: `${v.times} pieces put one side high, ${against} the other`
      })
    if (v.times === against) continue
    const diff = [...v.apart].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 1
    edges.push({ hi: v.hi, lo: v.lo, diff, weight: v.times - against, squares: v.squares })
  }

  // Levels: union-find with offsets, surest pairs first; a pair that
  // disagrees with what is already settled is reported, not forced.
  const parent = Array.from({ length: regions }, (_, k) => k)
  const offset = new Array<number>(regions).fill(0) // level - level(parent)
  const find = (r: number): number => {
    if (parent[r] === r) return r
    const root = find(parent[r])
    offset[r] += offset[parent[r]]
    parent[r] = root
    return root
  }
  edges.sort((a, b) => b.weight - a.weight)
  for (const e of edges) {
    const rh = find(e.hi)
    const rl = find(e.lo)
    if (rh !== rl) {
      parent[rh] = rl
      offset[rh] = offset[e.lo] + e.diff - offset[e.hi]
      continue
    }
    const found = offset[e.hi] - offset[e.lo]
    if (found !== e.diff)
      ambiguities.push({
        kind: 'conflict',
        squares: e.squares,
        note: `this cliff says ${e.diff} level(s) between its sides; the others round it say ${found}`
      })
  }
  const regionLevel = new Array<number>(regions)
  const lowest = new Map<number, number>()
  for (let r = 0; r < regions; r += 1) {
    const root = find(r)
    regionLevel[r] = offset[r]
    lowest.set(root, Math.min(lowest.get(root) ?? Infinity, offset[r]))
  }
  for (let r = 0; r < regions; r += 1) regionLevel[r] -= lowest.get(find(r))!

  // Cliff squares take the level the rule needs: one above the lowest ground
  // they reach, a level per cliff square crossed, and never above the highest
  // region their cliff touches.
  const levels = new Int16Array(n)
  for (let i = 0; i < n; i += 1) if (!blob(i)) levels[i] = regionLevel[region[i]]
  const best = new Map<number, number>()
  const buckets: number[][] = []
  const push = (i: number, v: number): void => {
    ;(buckets[v] ??= []).push(i)
  }
  for (const [i, set] of touching) {
    let v = Infinity
    for (const r of set) v = Math.min(v, regionLevel[r] + 1)
    if (v < Infinity) {
      best.set(i, v)
      push(i, v)
    }
  }
  for (let v = 0; v < buckets.length; v += 1)
    for (const i of buckets[v] ?? []) {
      if (best.get(i) !== v) continue
      for (const [dx, dy] of N8) {
        const j = at((i % width) + dx, Math.floor(i / width) + dy)
        if (j < 0 || !blob(j)) continue
        if ((best.get(j) ?? Infinity) > v + 1) {
          best.set(j, v + 1)
          push(j, v + 1)
        }
      }
    }
  // The cap: never above the highest ground near the square, where that
  // ground is not all one level (a rock in the sea rises above its sea).
  for (const [i] of touching) {
    const cx = i % width
    const cy = Math.floor(i / width)
    let top = -Infinity
    let bottom = Infinity
    for (let dy = -NEAR; dy <= NEAR; dy += 1)
      for (let dx = -NEAR; dx <= NEAR; dx += 1) {
        const j = at(cx + dx, cy + dy)
        if (j < 0 || blob(j)) continue
        top = Math.max(top, regionLevel[region[j]])
        bottom = Math.min(bottom, regionLevel[region[j]])
      }
    const v = best.get(i) ?? 0
    levels[i] = top > bottom ? Math.min(v, top) : v
  }
  // The cap can leave a cliff square two above its neighbour; lower it, as
  // the planner would (`settleHeights`), touching only cliff squares.
  for (let moved = true; moved;) {
    moved = false
    for (const [i] of touching) {
      const x = i % width
      const y = Math.floor(i / width)
      for (const [dx, dy] of N8) {
        const j = at(x + dx, y + dy)
        if (j >= 0 && levels[j] + 1 < levels[i]) {
          levels[i] = levels[j] + 1
          moved = true
        }
      }
    }
  }
  const rule = cliffByRule(width, height, levels, kinds)
  const misses = (want: (i: number) => boolean): number[][] => {
    const groups: number[][] = []
    const done = new Uint8Array(n)
    for (let s = 0; s < n; s += 1) {
      if (done[s] || !want(s)) continue
      const group: number[] = []
      const stack = [s]
      done[s] = 1
      while (stack.length) {
        const i = stack.pop()!
        group.push(i)
        for (const [dx, dy] of N8) {
          const j = at((i % width) + dx, Math.floor(i / width) + dy)
          if (j >= 0 && !done[j] && want(j)) {
            done[j] = 1
            stack.push(j)
          }
        }
      }
      groups.push(group)
    }
    return groups
  }
  for (const squares of misses((i) => kinds[i] === CLIFF && !rule[i]))
    ambiguities.push({
      kind: 'unexplained-cliff',
      squares,
      note: 'cliff pieces with no lower ground beside them: decoration, or a side the pieces do not say'
    })
  for (const squares of misses((i) => kinds[i] === GROUND && rule[i] === 1))
    ambiguities.push({
      kind: 'unexplained-ground',
      squares,
      note: 'walkable ground beside lower ground with no cliff between: a ramp, or a cliff the pieces do not draw'
    })
  // Where to ask about each: a cliff square of it, and the axis across.
  const asked = ambiguities.map((a): HeightsAmbiguity => {
    const square = a.squares.find((i) => kinds[i] === CLIFF)
    if (square === undefined) return a
    const x = square % width
    const y = Math.floor(square / width)
    const along = (dx: number): boolean => {
      const j = at(x + dx, y)
      return j >= 0 && blob(j)
    }
    return { ...a, ask: { at: square, axis: along(-1) || along(1) ? 'ns' : 'we' } }
  })
  return { kinds, levels, rule, ambiguities: asked }
}

/**
 * Squares a plan may not redraw: the existing cliff (and ramp ground) the
 * inference could not read, with the rest of their cliff within three
 * squares. Whatever Heights would put there would be a guess about art a
 * person drew on purpose; a new edit joins to them or stops short.
 */
function lockedSquares(grid: SenseGrid, core: Inferred): Uint8Array {
  // A reading is of one drawing, so what it locks is worked out once; each
  // caller gets its own copy to unlock what its stroke covers.
  let known = LOCKED.get(core)
  if (!known) {
    known = findLocked(grid, core)
    LOCKED.set(core, known)
  }
  return known.slice()
}
const LOCKED = new WeakMap<Inferred, Uint8Array>()

function findLocked(grid: SenseGrid, core: Inferred): Uint8Array {
  const { width, height } = grid
  const n = width * height
  const locked = new Uint8Array(n)
  const blob = (i: number): boolean => core.kinds[i] === CLIFF || core.kinds[i] === STAIRS
  const dist = new Int16Array(n).fill(-1)
  const queue: number[] = []
  for (const a of core.ambiguities)
    for (const i of a.squares) {
      if (a.kind === 'unexplained-ground') {
        locked[i] = 1
        continue
      }
      if (!blob(i) || dist[i] === 0) continue
      dist[i] = 0
      queue.push(i)
    }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q]
    locked[i] = 1
    if (dist[i] >= 3) continue
    for (const [dx, dy] of N8) {
      const x = (i % width) + dx
      const y = Math.floor(i / width) + dy
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const j = y * width + x
      if (blob(j) && dist[j] < 0) {
        dist[j] = dist[i] + 1
        queue.push(j)
      }
    }
  }
  return locked
}

/** The levels a map's cliffs describe; see the module comment. */
export function inferHeights(
  grid: SenseGrid,
  sense: HeightsVocabulary,
  /** A person's answers for this map (`settleSide`). */
  answers: readonly HeightsAnswer[] = []
): HeightsInference {
  const core = inferCore(grid, sense, answers)
  return {
    width: grid.width,
    height: grid.height,
    levels: Int16Array.from(core.levels),
    cliff: core.kinds.map((k) => (k === CLIFF ? 1 : 0)),
    stairs: core.kinds.map((k) => (k === STAIRS ? 1 : 0)),
    locked: lockedSquares(grid, core),
    keeper: core.kinds.map((k) => (k === KEEPER ? 1 : 0)),
    ambiguities: core.ambiguities
  }
}

// ---------------------------------------------------------------------------
// Joins

/**
 * A cliff square and its eight neighbours as drawn — the art, which the
 * shape tables (levels only) cannot see — as tokens: [with ground materials,
 * without], the square's own first. Off the map the nearest square stands
 * in.
 */
export function joinTokens(
  i: number,
  width: number,
  height: number,
  token: (j: number) => readonly [string, string]
): [string[], string[]] {
  const x = i % width
  const y = Math.floor(i / width)
  const full = [token(i)[0]]
  const coarse = [token(i)[1]]
  for (const [dx, dy] of N8) {
    const nx = Math.min(width - 1, Math.max(0, x + dx))
    const ny = Math.min(height - 1, Math.max(0, y + dy))
    const [f, c] = token(ny * width + nx)
    full.push(f)
    coarse.push(c)
  }
  return [full, coarse]
}

const pairKey = (t: readonly string[], k: number): string => `${t[0]}|${k}|${t[k + 1]}`

/**
 * A drawn cliff piece the document does not vouch for: one of its eight
 * joins (the piece, a side, what is across it) seen fewer than
 * `JOIN_EVIDENCE` times across the maps. A seam or a cut piece is exactly a
 * join that lacks evidence. A whole 3×3 can be unique even when every
 * individual join is familiar.
 */
export function joinDefect(coarse: readonly string[], joins: HeightsSense['joins']): boolean {
  for (let k = 0; k < 8; k += 1)
    if ((joins.seen.get(pairKey(coarse, k)) ?? 0) < JOIN_EVIDENCE) return true
  return false
}

/**
 * How well a piece's joins agree with the maps: for each side, the log of
 * how often this block has what is across it there, out of everything it has
 * there — a probability, so a rare piece is not punished for being rare,
 * only for being joined unlike itself. The exact ground material adds a
 * little; a whole 3×3 seen before adds more.
 */
function joinScore(
  full: readonly string[],
  coarse: readonly string[],
  joins: HeightsSense['joins']
): number {
  let total = joins.contexts.has(coarse.join(',')) ? 1 : 0
  for (let k = 0; k < 8; k += 1) {
    const all = joins.totals.get(`${coarse[0]}|${k}`) ?? 0
    const c = joins.coarse.get(pairKey(coarse, k)) ?? 0
    total += Math.log((c + 0.01) / (all + 1))
    if ((joins.pairs.get(pairKey(full, k)) ?? 0) > 0) total += 0.5
  }
  return total
}

/** A square's join token from its block and kind. */
export function joinToken(
  block: number,
  kind: number,
  vocab: HeightsVocabulary
): readonly [string, string] {
  if (kind === CLIFF || kind === STAIRS) {
    const t = block.toString(36)
    return [t, t]
  }
  if (kind === KEEPER) return ['k', 'k']
  return ['g' + (vocab.blockOf(block)?.material ?? -1), 'g']
}

/** How much the joins count against the shape tables when settling pieces. */
const JOIN_WEIGHT = 0.2

/** Joins seen fewer times than this, across the document, are defects. */
export const JOIN_EVIDENCE = 2

// ---------------------------------------------------------------------------
// Learning

/**
 * Reads every map of the document: infers its levels, and counts each cliff
 * square's block against its shape. Cliff squares the levels do not explain
 * (decoration, a side nobody can tell) teach nothing.
 */
export function learnHeights(input: {
  readonly tiles: readonly HeightBlock[]
  readonly grids: readonly SenseGrid[]
  /**
   * The map whose style to follow — the one being edited. Each map's
   * evidence counts by how alike its cliff pieces are to this one's
   * (`styleWeights`). Without it, or when it draws too few cliffs, the style
   * is the document's single-row walls (see there).
   */
  readonly style?: SenseGrid | null
}): HeightsSense {
  const vocab = heightsVocabulary(input.tiles, input.grids)
  const weights = styleWeights(input.grids, vocab, input.style ?? null)
  const shapes = [0, 1, 2, 3].map(() => new Map<string, Map<number, number>>())
  const roles = new Map<string, Map<number, number>>()
  const widths = new Map<number, number>()
  const stairsPieces = new Map<string, Map<number, number>>()
  const faces = new Map<number, number>()
  const tall: number[] = []
  let weight = 1
  const count = <K>(m: Map<K, Map<number, number>>, key: K, block: number): void => {
    const row = m.get(key) ?? new Map<number, number>()
    row.set(block, (row.get(block) ?? 0) + weight)
    m.set(key, row)
  }
  const joinPairs = new Map<string, number>()
  const joinCoarse = new Map<string, number>()
  const joinSeen = new Map<string, number>()
  const joinContexts = new Map<string, number>()
  const joinTotals = new Map<string, number>()
  let maps = 0
  let squares = 0
  let unexplained = 0
  for (const [g, grid] of input.grids.entries()) {
    const { width, height, cells } = grid
    const core = inferCore(grid, vocab)
    weight = weights[g]
    let any = false
    for (let i = 0; i < cells.length; i += 1) {
      if (core.kinds[i] === STAIRS) {
        stairsPiece(i, width, height, core.kinds, (key, run) => {
          count(stairsPieces, key, cells[i] & 0x3ff)
          if (key[0] === 'L' || key[0] === 'S') widths.set(run, (widths.get(run) ?? 0) + 1)
          if (key[1] === 'T' || key[1] === 'O') {
            let rows = 1
            while (core.kinds[i + rows * width] === STAIRS) rows += 1
            tall.push(rows)
          }
        })
        continue
      }
      if (core.kinds[i] !== CLIFF) continue
      any = true
      const [jf, jc] = joinTokens(i, width, height, (j) =>
        joinToken(cells[j] & 0x3ff, core.kinds[j], vocab)
      )
      for (let k = 0; k < 8; k += 1) {
        const pf = pairKey(jf, k)
        const pc = pairKey(jc, k)
        joinPairs.set(pf, (joinPairs.get(pf) ?? 0) + weight)
        joinCoarse.set(pc, (joinCoarse.get(pc) ?? 0) + weight)
        joinSeen.set(pc, (joinSeen.get(pc) ?? 0) + 1)
        const tk = `${jc[0]}|${k}`
        joinTotals.set(tk, (joinTotals.get(tk) ?? 0) + weight)
      }
      const ctx = jc.join(',')
      joinContexts.set(ctx, (joinContexts.get(ctx) ?? 0) + 1)
      if (!core.rule[i]) {
        unexplained += 1
        continue
      }
      squares += 1
      const block = cells[i] & 0x3ff
      const keys = shapeKeys(i, width, height, core.levels, core.kinds, core.rule)
      keys.forEach((key, t) => count(shapes[t], key, block))
      count(roles, roleOfShape(keys[3]), block)
      // A south face's rows: cliff squares straight down to open ground.
      const x = i % width
      const y = Math.floor(i / width)
      const above = y > 0 ? core.kinds[i - width] : KEEPER
      if (above === GROUND) {
        let rows = 0
        while (y + rows < height && core.kinds[i + rows * width] === CLIFF) rows += 1
        if (y + rows < height && core.kinds[x + (y + rows) * width] === GROUND)
          faces.set(rows, (faces.get(rows) ?? 0) + 1)
      }
    }
    if (any) maps += 1
  }
  const top = (m: ReadonlyMap<number, number>): number =>
    [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0
  const pieces = new Set<number>()
  for (const table of shapes[1].values()) for (const b of table.keys()) pieces.add(b)
  return {
    ...vocab,
    shapes,
    byRole: new Map([...roles].map(([role, m]) => [role, top(m)])),
    outline: outlinePieces(input.tiles, vocab),
    stairsWidth: top(widths) || 2,
    stairsHeight: Math.max(1, ...tall),
    stairsPieces,
    faceRows: top(faces) || 1,
    variants: groundVariants(pieces, input.tiles),
    seaMaterials: seaMaterialsOf(input.tiles),
    joins: {
      pairs: joinPairs,
      coarse: joinCoarse,
      seen: joinSeen,
      contexts: joinContexts,
      totals: joinTotals
    },
    learnedFrom: { maps, squares, unexplained }
  }
}

/** Materials mostly surfed: more than half their placements are water. */
function seaMaterialsOf(tiles: readonly HeightBlock[]): Set<number> {
  const all = new Map<number, number>()
  const wet = new Map<number, number>()
  for (const t of tiles) {
    all.set(t.material, (all.get(t.material) ?? 0) + t.uses)
    if (t.surf) wet.set(t.material, (wet.get(t.material) ?? 0) + t.uses)
  }
  return new Set([...wet].filter(([m, w]) => w * 2 > all.get(m)!).map(([m]) => m))
}

function outlinePieces(
  tiles: readonly HeightBlock[],
  vocab: HeightsVocabulary
): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const t of [...tiles].sort((a, b) => b.uses - a.uses)) {
    if (!vocab.cliff.has(t.id) || !ROLE_SIDES[t.role]) continue
    const list = out.get(t.role) ?? []
    if (list.length < 4) list.push(t.id)
    out.set(t.role, list)
  }
  return out
}

/** Cliff pieces drawn on a map, block → squares. */
function cliffHistogram(grid: SenseGrid, vocab: HeightsVocabulary): Map<number, number> {
  const out = new Map<number, number>()
  for (const c of grid.cells) {
    const b = c & 0x3ff
    if (vocab.cliff.has(b)) out.set(b, (out.get(b) ?? 0) + 1)
  }
  return out
}

function cosine(a: ReadonlyMap<number, number>, b: ReadonlyMap<number, number>): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (const [k, v] of a) {
    na += v * v
    dot += v * (b.get(k) ?? 0)
  }
  for (const v of b.values()) nb += v * v
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/** Fewer cliff squares than this and a map says nothing about style. */
const STYLE_EVIDENCE = 40

/**
 * How much each map's cliffs count: the likeness of its cliff pieces to the
 * style's (cosine of the two block histograms), to the fourth power, never
 * below 0.01 — so a map drawn the same way outweighs one drawn another way
 * a hundred to one, and the other ways are only a fallback for shapes the
 * style's maps never show. The edited map determines which existing styles
 * receive the most weight.
 *
 * With no edited map to follow (a new one), the style is that of the maps
 * drawn in walls: cliffs a square or two thick, as lines between terraces,
 * selected by measuring the share of cliff blocks in thin edges (`thinShare`).
 */
export function styleWeights(
  grids: readonly SenseGrid[],
  vocab: HeightsVocabulary,
  style: SenseGrid | null
): number[] {
  const hists = grids.map((g) => cliffHistogram(g, vocab))
  const size = (h: ReadonlyMap<number, number>): number =>
    [...h.values()].reduce((a, b) => a + b, 0)
  let reference = style ? cliffHistogram(style, vocab) : new Map<number, number>()
  if (size(reference) < STYLE_EVIDENCE) {
    reference = new Map()
    grids.forEach((g, k) => {
      if (size(hists[k]) < STYLE_EVIDENCE || thinShare(g, vocab) < WALLS) return
      for (const [b, c] of hists[k]) reference.set(b, (reference.get(b) ?? 0) + c)
    })
  }
  if (!reference.size) return grids.map(() => 1)
  return hists.map((h) => Math.max(0.01, cosine(h, reference) ** 4))
}

/** A map drawn in walls has at least this share of its cliff squares thin. */
const WALLS = 0.8

/**
 * The share of a map's cliff squares that are thin: in a run of at most two
 * cliff squares across, up-down or left-right. Lines between terraces are;
 * a field of rock is not.
 */
function thinShare(grid: SenseGrid, vocab: HeightsVocabulary): number {
  const { width, height, cells } = grid
  const isCliff = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && vocab.cliff.has(cells[y * width + x] & 0x3ff)
  let all = 0
  let thin = 0
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      if (!isCliff(x, y)) continue
      all += 1
      const run = (dx: number, dy: number): number => {
        let n = 1
        for (let k = 1; k <= 2 && isCliff(x + dx * k, y + dy * k); k += 1) n += 1
        for (let k = 1; k <= 2 && isCliff(x - dx * k, y - dy * k); k += 1) n += 1
        return n
      }
      if (run(0, 1) <= 2 || run(1, 0) <= 2) thin += 1
    }
  return all ? thin / all : 0
}

/** A stairs square's place in its run: column L M R (S alone), row T M B (O alone). */
function stairsPiece(
  i: number,
  width: number,
  height: number,
  kinds: ArrayLike<number>,
  found: (key: string, run: number) => void
): void {
  const x = i % width
  const y = Math.floor(i / width)
  const is = (xx: number, yy: number): boolean =>
    xx >= 0 && yy >= 0 && xx < width && yy < height && kinds[yy * width + xx] === STAIRS
  let left = 0
  while (is(x - left - 1, y)) left += 1
  let right = 0
  while (is(x + right + 1, y)) right += 1
  const col = left === 0 && right === 0 ? 'S' : left === 0 ? 'L' : right === 0 ? 'R' : 'M'
  const up = is(x, y - 1)
  const down = is(x, y + 1)
  const row = !up && !down ? 'O' : !up ? 'T' : !down ? 'B' : 'M'
  found(col + row, left + right + 1)
}

// ---------------------------------------------------------------------------
// Planning

/** `settleHeights` within reach of the squares that moved; as painted elsewhere. */
function settleNear(
  width: number,
  height: number,
  painted: ArrayLike<number>,
  moved: readonly number[]
): Int16Array {
  const settled = settleHeights(width, height, painted)
  const out = Int16Array.from(painted)
  const R = 4
  for (const i of moved) {
    const x = i % width
    const y = Math.floor(i / width)
    for (let dy = -R; dy <= R; dy += 1)
      for (let dx = -R; dx <= R; dx += 1) {
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && ny >= 0 && nx < width && ny < height)
          out[ny * width + nx] = settled[ny * width + nx]
      }
  }
  return out
}

/**
 * The levels as Heights draws them: no square more than one level above any
 * of its eight neighbours. A drop of two between neighbours becomes two
 * stacked cliffs, so the higher side gives up a square to the step between —
 * the cliff takes the high side, as everywhere. Painted levels go through
 * this before the cliffs are drawn, and it is what `inferHeights` reads
 * back; a Heights view shows these.
 */
export function settleHeights(
  width: number,
  height: number,
  levels: ArrayLike<number>
): Int16Array {
  const out = Int16Array.from(levels)
  // Min-plus distance transform, both diagonal sweeps, until nothing moves.
  for (let changed = true; changed;) {
    changed = false
    for (const [y0, y1, step] of [
      [0, height, 1],
      [height - 1, -1, -1]
    ])
      for (let y = y0; y !== y1; y += step)
        for (let x = step > 0 ? 0 : width - 1; x >= 0 && x < width; x += step) {
          const i = y * width + x
          for (const [dx, dy] of N8) {
            const nx = x + dx
            const ny = y + dy
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
            const v = out[ny * width + nx] + 1
            if (v < out[i]) {
              out[i] = v
              changed = true
            }
          }
        }
  }
  return out
}

/**
 * The cell edits that make a map's cliffs match `levels`.
 *
 * Only what the change reaches is redrawn: squares within three of a changed
 * one, and of those only the ones whose cliff-ness or shape actually changed,
 * so a corner is re-picked when the cliff beside it moved and nothing else
 * is touched. A cliff that recedes leaves the commonest walkable block of the
 * level it now belongs to; stairs stay where a cliff still runs; keepers are
 * never changed. Permissions go through `planPaintPermissions`: cliff pieces
 * are walls, ground is walked on at the level its neighbours stand on.
 */
export function planHeights(
  grid: SenseGrid,
  sense: HeightsSense,
  painted: ArrayLike<number>,
  /** The squares whose level changed; omitted, every square that differs from the inferred levels. */
  changed?: Iterable<number> | null,
  /** A person's answers for this map (`settleSide`). */
  answers: readonly HeightsAnswer[] = []
): HeightsPlan {
  const { width, height, cells } = grid
  const n = width * height
  const cur = inferCore(grid, sense, answers)
  // What moved: the squares painted (or, unsaid, every square whose level
  // differs from what the map reads as).
  const moved = changed
    ? [...changed]
    : [...Array(n).keys()].filter((i) => painted[i] !== cur.levels[i])
  if (!moved.length) return { edits: [], problems: [] }
  // What the inference could not read stays exactly as drawn, unless the
  // stroke itself covers it.
  const locked = lockedSquares(grid, cur)
  for (const i of moved) locked[i] = 0
  // Near what moved, a drop of two becomes two stacked cliffs; elsewhere the
  // map is left as it reads, even where it reads oddly.
  const levels = settleNear(width, height, painted, moved)
  for (let i = 0; i < n; i += 1) if (locked[i]) levels[i] = cur.levels[i]
  for (let i = 0; i < n; i += 1) if (levels[i] !== painted[i]) moved.push(i)
  const kinds = cur.kinds
  const rule = cliffByRule(width, height, levels, kinds)

  const reach = new Uint8Array(n)
  for (const i of moved) {
    const x = i % width
    const y = Math.floor(i / width)
    for (let dy = -3; dy <= 3; dy += 1)
      for (let dx = -3; dx <= 3; dx += 1) {
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) reach[ny * width + nx] = 1
      }
  }

  const blocks = new Map<number, number>()
  const groundOf = groundPicker(grid, sense, levels, kinds, rule)
  for (let i = 0; i < n; i += 1) {
    if (!reach[i] || rule[i] || locked[i]) continue
    if (kinds[i] === CLIFF || kinds[i] === STAIRS) blocks.set(i, groundOf(i))
  }
  const problems: HeightsProblem[] = []
  const unseen: number[] = []
  const close: number[] = []
  const seam: number[] = []
  const own = ownShapes(grid, cur)
  // How well a piece suits the ground outside it, from where the maps put it.
  const fitAt = (i: number): { outside: [number, number][]; fit: (b: number) => number } => {
    const outside: [number, number][] = []
    N8.forEach(([dx, dy], k) => {
      const x = (i % width) + dx
      const y = Math.floor(i / width) + dy
      if (x < 0 || y < 0 || x >= width || y >= height) return
      const j = y * width + x
      if (rule[j] && kinds[j] !== KEEPER) return
      outside.push([k, sense.blockOf(blocks.get(j) ?? cells[j] & 0x3ff)?.material ?? -1])
    })
    return {
      outside,
      // Neutral where the maps put this block against this ground at all;
      // a heavy penalty for each side where they (almost) never do — the
      // sea showing through a rim drawn on grass.
      fit: (b: number): number => {
        let total = 0
        const sides = sense.blockOf(b)?.neighbours
        if (!sides) return 0
        for (const [k, m] of outside) {
          let seen = 0
          let hit = 0
          for (const [mm, c] of sides[k] ?? []) {
            seen += c
            if (mm === m) hit += c
          }
          if (seen && hit < 0.05 * seen) total -= 3
        }
        return total
      }
    }
  }
  // Which squares to draw: cliff now, and either new or with a new shape.
  const picked: number[] = []
  for (let i = 0; i < n; i += 1) {
    if (!reach[i] || !rule[i] || locked[i] || kinds[i] === KEEPER || kinds[i] === STAIRS) continue
    if (kinds[i] === CLIFF && cur.rule[i]) {
      const before = shapeKeys(i, width, height, cur.levels, kinds, cur.rule)
      if (before[0] === shapeKeys(i, width, height, levels, kinds, rule)[0]) continue
    }
    picked.push(i)
  }

  // Each square's candidates: every block its shape has been drawn with, at
  // every scale, and their look-alikes for other ground, each with a prior —
  // finer scales and commoner blocks first, ground that suits.
  const original = (i: number): number => cells[i] & 0x3ff
  // A piece must say what the levels say: an edge piece whose outline puts
  // high ground where the levels have it low would be read back the other
  // way round (`inferHeights` votes with the same roles). A piece with no
  // outline is read as a south face.
  const says = (i: number, b: number): number => {
    const named = ROLE_SIDES[sense.blockOf(b)?.role ?? '']
    const sides = named ?? SOUTH_FACING
    let total = 0
    for (let k = 0; k < 4; k += 1) {
      if (!sides[k]) continue
      const x = (i % width) + N8[k][0]
      const y = Math.floor(i / width) + N8[k][1]
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const j = y * width + x
      const lower = levels[j] < levels[i]
      if (sides[k] < 0 !== lower && !(sides[k] < 0 && rule[j])) total -= (named ? 3 : 1) * SAYS
    }
    return total
  }
  const candidatesOf = (i: number, keep: boolean): Map<number, number> => {
    const keys = shapeKeys(i, width, height, levels, kinds, rule)
    const { fit } = fitAt(i)
    // Backed-off estimate of each block given the shape: the coarsest scale
    // first, each finer scale's counts laid over the coarser estimate (a
    // Dirichlet prior of weight SMOOTH). A shape the map's style has drawn
    // many times decides by itself; one seen once leans on its coarser
    // neighbours. The map's own cliffs are the finest scale of all.
    const SMOOTH = 1
    const tables: (ReadonlyMap<number, number> | undefined)[] = [
      ...[...keys].reverse().map((key, r) => sense.shapes[keys.length - 1 - r]?.get(key)),
      own[1]?.get(keys[1]),
      own[0]?.get(keys[0])
    ]
    const blocks = new Set<number>()
    for (const t of tables) for (const b of t?.keys() ?? []) blocks.add(b)
    for (const b of [...blocks])
      for (const v of sense.variants.get(b) ?? []) if (sense.cliff.has(v.id)) blocks.add(v.id)
    // And the outline's own piece, should the style never draw this edge
    // with one (a hill's north rim on a map of south faces).
    for (const b of sense.outline.get(roleOfShape(keys[3])) ?? []) blocks.add(b)
    if (!blocks.size) blocks.add(pickPiece(keys, sense, own, fit).block)
    if (keep) blocks.add(original(i))
    let p = new Map<number, number>([...blocks].map((b) => [b, 1 / blocks.size]))
    for (const t of tables) {
      if (!t) continue
      let n = 0
      for (const c of t.values()) n += c
      const next = new Map<number, number>()
      for (const b of blocks) next.set(b, ((t.get(b) ?? 0) + SMOOTH * p.get(b)!) / (n + SMOOTH))
      p = next
    }
    // An edge piece that contradicts the levels on two sides would read
    // back as another shape: never, while any candidate says it right.
    const wrongSides = (b: number): number =>
      ROLE_SIDES[sense.blockOf(b)?.role ?? ''] ? Math.round(-says(i, b) / (3 * SAYS)) : 0
    const honest = [...blocks].some((b) => wrongSides(b) === 0)
    // Nor a piece drawn against the sea where there is land (a sea rim's
    // water showing on grass), while a land piece is to hand.
    const { outside } = fitAt(i)
    const seaPiece = (b: number): boolean => {
      const sides = sense.blockOf(b)?.neighbours
      if (!sides) return false
      return outside.some(([k, m]) => {
        const top = sides[k]?.[0]?.[0]
        return top !== undefined && sense.seaMaterials.has(top) && !sense.seaMaterials.has(m)
      })
    }
    const suits = [...blocks].some((b) => !seaPiece(b))
    const prior = new Map<number, number>()
    for (const b of blocks) {
      if (keep && b === original(i)) {
        prior.set(b, Math.log(p.get(b)!) + fit(b) + says(i, b) + 2)
        continue
      }
      if (honest && wrongSides(b) >= 2) continue
      if (suits && seaPiece(b)) continue
      prior.set(b, Math.log(p.get(b)!) + fit(b) + says(i, b))
    }
    if (!prior.size) for (const b of blocks) prior.set(b, Math.log(p.get(b)!) + fit(b) + says(i, b))
    return prior
  }

  // The art as it would be drawn, for the joins.
  const blockNow = (j: number): number => blocks.get(j) ?? original(j)
  const kindNow = (j: number): number => {
    if (!blocks.has(j)) return kinds[j]
    const b = blocks.get(j)!
    return sense.cliff.has(b) ? CLIFF : sense.stairs.has(b) ? STAIRS : GROUND
  }
  const token = (j: number): readonly [string, string] => joinToken(blockNow(j), kindNow(j), sense)
  // Settling tries the same few arrangements over and over; each is scored once.
  const scored = new Map<string, number>()
  const joinValue = (j: number): number => {
    const [f, c] = joinTokens(j, width, height, token)
    const key = f.join(',')
    let value = scored.get(key)
    if (value === undefined) {
      value = joinScore(f, c, sense.joins)
      scored.set(key, value)
    }
    return value
  }
  const around = (i: number): number[] => {
    const out = [i]
    for (const [dx, dy] of N8) {
      const x = (i % width) + dx
      const y = Math.floor(i / width) + dy
      if (x >= 0 && y >= 0 && x < width && y < height) out.push(y * width + x)
    }
    return out
  }
  const local = (i: number): number => {
    let total = 0
    for (const j of around(i)) if (kindNow(j) === CLIFF) total += joinValue(j)
    return total
  }
  const defect = (j: number): boolean =>
    joinDefect(joinTokens(j, width, height, token)[1], sense.joins)

  // Draw every picked square from its best candidate, then let squares and
  // their neighbours settle on joins the maps actually draw (iterated
  // conditional modes). An existing cliff piece the new one cannot join is
  // drawn again too — the edit grows by the fewest squares it needs — at a
  // cost, so the map's own drawing wins whenever it can stay.
  const candidates = new Map<number, Map<number, number>>()
  for (const i of picked) {
    const c = candidatesOf(i, false)
    candidates.set(i, c)
    blocks.set(i, [...c].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0])
  }
  const depth = new Map<number, number>(picked.map((i) => [i, 0]))
  // A square's score reads the joins of its neighbours, which read theirs: a
  // square nothing within two of has changed since it was last settled would
  // settle the same way again, so it is skipped (the result is the same; a
  // drag's preview is not).
  const dirty = new Set<number>(candidates.keys())
  const stir = (i: number): void => {
    const x = i % width
    const y = Math.floor(i / width)
    for (let dy = -2; dy <= 2; dy += 1)
      for (let dx = -2; dx <= 2; dx += 1) {
        const j = (y + dy) * width + x + dx
        if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height && candidates.has(j))
          dirty.add(j)
      }
  }
  for (let round = 0; round < 8; round += 1) {
    let changedAny = false
    for (const [i, options] of candidates) {
      if (!dirty.delete(i)) continue
      const before = blocks.get(i) ?? original(i)
      let best = before
      let bestScore = -Infinity
      for (const [b, prior] of options) {
        blocks.set(i, b)
        const score = prior + JOIN_WEIGHT * local(i)
        if (score > bestScore || (score === bestScore && b < best)) {
          best = b
          bestScore = score
        }
      }
      blocks.set(i, best)
      if (best !== before) {
        changedAny = true
        stir(i)
      }
    }
    // Grow into existing cliff the new pieces cannot join, two squares at most.
    for (const i of [...candidates.keys()]) {
      if ((depth.get(i) ?? 0) >= 2) continue
      for (const j of around(i)) {
        if (candidates.has(j) || locked[j] || kinds[j] !== CLIFF || !rule[j] || !defect(j)) continue
        candidates.set(j, candidatesOf(j, true))
        depth.set(j, (depth.get(i) ?? 0) + 1)
        dirty.add(j)
        changedAny = true
      }
    }
    if (!changedAny) break
  }
  // Rescue: a piece still joined in a way no map draws may be any cliff piece
  // of the document that the levels allow, chosen first for the fewest
  // unvouched joins round it and then by its score — the narrowest shape the
  // document has seen, rather than an invented one.
  const allPieces = [...sense.cliff]
  // The ground round a square does not change while pieces are settled, so
  // neither does its list; and as above, a square nothing near has changed
  // around since it was last looked at is skipped.
  const widened = new Map<number, Map<number, number>>()
  for (const i of candidates.keys()) dirty.add(i)
  for (let round = 0; round < 4; round += 1) {
    let changedAny = false
    for (const [i, options] of candidates) {
      if (!dirty.delete(i)) continue
      if (kindNow(i) !== CLIFF || !around(i).some((j) => kindNow(j) === CLIFF && defect(j)))
        continue
      const before = blocks.get(i) ?? original(i)
      let wide = widened.get(i)
      if (!wide) {
        wide = new Map(options)
        const { fit } = fitAt(i)
        for (const b of allPieces)
          if (!wide.has(b) && says(i, b) === 0) wide.set(b, Math.log(1e-3) + fit(b))
        widened.set(i, wide)
      }
      let best = before
      let bestFaults = Infinity
      let bestScore = -Infinity
      for (const [b, prior] of wide) {
        blocks.set(i, b)
        let faults = 0
        for (const j of around(i)) if (kindNow(j) === CLIFF && defect(j)) faults += 1
        const score = prior + JOIN_WEIGHT * local(i)
        if (faults < bestFaults || (faults === bestFaults && score > bestScore)) {
          best = b
          bestFaults = faults
          bestScore = score
        }
      }
      blocks.set(i, best)
      if (best !== before) {
        changedAny = true
        stir(i)
      }
    }
    if (!changedAny) break
  }
  // An existing piece the settling left as it was is no edit.
  const isPicked = new Set(picked)
  for (const i of candidates.keys())
    if (!isPicked.has(i) && blocks.get(i) === original(i)) blocks.delete(i)

  // Stairs climb what was stacked onto their cliff: a new face directly
  // above or below a crossing becomes more crossing, so a raise beside the
  // stairs never walls them off.
  const runKinds = Uint8Array.from({ length: n }, (_, j) => kindNow(j))
  const grown: number[] = []
  for (let j = 0; j < n; j += 1) {
    // Only stairs that cross a cliff the map already had: a crossing the
    // drawing is being rebuilt around (or a lone decoration) stays as it is.
    if (runKinds[j] !== STAIRS || !rule[j] || !cur.rule[j]) continue
    for (const step of [-width, width]) {
      let k = j + step
      while (k >= 0 && k < n && blocks.has(k) && !locked[k] && runKinds[k] === CLIFF) {
        runKinds[k] = STAIRS
        grown.push(k)
        k += step
      }
    }
  }
  for (const j of [...new Set(grown)]) {
    // The whole column takes its pieces anew: a top piece may now be a middle.
    const x = j % width
    let y = Math.floor(j / width)
    while (y > 0 && runKinds[(y - 1) * width + x] === STAIRS) y -= 1
    for (; y < height && runKinds[y * width + x] === STAIRS; y += 1) {
      const i = y * width + x
      stairsPiece(i, width, height, runKinds, (key) => {
        const table =
          sense.stairsPieces.get(key) ??
          sense.stairsPieces.get(key[0] + 'M') ??
          sense.stairsPieces.get(key[0] + 'O')
        const best = table && [...table].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0]
        if (best !== undefined && best !== original(i)) blocks.set(i, best)
      })
    }
  }

  // Defects: drawn pieces whose join the maps never (or once) draw.
  for (const i of candidates.keys()) {
    if (kindNow(i) !== CLIFF || !defect(i)) continue
    if (around(i).some((j) => locked[j])) {
      seam.push(i)
      continue
    }
    const keys = shapeKeys(i, width, height, levels, kinds, rule)
    // Squeezed between lower and higher ground: two cliffs nearer than the
    // pieces allow. Otherwise only a shape the document does not draw.
    ;(keys[1].includes('l') && keys[1].includes('h') ? close : unseen).push(i)
  }
  // Read the drawing back, as `inferHeights` will: where it reads other
  // levels than were painted, say so rather than hand back a map that lies.
  {
    const drawn = cells.slice()
    for (const [i, b] of blocks) drawn[i] = (drawn[i] & 0xfc00) | b
    const back = inferCore({ width, height, cells: drawn }, sense, answers).levels
    const wrong = new Set<number>()
    for (let i = 0; i < n; i += 1) {
      if (!reach[i] || kinds[i] === KEEPER || locked[i]) continue
      const x = i % width
      for (const j of [x + 1 < width ? i + 1 : -1, i + width < n ? i + width : -1])
        if (
          j >= 0 &&
          reach[j] &&
          kinds[j] !== KEEPER &&
          !locked[j] &&
          back[i] - back[j] !== levels[i] - levels[j]
        ) {
          wrong.add(i)
          wrong.add(j)
        }
    }
    if (wrong.size)
      problems.push({
        kind: 'reads-back-differently',
        squares: [...wrong],
        note: 'the cliffs drawn here read back as other levels than were painted'
      })
  }
  if (seam.length)
    problems.push({
      kind: 'locked-seam',
      squares: seam,
      note: 'joined to a cliff Heights cannot read; settle its side to have it drawn properly'
    })
  if (close.length)
    problems.push({
      kind: 'too-close',
      squares: close,
      note: 'cliffs closer together than any the maps draw; they need a square of ground between them'
    })
  if (unseen.length)
    problems.push({
      kind: 'unseen-shape',
      squares: unseen,
      note: 'pieces joined in a way the maps never draw'
    })
  return { edits: withPermissions(grid, sense, blocks), problems }
}

/**
 * The block for a shape: the most specific scale it has been seen at, the
 * map's own cliffs before the document's. Among the blocks seen there, the
 * one that also suits the ground actually beside it wins (`fit`): the sea
 * cliffs and the grass cliffs share their shapes, and only one of them is
 * drawn against grass.
 */
function pickPiece(
  keys: readonly string[],
  sense: HeightsSense,
  own: readonly ReadonlyMap<string, ReadonlyMap<number, number>>[],
  fit: (block: number) => number
): { block: number; tier: number } {
  const tables: [ReadonlyMap<number, number> | undefined, number][] = [
    [own[0]?.get(keys[0]), 0],
    [own[1]?.get(keys[1]), 1],
    ...keys.map((key, t): [ReadonlyMap<number, number> | undefined, number] => [
      sense.shapes[t]?.get(key),
      t
    ])
  ]
  for (const [table, tier] of tables) {
    if (!table) continue
    let block = -1
    let best = -Infinity
    // Each block seen, and its look-alikes for other ground (the grass rim
    // for a sea rim) at half its count.
    const consider = (b: number, c: number): void => {
      const score = Math.log(c) + fit(b)
      if (score > best || (score === best && b < block)) {
        block = b
        best = score
      }
    }
    for (const [b, c] of table) {
      consider(b, c)
      for (const v of sense.variants.get(b) ?? []) if (v.id !== b) consider(v.id, c / 2)
    }
    return { block, tier }
  }
  const role = roleOfShape(keys[3])
  return {
    block: sense.byRole.get(role) ?? sense.byRole.get('bottom') ?? [...sense.cliff][0] ?? 0,
    tier: keys.length
  }
}

/** Shape → block tables from one map's cliffs, at the two finest scales. */
function ownShapes(grid: SenseGrid, core: Inferred): Map<string, Map<number, number>>[] {
  // Once per reading: every stroke against the same drawing asks again.
  const known = OWN.get(core)
  if (known) return known
  const tables = learnOwnShapes(grid, core)
  OWN.set(core, tables)
  return tables
}
const OWN = new WeakMap<Inferred, Map<string, Map<number, number>>[]>()

function learnOwnShapes(grid: SenseGrid, core: Inferred): Map<string, Map<number, number>>[] {
  const tables = [new Map<string, Map<number, number>>(), new Map<string, Map<number, number>>()]
  for (let i = 0; i < grid.cells.length; i += 1) {
    if (core.kinds[i] !== CLIFF || !core.rule[i]) continue
    const keys = shapeKeys(i, grid.width, grid.height, core.levels, core.kinds, core.rule)
    for (let t = 0; t < 2; t += 1) {
      const row = tables[t].get(keys[t]) ?? new Map<number, number>()
      const b = grid.cells[i] & 0x3ff
      row.set(b, (row.get(b) ?? 0) + 1)
      tables[t].set(keys[t], row)
    }
  }
  return tables
}

/**
 * What a square left by a receding cliff becomes: the commonest walkable
 * land block of its level near it (within three squares), the way grow-fill
 * picks — so a cliff that recedes into a meadow leaves meadow and one beside
 * a path leaves path — then of its level anywhere, then of the map.
 */
function groundPicker(
  grid: SenseGrid,
  sense: HeightsVocabulary,
  levels: ArrayLike<number>,
  kinds: Uint8Array,
  rule: Uint8Array
): (i: number) => number {
  const { width, height } = grid
  const open = (i: number): boolean => kinds[i] === GROUND && !rule[i]
  const land = (b: number): boolean => !sense.blockOf(b)?.surf
  const byLevel = new Map<number, Map<number, number>>()
  const all = new Map<number, number>()
  for (let i = 0; i < grid.cells.length; i += 1) {
    if (!open(i)) continue
    const b = grid.cells[i] & 0x3ff
    if (!land(b)) continue
    const m = byLevel.get(levels[i]) ?? new Map<number, number>()
    m.set(b, (m.get(b) ?? 0) + 1)
    byLevel.set(levels[i], m)
    all.set(b, (all.get(b) ?? 0) + 1)
  }
  const top = (m: Map<number, number> | undefined): number | undefined =>
    m && [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0]
  const fallback = top(all) ?? [...sense.cliff][0] ?? 0
  return (i) => {
    const x = i % width
    const y = Math.floor(i / width)
    const near = new Map<number, number>()
    const wet = new Map<number, number>()
    for (let dy = -3; dy <= 3; dy += 1)
      for (let dx = -3; dx <= 3; dx += 1) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        const j = ny * width + nx
        if (!open(j) || levels[j] !== levels[i]) continue
        const b = grid.cells[j] & 0x3ff
        const into = land(b) ? near : wet
        into.set(b, (into.get(b) ?? 0) + 1)
      }
    // Land when there is any: a cliff beside a river recedes into its bank.
    // A rock out at sea has only sea round it, and leaves sea.
    return top(near) ?? top(wet) ?? top(byLevel.get(levels[i])) ?? fallback
  }
}

/**
 * The map with every cliff piece taken away, each square given the ground
 * a receding cliff leaves (`planHeights`): the benchmark's starting point,
 * and what Heights would draw on if a person flattened everything.
 */
export function clearCliffs(
  grid: SenseGrid,
  sense: HeightsSense,
  levels: ArrayLike<number>
): Uint16Array {
  const kinds = classify(grid, sense)
  const flat = new Uint8Array(kinds.length)
  const groundOf = groundPicker(grid, sense, levels, kinds, flat)
  const cells = grid.cells.slice()
  for (let i = 0; i < cells.length; i += 1)
    if (kinds[i] === CLIFF) cells[i] = (cells[i] & 0xf000) | groundOf(i)
  return cells
}

/** Block edits with walls-only permissions, through `planPaintPermissions`. */
function withPermissions(
  grid: SenseGrid,
  sense: HeightsVocabulary,
  blocks: ReadonlyMap<number, number>
): MaterialEdit[] {
  const painted = [...blocks]
    .filter(([i, b]) => (grid.cells[i] & 0x3ff) !== b)
    .map(([index, metatileId]) => ({ index, metatileId }))
  const permissions = planPaintPermissions({
    width: grid.width,
    height: grid.height,
    cells: grid.cells,
    painted,
    evidenceOf: (b) =>
      sense.cliff.has(b)
        ? { walk: 0, collision: 1 }
        : sense.keeper(b) === false
          ? { walk: 1, collision: 0 }
          : null
  })
  const byIndex = new Map(permissions.map((p) => [p.index, p]))
  return painted.map(({ index, metatileId }) => ({
    index,
    metatileId,
    collision: byIndex.get(index)!.collision,
    elevation: byIndex.get(index)!.elevation
  }))
}

/**
 * Adds stairs at a cliff square, or takes away the stairs there.
 *
 * Stairs run across the cliff as wide as the document's stairs commonly are,
 * centred on the square where the cliff allows, and from the top of the
 * cliff to its foot: every cliff square of each column. Pieces are the
 * document's own, by their place in the run. Taking stairs away redraws the
 * cliff they crossed.
 */
export function planStairs(
  grid: SenseGrid,
  sense: HeightsSense,
  painted: ArrayLike<number>,
  at: number,
  answers: readonly HeightsAnswer[] = []
): HeightsPlan {
  const { width, height, cells } = grid
  const cur = inferCore(grid, sense, answers)
  const kinds = cur.kinds
  const levels = settleNear(width, height, painted, [at])
  const rule = cliffByRule(width, height, levels, kinds)
  const x = at % width
  const y = Math.floor(at / width)
  const blocks = new Map<number, number>()

  if (kinds[at] === STAIRS) {
    const run: number[] = []
    const stack = [at]
    const seen = new Set([at])
    while (stack.length) {
      const i = stack.pop()!
      run.push(i)
      for (let k = 0; k < 4; k += 1) {
        const nx = (i % width) + N8[k][0]
        const ny = Math.floor(i / width) + N8[k][1]
        const j = ny * width + nx
        if (
          nx >= 0 &&
          ny >= 0 &&
          nx < width &&
          ny < height &&
          kinds[j] === STAIRS &&
          !seen.has(j)
        ) {
          seen.add(j)
          stack.push(j)
        }
      }
    }
    const asCliff = kinds.slice()
    for (const i of run) asCliff[i] = CLIFF
    const groundOf = groundPicker(grid, sense, levels, kinds, rule)
    for (const i of run) {
      if (!rule[i]) {
        blocks.set(i, groundOf(i))
        continue
      }
      blocks.set(
        i,
        pickPiece(shapeKeys(i, width, height, levels, asCliff, rule), sense, [], () => 0).block
      )
    }
    return { edits: withPermissions(grid, sense, blocks), problems: [] }
  }

  const nowhere = (note: string): HeightsPlan => ({
    edits: [],
    problems: [{ kind: 'no-stairs-here', squares: [at], note }]
  })
  if (!rule[at] || kinds[at] === KEEPER) return nowhere('stairs go on a cliff')
  // A run across the cliff: the columns either side of the square that are
  // cliff on its row, as many as the document's stairs are wide.
  const w = sense.stairsWidth
  // Every cliff square of a column, up and down from the row. Stairs climb
  // a south face: open ground above, lower open ground below, and no taller
  // than the document's stairs ever are.
  const column = (xx: number): number[] | null => {
    if (xx < 0 || xx >= width) return null
    const cliffAt = (yy: number): boolean =>
      rule[yy * width + xx] === 1 && kinds[yy * width + xx] !== KEEPER
    if (!cliffAt(y)) return null
    let top = y
    while (top > 0 && cliffAt(top - 1)) top -= 1
    let bottom = y
    while (bottom < height - 1 && cliffAt(bottom + 1)) bottom += 1
    if (top === 0 || bottom === height - 1 || bottom - top + 1 > sense.stairsHeight) return null
    const above = (top - 1) * width + xx
    const below = (bottom + 1) * width + xx
    if (kinds[above] === KEEPER || kinds[below] === KEEPER || levels[above] <= levels[below])
      return null
    const out: number[] = []
    for (let yy = top; yy <= bottom; yy += 1) out.push(yy * width + xx)
    return out
  }
  const open = (xx: number): boolean => column(xx) !== null
  let start = -1
  for (let s = x - Math.floor((w - 1) / 2); s >= x - w + 1; s -= 1) {
    let fits = true
    for (let c = 0; c < w; c += 1) if (!open(s + c)) fits = false
    if (fits) {
      start = s
      break
    }
  }
  if (start < 0)
    for (let s = x - Math.floor((w - 1) / 2) + 1; s <= x; s += 1) {
      let fits = true
      for (let c = 0; c < w; c += 1) if (!open(s + c)) fits = false
      if (fits) {
        start = s
        break
      }
    }
  if (start < 0)
    return nowhere(`no run ${w} wide here: stairs climb a south face, not a side or a corner`)
  const runKinds = kinds.slice()
  const placed: number[] = []
  for (let c = 0; c < w; c += 1)
    for (const i of column(start + c)!) {
      runKinds[i] = STAIRS
      placed.push(i)
    }
  for (const i of placed)
    stairsPiece(i, width, height, runKinds, (key) => {
      const table =
        sense.stairsPieces.get(key) ??
        sense.stairsPieces.get(key[0] + 'M') ??
        sense.stairsPieces.get(key[0] + 'O') ??
        [...sense.stairsPieces.values()][0]
      const best = table && [...table].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0]
      if (best !== undefined && best !== (cells[i] & 0x3ff)) blocks.set(i, best)
    })
  if (!blocks.size && !placed.length) return nowhere('the document draws no stairs to learn from')
  return { edits: withPermissions(grid, sense, blocks), problems: [] }
}
