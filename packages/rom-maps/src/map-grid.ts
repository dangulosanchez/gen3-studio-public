import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import type { MapIndexIssue } from './map-index'
import type { MapLayout } from './map-layout'
import type { MapProfileDefinition } from './map-profile'

/**
 * One cell of a map grid, packed into a single 16-bit word.
 *
 * ```text
 * 15          12 11      10 9                     0
 * ┌─────────────┬──────────┬───────────────────────┐
 * │  elevation  │ collision│      metatile ID      │
 * └─────────────┴──────────┴───────────────────────┘
 * ```
 *
 * All sixteen bits are accounted for, so encode/decode is exact and there are
 * no unknown bits to preserve.
 */
export interface MapCell {
  /** 0-1023, indexing the combined primary and secondary tilesets. */
  readonly metatileId: number
  /** 0-3. Raw movement permission; the profile supplies any labels. */
  readonly collision: number
  /** 0-15. Layer the player occupies, not a height in pixels. */
  readonly elevation: number
}

export const METATILE_ID_MASK = 0x03ff
export const COLLISION_MASK = 0x0c00
export const ELEVATION_MASK = 0xf000

const COLLISION_SHIFT = 10
const ELEVATION_SHIFT = 12

/** Generous bound; vanilla Emerald's largest dimension is 140. */
const MAX_MAP_DIMENSION = 4096

export function decodeMapCell(raw: number): MapCell {
  return {
    metatileId: raw & METATILE_ID_MASK,
    collision: (raw >> COLLISION_SHIFT) & 0x03,
    elevation: (raw >> ELEVATION_SHIFT) & 0x0f
  }
}

export function encodeMapCell(cell: MapCell): number {
  return (
    (cell.metatileId & METATILE_ID_MASK) |
    ((cell.collision & 0x03) << COLLISION_SHIFT) |
    ((cell.elevation & 0x0f) << ELEVATION_SHIFT)
  )
}

/**
 * A rectangle of map cells.
 *
 * Backs both the map grid and the border block, which have the same format and
 * differ only in size.
 *
 * Raw words are kept rather than decoded objects: a large map is thousands of
 * cells and the renderer reads them every frame, so decoding happens per access
 * instead of allocating an object per cell up front.
 */
export class MapGrid {
  constructor(
    readonly width: number,
    readonly height: number,
    readonly cells: Uint16Array
  ) {
    if (cells.length !== width * height) {
      throw new RangeError(
        `A ${width}x${height} grid needs ${width * height} cells but received ${cells.length}`
      )
    }
  }

  get cellCount(): number {
    return this.width * this.height
  }

  contains(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height
  }

  /** Raw 16-bit word, or undefined outside the grid. */
  raw(x: number, y: number): number | undefined {
    return this.contains(x, y) ? this.cells[y * this.width + x] : undefined
  }

  get(x: number, y: number): MapCell | undefined {
    const raw = this.raw(x, y)
    return raw === undefined ? undefined : decodeMapCell(raw)
  }

  /** Little-endian bytes, as stored in the ROM. */
  toBytes(): Uint8Array {
    const bytes = new Uint8Array(this.cells.length * 2)
    const view = new DataView(bytes.buffer)
    this.cells.forEach((cell, index) => view.setUint16(index * 2, cell, true))
    return bytes
  }
}

export interface MapGridResult {
  readonly grid: MapGrid | null
  readonly issues: readonly MapIndexIssue[]
}

/**
 * Reads a grid whose location is already an offset into this ROM.
 *
 * Split out of `readGridAt` so a decoder that only ever sees a resolved
 * address — `planOwnedPayload`'s verification, which reads a candidate image
 * back through the owner's pointer rather than a raw GBA address — can reuse
 * the same cell-reading logic instead of re-implementing it.
 */
export function readGridAtOffset(
  rom: RomImage,
  offset: number,
  width: number,
  height: number,
  label: string
): MapGridResult {
  const issues: MapIndexIssue[] = []

  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    issues.push({ root: label, detail: `Dimensions ${width}x${height} are not a usable size` })
    return { grid: null, issues }
  }
  if (width > MAX_MAP_DIMENSION || height > MAX_MAP_DIMENSION) {
    issues.push({ root: label, detail: `Dimensions ${width}x${height} are implausibly large` })
    return { grid: null, issues }
  }

  const byteLength = width * height * 2
  if (offset + byteLength > rom.size) {
    issues.push({
      root: label,
      detail: `A ${width}x${height} grid needs ${byteLength} bytes but runs past the end of the ROM`
    })
    return { grid: null, issues }
  }

  const cells = new Uint16Array(width * height)
  for (let index = 0; index < cells.length; index += 1) {
    cells[index] = rom.readU16LE(offset + index * 2)
  }

  return { grid: new MapGrid(width, height, cells), issues }
}

function readGridAt(
  rom: RomImage,
  pointer: number,
  width: number,
  height: number,
  label: string
): MapGridResult {
  // Pointer resolution first: a bad address is a distinct failure from a bad
  // size, and `readGridAtOffset` has no pointer to report on.
  const offset = new GbaAddressSpace(rom.size).tryToOffset(pointer)
  if (offset === null) {
    return {
      grid: null,
      issues: [{ root: label, detail: `0x${pointer.toString(16)} does not address this ROM` }]
    }
  }

  return readGridAtOffset(rom, offset, width, height, label)
}

/**
 * Reads a layout's map grid.
 *
 * Reports rather than throws, so a layout with corrupt dimensions produces a
 * diagnostic instead of losing the map that references it.
 */
export function readMapGrid(rom: RomImage, layout: MapLayout): MapGridResult {
  return readGridAt(rom, layout.map, layout.width, layout.height, 'mapGrid')
}

/**
 * Reads the border block drawn outside the map where no connection fills it.
 *
 * Emerald stores no border size, so it comes from the profile.
 */
export function readMapBorder(
  rom: RomImage,
  layout: MapLayout,
  profile: MapProfileDefinition
): MapGridResult {
  return readGridAt(rom, layout.border, profile.border.width, profile.border.height, 'mapBorder')
}
