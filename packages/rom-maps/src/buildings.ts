/**
 * The buildings a document already has, learned from where its doors are.
 *
 * Every warp standing on a door block marks a building. What the building *is*
 * — which cells around the door belong to it — is the rigid shape the door sits
 * in: blocks that are always drawn beside the same block. A house's wall piece
 * has the same roof piece above it every time it appears, in every town; the
 * tree beside that house does not, because trees sit next to anything. So the
 * shape is grown from the door across every join that is *rigid both ways* — A
 * almost always has B to its right, and B almost always has A to its left —
 * and it stops where the building meets the world.
 *
 * Read across the whole document, not the open map: the corpus is what makes a
 * join rigid. A building drawn once still comes out whole, because the trees,
 * paths and grass around it are common and their joins are not rigid.
 *
 * Nothing here reads a ROM or a project. The two backends hand over their
 * layouts and doors (`src/main/rom/map-buildings.ts`), and both get the same
 * catalogue.
 */

/** One layout, as the corpus needs it. Shared layouts are passed once. */
export interface BuildingGrid {
  /** Identifies the layout, so a layout shared by several maps counts once. */
  readonly layoutKey: string
  /** The two tilesets, as each backend names them (a pointer, a symbol). */
  readonly primary: string
  readonly secondary: string
  readonly width: number
  readonly height: number
  /** Raw map words: metatile in bits 0–9, collision 10–11, elevation 12–15. */
  readonly cells: Uint16Array
}

/** A warp that stands on a door block, on a map an outsider walks. */
export interface BuildingDoor {
  readonly layoutKey: string
  /** Where the door is found, for naming and for the catalogue's examples. */
  readonly map: { readonly group: number; readonly number: number; readonly name: string }
  readonly x: number
  readonly y: number
  /** The warp's own elevation byte, copied to the new warp. */
  readonly elevation: number
  /** Where the door leads: the interior a new building can copy, and which of its warps. */
  readonly destination: {
    readonly group: number
    readonly number: number
    readonly name: string
    readonly warpId: number
  }
}

export interface BuildingInstance {
  readonly map: BuildingDoor['map']
  /** The footprint's top-left on that map. */
  readonly x: number
  readonly y: number
  readonly destination: BuildingDoor['destination']
}

export interface BuildingTemplate {
  /** Stable for one document: the tileset pair and the blocks. */
  readonly key: string
  readonly name: string
  readonly primary: string
  readonly secondary: string
  readonly width: number
  readonly height: number
  /**
   * Row-major raw words, `width * height`; -1 where the bounding box holds a
   * cell that is not the building's (an L-shaped footprint). Collision and
   * elevation are the source map's: a building's walls carry their own.
   */
  readonly cells: readonly number[]
  /** The door, inside the box. The player enters from the cell below it. */
  readonly door: { readonly x: number; readonly y: number; readonly elevation: number }
  /** Every place it is drawn, commonest destination first. */
  readonly instances: readonly BuildingInstance[]
  /** The interior to copy: the destination most of its doors lead to. */
  readonly interior: BuildingDoor['destination']
}

/**
 * How often a join must hold, for it to hold a building together: from one
 * side nearly always, and from the other at least a quarter of the time.
 *
 * Not "nearly always both ways", which was tried first: the Pokémon Center and
 * the Mart share their bottom corner blocks, so from the corner's side the
 * door beside it is right only half the time, and both buildings lost their
 * corners. A tree beside a house drawn once is nowhere near a quarter from the
 * tree's side — trees sit beside everything — so the shape still stops there.
 */
export const RIGID_SHARE = 0.9
export const SHARED_SHARE = 0.25
/** How far from its door a building may reach. Vanilla's widest (the Battle Frontier's) is 9. */
const REACH_X = 8
const REACH_UP = 10
const REACH_DOWN = 2

/**
 * Engine split between the two halves of a pair. Both backends use 512 for
 * every layout they read here (a project's `NUM_METATILES_IN_PRIMARY`).
 */
const PRIMARY_SPLIT = 512

/** `BuildingTemplate.secondary` for a building drawn in primary blocks alone. */
export const ANY_SECONDARY = '*'

/** Whether a template's blocks mean the same on a map loading this pair. */
export const fitsPair = (template: BuildingTemplate, primary: string, secondary: string): boolean =>
  template.primary === primary &&
  (template.secondary === ANY_SECONDARY || template.secondary === secondary)

const blockKey = (grid: BuildingGrid, id: number): string =>
  id < PRIMARY_SPLIT ? `p${grid.primary}:${id}` : `s${grid.secondary}:${id}`

/** Join counts: how often each block has each block beside it, both ways. */
interface Joins {
  readonly right: Map<string, Map<string, number>>
  readonly down: Map<string, Map<string, number>>
  readonly rightTotal: Map<string, number>
  readonly leftTotal: Map<string, number>
  readonly downTotal: Map<string, number>
  readonly upTotal: Map<string, number>
}

function countJoins(grids: readonly BuildingGrid[]): Joins {
  const joins: Joins = {
    right: new Map(),
    down: new Map(),
    rightTotal: new Map(),
    leftTotal: new Map(),
    downTotal: new Map(),
    upTotal: new Map()
  }
  const add = (
    table: Map<string, Map<string, number>>,
    out: Map<string, number>,
    into: Map<string, number>,
    a: string,
    b: string
  ): void => {
    const row = table.get(a) ?? new Map<string, number>()
    row.set(b, (row.get(b) ?? 0) + 1)
    table.set(a, row)
    out.set(a, (out.get(a) ?? 0) + 1)
    into.set(b, (into.get(b) ?? 0) + 1)
  }
  const seen = new Set<string>()
  for (const grid of grids) {
    if (seen.has(grid.layoutKey)) continue
    seen.add(grid.layoutKey)
    const { width, height, cells } = grid
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1) {
        const a = blockKey(grid, cells[y * width + x] & 0x3ff)
        if (x + 1 < width) {
          const b = blockKey(grid, cells[y * width + x + 1] & 0x3ff)
          add(joins.right, joins.rightTotal, joins.leftTotal, a, b)
        }
        if (y + 1 < height) {
          const b = blockKey(grid, cells[(y + 1) * width + x] & 0x3ff)
          add(joins.down, joins.downTotal, joins.upTotal, a, b)
        }
      }
  }
  return joins
}

/** True when `a` and `b` are nearly always drawn this way round, from both sides. */
function rigid(joins: Joins, a: string, b: string, across: 'right' | 'down'): boolean {
  const n = (across === 'right' ? joins.right : joins.down).get(a)?.get(b) ?? 0
  if (n === 0) return false
  const out = (across === 'right' ? joins.rightTotal : joins.downTotal).get(a) ?? 0
  const into = (across === 'right' ? joins.leftTotal : joins.upTotal).get(b) ?? 0
  const shares = [n / out, n / into]
  return Math.max(...shares) >= RIGID_SHARE && Math.min(...shares) >= SHARED_SHARE
}

/**
 * The cells of the building a door sits in, as indices into its grid: the
 * rigid shape grown from the door, kept within reach of it.
 */
function buildingFootprint(
  grid: BuildingGrid,
  joins: Joins,
  doorX: number,
  doorY: number
): number[] {
  const { width, height, cells } = grid
  const key = (i: number): string => blockKey(grid, cells[i] & 0x3ff)
  const inReach = (x: number, y: number): boolean =>
    x >= 0 &&
    y >= 0 &&
    x < width &&
    y < height &&
    Math.abs(x - doorX) <= REACH_X &&
    y - doorY >= -REACH_UP &&
    y - doorY <= REACH_DOWN
  const start = doorY * width + doorX
  const found = new Set([start])
  const queue = [start]
  while (queue.length) {
    const i = queue.shift()!
    const x = i % width
    const y = Math.floor(i / width)
    const steps: [number, number, boolean][] = [
      [x + 1, y, true],
      [x - 1, y, true],
      [x, y + 1, false],
      [x, y - 1, false]
    ]
    for (const [nx, ny, horizontal] of steps) {
      if (!inReach(nx, ny)) continue
      const j = ny * width + nx
      if (found.has(j)) continue
      // The join is read in the direction it is drawn: left to right, top to bottom.
      const [a, b] = nx > x || ny > y ? [key(i), key(j)] : [key(j), key(i)]
      if (!rigid(joins, a, b, horizontal ? 'right' : 'down')) continue
      found.add(j)
      queue.push(j)
    }
  }
  return fillNotches(found, width, height, inReach)
}

/**
 * Takes in the cells a building wraps round on two sides or more.
 *
 * A block shared between buildings, or common elsewhere, joins its building
 * weakly: the Pokémon Center's bottom-left corner and the middle column of a
 * Dewford house's roof are both drawn in many places, so the rigid growth
 * leaves a notch or a slot where they are. A cell held by the building on two
 * of its four sides is inside it. A tree beside a building touches it on one.
 */
function fillNotches(
  found: Set<number>,
  width: number,
  height: number,
  inReach: (x: number, y: number) => boolean
): number[] {
  const xs = [...found].map((i) => i % width)
  const ys = [...found].map((i) => Math.floor(i / width))
  const [left, right, top, bottom] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys)
  ]
  for (let grew = true; grew;) {
    grew = false
    for (let y = top; y <= bottom; y += 1)
      for (let x = left; x <= right; x += 1) {
        const i = y * width + x
        if (found.has(i) || !inReach(x, y)) continue
        const held = [
          [x - 1, y],
          [x + 1, y],
          [x, y - 1],
          [x, y + 1]
        ].filter(
          ([nx, ny]) =>
            nx >= 0 && nx < width && ny >= 0 && ny < height && found.has(ny * width + nx)
        ).length
        if (held < 2) continue
        found.add(i)
        grew = true
      }
  }
  return [...found]
}

/** "OldaleTown_PokemonCenter_1F" → "Pokemon Center 1F"; '' when nothing is left. */
export function buildingNameFromInterior(name: string): string {
  const parts = name.split('_')
  const rest = (parts.length > 1 ? parts.slice(1) : parts).join(' ')
  return rest
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/\bPokemon\b/g, 'Pokémon')
    .trim()
}

/**
 * Every building the document draws, grouped by identical footprint, the
 * commonest first.
 *
 * A footprint is kept when it is a building rather than a door in a wall: at
 * least four cells, and the cell below the door is not part of it (the player
 * has to stand somewhere to go in). Footprints holding a second warp door are
 * left out — wiring two doors to one interior is not something one placement
 * should guess at.
 */
export function findBuildings(
  grids: readonly BuildingGrid[],
  doors: readonly BuildingDoor[],
  /** Names a building group for a backend that has no map names (a ROM). */
  fallbackName: (
    template: Omit<BuildingTemplate, 'name' | 'key' | 'instances' | 'interior'>
  ) => string = (t) => `Building ${t.width}×${t.height}`
): BuildingTemplate[] {
  const joins = countJoins(grids)
  const byLayout = new Map(grids.map((grid) => [grid.layoutKey, grid]))
  const doorCells = new Map<string, Set<number>>()
  for (const door of doors) {
    const grid = byLayout.get(door.layoutKey)
    if (!grid) continue
    const set = doorCells.get(door.layoutKey) ?? new Set<number>()
    set.add(door.y * grid.width + door.x)
    doorCells.set(door.layoutKey, set)
  }

  const groups = new Map<
    string,
    {
      template: Omit<BuildingTemplate, 'name' | 'key' | 'instances' | 'interior'>
      instances: BuildingInstance[]
    }
  >()
  const placed = new Set<string>()
  for (const door of doors) {
    const grid = byLayout.get(door.layoutKey)
    if (!grid) continue
    // A layout shared by two maps draws its buildings once.
    const where = `${door.layoutKey}:${door.x},${door.y}`
    const footprint = buildingFootprint(grid, joins, door.x, door.y)
    if (footprint.length < 4) continue
    const xs = footprint.map((i) => i % grid.width)
    const ys = footprint.map((i) => Math.floor(i / grid.width))
    const left = Math.min(...xs)
    const top = Math.min(...ys)
    const width = Math.max(...xs) - left + 1
    const height = Math.max(...ys) - top + 1
    const inside = new Set(footprint)
    if (inside.has((door.y + 1) * grid.width + door.x)) continue
    const otherDoors = [...(doorCells.get(door.layoutKey) ?? [])].filter(
      (i) => i !== door.y * grid.width + door.x && inside.has(i)
    )
    if (otherDoors.length) continue

    const cells: number[] = []
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1) {
        const i = (top + y) * grid.width + left + x
        cells.push(inside.has(i) ? grid.cells[i] : -1)
      }
    // A building drawn only in primary blocks belongs to every map on that
    // primary — the Pokémon Center is the same sixteen blocks in sixteen towns
    // whose secondaries all differ.
    const primaryOnly = cells.every((c) => c < 0 || (c & 0x3ff) < PRIMARY_SPLIT)
    const template = {
      primary: grid.primary,
      secondary: primaryOnly ? ANY_SECONDARY : grid.secondary,
      width,
      height,
      cells,
      door: { x: door.x - left, y: door.y - top, elevation: door.elevation }
    }
    // The pair, the shape and the blocks; permissions are the source's and
    // may differ between two copies of one house without making it another.
    const key = [
      template.primary,
      template.secondary,
      width,
      height,
      template.door.x,
      template.door.y,
      cells.map((c) => (c < 0 ? -1 : c & 0x3ff)).join('.')
    ].join('|')
    const group = groups.get(key) ?? { template, instances: [] }
    groups.set(key, group)
    if (placed.has(where)) continue
    placed.add(where)
    group.instances.push({ map: door.map, x: left, y: top, destination: door.destination })
  }

  const out: BuildingTemplate[] = []
  for (const [key, { template, instances }] of groups) {
    const tally = new Map<string, { destination: BuildingDoor['destination']; n: number }>()
    for (const instance of instances) {
      const id = `${instance.destination.group}.${instance.destination.number}`
      const held = tally.get(id)
      tally.set(id, { destination: instance.destination, n: (held?.n ?? 0) + 1 })
    }
    const interior = [...tally.values()].sort((a, b) => b.n - a.n)[0]!.destination
    const named = buildingNameFromInterior(interior.name)
    out.push({
      key: hashKey(key),
      name: named || fallbackName(template),
      ...template,
      instances,
      interior
    })
  }
  // Two groups that come out with one name — two house designs both leading
  // to "House 1", or a ROM's unnamed buildings — are told apart by their
  // size where it differs, and then by how common they are.
  out.sort((a, b) => b.instances.length - a.instances.length || a.name.localeCompare(b.name))
  const sized = disambiguate(out, (t) =>
    t.name.endsWith(`${t.width}×${t.height}`) ? t.name : `${t.name} ${t.width}×${t.height}`
  )
  return disambiguate(sized, (t, n) => `${t.name} (${n})`)
}

/** Renames every template whose name is shared, the first of each name included. */
function disambiguate(
  list: readonly BuildingTemplate[],
  rename: (template: BuildingTemplate, ordinal: number) => string
): BuildingTemplate[] {
  const counts = new Map<string, number>()
  for (const t of list) counts.set(t.name, (counts.get(t.name) ?? 0) + 1)
  const seen = new Map<string, number>()
  return list.map((t) => {
    if ((counts.get(t.name) ?? 0) < 2) return t
    const n = (seen.get(t.name) ?? 0) + 1
    seen.set(t.name, n)
    return { ...t, name: rename(t, n) }
  })
}

/** FNV-1a, so a template key is short enough to send and stable for one document. */
function hashKey(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0')
}

/**
 * Where a copied interior's way out should stand: the donor's doorway when it
 * is on the room and on a warp block, else the warp block nearest to it.
 *
 * Found on the user's hack, in the game: its PetalburgCity_House1 warps sit on
 * row 8 of a 17×8 room. New Map clamps that into the room, onto plain floor,
 * and the player who walked in could not walk out. The doormat two squares
 * along was there all the time.
 */
export function doorwayIn(
  grid: { readonly width: number; readonly height: number; readonly cells: Uint16Array },
  isWarpBlock: (metatileId: number) => boolean,
  preferred: { readonly x: number; readonly y: number }
): { x: number; y: number } {
  const { width, height, cells } = grid
  const on = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && isWarpBlock(cells[y * width + x] & 0x3ff)
  if (on(preferred.x, preferred.y)) return { ...preferred }
  let best: { x: number; y: number; d: number } | null = null
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      if (!on(x, y)) continue
      const d = Math.abs(x - preferred.x) + Math.abs(y - preferred.y)
      if (!best || d < best.d) best = { x, y, d }
    }
  return best
    ? { x: best.x, y: best.y }
    : {
        x: Math.min(Math.max(preferred.x, 0), width - 1),
        y: Math.min(Math.max(preferred.y, 0), height - 1)
      }
}

/** Behaviours a way out of a room stands on. */
export const WARP_BEHAVIOR = /^MB_(.*_ARROW_WARP|.*_DOOR|.*WARP.*)$/
