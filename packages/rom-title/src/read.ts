import { decompressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import type { RomImage } from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import type {
  TitleScreen,
  TitleScreenIssue,
  TitleScreenPalette,
  TitleScreenReadResult,
  TitleScreenSourceMetadata,
  TitleScreenTilemap,
  TitleScreenVisualAsset
} from './model'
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

interface ReadSourceResult {
  readonly bytes: Uint8Array | null
  readonly source: TitleScreenSourceMetadata | null
}

interface TileTolerance {
  readonly bytesPerTile: number
  readonly maxTiles: number
}

export interface TitleScreenReadOptions {
  /**
   * Accepts any whole, in-capacity tile count for asset tile streams instead
   * of only the profile's audited stream shapes.
   *
   * Reading and rendering a tile stream never touches VRAM or the ROM, so an
   * unaudited-but-well-formed size is safe to *view*. Only staging a write
   * needs the stricter guarantee, and {@link validateTitleScreenDraft}
   * enforces that independently regardless of this option. Reserved for ROMs
   * whose identity match is not already verified byte-for-byte, since a
   * verified ROM should only ever produce the audited shapes anyway.
   */
  readonly tolerantAssetSizes?: boolean
}

/**
 * Decodes all twelve editable title-screen payloads from their live pointer
 * owners. Every root is attempted so one malformed pointer produces a complete
 * diagnostic list rather than hiding failures behind the first exception.
 */
export function readTitleScreen(
  rom: RomImage,
  profile: TitleScreenProfileDefinition | undefined,
  options: TitleScreenReadOptions = {}
): TitleScreenReadResult {
  if (!profile) {
    return {
      model: null,
      issues: [
        {
          severity: 'error',
          symbol: 'title-screen-profile',
          part: 'profile',
          assetId: null,
          detail: 'No title-screen profile supports this ROM identity'
        }
      ]
    }
  }

  const issues: TitleScreenIssue[] = []
  const assets: Partial<Record<TitleScreenAssetId, TitleScreenVisualAsset>> = {}
  const tilemaps: Partial<Record<TitleScreenTilemapId, TitleScreenTilemap>> = {}
  const palettes: Partial<Record<TitleScreenPaletteId, TitleScreenPalette>> = {}

  for (const id of TITLE_SCREEN_ASSET_IDS) {
    const definition = profile.assets[id]
    const tileTolerance: TileTolerance | undefined = options.tolerantAssetSizes
      ? { bytesPerTile: definition.bpp === 4 ? 32 : 64, maxTiles: definition.tileCapacity }
      : undefined
    const read = readSource(rom, definition.root, 'tiles', id, issues, tileTolerance)
    if (!read.bytes || !read.source) continue
    assets[id] = {
      id,
      label: definition.label,
      bpp: definition.bpp,
      width: definition.width,
      height: definition.height,
      tileCount: read.bytes.length / (definition.bpp === 4 ? 32 : 64),
      tileCapacity: definition.tileCapacity,
      role: definition.role,
      storageLayout: definition.storageLayout,
      tiles: read.bytes,
      source: read.source
    }
  }

  for (const id of TITLE_SCREEN_TILEMAP_IDS) {
    const definition = profile.tilemaps[id]
    const read = readSource(rom, definition.root, 'tilemap', definition.assetId, issues)
    if (!read.bytes || !read.source) continue
    tilemaps[id] = {
      id,
      label: definition.label,
      kind: definition.kind,
      width: definition.width,
      height: definition.height,
      assetId: definition.assetId,
      bytes: read.bytes,
      source: read.source
    }
  }

  for (const id of TITLE_SCREEN_PALETTE_IDS) {
    const definition = profile.palettes[id]
    const read = readSource(rom, definition.root, 'palette', null, issues)
    if (!read.bytes || !read.source) continue

    const colors = new Uint16Array(read.bytes.length / 2)
    for (let index = 0; index < colors.length; index += 1) {
      colors[index] = read.bytes[index * 2] | (read.bytes[index * 2 + 1] << 8)
    }
    palettes[id] = {
      id,
      label: definition.label,
      baseIndex: definition.baseIndex,
      role: definition.role,
      colors,
      source: read.source
    }
  }

  const complete =
    TITLE_SCREEN_ASSET_IDS.every((id) => assets[id] !== undefined) &&
    TITLE_SCREEN_TILEMAP_IDS.every((id) => tilemaps[id] !== undefined) &&
    TITLE_SCREEN_PALETTE_IDS.every((id) => palettes[id] !== undefined)

  if (!complete) return { model: null, issues }

  const model: TitleScreen = {
    profile,
    assets: assets as Record<TitleScreenAssetId, TitleScreenVisualAsset>,
    tilemaps: tilemaps as Record<TitleScreenTilemapId, TitleScreenTilemap>,
    palettes: palettes as Record<TitleScreenPaletteId, TitleScreenPalette>
  }
  return { model, issues }
}

function readSource(
  rom: RomImage,
  root: TitleScreenRoot,
  part: TitleScreenPart,
  assetId: TitleScreenAssetId | null,
  issues: TitleScreenIssue[],
  tileTolerance?: TileTolerance
): ReadSourceResult {
  const resolution = resolveTableAnchor(rom, root)
  for (const issue of resolution.issues) {
    issues.push({ severity: 'error', symbol: issue.symbol, part, assetId, detail: issue.detail })
  }
  for (const warning of resolution.warnings) {
    issues.push({
      severity: 'warning',
      symbol: warning.symbol,
      part,
      assetId,
      detail: warning.detail
    })
  }

  const resolved = resolution.resolved
  if (!resolved) return { bytes: null, source: null }

  try {
    let bytes: Uint8Array
    let storedLength: number

    if (root.compression === 'lz77') {
      const measured = measureGbaLz77(rom, resolved.offset)
      if (measured === null) {
        issues.push({
          severity: 'error',
          symbol: root.symbol,
          part,
          assetId,
          detail: `The resolved root at 0x${resolved.offset.toString(16)} is not a complete GBA LZ77 stream`
        })
        return { bytes: null, source: null }
      }
      storedLength = measured
      bytes = decompressGbaLz77(rom, resolved.offset, maximumDecodedLength(root, tileTolerance))
    } else {
      storedLength = root.decodedLength
      bytes = rom.readBytes(resolved.offset, root.decodedLength)
    }

    if (resolved.offset + storedLength > rom.size) {
      issues.push({
        severity: 'error',
        symbol: root.symbol,
        part,
        assetId,
        detail: `The ${storedLength}-byte payload at 0x${resolved.offset.toString(16)} extends beyond this ROM`
      })
      return { bytes: null, source: null }
    }

    const acceptedLengths = decodedLengthsFor(root)
    if (!acceptedLengths.includes(bytes.length)) {
      const withinTolerance =
        tileTolerance !== undefined &&
        bytes.length > 0 &&
        bytes.length % tileTolerance.bytesPerTile === 0 &&
        bytes.length / tileTolerance.bytesPerTile <= tileTolerance.maxTiles
      if (!withinTolerance) {
        issues.push({
          severity: 'error',
          symbol: root.symbol,
          part,
          assetId,
          detail:
            `Decoded to ${bytes.length} bytes; this profile accepts ` +
            acceptedLengths.map((length) => `${length}`).join(' or ')
        })
        return { bytes: null, source: null }
      }
      issues.push({
        severity: 'warning',
        symbol: root.symbol,
        part,
        assetId,
        detail:
          `Decoded to ${bytes.length} bytes (${bytes.length / tileTolerance!.bytesPerTile} tiles), ` +
          `outside this profile's audited sizes (${acceptedLengths.join(' or ')} bytes). Reading it ` +
          'for viewing and export only; writing back through this editor is still refused.'
      })
    }

    return {
      bytes,
      source: {
        symbol: root.symbol,
        resolvedAddress: resolved.address,
        resolvedOffset: resolved.offset,
        storedLength,
        decodedLength: bytes.length,
        compression: root.compression,
        relocated: resolved.relocated,
        agreeingSites: resolved.agreeingSites,
        totalSites: resolved.totalSites,
        pointerOwnerSites: [...root.referenceSites],
        knownNonReferenceSites: [...(root.knownNonReferenceSites ?? [])]
      }
    }
  } catch (cause) {
    issues.push({
      severity: 'error',
      symbol: root.symbol,
      part,
      assetId,
      detail: cause instanceof Error ? cause.message : 'The title-screen payload could not be read'
    })
    return { bytes: null, source: null }
  }
}

function decodedLengthsFor(root: TitleScreenRoot): readonly number[] {
  return root.allowedDecodedLengths ?? [root.decodedLength]
}

function maximumDecodedLength(root: TitleScreenRoot, tileTolerance?: TileTolerance): number {
  return Math.max(
    1,
    ...decodedLengthsFor(root),
    tileTolerance ? tileTolerance.bytesPerTile * tileTolerance.maxTiles : 0
  )
}
