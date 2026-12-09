import { decompressGbaLz77 } from '@gen3/gba-graphics/lz77'
import { BYTES_PER_8BPP_TILE } from '@gen3/gba-graphics/tiles'
import type { RomImage } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue } from './map-index'
import type { MapProfileDefinition, RootTable } from './map-profile'
import type { PreparedWrite } from './record-write'

/**
 * The Hoenn region map is two parallel maps that line up spatially but share
 * no data.
 *
 * The graphical half is an 8bpp affine background: LZ77 tiles, an LZ77 64×64
 * one-byte-per-entry tilemap, and a BGR555 palette loaded partway into BG
 * palette memory. None of the overworld tileset machinery — metatiles, 4bpp
 * packing, per-entry palette banks — is involved.
 *
 * The semantic half is a byte grid of MAPSEC ids that the in-game cursor
 * reads. The game never derives one half from the other, so the reader keeps
 * them separate too and a viewer overlays rather than merges them.
 */
export interface RegionMapGraphics {
  /** 8bpp pixels, 64 bytes per tile. */
  readonly tiles: Uint8Array
  readonly tileCount: number
  /** One byte per entry, `tilemapWidth * tilemapHeight` entries. */
  readonly tilemap: Uint8Array
  readonly tilemapWidth: number
  readonly tilemapHeight: number
  /** Raw little-endian BGR555 pairs, exactly as stored. */
  readonly palette: Uint8Array
  /** Absolute BG palette index of the palette's first colour. */
  readonly paletteBaseIndex: number
}

export interface RegionMapSectionLayout {
  /** `width * height` MAPSEC ids, row-major. */
  readonly grid: Uint8Array
  readonly width: number
  readonly height: number
  /** Background tiles between the screen origin and cell (0, 0). */
  readonly cursorOffsetX: number
  readonly cursorOffsetY: number
}

export interface RegionMapReadResult {
  readonly graphics: RegionMapGraphics | null
  readonly layout: RegionMapSectionLayout | null
  readonly issues: readonly MapIndexIssue[]
}

/** Refuses obviously wrong streams without trusting their declared size. */
const MAX_DECODED_BYTES = 1024 * 1024

function readCompressed(
  rom: RomImage,
  root: RootTable,
  issues: MapIndexIssue[]
): Uint8Array | null {
  const located = locateRoot(rom, root)
  issues.push(...located.issues, ...located.warnings)
  if (located.offset === null) return null

  try {
    return decompressGbaLz77(rom, located.offset, MAX_DECODED_BYTES)
  } catch (cause) {
    issues.push({
      root: root.symbol,
      detail: cause instanceof Error ? cause.message : 'The LZ77 stream could not be decoded'
    })
    return null
  }
}

function readSpan(rom: RomImage, root: RootTable, issues: MapIndexIssue[]): Uint8Array | null {
  const located = locateRoot(rom, root)
  issues.push(...located.issues, ...located.warnings)
  if (located.offset === null) return null

  if (located.offset + root.byteLength > rom.size) {
    issues.push({ root: root.symbol, detail: 'The table runs past the end of the ROM' })
    return null
  }

  return rom.readBytes(located.offset, root.byteLength)
}

/**
 * Reads the graphical background and the semantic grid of the region map.
 *
 * Each half fails independently: a hack that replaced the artwork but kept the
 * MAPSEC grid still yields the grid, and vice versa. Issues report what could
 * not be read rather than throwing.
 */
export function readRegionMap(rom: RomImage, profile: MapProfileDefinition): RegionMapReadResult {
  const issues: MapIndexIssue[] = []
  const shape = profile.regionMap

  let graphics: RegionMapGraphics | null = null
  const tiles = readCompressed(rom, profile.roots.regionMapTiles, issues)
  const tilemap = readCompressed(rom, profile.roots.regionMapTilemap, issues)
  const palette = readSpan(rom, profile.roots.regionMapPalette, issues)

  if (tiles && tilemap && palette) {
    const expectedTilemap = shape.tilemapWidth * shape.tilemapHeight

    if (tiles.length % BYTES_PER_8BPP_TILE !== 0) {
      issues.push({
        root: profile.roots.regionMapTiles.symbol,
        detail: `Decompressed to ${tiles.length} bytes, which is not whole 8bpp tiles`
      })
    } else if (tilemap.length !== expectedTilemap) {
      issues.push({
        root: profile.roots.regionMapTilemap.symbol,
        detail: `Decompressed to ${tilemap.length} bytes where the ${shape.tilemapWidth}×${shape.tilemapHeight} screen needs ${expectedTilemap}`
      })
    } else {
      const tileCount = tiles.length / BYTES_PER_8BPP_TILE

      // A hack may legitimately use more or fewer tiles than the reference
      // build; the count worth reporting is the one the data actually has.
      if (tileCount !== shape.tileCount) {
        issues.push({
          root: profile.roots.regionMapTiles.symbol,
          detail: `Holds ${tileCount} tiles where the reference build has ${shape.tileCount}; showing what is present`
        })
      }

      graphics = {
        tiles,
        tileCount,
        tilemap,
        tilemapWidth: shape.tilemapWidth,
        tilemapHeight: shape.tilemapHeight,
        palette,
        paletteBaseIndex: shape.paletteBaseIndex
      }
    }
  }

  let layout: RegionMapSectionLayout | null = null
  const grid = readSpan(rom, profile.roots.regionMapSectionLayout, issues)

  if (grid) {
    const expected = shape.layoutWidth * shape.layoutHeight

    if (grid.length !== expected) {
      issues.push({
        root: profile.roots.regionMapSectionLayout.symbol,
        detail: `The profile span holds ${grid.length} cells where the ${shape.layoutWidth}×${shape.layoutHeight} grid needs ${expected}`
      })
    } else {
      layout = {
        grid,
        width: shape.layoutWidth,
        height: shape.layoutHeight,
        cursorOffsetX: shape.cursorOffsetX,
        cursorOffsetY: shape.cursorOffsetY
      }
    }
  }

  return { graphics, layout, issues }
}

/**
 * The MAPSEC id under a semantic cell, or null outside the grid.
 *
 * Coordinates are grid cells, not cursor tiles: the caller applies the cursor
 * offsets when converting from background tiles, the same subtraction
 * GetMapSecIdAt performs.
 */
export function sectionIdAt(layout: RegionMapSectionLayout, x: number, y: number): number | null {
  if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return null
  return layout.grid[y * layout.width + x]
}

/**
 * Changes which MAPSEC a region-map cell reports.
 *
 * The grid is one byte per cell in a fixed-size span, so this is as in-place as
 * a write gets. It is also the *only* thing that decides what the in-game
 * cursor names: the artwork is independent data and is not consulted, so a cell
 * can be moved semantically without redrawing a pixel.
 */
export function prepareRegionCellWrites(
  rom: RomImage,
  profile: MapProfileDefinition,
  edits: readonly { readonly x: number; readonly y: number; readonly sectionId: number }[]
): PreparedWrite[] {
  const shape = profile.regionMap
  const located = locateRoot(rom, profile.roots.regionMapSectionLayout)
  if (located.offset === null) {
    throw new RegionMapWriteError('The region map section grid does not address this ROM')
  }

  const gridOffset = located.offset
  const byCell = new Map<number, PreparedWrite>()

  for (const edit of edits) {
    if (!Number.isInteger(edit.x) || !Number.isInteger(edit.y)) {
      throw new RegionMapWriteError('Cell coordinates must be whole numbers')
    }
    if (edit.x < 0 || edit.y < 0 || edit.x >= shape.layoutWidth || edit.y >= shape.layoutHeight) {
      throw new RegionMapWriteError(`Cell ${edit.x}, ${edit.y} is outside the region grid`)
    }
    if (!Number.isInteger(edit.sectionId) || edit.sectionId < 0 || edit.sectionId > 0xff) {
      throw new RegionMapWriteError(`Section ${edit.sectionId} does not fit in one byte`)
    }

    const index = edit.y * shape.layoutWidth + edit.x
    const offset = gridOffset + index
    if (offset >= rom.size) {
      throw new RegionMapWriteError('The region grid runs past the end of the ROM')
    }
    if (rom.readU8(offset) === edit.sectionId) continue

    byCell.set(index, {
      offset,
      bytes: Uint8Array.of(edit.sectionId),
      reason: `Region cell ${edit.x}, ${edit.y} reports section ${edit.sectionId}`
    })
  }

  return [...byCell.values()].sort((left, right) => left.offset - right.offset)
}

export class RegionMapWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegionMapWriteError'
  }
}
