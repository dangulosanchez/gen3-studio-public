import { compressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import type { PreparedWrite } from './record-write'
import {
  BYTES_PER_TILE,
  encodeMetatileAttributes,
  encodeTilemapEntry,
  METATILE_BYTES,
  PALETTE_BYTES,
  readMetatile,
  TILES_PER_METATILE,
  type MetatileAttributes,
  type TilemapEntry,
  type TilesetGraphics
} from './tileset'

/**
 * An editable tileset, holding no reference to the ROM it came from.
 *
 * Everything that edits a tileset produces one of these — a hand edit, an image
 * import, an undo — and `diffDraft` is the only thing that turns one back into
 * bytes. Keeping the whole tileset rather than a list of edits is what lets the
 * validator answer questions no single edit can, like whether a palette bank is
 * over capacity.
 */
export interface TilesetDraft {
  readonly isSecondary: boolean
  /** 4bpp pixels, 32 bytes per tile. */
  readonly tiles: Uint8Array
  /** 16 banks of 16 BGR555 colours, always 256 entries. */
  readonly palettes: Uint16Array
  /** Eight entries per metatile, in local id order. */
  readonly metatiles: readonly (readonly TilemapEntry[])[]
  /** One attribute word per metatile; the same length as `metatiles`. */
  readonly attributes: readonly MetatileAttributes[]
}

/** Pixels in one 8x8 tile. */
export const TILE_PIXEL_COUNT = 64

export class TilesetDraftError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TilesetDraftError'
  }
}

/** Reads a tileset out of a ROM into an editable draft. */
export function draftFromGraphics(rom: RomImage, graphics: TilesetGraphics): TilesetDraft {
  const metatiles: TilemapEntry[][] = []
  const attributes: MetatileAttributes[] = []

  for (let local = 0; local < graphics.metatileCount; local += 1) {
    const metatile = readMetatile(rom, graphics, local)
    if (!metatile) {
      throw new TilesetDraftError(`Metatile ${local} could not be read from this tileset`)
    }
    metatiles.push([...metatile.entries])
    attributes.push(metatile.attributes)
  }

  const palettes = new Uint16Array(PALETTE_BYTES / 2)
  for (let index = 0; index < palettes.length; index += 1) {
    const low = graphics.palettes[index * 2] ?? 0
    const high = graphics.palettes[index * 2 + 1] ?? 0
    palettes[index] = low | (high << 8)
  }

  return {
    isSecondary: graphics.tileset.isSecondary,
    tiles: graphics.tiles.slice(),
    palettes,
    metatiles,
    attributes
  }
}

/** A draft with one metatile's entry replaced. */
export function withEntry(
  draft: TilesetDraft,
  metatileIndex: number,
  slot: number,
  entry: TilemapEntry
): TilesetDraft {
  const metatiles = draft.metatiles.map((entries, index) =>
    index === metatileIndex
      ? entries.map((current, at) => (at === slot ? entry : current))
      : entries
  )
  return { ...draft, metatiles }
}

/** A draft with one metatile's attributes replaced. */
export function withAttributes(
  draft: TilesetDraft,
  metatileIndex: number,
  attributes: MetatileAttributes
): TilesetDraft {
  return {
    ...draft,
    attributes: draft.attributes.map((current, index) =>
      index === metatileIndex ? attributes : current
    )
  }
}

/**
 * A draft with one tile's pixels replaced.
 *
 * `pixels` is 64 palette indices, row-major — the form an editor works in —
 * packed here into the two-per-byte, low-nibble-first layout the hardware
 * reads. Doing the packing in one place keeps every caller out of the nibble
 * order, which is the easiest thing to get backwards.
 */
export function withTilePixels(
  draft: TilesetDraft,
  localTileId: number,
  pixels: readonly number[]
): TilesetDraft {
  if (pixels.length !== TILE_PIXEL_COUNT) {
    throw new TilesetDraftError(`A tile is ${TILE_PIXEL_COUNT} pixels, not ${pixels.length}`)
  }

  const start = localTileId * BYTES_PER_TILE
  if (start < 0 || start + BYTES_PER_TILE > draft.tiles.length) {
    throw new TilesetDraftError(`Tile ${localTileId} is not in this tileset`)
  }

  const tiles = draft.tiles.slice()
  for (let index = 0; index < TILE_PIXEL_COUNT; index += 2) {
    const low = pixels[index] & 0x0f
    const high = pixels[index + 1] & 0x0f
    tiles[start + index / 2] = low | (high << 4)
  }

  return { ...draft, tiles }
}

/** One tile's 64 palette indices, unpacked for an editor. */
export function tilePixels(tiles: Uint8Array, localTileId: number): number[] {
  const start = localTileId * BYTES_PER_TILE
  const pixels: number[] = []

  for (let index = 0; index < TILE_PIXEL_COUNT; index += 1) {
    const packed = tiles[start + (index >>> 1)] ?? 0
    pixels.push(index & 1 ? packed >>> 4 : packed & 0x0f)
  }

  return pixels
}

/** A draft with one palette colour replaced. */
export function withColor(
  draft: TilesetDraft,
  bank: number,
  index: number,
  color: number
): TilesetDraft {
  const palettes = draft.palettes.slice()
  palettes[bank * 16 + index] = color
  return { ...draft, palettes }
}

/**
 * What a draft would change, relative to the ROM it was read from.
 *
 * Tile pixels are reported but never written: map tilesets store them LZ77
 * compressed, so re-encoding produces a stream of unpredictable size and needs
 * the allocator. Everything else here is fixed-width and goes through the same
 * staged path as painting.
 */
export interface DraftDiff {
  readonly writes: readonly PreparedWrite[]
  /** Tiles whose pixels differ, whether or not they could be written. */
  readonly changedTiles: number
  /**
   * Changed tiles this diff could not encode.
   *
   * Non-zero only for a compressed tileset: re-encoding LZ77 produces a stream
   * of unpredictable size, so those bytes need the allocator or a stream that
   * fits the original span. An uncompressed tileset writes its pixels in place
   * like everything else.
   */
  readonly unwritableTiles: number
  /**
   * Bytes a re-encoded compressed stream needs beyond its original span.
   *
   * Zero when the edit fits, or when it was blocked for another reason. This is
   * the number that decides whether the free-space allocator is required.
   */
  readonly shortfall: number
}

export function diffDraft(
  rom: RomImage,
  graphics: TilesetGraphics,
  draft: TilesetDraft
): DraftDiff {
  if (draft.metatiles.length !== draft.attributes.length) {
    throw new TilesetDraftError('A draft must hold one attribute word per metatile')
  }
  if (draft.metatiles.length !== graphics.metatileCount) {
    throw new TilesetDraftError('A draft cannot change how many metatiles a tileset holds')
  }

  const space = new GbaAddressSpace(rom.size)
  const metatilesOffset = space.tryToOffset(graphics.tileset.metatiles)
  const attributesOffset = space.tryToOffset(graphics.tileset.metatileAttributes)
  const palettesOffset = space.tryToOffset(graphics.tileset.palettes)

  const writes: PreparedWrite[] = []

  // Metatile entries. One patch per changed 16-bit entry rather than per
  // metatile, so an edit to one quadrant does not restate the other seven.
  if (metatilesOffset !== null) {
    for (let local = 0; local < draft.metatiles.length; local += 1) {
      const entries = draft.metatiles[local]
      if (entries.length !== TILES_PER_METATILE) {
        throw new TilesetDraftError(`Metatile ${local} must hold ${TILES_PER_METATILE} entries`)
      }

      for (let slot = 0; slot < TILES_PER_METATILE; slot += 1) {
        const offset = metatilesOffset + local * METATILE_BYTES + slot * 2
        if (offset + 2 > rom.size) continue

        const after = encodeTilemapEntry(entries[slot])
        if (after === rom.readU16LE(offset)) continue

        writes.push({
          offset,
          bytes: littleEndian(after),
          reason:
            `Metatile ${local} slot ${slot}: tile 0x${entries[slot].tileId.toString(16).toUpperCase()}, ` +
            `palette ${entries[slot].palette}` +
            `${entries[slot].flipHorizontal ? ', flipped H' : ''}` +
            `${entries[slot].flipVertical ? ', flipped V' : ''}`
        })
      }
    }
  }

  // Attributes: a parallel array at its own pointer, one word per metatile.
  if (attributesOffset !== null) {
    for (let local = 0; local < draft.attributes.length; local += 1) {
      const offset = attributesOffset + local * 2
      if (offset + 2 > rom.size) continue

      const after = encodeMetatileAttributes(draft.attributes[local])
      if (after === rom.readU16LE(offset)) continue

      writes.push({
        offset,
        bytes: littleEndian(after),
        reason:
          `Metatile ${local}: behavior 0x${draft.attributes[local].behavior.toString(16).toUpperCase()}, ` +
          `layer type ${draft.attributes[local].layerType}`
      })
    }
  }

  // Palettes are stored raw, not compressed, so a colour is two bytes in place.
  if (palettesOffset !== null) {
    for (let index = 0; index < draft.palettes.length; index += 1) {
      const offset = palettesOffset + index * 2
      if (offset + 2 > rom.size) continue

      const after = draft.palettes[index] & 0xffff
      if (after === rom.readU16LE(offset)) continue

      writes.push({
        offset,
        bytes: littleEndian(after),
        reason: `Palette bank ${Math.floor(index / 16)} colour ${index % 16}`
      })
    }
  }

  // Tile pixels.
  const tilesOffset = space.tryToOffset(graphics.tileset.tiles)
  const compressed = graphics.tileset.isCompressed
  let changedTiles = 0
  let unwritableTiles = 0
  let shortfall = 0

  const shortest = Math.min(draft.tiles.length, graphics.tiles.length)
  const changed: number[] = []
  for (let tile = 0; (tile + 1) * BYTES_PER_TILE <= shortest; tile += 1) {
    const start = tile * BYTES_PER_TILE
    for (let byte = 0; byte < BYTES_PER_TILE; byte += 1) {
      if (draft.tiles[start + byte] !== graphics.tiles[start + byte]) {
        changed.push(tile)
        break
      }
    }
  }
  changedTiles = changed.length
  if (draft.tiles.length !== graphics.tiles.length) changedTiles += 1

  if (changedTiles > 0 && tilesOffset === null) {
    unwritableTiles = changedTiles
  } else if (changedTiles > 0 && !compressed) {
    // Raw graphics: each tile is 32 bytes in place, so only the changed ones
    // are written.
    for (const tile of changed) {
      const start = tile * BYTES_PER_TILE
      const offset = (tilesOffset as number) + start
      if (offset + BYTES_PER_TILE > rom.size) {
        unwritableTiles += 1
        continue
      }
      writes.push({
        offset,
        bytes: draft.tiles.slice(start, start + BYTES_PER_TILE),
        reason: `Tile ${tile} pixels`
      })
    }
  } else if (changedTiles > 0) {
    // Compressed graphics: one tile cannot be replaced on its own, so the whole
    // stream is re-encoded. It may be written in place only if it is no longer
    // than the stream it replaces — measured, not assumed.
    const originalLength = measureGbaLz77(rom, tilesOffset as number)
    const rewritten = compressGbaLz77(draft.tiles)

    if (originalLength === null || rewritten.byteLength > originalLength) {
      unwritableTiles = changedTiles
      shortfall = originalLength === null ? 0 : rewritten.byteLength - originalLength
    } else {
      // Padded back to the original span so the room stays available: a stream
      // that shrank would otherwise ratchet the budget down on every edit.
      const padded = new Uint8Array(originalLength)
      padded.set(rewritten)

      writes.push({
        offset: tilesOffset as number,
        bytes: padded,
        reason:
          `Re-encoded tile graphics (${rewritten.byteLength} of ${originalLength} bytes used), ` +
          `${changedTiles} tile(s) changed`
      })
    }
  }

  writes.sort((left, right) => left.offset - right.offset)
  return { writes, changedTiles, unwritableTiles, shortfall }
}

function littleEndian(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff, (value >> 8) & 0xff)
}
