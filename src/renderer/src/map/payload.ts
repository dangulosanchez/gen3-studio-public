import type { ConnectedMapPayload, MapRender } from '@gen3/contracts'
import {
  composeMetatileRgba,
  decodeMapCell,
  decodeMetatileAttributes,
  encodeMapCell,
  METATILE_PIXELS,
  decodeTilemapEntry,
  TILES_PER_METATILE,
  type Metatile,
  type MetatileCapacities,
  type TilemapEntry,
  type TilesetGraphics,
  type TilesetPair
} from '@gen3/rom-maps'

/**
 * Turns the wire payload back into the shapes the compositor expects.
 *
 * Shared by the map canvas and the metatile picker so both draw metatiles the
 * same way; a picker that composed differently from the map would show tiles
 * that do not match what painting them produces.
 */

export function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * The renderer never sees a ROM, so the tileset header is a stub: only the
 * decoded graphics, palettes, and metatile count matter for drawing.
 */
function toGraphics(payload: MapRender['primary']): TilesetGraphics | null {
  if (!payload) return null
  return {
    tileset: {
      address: 0,
      isCompressed: payload.isCompressed,
      isSecondary: payload.isSecondary,
      tiles: 0,
      palettes: 0,
      metatiles: 0,
      metatileAttributes: 0,
      callback: payload.animationCallback,
      padding: new Uint8Array(2),
      raw: new Uint8Array(0)
    },
    tiles: fromBase64(payload.tilesBase64),
    palettes: fromBase64(payload.palettesBase64),
    metatileCount: payload.metatileCount,
    issues: []
  }
}

export function tilesetPairOf(render: MapRender): TilesetPair {
  return { primary: toGraphics(render.primary), secondary: toGraphics(render.secondary) }
}

/**
 * The tileset pair with one half's palettes replaced.
 *
 * Lets a preview show an unapplied colour edit: the compositor reads palettes
 * out of the pair, so overriding them there is enough to redraw a block in a
 * colour the ROM does not hold yet.
 */
export function pairWithPalettes(
  render: MapRender,
  which: 'primary' | 'secondary',
  palettes: Uint16Array
): TilesetPair {
  const pair = tilesetPairOf(render)
  const source = which === 'primary' ? pair.primary : pair.secondary
  if (!source) return pair

  const bytes = new Uint8Array(palettes.length * 2)
  palettes.forEach((color, index) => {
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = (color >> 8) & 0xff
  })

  const replaced: TilesetGraphics = { ...source, palettes: bytes }
  return which === 'primary' ? { ...pair, primary: replaced } : { ...pair, secondary: replaced }
}

export function capacitiesOf(render: MapRender): MetatileCapacities {
  return {
    tilesInPrimary: render.tilesInPrimary,
    palettesInPrimary: render.palettesInPrimary
  }
}

export function cellsOf(render: MapRender): Uint16Array {
  return new Uint16Array(fromBase64(render.cellsBase64).buffer)
}

/**
 * The map as it currently looks, unapplied strokes included.
 *
 * `cellsOf` is the ROM: what has actually been written. The canvas draws a
 * stroke the moment it is made and stages it separately, so between painting
 * and applying there are two versions of the map — and every tool that *reads*
 * cells was reading the wrong one. Selecting a region you had just painted
 * lifted the blocks that were there before, filling flooded through fresh paint
 * as though it were not there, and the eyedropper sampled underneath it.
 *
 * A tool must act on what the person can see. That is this.
 */
export function visibleCells(
  cells: Uint16Array,
  pending: ReadonlyMap<number, { metatileId?: number; collision?: number; elevation?: number }>
): Uint16Array {
  if (pending.size === 0) return cells

  const composed = cells.slice()
  for (const [index, edit] of pending) {
    if (index < 0 || index >= composed.length) continue
    const cell = decodeMapCell(composed[index])
    composed[index] = encodeMapCell({
      metatileId: edit.metatileId ?? cell.metatileId,
      collision: edit.collision ?? cell.collision,
      elevation: edit.elevation ?? cell.elevation
    })
  }
  return composed
}

/** Total metatiles available to this map across both tilesets. */
export function metatileCountOf(render: MapRender): number {
  const secondary = render.secondary?.metatileCount ?? 0
  return render.metatilesInPrimary + secondary
}

/**
 * Builds a cached metatile lookup over the combined id space.
 *
 * Ids below the primary count come from the primary tileset; the rest from the
 * secondary, re-based to its own table.
 */
/**
 * The only thing a metatile lookup needs.
 *
 * Both the open map and a connected one satisfy this, so neighbours are read
 * through the same code rather than a parallel copy.
 */
export interface MetatileSource {
  readonly metatilesInPrimary: number
  readonly primary: TilesetWords | null
  readonly secondary: TilesetWords | null
}

interface TilesetWords {
  readonly metatilesBase64: string
  /** Absent on payloads built before attributes were carried; treated as zero. */
  readonly attributesBase64?: string
}

export function createMetatileReader(render: MetatileSource): (id: number) => Metatile | null {
  const wordsOf = (base64: string | undefined): Uint16Array =>
    base64 ? new Uint16Array(fromBase64(base64).buffer) : new Uint16Array(0)

  const primaryWords = wordsOf(render.primary?.metatilesBase64)
  const secondaryWords = wordsOf(render.secondary?.metatilesBase64)
  const primaryAttributes = wordsOf(render.primary?.attributesBase64)
  const secondaryAttributes = wordsOf(render.secondary?.attributesBase64)
  const cache = new Map<number, Metatile | null>()

  return (id: number): Metatile | null => {
    const cached = cache.get(id)
    if (cached !== undefined) return cached

    const isPrimary = id < render.metatilesInPrimary
    const words = isPrimary ? primaryWords : secondaryWords
    const attributeWords = isPrimary ? primaryAttributes : secondaryAttributes
    const local = isPrimary ? id : id - render.metatilesInPrimary
    const start = local * TILES_PER_METATILE

    let metatile: Metatile | null = null
    if (local >= 0 && start + TILES_PER_METATILE <= words.length) {
      const entries: TilemapEntry[] = []
      for (let slot = 0; slot < TILES_PER_METATILE; slot += 1) {
        entries.push(decodeTilemapEntry(words[start + slot]))
      }
      metatile = {
        index: local,
        entries,
        attributes: decodeMetatileAttributes(attributeWords[local] ?? 0)
      }
    }

    cache.set(id, metatile)
    return metatile
  }
}

/**
 * Composes a connected map to RGBA.
 *
 * A neighbour carries its own tilesets, so it is composed with those rather
 * than the open map's: connected maps frequently differ in their secondary
 * set, and reusing the wrong one draws entirely wrong tiles.
 */
export function composeNeighbour(neighbour: ConnectedMapPayload): ImageData | null {
  if (neighbour.width < 1 || neighbour.height < 1) return null

  const pair: TilesetPair = {
    primary: toGraphics(neighbour.primary),
    secondary: toGraphics(neighbour.secondary)
  }
  const capacities: MetatileCapacities = {
    tilesInPrimary: neighbour.tilesInPrimary,
    palettesInPrimary: neighbour.palettesInPrimary
  }

  const reader = createMetatileReader(neighbour)

  const cells = new Uint16Array(fromBase64(neighbour.cellsBase64).buffer)
  const width = neighbour.width * METATILE_PIXELS
  const height = neighbour.height * METATILE_PIXELS
  const rgba = new Uint8ClampedArray(width * height * 4)
  const buffer = new Uint8Array(rgba.buffer)

  for (let y = 0; y < neighbour.height; y += 1) {
    for (let x = 0; x < neighbour.width; x += 1) {
      const metatile = reader(cells[y * neighbour.width + x] & 0x03ff)
      if (!metatile) continue
      composeMetatileRgba(
        metatile,
        pair,
        capacities,
        buffer,
        x * METATILE_PIXELS,
        y * METATILE_PIXELS,
        width
      )
    }
  }

  return new ImageData(rgba, width, height)
}
