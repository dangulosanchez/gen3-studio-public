import type { MapRender } from '@gen3/contracts'
import {
  composeMetatileRgba,
  METATILE_PIXELS,
  type Metatile,
  type MetatileCapacities,
  type TilesetPixelPair
} from '@gen3/rom-maps'
import { capacitiesOf, createMetatileReader, metatileCountOf, tilesetPairOf } from './payload'
import type { PaintPattern, PendingCell } from './tools'

/**
 * Mirroring a held stamp, honestly.
 *
 * Reversing the cells of a stamp is not a mirror. A 2×2 cliff corner read
 * right to left is the left half of a cliff placed where the right half goes,
 * with every block's art still facing the original way. Gen III tilesets draw
 * the other-handed piece as a block of its own — a left cliff edge and a right
 * one, a door frame's two jambs — so a real mirror reverses the order *and*
 * swaps each block for the one whose pixels are its reflection. When a block
 * has no such partner the tileset cannot draw the mirror at all, and saying so
 * beats stamping something that only looks mirrored from far away.
 */

export type MirrorAxis = 'horizontal' | 'vertical'

/** For every block, the block that draws its reflection; -1 where none does. */
export interface TwinTable {
  readonly horizontal: Int32Array
  readonly vertical: Int32Array
}

const BYTES_PER_BLOCK = METATILE_PIXELS * METATILE_PIXELS * 4

/**
 * Finds every block's mirrored counterpart by comparing composed pixels.
 *
 * Pixels, not tilemap entries: the same picture can be built from different
 * tiles, palettes or flip bits, and the mapper is matching what they see. Both
 * layers are composed exactly as the palette draws them, so a twin is a block
 * that would look identical to the reflection in the palette and on the map.
 *
 * A symmetric block is its own twin. Where several blocks draw the same
 * reflection — tilesets carry duplicates, blank ones above all — the one that
 * also *behaves* like the original wins: same behavior and same layer type.
 * Two blocks can look alike and differ there, and a mirrored door that lost
 * its warp, or a ledge that stopped being jumpable, is a bug nobody would see
 * in the palette. Only when no lookalike matches does the lowest id win, so
 * the answer never depends on iteration order either way.
 */
export function buildTwinTable(
  count: number,
  metatileFor: (id: number) => Metatile | null,
  pair: TilesetPixelPair,
  capacities: MetatileCapacities
): TwinTable {
  const pixels = new Uint8Array(count * BYTES_PER_BLOCK)
  const present = new Uint8Array(count)
  for (let id = 0; id < count; id += 1) {
    const metatile = metatileFor(id)
    if (!metatile) continue
    present[id] = 1
    composeMetatileRgba(metatile, pair, capacities, pixels.subarray(id * BYTES_PER_BLOCK))
  }

  // The whole 16×16 picture is the key, not a hash of it, so two blocks only
  // count as the same when every pixel is.
  const keyOf = (bytes: Uint8Array): string =>
    String.fromCharCode(...new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2))
  // Every block with a given picture, in id order.
  const allWith = new Map<string, number[]>()
  const keys: string[] = []
  const attributes: (number | null)[] = []
  for (let id = 0; id < count; id += 1) {
    const key = present[id]
      ? keyOf(pixels.subarray(id * BYTES_PER_BLOCK, (id + 1) * BYTES_PER_BLOCK))
      : ''
    keys.push(key)
    const metatile = present[id] ? metatileFor(id) : null
    // Behavior and layer type together; the bits a picture cannot show.
    attributes.push(
      metatile ? metatile.attributes.behavior | (metatile.attributes.layerType << 8) : null
    )
    if (!present[id]) continue
    const same = allWith.get(key)
    if (same) same.push(id)
    else allWith.set(key, [id])
  }
  const twinOf = (id: number, key: string): number => {
    const candidates = allWith.get(key)
    if (!candidates) return -1
    return candidates.find((other) => attributes[other] === attributes[id]) ?? candidates[0]
  }

  const reflected = new Uint8Array(BYTES_PER_BLOCK)
  const twinsAlong = (axis: MirrorAxis): Int32Array => {
    const twins = new Int32Array(count).fill(-1)
    for (let id = 0; id < count; id += 1) {
      if (!present[id]) continue
      reflect(pixels.subarray(id * BYTES_PER_BLOCK), reflected, axis)
      const key = keyOf(reflected)
      twins[id] = key === keys[id] ? id : twinOf(id, key)
    }
    return twins
  }

  return { horizontal: twinsAlong('horizontal'), vertical: twinsAlong('vertical') }
}

/** Writes one block's 16×16 RGBA reflected along an axis. */
function reflect(source: Uint8Array, target: Uint8Array, axis: MirrorAxis): void {
  const last = METATILE_PIXELS - 1
  for (let y = 0; y < METATILE_PIXELS; y += 1) {
    for (let x = 0; x < METATILE_PIXELS; x += 1) {
      const from =
        axis === 'horizontal' ? y * METATILE_PIXELS + last - x : (last - y) * METATILE_PIXELS + x
      const to = (y * METATILE_PIXELS + x) * 4
      target.set(source.subarray(from * 4, from * 4 + 4), to)
    }
  }
}

/**
 * Twin tables, one per render.
 *
 * Built the first time somebody mirrors on a map and kept for as long as that
 * render is — a repaint of a thousand blocks is not free, and nothing that
 * changes the tileset survives without producing a new render anyway.
 */
const tables = new WeakMap<MapRender, TwinTable>()

export function twinTableOf(render: MapRender): TwinTable {
  let table = tables.get(render)
  if (!table) {
    table = buildTwinTable(
      metatileCountOf(render),
      createMetatileReader(render),
      tilesetPairOf(render),
      capacitiesOf(render)
    )
    tables.set(render, table)
  }
  return table
}

export type MirrorResult =
  | { readonly ok: true; readonly pattern: PaintPattern }
  | { readonly ok: false; readonly missing: number; readonly blocks: number }

/**
 * A stamp, mirrored: its cells reversed along the axis and every block swapped
 * for its twin.
 *
 * Collision and elevation travel with their cell, because they describe the
 * square and not the art — a walkable square stays walkable wherever the
 * mirror moves it. All or nothing: if any block has no twin the stamp is not
 * changed, and the counts say how much of it the tileset cannot draw.
 */
export function mirrorPattern(
  pattern: PaintPattern,
  axis: MirrorAxis,
  twins: TwinTable
): MirrorResult {
  const along = twins[axis]
  let blocks = 0
  let missing = 0
  for (const cell of pattern.cells) {
    if (cell.metatileId === undefined) continue
    blocks += 1
    if ((along[cell.metatileId] ?? -1) < 0) missing += 1
  }
  if (missing > 0) return { ok: false, missing, blocks }

  const { width, height } = pattern
  const cells: PendingCell[] = []
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from =
        axis === 'horizontal' ? y * width + (width - 1 - x) : (height - 1 - y) * width + x
      const cell = pattern.cells[from]
      cells.push(
        cell.metatileId === undefined ? cell : { ...cell, metatileId: along[cell.metatileId] }
      )
    }
  }
  return { ok: true, pattern: { width, height, cells } }
}
