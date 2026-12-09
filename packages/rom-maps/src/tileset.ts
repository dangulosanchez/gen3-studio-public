import { decompressGbaLz77 } from '@gen3/gba-graphics/lz77'
import {
  BinaryReader,
  BinaryWriter,
  GbaAddressSpace,
  type GbaPointer,
  type RomImage,
  type RomOffset
} from '@gen3/rom-core'
import type { MapIndexIssue } from './map-index'
import type { MapProfileDefinition } from './map-profile'

export const TILESET_SIZE = 0x18
export const TILES_PER_METATILE = 8
export const METATILE_BYTES = TILES_PER_METATILE * 2
export const PALETTE_COLORS = 16
export const PALETTES_PER_TILESET = 16
export const PALETTE_BYTES = PALETTES_PER_TILESET * PALETTE_COLORS * 2
export const BYTES_PER_TILE = 32

/**
 * Emerald's tileset header.
 *
 * ```c
 * struct Tileset {
 *   bool8 isCompressed;
 *   bool8 isSecondary;
 *   const u32 *tiles;
 *   const u16 (*palettes)[16];
 *   const u16 *metatiles;
 *   const u16 *metatileAttributes;
 *   TilesetCB callback;
 * };
 * ```
 *
 * Two padding bytes follow the flags so the pointers stay aligned. They are
 * preserved rather than assumed zero.
 */
export interface Tileset {
  readonly address: GbaPointer
  readonly isCompressed: boolean
  readonly isSecondary: boolean
  readonly tiles: GbaPointer
  readonly palettes: GbaPointer
  readonly metatiles: GbaPointer
  readonly metatileAttributes: GbaPointer
  /**
   * Animation routine, as a Thumb function pointer with its low bit set.
   *
   * Tileset animation is code, not data, so this is surfaced for display and
   * never interpreted.
   */
  readonly callback: GbaPointer
  readonly padding: Uint8Array
  readonly raw: Uint8Array
}

export function decodeTileset(rom: RomImage, offset: RomOffset): Tileset {
  const raw = rom.readBytes(offset, TILESET_SIZE)
  const reader = new BinaryReader(rom, offset)

  const isCompressed = reader.u8() !== 0
  const isSecondary = reader.u8() !== 0
  const padding = reader.bytes(2)

  return {
    address: (0x0800_0000 + offset) >>> 0,
    isCompressed,
    isSecondary,
    tiles: reader.pointer(),
    palettes: reader.pointer(),
    metatiles: reader.pointer(),
    metatileAttributes: reader.pointer(),
    callback: reader.pointer(),
    padding,
    raw
  }
}

export function encodeTileset(tileset: Tileset): Uint8Array {
  return new BinaryWriter(TILESET_SIZE)
    .u8(tileset.isCompressed ? 1 : 0)
    .u8(tileset.isSecondary ? 1 : 0)
    .bytes(tileset.padding)
    .pointer(tileset.tiles)
    .pointer(tileset.palettes)
    .pointer(tileset.metatiles)
    .pointer(tileset.metatileAttributes)
    .pointer(tileset.callback)
    .toBytes()
}

/**
 * One 8x8 tile reference inside a metatile.
 *
 * ```text
 * 15      12 11   10 9                     0
 * ┌─────────┬──┬──┬───────────────────────┐
 * │ palette │vF│hF│        tile id        │
 * └─────────┴──┴──┴───────────────────────┘
 * ```
 */
export interface TilemapEntry {
  readonly tileId: number
  readonly flipHorizontal: boolean
  readonly flipVertical: boolean
  readonly palette: number
  readonly raw: number
}

export const TILE_ID_MASK = 0x03ff
export const TILE_FLIP_H = 0x0400
export const TILE_FLIP_V = 0x0800
export const TILE_PALETTE_MASK = 0xf000

export function decodeTilemapEntry(raw: number): TilemapEntry {
  return {
    tileId: raw & TILE_ID_MASK,
    flipHorizontal: (raw & TILE_FLIP_H) !== 0,
    flipVertical: (raw & TILE_FLIP_V) !== 0,
    palette: (raw & TILE_PALETTE_MASK) >>> 12,
    raw
  }
}

export function encodeTilemapEntry(entry: TilemapEntry): number {
  return (
    (entry.tileId & TILE_ID_MASK) |
    (entry.flipHorizontal ? TILE_FLIP_H : 0) |
    (entry.flipVertical ? TILE_FLIP_V : 0) |
    ((entry.palette & 0x0f) << 12)
  )
}

export enum MetatileLayerType {
  /** Middle and top background layers. */
  Normal = 0,
  /** Bottom and middle: the player is drawn over the top half. */
  Covered = 1,
  /** Bottom and top. */
  Split = 2
}

export interface MetatileAttributes {
  readonly behavior: number
  readonly layerType: number
  readonly raw: number
}

export const METATILE_BEHAVIOR_MASK = 0x00ff
export const METATILE_LAYER_TYPE_MASK = 0xf000

/**
 * Re-packs an attribute word.
 *
 * Bits 8-11 belong to neither field. Emerald leaves them clear, but a hack may
 * not, so they are carried through from `raw` rather than assumed zero — the
 * same rule the rest of this package follows for unknown bytes.
 */
export function encodeMetatileAttributes(attributes: MetatileAttributes): number {
  const preserved = attributes.raw & 0x0f00
  return (
    (attributes.behavior & METATILE_BEHAVIOR_MASK) |
    preserved |
    ((attributes.layerType & 0x0f) << 12)
  )
}

export function decodeMetatileAttributes(raw: number): MetatileAttributes {
  return {
    behavior: raw & METATILE_BEHAVIOR_MASK,
    layerType: (raw & METATILE_LAYER_TYPE_MASK) >>> 12,
    raw
  }
}

/**
 * A metatile's eight tile references.
 *
 * The first four are the bottom layer, the last four the top, each a 2x2 of
 * 8x8 tiles making a 16x16 block.
 */
export interface Metatile {
  readonly index: number
  readonly entries: readonly TilemapEntry[]
  readonly attributes: MetatileAttributes
}

export interface TilesetGraphics {
  readonly tileset: Tileset
  /** 4bpp tile data, decompressed when the tileset says it is compressed. */
  readonly tiles: Uint8Array
  /** 16 palettes of 16 BGR555 colours, indexed absolutely. */
  readonly palettes: Uint8Array
  readonly metatileCount: number
  readonly issues: readonly MapIndexIssue[]
}

/**
 * Reads a tileset's graphics and metatile table.
 *
 * Reports rather than throws: a hack can leave a tileset pointing at data we
 * cannot decode, and that should cost one tileset rather than the whole map.
 */
export function readTilesetGraphics(
  rom: RomImage,
  tilesetPointer: GbaPointer,
  profile: MapProfileDefinition
): TilesetGraphics | null {
  const space = new GbaAddressSpace(rom.size)
  const offset = space.tryToOffset(tilesetPointer)
  if (offset === null || offset + TILESET_SIZE > rom.size) return null

  const tileset = decodeTileset(rom, offset)
  const issues: MapIndexIssue[] = []

  let tiles: Uint8Array = new Uint8Array(0)
  const tilesOffset = space.tryToOffset(tileset.tiles)
  if (tilesOffset === null) {
    issues.push({ root: 'tileset', detail: 'Tile graphics pointer does not address this ROM' })
  } else if (tileset.isCompressed) {
    try {
      tiles = decompressGbaLz77(rom, tilesOffset)
    } catch (cause) {
      issues.push({
        root: 'tileset',
        detail: cause instanceof Error ? cause.message : 'Tile graphics could not be decompressed'
      })
    }
  } else {
    const available = Math.min(profile.tileset.tilesTotal * BYTES_PER_TILE, rom.size - tilesOffset)
    tiles = rom.readBytes(tilesOffset, Math.max(0, available))
  }

  let palettes: Uint8Array = new Uint8Array(PALETTE_BYTES)
  const palettesOffset = space.tryToOffset(tileset.palettes)
  if (palettesOffset === null || palettesOffset + PALETTE_BYTES > rom.size) {
    issues.push({ root: 'tileset', detail: 'Palette pointer does not address this ROM' })
  } else {
    palettes = rom.readBytes(palettesOffset, PALETTE_BYTES)
  }

  // Vanilla lays the attribute table immediately after the metatiles, which is
  // the only in-ROM signal of how many metatiles a secondary tileset holds.
  const metatilesOffset = space.tryToOffset(tileset.metatiles)
  const attributesOffset = space.tryToOffset(tileset.metatileAttributes)
  const capacity = tileset.isSecondary
    ? profile.tileset.metatilesTotal - profile.tileset.metatilesInPrimary
    : profile.tileset.metatilesInPrimary

  let metatileCount = capacity
  if (metatilesOffset !== null && attributesOffset !== null && attributesOffset > metatilesOffset) {
    const span = Math.floor((attributesOffset - metatilesOffset) / METATILE_BYTES)
    if (span > 0 && span <= capacity) metatileCount = span
  }

  return { tileset, tiles, palettes, metatileCount, issues }
}

/** Reads one metatile's entries and attributes from a tileset. */
export function readMetatile(
  rom: RomImage,
  graphics: TilesetGraphics,
  localIndex: number
): Metatile | null {
  const space = new GbaAddressSpace(rom.size)
  const metatilesOffset = space.tryToOffset(graphics.tileset.metatiles)
  const attributesOffset = space.tryToOffset(graphics.tileset.metatileAttributes)
  if (metatilesOffset === null || localIndex < 0 || localIndex >= graphics.metatileCount)
    return null

  const base = metatilesOffset + localIndex * METATILE_BYTES
  if (base + METATILE_BYTES > rom.size) return null

  const entries: TilemapEntry[] = []
  for (let slot = 0; slot < TILES_PER_METATILE; slot += 1) {
    entries.push(decodeTilemapEntry(rom.readU16LE(base + slot * 2)))
  }

  let attributes = decodeMetatileAttributes(0)
  if (attributesOffset !== null && attributesOffset + (localIndex + 1) * 2 <= rom.size) {
    attributes = decodeMetatileAttributes(rom.readU16LE(attributesOffset + localIndex * 2))
  }

  return { index: localIndex, entries, attributes }
}
