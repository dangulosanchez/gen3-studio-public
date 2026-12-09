import { compressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import { BYTES_PER_8BPP_TILE } from '@gen3/gba-graphics/tiles'
import type { ImportedRegionGraphics } from '@gen3/gba-graphics/region-import'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import { locateRoot } from './map-index'
import type { MapProfileDefinition, RootTable } from './map-profile'
import type { PreparedWrite } from './record-write'
import type { RegionMapGraphics } from './region-map-graphics'
import type { DiagnosticSeverity } from './tileset-validate'

/**
 * An editable region map background, holding no reference to the ROM it came
 * from.
 *
 * The same discipline as `TilesetDraft` and deliberately a *different type*
 * rather than the same one stretched: this resource is 8bpp with a one-byte
 * tilemap and a single flat palette, where a tileset is 4bpp with eight-entry
 * metatiles and sixteen banks. What generalises between them is colour and
 * pixels, not structure.
 *
 * This draft covers only the graphical half of the region map. The semantic
 * MAPSEC grid is independent data with its own write path in
 * `region-map-graphics.ts`, and neither half is derived from the other.
 */
export interface RegionMapDraft {
  /**
   * 8bpp pixels, 64 bytes per tile, exactly as the ROM stores them.
   *
   * These are *absolute* BG palette indices, not indices into `palette`. An
   * 8bpp affine background indexes palette memory absolutely, so a reader
   * subtracts `paletteBaseIndex` and a writer adds it. Keeping the draft in ROM
   * form means the diff is a byte comparison rather than a translation.
   */
  readonly tiles: Uint8Array
  readonly tileCount: number
  /** One byte per entry, `tilemapWidth * tilemapHeight` of them. */
  readonly tilemap: Uint8Array
  readonly tilemapWidth: number
  readonly tilemapHeight: number
  /** BGR555 colours, as many as the ROM's palette span holds. */
  readonly palette: Uint16Array
  /** Absolute BG palette index of `palette[0]`. */
  readonly paletteBaseIndex: number
}

export class RegionMapDraftError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegionMapDraftError'
  }
}

/** Reads the region map background out of a ROM into an editable draft. */
export function draftFromRegionMap(graphics: RegionMapGraphics): RegionMapDraft {
  const palette = new Uint16Array(graphics.palette.length / 2)
  for (let index = 0; index < palette.length; index += 1) {
    palette[index] = graphics.palette[index * 2] | (graphics.palette[index * 2 + 1] << 8)
  }

  return {
    tiles: graphics.tiles.slice(),
    tileCount: graphics.tileCount,
    tilemap: graphics.tilemap.slice(),
    tilemapWidth: graphics.tilemapWidth,
    tilemapHeight: graphics.tilemapHeight,
    palette,
    paletteBaseIndex: graphics.paletteBaseIndex
  }
}

export interface PlacementOptions {
  /** Where the imported block's top-left tile lands in the screen. */
  readonly originX: number
  readonly originY: number
  /** What every tile outside the imported block becomes. Defaults to 0. */
  readonly fillTileId?: number
}

/**
 * A draft with imported artwork replacing the background.
 *
 * The tile blob is kept at its original decoded length rather than shrunk to
 * what the import needs. `LZ77UnCompVram` writes exactly the size its header
 * declares, so preserving that size means the VRAM state after the load covers
 * the same extent it always did and nothing downstream can read a stale tail.
 * Zero padding costs almost nothing once compressed, and the diff measures the
 * real cost anyway.
 */
export function withImportedGraphics(
  draft: RegionMapDraft,
  imported: ImportedRegionGraphics,
  options: PlacementOptions
): RegionMapDraft {
  const { originX, originY } = options
  if (!Number.isInteger(originX) || !Number.isInteger(originY) || originX < 0 || originY < 0) {
    throw new RegionMapDraftError('Placement origin must be whole and non-negative')
  }
  if (
    originX + imported.tilemapWidth > draft.tilemapWidth ||
    originY + imported.tilemapHeight > draft.tilemapHeight
  ) {
    throw new RegionMapDraftError(
      `A ${imported.tilemapWidth}x${imported.tilemapHeight} image at ${originX}, ${originY} ` +
        `does not fit the ${draft.tilemapWidth}x${draft.tilemapHeight} screen`
    )
  }

  // Pixels become absolute indices on the way in, which is the one translation
  // this format needs and the easiest thing to forget.
  const tiles = new Uint8Array(draft.tiles.length)
  const copied = Math.min(imported.tiles.length, tiles.length)
  for (let byte = 0; byte < copied; byte += 1) {
    tiles[byte] = (imported.tiles[byte] + draft.paletteBaseIndex) & 0xff
  }

  const fill = (options.fillTileId ?? 0) & 0xff
  const tilemap = new Uint8Array(draft.tilemap.length).fill(fill)
  for (let y = 0; y < imported.tilemapHeight; y += 1) {
    for (let x = 0; x < imported.tilemapWidth; x += 1) {
      tilemap[(originY + y) * draft.tilemapWidth + originX + x] =
        imported.tilemap[y * imported.tilemapWidth + x]
    }
  }

  const palette = new Uint16Array(draft.palette.length)
  palette.set(imported.palette.subarray(0, Math.min(imported.palette.length, palette.length)))

  return {
    ...draft,
    tiles,
    tileCount: Math.min(imported.tileCount, Math.floor(tiles.length / BYTES_PER_8BPP_TILE)),
    tilemap,
    palette
  }
}

/**
 * A draft whose background is another ROM's, byte for byte where possible.
 *
 * The donor arrives as `RegionMapGraphics` — bytes exactly as its ROM stores
 * them — so unlike an image import there is no quantization, dedup, or palette
 * fitting: the transfer is either exact or refused. What still needs care:
 *
 * - The tile blob keeps *this* draft's decoded length, zero-padded, for the
 *   same VRAM-extent reason `withImportedGraphics` gives. A donor whose blob is
 *   longer is refused rather than truncated: silently dropping its tail would
 *   ship a background missing tiles the tilemap may name.
 * - Pixels are absolute BG palette indices. When the two ROMs load their
 *   palettes at different banks, in-window pixels are rebased onto this
 *   draft's window. Pixel 0 stays 0 (the backdrop), and a pixel already
 *   outside the donor's window is carried unchanged — it was broken in the
 *   donor, and validation reports it rather than this function guessing.
 * - The palette must fit this ROM's span, which is immediately followed by the
 *   compressed tiles; a donor with more colours is refused, not clipped.
 */
export function withDonorGraphics(draft: RegionMapDraft, donor: RegionMapGraphics): RegionMapDraft {
  if (donor.tiles.length > draft.tiles.length) {
    throw new RegionMapDraftError(
      `The donor background holds ${Math.floor(donor.tiles.length / BYTES_PER_8BPP_TILE)} tiles ` +
        `where this ROM's stream reserves ${Math.floor(draft.tiles.length / BYTES_PER_8BPP_TILE)}; ` +
        'the extra tiles would be lost, so the transfer is refused'
    )
  }
  if (donor.tilemapWidth !== draft.tilemapWidth || donor.tilemapHeight !== draft.tilemapHeight) {
    throw new RegionMapDraftError(
      `The donor's ${donor.tilemapWidth}x${donor.tilemapHeight} screen does not match this ` +
        `ROM's ${draft.tilemapWidth}x${draft.tilemapHeight}`
    )
  }

  const donorColors = Math.floor(donor.palette.length / 2)
  if (donorColors > draft.palette.length) {
    throw new RegionMapDraftError(
      `The donor palette holds ${donorColors} colours where this ROM's span holds ` +
        `${draft.palette.length}; writing past the span would overwrite the tile graphics ` +
        'that follow it'
    )
  }

  const donorLow = donor.paletteBaseIndex
  const donorHigh = donor.paletteBaseIndex + donorColors - 1
  const rebase = draft.paletteBaseIndex - donor.paletteBaseIndex

  const tiles = new Uint8Array(draft.tiles.length)
  for (let byte = 0; byte < donor.tiles.length; byte += 1) {
    const pixel = donor.tiles[byte]
    tiles[byte] =
      pixel !== 0 && pixel >= donorLow && pixel <= donorHigh ? (pixel + rebase) & 0xff : pixel
  }

  const palette = new Uint16Array(draft.palette.length)
  for (let index = 0; index < donorColors; index += 1) {
    palette[index] = donor.palette[index * 2] | (donor.palette[index * 2 + 1] << 8)
  }

  return {
    ...draft,
    tiles,
    tileCount: donor.tileCount,
    tilemap: donor.tilemap.slice(),
    palette
  }
}

/** A draft with one tilemap cell naming a different tile. */
export function withTilemapCell(
  draft: RegionMapDraft,
  x: number,
  y: number,
  tileId: number
): RegionMapDraft {
  if (x < 0 || y < 0 || x >= draft.tilemapWidth || y >= draft.tilemapHeight) {
    throw new RegionMapDraftError(`Cell ${x}, ${y} is outside the region map screen`)
  }
  if (!Number.isInteger(tileId) || tileId < 0 || tileId > 0xff) {
    throw new RegionMapDraftError(`Tile ${tileId} does not fit in a one-byte entry`)
  }

  const tilemap = draft.tilemap.slice()
  tilemap[y * draft.tilemapWidth + x] = tileId
  return { ...draft, tilemap }
}

export interface ShiftOptions {
  /** What the vacated edge becomes. Ignored when wrapping. Defaults to 0. */
  readonly fillTileId?: number
  /** Carry cells off one edge back onto the other instead of filling. */
  readonly wrap?: boolean
}

/**
 * Moves every cell of a tilemap by `dx, dy`.
 *
 * Positive values move the artwork right and down. The vacated edge becomes
 * `fillTileId` — which is the point: "shift the map up two and make the bottom
 * water" is one gesture, not sixty clicks, and it is how a map gets
 * repositioned once its proportions turn out wrong.
 *
 * Wrapping is offered because it is the right answer for a seamless texture and
 * the wrong one for a landmass; a caller that guessed on the user's behalf
 * would be wrong half the time.
 *
 * Deliberately a pure function over bytes rather than a method on the draft, so
 * the editor can shift a preview it is holding without building a draft first,
 * and both paths compute the same result.
 */
export function shiftTilemap(
  tilemap: Uint8Array,
  width: number,
  height: number,
  dx: number,
  dy: number,
  options: ShiftOptions = {}
): Uint8Array {
  if (tilemap.length !== width * height) {
    throw new RegionMapDraftError('A tilemap must hold one byte per cell')
  }
  if (!Number.isInteger(dx) || !Number.isInteger(dy)) {
    throw new RegionMapDraftError('A shift must be a whole number of cells')
  }

  const fill = (options.fillTileId ?? 0) & 0xff
  const out = new Uint8Array(tilemap.length).fill(fill)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sourceX = x - dx
      let sourceY = y - dy

      if (options.wrap) {
        // The positive modulo: a bare `%` goes negative and indexes outside.
        sourceX = ((sourceX % width) + width) % width
        sourceY = ((sourceY % height) + height) % height
      } else if (sourceX < 0 || sourceY < 0 || sourceX >= width || sourceY >= height) {
        continue
      }

      out[y * width + x] = tilemap[sourceY * width + sourceX]
    }
  }

  return out
}

/** A draft whose artwork has been moved by `dx, dy`. */
export function withShiftedTilemap(
  draft: RegionMapDraft,
  dx: number,
  dy: number,
  options: ShiftOptions = {}
): RegionMapDraft {
  return {
    ...draft,
    tilemap: shiftTilemap(draft.tilemap, draft.tilemapWidth, draft.tilemapHeight, dx, dy, options)
  }
}

/** A draft with one palette colour replaced. */
export function withRegionColor(
  draft: RegionMapDraft,
  index: number,
  color: number
): RegionMapDraft {
  if (index < 0 || index >= draft.palette.length) {
    throw new RegionMapDraftError(`Colour ${index} is outside this palette`)
  }
  const palette = draft.palette.slice()
  palette[index] = color & 0x7fff
  return { ...draft, palette }
}

/** One LZ77 stream's re-encoding, and whether it fits where it came from. */
export interface StreamFit {
  readonly changed: boolean
  /** Bytes the re-encoded stream needs. */
  readonly encoded: number
  /** Bytes the original occupies in ROM, or null when it could not be measured. */
  readonly span: number | null
  /** Bytes needed beyond the span. Zero when it fits. */
  readonly shortfall: number
}

export interface RegionMapDraftDiff {
  readonly writes: readonly PreparedWrite[]
  readonly tiles: StreamFit
  readonly tilemap: StreamFit
  /** Palette entries whose colour differs. */
  readonly changedColors: number
  /** True when every changed part could be encoded in place. */
  readonly writable: boolean
}

/**
 * What a draft would change, relative to the ROM it was read from.
 *
 * Both graphics streams are LZ77, so neither can be patched in part: a change
 * anywhere re-encodes the whole stream, and it may be written only if the
 * result is no longer than the stream it replaces. That is measured, never
 * assumed — a busier tilemap genuinely can exceed a span that vanilla's fits
 * comfortably, and the honest answer then is a refusal naming the shortfall in
 * bytes rather than a write that runs into whatever follows.
 *
 * The palette is stored raw and is therefore ordinary fixed-width patching.
 */
export function diffRegionMapDraft(
  rom: RomImage,
  profile: MapProfileDefinition,
  original: RegionMapGraphics,
  draft: RegionMapDraft
): RegionMapDraftDiff {
  if (draft.tilemap.length !== draft.tilemapWidth * draft.tilemapHeight) {
    throw new RegionMapDraftError('A draft must hold one tilemap byte per screen cell')
  }

  const writes: PreparedWrite[] = []

  // ── Palette: raw, two bytes per colour, in place ────────────────────────
  const paletteOffset = locateRoot(rom, profile.roots.regionMapPalette).offset
  let changedColors = 0

  if (paletteOffset !== null) {
    for (let index = 0; index < draft.palette.length; index += 1) {
      const offset = paletteOffset + index * 2
      if (offset + 2 > rom.size) break

      const after = draft.palette[index] & 0xffff
      if (after === rom.readU16LE(offset)) continue

      changedColors += 1
      writes.push({
        offset,
        bytes: Uint8Array.of(after & 0xff, (after >> 8) & 0xff),
        reason: `Region map colour ${index} (absolute BG index ${draft.paletteBaseIndex + index})`
      })
    }
  }

  // ── Tiles and tilemap: whole-stream LZ77 ────────────────────────────────
  const tiles = fitStream(
    rom,
    profile.roots.regionMapTiles,
    original.tiles,
    draft.tiles,
    'tile graphics',
    writes
  )
  const tilemap = fitStream(
    rom,
    profile.roots.regionMapTilemap,
    original.tilemap,
    draft.tilemap,
    'tilemap',
    writes
  )

  writes.sort((left, right) => left.offset - right.offset)

  return {
    writes,
    tiles,
    tilemap,
    changedColors,
    writable: tiles.shortfall === 0 && tilemap.shortfall === 0
  }
}

/**
 * How much room a stream really has.
 *
 * Measuring the existing stream alone is not enough, and getting this wrong is
 * subtle: `measureGbaLz77` returns the bytes a stream *consumes*, and a stream
 * padded out to a larger span consumes only the part that decodes. So writing a
 * 768-byte stream into an 843-byte span and padding it makes the *next* edit
 * measure 768 — the budget ratchets down on every save until edits start being
 * refused for no reason the user can see.
 *
 * The symbol's declared span is the room actually reserved, so it is the honest
 * answer — but only while the root is still where the profile says it is. A
 * hack that relocated the stream may have given it exactly as many bytes as it
 * needed, and the reference build's length would be a licence to overwrite
 * whatever now follows. Relocated: trust only what we can measure.
 */
function spanOf(rom: RomImage, root: RootTable, offset: number): number | null {
  const measured = measureGbaLz77(rom, offset)
  const baseline = new GbaAddressSpace(rom.size).tryToOffset(root.baselineAddress)
  const declared = baseline === offset ? root.byteLength : 0

  if (measured === null) return declared > 0 ? declared : null
  return Math.max(measured, declared)
}

function fitStream(
  rom: RomImage,
  root: RootTable,
  before: Uint8Array,
  after: Uint8Array,
  label: string,
  writes: PreparedWrite[]
): StreamFit {
  const changed = !sameBytes(before, after)
  if (!changed) return { changed: false, encoded: 0, span: null, shortfall: 0 }

  const offset = locateRoot(rom, root).offset
  if (offset === null) {
    return { changed: true, encoded: 0, span: null, shortfall: 0 }
  }

  const span = spanOf(rom, root, offset)
  const encoded = compressGbaLz77(after)

  if (span === null || encoded.byteLength > span) {
    return {
      changed: true,
      encoded: encoded.byteLength,
      span,
      shortfall: span === null ? 0 : encoded.byteLength - span
    }
  }

  // Padded back to the original span so a stream that shrank leaves the room
  // available rather than ratcheting the budget down on every edit.
  const padded = new Uint8Array(span)
  padded.set(encoded)

  writes.push({
    offset,
    bytes: padded,
    reason: `Re-encoded region map ${label} (${encoded.byteLength} of ${span} bytes used)`
  })

  return { changed: true, encoded: encoded.byteLength, span, shortfall: 0 }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

export type RegionDraftLocation =
  | { readonly kind: 'palette'; readonly index: number }
  | { readonly kind: 'tile'; readonly tile: number }
  | { readonly kind: 'cell'; readonly x: number; readonly y: number }
  | { readonly kind: 'background' }

export interface RegionMapDiagnostic {
  readonly severity: DiagnosticSeverity
  readonly code: string
  /** What is wrong. */
  readonly message: string
  /** Why the hardware or the format cares. Never omitted; it is the teaching. */
  readonly reason: string
  readonly at: RegionDraftLocation
}

/**
 * Everything wrong with a draft, at four severities.
 *
 * `hardware` and `format` block a write; `convention` and `advisory` inform one.
 * A validator that refuses what the hardware allows gets worked around, and
 * then it is protecting nothing.
 */
export function validateRegionMapDraft(
  draft: RegionMapDraft,
  profile: MapProfileDefinition
): readonly RegionMapDiagnostic[] {
  const found: RegionMapDiagnostic[] = []
  const shape = profile.regionMap
  const paletteCapacity = profile.roots.regionMapPalette.entryCount ?? draft.palette.length

  // ── hardware ────────────────────────────────────────────────────────────
  if (draft.tiles.length % BYTES_PER_8BPP_TILE !== 0) {
    found.push({
      severity: 'hardware',
      code: 'tile-length-invalid',
      message: `Tile data is ${draft.tiles.length} bytes, not a multiple of ${BYTES_PER_8BPP_TILE}`,
      reason: 'An 8bpp tile is 8x8 pixels at one byte each, so a blob is always whole tiles.',
      at: { kind: 'background' }
    })
  }

  for (let index = 0; index < draft.palette.length; index += 1) {
    if ((draft.palette[index] & 0x8000) === 0) continue
    found.push({
      severity: 'hardware',
      code: 'colour-not-bgr555',
      message: `Colour ${index} sets bit 15`,
      reason: 'A GBA colour is five bits per channel and bit 15 is unused; it is not stored.',
      at: { kind: 'palette', index }
    })
  }

  // ── format ──────────────────────────────────────────────────────────────
  if (draft.tilemap.length !== shape.tilemapWidth * shape.tilemapHeight) {
    found.push({
      severity: 'format',
      code: 'tilemap-size-mismatch',
      message:
        `The tilemap holds ${draft.tilemap.length} entries, not ` +
        `${shape.tilemapWidth * shape.tilemapHeight}`,
      reason:
        'The affine screen is a fixed size the hardware register selects; a shorter map leaves ' +
        'the rest of the screen reading whatever was in VRAM.',
      at: { kind: 'background' }
    })
  }

  if (draft.palette.length > paletteCapacity) {
    found.push({
      severity: 'format',
      code: 'palette-over-capacity',
      message: `${draft.palette.length} colours exceed the ${paletteCapacity}-entry palette span`,
      reason:
        'The palette is a fixed span in ROM. Writing past it overwrites whatever data follows, ' +
        'which for this symbol is the compressed tile graphics.',
      at: { kind: 'background' }
    })
  }

  const availableTiles = Math.floor(draft.tiles.length / BYTES_PER_8BPP_TILE)
  const referenced = new Set<number>()
  for (let cell = 0; cell < draft.tilemap.length; cell += 1) {
    const tile = draft.tilemap[cell]
    referenced.add(tile)
    if (tile < availableTiles) continue

    found.push({
      severity: 'format',
      code: 'tile-id-beyond-graphics',
      message: `Cell ${cell % shape.tilemapWidth}, ${Math.floor(cell / shape.tilemapWidth)} names tile ${tile}, but only ${availableTiles} exist`,
      reason: 'The entry would draw whatever VRAM held at that slot, which is not this background.',
      at: { kind: 'cell', x: cell % shape.tilemapWidth, y: Math.floor(cell / shape.tilemapWidth) }
    })
    break // One report is the finding; a broken map would otherwise emit thousands.
  }

  // ── convention ──────────────────────────────────────────────────────────
  // Pixels index palette memory absolutely, so a pixel outside the window the
  // palette covers draws a colour belonging to some other part of the screen.
  const low = draft.paletteBaseIndex
  const high = draft.paletteBaseIndex + draft.palette.length - 1
  let outside = 0
  for (let byte = 0; byte < draft.tiles.length; byte += 1) {
    const pixel = draft.tiles[byte]
    if (pixel === 0) continue // The transparent index; legal and means "backdrop".
    if (pixel < low || pixel > high) outside += 1
  }
  if (outside > 0) {
    found.push({
      severity: 'convention',
      code: 'pixel-outside-palette-window',
      message: `${outside} pixel(s) index BG palette memory outside colours ${low}–${high}`,
      reason:
        'An 8bpp pixel is an absolute palette index. Outside the window this background loads, ' +
        'the colour belongs to another element and changes when that element does.',
      at: { kind: 'background' }
    })
  }

  // ── advisory ────────────────────────────────────────────────────────────
  const unreferenced = availableTiles - referenced.size
  if (unreferenced > 0) {
    found.push({
      severity: 'advisory',
      code: 'tile-unreferenced',
      message: `${unreferenced} of ${availableTiles} tiles are never drawn`,
      reason: 'They cost compressed size and are free budget for more artwork.',
      at: { kind: 'background' }
    })
  }

  return found
}

/** Diagnostics that must stop a write. */
export function blocksRegionWrite(found: readonly RegionMapDiagnostic[]): boolean {
  return found.some((one) => one.severity === 'hardware' || one.severity === 'format')
}
