import type { TitleScreenProfileDefinition } from './profile'
import type {
  TitleScreenAssetId,
  TitleScreenPaletteId,
  TitleScreenPart,
  TitleScreenTilemapId
} from './profile'

export interface TitleScreenSourceMetadata {
  readonly symbol: string
  readonly resolvedAddress: number
  readonly resolvedOffset: number
  /** Exact bytes occupied by the live LZ stream, or the fixed raw byte count. */
  readonly storedLength: number
  readonly decodedLength: number
  readonly compression: 'lz77' | 'raw'
  readonly relocated: boolean
  readonly agreeingSites: number
  readonly totalSites: number
  /** ROM offsets of code literals or descriptor fields that own the pointer. */
  readonly pointerOwnerSites: readonly number[]
  /** Aligned address-like words proven to be payload coincidences, never owners. */
  readonly knownNonReferenceSites: readonly number[]
}

export interface TitleScreenVisualAsset {
  readonly id: TitleScreenAssetId
  readonly label: string
  readonly bpp: 4 | 8
  readonly width: number
  readonly height: number
  /** Whole tiles actually decoded from the live stream. */
  readonly tileCount: number
  /** Maximum audited tile count accepted by this runtime layer. */
  readonly tileCapacity: number
  readonly role: 'affine-bg' | 'text-bg' | 'sprite' | 'obj-window'
  readonly storageLayout: 'row-major' | 'two-64x32-sprites' | 'ten-32x8-sprites'
  /** Decompressed tile bytes, in the exact order loaded into VRAM. */
  readonly tiles: Uint8Array
  readonly source: TitleScreenSourceMetadata
}

export interface TitleScreenTilemap {
  readonly id: TitleScreenTilemapId
  readonly label: string
  readonly kind: 'affine8' | 'text16'
  readonly width: number
  readonly height: number
  readonly assetId: TitleScreenAssetId
  /** Decompressed bytes; text entries remain little-endian pairs. */
  readonly bytes: Uint8Array
  readonly source: TitleScreenSourceMetadata
}

export interface TitleScreenPalette {
  readonly id: TitleScreenPaletteId
  readonly label: string
  readonly baseIndex: number
  readonly role: 'backgrounds' | 'version-sprite' | 'prompt-and-shine'
  readonly colors: Uint16Array
  readonly source: TitleScreenSourceMetadata
}

/** A complete, normalized title screen decoded from one ROM snapshot. */
export interface TitleScreen {
  readonly profile: TitleScreenProfileDefinition
  readonly assets: Readonly<Record<TitleScreenAssetId, TitleScreenVisualAsset>>
  readonly tilemaps: Readonly<Record<TitleScreenTilemapId, TitleScreenTilemap>>
  readonly palettes: Readonly<Record<TitleScreenPaletteId, TitleScreenPalette>>
}

export interface TitleScreenIssue {
  readonly severity: 'error' | 'warning'
  readonly symbol: string
  readonly part: TitleScreenPart | 'profile'
  readonly assetId: TitleScreenAssetId | null
  readonly detail: string
}

export interface TitleScreenReadResult {
  readonly model: TitleScreen | null
  readonly issues: readonly TitleScreenIssue[]
}
