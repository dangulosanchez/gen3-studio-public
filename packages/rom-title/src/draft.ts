import { compressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import type { RomImage } from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import type { TitleScreen, TitleScreenSourceMetadata } from './model'
import {
  TITLE_SCREEN_ASSET_IDS,
  TITLE_SCREEN_PALETTE_IDS,
  TITLE_SCREEN_TILEMAP_IDS,
  type TitleScreenAssetId,
  type TitleScreenPaletteId,
  type TitleScreenPart,
  type TitleScreenProfileDefinition,
  type TitleScreenRoot,
  type TitleScreenTilemapId
} from './profile'

const TILE_PIXELS = 64
const TEXT_TILE_ID_MASK = 0x03ff
const TEXT_FLIP_H = 0x0400
const TEXT_FLIP_V = 0x0800
const TEXT_PALETTE_MASK = 0xf000

export interface TitleScreenDraft {
  readonly profile: TitleScreenProfileDefinition
  readonly assets: Readonly<Record<TitleScreenAssetId, Uint8Array>>
  /** Affine entries are bytes; text entries are little-endian 16-bit pairs. */
  readonly tilemaps: Readonly<Record<TitleScreenTilemapId, Uint8Array>>
  readonly palettes: Readonly<Record<TitleScreenPaletteId, Uint16Array>>
}

export class TitleScreenDraftError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TitleScreenDraftError'
  }
}

export interface TitleTextTilemapEntry {
  readonly tileId: number
  readonly flipHorizontal: boolean
  readonly flipVertical: boolean
  readonly paletteBank: number
  readonly raw: number
}

export type TitleScreenEdit =
  | {
      readonly kind: 'tile-pixel'
      readonly assetId: TitleScreenAssetId
      readonly tile: number
      readonly x: number
      readonly y: number
      readonly paletteIndex: number
    }
  | {
      readonly kind: 'tile-pixels'
      readonly assetId: TitleScreenAssetId
      readonly tile: number
      readonly pixels: ArrayLike<number>
    }
  | {
      readonly kind: 'affine-tilemap-entry'
      readonly tilemapId: 'pokemonLogo'
      readonly x: number
      readonly y: number
      readonly tileId: number
    }
  | {
      readonly kind: 'text-tilemap-entry'
      readonly tilemapId: 'rayquaza' | 'clouds'
      readonly x: number
      readonly y: number
      readonly entry: Omit<TitleTextTilemapEntry, 'raw'> & { readonly raw?: number }
    }
  | {
      readonly kind: 'palette-color'
      readonly paletteId: TitleScreenPaletteId
      readonly index: number
      readonly color: number
    }
  | {
      readonly kind: 'replace-asset'
      readonly assetId: TitleScreenAssetId
      readonly tiles: Uint8Array
    }
  | {
      readonly kind: 'replace-tilemap'
      readonly tilemapId: TitleScreenTilemapId
      readonly bytes: Uint8Array
    }
  | {
      readonly kind: 'replace-palette'
      readonly paletteId: TitleScreenPaletteId
      readonly colors: ArrayLike<number>
    }

/** Copies a decoded model into renderer-owned, ROM-independent edit state. */
export function draftFromTitleScreen(model: TitleScreen): TitleScreenDraft {
  return {
    profile: model.profile,
    assets: {
      pokemonLogo: model.assets.pokemonLogo.tiles.slice(),
      rayquaza: model.assets.rayquaza.tiles.slice(),
      clouds: model.assets.clouds.tiles.slice(),
      emeraldVersion: model.assets.emeraldVersion.tiles.slice(),
      pressStartCopyright: model.assets.pressStartCopyright.tiles.slice(),
      shine: model.assets.shine.tiles.slice()
    },
    tilemaps: {
      pokemonLogo: model.tilemaps.pokemonLogo.bytes.slice(),
      rayquaza: model.tilemaps.rayquaza.bytes.slice(),
      clouds: model.tilemaps.clouds.bytes.slice()
    },
    palettes: {
      combined: model.palettes.combined.colors.slice(),
      version: model.palettes.version.colors.slice(),
      prompt: model.palettes.prompt.colors.slice()
    }
  }
}

/** Applies a structural edit list in order without mutating the input draft. */
export function applyTitleScreenEdits(
  draft: TitleScreenDraft,
  edits: readonly TitleScreenEdit[]
): TitleScreenDraft {
  let next = draft
  for (const edit of edits) {
    switch (edit.kind) {
      case 'tile-pixel':
        next = withTitleTilePixel(next, edit.assetId, edit.tile, edit.x, edit.y, edit.paletteIndex)
        break
      case 'tile-pixels':
        next = withTitleTilePixels(next, edit.assetId, edit.tile, edit.pixels)
        break
      case 'affine-tilemap-entry':
        next = withAffineTilemapEntry(next, edit.tilemapId, edit.x, edit.y, edit.tileId)
        break
      case 'text-tilemap-entry':
        next = withTextTilemapEntry(next, edit.tilemapId, edit.x, edit.y, edit.entry)
        break
      case 'palette-color':
        next = withTitlePaletteColor(next, edit.paletteId, edit.index, edit.color)
        break
      case 'replace-asset':
        next = withTitleAssetReplacement(next, edit.assetId, edit.tiles)
        break
      case 'replace-tilemap':
        next = withTitleTilemapReplacement(next, edit.tilemapId, edit.bytes)
        break
      case 'replace-palette':
        next = withTitlePaletteReplacement(next, edit.paletteId, edit.colors)
        break
    }
  }
  return next
}

/** One tile as 64 unpacked palette indices, for either 4bpp or 8bpp art. */
export function titleTilePixels(
  draft: TitleScreenDraft,
  assetId: TitleScreenAssetId,
  tile: number
): Uint8Array {
  const definition = draft.profile.assets[assetId]
  const bytes = draft.assets[assetId]
  const bytesPerTile = definition.bpp === 4 ? 32 : 64
  assertTile(Math.floor(bytes.length / bytesPerTile), tile, assetId)
  const output = new Uint8Array(TILE_PIXELS)

  if (definition.bpp === 8) {
    const start = tile * TILE_PIXELS
    if (start + TILE_PIXELS > bytes.length) {
      throw new TitleScreenDraftError(`Tile ${tile} is outside ${assetId}'s decoded bytes`)
    }
    output.set(bytes.subarray(start, start + TILE_PIXELS))
    return output
  }

  const start = tile * (TILE_PIXELS / 2)
  if (start + TILE_PIXELS / 2 > bytes.length) {
    throw new TitleScreenDraftError(`Tile ${tile} is outside ${assetId}'s decoded bytes`)
  }
  for (let pixel = 0; pixel < TILE_PIXELS; pixel += 1) {
    const packed = bytes[start + (pixel >>> 1)]
    output[pixel] = pixel & 1 ? packed >>> 4 : packed & 0x0f
  }
  return output
}

export function withTitleTilePixel(
  draft: TitleScreenDraft,
  assetId: TitleScreenAssetId,
  tile: number,
  x: number,
  y: number,
  paletteIndex: number
): TitleScreenDraft {
  assertPixelCoordinate(x, y)
  const pixels = titleTilePixels(draft, assetId, tile)
  pixels[y * 8 + x] = paletteIndex
  return withTitleTilePixels(draft, assetId, tile, pixels)
}

export function withTitleTilePixels(
  draft: TitleScreenDraft,
  assetId: TitleScreenAssetId,
  tile: number,
  pixels: ArrayLike<number>
): TitleScreenDraft {
  if (pixels.length !== TILE_PIXELS) {
    throw new TitleScreenDraftError(`An 8x8 tile needs ${TILE_PIXELS} pixels, not ${pixels.length}`)
  }
  const definition = draft.profile.assets[assetId]
  const bytesPerTile = definition.bpp === 4 ? 32 : 64
  assertTile(Math.floor(draft.assets[assetId].length / bytesPerTile), tile, assetId)
  const maximum = definition.bpp === 4 ? 0x0f : 0xff
  for (let index = 0; index < pixels.length; index += 1) {
    const value = pixels[index]
    if (!Number.isInteger(value) || value < 0 || value > maximum) {
      throw new TitleScreenDraftError(
        `Pixel ${index} has palette index ${value}, which does not fit ${definition.bpp}bpp`
      )
    }
  }

  const tiles = draft.assets[assetId].slice()
  if (definition.bpp === 8) {
    const start = tile * TILE_PIXELS
    if (start + TILE_PIXELS > tiles.length) {
      throw new TitleScreenDraftError(`Tile ${tile} is outside ${assetId}'s decoded bytes`)
    }
    for (let index = 0; index < TILE_PIXELS; index += 1) tiles[start + index] = pixels[index]
  } else {
    const start = tile * (TILE_PIXELS / 2)
    if (start + TILE_PIXELS / 2 > tiles.length) {
      throw new TitleScreenDraftError(`Tile ${tile} is outside ${assetId}'s decoded bytes`)
    }
    for (let index = 0; index < TILE_PIXELS; index += 2) {
      tiles[start + (index >>> 1)] = (pixels[index] & 0x0f) | ((pixels[index + 1] & 0x0f) << 4)
    }
  }

  return { ...draft, assets: { ...draft.assets, [assetId]: tiles } }
}

export function decodeTextTilemapEntry(raw: number): TitleTextTilemapEntry {
  return {
    tileId: raw & TEXT_TILE_ID_MASK,
    flipHorizontal: (raw & TEXT_FLIP_H) !== 0,
    flipVertical: (raw & TEXT_FLIP_V) !== 0,
    paletteBank: (raw & TEXT_PALETTE_MASK) >>> 12,
    raw: raw & 0xffff
  }
}

export function encodeTextTilemapEntry(
  entry: Omit<TitleTextTilemapEntry, 'raw'> & { readonly raw?: number }
): number {
  if (!Number.isInteger(entry.tileId) || entry.tileId < 0 || entry.tileId > TEXT_TILE_ID_MASK) {
    throw new TitleScreenDraftError(`Text tile id ${entry.tileId} does not fit in ten bits`)
  }
  if (!Number.isInteger(entry.paletteBank) || entry.paletteBank < 0 || entry.paletteBank > 15) {
    throw new TitleScreenDraftError(`Palette bank ${entry.paletteBank} does not fit in four bits`)
  }
  return (
    entry.tileId |
    (entry.flipHorizontal ? TEXT_FLIP_H : 0) |
    (entry.flipVertical ? TEXT_FLIP_V : 0) |
    (entry.paletteBank << 12)
  )
}

export function textTilemapEntryAt(
  draft: TitleScreenDraft,
  tilemapId: 'rayquaza' | 'clouds',
  x: number,
  y: number
): TitleTextTilemapEntry {
  const definition = draft.profile.tilemaps[tilemapId]
  const cell = tilemapCell(definition.width, definition.height, x, y)
  const bytes = draft.tilemaps[tilemapId]
  const offset = cell * 2
  if (offset + 2 > bytes.length) {
    throw new TitleScreenDraftError(`Cell ${x}, ${y} is outside ${tilemapId}'s decoded bytes`)
  }
  return decodeTextTilemapEntry(bytes[offset] | (bytes[offset + 1] << 8))
}

export function withTextTilemapEntry(
  draft: TitleScreenDraft,
  tilemapId: 'rayquaza' | 'clouds',
  x: number,
  y: number,
  entry: Omit<TitleTextTilemapEntry, 'raw'> & { readonly raw?: number }
): TitleScreenDraft {
  const definition = draft.profile.tilemaps[tilemapId]
  const cell = tilemapCell(definition.width, definition.height, x, y)
  const bytes = draft.tilemaps[tilemapId].slice()
  const offset = cell * 2
  if (offset + 2 > bytes.length) {
    throw new TitleScreenDraftError(`Cell ${x}, ${y} is outside ${tilemapId}'s decoded bytes`)
  }
  const encoded = encodeTextTilemapEntry(entry)
  bytes[offset] = encoded & 0xff
  bytes[offset + 1] = encoded >>> 8
  return { ...draft, tilemaps: { ...draft.tilemaps, [tilemapId]: bytes } }
}

export function affineTilemapEntryAt(
  draft: TitleScreenDraft,
  tilemapId: 'pokemonLogo',
  x: number,
  y: number
): number {
  const definition = draft.profile.tilemaps[tilemapId]
  const cell = tilemapCell(definition.width, definition.height, x, y)
  if (cell >= draft.tilemaps[tilemapId].length) {
    throw new TitleScreenDraftError(`Cell ${x}, ${y} is outside ${tilemapId}'s decoded bytes`)
  }
  return draft.tilemaps[tilemapId][cell]
}

export function withAffineTilemapEntry(
  draft: TitleScreenDraft,
  tilemapId: 'pokemonLogo',
  x: number,
  y: number,
  tileId: number
): TitleScreenDraft {
  if (!Number.isInteger(tileId) || tileId < 0 || tileId > 0xff) {
    throw new TitleScreenDraftError(`Affine tile id ${tileId} does not fit in one byte`)
  }
  const definition = draft.profile.tilemaps[tilemapId]
  const cell = tilemapCell(definition.width, definition.height, x, y)
  const bytes = draft.tilemaps[tilemapId].slice()
  if (cell >= bytes.length) {
    throw new TitleScreenDraftError(`Cell ${x}, ${y} is outside ${tilemapId}'s decoded bytes`)
  }
  bytes[cell] = tileId
  return { ...draft, tilemaps: { ...draft.tilemaps, [tilemapId]: bytes } }
}

export function withTitlePaletteColor(
  draft: TitleScreenDraft,
  paletteId: TitleScreenPaletteId,
  index: number,
  color: number
): TitleScreenDraft {
  const palette = draft.palettes[paletteId]
  if (!Number.isInteger(index) || index < 0 || index >= palette.length) {
    throw new TitleScreenDraftError(`Colour ${index} is outside the ${paletteId} palette`)
  }
  if (!Number.isInteger(color) || color < 0 || color > 0xffff) {
    throw new TitleScreenDraftError(`Colour ${color} does not fit in a 16-bit palette entry`)
  }
  const colors = palette.slice()
  colors[index] = color
  return { ...draft, palettes: { ...draft.palettes, [paletteId]: colors } }
}

/** Replaces decompressed graphics; shape errors are deliberately left to validation. */
export function withTitleAssetReplacement(
  draft: TitleScreenDraft,
  assetId: TitleScreenAssetId,
  tiles: Uint8Array
): TitleScreenDraft {
  return { ...draft, assets: { ...draft.assets, [assetId]: tiles.slice() } }
}

export function withTitleTilemapReplacement(
  draft: TitleScreenDraft,
  tilemapId: TitleScreenTilemapId,
  bytes: Uint8Array
): TitleScreenDraft {
  return { ...draft, tilemaps: { ...draft.tilemaps, [tilemapId]: bytes.slice() } }
}

export function withTitlePaletteReplacement(
  draft: TitleScreenDraft,
  paletteId: TitleScreenPaletteId,
  colors: ArrayLike<number>
): TitleScreenDraft {
  return {
    ...draft,
    palettes: { ...draft.palettes, [paletteId]: Uint16Array.from(colors) }
  }
}

export type TitleScreenDiagnosticSeverity = 'hardware' | 'format' | 'convention' | 'advisory'

export type TitleScreenDraftLocation =
  | { readonly part: 'tiles'; readonly assetId: TitleScreenAssetId; readonly tile?: number }
  | {
      readonly part: 'tilemap'
      readonly assetId: TitleScreenAssetId
      readonly tilemapId: TitleScreenTilemapId
      readonly x?: number
      readonly y?: number
    }
  | {
      readonly part: 'palette'
      readonly assetId: null
      readonly paletteId: TitleScreenPaletteId
      readonly index?: number
    }

export interface TitleScreenDiagnostic {
  readonly severity: TitleScreenDiagnosticSeverity
  readonly code: string
  readonly message: string
  readonly reason: string
  readonly at: TitleScreenDraftLocation
}

export function validateTitleScreenDraft(
  draft: TitleScreenDraft
): readonly TitleScreenDiagnostic[] {
  const found: TitleScreenDiagnostic[] = []

  for (const id of TITLE_SCREEN_ASSET_IDS) {
    const definition = draft.profile.assets[id]
    const tiles = draft.assets[id]
    const bytesPerTile = definition.bpp === 4 ? 32 : 64
    const allowedLengths = decodedLengthsFor(definition.root)
    const allowedTileCounts = allowedLengths
      .filter((length) => length % bytesPerTile === 0)
      .map((length) => length / bytesPerTile)
    if (!allowedLengths.includes(tiles.length)) {
      found.push({
        severity: 'format',
        code: 'asset-size-mismatch',
        message:
          `${definition.label} is ${tiles.length} bytes; accepted lengths are ` +
          allowedLengths.join(' or '),
        reason:
          'Only complete audited stream shapes match the title task’s VRAM boundaries; partial or arbitrary sizes are not safe.',
        at: { part: 'tiles', assetId: id }
      })
    }
    const tileCount = Math.floor(tiles.length / bytesPerTile)
    if (tiles.length % bytesPerTile !== 0 || !allowedTileCounts.includes(tileCount)) {
      found.push({
        severity: 'hardware',
        code: 'tile-capacity-mismatch',
        message:
          `${definition.label} holds ${tileCount} whole tiles; accepted counts are ` +
          allowedTileCounts.join(' or '),
        reason: `A ${definition.bpp}bpp 8x8 tile occupies ${bytesPerTile} bytes, and only the audited complete VRAM layouts are supported.`,
        at: { part: 'tiles', assetId: id }
      })
    }
  }

  const logo = draft.assets.pokemonLogo
  const logoPaletteBanks = new Set<number>()
  for (let byte = 0; byte < logo.length; byte += 1) {
    if (logo[byte] !== 0) logoPaletteBanks.add(logo[byte] >>> 4)
    if (logo[byte] <= 223) continue
    found.push({
      severity: 'format',
      code: 'logo-index-enters-bank-14',
      message: `Pokémon logo pixel ${byte} uses palette index ${logo[byte]}`,
      reason:
        'Only indices 0–223 belong to the logo. Bank 14 (224–239) belongs to the title-scene backgrounds at runtime.',
      at: { part: 'tiles', assetId: 'pokemonLogo', tile: Math.floor(byte / 64) }
    })
    break
  }

  const version = draft.assets.emeraldVersion
  for (let byte = 0; byte < version.length; byte += 1) {
    if (version[byte] <= 15) continue
    found.push({
      severity: 'format',
      code: 'version-index-outside-loaded-palette',
      message: `Emerald Version pixel ${byte} uses palette index ${version[byte]}`,
      reason:
        'The sprite is 8bpp, but the title code loads only sixteen colours for it; higher indices read unrelated OBJ palette memory.',
      at: { part: 'tiles', assetId: 'emeraldVersion', tile: Math.floor(byte / 64) }
    })
    break
  }

  for (const id of TITLE_SCREEN_TILEMAP_IDS) {
    const definition = draft.profile.tilemaps[id]
    const bytes = draft.tilemaps[id]
    const bytesPerEntry = definition.kind === 'affine8' ? 1 : 2
    const expected = definition.width * definition.height * bytesPerEntry
    if (bytes.length !== expected || bytes.length !== definition.root.decodedLength) {
      found.push({
        severity: 'format',
        code: 'tilemap-size-mismatch',
        message: `${definition.label} is ${bytes.length} bytes, not ${expected}`,
        reason: `The BG control register selects a fixed ${definition.width}x${definition.height} screen and the hardware reads ${bytesPerEntry} byte(s) per cell.`,
        at: { part: 'tilemap', assetId: definition.assetId, tilemapId: id }
      })
      continue
    }

    const assetDefinition = draft.profile.assets[definition.assetId]
    const bytesPerTile = assetDefinition.bpp === 4 ? 32 : 64
    const assetTiles = draft.assets[definition.assetId]
    const capacity = Math.floor(assetTiles.length / bytesPerTile)
    const allowedPaletteBanks = definition.allowedPaletteBanks ?? [14]
    for (let cell = 0; cell < definition.width * definition.height; cell += 1) {
      const raw =
        definition.kind === 'affine8' ? bytes[cell] : bytes[cell * 2] | (bytes[cell * 2 + 1] << 8)
      const entry =
        definition.kind === 'affine8'
          ? { tileId: raw, paletteBank: 0 }
          : decodeTextTilemapEntry(raw)
      const x = cell % definition.width
      const y = Math.floor(cell / definition.width)
      if (entry.tileId >= capacity) {
        found.push({
          severity: 'format',
          code: 'tile-id-beyond-asset',
          message: `${definition.label} cell ${x}, ${y} names tile ${entry.tileId}, but ${definition.label} has ${capacity}`,
          reason:
            'The entry would read beyond the graphics this title layer loads into its character block.',
          at: { part: 'tilemap', assetId: definition.assetId, tilemapId: id, x, y }
        })
        break
      }
      const tileCanDraw =
        entry.tileId !== 0 ||
        assetTiles
          .subarray(entry.tileId * bytesPerTile, (entry.tileId + 1) * bytesPerTile)
          .some((byte) => byte !== 0)
      const usesLogoColors = logoPaletteBanks.has(entry.paletteBank)
      if (
        definition.kind === 'text16' &&
        tileCanDraw &&
        (!allowedPaletteBanks.includes(entry.paletteBank) || usesLogoColors)
      ) {
        found.push({
          severity: 'convention',
          code: 'background-uses-logo-palette',
          message: `${definition.label} cell ${x}, ${y} uses BG palette bank ${entry.paletteBank}`,
          reason: usesLogoColors
            ? `The current Pokémon logo uses palette bank ${entry.paletteBank}, so this background cell couples the two layers to the same colours.`
            : `This layer’s source-audited background banks are ${allowedPaletteBanks.join(' and ')}. Other banks may contain Pokémon logo colours.`,
          at: { part: 'tilemap', assetId: definition.assetId, tilemapId: id, x, y }
        })
        break
      }
    }
  }

  for (const id of TITLE_SCREEN_PALETTE_IDS) {
    const definition = draft.profile.palettes[id]
    const colors = draft.palettes[id]
    if (colors.length !== definition.colorCount) {
      found.push({
        severity: 'format',
        code: 'palette-size-mismatch',
        message: `${definition.label} has ${colors.length} colours, not ${definition.colorCount}`,
        reason:
          'The title code loads a fixed byte count; changing it would either leave stale colours or overwrite the following ROM payload.',
        at: { part: 'palette', assetId: null, paletteId: id }
      })
    }
    for (let index = 0; index < colors.length; index += 1) {
      if ((colors[index] & 0x8000) === 0) continue
      found.push({
        severity: 'advisory',
        code: 'palette-high-bit-set',
        message: `${definition.label} colour ${index} sets unused bit 15`,
        reason:
          'GBA BGR555 ignores bit 15. The colour renders, but retaining a non-colour marker can confuse external palette tools.',
        at: { part: 'palette', assetId: null, paletteId: id, index }
      })
      break
    }
  }

  if (draft.palettes.combined.length > 239) {
    found.push({
      severity: 'advisory',
      code: 'runtime-overwrites-marking-color',
      message: 'Combined BG palette bank 14 colour 15 is animated at runtime',
      reason:
        'The ready-state title task replaces bank 14 colour 15 every fourth frame with the stock animated accent, so an edited ROM value is visible only before that task runs.',
      at: { part: 'palette', assetId: null, paletteId: 'combined', index: 239 }
    })
    found.push({
      severity: 'advisory',
      code: 'shine-resets-backdrop-color',
      message: 'Combined BG palette colour 0 is controlled by the logo-shine sequence',
      reason:
        'The title shine callbacks temporarily animate the backdrop and reset this entry to black when they finish, so an edited ROM value is not stable throughout the intro.',
      at: { part: 'palette', assetId: null, paletteId: 'combined', index: 0 }
    })
  }

  return found
}

export function blocksTitleScreenWrite(diagnostics: readonly TitleScreenDiagnostic[]): boolean {
  return diagnostics.some(
    (diagnostic) => diagnostic.severity === 'hardware' || diagnostic.severity === 'format'
  )
}

export interface TitleScreenDiffSource {
  readonly offset: number
  readonly length: number
  readonly ownerOffsets: readonly number[]
  readonly knownNonReferenceSites: readonly number[]
}

export interface TitleScreenDiffEntry {
  readonly assetId: TitleScreenAssetId | null
  readonly tilemapId: TitleScreenTilemapId | null
  readonly paletteId: TitleScreenPaletteId | null
  readonly part: TitleScreenPart
  readonly symbol: string
  readonly compression: 'lz77' | 'raw'
  readonly source: TitleScreenDiffSource
  /** LZ bytes for graphics/maps, raw little-endian bytes for a palette. */
  readonly encoded: Uint8Array
  /** Exact bytes the ordinary decoder must produce after the write. */
  readonly intendedDecoded: Uint8Array
  readonly changed: boolean
  /** Whether this entry alone fits its exact live span without relocation. */
  readonly writable: boolean
  /** Encoded bytes beyond the live span; the placement layer may relocate them. */
  readonly shortfall: number
}

export interface TitleScreenPreparedWrite {
  readonly assetId: TitleScreenAssetId | null
  readonly part: TitleScreenPart
  readonly offset: number
  readonly bytes: Uint8Array
  readonly reason: string
}

export interface TitleScreenDiffIssue {
  readonly severity: 'error' | 'warning'
  readonly symbol: string
  readonly detail: string
}

export interface TitleScreenDraftDiff {
  readonly entries: readonly TitleScreenDiffEntry[]
  readonly writes: readonly TitleScreenPreparedWrite[]
  readonly diagnostics: readonly TitleScreenDiagnostic[]
  readonly issues: readonly TitleScreenDiffIssue[]
  readonly changed: boolean
  /** Whether every changed entry can use the returned in-place `writes`. */
  readonly writable: boolean
}

/**
 * Re-encodes every source and describes an atomic in-place write plan.
 *
 * Live anchors are resolved again here, rather than trusting offsets captured
 * while reading. A changed stream is writable in place only when its new
 * encoding fits the exact live measured span. The flattened writes remain empty unless
 * the entire draft is writable, preventing an accidental partial title update.
 */
export function diffTitleScreenDraft(
  rom: RomImage,
  original: TitleScreen,
  draft: TitleScreenDraft
): TitleScreenDraftDiff {
  const diagnostics = validateTitleScreenDraft(draft)
  const issues: TitleScreenDiffIssue[] = []
  const entries: TitleScreenDiffEntry[] = []

  if (original.profile.identity.id !== draft.profile.identity.id) {
    issues.push({
      severity: 'error',
      symbol: 'title-screen-profile',
      detail: `Original model is ${original.profile.identity.id}, but draft is ${draft.profile.identity.id}`
    })
  }

  for (const id of TITLE_SCREEN_ASSET_IDS) {
    entries.push(
      diffSource(
        rom,
        draft.profile.assets[id].root,
        original.assets[id].source,
        original.assets[id].tiles,
        draft.assets[id],
        'tiles',
        id,
        null,
        null,
        issues
      )
    )
  }
  for (const id of TITLE_SCREEN_TILEMAP_IDS) {
    const definition = draft.profile.tilemaps[id]
    entries.push(
      diffSource(
        rom,
        definition.root,
        original.tilemaps[id].source,
        original.tilemaps[id].bytes,
        draft.tilemaps[id],
        'tilemap',
        definition.assetId,
        id,
        null,
        issues
      )
    )
  }
  for (const id of TITLE_SCREEN_PALETTE_IDS) {
    const definition = draft.profile.palettes[id]
    entries.push(
      diffSource(
        rom,
        definition.root,
        original.palettes[id].source,
        colorsToBytes(original.palettes[id].colors),
        colorsToBytes(draft.palettes[id]),
        'palette',
        null,
        null,
        id,
        issues
      )
    )
  }

  const changed = entries.some((entry) => entry.changed)
  const writable =
    !blocksTitleScreenWrite(diagnostics) &&
    !issues.some((issue) => issue.severity === 'error') &&
    entries.every((entry) => entry.writable)

  const writes: TitleScreenPreparedWrite[] = []
  if (writable) {
    for (const entry of entries) {
      if (!entry.changed) continue
      const bytes =
        entry.compression === 'lz77'
          ? padTo(entry.encoded, entry.source.length)
          : entry.encoded.slice()
      writes.push({
        assetId: entry.assetId,
        part: entry.part,
        offset: entry.source.offset,
        bytes,
        reason: `Title screen ${entry.symbol} ${entry.part}${
          entry.compression === 'lz77'
            ? ` (${entry.encoded.length} of ${entry.source.length} compressed bytes)`
            : ''
        }`
      })
    }
    writes.sort((left, right) => left.offset - right.offset)
  }

  return { entries, writes, diagnostics, issues, changed, writable }
}

function diffSource(
  rom: RomImage,
  root: TitleScreenRoot,
  originalSource: TitleScreenSourceMetadata,
  before: Uint8Array,
  after: Uint8Array,
  part: TitleScreenPart,
  assetId: TitleScreenAssetId | null,
  tilemapId: TitleScreenTilemapId | null,
  paletteId: TitleScreenPaletteId | null,
  issues: TitleScreenDiffIssue[]
): TitleScreenDiffEntry {
  const intendedDecoded = after.slice()
  const changed = !sameBytes(before, after)
  let encoded: Uint8Array = new Uint8Array(0)
  let encodingSucceeded = true
  try {
    encoded = root.compression === 'lz77' ? compressGbaLz77(after) : after.slice()
  } catch (cause) {
    encodingSucceeded = false
    issues.push({
      severity: 'error',
      symbol: root.symbol,
      detail:
        cause instanceof Error
          ? `The edited payload could not be encoded: ${cause.message}`
          : 'The edited payload could not be encoded'
    })
  }
  const resolution = resolveTableAnchor(rom, root)
  for (const issue of resolution.issues) {
    issues.push({ severity: 'error', symbol: issue.symbol, detail: issue.detail })
  }
  for (const warning of resolution.warnings) {
    issues.push({ severity: 'warning', symbol: warning.symbol, detail: warning.detail })
  }

  let offset = originalSource.resolvedOffset
  let length = originalSource.storedLength
  let sourceStable = resolution.resolved !== null
  const resolved = resolution.resolved

  if (resolved) {
    offset = resolved.offset
    if (resolved.offset !== originalSource.resolvedOffset) {
      sourceStable = false
      issues.push({
        severity: 'error',
        symbol: root.symbol,
        detail:
          `The root moved from 0x${originalSource.resolvedOffset.toString(16)} to ` +
          `0x${resolved.offset.toString(16)} after this draft was read`
      })
    }
    if (root.compression === 'raw') {
      length = root.decodedLength
    } else {
      const measured = measureGbaLz77(rom, resolved.offset)
      if (measured === null) {
        sourceStable = false
        issues.push({
          severity: 'error',
          symbol: root.symbol,
          detail: 'The live source is no longer a complete GBA LZ77 stream'
        })
      } else {
        length = measured
      }
    }
  }

  if (length !== originalSource.storedLength) {
    sourceStable = false
    issues.push({
      severity: 'error',
      symbol: root.symbol,
      detail: `The source span changed from ${originalSource.storedLength} to ${length} bytes after this draft was read`
    })
  }

  const shortfall = changed ? Math.max(0, encoded.length - length) : 0
  const writable =
    !changed ||
    (encodingSucceeded && sourceStable && shortfall === 0 && offset + length <= rom.size)
  return {
    assetId,
    tilemapId,
    paletteId,
    part,
    symbol: root.symbol,
    compression: root.compression,
    source: {
      offset,
      length,
      ownerOffsets: [...root.referenceSites],
      knownNonReferenceSites: [...(root.knownNonReferenceSites ?? [])]
    },
    encoded,
    intendedDecoded,
    changed,
    writable,
    shortfall
  }
}

export interface TitleScreenDifference {
  readonly assetId: TitleScreenAssetId | null
  readonly tilemapId: TitleScreenTilemapId | null
  readonly paletteId: TitleScreenPaletteId | null
  readonly part: TitleScreenPart | 'profile'
  readonly index: number
  readonly expected: number | null
  readonly actual: number | null
  readonly detail: string
}

/** First structural mismatch after an ordinary candidate-ROM readback. */
export function firstTitleScreenDifference(
  readBackDraft: TitleScreenDraft,
  intendedDraft: TitleScreenDraft
): TitleScreenDifference | null {
  if (readBackDraft.profile.identity.id !== intendedDraft.profile.identity.id) {
    return {
      assetId: null,
      tilemapId: null,
      paletteId: null,
      part: 'profile',
      index: 0,
      expected: null,
      actual: null,
      detail: `Expected ${intendedDraft.profile.identity.id}, read back ${readBackDraft.profile.identity.id}`
    }
  }

  for (const id of TITLE_SCREEN_ASSET_IDS) {
    const difference = firstByteDifference(intendedDraft.assets[id], readBackDraft.assets[id])
    if (difference) {
      return {
        assetId: id,
        tilemapId: null,
        paletteId: null,
        part: 'tiles',
        ...difference,
        detail: `${id} tile byte ${difference.index} differs: expected ${difference.expected}, read back ${difference.actual}`
      }
    }
  }
  for (const id of TITLE_SCREEN_TILEMAP_IDS) {
    const difference = firstByteDifference(intendedDraft.tilemaps[id], readBackDraft.tilemaps[id])
    if (difference) {
      return {
        assetId: intendedDraft.profile.tilemaps[id].assetId,
        tilemapId: id,
        paletteId: null,
        part: 'tilemap',
        ...difference,
        detail: `${id} tilemap byte ${difference.index} differs: expected ${difference.expected}, read back ${difference.actual}`
      }
    }
  }
  for (const id of TITLE_SCREEN_PALETTE_IDS) {
    const expected = intendedDraft.palettes[id]
    const actual = readBackDraft.palettes[id]
    const length = Math.max(expected.length, actual.length)
    for (let index = 0; index < length; index += 1) {
      const expectedColor = index < expected.length ? expected[index] : null
      const actualColor = index < actual.length ? actual[index] : null
      if (expectedColor === actualColor) continue
      return {
        assetId: null,
        tilemapId: null,
        paletteId: id,
        part: 'palette',
        index,
        expected: expectedColor,
        actual: actualColor,
        detail: `${id} palette colour ${index} differs: expected ${expectedColor}, read back ${actualColor}`
      }
    }
  }
  return null
}

function assertTile(capacity: number, tile: number, assetId: TitleScreenAssetId): void {
  if (!Number.isInteger(tile) || tile < 0 || tile >= capacity) {
    throw new TitleScreenDraftError(
      `Tile ${tile} is outside ${assetId}'s ${capacity}-tile capacity`
    )
  }
}

function assertPixelCoordinate(x: number, y: number): void {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= 8 || y >= 8) {
    throw new TitleScreenDraftError(`Pixel ${x}, ${y} is outside an 8x8 tile`)
  }
}

function tilemapCell(width: number, height: number, x: number, y: number): number {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
    throw new TitleScreenDraftError(`Cell ${x}, ${y} is outside a ${width}x${height} tilemap`)
  }
  return y * width + x
}

function colorsToBytes(colors: Uint16Array): Uint8Array {
  const bytes = new Uint8Array(colors.length * 2)
  for (let index = 0; index < colors.length; index += 1) {
    bytes[index * 2] = colors[index] & 0xff
    bytes[index * 2 + 1] = colors[index] >>> 8
  }
  return bytes
}

function decodedLengthsFor(root: TitleScreenRoot): readonly number[] {
  return root.allowedDecodedLengths ?? [root.decodedLength]
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function padTo(bytes: Uint8Array, length: number): Uint8Array {
  const padded = new Uint8Array(length)
  padded.set(bytes)
  return padded
}

function firstByteDifference(
  expected: Uint8Array,
  actual: Uint8Array
): {
  readonly index: number
  readonly expected: number | null
  readonly actual: number | null
} | null {
  const length = Math.max(expected.length, actual.length)
  for (let index = 0; index < length; index += 1) {
    const expectedByte = index < expected.length ? expected[index] : null
    const actualByte = index < actual.length ? actual[index] : null
    if (expectedByte !== actualByte) {
      return { index, expected: expectedByte, actual: actualByte }
    }
  }
  return null
}
