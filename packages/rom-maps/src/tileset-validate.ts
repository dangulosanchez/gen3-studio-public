import type { MapProfileDefinition } from './map-profile'
import { metatileBehaviorName } from './metatile-behavior'
import type { TilesetDraft } from './tileset-draft'
import { BYTES_PER_TILE, PALETTE_BYTES, TILES_PER_METATILE } from './tileset'

/**
 * Whether a draft can be written, and what is odd about it if it can.
 *
 * Four severities, because "invalid" covers four genuinely different situations
 * and collapsing them makes the tool either uselessly strict or uselessly
 * quiet. Only the first two block a write; a tool that refuses what the
 * hardware allows gets worked around, and then it is protecting nothing.
 */
export type DiagnosticSeverity = 'hardware' | 'format' | 'convention' | 'advisory'

export type DraftLocation =
  | { readonly kind: 'metatile'; readonly metatile: number; readonly slot?: number }
  | { readonly kind: 'palette'; readonly bank: number; readonly index?: number }
  | { readonly kind: 'tile'; readonly tile: number }
  | { readonly kind: 'tileset' }

export interface TilesetDiagnostic {
  readonly severity: DiagnosticSeverity
  readonly code: string
  /** What is wrong. */
  readonly message: string
  /** Why the hardware or the format cares. Never omitted; it is the teaching. */
  readonly reason: string
  readonly at: DraftLocation
}

export interface ValidationContext {
  /** Tiles present across both tilesets of the pair this draft belongs to. */
  readonly pairedTileCount: number
  /** Maps that load this tileset — the blast radius of any change. */
  readonly sharedByMapCount: number
  /** Non-zero when the tileset replaces some tiles at runtime. */
  readonly animationCallback: number
}

const TILE_ID_MAX = 0x3ff
const PALETTE_MAX = 15
const BEHAVIOR_MAX = 0xff
const LAYER_TYPE_MAX = 0xf

/** Anything at these severities stops a write. */
export function blocks(diagnostics: readonly TilesetDiagnostic[]): boolean {
  return diagnostics.some(
    (diagnostic) => diagnostic.severity === 'hardware' || diagnostic.severity === 'format'
  )
}

/**
 * A `DraftLocation` in words, for a diagnostic payload.
 *
 * Shared between the ROM and project tileset writers so the two say the same
 * thing about the same shape of edit — a metatile slot means the same words
 * whether it is about to become a ROM patch or a line in `metatiles.bin`.
 */
export function describeDraftLocation(at: DraftLocation): string {
  if (at.kind === 'metatile') {
    return at.slot === undefined
      ? `metatile ${at.metatile}`
      : `metatile ${at.metatile} slot ${at.slot}`
  }
  if (at.kind === 'palette') {
    return at.index === undefined
      ? `palette bank ${at.bank}`
      : `palette bank ${at.bank} colour ${at.index}`
  }
  if (at.kind === 'tile') return `tile ${at.tile}`
  return 'this tileset'
}

export function validateTilesetDraft(
  draft: TilesetDraft,
  profile: MapProfileDefinition,
  context: ValidationContext
): readonly TilesetDiagnostic[] {
  const found: TilesetDiagnostic[] = []
  const add = (diagnostic: TilesetDiagnostic): void => {
    found.push(diagnostic)
  }

  const capacities = profile.tileset
  const capacity = draft.isSecondary
    ? capacities.metatilesTotal - capacities.metatilesInPrimary
    : capacities.metatilesInPrimary

  // ── hardware: the bit field cannot hold the value ──────────────────────────

  if (draft.tiles.length % BYTES_PER_TILE !== 0) {
    add({
      severity: 'hardware',
      code: 'tile-length-invalid',
      message: `Tile data is ${draft.tiles.length} bytes, which is not a whole number of tiles`,
      reason: `A 4bpp 8x8 tile is exactly ${BYTES_PER_TILE} bytes; a partial tile has no meaning to the hardware.`,
      at: { kind: 'tileset' }
    })
  }

  if (draft.palettes.length !== PALETTE_BYTES / 2) {
    add({
      severity: 'hardware',
      code: 'palette-length-invalid',
      message: `Palette data holds ${draft.palettes.length} colours, not ${PALETTE_BYTES / 2}`,
      reason: 'A tileset supplies sixteen banks of sixteen colours, whether or not it uses them.',
      at: { kind: 'tileset' }
    })
  }

  // Bit 15 is *unused*, not forbidden: the hardware ignores it, so a colour
  // carrying it renders as though it were clear. Several palette tools set it
  // as their own transparency marker, and a real hack here has 65 such colours
  // — calling that a hardware error would refuse to write a ROM that works.
  let ignoredHighBits = 0
  for (let index = 0; index < draft.palettes.length; index += 1) {
    if ((draft.palettes[index] & 0x8000) !== 0) ignoredHighBits += 1
  }
  if (ignoredHighBits > 0) {
    add({
      severity: 'advisory',
      code: 'colour-high-bit-set',
      message: `${ignoredHighBits} colour${ignoredHighBits === 1 ? ' has' : 's have'} bit 15 set`,
      reason:
        'A GBA colour is fifteen bits, five per channel. The hardware ignores bit 15, so these render as if it were clear; some palette tools set it as a transparency marker.',
      at: { kind: 'tileset' }
    })
  }

  // ── format: Gen III's structures cannot hold it ────────────────────────────

  if (draft.metatiles.length !== draft.attributes.length) {
    add({
      severity: 'format',
      code: 'attributes-length-mismatch',
      message: `${draft.metatiles.length} metatiles but ${draft.attributes.length} attribute words`,
      reason:
        'Attributes are a parallel array with one word per metatile. A mismatch means some block would read its neighbour’s behavior.',
      at: { kind: 'tileset' }
    })
  }

  if (draft.metatiles.length > capacity) {
    add({
      severity: 'format',
      code: 'metatile-over-capacity',
      message: `${draft.metatiles.length} metatiles exceeds this tileset's ${capacity}`,
      reason: `A ${draft.isSecondary ? 'secondary' : 'primary'} tileset is addressed within a fixed id space; blocks past the end are unreachable.`,
      at: { kind: 'tileset' }
    })
  }

  const availableTiles = Math.floor(draft.tiles.length / BYTES_PER_TILE)

  draft.metatiles.forEach((entries, metatile) => {
    if (entries.length !== TILES_PER_METATILE) {
      add({
        severity: 'format',
        code: 'metatile-entry-count',
        message: `Metatile ${metatile} holds ${entries.length} entries, not ${TILES_PER_METATILE}`,
        reason:
          'A metatile is two 2x2 layers: four bottom entries then four top. Any other count cannot be laid out.',
        at: { kind: 'metatile', metatile }
      })
      return
    }

    entries.forEach((entry, slot) => {
      const at: DraftLocation = { kind: 'metatile', metatile, slot }

      if (entry.tileId > TILE_ID_MAX || entry.tileId < 0) {
        add({
          severity: 'hardware',
          code: 'tile-id-out-of-range',
          message: `Tile id ${entry.tileId} does not fit`,
          reason: `A tilemap entry stores its tile id in ten bits, so the highest addressable tile is ${TILE_ID_MAX}.`,
          at
        })
      } else if (entry.tileId >= context.pairedTileCount) {
        add({
          severity: 'format',
          code: 'tile-id-beyond-tileset',
          message: `Tile id ${entry.tileId} is past the ${context.pairedTileCount} tiles this pair supplies`,
          reason:
            'Tile ids are absolute across the primary and secondary tilesets. Past the end there is nothing to draw.',
          at
        })
      }

      if (entry.palette > PALETTE_MAX || entry.palette < 0) {
        add({
          severity: 'hardware',
          code: 'palette-out-of-range',
          message: `Palette bank ${entry.palette} does not fit`,
          reason: 'A tilemap entry stores its palette bank in four bits: sixteen banks, 0 to 15.',
          at
        })
      } else if (entry.palette >= capacities.palettesTotal) {
        // Legal, and vanilla does it: one secondary tileset draws a block in
        // bank 14. Calling this a format error would have refused to write a
        // tileset Nintendo shipped.
        add({
          severity: 'convention',
          code: 'palette-beyond-tileset',
          message: `Metatile ${metatile} uses palette bank ${entry.palette}, past the ${capacities.palettesTotal} a tileset supplies`,
          reason:
            'The tileset does not load that bank, so the block takes whatever the game has left there — deliberate for a few effect tiles, and an accident everywhere else.',
          at
        })
      }

      // Convention: legal, but it makes the block mean different things on
      // different maps.
      if (!draft.isSecondary && entry.tileId >= capacities.tilesInPrimary) {
        add({
          severity: 'convention',
          code: 'cross-tileset-tile',
          message: `Primary metatile ${metatile} draws tile ${entry.tileId} from the secondary tileset`,
          reason:
            'A primary tileset is paired with a different secondary on every map that loads it, so this block would draw different art depending on where it is used.',
          at
        })
      }
      if (!draft.isSecondary && entry.palette >= capacities.palettesInPrimary) {
        add({
          severity: 'convention',
          code: 'cross-tileset-palette',
          message: `Primary metatile ${metatile} uses palette bank ${entry.palette} from the secondary tileset`,
          reason:
            'Palette banks are absolute across the pair, and the secondary changes per map, so this block would change colour depending on where it is used.',
          at
        })
      }

      // A bottom-layer tile with transparent pixels shows the backdrop.
      if (slot < TILES_PER_METATILE / 2 && entry.tileId < availableTiles) {
        if (hasTransparentPixel(draft.tiles, entry.tileId, context, capacities.tilesInPrimary)) {
          add({
            severity: 'convention',
            code: 'bottom-layer-transparent',
            message: `Metatile ${metatile} slot ${slot} draws a tile with transparent pixels on the bottom layer`,
            reason:
              'The bottom layer paints palette index 0 as a real colour, so nothing shows through — but a tile designed as an overlay will look wrong rather than transparent.',
            at
          })
        }
      }
    })
  })

  draft.attributes.forEach((attributes, metatile) => {
    const at: DraftLocation = { kind: 'metatile', metatile }

    if (attributes.behavior > BEHAVIOR_MAX || attributes.behavior < 0) {
      add({
        severity: 'hardware',
        code: 'behavior-out-of-range',
        message: `Behavior ${attributes.behavior} does not fit`,
        reason: 'The behavior is the low byte of the attribute word: 0 to 255.',
        at
      })
    } else if (metatileBehaviorName(attributes.behavior) === '') {
      add({
        severity: 'convention',
        code: 'behavior-undefined',
        message: `Behavior 0x${attributes.behavior.toString(16).toUpperCase()} is not one Emerald defines`,
        reason:
          'Stock Emerald defines 240 behaviors. An undefined one does nothing unless this ROM has added a handler for it.',
        at
      })
    }

    if (attributes.layerType > LAYER_TYPE_MAX || attributes.layerType < 0) {
      add({
        severity: 'hardware',
        code: 'layer-type-out-of-range',
        message: `Layer type ${attributes.layerType} does not fit`,
        reason: 'The layer type is the high nibble of the attribute word: 0 to 15.',
        at
      })
    } else if (attributes.layerType > 2) {
      add({
        severity: 'convention',
        code: 'layer-type-undocumented',
        message: `Layer type ${attributes.layerType} is undocumented`,
        reason:
          'Emerald documents three: normal, covered, and split. Others fall through to whatever the renderer does by default.',
        at
      })
    }
  })

  // ── advisory ──────────────────────────────────────────────────────────────

  if (context.sharedByMapCount > 1) {
    add({
      severity: 'advisory',
      code: 'tileset-shared',
      message: `${context.sharedByMapCount} maps load this tileset`,
      reason: 'Every change here reaches all of them, not only the map being edited.',
      at: { kind: 'tileset' }
    })
  }

  if (context.animationCallback !== 0) {
    add({
      severity: 'advisory',
      code: 'tileset-animated',
      message: 'This tileset replaces some tiles at runtime',
      reason:
        'Its animation callback is code, so the tiles shown here are the resting frame and may not be what the player sees.',
      at: { kind: 'tileset' }
    })
  }

  const referenced = new Set<number>()
  for (const entries of draft.metatiles) for (const entry of entries) referenced.add(entry.tileId)
  const unreferenced = availableTiles - referenced.size
  if (unreferenced > 0) {
    add({
      severity: 'advisory',
      code: 'tile-unreferenced',
      message: `${unreferenced} of ${availableTiles} tiles are not used by any metatile`,
      reason: 'They are free budget for new art without growing the tileset.',
      at: { kind: 'tileset' }
    })
  }

  return found
}

/** Whether a tile has any palette-index-0 pixel. */
function hasTransparentPixel(
  tiles: Uint8Array,
  tileId: number,
  context: ValidationContext,
  tilesInPrimary: number
): boolean {
  // Only tiles this draft actually holds can be inspected; ones supplied by the
  // other half of the pair are somebody else's data.
  const local = tileId >= tilesInPrimary ? tileId - tilesInPrimary : tileId
  const start = local * BYTES_PER_TILE
  if (start + BYTES_PER_TILE > tiles.length) return false
  if (tileId >= context.pairedTileCount) return false

  for (let byte = 0; byte < BYTES_PER_TILE; byte += 1) {
    const packed = tiles[start + byte]
    if ((packed & 0x0f) === 0 || packed >>> 4 === 0) return true
  }
  return false
}
