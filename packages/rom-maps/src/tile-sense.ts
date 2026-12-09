import { decodeMapCell } from './map-grid'
import {
  EMERALD_GENERAL_BLOCK_HASHES,
  EMERALD_GENERAL_FINGERPRINT,
  EMERALD_GENERAL_MATERIALS,
  EMERALD_GENERAL_TILES
} from './tile-sense-emerald'

/**
 * What each block *is*: the material it belongs to, its job inside that
 * material, and what the game does with it.
 *
 * The behaviour byte answers the last question for a few blocks (water, ledges,
 * doors) and nothing else: to the game a tree and a wall are both just solid.
 * So the first two answers are learned from how the maps already place the
 * blocks — which block sits next to which, across every map that loads the
 * tileset.
 *
 * - **Material.** Blocks that keep each other company form a group (Louvain
 *   communities on the adjacency counts). Groups with the same name are one
 *   material: the grouping splits one thing by *side* — a mountain's right faces
 *   stack in runs of their own and become a group apart from its left faces.
 * - **Role.** From which of a block's eight neighbours are the same material:
 *   fill, top edge, corner, inside corner, strip, stands alone. A side is open
 *   when 30% or fewer of its placements have the same material there.
 * - **Tag.** What a player can do there, from the behaviour byte.
 *
 * Retail Emerald's outdoor tileset (`gTileset_General`) ships a verified table:
 * disputed blocks were checked against retail map crops. The full table applies when the tileset
 * is byte-identical (fingerprint over metatiles + attributes); everything else
 * is learned live, unnamed, from the maps that use it.
 *
 * Measured lessons the rules encode, so nobody re-learns them:
 * - Raising the open threshold above 0.3 breaks confirmed calls; 191 and 124 sit
 *   at 0.63 and 0.60 on the same side with opposite correct answers. Only the
 *   art separates them, so the verified table pins such blocks by hand.
 * - Rock drawn over sand groups with the sand. Membership follows the *thing*,
 *   gameplay goes in the tag, never the other way round.
 */

export interface SenseGrid {
  readonly width: number
  readonly height: number
  /** Raw map words: metatile in bits 0–9, collision 10–11, elevation 12–15. */
  readonly cells: Uint16Array
}

export interface TileSenseInput {
  /** Every layout that loads this tileset. */
  readonly grids: readonly SenseGrid[]
  /** The id range the tileset owns: 0.. for a primary, metatilesInPrimary.. for a secondary. */
  readonly first: number
  readonly count: number
  /** FNV-1a over the tileset's metatile and attribute bytes; see `tilesetFingerprint`. */
  readonly fingerprint: number
  /** Behaviour constant name for a block id (`MB_JUMP_SOUTH`), '' when unknown. */
  readonly behaviorName: (id: number) => string
  /**
   * A block's colours as drawn: 24-bit RGB → how many of its pixels use it.
   * Optional: without it a learned tileset files boundary blocks by placement
   * alone (see `refileByColour`).
   */
  readonly colours?: (id: number) => ReadonlyMap<number, number> | null
  /**
   * What a block is, as a number: \`blockFingerprint\` of its bottom-layer bytes
   * and behaviour. Optional: with it, a primary that is a reworked copy of
   * retail's outdoor tileset inherits the verified row for every block whose
   * bottom layer and behaviour it left unchanged.
   */
  readonly blockFingerprint?: (id: number) => number | null
}

export interface SenseMaterial {
  readonly name: string
  readonly color: string
}

export interface SenseTile {
  readonly id: number
  /** Index into `materials`. */
  readonly material: number
  readonly role: TileRole
  /** Tree job (stack, canopy-walk, …) or '' for non-trees. Verified table only. */
  readonly tree: string
  /** What a player can do here, or ''. */
  readonly tag: string
  /** Water a player surfs on: pond, ocean, deep water, currents, seaweed, waterfall. */
  readonly surf: boolean
  /**
   * A tree or a cliff piece: something nobody walks through, whatever a map
   * says (see `isWallPiece`). Its walkable placements are left out of `walk`
   * and `collision`, so one map painted walkable cannot teach it to the rest.
   */
  readonly wall: boolean
  /** Placements across the maps read. */
  readonly uses: number
  /** Share of placements that are walkable (collision 0). */
  readonly walk: number
  /** The collision and elevation this block is most often given. */
  readonly collision: number
  readonly elevation: number
  /**
   * Per side (N S W E NW NE SW SE), which materials sit across it and how
   * often: [material, times], most frequent first, at most eight. Material -1
   * is anything outside this tileset. What the autotile brush scores
   * candidate blocks against.
   */
  readonly neighbours: readonly (readonly (readonly [number, number])[])[]
}

export interface TileSense {
  readonly source: 'verified' | 'learned'
  /** Blocks answered from the verified table: all of them when `verified`, the unchanged ones of a reworked copy otherwise. */
  readonly inherited: number
  readonly materials: readonly SenseMaterial[]
  /** Only blocks that some map paints. */
  readonly tiles: readonly SenseTile[]
  readonly mapsRead: number
  readonly cellsRead: number
  /**
   * Tile-to-tile joins within this tileset: [left, right, times] and
   * [above, below, times]. What "Fix shape" walks to find a block's set of
   * pieces and to keep a reshaped line inside it.
   */
  readonly pairs: {
    readonly right: readonly (readonly [number, number, number])[]
    readonly down: readonly (readonly [number, number, number])[]
    /**
     * The diagonals: [above-left, below-right, times] and [above-right,
     * below-left, times]. What the coast reads a join by, as the defect check
     * does — eight sides, not four (see `coast.ts`).
     */
    readonly downRight: readonly (readonly [number, number, number])[]
    readonly downLeft: readonly (readonly [number, number, number])[]
  }
  /**
   * Each block's placements by which of its eight neighbours (N S W E NW NE
   * SW SE, bit 0 first) are its own material — off the map counts as its own:
   * [block, mask, times]. The shape round a square, read whole rather than
   * side by side; what the material brush picks from (see `makeAutotiler`).
   */
  readonly contexts: readonly (readonly [number, number, number])[]
}

export type TileRole =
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
  | 'inner-br'
  | 'strip-h'
  | 'strip-v'
  | 'standalone'
  | 'varies'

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

/** A drawn block's colours, 24-bit RGB → pixels, skipping transparent ones. */
export function colourHistogram(rgba: Uint8Array): Map<number, number> {
  const counts = new Map<number, number>()
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue
    const rgb = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]
    counts.set(rgb, (counts.get(rgb) ?? 0) + 1)
  }
  return counts
}

/** FNV-1a over a block's bottom layer (metatile bytes 0–7) and its behaviour byte. */
export function blockFingerprint(bottomLayer: Uint8Array, behavior: number): number {
  return tilesetFingerprint(bottomLayer, Uint8Array.of(behavior & 0xff))
}

export function tilesetFingerprint(metatiles: Uint8Array, attributes: Uint8Array): number {
  let h = 0x811c9dc5
  for (const bytes of [metatiles, attributes])
    for (const b of bytes) h = Math.imul(h ^ b, 0x01000193) >>> 0
  return h >>> 0
}

/**
 * Role from the share of placements whose neighbour across each side is the
 * same material (N S W E NW NE SW SE).
 */
export function roleFromShares(share: readonly number[]): TileRole {
  const [n, s, w, e] = share.slice(0, 4).map((v) => (v >= 0.7 ? 'in' : v <= 0.3 ? 'out' : 'var'))
  const sides = [n, s, w, e]
  const outs = sides.filter((v) => v === 'out').length
  if (sides.every((v) => v === 'in')) {
    const open = [4, 5, 6, 7].filter((k) => share[k] <= 0.3)
    return open.length === 1
      ? (['inner-tl', 'inner-tr', 'inner-bl', 'inner-br'] as const)[open[0] - 4]
      : 'interior'
  }
  if (outs >= 3) return 'standalone'
  if (outs === 1)
    return n === 'out' ? 'top' : s === 'out' ? 'bottom' : w === 'out' ? 'left' : 'right'
  if (outs === 2) {
    if (n === 'out' && w === 'out') return 'corner-tl'
    if (n === 'out' && e === 'out') return 'corner-tr'
    if (s === 'out' && w === 'out') return 'corner-bl'
    if (s === 'out' && e === 'out') return 'corner-br'
    return n === 'out' ? 'strip-h' : 'strip-v'
  }
  // No side open: a background material borders too many different things for
  // any one of them to dominate a side. That is not an edge.
  return 'interior'
}

/** Behaviours that are water to surf on (shallow water is walked through). */
const SURF =
  /^MB_((POND|OCEAN|SEMI_DEEP|DEEP|INTERIOR_DEEP|SOOTOPOLIS_DEEP)_WATER|WATERFALL|NO_SURFACING|SEAWEED(_NO_SURFACING)?|(EASTWARD|WESTWARD|NORTHWARD|SOUTHWARD)_CURRENT)$/

/** A plain tag for the behaviours a player acts on; '' for the rest. */
export function behaviorTag(name: string): string {
  const jump = /^MB_JUMP_(NORTH|SOUTH|EAST|WEST)$/.exec(name)
  if (jump) return `ledge, jump ${jump[1].toLowerCase()}`
  if (/^MB_JUMP_/.test(name)) return 'ledge corner, not jumpable'
  if (/RAIL$/.test(name)) return 'Acro Bike rail'
  if (name === 'MB_MUDDY_SLOPE') return 'Mach Bike slope'
  if (/^MB_SECRET_BASE_SPOT/.test(name)) return 'secret base'
  if (/DOOR$/.test(name)) return 'door (warp)'
  if (name === 'MB_WATERFALL') return 'waterfall'
  if (/DEEP_WATER$/.test(name)) return 'deep water (Dive)'
  if (name === 'MB_BERRY_TREE_SOIL') return 'soft soil (berries)'
  return ''
}

/**
 * Tree jobs that are the tree itself. A canopy drawn over walkable ground
 * (`canopy-walk`) or water (`canopy-surf`) is passed under — retail walks
 * 90–99% of them — so it is not a wall.
 */
const TREE_WALL_JOBS = new Set(['stack', 'trunk', 'canopy-solid', 'side', 'other'])

const MOUNTAIN = EMERALD_GENERAL_MATERIALS.findIndex((m) => m.name === 'Mountain and cliff')

/**
 * The mountain blocks that are a plateau's top, not its faces, rims or
 * corners: the pink rock a player walks on above a cliff. By outline role
 * they are indistinguishable from a face — 0x71 and the face 0x7c are both
 * "interior" — so they are named. They are exactly the mountain blocks
 * retail Emerald walks on in more than a fifth of their placements (0x6c 33%,
 * 0x71 37%, 0xbe 40%); every other untagged one is walked in under 20%
 * (rims 0x69, 0x81, 0xbf 7–9%, 0x191 3 of 16) and most never.
 */
export const PLATEAU_TOPS: ReadonlySet<number> = new Set([0x6c, 0x71, 0xbe])

/**
 * Whether a block answered from the verified table is a wall by what it is:
 * a tree's own piece (crown, trunk, side), or a mountain's face, side, rim
 * or corner. Plateau tops, ledges, cave mouths and anything surfed are not.
 * Learned blocks have no such answer and keep to the placement evidence.
 */
export function isWallPiece(
  id: number,
  row: { readonly material: number; readonly tree: string; readonly tag: string },
  surf: boolean
): boolean {
  if (TREE_WALL_JOBS.has(row.tree)) return true
  return row.material === MOUNTAIN && row.tag === '' && !surf && !PLATEAU_TOPS.has(id)
}

const PALETTE = [
  '#2563eb',
  '#9a5b2a',
  '#16a34a',
  '#eab308',
  '#a855f7',
  '#06b6d4',
  '#ef4444',
  '#84cc16',
  '#f97316',
  '#64748b',
  '#ec4899',
  '#14b8a6',
  '#facc15',
  '#7c3aed',
  '#0ea5e9',
  '#a16207'
]

/**
 * Defaults measured on retail Emerald in learning mode (fingerprint withheld),
 * scored against the verified table — roles agreeing, by placements:
 *
 * ```
 * resolution  merge   materials  roles agree
 *    1.0       off       18        88.0%
 *    1.5       off       22        93.3%
 *    1.5       0.25      21        94.9%
 *    1.5       0.25      21        95.1%   ← default, with block colours
 *    2.0       0.3       26        94.2%
 * ```
 */
export function learnTileSense(
  input: TileSenseInput,
  gamma = 1.5,
  mergeShare = 0.25,
  /** Share of a corner's one-sided pixels that must be the other material's before it moves. */
  colourMargin = 0.6
): TileSense {
  const { first, count } = input
  const own = (id: number): boolean => id >= first && id < first + count
  const freq = new Float64Array(count)
  const walk = new Float64Array(count)
  const collisions = new Float64Array(count * 4)
  const elevations = new Float64Array(count * 16)
  const right = new Float64Array(count * count)
  const down = new Float64Array(count * count)
  const downRight = new Float64Array(count * count)
  const downLeft = new Float64Array(count * count)
  // Per block, per side: neighbour id → times. Neighbours outside the tileset
  // are kept (as their own ids) so they count as "something else".
  const sides = Array.from({ length: count }, () => SIDES.map(() => new Map<number, number>()))
  let cellsRead = 0

  for (const grid of input.grids) {
    const { width, height, cells } = grid
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const cell = decodeMapCell(cells[y * width + x])
        if (!own(cell.metatileId)) continue
        const a = cell.metatileId - first
        cellsRead += 1
        freq[a] += 1
        if (cell.collision === 0) walk[a] += 1
        collisions[a * 4 + cell.collision] += 1
        elevations[a * 16 + cell.elevation] += 1
        SIDES.forEach(([dx, dy], k) => {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) return
          const b = decodeMapCell(cells[ny * width + nx]).metatileId
          const m = sides[a][k]
          m.set(b, (m.get(b) ?? 0) + 1)
          if (!own(b)) return
          if (k === 3) right[a * count + (b - first)] += 1
          if (k === 1) down[a * count + (b - first)] += 1
          if (k === 7) downRight[a * count + (b - first)] += 1
          if (k === 6) downLeft[a * count + (b - first)] += 1
        })
      }
    }
  }

  const used = [...Array(count).keys()].filter((i) => freq[i] > 0)
  const pairList = (): TileSense['pairs'] => {
    const right: [number, number, number][] = []
    const down: [number, number, number][] = []
    const dr: [number, number, number][] = []
    const dl: [number, number, number][] = []
    for (const a of used)
      for (const b of used) {
        const r = rightCounts[a * count + b]
        const d = downCounts[a * count + b]
        if (r) right.push([first + a, first + b, r])
        if (d) down.push([first + a, first + b, d])
        if (downRight[a * count + b]) dr.push([first + a, first + b, downRight[a * count + b]])
        if (downLeft[a * count + b]) dl.push([first + a, first + b, downLeft[a * count + b]])
      }
    return { right, down, downRight: dr, downLeft: dl }
  }
  const rightCounts = right
  const downCounts = down
  const finish = (
    materials: readonly SenseMaterial[],
    pick: (local: number) => { material: number; role?: TileRole; tree?: string; tag?: string },
    materialOfId: (id: number) => number
  ): TileSense => {
    const tiles: SenseTile[] = used.map((i) => {
      const id = first + i
      const known = pick(i)
      const role = known.role ?? roleFromShares(shareOf(i, materialOfId))
      const tag = known.tag ?? behaviorTag(input.behaviorName(id))
      const surf = SURF.test(input.behaviorName(id))
      // Only a verified row (`tree` set) says what a block is; see `isWallPiece`.
      const wall =
        known.tree !== undefined &&
        isWallPiece(id, { material: known.material, tree: known.tree, tag }, surf)
      return {
        id,
        material: known.material,
        role,
        tree: known.tree ?? '',
        tag,
        surf,
        wall,
        uses: freq[i],
        // A heavily used tileset can contain walkable placements of a wall.
        // Preserve the known wall behavior when learning other placements.
        walk: wall ? 0 : walk[i] / freq[i],
        collision: wall ? mode(collisions, i * 4 + 1, 3) + 1 : mode(collisions, i * 4, 4),
        elevation: mode(elevations, i * 16, 16),
        neighbours: sides[i].map((m) => {
          const byMaterial = new Map<number, number>()
          for (const [b, c] of m) {
            const mb = materialOfId(b)
            byMaterial.set(mb, (byMaterial.get(mb) ?? 0) + c)
          }
          return [...byMaterial].sort((x, y) => y[1] - x[1]).slice(0, 8)
        })
      }
    })
    const contexts = new Map<number, number>()
    for (const { width, height, cells } of input.grids)
      for (let y = 0; y < height; y += 1)
        for (let x = 0; x < width; x += 1) {
          const id = cells[y * width + x] & 0x3ff
          if (!own(id)) continue
          const mine = materialOfId(id)
          let mask = 0
          for (let k = 0; k < 8; k += 1) {
            const nx = x + SIDES[k][0]
            const ny = y + SIDES[k][1]
            const off = nx < 0 || ny < 0 || nx >= width || ny >= height
            if (off || materialOfId(cells[ny * width + nx] & 0x3ff) === mine) mask |= 1 << k
          }
          const key = id * 256 + mask
          contexts.set(key, (contexts.get(key) ?? 0) + 1)
        }
    return {
      contexts: [...contexts].map(([key, n]) => [Math.floor(key / 256), key % 256, n] as const),
      source: verified ? 'verified' : 'learned',
      inherited: verified ? used.length : inheritedCount,
      pairs: pairList(),
      materials,
      tiles,
      mapsRead: input.grids.length,
      cellsRead
    }
  }
  const shareOf = (i: number, materialOfId: (id: number) => number): number[] =>
    sides[i].map((m) => {
      let seen = 0
      let same = 0
      const mine = materialOfId(first + i)
      for (const [b, c] of m) {
        seen += c
        if (materialOfId(b) === mine && mine >= 0) same += c
      }
      return seen ? same / seen : 1
    })

  const verified = first === 0 && input.fingerprint === EMERALD_GENERAL_FINGERPRINT
  const table = new Map(EMERALD_GENERAL_TILES.map((row) => [row[0], row]))
  // A derived outdoor tileset can retain reference material classifications.
  const inherit = new Map<number, (typeof EMERALD_GENERAL_TILES)[number]>()
  if (!verified && first === 0 && input.blockFingerprint) {
    for (const i of used) {
      const row = table.get(i)
      if (row && input.blockFingerprint(i) === EMERALD_GENERAL_BLOCK_HASHES[i]) inherit.set(i, row)
    }
  }
  const inheritedCount = inherit.size
  if (verified) {
    const unknown = EMERALD_GENERAL_MATERIALS.length
    const materials = [
      ...EMERALD_GENERAL_MATERIALS,
      { name: 'Not in the verified table', color: '#71717a' }
    ]
    const materialOfId = (id: number): number => table.get(id)?.[1] ?? -1
    return finish(
      materials,
      (i) => {
        const row = table.get(first + i)
        if (!row) return { material: unknown }
        return { material: row[1], role: row[2] as TileRole, tree: row[3], tag: row[4] }
      },
      materialOfId
    )
  }

  /**
   * Moves a corner to the material it is drawn in.
   *
   * A corner touches the outside on five of its eight sides, so placement
   * alone files a sand path's corners with the grass around them, and then
   * reads them inside out (top-left as bottom-right). The art settles it,
   * exactly rather than by eye: pixel art draws from palettes, so a block's
   * pixels either use colours only one of the two materials uses or they do
   * not. The sand-path corner's pixels are mostly sand-only colours; a roof's
   * corner, which also touches grass, is mostly roof colours, and stays.
   *
   * Measured on retail Emerald in learning mode: roles agreeing rise from 315
   * to 317 blocks (94.9% → 95.1% of placements) and nothing that was right
   * breaks, at any margin from 0.5 to 0.8. Tried and dropped: mean colour
   * (moved true building corners out of their buildings — a roof edge is far
   * from a building's average), letting any corner move (broke mountain
   * corners), and letting edges move too (fixes the last two sand-path
   * corners but files three tree tips in tall grass with the trees).
   */
  const refileByColour = (group: Map<number, number>): Map<number, number> => {
    const groupOfId = (id: number): number =>
      own(id) && group.has(id - first) ? group.get(id - first)! : -1
    const coloursOf = new Map<number, ReadonlyMap<number, number>>()
    for (const i of group.keys()) {
      const c = input.colours!(first + i)
      if (c) coloursOf.set(i, c)
    }
    const roleOf = new Map<number, TileRole>()
    for (const i of group.keys()) roleOf.set(i, roleFromShares(shareOf(i, groupOfId)))
    // Each group's palette: the colours its inside blocks are drawn with (all
    // its blocks when none reads as inside).
    const palette = new Map<number, Set<number>>()
    for (const insideOnly of [true, false]) {
      for (const [i, g] of group) {
        if (insideOnly && roleOf.get(i) !== 'interior') continue
        if (!insideOnly && palette.has(g)) continue
        const set = palette.get(g) ?? new Set<number>()
        for (const rgb of coloursOf.get(i)?.keys() ?? []) set.add(rgb)
        palette.set(g, set)
      }
    }
    // Only a background — a group that is mostly one block, like plain grass —
    // gives corners away: that is where another material's corners get filed,
    // while a material's own corners sit in a group of their own pieces.
    const uses = new Map<number, number>()
    const top = new Map<number, number>()
    for (const [i, g] of group) {
      uses.set(g, (uses.get(g) ?? 0) + freq[i])
      top.set(g, Math.max(top.get(g) ?? 0, freq[i]))
    }
    const out = new Map(group)
    for (const [i, g] of group) {
      const role = roleOf.get(i)!
      const colours = coloursOf.get(i)
      if (!colours || !role.startsWith('corner') || top.get(g)! / uses.get(g)! < 0.6) continue
      const share = shareOf(i, groupOfId)
      const across = new Map<number, number>()
      for (let k = 0; k < 4; k += 1) {
        if (share[k] > 0.3) continue
        for (const [b, n] of sides[i][k]) {
          const gb = groupOfId(b)
          if (gb >= 0 && gb !== g) across.set(gb, (across.get(gb) ?? 0) + n)
        }
      }
      const other = [...across].sort((a, b) => b[1] - a[1])[0]?.[0]
      const mine = palette.get(g)
      const theirs = other === undefined ? undefined : palette.get(other)
      if (!mine || !theirs) continue
      // Pixels in colours only one side uses; shared outlines count for neither.
      let onlyMine = 0
      let onlyTheirs = 0
      for (const [rgb, n] of colours) {
        const a = mine.has(rgb)
        const b = theirs.has(rgb)
        if (a && !b) onlyMine += n
        if (b && !a) onlyTheirs += n
      }
      if (onlyTheirs > colourMargin * (onlyMine + onlyTheirs) && onlyTheirs > onlyMine)
        out.set(i, other!)
    }
    return out
  }

  const group = mergeSplitMaterials(
    louvainGroups(
      used.filter((i) => freq[i] >= 3 && !inherit.has(i)),
      count,
      right,
      down,
      gamma
    ),
    count,
    right,
    down,
    freq,
    walk,
    mergeShare
  )
  const filed = input.colours ? refileByColour(group) : group
  const groups = [...new Set(filed.values())]
  // Inherited blocks keep the verified materials, numbered first; learned
  // groups follow them.
  const base = inherit.size ? EMERALD_GENERAL_MATERIALS.length : 0
  const unknown = base + groups.length
  const materials: SenseMaterial[] = [...(base ? EMERALD_GENERAL_MATERIALS : [])]
  materials.push(
    ...groups.map((g, k) => ({
      name: `Group ${k + 1}${dominantBehavior(
        used.filter((i) => filed.get(i) === g),
        freq,
        input,
        first
      )}`,
      color: PALETTE[k % PALETTE.length]
    }))
  )
  if (used.some((i) => !filed.has(i) && !inherit.has(i)))
    materials.push({ name: 'Too rare to group', color: '#71717a' })
  const index = new Map(groups.map((g, k) => [g, base + k]))
  const materialOfId = (id: number): number => {
    if (!own(id)) return -1
    const row = inherit.get(id - first)
    if (row) return row[1]
    return filed.has(id - first) ? index.get(filed.get(id - first)!)! : -1
  }
  return finish(
    materials,
    (i) => {
      const row = inherit.get(i)
      if (row) return { material: row[1], role: row[2] as TileRole, tree: row[3], tag: row[4] }
      return { material: filed.has(i) ? index.get(filed.get(i)!)! : unknown }
    },
    materialOfId
  )
}

function mode(counts: Float64Array, start: number, length: number): number {
  let best = 0
  for (let k = 1; k < length; k += 1) if (counts[start + k] > counts[start + best]) best = k
  return best
}

function dominantBehavior(
  locals: number[],
  freq: Float64Array,
  input: TileSenseInput,
  first: number
): string {
  const tally = new Map<string, number>()
  for (const i of locals) {
    const name = input.behaviorName(first + i)
    if (name && name !== 'MB_NORMAL') tally.set(name, (tally.get(name) ?? 0) + freq[i])
  }
  const top = [...tally].sort((a, b) => b[1] - a[1])[0]
  return top ? ` · mostly ${top[0].replace(/^MB_/, '').toLowerCase().replace(/_/g, ' ')}` : ''
}

/**
 * Joins groups that are one material split by side.
 *
 * Louvain separates a mountain's right faces from its left ones, because each
 * side's pieces stack in long runs of their own. Two such halves give each other
 * a large share of their border, and agree on walkability; two different
 * materials that merely touch (ocean and the rocks in it, grass and a path)
 * either spread their border over many neighbours or differ in walkability.
 * A background — a group that is mostly one block, like plain grass — never
 * merges: on a sparse map a path is all the grass touches, and the two would
 * otherwise read as one material.
 * Agreement with the verified table rises from 93.3% to 94.9% with it (see
 * `learnTileSense`).
 */
export function mergeSplitMaterials(
  group: Map<number, number>,
  count: number,
  right: Float64Array,
  down: Float64Array,
  freq: Float64Array,
  walk: Float64Array,
  minShare: number
): Map<number, number> {
  const out = new Map(group)
  if (minShare >= 1) return out
  for (;;) {
    const border = new Map<number, Map<number, number>>()
    const cross = new Map<number, number>()
    const uses = new Map<number, number>()
    const walks = new Map<number, number>()
    const topBlock = new Map<number, number>()
    for (const [a, ga] of out) {
      uses.set(ga, (uses.get(ga) ?? 0) + freq[a])
      topBlock.set(ga, Math.max(topBlock.get(ga) ?? 0, freq[a]))
      walks.set(ga, (walks.get(ga) ?? 0) + walk[a])
      for (const [b, gb] of out) {
        if (ga === gb) continue
        const w =
          right[a * count + b] + down[a * count + b] + right[b * count + a] + down[b * count + a]
        if (!w) continue
        const m = border.get(ga) ?? new Map<number, number>()
        border.set(ga, m)
        m.set(gb, (m.get(gb) ?? 0) + w)
        cross.set(ga, (cross.get(ga) ?? 0) + w)
      }
    }
    const background = (g: number): boolean => topBlock.get(g)! / uses.get(g)! >= 0.6
    let best: [number, number, number] | null = null
    for (const [ga, m] of border) {
      for (const [gb, w] of m) {
        if (ga >= gb || background(ga) || background(gb)) continue
        const share = Math.min(w / cross.get(ga)!, w / cross.get(gb)!)
        const walkGap = Math.abs(walks.get(ga)! / uses.get(ga)! - walks.get(gb)! / uses.get(gb)!)
        if (share >= minShare && walkGap <= 0.3 && (!best || share > best[2]))
          best = [ga, gb, share]
      }
    }
    if (!best) return out
    for (const [a, g] of out) if (g === best[1]) out.set(a, best[0])
  }
}

/** Louvain communities over the "sits next to" counts, at resolution `gamma`. */
export function louvainGroups(
  nodes: readonly number[],
  count: number,
  right: Float64Array,
  down: Float64Array,
  gamma: number
): Map<number, number> {
  const ix = new Map(nodes.map((id, k) => [id, k]))
  const adj = nodes.map(() => new Map<number, number>())
  for (const a of nodes) {
    for (const b of nodes) {
      const w = right[a * count + b] + down[a * count + b]
      if (!w) continue
      const u = ix.get(a)!
      const v = ix.get(b)!
      adj[u].set(v, (adj[u].get(v) ?? 0) + (u === v ? 2 * w : w))
      if (u !== v) adj[v].set(u, (adj[v].get(u) ?? 0) + w)
    }
  }
  const comm = louvain(adj, gamma)
  return new Map(nodes.map((id, k) => [id, comm[k]]))
}

function louvain(adj: Map<number, number>[], gamma: number): number[] {
  const m = adj.length
  const k = adj.map((e) => [...e.values()].reduce((s, w) => s + w, 0))
  const m2 = k.reduce((s, x) => s + x, 0) || 1
  const comm = [...Array(m).keys()]
  const tot = [...k]
  let moved = true
  let any = false
  while (moved) {
    moved = false
    for (let u = 0; u < m; u += 1) {
      const cu = comm[u]
      const links = new Map<number, number>()
      for (const [v, w] of adj[u]) if (v !== u) links.set(comm[v], (links.get(comm[v]) ?? 0) + w)
      tot[cu] -= k[u]
      let best = cu
      let gain = (links.get(cu) ?? 0) - (gamma * tot[cu] * k[u]) / m2
      for (const [c, w] of links) {
        const g = w - (gamma * tot[c] * k[u]) / m2
        if (g > gain + 1e-9) {
          gain = g
          best = c
        }
      }
      tot[best] += k[u]
      if (best !== cu) {
        comm[u] = best
        moved = true
        any = true
      }
    }
  }
  if (!any) return comm
  const ids = [...new Set(comm)]
  const rem = new Map(ids.map((c, i) => [c, i]))
  const agg = ids.map(() => new Map<number, number>())
  for (let u = 0; u < m; u += 1) {
    for (const [v, w] of adj[u]) {
      const a = rem.get(comm[u])!
      const b = rem.get(comm[v])!
      agg[a].set(b, (agg[a].get(b) ?? 0) + w)
    }
  }
  const up = louvain(agg, gamma)
  return comm.map((c) => up[rem.get(c)!])
}
