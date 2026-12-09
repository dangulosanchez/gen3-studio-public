/**
 * Material paint solver for a labeled primary tileset.
 *
 *     const st = new Stroke(W, H, blocks, tab, 'pond@0', cat)   // mouse button down
 *     blocks = st.move(x, y, 3)                                 // every mouse move
 *     blocks = st.erase(x, y)                                   // take squares back out of the stroke
 *
 * A stroke is re-solved as a whole from the map as it was at button down, so the result does not
 * depend on mouse speed or order, nothing piles up between events, and undo is dropping the stroke.
 *
 * The solver picks the block for every painted square from the field around it (material, plateau
 * tier, big-tree lattice slot), and re-picks an unpainted neighbour only when it understood that
 * square before the stroke and the stroke changes its answer. Trees are whole objects: a big tree is
 * placed only where its 2x2 body and tip row fit, and removed whole. Cliffs, buildings and secondary
 * blocks are never changed. The lookup is learned from the maps.
 *
 * Each project can supply a catalog keyed by primary metatile ID. The solver
 * learns placement from other layouts using that same tileset.
 */

/** The material, shape and placement metadata for one primary metatile. */
export interface PaintBlock {
  /** The painted class (field.py `cls`): 'pond@0', 'big-tree', 'pine', 'rock@1', 'stamp:12'... */
  readonly cls: string
  readonly family: string
  readonly part: string
  readonly name: string
  /** TL, TR, BL, BR as `tiers` reads them: the token without its height, a shore lip as 'ground'. */
  readonly tierQuads: readonly string[]
  /** The (col, row) a big-tree block votes for in `treePhase`; -1 = no vote. */
  readonly phaseCol: number
  readonly phaseRow: number
  /** `treeRole` as a slot, NONE for the staggered pieces and everything not a big tree. */
  readonly role: number
  /** The block this one is a duplicate of, or itself. */
  readonly canon: number
  readonly background: string
  /** The catalog's same_top_layer_as: the same piece drawn over another ground. */
  readonly sameTopLayerAs: readonly number[]
  /** Whether the TL quadrant carries a north lip ('lip:N'). */
  readonly tlLipN: boolean
  readonly status: string
}

export type PaintCatalog = readonly PaintBlock[]
/** Field-neighbourhood key -> the commonest blocks there, commonest first. */
export type PaintTable = ReadonlyMap<string, readonly number[]>
/** As recon.py's `maps`: name -> (W, H, block ids & 0x3ff). */
export type PaintMaps = ReadonlyMap<string, readonly [number, number, readonly number[]]>

/** A big-tree lattice slot that is None. */
export const NONE = -1
const PRIMARY = 512
const slotOf = (col: number, row: number): number => col + 2 * row
// Python raises on None[0]; so does this, rather than read a slot that is not there.
const colOf = (p: number): number => {
  if (p < 0) throw new Error('big tree with no lattice slot')
  return p & 1
}
const rowOf = (p: number): number => {
  if (p < 0) throw new Error('big tree with no lattice slot')
  return p >> 1
}
/** Python's `%` on 2: never negative. */
const mod2 = (n: number): number => ((n % 2) + 2) % 2
const N4 = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
] as const

/** Counter.most_common(1)[0][0]: the highest count, the first seen on a tie; undefined if empty. */
function mostCommonFirst<K>(c: ReadonlyMap<K, number>): K | undefined {
  let best: K | undefined
  let n = -1
  for (const [k, v] of c)
    if (v > n) {
      best = k
      n = v
    }
  return best
}

// ---- field.py: the painted field, what a person would paint for each square ----

export function cls(cat: PaintCatalog, b: number): string {
  return b >= PRIMARY ? 'secondary' : cat[b].cls
}

// ---- field2.py: plateau tiers at 8x8 quadrant resolution, the big-tree lattice phase ----

const DIR = new Map<string, readonly [number, number]>([
  ['rim', [0, 1]],
  ['face', [0, -1]],
  ['cave', [0, -1]],
  ['stairs', [0, -1]],
  ['side-W', [1, 0]],
  ['side-E', [-1, 0]]
])
const QOFF = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1]
] as const // TL, TR, BL, BR

export function canon(cat: PaintCatalog, b: number): number {
  return b < PRIMARY ? cat[b].canon : b
}

/** Per-cell tier (0 = base ground), by attaching every wall quadrant to the plateau top it bounds. */
export function tiers(W: number, H: number, v: readonly number[], cat: PaintCatalog): number[] {
  const QW = 2 * W
  const QH = 2 * H
  const q: (string | null)[] = new Array(QW * QH).fill(null)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const b = v[y * W + x]
      if (b >= PRIMARY) continue
      QOFF.forEach(([dx, dy], n) => (q[(2 * y + dy) * QW + 2 * x + dx] = cat[b].tierQuads[n]))
    }
  const reg = new Array<number>(QW * QH).fill(-1)
  let nreg = 0
  for (let i = 0; i < QW * QH; i++) {
    // plateau tops: connected rock-top quadrants
    if (q[i] !== 'rock-top' || reg[i] >= 0) continue
    const st = [i]
    reg[i] = nreg
    while (st.length) {
      const j = st.pop()!
      const jx = j % QW
      const jy = Math.floor(j / QW)
      for (const [dx, dy] of N4) {
        const a = jx + dx
        const b = jy + dy
        if (
          0 <= a &&
          a < QW &&
          0 <= b &&
          b < QH &&
          q[b * QW + a] === 'rock-top' &&
          reg[b * QW + a] < 0
        ) {
          reg[b * QW + a] = nreg
          st.push(b * QW + a)
        }
      }
    }
    nreg++
  }
  const attach = (i: number): number => {
    let x = i % QW
    let y = Math.floor(i / QW)
    for (let n = 0; n < 16; n++) {
      const k = 0 <= x && x < QW && 0 <= y && y < QH ? q[y * QW + x] : null
      if (k === 'rock-top') return reg[y * QW + x]
      const d = k === null ? undefined : DIR.get(k)
      if (!d) return -1
      x += d[0]
      y += d[1]
    }
    return -1
  }
  const isDir = (k: string | null): k is string => k !== null && DIR.has(k)
  // -2 ground, -1 wall with no top
  const own = q.map((k, i) => (k === 'rock-top' ? reg[i] : isDir(k) ? attach(i) : -2))
  const below = new Map<number, Set<number>>()
  for (let i = 0; i < QW * QH; i++) {
    const k = q[i]
    const a = own[i]
    if (!isDir(k) || a < 0) continue
    const d = DIR.get(k)!
    const dx = -d[0]
    const dy = -d[1]
    let x = (i % QW) + dx // step outward, away from the top
    let y = Math.floor(i / QW) + dy
    while (0 <= x && x < QW && 0 <= y && y < QH && q[y * QW + x] === k && own[y * QW + x] === a) {
      x += dx
      y += dy
    }
    if (
      0 <= x &&
      x < QW &&
      0 <= y &&
      y < QH &&
      q[y * QW + x] === 'rock-top' &&
      own[y * QW + x] !== a
    ) {
      if (!below.has(a)) below.set(a, new Set())
      below.get(a)!.add(own[y * QW + x])
    }
  }
  const lvl = new Array<number>(nreg).fill(1)
  for (let n = 0; n < 8; n++)
    for (const [a, bs] of below) {
      let m = lvl[a]
      for (const b of bs) if (lvl[b] < 6) m = Math.max(m, lvl[b] + 1)
      lvl[a] = m
    }
  const out = new Array<number>(W * H).fill(0)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = QOFF.map(([dx, dy]) => own[(2 * y + dy) * QW + 2 * x + dx])
      const t = o.filter((a) => a >= 0).map((a) => lvl[a])
      out[y * W + x] = t.length ? Math.max(...t) : o.includes(-1) ? 1 : 0
    }
  return out
}

/** Per-cell slot on the 2x2 big-tree lattice (NONE off the forests), one offset per connected forest. */
export function treePhase(
  W: number,
  H: number,
  v: readonly number[],
  cat: PaintCatalog
): [number[], number, number] {
  const ph = new Array<number>(W * H).fill(NONE)
  const seen = new Array<boolean>(W * H).fill(false)
  let agree = 0
  let tot = 0
  const isb = (i: number): boolean => v[i] < PRIMARY && cat[v[i]].family === 'big-trees'
  for (let i = 0; i < W * H; i++) {
    if (!isb(i) || seen[i]) continue
    const comp: number[] = []
    const st = [i]
    seen[i] = true
    while (st.length) {
      const j = st.pop()!
      comp.push(j)
      const x = j % W
      const y = Math.floor(j / W)
      for (const [dx, dy] of N4) {
        const a = x + dx
        const b = y + dy
        if (0 <= a && a < W && 0 <= b && b < H && !seen[b * W + a] && isb(b * W + a)) {
          seen[b * W + a] = true
          st.push(b * W + a)
        }
      }
    }
    const vx = new Map<number, number>()
    const vy = new Map<number, number>()
    for (const j of comp) {
      const e = cat[v[j]] // a staggered piece votes neither way
      const c = mod2((j % W) - e.phaseCol)
      const r = mod2(Math.floor(j / W) - e.phaseRow)
      if (e.phaseCol >= 0) vx.set(c, (vx.get(c) ?? 0) + 1)
      if (e.phaseRow >= 0) vy.set(r, (vy.get(r) ?? 0) + 1)
    }
    const px = mostCommonFirst(vx) ?? 0
    const py = mostCommonFirst(vy) ?? 0
    agree += (vx.get(px) ?? 0) + (vy.get(py) ?? 0)
    for (const n of vx.values()) tot += n
    for (const n of vy.values()) tot += n
    for (const j of comp) ph[j] = slotOf(mod2((j % W) - px), mod2(Math.floor(j / W) - py))
  }
  return [ph, agree, tot]
}

// ---- engine.py ----

function win(r: number): [number, number][] {
  const out: [number, number][] = []
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) out.push([dx, dy])
  return out
}
const PLUS: [number, number][] = [
  [0, 0],
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0]
]
const DIAG = new Set(['-1,-1', '1,-1', '-1,1', '1,1'])
/**
 * Back-off order, most specific first. Each shape is a list of (dx, dy, mode): mode 0 = the
 * neighbour's material and tier step, 2 = its material only, 1 = only whether it is the same
 * material as the centre. Orthogonal neighbours keep their identity longer than diagonals: "water
 * above me" decides a shore lip, while "same or not" alone cannot tell water from anything else.
 */
type Shape = (readonly [number, number, number])[]
const shape = (offs: [number, number][], mode: number, diag?: number): Shape =>
  offs.map(([dx, dy]) => [dx, dy, diag === undefined || !DIAG.has(`${dx},${dy}`) ? mode : diag])
const SHAPES: Shape[] = [
  shape(win(2), 0),
  shape([...win(1), [0, -2], [0, 2], [-2, 0], [2, 0]], 0),
  shape(win(1), 0),
  shape(win(1), 2),
  shape(win(1), 2, 1),
  shape(PLUS, 0),
  shape(PLUS, 2),
  shape(win(1), 1),
  shape(PLUS, 1),
  shape([[0, 0]], 0)
]
/** Stamps a brush may not paint over. */
const PROTECTED = new Set(['buildings', 'special', 'waterfall', 'bike', 'ledges', 'fences-curbs'])
/** Grounds that have a "tree tip over this ground" piece. */
const TIP_GROUND = new Set(['grass@0', 'tall-grass@0'])
/** Materials drawn with an outline. */
const THICK = new Set([
  'sand@0',
  'beach@0',
  'pond@0',
  'ocean@0',
  'shallow@0',
  'lawn@0',
  'pale-stone@0',
  'puddle@0'
])
/** Small trees stack in columns: n squares hold n-1 trees. */
const COLUMN = new Set(['pine', 'round-tree'])
/** A tree at a cliff foot puts its tip on the single-row face (block 121). */
const FACE = 'face@1'
const FACE_BLOCK = 121
const GROUND = /^(grass|tall-grass|long-grass|sand|lawn|dirt|pale-stone)@0$/
const W1 = win(1)

/** What a lone tree tip is drawn over (grass, tall grass or a cliff face), or null. */
export function tipGround(cat: PaintCatalog, b: number): string | null {
  const e = cat[b]
  if (!e || e.family !== 'big-trees' || !e.part.startsWith('tip')) return null
  return TIP_GROUND.has(e.background) || e.background === FACE ? e.background : null
}

export class Field {
  readonly c: string[]
  readonly t: readonly number[]
  readonly ph: number[]
  /** What a lone tree tip is drawn over: grass, tall grass or a cliff face (`tipGround`). */
  readonly g: (string | null)[]
  constructor(
    readonly W: number,
    readonly H: number,
    readonly v: readonly number[],
    readonly cat: PaintCatalog,
    base?: Field
  ) {
    if (base) {
      // same map as `base`: reuse the slow parts
      this.c = [...base.c]
      this.t = base.t
      this.ph = [...base.ph]
      this.g = [...base.g]
    } else {
      this.c = v.map((b) => {
        const k = cls(cat, b)
        return k.startsWith('rock@') ? 'rock' : k
      })
      this.t = tiers(W, H, v, cat)
      this.ph = treePhase(W, H, v, cat)[0]
      this.g = v.map((b) => tipGround(cat, b))
    }
  }
  fixed(i: number): boolean {
    return this.c[i] === 'secondary' || this.c[i].startsWith('stamp')
  }
  feat(x: number, y: number, cx: number, cy: number, mask: number): string {
    if (!(0 <= x && x < this.W && 0 <= y && y < this.H)) return 'edge'
    const i = y * this.W + x
    const ci = cy * this.W + cx
    let k = this.c[i]
    if (i === ci) return `${k}#${this.ph[i]}`
    if (mask === 1) return k === this.c[ci] ? '=' : 'x' // same material or not: for shapes no map has
    if (this.fixed(i)) k = 'S'
    return mask === 2 ? k : `${k}:${Math.max(-2, Math.min(2, this.t[i] - this.t[ci]))}`
  }
  /** The n-th of SHAPES' keys for (x, y); `keys` is all of them, the most specific first. */
  key(n: number, x: number, y: number): string {
    let s = String(n)
    for (const [dx, dy, m] of SHAPES[n]) s += '|' + this.feat(x + dx, y + dy, x, y, m)
    return s
  }
  keys(x: number, y: number): string[] {
    return SHAPES.map((_, n) => this.key(n, x, y))
  }
}

/** The lookup table: for every field-neighbourhood key, the six commonest blocks the maps put there. */
export function learn(maps: PaintMaps, cat: PaintCatalog, skip?: string): Map<string, number[]> {
  const tab: PaintCounts = new Map()
  for (const [n, [W, H, v]] of maps) if (n !== skip) learnMap(tab, W, H, v, cat)
  return ranked(tab)
}

/** Field-neighbourhood key -> block -> times, in first-seen order: `learn` before ranking. */
export type PaintCounts = Map<string, Map<number, number>>

/**
 * One map's share of `learn`, so a caller can learn a map at a time and yield
 * between them (`learn` is all of them in one go, as in Python).
 */
export function learnMap(
  tab: PaintCounts,
  W: number,
  H: number,
  v: readonly number[],
  cat: PaintCatalog
): void {
  const f = new Field(W, H, v, cat)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (f.fixed(y * W + x)) continue
      const b = canon(cat, v[y * W + x])
      for (const k of f.keys(x, y)) {
        let c = tab.get(k)
        if (!c) tab.set(k, (c = new Map()))
        c.set(b, (c.get(b) ?? 0) + 1)
      }
    }
}

/** most_common(6) of every key: count descending, first seen first on a tie (Array.sort is stable). */
export function ranked(tab: PaintCounts): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const [k, c] of tab)
    out.set(
      k,
      [...c]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([b]) => b)
    )
  return out
}

/** "Grass top edge with lip". */
const LIP_BLOCK = 2
export function hasLip(cat: PaintCatalog, b: number): boolean {
  return cat[b].tlLipN && cat[b].status === 'ok'
}

/** (column, row) a big-tree block takes on the 2x2 lattice as a slot, or NONE for the staggered pieces. */
export function treeRole(cat: PaintCatalog, b: number): number {
  return cat[b].role
}

/** Most common block for the field around (x, y) that also fits the structure there. */
/** "Beach fill", "Shallows fill". */
const FILL: Readonly<Record<string, number>> = { 'beach@0': 292, 'shallow@0': 414 }
/** The background name a piece drawn against material k carries. */
function bgOf(k: string): string {
  return k === 'beach@0'
    ? 'sand@0'
    : k === 'tall-grass@0' || k === 'long-grass@0'
      ? 'grass@0'
      : k
}

export function pick(tab: PaintTable, f: Field, x: number, y: number): number | null {
  const i = y * f.W + x
  const ph = f.c[i] === 'big-tree' ? f.ph[i] : NONE
  const above = y ? f.c[i - f.W] : null
  const lip = f.c[i] === 'grass@0' && above === 'pond@0'
  // Beach and shallows edges are drawn against water: without that water beside them they are plain fill.
  let shore: Set<string> | null = null
  if (f.c[i] in FILL) {
    shore = new Set()
    for (let b = -1; b <= 1; b++)
      for (let a = -1; a <= 1; a++)
        if (0 <= x + a && x + a < f.W && 0 <= y + b && y + b < f.H)
          shore.add(f.c[(y + b) * f.W + x + a])
  }
  for (let n = 0; n < SHAPES.length; n++)
    for (const b of tab.get(f.key(n, x, y)) ?? []) {
      if (ph !== NONE) {
        if (treeRole(f.cat, b) === ph && (f.g[i] === null || f.cat[b].background === f.g[i]))
          return b
      } else {
        // a piece drawn over another tree's trunk needs that tree above it
        const bg = f.cat[b].background
        if (lip && !hasLip(f.cat, b)) continue // grass right under a pond is the shore piece
        if (above === 'beach@0' && hasLip(f.cat, b)) continue // a beach is land: no shore lip under it
        if (shore && (bg === 'ocean@0' || bg === 'shallow@0') && !shore.has(bg)) continue
        if (!bg.startsWith('obj:') || bg.slice(4) === above) return b
      }
    }
  return lip ? LIP_BLOCK : (FILL[f.c[i]] ?? null)
}

/** "x,y", how a stroke names a square that may be off the map. */
export const sq = (x: number, y: number): string => `${x},${y}`

/**
 * Turn what the mouse touched into the field change to make: (classes, tree slots, squares to
 * re-pick), keyed by square index. `paint` maps "x,y" to the class painted there.
 */
export function plan(
  f: Field,
  painted: ReadonlyMap<string, string>
): [Map<number, string>, Map<number, number>, Map<number, string | null>, Set<number>] {
  const { W, H, cat } = f
  const paint = new Map(painted)
  const C = new Map<number, string>()
  const PH = new Map<number, number>()
  const G = new Map<number, string | null>()
  const force = new Set<number>()
  const inb = (x: number, y: number): boolean => 0 <= x && x < W && 0 <= y && y < H
  const c = (x: number, y: number): string | null =>
    inb(x, y) ? (C.get(y * W + x) ?? f.c[y * W + x]) : null
  const ph = (x: number, y: number): number => {
    if (!inb(x, y)) return NONE
    const i = y * W + x
    return PH.has(i) ? PH.get(i)! : f.ph[i]
  }
  // a square the solver may change
  const free = (x: number, y: number): boolean =>
    inb(x, y) && f.c[y * W + x] !== 'rock' && !f.fixed(y * W + x)
  // a square the person may paint directly
  const paintable = (x: number, y: number): boolean => {
    if (!inb(x, y)) return false
    const i = y * W + x
    const k = f.c[i]
    return (
      k !== 'rock' &&
      k !== 'secondary' &&
      f.g[i] !== FACE &&
      !(k.startsWith('stamp') && PROTECTED.has(cat[f.v[i]].family))
    )
  }
  // 0. an outlined material has no one-square-wide pieces, so a thin stroke is widened to 2x2. The whole stroke
  //    widens the same way (a mix of up here and down there draws a jog): the way most of its squares can go,
  //    and among equals the way that costs no trees, then right and down. Trees in that way go, as if painted
  //    over. A square that cannot go that way (a cliff, a building) is left to step 4.
  const thin = [...paint]
    .filter(([, k]) => THICK.has(k))
    .map(([p]) => p.split(',').map(Number) as [number, number])
    .filter(([x, y]) => paintable(x, y))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]) // Python's sorted() on (x, y)
  const grow = (x: number, y: number, ox: number, oy: number): [number, number][] => {
    const k = paint.get(sq(x, y))
    const out: [number, number][] = []
    for (const b of [0, 1])
      for (const a of [0, 1]) {
        const px = x + ox + a
        const py = y + oy + b
        if ((paint.get(sq(px, py)) ?? (inb(px, py) ? f.c[py * W + px] : null)) !== k)
          out.push([px, py])
      }
    return out
  }
  const WAYS: readonly (readonly [number, number])[] = [
    [0, 0],
    [-1, 0],
    [0, -1],
    [-1, -1]
  ]
  if (thin.length) {
    let way = WAYS[0]
    let most = [-1, -1]
    for (const o of WAYS) {
      const can = thin
        .map(([x, y]) => grow(x, y, o[0], o[1]))
        .filter((add) => add.every(([a, b]) => paintable(a, b)))
      const clear = can.filter((add) =>
        add.every(([a, b]) => f.c[b * W + a] !== 'big-tree' && !COLUMN.has(f.c[b * W + a]))
      ).length
      if (can.length > most[0] || (can.length === most[0] && clear > most[1])) {
        way = o
        most = [can.length, clear]
      }
    }
    for (const [x, y] of thin) {
      const add = grow(x, y, way[0], way[1])
      if (add.every(([a, b]) => paintable(a, b)))
        for (const [a, b] of add) paint.set(sq(a, b), paint.get(sq(x, y))!)
    }
  }
  // the ground a tree square stands on
  const under = (x: number, y: number): string => {
    if (f.g[y * W + x] === FACE) return 'rock' // a tip on a cliff face gives the face back
    const p = paint.get(sq(x, y)) ?? 'big-tree'
    if (p !== 'big-tree' && !COLUMN.has(p)) return p
    const b = f.v[y * W + x]
    const bg = b < PRIMARY ? cat[b].background : ''
    return GROUND.test(bg) ? bg : 'grass@0'
  }
  const put = (
    x: number,
    y: number,
    k: string,
    slot = NONE,
    ground: string | null = null
  ): void => {
    C.set(y * W + x, k)
    PH.set(y * W + x, slot)
    G.set(y * W + x, ground)
  }
  const isTip = (x: number, y: number): boolean =>
    c(x, y) === 'big-tree' &&
    ph(x, y) !== NONE &&
    rowOf(ph(x, y)) === 1 &&
    c(x, y - 1) !== 'big-tree'
  // remove one whole tree: its body, and its tip if nothing else uses it
  const clearTree = (bx: number, by: number): void => {
    for (const a of [bx, bx + 1]) {
      if (isTip(a, by - 1)) put(a, by - 1, under(a, by - 1))
      else if (inb(a, by - 1)) force.add((by - 1) * W + a)
      for (const b of [by, by + 1]) if (c(a, b) === 'big-tree') put(a, b, under(a, b))
    }
  }
  // ground above a surviving crown carries that tree's tip, or the tree goes
  const settleTips = (): void => {
    let again = true
    while (again) {
      again = false
      for (const [i, k] of [...C]) {
        const x = i % W
        const y = Math.floor(i / W)
        if (
          k === 'big-tree' ||
          c(x, y + 1) !== 'big-tree' ||
          ph(x, y + 1) === NONE ||
          rowOf(ph(x, y + 1)) !== 0
        )
          continue
        const col = colOf(ph(x, y + 1))
        if (TIP_GROUND.has(k)) put(x, y, 'big-tree', slotOf(col, 1), k)
        else clearTree(x - col, y + 1)
        again = true
      }
    }
  }

  const user = new Map<number, string>()
  for (const [p, k] of paint) {
    const [x, y] = p.split(',').map(Number)
    if (paintable(x, y)) user.set(y * W + x, k)
  }
  for (const [i, k] of user) {
    // 1. paint that is not a tree; trees under it go whole
    if (k === 'big-tree') continue
    const x = i % W
    const y = Math.floor(i / W)
    if (c(x, y) === 'big-tree' && ph(x, y) !== NONE && !isTip(x, y))
      clearTree(x - colOf(ph(x, y)), y - rowOf(ph(x, y)))
    put(x, y, k)
  }
  settleTips()

  // painting forest over a tree that already stands there leaves that tree alone
  const trees = [...user]
    .map(([i, k]) => [i % W, Math.floor(i / W), k] as const)
    .filter(
      ([x, y, k]) =>
        k === 'big-tree' && !(c(x, y) === 'big-tree' && ph(x, y) !== NONE && !isTip(x, y))
    )
    .map(([x, y]) => [x, y] as const)
  const inTrees = new Set(trees.map(([x, y]) => y * W + x))
  if (trees.length) {
    // 2. new trees join the lattice of the forest they touch most
    const votes = new Map<number, number>()
    for (const [x, y] of trees)
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [0, 0]
      ]) {
        const a = x + dx
        const b = y + dy
        if (
          !(inb(a, b) && inTrees.has(b * W + a)) &&
          c(a, b) === 'big-tree' &&
          ph(a, b) !== NONE &&
          !isTip(a, b)
        ) {
          const v = slotOf(mod2(a - colOf(ph(a, b))), mod2(b - rowOf(ph(a, b))))
          votes.set(v, (votes.get(v) ?? 0) + 1)
        }
      }
    const o = mostCommonFirst(votes) ?? slotOf(trees[0][0] % 2, trees[0][1] % 2) // else: where the mouse went down
    const ox = o & 1
    const oy = o >> 1
    const bases = new Map<string, [number, number]>()
    for (const [x, y] of trees) {
      const bx = x - mod2(x - ox)
      const by = y - mod2(y - oy)
      if (!bases.has(sq(bx, by))) bases.set(sq(bx, by), [bx, by])
    }
    for (const [bx, by] of bases.values()) {
      let body: [number, number][] = [
        [bx, by],
        [bx + 1, by],
        [bx, by + 1],
        [bx + 1, by + 1]
      ]
      let tips: [number, number][] = [
        [bx, by - 1],
        [bx + 1, by - 1]
      ]
      // no room for a whole tree: place nothing. Off the map counts as room, so forests can run off an edge.
      if (!body.every(([a, b]) => !inb(a, b) || free(a, b))) continue
      const face = (a: number, b: number): boolean =>
        inb(a, b) && c(a, b) === 'rock' && canon(cat, f.v[b * W + a]) === FACE_BLOCK
      if (
        !tips.every(
          ([a, b]) =>
            !inb(a, b) ||
            c(a, b) === 'big-tree' ||
            face(a, b) ||
            (free(a, b) && TIP_GROUND.has(c(a, b)!))
        )
      )
        continue
      body = body.filter(([a, b]) => inb(a, b))
      tips = tips.filter(([a, b]) => inb(a, b))
      for (const [a, b] of [...body, ...tips]) {
        // a tree of another lattice in the way goes whole
        if (
          c(a, b) === 'big-tree' &&
          ph(a, b) !== slotOf(mod2(a - ox), mod2(b - oy)) &&
          !isTip(a, b)
        )
          clearTree(a - colOf(ph(a, b)), b - rowOf(ph(a, b)))
      }
      for (const [a, b] of body) put(a, b, 'big-tree', slotOf(mod2(a - ox), mod2(b - oy)))
      for (const [a, b] of tips) {
        if (c(a, b) !== 'big-tree')
          put(a, b, 'big-tree', slotOf(mod2(a - ox), 1), face(a, b) ? FACE : c(a, b))
        else force.add(b * W + a)
      }
    }
    settleTips()
  }

  for (const [i, k] of [...C]) {
    // 3. small trees: one square cannot hold a tree
    const x = i % W
    const y = Math.floor(i / W)
    if (COLUMN.has(k) && c(x, y - 1) !== k && c(x, y + 1) !== k) {
      if (free(x, y + 1) && c(x, y + 1) !== 'big-tree') put(x, y + 1, k)
      else put(x, y, f.c[i], f.ph[i])
    }
  }
  for (const [i, k] of [...C]) {
    const x = i % W
    const y = Math.floor(i / W)
    for (const dy of [-1, 1]) {
      const n = c(x, y + dy)
      // only a column this stroke cut
      if (n !== null && COLUMN.has(n) && n !== k && !C.has((y + dy) * W + x) && f.c[i] === n) {
        if (c(x, y + 2 * dy) !== n)
          put(x, y + dy, under(x, y + dy)) // orphaned half goes back to ground
        else force.add((y + dy) * W + x) // the column got shorter: re-pick its end
      }
    }
  }

  // 4. materials with an outline have no piece for a one-square-wide strip (a square cannot be a left
  //    and a right edge at once), so every such square must sit in a 2x2 of its material. A thin drag
  //    is thickened to the right and down, the way the editor's path kits already widen a line.
  const thick = [...C]
    .filter(([, k]) => THICK.has(k))
    .map(([i]) => [i % W, Math.floor(i / W)] as const)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]) // Python's sorted() on (x, y)
  for (const [x, y] of thick) {
    const k = C.get(y * W + x)!
    let best: [number, number][] | null = null
    for (const [ox, oy] of [
      [0, 0],
      [-1, 0],
      [0, -1],
      [-1, -1]
    ]) {
      const box: [number, number][] = []
      for (const b of [0, 1]) for (const a of [0, 1]) box.push([x + ox + a, y + oy + b])
      const add = box.filter(([a, b]) => c(a, b) !== k)
      if (!add.length) {
        best = []
        break
      }
      if (
        add.every(([a, b]) => free(a, b) && c(a, b) !== 'big-tree' && !COLUMN.has(c(a, b)!)) &&
        (best === null || add.length < best.length)
      )
        best = add
    }
    for (const [a, b] of best ?? []) put(a, b, k)
  }

  // 5. a pond's south shore is drawn on the grass square below it (the lip). Tall grass there becomes
  //    grass, and the square under any water this stroke added or removed is always re-picked.
  for (const [i, k] of [...C]) {
    if (k !== 'pond@0' && f.c[i] !== 'pond@0') continue
    const x = i % W
    const y = Math.floor(i / W)
    const n = c(x, y + 1)
    if (k === 'pond@0' && (n === 'tall-grass@0' || n === 'long-grass@0') && free(x, y + 1))
      put(x, y + 1, 'grass@0')
    if (inb(x, y + 1) && c(x, y + 1) === 'grass@0') force.add((y + 1) * W + x)
  }
  return [C, PH, G, force]
}

/** Two blocks that differ only in what is drawn behind them. */
function sameShape(cat: PaintCatalog, a: number, b: number): boolean {
  return cat[a].family === cat[b].family && cat[a].part === cat[b].part
}

/** NAMES: block name -> id (the last block of a name, as Python's dict comprehension keeps). */
const namesOf = new WeakMap<PaintCatalog, Map<string, number>>()
function names(cat: PaintCatalog): Map<string, number> {
  let m = namesOf.get(cat)
  if (!m) namesOf.set(cat, (m = new Map(cat.map((e, b) => [e.name, b]))))
  return m
}

export function solve(
  W: number,
  H: number,
  v0: readonly number[],
  paint: ReadonlyMap<string, string>,
  tab: PaintTable,
  cat: PaintCatalog,
  base?: Field
): number[] {
  const v = [...v0]
  const f = new Field(W, H, v, cat, base)
  const [C, PH, G, force] = plan(f, paint)
  const area = new Set<number>()
  for (const i of C.keys()) {
    const x = i % W
    const y = Math.floor(i / W)
    for (const [dx, dy] of W1)
      if (0 <= x + dx && x + dx < W && 0 <= y + dy && y + dy < H) area.add((y + dy) * W + x + dx)
  }
  for (const i of force) area.add(i) // force squares are on the map by construction
  const before = new Map<number, number | null>()
  for (const i of area)
    if (!C.has(i) && !f.fixed(i)) before.set(i, pick(tab, f, i % W, Math.floor(i / W)))
  for (const [i, k] of C) {
    f.c[i] = k
    f.ph[i] = PH.get(i)!
    f.g[i] = G.get(i)!
  }
  const byXY = (a: number, b: number): number => (a % W) - (b % W) || a - b // Python's sorted() on (x, y)
  for (const i of [...area].sort(byXY)) {
    const x = i % W
    const y = Math.floor(i / W)
    if (C.has(i) && f.c[i] === 'rock') {
      v[i] = FACE_BLOCK // a removed cliff-foot tip
      continue
    }
    if (!C.has(i) && f.fixed(i)) continue
    const after = pick(tab, f, x, y)
    if (after === null) continue
    const cur = canon(cat, v[i])
    if (C.has(i) || force.has(i)) v[i] = after
    else if (f.c[i] === 'rock') {
      // ponytail: mountains are not solved yet. A cliff next to the stroke may only swap to the same
      // piece over a different ground (the catalog's same_top_layer_as), never change shape.
      // ...and only to the ground the stroke put right beside it.
      const beside = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W].some(
        (n) => C.has(n) && bgOf(C.get(n)!) === cat[after].background
      )
      if (after !== cur && cat[cur].sameTopLayerAs.includes(after) && beside) v[i] = after
    } else if (before.get(i) === cur && after !== cur && !sameShape(cat, cur, after)) v[i] = after // a neighbour changes its shape, never just what is behind it
  }
  for (const i of [...C.keys()].sort(byXY)) {
    // the two halves of a tree row are drawn over the same ground
    const x = i % W
    const p = PH.get(i)!
    if (C.get(i) === 'big-tree' && p !== NONE && colOf(p) === 1 && x && f.c[i - 1] === 'big-tree') {
      const twin =
        v[i - 1] < PRIMARY
          ? names(cat).get(cat[v[i - 1]].name.replaceAll('left', 'right'))
          : undefined
      if (
        twin !== undefined &&
        treeRole(cat, twin) === p &&
        (f.g[i] === null || cat[twin].background === f.g[i])
      )
        v[i] = twin
    }
  }
  return v
}

/** One mouse drag, from button down to button up. */
export class Stroke {
  readonly base: readonly number[]
  readonly paint = new Map<string, string>()
  readonly field: Field
  blocks: number[]
  constructor(
    readonly W: number,
    readonly H: number,
    blocks: readonly number[],
    readonly tab: PaintTable,
    readonly klass: string,
    readonly cat: PaintCatalog
  ) {
    this.base = [...blocks]
    this.field = new Field(W, H, this.base, cat)
    this.blocks = [...blocks]
  }
  private squares(x: number, y: number, size: number): string[] {
    const r = Math.floor(size / 2)
    const out: string[] = []
    for (let b = y - r; b < y - r + size; b++)
      for (let a = x - r; a < x - r + size; a++) out.push(sq(a, b))
    return out
  }
  private solve(): number[] {
    this.blocks = solve(this.W, this.H, this.base, this.paint, this.tab, this.cat, this.field)
    return this.blocks
  }
  move(x: number, y: number, size = 1): number[] {
    const fresh = this.squares(x, y, size).filter((p) => !this.paint.has(p))
    if (!fresh.length) return this.blocks // the mouse fires many events per square: skip repeats
    for (const p of fresh) this.paint.set(p, this.klass)
    return this.solve()
  }
  /**
   * Every square of a rectangle or a fill in one solve. No Python counterpart: the same blocks
   * as `move(x, y)` over each square in turn, without a solve per square.
   */
  moveAll(squares: Iterable<readonly [number, number]>): number[] {
    const fresh = [...squares].map(([x, y]) => sq(x, y)).filter((p) => !this.paint.has(p))
    if (!fresh.length) return this.blocks
    for (const p of fresh) this.paint.set(p, this.klass)
    return this.solve()
  }
  /** Take squares back out of the stroke: they return to the map as it was at button down. */
  erase(x: number, y: number, size = 1): number[] {
    const gone = this.squares(x, y, size).filter((p) => this.paint.has(p))
    if (!gone.length) return this.blocks
    for (const p of gone) this.paint.delete(p)
    return this.solve()
  }
}

/** Eyedropper: the material under the cursor. */
export function pickClass(
  W: number,
  blocks: readonly number[],
  x: number,
  y: number,
  cat: PaintCatalog
): string | null {
  const k = cls(cat, blocks[y * W + x])
  return /^(rock|stamp|secondary)/.test(k) ? null : k // nothing the brush can paint
}

/** Squares the cursor crosses between two mouse events (events skip squares on a fast drag). */
export function* line(x0: number, y0: number, x1: number, y1: number): Generator<[number, number]> {
  const dx = Math.abs(x1 - x0)
  const dy = -Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let e = dx + dy
  for (;;) {
    yield [x0, y0]
    if (x0 === x1 && y0 === y1) return
    const e2 = 2 * e
    if (e2 >= dy && e2 <= dx) yield [x0 + sx, y0] // never jump corner to corner: a drag leaves a connected trail
    if (e2 >= dy) {
      e += dy
      x0 += sx
    }
    if (e2 <= dx) {
      e += dx
      y0 += sy
    }
  }
}
