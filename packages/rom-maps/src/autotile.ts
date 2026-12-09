/**
 * What the brush needs of a block: who it is, how common, what it is usually
 * given, and what sits beside it. `AutotileBlock` and the renderer's contract copy
 * both fit.
 */
export interface AutotileBlock {
  readonly id: number
  readonly material: number
  readonly uses: number
  readonly collision: number
  readonly elevation: number
  readonly neighbours: readonly (readonly (readonly [number, number])[])[]
  /** Its job in its material, and what a player can do there (see `SenseTile`). */
  readonly role: string
  readonly tag: string
  /** Water a player surfs on; absent reads as land (see `SenseTile.surf`). */
  readonly surf?: boolean
}

export interface AutotileSense {
  readonly materials: readonly unknown[]
  readonly tiles: readonly AutotileBlock[]
  /** As `TileSense.contexts`. Optional, like `pairs`. */
  readonly contexts?: readonly (readonly [number, number, number])[]
  /**
   * Block-to-block joins, as `TileSense.pairs`: [left, right, times] and
   * [above, below, times]. Optional: without them a square is picked from its
   * neighbours' materials alone, as before either existed.
   */
  readonly pairs?: {
    readonly right: readonly (readonly [number, number, number])[]
    readonly down: readonly (readonly [number, number, number])[]
  }
}

/**
 * Picks the block a square of a material should hold, from what surrounds it.
 *
 * Every block of the material is scored by how often Game Freak's maps place
 * it against neighbours like these (its `neighbours` tallies, side by side)
 * and by how common it is — the likeliest block given the eight materials
 * around the square. A beach edge facing water and one facing grass are
 * different blocks with the same job, and this is what tells them apart.
 *
 * Two more things are scored, both learned from the same maps:
 *
 * - **The shape round the square, whole** (`contexts`): which of its eight
 *   neighbours are its own material, read as one pattern rather than eight
 *   separate sides.
 * - **The exact blocks across its four sides** (`pairs`), where they are
 *   known. Trees and cliffs are where this matters: 468 and 469 are the two
 *   halves of one tree, a cliff's rim runs on in the set it started in, and
 *   the material says neither.
 *
 * Because the blocks beside a painted square are themselves being painted, a
 * stroke is decided surest-first (`planMaterialPaint`), and a material whose
 * things are two squares wide is painted in whole things (`wholeColumns`).
 *
 * Measured by reconstruction on every retail outdoor map (each material's
 * squares thrown away and painted back in one stroke; `autotile.rom.test.ts`
 * has every material): 74.1% → 83.7% of squares come back as the exact block
 * Game Freak drew. Big trees 39% → 87%, small trees 56% → 67%, mountains
 * 47% → 59%; no material fell by more than half a point. Mending a 6×6 hole
 * cut into a forest or hillside: big trees 26% → 88%, small trees 40% → 93%,
 * mountains 45% → 58%. What holds mountains and small trees down is not the
 * picker: a hill's inner terraces are drawn inside one material, so nothing
 * round a square says where they run, and 198 and 199 are one tree drawn two
 * ways, 1920 to 1668 in the open. The most any rule reading the eight
 * neighbours' materials and the four blocks across could score, fitted to
 * these very maps, is 64% for mountains and 69% for small trees.
 *
 * Tried and measured worse: deciding the square's job (edge, corner) first and
 * scoring only blocks with that job — 53.5%. A rock sitting on the ocean is a
 * different material, but the water beside it keeps its plain block; the job
 * rule drew a shore round every rock. Squares two away (a cliff face is two
 * tall): +1.3 points on mountains, worse on trees, not worth a wider reading.
 * A plateau's inside forced to its commonest block: worse everywhere once
 * the stroke was decided surest-first.
 */

/** Weight of how common a block is against how well it fits; 2 scored best (73.4% vs 71.7% at 1). */
const PRIOR = 2
/**
 * Weight of the exact neighbour material against the same-or-not back-off.
 * Reconstruction: 1 (no back-off) 73.4%, 0.9 74.2%, 0.7 74.1%, 0.5 73.9%.
 */
const BACKOFF = 0.9
/**
 * Weight of the blocks across, and their smoothing. Reconstruction, overall:
 * 0.7 80.7%, 1 81.6%, 1.5 81.9%, 2 82.1%, 3 81.4% (before whole things).
 */
const EXACT = 2
const ALPHA = 2
/** Weight of the whole shape, and its smoothing: 0.25 81.2%, 0.5 81.6%, 1 81.3%. */
const CONTEXT = 0.5
const CONTEXT_PRIOR = 1
/** Share of a material's side-by-side joins that must alternate for it to be two-wide. */
const TWO_WIDE = 0.9
/** Passes over a decided stroke, each square re-picked against the final blocks round it. */
const SWEEPS = 4

export interface Autotiler {
  /** The material a block belongs to in this tileset, or -1. */
  readonly materialOf: (metatileId: number) => number
  /**
   * The block for a square of `material`, given its eight neighbours' materials
   * (N S W E NW NE SW SE) in this tileset's numbering: -1 for anything else,
   * null off the map.
   */
  readonly pick: (
    material: number,
    neighbours: readonly (number | null)[],
    /** The blocks across N S W E where known; null for a square still being picked. */
    blocks?: readonly (number | null)[],
    /** For a two-wide material: which half this square is (see `half`). */
    column?: 0 | 1
  ) => AutotileBlock | null
  readonly tile: (metatileId: number) => AutotileBlock | undefined
  /** `pick`, and how far ahead of the runner-up it scored (log odds; Infinity when alone). */
  readonly rank: (
    material: number,
    neighbours: readonly (number | null)[],
    blocks?: readonly (number | null)[],
    column?: 0 | 1
  ) => { readonly best: AutotileBlock | null; readonly margin: number }
  /** Whether a material's things are two squares wide (the big trees). */
  readonly twoWide: (material: number) => boolean
  /** For a two-wide material, whether its columns are an odd number of rows tall (trees) or even (boulders); null when unknown. */
  readonly oddTall: (material: number) => boolean | null
  /** Which half of a two-wide thing a block is — 0 left, 1 right — or null. */
  readonly half: (metatileId: number) => 0 | 1 | null
}

export function makeAutotiler(sense: AutotileSense): Autotiler {
  const byId = new Map(sense.tiles.map((t) => [t.id, t]))
  const byMaterial = new Map<number, AutotileBlock[]>()
  for (const tile of sense.tiles) {
    const list = byMaterial.get(tile.material) ?? []
    list.push(tile)
    byMaterial.set(tile.material, list)
  }
  // A material mostly walked on paints only blocks a player can walk on. Paths
  // sit beside fences, signs and flowerbeds, so a learned path material holds
  // them too — retail "Ground details" is 35 blocks, 28 of them blocked — and
  // the likeliest block for a path's edge was sometimes a fence. Measured by
  // use, not by count: a few common path pieces outweigh many rare fences.
  for (const [material, list] of byMaterial) {
    const open = list.filter((t) => t.collision === 0 && t.tag === '')
    const used = (ts: readonly AutotileBlock[]): number => ts.reduce((n, t) => n + t.uses, 0)
    if (open.length && used(open) * 2 >= used(list)) byMaterial.set(material, open)
  }
  const distinct = Math.max(2, sense.materials.length + 1)

  // Per block and side (N S W E): which block sits across, and how often; and
  // the same summed by that block's material.
  const joins = [0, 1, 2, 3].map(() => new Map<number, Map<number, number>>())
  const joinTotals = [0, 1, 2, 3].map(() => new Map<number, Map<number, number>>())
  const materialUses = new Map<number, number>()
  for (const t of sense.tiles)
    materialUses.set(t.material, (materialUses.get(t.material) ?? 0) + t.uses)
  const join = (k: number, a: number, b: number, n: number): void => {
    const row = joins[k].get(a) ?? new Map<number, number>()
    row.set(b, n)
    joins[k].set(a, row)
    const mb = byId.get(b)?.material ?? -1
    const totals = joinTotals[k].get(a) ?? new Map<number, number>()
    totals.set(mb, (totals.get(mb) ?? 0) + n)
    joinTotals[k].set(a, totals)
  }
  for (const [a, b, n] of sense.pairs?.down ?? []) {
    join(1, a, b, n)
    join(0, b, a, n)
  }
  for (const [a, b, n] of sense.pairs?.right ?? []) {
    join(3, a, b, n)
    join(2, b, a, n)
  }

  // Placements by block and shape mask, and by mask within each material.
  const context = new Map<number, number>()
  const contextTotal = new Map<number, number>()
  for (const [id, mask, n] of sense.contexts ?? []) {
    const m = byId.get(id)?.material ?? -1
    context.set(id * 256 + mask, n)
    contextTotal.set(m * 256 + mask, (contextTotal.get(m * 256 + mask) ?? 0) + n)
  }
  const maskOf = (material: number, neighbours: readonly (number | null)[]): number => {
    let mask = 0
    for (let k = 0; k < 8; k += 1)
      if (neighbours[k] === null || neighbours[k] === material) mask |= 1 << k
    return mask
  }

  const score = (
    tile: AutotileBlock,
    neighbours: readonly (number | null)[],
    blocks?: readonly (number | null)[]
  ): number => {
    let total = PRIOR * Math.log(tile.uses + 1)
    if (context.size) {
      const mask = maskOf(tile.material, neighbours)
      const q = tile.uses / (materialUses.get(tile.material) || 1)
      const n = context.get(tile.id * 256 + mask) ?? 0
      const all = contextTotal.get(tile.material * 256 + mask) ?? 0
      total += CONTEXT * Math.log((n + CONTEXT_PRIOR * q) / (all + CONTEXT_PRIOR) / q)
    }
    for (let k = 0; k < 8; k += 1) {
      const n = neighbours[k]
      if (n === null) continue
      let seen = 0
      let hit = 0
      let same = 0
      for (const [m, c] of tile.neighbours[k] ?? []) {
        seen += c
        if (m === n) hit = c
        if (m === tile.material) same = c
      }
      // Backed off to "same material or not" on this side: a corner always has
      // something else above it, whatever that something is, so a tree there
      // — rare beside any path block — still reads as an open side.
      const exact = (hit + 0.5) / (seen + 0.5 * distinct)
      const shareSame = seen ? same / seen : 0.5
      const coarse = n === tile.material ? shareSame : (1 - shareSame) / (distinct - 1)
      total += Math.log(BACKOFF * exact + (1 - BACKOFF) * coarse + 1e-6)
    }
    for (let k = 0; blocks && k < 4; k += 1) {
      const b = blocks[k]
      const other = b === null || b === undefined ? undefined : byId.get(b)
      if (!other) continue
      const hit = joins[k].get(tile.id)?.get(other.id) ?? 0
      const seen = joinTotals[k].get(tile.id)?.get(other.material) ?? 0
      const share = other.uses / (materialUses.get(other.material) || 1)
      total += EXACT * Math.log((hit + ALPHA * share) / (seen + ALPHA))
    }
    return total
  }

  const rank = (
    material: number,
    neighbours: readonly (number | null)[],
    across?: readonly (number | null)[],
    column?: 0 | 1
  ): { readonly best: AutotileBlock | null; readonly margin: number } => {
    const all = byMaterial.get(material)
    const blocks =
      column === undefined ? all : all?.filter((t) => (halves.get(t.id) ?? column) === column)
    if (!blocks?.length) return { best: null, margin: 0 }
    let best = blocks[0]
    let bestScore = score(best, neighbours, across)
    let second = -Infinity
    for (const candidate of blocks.slice(1)) {
      const s = score(candidate, neighbours, across)
      if (s > bestScore) {
        second = bestScore
        best = candidate
        bestScore = s
      } else if (s > second) second = s
    }
    return { best, margin: bestScore - second }
  }
  const pick = (
    material: number,
    neighbours: readonly (number | null)[],
    across?: readonly (number | null)[],
    column?: 0 | 1
  ): AutotileBlock | null => rank(material, neighbours, across, column).best

  // Which half of a two-wide thing each block is. Within a material the
  // side-by-side joins are 2-coloured — a block's partner across is the other
  // colour — and the material is two-wide when nearly all its joins agree: the
  // big trees' 468 469 468 469 do, a rock top beside itself does not. The
  // colour that more often has another material to its west is the left half.
  const open = (t: AutotileBlock, k: number): number =>
    (t.neighbours[k] ?? []).reduce((n, [m, c]) => n + (m === t.material ? 0 : c), 0)
  const twoColour = (
    list: readonly (readonly [number, number, number])[],
    before: number
  ): Map<number, 0 | 1> => {
    const out = new Map<number, 0 | 1>()
    const parent = new Map<number, number>()
    const parity = new Map<number, number>()
    const find = (x: number): [number, number] => {
      if (!parent.has(x)) {
        parent.set(x, x)
        parity.set(x, 0)
      }
      let p = 0
      let r = x
      while (parent.get(r) !== r) {
        p ^= parity.get(r)!
        r = parent.get(r)!
      }
      return [r, p]
    }
    const byMat = new Map<number, (readonly [number, number, number])[]>()
    for (const e of list) {
      const m = byId.get(e[0])?.material
      if (m === undefined || m !== byId.get(e[1])?.material) continue
      byMat.set(m, [...(byMat.get(m) ?? []), e])
    }
    for (const edges of byMat.values()) {
      let agree = 0
      let all = 0
      for (const [x, y, n] of [...edges].sort((p, q) => q[2] - p[2])) {
        all += n
        const [rx, px] = find(x)
        const [ry, py] = find(y)
        if (rx !== ry) {
          parent.set(rx, ry)
          parity.set(rx, px ^ py ^ 1)
          agree += n
        } else if (px !== py) agree += n
      }
      if (agree < TWO_WIDE * all) continue
      const lead = [0, 0]
      const members = new Set(edges.flatMap(([x, y]) => [x, y]))
      for (const id of members) {
        const t = byId.get(id)!
        lead[find(id)[1]] += open(t, before) - open(t, before + 1)
      }
      const first = lead[0] >= lead[1] ? 0 : 1
      for (const id of members) out.set(id, find(id)[1] === first ? 0 : 1)
    }
    return out
  }
  const halves = twoColour(sense.pairs?.right ?? [], 2)
  const twoWide = new Set([...halves.keys()].map((id) => byId.get(id)!.material))
  // Top to bottom the same colouring says how tall a two-wide thing is. A
  // boulder's top row and bottom row are different colours, so it is an even
  // number of rows; a forest's canopy tops and trunks are the same colour
  // (462, then 468 and 476 by turns, then 468 over the 484 trunk), so it is
  // odd, and at least three.
  const rows = twoColour(sense.pairs?.down ?? [], 0)
  const oddTall = new Map<number, boolean>()
  for (const m of twoWide) {
    const tops = [0, 0]
    const bottoms = [0, 0]
    for (const [id, r] of rows) {
      const t = byId.get(id)!
      if (t.material !== m) continue
      tops[r] += open(t, 0)
      bottoms[r] += open(t, 1)
    }
    if (tops[0] + tops[1] === 0) continue
    oddTall.set(m, tops[0] >= tops[1] === bottoms[0] >= bottoms[1])
  }

  return {
    materialOf: (id) => byId.get(id)?.material ?? -1,
    pick,
    rank,
    half: (id) => halves.get(id) ?? null,
    twoWide: (m) => twoWide.has(m),
    oddTall: (m) => oddTall.get(m) ?? null,
    tile: (id) => byId.get(id)
  }
}

/** N S W E NW NE SW SE, matching `AutotileBlock.neighbours`. */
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
export interface MaterialEdit {
  readonly index: number
  readonly metatileId: number
  readonly collision: number
  readonly elevation: number
}

/**
 * Paints `material` over `painted` squares and settles the edges.
 *
 * Painted squares get the material's likeliest block for what will surround
 * them. A square beside the paint is re-picked only when its shape changed:
 * one of the same material always (a brush drag paints one square at a time,
 * and the first square's "stands alone" block must become an end or an edge
 * as the stroke grows); one of another material only when paint covered a
 * square that was its own material. Everything else around a stroke keeps its
 * art. An earlier rule — redraw any neighbour whose block is rarely seen beside
 * the new material — cut a tree in half next to a new sand path: trees beside
 * sand are rare in the corpus, and trees are what the picker is weakest at.
 * And a neighbour with a gameplay tag is never repainted: on Route 101 the
 * shape rule alone turned the ledge under a new path into grass. Neighbours
 * keep their own material; only their block changes, picked against the
 * blocks round it and keeping its half of a tree. Each written block takes the
 * collision and elevation it is most often given.
 *
 * The painted squares are decided surest-first, each against the blocks
 * already settled round it, then swept again against the final ones. In
 * raster order every square was picked before most of its neighbours and a
 * forest came out as one block repeated; from the outside in, a plateau's
 * inside bend took the inner-terrace rim (123) and dragged 124s along the top
 * edge after it. Fresh paint of a two-wide material is first widened to whole
 * things (`wholeColumns`), so the stroke may write squares beside the ones
 * touched: never half a tree.
 */
export function planMaterialPaint(input: {
  readonly width: number
  readonly height: number
  /** The grid as shown, unapplied paint included. */
  readonly cells: Uint16Array
  readonly painted: readonly number[]
  readonly material: number
  readonly tiler: Autotiler
}): MaterialEdit[] {
  const { width, height, cells, material, tiler } = input
  const blockAt = (i: number): number => cells[i] & 0x3ff
  const columns = tiler.twoWide(material) ? wholeColumns(input, blockAt) : null
  const painted = new Set(
    columns
      ? [
          ...input.painted.filter((i) => tiler.materialOf(blockAt(i)) === material),
          ...columns.keys()
        ]
      : input.painted
  )
  const materialAt = (i: number): number =>
    painted.has(i) ? material : tiler.materialOf(blockAt(i))
  const neighbourOf = (i: number, k: number): number | null => {
    const x = (i % width) + SIDES[k][0]
    const y = Math.floor(i / width) + SIDES[k][1]
    return x < 0 || y < 0 || x >= width || y >= height ? null : y * width + x
  }
  const around = (i: number): (number | null)[] =>
    SIDES.map((_, k) => {
      const j = neighbourOf(i, k)
      return j === null ? null : materialAt(j)
    })
  const edit = (i: number, tile: AutotileBlock): MaterialEdit => ({
    index: i,
    metatileId: tile.id,
    collision: tile.collision,
    elevation: tile.elevation
  })

  const chosen = new Map<number, AutotileBlock>()
  const across = (i: number): (number | null)[] =>
    [0, 1, 2, 3].map((k) => {
      const j = neighbourOf(i, k)
      if (j === null) return null
      return painted.has(j) ? (chosen.get(j)?.id ?? null) : blockAt(j)
    })
  // Surest first: every square is ranked against what is already decided round
  // it, the one furthest ahead of its runner-up is settled, and its neighbours
  // are ranked again. A rim facing open grass is sure of itself and sets the
  // piece set before a bend, which could go either way, is reached.
  const heap: [number, number, number][] = []
  const version = new Map<number, number>()
  const push = (i: number): void => {
    const v = (version.get(i) ?? 0) + 1
    version.set(i, v)
    const { margin } = tiler.rank(material, around(i), across(i), columns?.get(i))
    heap.push([margin, i, v])
    let c = heap.length - 1
    while (c > 0) {
      const p = (c - 1) >> 1
      if (heap[p][0] >= heap[c][0]) break
      ;[heap[p], heap[c]] = [heap[c], heap[p]]
      c = p
    }
  }
  const pop = (): [number, number, number] => {
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      let c = 0
      for (;;) {
        const l = 2 * c + 1
        const r = l + 1
        let m = c
        if (l < heap.length && heap[l][0] > heap[m][0]) m = l
        if (r < heap.length && heap[r][0] > heap[m][0]) m = r
        if (m === c) break
        ;[heap[m], heap[c]] = [heap[c], heap[m]]
        c = m
      }
    }
    return top
  }
  // ponytail: every decision re-ranks its four neighbours against every block
  // of the material — about 0.2 ms a square for mountains (a 30×20 stroke is
  // ~110 ms, re-planned on each square of a drag). Rank only blocks seen in
  // the square's shape mask if drags of whole hillsides start to lag.
  for (const i of painted) push(i)
  while (heap.length) {
    const [, i, v] = pop()
    if (version.get(i) !== v || chosen.has(i)) continue
    const tile = tiler.pick(material, around(i), across(i), columns?.get(i))
    if (!tile) continue
    chosen.set(i, tile)
    for (let k = 0; k < 4; k += 1) {
      const j = neighbourOf(i, k)
      if (j !== null && painted.has(j) && !chosen.has(j)) push(j)
    }
  }
  // Then swept: each square re-picked against the final blocks round it, and
  // after the first pass only those beside a square that changed.
  let due: Iterable<number> = painted
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    const next = new Set<number>()
    for (const i of due) {
      const tile = tiler.pick(material, around(i), across(i), columns?.get(i))
      if (!tile || tile === chosen.get(i)) continue
      chosen.set(i, tile)
      for (let k = 0; k < 4; k += 1) {
        const j = neighbourOf(i, k)
        if (j !== null && painted.has(j)) next.add(j)
      }
    }
    if (!next.size) break
    due = next
  }
  const edits: MaterialEdit[] = []
  for (const [i, tile] of chosen) edits.push(edit(i, tile))

  const ring = new Set<number>()
  for (const i of painted) {
    for (let k = 0; k < 8; k += 1) {
      const j = neighbourOf(i, k)
      if (j !== null && !painted.has(j)) ring.add(j)
    }
  }
  for (const j of ring) {
    const own = materialAt(j)
    const current = tiler.tile(blockAt(j))
    if (own < 0 || !current) continue
    // A neighbour of another material is redrawn only when its shape changed:
    // a side that was its own material is now the painted one (grass painted
    // over part of a path leaves the path's squares beside it without their
    // path). One that merely has something new beside it — a tree next to new
    // sand, where there was grass — keeps its block: what it faces was
    // already something else.
    let changed = own === material
    for (let k = 0; k < 8 && !changed; k += 1) {
      const n = neighbourOf(j, k)
      if (n !== null && painted.has(n) && tiler.materialOf(blockAt(n)) === own) changed = true
    }
    if (!changed) continue
    // Never repaint a ledge, door or other block a player acts on: it was put
    // there on purpose, and "Ground details" files a ledge beside the grass
    // a stroke covers.
    if (current.tag) continue
    // A tree beside new trees is picked against the blocks round it too, and
    // keeps its half. Nothing else is: a path square beside a stroke, read
    // against blocks the stroke is about to replace, swapped grass for grass
    // on Route 101 and turned a one-square drag's top edge into a corner.
    const tree = own === material && tiler.twoWide(own)
    const tile = tiler.pick(
      own,
      around(j),
      tree ? across(j) : undefined,
      tree ? (tiler.half(current.id) ?? undefined) : undefined
    )
    if (!tile || tile.id === current.id) continue
    // Another material's block changes only when its job does — a path square
    // that becomes an edge once grass covers its neighbour — not to trade one
    // grass for another.
    if (own !== material && tile.role === current.role) continue
    edits.push(edit(j, tile))
  }
  return edits
}

/**
 * The fresh squares of a stroke of a two-wide material (the big trees),
 * widened to whole things:
 * each square, the column it falls in (0 left half, 1 right) and its partner
 * beside it. Columns line up with the trees already touching each connected
 * piece of the stroke; with none, with the piece's own shape — the parity that
 * leaves fewest of its squares without a partner inside it, then the one most
 * of its rows start on. A square whose partner is neither painted nor open
 * ground (off the map, a ledge, a house wall, water) is dropped: half a tree is
 * never drawn, and a forest never paints over a building. Columns are made a
 * whole number of things tall too (see below), growing onto open ground only.
 *
 * Measured by clearing every connected forest on the retail outdoor maps and
 * painting it back in one stroke (`autotile.rom.test.ts`, "forest repaint"):
 * 70.5% → 77.0% of squares back as Game Freak's block, squares written outside
 * the forest 833 → 382 (76.7% and 363 with the app's reading of the tileset,
 * which knows water and buildings' behaviours). Before, any tree within two squares voted on the
 * columns, so a forest one square from a separate copse could come out a
 * column off from end to end; and a partner was refused only on a ledge or a
 * door, so Route 104's forest painted trees over the Pretty Petal shop's wall
 * and the pond's bank.
 */
function wholeColumns(
  input: {
    readonly width: number
    readonly height: number
    readonly painted: readonly number[]
    readonly material: number
    readonly tiler: Autotiler
  },
  blockAt: (i: number) => number
): Map<number, 0 | 1> {
  const { width, height, material, tiler } = input
  // Only fresh paint is shaped: squares already of the material are whole
  // things already, and the stroke lines up with them instead.
  const painted = new Set(input.painted.filter((i) => tiler.materialOf(blockAt(i)) !== material))
  // Where a tree may grow beyond the stroke: walkable plain ground.
  const ground = (i: number): boolean => {
    if (i < 0 || i >= width * height) return false
    const t = tiler.tile(blockAt(i))
    return t !== undefined && t.collision === 0 && !t.tag && !t.surf
  }
  // The partner a square takes at a parity, or null when it cannot have one.
  const partnerOf = (i: number, l: number): number | null => {
    const x = i % width
    const p = x % 2 === l ? x + 1 : x - 1
    if (p < 0 || p >= width) return null
    const j = i - x + p
    return painted.has(j) || tiler.materialOf(blockAt(j)) === material || ground(j) ? j : null
  }
  const out = new Map<number, 0 | 1>()
  const seen = new Set<number>()
  for (const start of painted) {
    if (seen.has(start)) continue
    const piece: number[] = []
    const queue = [start]
    seen.add(start)
    while (queue.length) {
      const i = queue.pop()!
      piece.push(i)
      for (const j of [i - width, i + width, i % width ? i - 1 : -1, (i + 1) % width ? i + 1 : -1])
        if (j >= 0 && j < width * height && painted.has(j) && !seen.has(j)) {
          seen.add(j)
          queue.push(j)
        }
    }
    // Votes for which parity of x is a left half: the two-wide blocks already
    // beside the piece.
    const votes = [0, 0]
    for (const i of piece) {
      const x = i % width
      for (const [nx, j] of [
        [x, i - width],
        [x, i + width],
        [x - 1, i - 1],
        [x + 1, i + 1]
      ]) {
        if (nx < 0 || nx >= width || j < 0 || j >= width * height) continue
        if (painted.has(j) || tiler.materialOf(blockAt(j)) !== material) continue
        const h = tiler.half(blockAt(j))
        if (h !== null) votes[(nx + h) % 2] += 1
      }
    }
    // None: the parity that leaves fewer squares without their partner.
    if (!votes[0] && !votes[1]) {
      const inPiece = new Set(piece)
      const alone = (left: number): number =>
        piece.filter((i) => {
          const x = i % width
          const partner = x % 2 === left ? x + 1 : x - 1
          return partner < 0 || partner >= width || !inPiece.has(i - x + partner)
        }).length
      votes[0] = alone(1)
      votes[1] = alone(0)
      if (votes[0] === votes[1]) votes[0] = votes[1] = 0
    }
    // Still none: where its rows start.
    if (!votes[0] && !votes[1])
      for (const i of piece) if (!painted.has(i - 1) || i % width === 0) votes[(i % width) % 2] += 1
    const left = votes[1] > votes[0] ? 1 : 0
    for (const i of piece) {
      const j = partnerOf(i, left)
      if (j === null) continue
      const column: 0 | 1 = (i % width) % 2 === left ? 0 : 1
      out.set(i, column)
      out.set(j, column === 0 ? 1 : 0)
    }
  }
  // Nor part of one top to bottom: a column is as many rows as the material's
  // things take (`oddTall`) — a forest odd and at least three, a boulder even.
  // A run the stroke leaves short is lengthened downwards, upwards where the
  // map or something not ground stops it; both halves of a tree the same.
  //
  // Tried and dropped: lining every column of a stroke up on the same rows,
  // so neighbouring trees' crowns sit side by side. Retail mostly does (2989
  // side-by-side tree pairs in step, 299 half a tree apart), but forcing it
  // grew and cut columns retail leaves staggered: forest repaint (app's reading)
  // 76.7% → 72.4%.
  const odd = tiler.oddTall(material)
  const tree = (i: number): boolean => out.has(i) || tiler.materialOf(blockAt(i)) === material
  for (const [i, column] of odd === null ? [] : [...out]) {
    if (column !== 0 || (i >= width && tree(i - width))) continue
    let end = i
    while (end + width < width * height && tree(end + width)) end += width
    // A forest running off the map's top or bottom edge is any length.
    if (i < width || end + width >= width * height) continue
    let length = (end - i) / width + 1
    let top = i
    while (length < (odd ? 3 : 2) || length % 2 === (odd ? 0 : 1)) {
      const below = end + width
      const above = top - width
      if (ground(below) && ground(below + 1) && !tree(below)) {
        end = below
        out.set(below, 0)
        out.set(below + 1, 1)
      } else if (above >= 0 && ground(above) && ground(above + 1) && !tree(above)) {
        top = above
        out.set(above, 0)
        out.set(above + 1, 1)
      } else break
      length += 1
    }
  }
  return out
}

/**
 * The squares an area stroke of `material` leaves as they are.
 *
 * A stroke over many squares — a rectangle, a fill, a drag — is a person
 * putting a material over ground, not over what is already drawn there.
 * So two kinds of square inside it keep their block:
 *
 * - **Its own material.** Interior squares keep their existing shapes and
 *   still count as neighbours when choosing pieces along the stroke’s edge.
 * - **Anything that is not plain ground**: blocked (a tree, a rock, a wall, a
 *   cliff of another set), something a player acts on, or stairs.
 * - **Ground the material rings round** inside the stroke: a terrace's grass,
 *   its stairs, the clearing round a pocket of trees.
 *
 * Plain ground of another material that reaches the stroke's edge is
 * painted, so a path over grass is still a path. A one-square stroke is always painted: that is a person
 * pointing at exactly that square.
 */
export function keptByArea(input: {
  readonly width: number
  readonly cells: Uint16Array
  readonly painted: readonly number[]
  readonly material: number
  readonly tiles: readonly AutotileBlock[]
}): Set<number> {
  const kept = new Set<number>()
  if (input.painted.length < 2) return kept
  const { width } = input
  const byId = new Map(input.tiles.map((t) => [t.id, t]))
  const painted = new Set(input.painted)
  // Stairs: walkable, but put against something blocked across W or E most
  // of the time — the cliff the steps are cut into. A path's edge has grass
  // there, plain grass more grass.
  const uses = new Map<number, number>()
  const blocked = new Map<number, number>()
  for (const t of input.tiles) {
    uses.set(t.material, (uses.get(t.material) ?? 0) + t.uses)
    if (t.collision !== 0) blocked.set(t.material, (blocked.get(t.material) ?? 0) + t.uses)
  }
  const walls = (m: number): boolean => (blocked.get(m) ?? 0) * 2 > (uses.get(m) ?? 0)
  const cutInto = (t: AutotileBlock): boolean =>
    [2, 3].some((k) => {
      let all = 0
      let wall = 0
      for (const [m, n] of t.neighbours[k] ?? []) {
        all += n
        if (walls(m)) wall += n
      }
      return all > 0 && wall * 2 > all
    })
  const ground = new Set<number>()
  for (const i of input.painted) {
    const t = byId.get(input.cells[i] & 0x3ff)
    if (!t) continue
    if (t.material === input.material || t.collision !== 0 || t.tag || cutInto(t)) kept.add(i)
    else ground.add(i)
  }
  // Plain ground the material already rings round, inside the stroke — the
  // grass of a plateau's terrace, its stairs, the clearing round its trees —
  // is the plateau's: a hole, not a gap to fill. Ground that reaches the
  // stroke's edge is where the person is putting the material.
  const seen = new Set<number>()
  for (const start of ground) {
    if (seen.has(start)) continue
    const piece = [start]
    seen.add(start)
    let open = false
    for (let n = 0; n < piece.length; n += 1) {
      const i = piece[n]
      const x = i % width
      for (const j of [i - width, i + width, x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1]) {
        if (j < 0 || j >= input.cells.length || !painted.has(j)) {
          open = true
          continue
        }
        if (ground.has(j) && !seen.has(j)) {
          seen.add(j)
          piece.push(j)
        }
      }
    }
    if (!open) for (const i of piece) kept.add(i)
  }
  return kept
}
