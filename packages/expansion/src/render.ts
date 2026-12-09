import {
  composeMetatileRgba,
  decodeMapCell,
  decodeMetatileAttributes,
  decodeTilemapEntry,
  METATILE_PIXELS,
  type Metatile,
  type MetatileCapacities,
  type TilemapEntry,
  type TilesetPixels
} from '@gen3/rom-maps'
import type { LayoutGrid } from './layouts'
import type { TilesetData } from './tilesets'

/**
 * Drawing a project's map with the binary backend's own compositor.
 *
 * This module is deliberately thin, and that is the finding it exists to
 * demonstrate. `composeMetatileRgba` reads exactly two things from a tileset —
 * `tiles` and `palettes` — and never touches the ROM pointers around them. So
 * once the source files are decoded into those two arrays, the renderer that
 * draws a ROM draws a project, unchanged. No second drawing path, no chance of
 * the two disagreeing about tile order, flipping or palette banks.
 *
 * The same is true one level down: block data in `map.bin` is the identical
 * u16-per-metatile encoding a ROM stores, minus the compression, so
 * `decodeMapCell` applies as-is.
 */

/** Eight 16-bit tile entries per metatile. */
const TILES_PER_METATILE = 8
const METATILE_BYTES = TILES_PER_METATILE * 2

/**
 * How the id space splits between the two tilesets.
 *
 * A layout's metatile ids run continuously: everything below the primary's
 * capacity comes from the primary, the rest is re-based into the secondary.
 * The split is a property of the *primary*, not of how many metatiles it
 * happens to define — a primary that defines 400 of its 512 slots still hands
 * id 500 to the secondary.
 */
export interface RenderCapacities extends MetatileCapacities {
  readonly metatilesInPrimary: number
}

/**
 * Vanilla Emerald's split, which expansion keeps by default.
 *
 * Stated as a default rather than assumed, because a project can change these
 * in `include/constants/global.fieldmap.h`. When that matters, read them from
 * the project and pass them in; a wrong split silently draws every secondary
 * metatile as the wrong tile.
 */
export const DEFAULT_CAPACITIES: RenderCapacities = {
  tilesInPrimary: 512,
  palettesInPrimary: 6,
  metatilesInPrimary: 512
}

export interface RenderedMap {
  readonly width: number
  readonly height: number
  /** RGBA, row-major, `width * height * 4` bytes. */
  readonly rgba: Uint8Array
  /** Metatile ids the tilesets could not supply; empty on a healthy map. */
  readonly missingMetatiles: readonly number[]
}

/**
 * Parses one metatile out of a project's `metatiles.bin`.
 *
 * The ROM-side reader takes the same bytes through `RomImage` and a GBA address
 * space. Only the addressing differs, so the decoders it uses per word —
 * `decodeTilemapEntry`, `decodeMetatileAttributes` — are shared rather than
 * reimplemented here.
 */
export function readMetatileFromBytes(data: TilesetData, localIndex: number): Metatile | null {
  if (localIndex < 0 || localIndex >= data.metatileCount) return null

  const base = localIndex * METATILE_BYTES
  if (base + METATILE_BYTES > data.metatiles.length) return null

  const entries: TilemapEntry[] = []
  for (let slot = 0; slot < TILES_PER_METATILE; slot += 1) {
    const offset = base + slot * 2
    entries.push(decodeTilemapEntry(data.metatiles[offset] | (data.metatiles[offset + 1] << 8)))
  }

  const attributeOffset = localIndex * 2
  const attributes =
    attributeOffset + 2 <= data.attributes.length
      ? decodeMetatileAttributes(
          data.attributes[attributeOffset] | (data.attributes[attributeOffset + 1] << 8)
        )
      : decodeMetatileAttributes(0)

  return { index: localIndex, entries, attributes }
}

export function renderLayout(
  grid: LayoutGrid,
  primary: TilesetData | null,
  secondary: TilesetData | null,
  capacities: RenderCapacities = DEFAULT_CAPACITIES
): RenderedMap {
  const width = grid.width * METATILE_PIXELS
  const height = grid.height * METATILE_PIXELS
  const rgba = new Uint8Array(width * height * 4)

  const pair = {
    primary: primary ? graphicsView(primary) : null,
    secondary: secondary ? graphicsView(secondary) : null
  }

  // Maps repeat metatiles heavily — a route is a few hundred distinct ids over
  // tens of thousands of cells — so parsing each one once is the difference
  // between a render that feels instant and one that does not.
  const cache = new Map<number, Metatile | null>()
  const missing = new Set<number>()

  const metatileFor = (id: number): Metatile | null => {
    const cached = cache.get(id)
    if (cached !== undefined) return cached

    const fromPrimary = id < capacities.metatilesInPrimary
    const source = fromPrimary ? primary : secondary
    const local = fromPrimary ? id : id - capacities.metatilesInPrimary
    const metatile = source ? readMetatileFromBytes(source, local) : null

    if (!metatile) missing.add(id)
    cache.set(id, metatile)
    return metatile
  }

  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      const metatile = metatileFor(decodeMapCell(grid.cells[y * grid.width + x]).metatileId)
      if (!metatile) continue

      composeMetatileRgba(
        metatile,
        pair,
        capacities,
        rgba,
        x * METATILE_PIXELS,
        y * METATILE_PIXELS,
        width
      )
    }
  }

  return { width, height, rgba, missingMetatiles: [...missing].sort((a, b) => a - b) }
}

/**
 * The two arrays the compositor reads, and nothing more.
 *
 * `TilesetGraphics` also carries a header and ROM pointers, which a source
 * tileset has none of. Rather than invent addresses to satisfy a type, the
 * compositor now asks for `TilesetPixels` — which is all it ever used.
 */
function graphicsView(data: TilesetData): TilesetPixels {
  return { tiles: data.tiles, palettes: data.palettes }
}
