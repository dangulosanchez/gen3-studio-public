import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type GbaPointer, type RomImage } from '@gen3/rom-core'
import {
  analyseTilesetSwap,
  decodeMapLayout,
  layoutForMap,
  mapKeyToString,
  readMapBorder,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  readTilesetGraphics,
  TILESET_SIZE,
  type MapKey,
  type MapProfileDefinition,
  type TilesetSwapAnalysis
} from '@gen3/rom-maps'

/**
 * Changing which tilesets a map draws with.
 *
 * Eight bytes, written where they already are. A layout record is
 *
 * ```
 * +0x00 s32 width      +0x08 → border    +0x10 → primary tileset
 * +0x04 s32 height     +0x0C → map grid  +0x14 → secondary tileset
 * ```
 *
 * so the two pointers are a fixed-size field pair inside a structure that does
 * not move. No allocation, no relocation, nothing to repoint — the same shape
 * as moving a heal location, and for the same reason: the thing being changed
 * is a field, not a payload.
 *
 * **The write is trivial; the consequences are not.** Three of them are checked
 * here because nothing downstream can:
 *
 * - **A layout is shared.** 31 layouts in a stock Emerald serve more than one
 *   map, one of them seventeen. Re-tiling through a shared layout restyles
 *   every map on it, so that has to be an acknowledged act rather than a
 *   surprise — the same bar `planMapLayoutResize` sets, and detaching first is
 *   the way to re-tile only one.
 * - **The slot flag.** `isSecondary` decides which half of the palettes and
 *   tiles a metatile is looked up in. The game never validates it, so a
 *   secondary tileset in the primary slot is not an error, it is a map drawn
 *   with the wrong half of everything. Refused by name.
 * - **Metatiles that would fall off the end.** Ids do not move when tilesets
 *   change, so a map painting id 700 against a secondary supplying 100 has
 *   cells with no art at all. Counted, reported, and — unlike the other two —
 *   allowed, because a mapper who is about to repaint the map anyway is
 *   entitled to do it in that order.
 */

export class MapTilesetChangeError extends Error {}

/** Where the two pointers sit inside the layout record. */
const LAYOUT_PRIMARY_TILESET = 0x10
const LAYOUT_SECONDARY_TILESET = 0x14

export interface MapTilesetChangeRequest {
  readonly key: MapKey
  /** Absent means "leave this one alone". */
  readonly primary?: GbaPointer
  readonly secondary?: GbaPointer
  /**
   * Required when the layout serves more than one map.
   *
   * Named for what it does rather than for the policy it sets: every map on
   * this layout is about to be re-tiled.
   */
  readonly acceptShared?: boolean
}

export interface PlannedMapTilesetChange {
  readonly changeSet: ChangeSet
  readonly before: { readonly primary: GbaPointer; readonly secondary: GbaPointer }
  readonly after: { readonly primary: GbaPointer; readonly secondary: GbaPointer }
  /** Every map that draws with this layout, the requested one included. */
  readonly affectedMaps: readonly MapKey[]
  /** What the map's own cells say about the proposed pair. */
  readonly analysis: TilesetSwapAnalysis
  /** The border block, measured separately: it is a grid of its own. */
  readonly borderAnalysis: TilesetSwapAnalysis | null
}

/** Reads a tileset and insists it is one, in the slot it is being put in. */
function requireTileset(
  rom: RomImage,
  profile: MapProfileDefinition,
  pointer: GbaPointer,
  slot: 'primary' | 'secondary'
): number {
  const space = new GbaAddressSpace(rom.size)
  const offset = space.tryToOffset(pointer)
  if (offset === null || offset + TILESET_SIZE > rom.size) {
    throw new MapTilesetChangeError(
      `0x${pointer.toString(16).toUpperCase()} is not an address in this ROM, so nothing there ` +
        `can be a ${slot} tileset.`
    )
  }

  const graphics = readTilesetGraphics(rom, pointer, profile)
  if (!graphics) {
    throw new MapTilesetChangeError(
      `0x${pointer.toString(16).toUpperCase()} could not be read as a tileset.`
    )
  }

  const wantsSecondary = slot === 'secondary'
  if (graphics.tileset.isSecondary !== wantsSecondary) {
    const declares = graphics.tileset.isSecondary ? 'secondary' : 'primary'
    throw new MapTilesetChangeError(
      `0x${pointer.toString(16).toUpperCase()} declares itself a ${declares} tileset, and this ` +
        `is the ${slot} slot. The game does not check this — it would simply draw the map with ` +
        `the wrong half of the palettes and tiles. Pick a ${slot} tileset instead.`
    )
  }

  return graphics.metatileCount
}

export function planMapTilesetChange(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapTilesetChangeRequest
): PlannedMapTilesetChange {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    throw new MapTilesetChangeError(`Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const table = readMapLayoutTable(rom, profile)
  const layout = layoutForMap(table, descriptor.header)
  if (!layout) {
    throw new MapTilesetChangeError(
      `Map ${mapKeyToString(request.key)} has no resolvable layout, so there is no record ` +
        'holding tilesets to change.'
    )
  }

  const layoutOffset = space.tryToOffset(descriptor.header.layout)
  if (layoutOffset === null || layoutOffset + LAYOUT_SECONDARY_TILESET + 4 > rom.size) {
    throw new MapTilesetChangeError("This map's layout record is not fully inside the ROM.")
  }

  const before = { primary: layout.primaryTileset, secondary: layout.secondaryTileset }
  const after = {
    primary: request.primary ?? before.primary,
    secondary: request.secondary ?? before.secondary
  }

  if (after.primary === before.primary && after.secondary === before.secondary) {
    throw new MapTilesetChangeError('This map already draws with those tilesets.')
  }

  // Both halves are validated even when only one changed: the analysis below
  // compares the map against the pair it will actually have, and a pre-existing
  // problem in the half being kept is worth surfacing rather than hiding.
  const primaryMetatiles = requireTileset(rom, profile, after.primary, 'primary')
  const secondaryMetatiles = requireTileset(rom, profile, after.secondary, 'secondary')

  // Every map on this layout is re-tiled, not only the one that asked.
  const affectedMaps = index.maps
    .filter((candidate) => candidate.header.layout === descriptor.header.layout)
    .map((candidate) => candidate.key)

  if (affectedMaps.length > 1 && !request.acceptShared) {
    const others = affectedMaps
      .filter((key) => key.group !== request.key.group || key.number !== request.key.number)
      .map(mapKeyToString)
    throw new MapTilesetChangeError(
      `This layout is shared with ${others.length} other ${others.length === 1 ? 'map' : 'maps'} ` +
        `(${others.join(', ')}), and tilesets belong to the layout rather than to the map — so ` +
        'all of them would be re-tiled together. Detach this map onto a layout of its own first ' +
        'to change only this one, or say that re-tiling every map on the layout is what you mean.'
    )
  }

  const candidate = { primaryMetatiles, secondaryMetatiles, ...profile.tileset }
  const gridResult = readMapGrid(rom, layout)
  if (!gridResult.grid) {
    throw new MapTilesetChangeError(
      `This map's grid could not be read, so what re-tiling would cost cannot be measured: ` +
        `${gridResult.issues.map((issue) => issue.detail).join('; ')}`
    )
  }
  const analysis = analyseTilesetSwap(gridResult.grid, candidate)

  const borderResult = readMapBorder(rom, layout, profile)
  const borderAnalysis = borderResult.grid ? analyseTilesetSwap(borderResult.grid, candidate) : null

  const builder = new ChangeSetBuilder(
    rom,
    `Re-tile ${affectedMaps.length === 1 ? `map ${mapKeyToString(request.key)}` : `${affectedMaps.length} maps`}`
  )
  if (after.primary !== before.primary) {
    builder.patch(
      layoutOffset + LAYOUT_PRIMARY_TILESET,
      new BinaryWriter(4).pointer(after.primary).toBytes(),
      'Primary tileset'
    )
  }
  if (after.secondary !== before.secondary) {
    builder.patch(
      layoutOffset + LAYOUT_SECONDARY_TILESET,
      new BinaryWriter(4).pointer(after.secondary).toBytes(),
      'Secondary tileset'
    )
  }
  const changeSet = builder.build()

  // Read the record back through the ordinary decoder rather than trusting the
  // offsets this file just used. The grid pointer and the dimensions are
  // checked too: they share the record, and an arithmetic slip in the two
  // offsets above would show up as a map that changed size.
  const applied = applyChangeSet(rom, changeSet)
  const written = decodeMapLayout(applied, layoutOffset)
  if (written.primaryTileset !== after.primary || written.secondaryTileset !== after.secondary) {
    throw new MapTilesetChangeError('Round-trip verification failed: the tilesets did not take.')
  }
  if (
    written.width !== layout.width ||
    written.height !== layout.height ||
    written.map !== layout.map ||
    written.border !== layout.border
  ) {
    throw new MapTilesetChangeError(
      'Round-trip verification failed: something other than the tilesets changed.'
    )
  }

  return { changeSet, before, after, affectedMaps, analysis, borderAnalysis }
}
