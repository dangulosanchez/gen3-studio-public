import type { RomIdentity, TableAnchor } from '@gen3/rom-profiles'

export const TITLE_SCREEN_ASSET_IDS = [
  'pokemonLogo',
  'rayquaza',
  'clouds',
  'emeraldVersion',
  'pressStartCopyright',
  'shine'
] as const

export type TitleScreenAssetId = (typeof TITLE_SCREEN_ASSET_IDS)[number]

export const TITLE_SCREEN_TILEMAP_IDS = ['pokemonLogo', 'rayquaza', 'clouds'] as const

export type TitleScreenTilemapId = (typeof TITLE_SCREEN_TILEMAP_IDS)[number]

export const TITLE_SCREEN_PALETTE_IDS = ['combined', 'version', 'prompt'] as const

export type TitleScreenPaletteId = (typeof TITLE_SCREEN_PALETTE_IDS)[number]

export type TitleScreenPart = 'tiles' | 'tilemap' | 'palette'
export type TitleScreenCompression = 'lz77' | 'raw'
export type TitleScreenBpp = 4 | 8

/**
 * One directly-addressed title-screen payload.
 *
 * `baselineStoredLength` records the audited retail stream length for profile
 * verification and synthetic fixtures. It is never reusable capacity: every
 * live ROM, including one whose pointer still names the baseline address, owns
 * only the exact LZ stream length measured from its current bytes.
 */
export interface TitleScreenRoot extends TableAnchor {
  readonly compression: TitleScreenCompression
  /** Audited retail length, not the writable span of an opened ROM. */
  readonly baselineStoredLength: number
  /** Audited retail decoded length. */
  readonly decodedLength: number
  /**
   * Exact decoded lengths the runtime's VRAM layout can safely accept.
   *
   * Omitted roots accept only `decodedLength`. This is deliberately a set of
   * discrete shapes rather than a maximum: a partially expanded tile stream
   * would leave the editor and the title task disagreeing about its layout.
   */
  readonly allowedDecodedLengths?: readonly number[]
  readonly description: string
  /** Aligned baseline-address matches proven to sit inside unrelated payloads. */
  readonly knownNonReferenceSites?: readonly number[]
}

export interface TitleScreenAssetDefinition {
  readonly id: TitleScreenAssetId
  readonly label: string
  readonly root: TitleScreenRoot
  readonly bpp: TitleScreenBpp
  /** Source-art dimensions. Storage can use a sprite-specific tile ordering. */
  readonly width: number
  readonly height: number
  /** Maximum tile count accepted by this title layer's audited VRAM span. */
  readonly tileCapacity: number
  readonly role: 'affine-bg' | 'text-bg' | 'sprite' | 'obj-window'
  readonly storageLayout: 'row-major' | 'two-64x32-sprites' | 'ten-32x8-sprites'
}

export interface TitleScreenTilemapDefinition {
  readonly id: TitleScreenTilemapId
  readonly label: string
  readonly root: TitleScreenRoot
  readonly kind: 'affine8' | 'text16'
  readonly width: number
  readonly height: number
  readonly assetId: TitleScreenAssetId
  /** Audited hardware BG palette banks safe for nonblank text-map cells. */
  readonly allowedPaletteBanks?: readonly number[]
}

export interface TitleScreenPaletteDefinition {
  readonly id: TitleScreenPaletteId
  readonly label: string
  readonly root: TitleScreenRoot
  readonly colorCount: number
  /** Absolute hardware palette index where colour zero is loaded. */
  readonly baseIndex: number
  readonly role: 'backgrounds' | 'version-sprite' | 'prompt-and-shine'
}

export interface TitleScreenProfileDefinition {
  readonly identity: RomIdentity
  readonly assets: Readonly<Record<TitleScreenAssetId, TitleScreenAssetDefinition>>
  readonly tilemaps: Readonly<Record<TitleScreenTilemapId, TitleScreenTilemapDefinition>>
  readonly palettes: Readonly<Record<TitleScreenPaletteId, TitleScreenPaletteDefinition>>
  readonly provenance: {
    readonly source: string
    readonly commit: string
    readonly retrieved: string
  }
}

export class DuplicateTitleScreenProfileError extends Error {
  constructor(identityId: string) {
    super(`A title-screen profile for ${identityId} is registered twice`)
    this.name = 'DuplicateTitleScreenProfileError'
  }
}

/** Identity-keyed capability registry; it deliberately does not match headers. */
export class TitleScreenProfileRegistry {
  readonly #byIdentityId: ReadonlyMap<string, TitleScreenProfileDefinition>

  constructor(profiles: readonly TitleScreenProfileDefinition[]) {
    const byIdentityId = new Map<string, TitleScreenProfileDefinition>()
    for (const profile of profiles) {
      if (byIdentityId.has(profile.identity.id)) {
        throw new DuplicateTitleScreenProfileError(profile.identity.id)
      }
      byIdentityId.set(profile.identity.id, profile)
    }
    this.#byIdentityId = byIdentityId
  }

  get(identityId: string): TitleScreenProfileDefinition | undefined {
    return this.#byIdentityId.get(identityId)
  }

  all(): readonly TitleScreenProfileDefinition[] {
    return [...this.#byIdentityId.values()]
  }
}
