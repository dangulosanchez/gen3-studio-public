import type { MapTileSense, TilesetSense } from '@gen3/contracts'
import type { RomImage } from '@gen3/rom-core'
import { readMetatileFromBytes } from '@gen3/expansion'
import {
  blockFingerprint,
  colourHistogram,
  composeMetatileRgba,
  layoutForMap,
  learnTileSense,
  metatileBehaviorName,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  readMetatile,
  readTilesetPair,
  tilesetFingerprint,
  type MapProfileDefinition,
  type SenseGrid,
  type TileSense
} from '@gen3/rom-maps'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * What every block of a map's two tilesets is — material, role, tag — for the
 * map editor's Understanding view. See `packages/rom-maps/src/tile-sense.ts`
 * for the method; this module only gathers the evidence each backend has.
 *
 * Every layout that loads a tileset is evidence about it, so the sweep is over
 * the whole document, not the open map. One pass over a retail ROM's outdoor
 * tileset is 238 layouts and well under a second.
 */

const GBA_ROM_BASE = 0x08000000

/**
 * Colours for a learned secondary's groups that a primary is unlikely to use.
 * Both halves are learned with the same palette, so without this a town's
 * "Group 1" came out the same blue as the outdoor tileset's Open ocean.
 */
const UNKNOWN_GREY = '#71717a'

const SECONDARY_COLOURS = [
  '#db2777',
  '#e879f9',
  '#22d3ee',
  '#fb923c',
  '#a78bfa',
  '#f472b6',
  '#4ade80',
  '#fde047',
  '#be123c',
  '#0891b2',
  '#d946ef',
  '#94a3b8',
  '#65a30d',
  '#f87171',
  '#818cf8',
  '#2dd4bf'
]

/** One colour per material across the whole map: the secondary gives way. */
export function separateColours(sense: MapTileSense): MapTileSense {
  const { primary, secondary } = sense
  if (!primary || !secondary || secondary.source !== 'learned') return sense
  const taken = new Set(primary.materials.map((m) => m.color.toLowerCase()))
  const spare = SECONDARY_COLOURS.filter((c) => !taken.has(c))
  // The grey catch-alls ("Too rare to group") keep their grey: it means unknown
  // on both halves, and that is one meaning.
  let next = 0
  const materials = secondary.materials.map((m) =>
    m.color === UNKNOWN_GREY ? m : { ...m, color: spare[next++ % spare.length] }
  )
  return { primary, secondary: { ...secondary, materials } }
}

function toSense(key: string, sense: TileSense): TilesetSense {
  return {
    key,
    source: sense.source,
    inherited: sense.inherited,
    materials: [...sense.materials],
    tiles: sense.tiles.map((t) => ({
      ...t,
      walk: Math.round(t.walk * 1000) / 1000,
      neighbours: t.neighbours.map((side) => side.map(([m, c]): [number, number] => [m, c]))
    })),
    mapsRead: sense.mapsRead,
    cellsRead: sense.cellsRead,
    pairs: {
      right: sense.pairs.right.map(([a, b, c]): [number, number, number] => [a, b, c]),
      down: sense.pairs.down.map(([a, b, c]): [number, number, number] => [a, b, c]),
      downRight: sense.pairs.downRight.map(([a, b, c]): [number, number, number] => [a, b, c]),
      downLeft: sense.pairs.downLeft.map(([a, b, c]): [number, number, number] => [a, b, c])
    },
    contexts: sense.contexts.map(([a, b, c]): [number, number, number] => [a, b, c])
  }
}

export function readMapTileSense(
  rom: RomImage,
  profile: MapProfileDefinition,
  group: number,
  number: number
): MapTileSense {
  const descriptor = readMapIndex(rom, profile).get({ group, number })
  if (!descriptor) throw new Error(`Map ${group}.${number} is not in this ROM`)
  const table = readMapLayoutTable(rom, profile)
  const layout = layoutForMap(table, descriptor.header)
  if (!layout) throw new Error('This map has no resolvable layout')
  const pair = readTilesetPair(rom, layout, profile)
  const split = profile.tileset.metatilesInPrimary
  const layouts = table.layouts.filter((l) => l !== null)

  const side = (which: 'primary' | 'secondary'): TilesetSense | null => {
    const graphics = which === 'primary' ? pair.primary : pair.secondary
    if (!graphics) return null
    const pointer = which === 'primary' ? layout.primaryTileset : layout.secondaryTileset
    const grids: SenseGrid[] = []
    for (const l of layouts) {
      if ((which === 'primary' ? l.primaryTileset : l.secondaryTileset) !== pointer) continue
      const grid = readMapGrid(rom, l).grid
      if (grid) grids.push({ width: grid.width, height: grid.height, cells: grid.cells })
    }
    // A primary's ids stop at the engine's split however many blocks its file
    // holds; past it, a map's ids belong to the secondary.
    const count =
      which === 'primary' ? Math.min(graphics.metatileCount, split) : graphics.metatileCount
    const first = which === 'primary' ? 0 : split
    const bytes = (at: number, length: number): Uint8Array =>
      rom.readBytes(at - GBA_ROM_BASE, length)
    const sense = learnTileSense({
      grids,
      first,
      count,
      fingerprint: tilesetFingerprint(
        bytes(graphics.tileset.metatiles, count * 16),
        bytes(graphics.tileset.metatileAttributes, count * 2)
      ),
      behaviorName: (id) => {
        const metatile = readMetatile(rom, graphics, id - first)
        return metatile ? metatileBehaviorName(metatile.attributes.behavior) : ''
      },
      blockFingerprint: (id) => {
        const local = id - first
        return blockFingerprint(
          bytes(graphics.tileset.metatiles + local * 16, 8),
          bytes(graphics.tileset.metatileAttributes + local * 2, 1)[0]
        )
      },
      colours: (id) => {
        const metatile = readMetatile(rom, graphics, id - first)
        return metatile
          ? colourHistogram(composeMetatileRgba(metatile, pair, profile.tileset))
          : null
      }
    })
    return toSense(`0x${pointer.toString(16)}`, sense)
  }

  return separateColours({ primary: side('primary'), secondary: side('secondary') })
}

export function readMapTileSenseForExpansion(
  project: ExpansionDocumentSession,
  group: number,
  number: number
): MapTileSense {
  const name = project.groups.groups[group]?.[number]
  if (!name) throw new Error(`Map ${group}.${number} is not in this project`)
  const layout = project.layouts.byId.get(project.map(name).layout)
  if (!layout) throw new Error('This map has no resolvable layout')

  // The project names its own behaviours; read them from its header rather than
  // trusting vanilla's numbering.
  const behaviors = new Map<number, string>()
  for (const [symbol, value] of project.symbols.values)
    if (symbol.startsWith('MB_') && !behaviors.has(value)) behaviors.set(value, symbol)

  // Drawing a block needs both halves of the pair: a primary block can take a
  // palette from the secondary's slots and the other way round.
  const pixels = {
    primary: layout.primaryTileset ? project.tileset(layout.primaryTileset) : null,
    secondary: layout.secondaryTileset ? project.tileset(layout.secondaryTileset) : null
  }

  const side = (which: 'primary' | 'secondary'): TilesetSense | null => {
    const symbol = which === 'primary' ? layout.primaryTileset : layout.secondaryTileset
    if (!symbol) return null
    const data = project.tileset(symbol)
    if (!data) return null
    // FireRed's primaries hold 640 blocks, but the project's engine splits at
    // 512 (`NUM_METATILES_IN_PRIMARY`) for every map, so ids from 512 up are the
    // secondary's whatever the primary's file holds.
    const count = which === 'primary' ? Math.min(data.metatileCount, 512) : data.metatileCount
    const first = which === 'primary' ? 0 : 512
    const grids: SenseGrid[] = []
    for (const l of project.layouts.layouts) {
      if ((which === 'primary' ? l.primaryTileset : l.secondaryTileset) !== symbol) continue
      // One unreadable layout (a blockdata file whose size disagrees with its
      // declared dimensions) is missing evidence, not a reason to show nothing.
      try {
        const grid = project.layoutGrid(l)
        grids.push({ width: grid.width, height: grid.height, cells: grid.cells })
      } catch {
        continue
      }
    }
    const sense = learnTileSense({
      grids,
      first,
      count,
      fingerprint: tilesetFingerprint(
        data.metatiles.subarray(0, count * 16),
        data.attributes.subarray(0, count * 2)
      ),
      behaviorName: (id) => {
        const local = id - first
        if (local < 0 || local >= count) return ''
        const raw = data.attributes[local * 2] | (data.attributes[local * 2 + 1] << 8)
        return behaviors.get(raw & 0xff) ?? ''
      },
      blockFingerprint: (id) => {
        const local = id - first
        return blockFingerprint(
          data.metatiles.subarray(local * 16, local * 16 + 8),
          data.attributes[local * 2]
        )
      },
      colours: (id) => {
        const metatile = readMetatileFromBytes(data, id - first)
        return metatile
          ? colourHistogram(
              composeMetatileRgba(metatile, pixels, { tilesInPrimary: 512, palettesInPrimary: 6 })
            )
          : null
      }
    })
    return toSense(symbol, sense)
  }

  return separateColours({ primary: side('primary'), secondary: side('secondary') })
}
