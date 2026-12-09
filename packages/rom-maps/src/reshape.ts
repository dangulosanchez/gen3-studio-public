/**
 * "Fix shape": turns squares drawn with one block of a material into the
 * material's proper pieces — a cliff line drawn with the one "mountain
 * bottom" block becomes bottom runs, faces, corners and inside bends.
 *
 * Three steps. The piece set is found by walking Game Freak's own joins from
 * the block drawn (`derivePieceSet`), and chosen between look-alike sets by
 * which one suits what surrounds the line (`fixShape`). The high side of the
 * line is read from the edge blocks drawn and spread along it
 * (`labelHighSide`). Each square's job then follows from which of its eight
 * neighbours are line or high ground, and takes that set's piece
 * (`reshapeEdge`).
 *
 * Shape inference avoids three shortcuts:
 * - Choosing each square's block by tile-to-tile likelihood alone (swept to a
 *   fixed point): the cliff wandered between look-alike sets and pale plateau
 *   pieces, because the trees round it say nothing about cliffs.
 * - Splitting the map into areas to find the high side: a cliff that runs off
 *   the map or ends in a forest leaves both its sides one area.
 * - Taking the set with the strongest joins from 0x79: that is the water-edge
 *   cliff set (0x182 sits left of 0x79 more often than 0x78).
 */

/** Tile-to-tile adjacency counts: how often `b` sits right of (or below) `a`. */
export interface PairCounts {
  readonly right: ReadonlyMap<number, ReadonlyMap<number, number>>
  readonly down: ReadonlyMap<number, ReadonlyMap<number, number>>
}

/** N S W E NW NE SW SE */
const SIDES: readonly (readonly [number, number])[] = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1]
]

/** The pieces of one edged shape, by job. Any slot may be missing. */
export type PieceSet = Partial<
  Record<
    | 'interior'
    | 'top'
    | 'bottom'
    | 'left'
    | 'right'
    | 'corner-tl'
    | 'corner-tr'
    | 'corner-bl'
    | 'corner-br'
    | 'inner-tl'
    | 'inner-tr'
    | 'inner-bl'
    | 'inner-br',
    number
  >
>

/**
 * The set of pieces a block belongs to, found by walking Game Freak's own joins
 * from it: the bottom-left corner is what sits left of the bottom piece, the
 * left face what sits above that corner, and so on round the shape; an inside
 * bend is what sits where its two runs meet (bottom meeting a right face going
 * down is the bend with low ground at its south-east). Each slot takes only a
 * block whose verified role is that job, so the walk cannot wander into a
 * look-alike set (the water-edge cliffs sit beside 0x79 more often than its own
 * corner does), and only one of the seed's material: a hack's own maps put
 * plain ground beside a cliff corner more often than the cliff's top edge, and
 * trees in its bends.
 */
export function derivePieceSet(
  seed: number,
  seedRole: string,
  pairs: PairCounts,
  roleOf: (block: number) => string,
  /** The first corner to try, by rank; `choosePieceSet` tries a few. */
  cornerRank = 0,
  /** Which blocks may fill a slot: the seed's material for a cliff, walkable for a path. */
  allow: (block: number) => boolean = () => true
): PieceSet {
  type Rel = 'E' | 'W' | 'S' | 'N'
  // `rel` says where `other` sits relative to the block being looked for.
  const count = (x: number, rel: Rel, other: number): number => {
    if (rel === 'E') return pairs.right.get(x)?.get(other) ?? 0
    if (rel === 'W') return pairs.right.get(other)?.get(x) ?? 0
    if (rel === 'S') return pairs.down.get(x)?.get(other) ?? 0
    return pairs.down.get(other)?.get(x) ?? 0
  }
  const universe = new Set<number>()
  for (const [a, row] of pairs.right) for (const b of row.keys()) universe.add(a).add(b)
  for (const [a, row] of pairs.down) for (const b of row.keys()) universe.add(a).add(b)
  const ranked = (role: string, conditions: [Rel, number | undefined][]): number[] => {
    if (conditions.some(([, o]) => o === undefined)) return []
    const scored: [number, number][] = []
    for (const x of universe) {
      if (roleOf(x) !== role || !allow(x)) continue
      let s = 1
      for (const [rel, other] of conditions) s *= count(x, rel, other!)
      if (s > 0) scored.push([s, x])
    }
    return scored.sort((a, b) => b[0] - a[0]).map(([, x]) => x)
  }
  const find = (role: string, conditions: [Rel, number | undefined][]): number | undefined =>
    ranked(role, conditions)[0]
  const set: PieceSet = {}
  if (seedRole === 'bottom') {
    set.bottom = seed
    set['corner-bl'] = ranked('corner-bl', [['E', set.bottom]])[cornerRank]
    set['corner-br'] = ranked('corner-br', [['W', set.bottom]])[cornerRank]
    set.left = find('left', [['S', set['corner-bl']]])
    set.right = find('right', [['S', set['corner-br']]])
    set['corner-tl'] = find('corner-tl', [['S', set.left]])
    set['corner-tr'] = find('corner-tr', [['S', set.right]])
    set.top = find('top', [
      ['W', set['corner-tl']],
      ['E', set['corner-tr']]
    ])
  } else if (seedRole === 'top') {
    set.top = seed
    set['corner-tl'] = ranked('corner-tl', [['E', set.top]])[cornerRank]
    set['corner-tr'] = ranked('corner-tr', [['W', set.top]])[cornerRank]
    set.left = find('left', [['N', set['corner-tl']]])
    set.right = find('right', [['N', set['corner-tr']]])
    set['corner-bl'] = find('corner-bl', [['N', set.left]])
    set['corner-br'] = find('corner-br', [['N', set.right]])
    set.bottom = find('bottom', [
      ['W', set['corner-bl']],
      ['E', set['corner-br']]
    ])
  } else if (seedRole === 'left' || seedRole === 'right') {
    set[seedRole] = seed
    const corner = seedRole === 'left' ? 'corner-bl' : 'corner-br'
    set[corner] = find(corner, [['N', seed]])
    const run = find('bottom', [[seedRole === 'left' ? 'W' : 'E', set[corner]]])
    return run === undefined ? set : derivePieceSet(run, 'bottom', pairs, roleOf, cornerRank, allow)
  }
  set.interior = find('interior', [
    ['N', set.top],
    ['W', set.left]
  ])
  // Inside bends: where the two runs meet. A hack's maps may never show one
  // beside both runs; then beside either, and not a piece already taken.
  const bend = (a: [Rel, number | undefined], b: [Rel, number | undefined]): number | undefined => {
    const both = find('interior', [a, b])
    if (both !== undefined) return both
    const taken = new Set(Object.values(set))
    return [...ranked('interior', [a]), ...ranked('interior', [b])].find((x) => !taken.has(x))
  }
  set['inner-br'] = bend(['E', set.bottom], ['S', set.right])
  set['inner-bl'] = bend(['W', set.bottom], ['S', set.left])
  set['inner-tr'] = bend(['E', set.top], ['N', set.right])
  set['inner-tl'] = bend(['W', set.top], ['N', set.left])
  return set
}

/**
 * Which squares touching a line are high ground (1) and which low (0).
 *
 * The squares touching the line (its strip) are tied together: neighbours on
 * the same side match, squares straight across the line differ. Each connected
 * side is then decided once, by majority, from the edge blocks already drawn —
 * above a "bottom" block is high, left of a "right" face high. A person drawing
 * with one block casts those votes on every square whatever they meant, so a
 * local reading flipped halfway along a line; a whole side cannot. Areas cannot
 * be used instead: a cliff that runs off the map or ends in a forest leaves
 * both of its sides one area. Ties that contradict the others (round the free
 * end of a line, through a gap) are dropped.
 *
 * Steps in the line outvote the drawn blocks: a staircase's high side is north.
 *
 * Ground the line shuts off from the map's border is a hill, whatever the
 * drawn blocks say; a ring drawn with one "bottom" block otherwise reads its
 * top run as a second cliff facing up.
 * ponytail: a closed line is always a hill, never a pit; pits read as hills.
 */
export function labelHighSide(
  width: number,
  height: number,
  blocks: ArrayLike<number>,
  line: ReadonlySet<number>,
  roleOf: (block: number) => string,
  /** The squares whose blocks were drawn; added connectors hold what was there before. */
  drawn: ReadonlySet<number> = line,
  /**
   * Given, the ground straight past each free end of the line is low, so the
   * line ends in its corner pieces — a wall drawn on its own, not the middle
   * of a longer one. It says which blocks carry the line on: past an end that
   * meets one of those (its own cliff), there is no end. Any edge piece
   * counted at first, and on Route 104 the grass's own edges kept the caps off.
   */
  capEnds?: (block: number) => boolean
): Map<number, number> {
  const neighbour = (i: number, k: number): number | null => {
    const x = (i % width) + SIDES[k][0]
    const y = Math.floor(i / width) + SIDES[k][1]
    return x < 0 || y < 0 || x >= width || y >= height ? null : y * width + x
  }
  const strip = new Set<number>()
  for (const i of line)
    for (let k = 0; k < 4; k += 1) {
      const j = neighbour(i, k)
      if (j !== null && !line.has(j)) strip.add(j)
    }

  // Votes from the drawn edge blocks.
  const HIGH_SIDE: Readonly<Record<string, number>> = { bottom: 0, top: 1, right: 2, left: 3 }
  const votes = new Map<number, number>()
  const vote = (j: number | null, v: number): void => {
    if (j === null || line.has(j)) return
    votes.set(j, (votes.get(j) ?? 0) + v)
  }
  for (const i of drawn) {
    const k = HIGH_SIDE[roleOf(blocks[i])]
    if (k === undefined) continue
    vote(neighbour(i, k), 1)
    vote(neighbour(i, k ^ 1), -1)
  }
  // Where the line steps — two bends touching — the high ground is north. Gen 3
  // draws a cliff from the south; a staircase showing its top rim does not
  // exist. Outvotes the flat runs; a lone corner (a hill's outline) is no step.
  const bend = (i: number): boolean => {
    const at = (k: number): boolean => {
      const o = neighbour(i, k)
      return o !== null && line.has(o)
    }
    return Number(at(0)) + Number(at(1)) === 1 && Number(at(2)) + Number(at(3)) === 1
  }
  const STEP = 3
  for (const i of line) {
    if (!bend(i)) continue
    const stepped = [0, 1, 2, 3].some((k) => {
      const o = neighbour(i, k)
      return o !== null && line.has(o) && bend(o)
    })
    if (!stepped) continue
    vote(neighbour(i, 0), STEP)
    vote(neighbour(i, 1), -STEP)
  }

  // Ground the line shuts off from the border: flood in from every edge square.
  const open = new Set<number>()
  const queue: number[] = []
  for (let i = 0; i < width * height; i += 1) {
    const x = i % width
    const y = Math.floor(i / width)
    if ((x === 0 || y === 0 || x === width - 1 || y === height - 1) && !line.has(i)) {
      open.add(i)
      queue.push(i)
    }
  }
  while (queue.length) {
    const i = queue.pop()!
    for (let k = 0; k < 4; k += 1) {
      const j = neighbour(i, k)
      if (j !== null && !line.has(j) && !open.has(j)) {
        open.add(j)
        queue.push(j)
      }
    }
  }
  // The ring round it: line squares with some of it among their eight. Its
  // inside outvotes any drawn block, and so does the outside next to it.
  const SURE = 1000
  for (const i of line)
    for (let k = 0; k < 8; k += 1) {
      const j = neighbour(i, k)
      if (j === null || line.has(j) || open.has(j)) continue
      for (let m = 0; m < 4; m += 1) {
        const o = neighbour(i, m)
        if (o !== null && strip.has(o)) vote(o, open.has(o) ? -SURE : SURE)
      }
      break
    }

  // Each strip square's side relative to its group's root: union-find with parity.
  const parent = new Map<number, number>()
  const parity = new Map<number, number>()
  for (const j of strip) {
    parent.set(j, j)
    parity.set(j, 0)
  }
  const find = (j: number): readonly [number, number] => {
    const path: number[] = []
    let root = j
    while (parent.get(root) !== root) {
      path.push(root)
      root = parent.get(root)!
    }
    let acc = 0
    for (let n = path.length - 1; n >= 0; n -= 1) {
      acc ^= parity.get(path[n])!
      parent.set(path[n], root)
      parity.set(path[n], acc)
    }
    return [root, path.length ? parity.get(j)! : 0]
  }
  const tie = (a: number, b: number, differ: number): void => {
    const [ra, pa] = find(a)
    const [rb, pb] = find(b)
    if (ra === rb) return
    parent.set(ra, rb)
    parity.set(ra, pa ^ pb ^ differ)
  }
  // Straight across the line first: these are certain — except across a dead
  // end, where a stub hanging off another line has the same side both ways.
  const deadEnd = (l: number): boolean => {
    let n = 0
    for (let k = 0; k < 4; k += 1) {
      const o = neighbour(l, k)
      if (o !== null && line.has(o)) n += 1
    }
    return n < 2
  }
  const across = (ends: boolean): void => {
    for (const j of strip)
      for (let k = 0; k < 4; k += 1) {
        const l = neighbour(j, k)
        if (l === null || !line.has(l) || deadEnd(l) !== ends) continue
        const o = neighbour(l, k)
        if (o !== null && strip.has(o)) tie(j, o, 1)
      }
  }
  across(false)
  // Then along each side. Diagonally only round a corner the line does not
  // close: the square behind a staircase's connector touches its side only so.
  for (const j of strip)
    for (let k = 0; k < 8; k += 1) {
      const o = neighbour(j, k)
      if (o === null || !strip.has(o)) continue
      if (
        k >= 4 &&
        line.has(neighbour(j, SIDES[k][0] < 0 ? 2 : 3)!) &&
        line.has(neighbour(j, SIDES[k][1] < 0 ? 0 : 1)!)
      )
        continue
      tie(j, o, 0)
    }
  across(true)

  const total = new Map<number, number>()
  for (const [j, v] of votes) {
    if (!strip.has(j)) continue
    const [root, p] = find(j)
    total.set(root, (total.get(root) ?? 0) + (p ? -v : v))
  }
  const label = new Map<number, number>()
  for (const j of strip) {
    const [root, p] = find(j)
    const t = total.get(root) ?? 0
    if (t !== 0) label.set(j, (t > 0 ? 1 : 0) ^ p)
  }
  // After the sides are settled, not as a vote: the square past an end is
  // tied to both sides, and a sure vote on it turned a whole high side low.
  if (capEnds)
    for (const i of line) {
      const onLine = [0, 1, 2, 3].filter((k) => {
        const o = neighbour(i, k)
        return o !== null && line.has(o)
      })
      if (onLine.length !== 1) continue
      const past = neighbour(i, onLine[0] ^ 1)
      if (past === null || line.has(past) || capEnds(blocks[past])) continue
      label.set(past, 0)
    }
  return label
}

/** What a job falls back to when the set has no piece for it, nearest first. */
const EDGE_FALLBACK: Readonly<Record<string, readonly string[]>> = {
  'strip-h': ['bottom', 'top'],
  'strip-v': ['right', 'left'],
  standalone: ['bottom', 'top'],
  varies: ['interior', 'bottom'],
  'inner-tl': ['interior'],
  'inner-tr': ['interior'],
  'inner-bl': ['interior'],
  'inner-br': ['interior']
}

/**
 * Reshapes a cliff line into one set's pieces.
 *
 * Where the drawing has no valid Gen 3 shape — two squares of the line that
 * touch only at a corner, a one-tile diagonal step — a connecting square is
 * added on the high side, turning it into the staircase of corner and inside
 * bend that Gen 3 can draw. The result may go beyond what was literally drawn;
 * that is the point.
 */
export function reshapeEdge(input: {
  readonly width: number
  readonly height: number
  readonly blocks: ArrayLike<number>
  readonly targets: readonly number[]
  readonly set: PieceSet
  readonly roleOf: (block: number) => string
  readonly roleFromShares: (share: readonly number[]) => string
  /** As `labelHighSide`: free ends take the corner pieces, unless one of these is past them. */
  readonly capEnds?: (block: number) => boolean
}): {
  readonly blocks: Map<number, number>
  readonly added: readonly number[]
  readonly high: ReadonlySet<number>
} {
  const { width, height, set } = input
  const neighbour = (i: number, k: number): number | null => {
    const x = (i % width) + SIDES[k][0]
    const y = Math.floor(i / width) + SIDES[k][1]
    return x < 0 || y < 0 || x >= width || y >= height ? null : y * width + x
  }
  const line = new Set(input.targets)
  let label = labelHighSide(width, height, input.blocks, line, input.roleOf, line, input.capEnds)

  // Close one-tile diagonal steps on the high side.
  const added: number[] = []
  for (const i of [...line]) {
    for (let k = 4; k < 8; k += 1) {
      const j = neighbour(i, k)
      if (j === null || !line.has(j)) continue
      const a = neighbour(i, SIDES[k][0] < 0 ? 2 : 3)! // the square beside i towards j, horizontally
      const b = neighbour(i, SIDES[k][1] < 0 ? 0 : 1)! // and vertically
      if (line.has(a) || line.has(b)) continue
      const pick = label.get(a) === 1 ? a : label.get(b) === 1 ? b : a
      line.add(pick)
      added.push(pick)
    }
  }
  if (added.length)
    label = labelHighSide(
      width,
      height,
      input.blocks,
      line,
      input.roleOf,
      new Set(input.targets),
      input.capEnds
    )

  const isHigh = (j: number | null): number => {
    if (j === null || line.has(j)) return 1
    const l = label.get(j)
    return l === undefined ? -1 : l
  }
  // The ground on top of the hill: what the high side most often already is.
  // A line drawn two thick has squares inside it; they are this ground, not
  // the material's own fill (bare rock in the grass cliff set).
  const ground = new Map<number, number>()
  for (const [j, v] of label)
    if (v === 1 && !line.has(j)) {
      const b = input.blocks[j]
      ground.set(b, (ground.get(b) ?? 0) + 1)
    }
  let plateau = set.interior
  let most = 0
  for (const [b, c] of ground)
    if (c > most) {
      plateau = b
      most = c
    }
  const out = new Map<number, number>()
  for (const i of line) {
    const share = SIDES.map((_, k) => isHigh(neighbour(i, k)))
    // Off the map: the line carries on if it runs that way, and otherwise the
    // ground past the border is the opposite of what is across — a cliff along
    // the bottom row still has its low side.
    for (let k = 0; k < 4; k += 1) {
      if (neighbour(i, k) !== null) continue
      const opposite = neighbour(i, k ^ 1)
      share[k] = opposite === null || line.has(opposite) ? 1 : 1 - (label.get(opposite) ?? 0)
    }
    for (let k = 4; k < 8; k += 1) if (neighbour(i, k) === null) share[k] = -1
    // A corner square nobody labelled: material if both squares beside it are.
    for (let k = 4; k < 8; k += 1) {
      if (share[k] >= 0) continue
      const h = SIDES[k][0] < 0 ? 2 : 3
      const v = SIDES[k][1] < 0 ? 0 : 1
      share[k] = share[h] === 1 && share[v] === 1 ? 1 : 0
    }
    for (let k = 0; k < 4; k += 1) if (share[k] < 0) share[k] = 1
    const role = input.roleFromShares(share)
    // Inside only where the line is two thick: line on all four sides. A T, a
    // free end with high ground round it — no Gen 3 piece; keep the cliff's face.
    const boxed = [0, 1, 2, 3].every((k) => {
      const j = neighbour(i, k)
      return j !== null && line.has(j)
    })
    let block = role === 'interior' ? (boxed ? plateau : set.bottom) : set[role as keyof PieceSet]
    for (const fallback of EDGE_FALLBACK[role] ?? []) block ??= set[fallback as keyof PieceSet]
    if (block !== undefined) out.set(i, block)
  }
  const high = new Set<number>()
  for (const [j, v] of label) if (v === 1) high.add(j)
  return { blocks: out, added, high }
}

/** What "Fix shape" needs to know about blocks. */
export interface ShapeKnowledge {
  readonly pairs: PairCounts
  readonly roleOf: (block: number) => string
  readonly materialOf: (block: number) => number
  /** Per side (N S W E NW NE SW SE): [material, times]. */
  readonly neighboursOf: (
    block: number
  ) => readonly (readonly (readonly [number, number])[])[] | null
  readonly roleFromShares: (share: readonly number[]) => string
}

/**
 * Turns a line drawn with one block into the right pieces of the right set.
 *
 * Candidate sets are derived from the commonest drawn edge block; those that
 * hold every edge block drawn are kept. Each is tried, and the one whose
 * pieces best suit what actually surrounds them wins: the water-edge cliffs
 * and the grass cliffs both join 0x79, but only one of them expects grass
 * beside its corners.
 */
export function fixShape(input: {
  readonly width: number
  readonly height: number
  readonly blocks: ArrayLike<number>
  readonly targets: readonly number[]
  readonly knowledge: ShapeKnowledge
  /** Free ends take the corner pieces (`labelHighSide`). */
  readonly capEnds?: boolean
}): {
  readonly blocks: Map<number, number>
  readonly added: readonly number[]
  readonly set: PieceSet
} | null {
  const { width, height, blocks, targets, knowledge } = input
  const drawn = new Map<number, number>()
  for (const i of targets) drawn.set(blocks[i], (drawn.get(blocks[i]) ?? 0) + 1)
  const EDGE = new Set(['top', 'bottom', 'left', 'right'])
  const edges = [...drawn]
    .filter(([b]) => EDGE.has(knowledge.roleOf(b)))
    .sort((a, b) => b[1] - a[1])
  if (!edges.length) return null
  const seed = edges[0][0]

  const candidates: PieceSet[] = []
  const seen = new Set<string>()
  for (let rank = 0; rank < 4; rank += 1) {
    const set = derivePieceSet(
      seed,
      knowledge.roleOf(seed),
      knowledge.pairs,
      knowledge.roleOf,
      rank,
      (x) => knowledge.materialOf(x) === knowledge.materialOf(seed)
    )
    const key = JSON.stringify(set)
    if (seen.has(key)) continue
    seen.add(key)
    const has = new Set(Object.values(set))
    if (edges.every(([b]) => has.has(b))) candidates.push(set)
  }
  if (!candidates.length) return null

  const fit = (result: ReturnType<typeof reshapeEdge>): number => {
    const line = new Set([...targets, ...result.added])
    let total = 0
    for (const [i, piece] of result.blocks) {
      const sides = knowledge.neighboursOf(piece)
      if (!sides) continue
      for (let k = 0; k < 4; k += 1) {
        const x = (i % width) + SIDES[k][0]
        const y = Math.floor(i / width) + SIDES[k][1]
        if (x < 0 || y < 0 || x >= width || y >= height) continue
        const j = y * width + x
        if (line.has(j)) continue
        const m = knowledge.materialOf(blocks[j])
        let seenCount = 0
        let hit = 0
        for (const [mm, c] of sides[k] ?? []) {
          seenCount += c
          if (mm === m) hit = c
        }
        total += Math.log((hit + 0.5) / (seenCount + 5))
      }
    }
    return total
  }

  let best: { blocks: Map<number, number>; added: readonly number[]; set: PieceSet } | null = null
  let bestFit = -Infinity
  for (const set of candidates) {
    const result = reshapeEdge({
      width,
      height,
      blocks,
      targets,
      set,
      roleOf: knowledge.roleOf,
      roleFromShares: knowledge.roleFromShares,
      capEnds: input.capEnds
        ? (b: number) => knowledge.materialOf(b) === knowledge.materialOf(seed)
        : undefined
    })
    const f = fit(result)
    if (f > bestFit) {
      bestFit = f
      best = { blocks: result.blocks, added: result.added, set }
    }
  }
  return best
}
