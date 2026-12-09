import { GbaAddressSpace, type GbaPointer, type RomImage } from '@gen3/rom-core'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { mapKeyToString, readMapIndex, type MapKey } from './map-index'
import type { MapProfileDefinition } from './map-profile'
import { readTilesetGraphics, TILESET_SIZE } from './tileset'

/**
 * Every tileset this ROM's maps actually load.
 *
 * There is no tileset table in a Gen 3 ROM. A tileset exists because some
 * layout's record points at it, so the only honest way to enumerate them is to
 * walk the layouts and collect what they name. A hack that added tilesets is
 * therefore discovered for free, and one that orphaned a tileset correctly
 * stops listing it.
 *
 * **Nothing in the ROM names a tileset.** The decomp symbols are not present in
 * the image, so a picker cannot show `gTileset_Petalburg`. What it can show is
 * the honest handle a mapper already thinks in: *the one Petalburg City uses*.
 * That is why `usedBy` carries a real map, chosen deterministically as the
 * lowest key, rather than an arbitrary one that would reshuffle between reads.
 */
export interface TilesetCatalogEntry {
  readonly address: GbaPointer
  /**
   * Which slot the tileset declares itself for.
   *
   * The game does not check this. `isSecondary` decides where a metatile's
   * palettes and tiles are looked up, so putting a secondary tileset in the
   * primary slot renders the map with the wrong half of everything.
   */
  readonly isSecondary: boolean
  readonly isCompressed: boolean
  /** How many metatiles it supplies, measured from the ROM. */
  readonly metatileCount: number
  /** Distinct layouts naming it, which is the count that matters for a swap. */
  readonly layoutCount: number
  readonly mapCount: number
  /** The lowest-keyed map that loads it, as the human-readable handle. */
  readonly usedBy: MapKey | null
  readonly usedByLabel: string
  readonly issues: readonly string[]
}

export interface TilesetCatalog {
  readonly primary: readonly TilesetCatalogEntry[]
  readonly secondary: readonly TilesetCatalogEntry[]
  readonly issues: readonly string[]
}

interface Tally {
  readonly layouts: Set<number>
  readonly maps: MapKey[]
  /** Which slot the layouts that name it put it in, which may disagree. */
  inPrimarySlot: boolean
  inSecondarySlot: boolean
}

function compareKeys(left: MapKey, right: MapKey): number {
  return left.group - right.group || left.number - right.number
}

/**
 * Reads the tilesets every layout names, with what uses each one.
 *
 * One pass over the maps and one over the layouts; the graphics of each
 * distinct tileset are read once, not once per map, because Emerald runs 518
 * maps on three primary tilesets and re-reading would be 515 wasted decodes.
 */
export function listTilesets(rom: RomImage, profile: MapProfileDefinition): TilesetCatalog {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const table = readMapLayoutTable(rom, profile)
  const issues: string[] = []

  const tallies = new Map<number, Tally>()
  const note = (
    pointer: GbaPointer,
    layoutPointer: number,
    key: MapKey | null,
    slot: 'primary' | 'secondary'
  ): void => {
    if (pointer === 0) return
    let tally = tallies.get(pointer)
    if (!tally) {
      tally = { layouts: new Set(), maps: [], inPrimarySlot: false, inSecondarySlot: false }
      tallies.set(pointer, tally)
    }
    tally.layouts.add(layoutPointer)
    if (key) tally.maps.push(key)
    if (slot === 'primary') tally.inPrimarySlot = true
    else tally.inSecondarySlot = true
  }

  for (const descriptor of index.maps) {
    const layout = layoutForMap(table, descriptor.header)
    if (!layout) continue
    note(layout.primaryTileset, descriptor.header.layout, descriptor.key, 'primary')
    note(layout.secondaryTileset, descriptor.header.layout, descriptor.key, 'secondary')
  }

  // Layouts no map currently uses still hold tilesets, and a mapper reassigning
  // a map to one of them wants to see what it would load.
  for (const layout of table.layouts) {
    if (!layout) continue
    note(layout.primaryTileset, layout.map, null, 'primary')
    note(layout.secondaryTileset, layout.map, null, 'secondary')
  }

  const primary: TilesetCatalogEntry[] = []
  const secondary: TilesetCatalogEntry[] = []

  for (const [pointer, tally] of [...tallies.entries()].sort((a, b) => a[0] - b[0])) {
    const offset = space.tryToOffset(pointer)
    if (offset === null || offset + TILESET_SIZE > rom.size) {
      issues.push(
        `A layout names 0x${pointer.toString(16).toUpperCase()}, which is not in this ROM`
      )
      continue
    }

    const graphics = readTilesetGraphics(rom, pointer, profile)
    if (!graphics) {
      issues.push(`0x${pointer.toString(16).toUpperCase()} could not be read as a tileset`)
      continue
    }

    const maps = [...tally.maps].sort(compareKeys)
    const usedBy = maps[0] ?? null
    const entry: TilesetCatalogEntry = {
      address: pointer,
      isSecondary: graphics.tileset.isSecondary,
      isCompressed: graphics.tileset.isCompressed,
      metatileCount: graphics.metatileCount,
      layoutCount: tally.layouts.size,
      mapCount: maps.length,
      usedBy,
      usedByLabel: usedBy ? mapKeyToString(usedBy) : '',
      issues: graphics.issues.map((issue) => issue.detail)
    }

    // Listed by the slot it is *used* in rather than by the flag it declares.
    // A hack that puts a tileset in both slots is unusual but readable, and
    // hiding it from one list would make it unreachable there.
    if (tally.inPrimarySlot) primary.push(entry)
    if (tally.inSecondarySlot) secondary.push(entry)
  }

  return { primary, secondary, issues: [...issues, ...table.issues.map((i) => i.detail)] }
}
