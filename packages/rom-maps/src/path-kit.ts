import type { MaterialEdit } from './autotile'
import { derivePieceSet, type PairCounts, type PieceSet } from './reshape'
import { roleFromShares } from './tile-sense'

/**
 * Path kits: the pieces of one path, found from the inside piece — and of a
 * body of water or a mountain, which are filled shapes the same way.
 *
 * The material brush paints a learned material, and a material is "what sits
 * together": on retail Emerald "Ground details" is 35 blocks of which 28 are
 * fences, signs and flowerbeds, because paths sit beside them. Painting a path
 * with it put a fence on the edge. A kit is narrower — one inside piece, its
 * four edges, four corners and four inside bends, found by walking how Game
 * Freak's maps join that piece (as Fix shapes walks a cliff) — and only blocks
 * a player can walk on may fill a slot, so a fence never can.
 */

/** What the path tools need to know about a block (a `SenseTile` fits). */
export interface PathBlock {
  readonly id: number
  readonly role: string
  readonly material: number
  readonly uses: number
  readonly collision: number
  readonly elevation: number
  readonly tag: string
  /** Water a player surfs on (pond, ocean, currents…); absent reads as land. */
  readonly surf?: boolean
  /** Tree job, or '' for anything that is not a tree. */
  readonly tree?: string
  /** Per side (N S W E NW NE SW SE): [material, times], as `SenseTile.neighbours`. */
  readonly neighbours?: readonly (readonly (readonly [number, number])[])[]
}

/**
 * What a kit draws. A path is walked on and takes walkable pieces only. Water
 * and mountains are filled areas too — a pond is banks round water, a hill is
 * rims and cliff faces round its top — but their edges block the player, so
 * they take the pieces of their own material instead.
 */
export type KitKind = 'path' | 'water' | 'mountain'

export interface PathKit {
  /** The piece it was found from: the inside for a path or water, the cliff face for a mountain. */
  readonly seed: number
  readonly material: number
  readonly kind: KitKind
  readonly pieces: PieceSet
}

/**
 * No collision and nothing a player acts on: a ledge or a door is not path.
 * Water counts — a beach's wet edge and the shallows' rim are surfable — but a
 * path's inside piece must be land (see `findPathKits`).
 */
export const walkable = (block: PathBlock): boolean => block.collision === 0 && block.tag === ''

/**
 * The kit for an inside piece. Slots are taken from the seed's own material
 * first, then from any block the kind allows (walkable, for a path), so a
 * tileset whose path edges were learned into the grass still gets them.
 * `cornerRank` picks the next likeliest corners, for a kit whose first guess is
 * not the one wanted.
 *
 * Water keeps its south shore on the land below it: Game Freak's pond and ocean
 * have pieces for their top and sides but none for the bottom, which is drawn
 * on the grass or sand under the water. Those slots take what the maps put
 * south of the water's inside and sides.
 */
export function derivePathKit(
  seed: number,
  blocks: ReadonlyMap<number, PathBlock>,
  pairs: PairCounts,
  cornerRank = 0,
  kind: KitKind = 'path'
): PieceSet {
  const roleOf = (id: number): string => blocks.get(id)?.role ?? ''
  const material = blocks.get(seed)?.material
  const usable = (id: number): boolean => {
    const block = blocks.get(id)
    if (!block) return false
    if (kind === 'path') return walkable(block)
    return block.material === material || (kind === 'water' && block.surf === true)
  }
  const sameMaterial = (id: number): boolean => usable(id) && blocks.get(id)?.material === material

  const walk = (allow: (id: number) => boolean): PieceSet => {
    // The top edge is what Game Freak puts north of the inside piece; failing
    // that, the bottom edge is what they put south of it.
    const best = (role: string, count: (id: number) => number): number | undefined => {
      let found: number | undefined
      let most = 0
      for (const id of blocks.keys()) {
        if (roleOf(id) !== role || !allow(id)) continue
        const c = count(id)
        if (c > most) {
          found = id
          most = c
        }
      }
      return found
    }
    const top = best('top', (id) => pairs.down.get(id)?.get(seed) ?? 0)
    if (top !== undefined) return derivePieceSet(top, 'top', pairs, roleOf, cornerRank, allow)
    const bottom = best('bottom', (id) => pairs.down.get(seed)?.get(id) ?? 0)
    if (bottom !== undefined)
      return derivePieceSet(bottom, 'bottom', pairs, roleOf, cornerRank, allow)
    return {}
  }

  const kit: Record<string, number | undefined> = {
    ...defined(walk(usable)),
    ...defined(walk(sameMaterial))
  }
  kit.interior = seed
  if (kind === 'water') {
    const below = (above: number | undefined): number | undefined => {
      if (above === undefined) return undefined
      let found: number | undefined
      let most = 0
      for (const [id, c] of pairs.down.get(above) ?? []) {
        const block = blocks.get(id)
        if (!block || block.surf || block.material === material || block.tag !== '') continue
        if (c > most) {
          found = id
          most = c
        }
      }
      return found
    }
    kit.bottom ??= below(seed)
    // A corner is the same shore as the edge beside it: the ocean's south
    // shore is beach, and grass under its corner would break the beach.
    const shore = (corner: number | undefined): number | undefined =>
      corner !== undefined &&
      blocks.get(corner)?.material === blocks.get(kit.bottom ?? -1)?.material
        ? corner
        : kit.bottom
    kit['corner-bl'] ??= shore(below(kit.left))
    kit['corner-br'] ??= shore(below(kit.right))
  }
  // A shape with no inside-bend pieces (the sand path has none) paints its
  // bends with the inside piece; the slot stays empty rather than claim one.
  for (const bend of ['inner-tl', 'inner-tr', 'inner-bl', 'inner-br'])
    if (kit[bend] === seed) delete kit[bend]
  return kit as PieceSet
}

const defined = (set: PieceSet): PieceSet =>
  Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined)) as PieceSet

const OUTLINE = ['top', 'bottom', 'left', 'right'] as const
const CORNERS = ['corner-tl', 'corner-tr', 'corner-bl', 'corner-br'] as const

/**
 * Every path, body of water and mountain a tileset has, likeliest first within
 * each kind. A kit counts when it has all four edges and at least two corners.
 * Kits that share their outline are one shape with two inside variants; the
 * commoner keeps it.
 *
 * Paths come from walkable inside pieces, water from surfable ones, mountains
 * from blocked cliff faces ("bottom" pieces) that are not trees — walked into a
 * cliff set exactly as Fix shapes does. On retail Emerald: sand path, beach,
 * shallows, town grass, long grass and pale stone; pond and ocean; and two
 * cliffs, from the faces 0x79 and 0x91. The walk from 0x79 reaches the rims
 * drawn over the sea, from 0x91 the rims over grass; both are one hill to a
 * person, and `planPathPaint` given the tiles puts down the rim for the
 * ground beside it either way.
 */
export function findPathKits(
  blocks: readonly PathBlock[],
  pairs: PairCounts,
  limit = 8
): PathKit[] {
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const roleOf = (id: number): string => byId.get(id)?.role ?? ''
  const kits: PathKit[] = []
  const seen = new Set<string>()
  const common = (b: PathBlock): boolean => b.uses >= 4 && b.tag === '' && !b.tree
  const byUse = (a: PathBlock, b: PathBlock): number => b.uses - a.uses
  const candidates: [KitKind, PathBlock[]][] = [
    [
      'path',
      blocks.filter((b) => b.role === 'interior' && common(b) && walkable(b) && !b.surf).sort(byUse)
    ],
    ['water', blocks.filter((b) => b.role === 'interior' && common(b) && b.surf).sort(byUse)],
    [
      'mountain',
      blocks.filter((b) => b.role === 'bottom' && common(b) && b.collision !== 0).sort(byUse)
    ]
  ]
  for (const [kind, seeds] of candidates) {
    let found = 0
    for (const seed of seeds) {
      const pieces =
        kind === 'mountain'
          ? derivePieceSet(
              seed.id,
              'bottom',
              pairs,
              roleOf,
              0,
              (x) => byId.get(x)?.material === seed.material
            )
          : derivePathKit(seed.id, byId, pairs, 0, kind)
      if (OUTLINE.some((slot) => pieces[slot] === undefined)) continue
      if (CORNERS.filter((slot) => pieces[slot] !== undefined).length < 2) continue
      const key = [...OUTLINE, ...CORNERS].map((slot) => pieces[slot] ?? '-').join(',')
      if (seen.has(key)) continue
      seen.add(key)
      kits.push({ seed: seed.id, material: seed.material, kind, pieces })
      if ((found += 1) >= limit) break
    }
  }
  return kits
}

/**
 * For each blocked edge piece of a kit, the other blocks of its material with
 * the same job: the same cliff rim drawn over another ground. Emerald draws
 * its cliff rims twice, once over grass (0x68–0x7a) and once over the sea
 * (0x174–0x184), with the ground in the block's bottom layer. Walking Game
 * Freak's joins from the commonest cliff face (0x79) reaches the sea set,
 * because the sea cliffs sit beside that face more often; painted on grass,
 * the sea showed through every rim. A walked-on path's edges come in one set
 * and are left alone.
 */
export function groundVariants(
  pieces: ReadonlySet<number>,
  tiles: readonly PathBlock[]
): Map<number, PathBlock[]> {
  const out = new Map<number, PathBlock[]>()
  for (const id of pieces) {
    const piece = tiles.find((t) => t.id === id)
    if (!piece || piece.collision === 0 || piece.role === 'interior') continue
    out.set(
      id,
      tiles.filter(
        (t) =>
          t.material === piece.material &&
          t.role === piece.role &&
          t.collision !== 0 &&
          t.tag === '' &&
          t.uses >= 4
      )
    )
  }
  return out
}

/** Below this share of placements against a ground, a piece is not drawn for it. */
const FOREIGN_GROUND = 0.05

/**
 * The piece, or the variant of it Game Freak puts against the ground that is
 * actually outside it: `outside` is [side, material] for each neighbour not
 * part of the shape. Learned, not listed: a piece is swapped only when the
 * maps (almost) never place it against that ground, for the variant they place
 * there most. The sea corner 0x175 has open ocean north of it 460 times in
 * its 648 uses and grass under 5% of the time; 0x68 has grass north of it 58
 * times in 107, so on grass 0x68 is taken.
 */
export function groundVariant(
  piece: number,
  outside: readonly (readonly [number, number])[],
  blockOf: (id: number) => PathBlock | undefined,
  variants: ReadonlyMap<number, readonly PathBlock[]>
): number {
  const options = variants.get(piece)
  if (!options || !outside.length) return piece
  const against = (b: PathBlock | undefined): [hit: number, seen: number] => {
    let hit = 0
    let seen = 0
    for (const [k, m] of outside)
      for (const [mm, c] of b?.neighbours?.[k] ?? []) {
        seen += c
        if (mm === m) hit += c
      }
    return [hit, seen]
  }
  const [hit, seen] = against(blockOf(piece))
  if (hit >= FOREIGN_GROUND * seen) return piece
  // Most placements, not the highest share: 0x83 is 0x68 again on another
  // layer, nine uses all on grass, and the common piece is the one meant.
  let best = piece
  let most = hit
  for (const option of options) {
    const [h] = against(option)
    if (h > most) {
      best = option.id
      most = h
    }
  }
  return best
}

/** N S W E NW NE SW SE, as `roleFromShares` reads them. */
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

/**
 * Paints a path with a kit, and re-edges the path it joins.
 *
 * Every square of the path — what was painted, and what already holds one of
 * the kit's pieces — takes the piece for which of its eight neighbours are
 * path. Nothing that is not this path is changed. A one-square-wide stroke has
 * no Gen 3 pieces (no edge is open on both sides), so it is widened to two,
 * to the right and downward.
 */
export function planPathPaint(input: {
  readonly width: number
  readonly height: number
  /** The grid as shown, unapplied paint included. */
  readonly cells: Uint16Array
  readonly painted: readonly number[]
  readonly kit: PieceSet
  readonly blockOf: (id: number) => PathBlock | undefined
  /**
   * Every block of the tileset, with its `neighbours`. Given, each edge piece
   * is the one of its job Game Freak puts against the ground actually beside
   * it (`groundVariant`): a cliff kit found through the sea cliffs paints
   * grass rims on grass.
   */
  readonly tiles?: readonly PathBlock[]
}): MaterialEdit[] {
  const { width, height, cells, kit } = input
  const at = (x: number, y: number): number | null =>
    x < 0 || y < 0 || x >= width || y >= height ? null : y * width + x
  const members = new Set(Object.values(kit).filter((v): v is number => v !== undefined))
  const variants = input.tiles ? groundVariants(members, input.tiles) : null
  for (const list of variants?.values() ?? []) for (const b of list) members.add(b.id)
  const path = new Set(input.painted)
  for (let i = 0; i < cells.length; i += 1) if (members.has(cells[i] & 0x3ff)) path.add(i)

  const laid = new Set(input.painted)
  const has = (x: number, y: number): boolean => {
    const j = at(x, y)
    return j !== null && path.has(j)
  }
  for (const i of input.painted) {
    const x = i % width
    const y = Math.floor(i / width)
    for (const [dx, dy] of [
      [1, 0],
      [0, 1]
    ]) {
      if (has(x - dx, y - dy) || has(x + dx, y + dy)) continue
      const j = at(x + dx, y + dy) ?? at(x - dx, y - dy)
      if (j === null) continue
      path.add(j)
      laid.add(j)
    }
  }

  const touched = new Set(laid)
  for (const i of laid)
    for (const [dx, dy] of SIDES) {
      const j = at((i % width) + dx, Math.floor(i / width) + dy)
      if (j !== null && path.has(j)) touched.add(j)
    }

  const edits: MaterialEdit[] = []
  for (const i of touched) {
    const x = i % width
    const y = Math.floor(i / width)
    const share = SIDES.map(([dx, dy]) => {
      const j = at(x + dx, y + dy)
      return j === null || path.has(j) ? 1 : 0
    })
    let piece = kit[roleFromShares(share) as keyof PieceSet] ?? kit.interior
    if (piece !== undefined && variants) {
      const outside: [number, number][] = []
      SIDES.forEach(([dx, dy], k) => {
        const j = at(x + dx, y + dy)
        if (j !== null && !path.has(j))
          outside.push([k, input.blockOf(cells[j] & 0x3ff)?.material ?? -1])
      })
      piece = groundVariant(piece, outside, input.blockOf, variants)
    }
    if (piece === undefined || piece === (cells[i] & 0x3ff)) continue
    const block = input.blockOf(piece)
    edits.push({
      index: i,
      metatileId: piece,
      collision: block?.collision ?? 0,
      elevation: block?.elevation ?? 3
    })
  }
  return edits
}
