import type { RomIdentity, TableAnchor } from '@gen3/rom-profiles'

/**
 * A root table, located by the literal-pool sites that hold its address.
 *
 * The address itself is never hardcoded. A hack that relocates a table rewrites
 * those pool words, so reading them finds the table wherever it now lives while
 * only the reference sites stay fixed.
 *
 * Size metadata below describes the reference build. A hack may have grown a
 * table, so these are a starting expectation rather than a guarantee.
 */
export interface RootTable extends TableAnchor {
  /** Span to the next symbol in the reference build. */
  readonly byteLength: number
  /** Null where the element size has not been confirmed against the decomp. */
  readonly entryStride: number | null
  readonly entryCount: number | null
  readonly description: string
}

export interface EncounterAreaWeights {
  readonly weights: readonly number[]
  /** Rod names for fishing, whose slots are grouped rather than uniform. */
  readonly groups?: readonly (string | null)[]
}

export interface MapGroupDefinition {
  readonly index: number
  readonly symbol: string
  readonly mapCount: number
}

export interface Gen3MapRoots {
  readonly mapGroups: RootTable
  readonly mapLayouts: RootTable
  readonly wildEncounters: RootTable
  readonly objectEventGraphics: RootTable
  readonly objectEventPalettes: RootTable
  /**
   * Which way a person is facing when the map loads, by movement type.
   *
   * `gInitialMovementTypeFacingDirections[template->movementType]` — read from
   * the ROM rather than transcribed from the decomp, because a hack may have
   * changed what a movement type means and the canvas must not disagree with
   * the game about which way somebody is looking.
   */
  readonly initialFacingByMovementType: RootTable
  /**
   * Whether a movement type is one the wander box applies to.
   *
   * `sMovementTypeHasRange[movementType]`. Needed to know when a stored range
   * means anything: 1,294 objects in a stock Emerald carry a non-zero range
   * while only 311 have a movement type that ever consults it, so drawing a
   * box from the range alone would draw a thousand boxes around people who do
   * not move.
   */
  readonly movementTypeHasRange: RootTable
  readonly regionMapEntries: RootTable
  /** Where the player respawns and where flying lands. */
  readonly healLocations: RootTable
  /** LZ77-compressed 8bpp tile graphics for the region map background. */
  readonly regionMapTiles: RootTable
  /** LZ77-compressed one-byte-per-entry affine tilemap for that background. */
  readonly regionMapTilemap: RootTable
  /** Uncompressed BGR555 palette the background is drawn with. */
  readonly regionMapPalette: RootTable
  /** The semantic MAPSEC grid the region map cursor reads. */
  readonly regionMapSectionLayout: RootTable
}

/**
 * Map structure addresses for one known ROM.
 *
 * The identity is held by reference rather than by id so a profile cannot name
 * a ROM that does not exist, and so game code, revision, hash, and provenance
 * have exactly one definition.
 */
export interface MapProfileDefinition {
  readonly identity: RomIdentity
  /**
   * Border block dimensions.
   *
   * Emerald has no border size field, so the profile carries it. FireRed adds
   * explicit borderWidth and borderHeight to MapLayout, which is why this is
   * profile data rather than a constant.
   */
  readonly border: { readonly width: number; readonly height: number }
  /**
   * Tileset capacities.
   *
   * A map combines a primary and a secondary tileset into one address space:
   * ids below the primary count come from the primary, the rest from the
   * secondary at the same absolute index. FireRed widens metatile attributes to
   * four bytes, which is why this is profile data.
   */
  readonly tileset: {
    readonly tilesInPrimary: number
    readonly tilesTotal: number
    readonly metatilesInPrimary: number
    readonly metatilesTotal: number
    readonly palettesInPrimary: number
    readonly palettesTotal: number
    readonly attributeBytes: 2 | 4
  }
  /**
   * Encounter slot weights, as percentages.
   *
   * Emerald compiles these thresholds into its encounter code rather than
   * storing a table, so they cannot be read from a ROM and a hack that patched
   * that code would make them wrong. They are shown as the vanilla
   * distribution, not as data read from the open image.
   */
  readonly encounters: {
    readonly land: EncounterAreaWeights
    readonly water: EncounterAreaWeights
    readonly rockSmash: EncounterAreaWeights
    readonly fishing: EncounterAreaWeights
  }
  /**
   * Region map shape.
   *
   * The graphical background and the semantic MAPSEC grid are parallel maps
   * that share no data; these constants say how each is laid out and how the
   * semantic grid sits over the artwork. FireRed's Kanto map differs in all of
   * them, which is why this is profile data rather than constants.
   */
  readonly regionMap: {
    /** The affine BG screen, in 8×8 tiles. */
    readonly tilemapWidth: number
    readonly tilemapHeight: number
    /** How many 8bpp tiles the graphics decompress to. */
    readonly tileCount: number
    /**
     * Absolute BG palette index of the palette's first colour. Pixels index BG
     * palette memory absolutely, so the compositor subtracts this before
     * looking colours up.
     */
    readonly paletteBaseIndex: number
    /** The semantic MAPSEC grid, in cells of one background tile each. */
    readonly layoutWidth: number
    readonly layoutHeight: number
    /** Background tiles between the screen origin and semantic cell (0, 0). */
    readonly cursorOffsetX: number
    readonly cursorOffsetY: number
  }
  readonly roots: Gen3MapRoots
  readonly mapGroups: readonly MapGroupDefinition[]
}

export class DuplicateMapProfileError extends Error {
  constructor(identityId: string) {
    super(`A map profile for ${identityId} is registered twice`)
    this.name = 'DuplicateMapProfileError'
  }
}

/**
 * Looks map profiles up by identity id.
 *
 * Deliberately not a header matcher. Deciding which ROM is open belongs to the
 * identity registry; this only answers what is known about maps once that
 * decision has been made.
 */
export class MapProfileRegistry {
  readonly #byIdentityId: ReadonlyMap<string, MapProfileDefinition>

  constructor(profiles: readonly MapProfileDefinition[]) {
    const byIdentityId = new Map<string, MapProfileDefinition>()

    for (const profile of profiles) {
      if (byIdentityId.has(profile.identity.id)) {
        throw new DuplicateMapProfileError(profile.identity.id)
      }
      byIdentityId.set(profile.identity.id, profile)
    }

    this.#byIdentityId = byIdentityId
  }

  get(identityId: string): MapProfileDefinition | undefined {
    return this.#byIdentityId.get(identityId)
  }

  all(): readonly MapProfileDefinition[] {
    return [...this.#byIdentityId.values()]
  }
}

export function totalMapCount(profile: MapProfileDefinition): number {
  return profile.mapGroups.reduce((total, group) => total + group.mapCount, 0)
}
