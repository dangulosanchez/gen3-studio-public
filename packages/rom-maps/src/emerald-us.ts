import { EMERALD_US_IDENTITY } from '@gen3/rom-profiles'
import type { Gen3MapRoots, MapGroupDefinition, MapProfileDefinition } from './map-profile'

const EMERALD_US_ROOTS: Gen3MapRoots = {
  mapGroups: {
    symbol: 'gMapGroups',
    baselineAddress: 0x08486578,
    referenceSites: [0x08_4aa4],
    byteLength: 136,
    entryStride: 4,
    entryCount: 34,
    description: 'Pointers to each map group array. 136 bytes / 4 == 34 groups.'
  },
  mapLayouts: {
    symbol: 'gMapLayouts',
    baselineAddress: 0x08481dd4,
    referenceSites: [0x08_49cc, 0x1a_a17c],
    byteLength: 1764,
    entryStride: 4,
    entryCount: 441,
    description: 'Pointers to MapLayout structures, indexed by MapHeader.mapLayoutId.'
  },
  wildEncounters: {
    symbol: 'gWildMonHeaders',
    baselineAddress: 0x08552d48,
    referenceSites: [
      0x0b_4d48, 0x0b_5438, 0x0b_54d8, 0x0b_5560, 0x0b_567c, 0x0b_56dc, 0x0b_5728, 0x0b_579c,
      0x0b_57dc, 0x0b_5864, 0x13_cc78, 0x13_ccb4, 0x19_6c50
    ],
    byteLength: 2500,
    entryStride: 20,
    entryCount: 125,
    description:
      'WildPokemonHeader array keyed by map group and number. 2500 / 20 == 125 entries, the last being the 0xFF sentinel.'
  },
  objectEventGraphics: {
    symbol: 'gObjectEventGraphicsInfoPointers',
    baselineAddress: 0x08505620,
    referenceSites: [0x08_e6d8],
    byteLength: 956,
    entryStride: 4,
    entryCount: 239,
    description:
      'Pointers to overworld sprite descriptors, indexed by ObjectEventTemplate.graphicsId.'
  },
  initialFacingByMovementType: {
    symbol: 'gInitialMovementTypeFacingDirections',
    baselineAddress: 0x085055cd,
    // Twelve literal-pool words hold this address, and all twelve agree in both
    // a retail image and the hack measured against it.
    referenceSites: [
      0x08_d774, 0x09_0f64, 0x09_1f90, 0x09_1ff8, 0x09_20a0, 0x09_2158, 0x09_2210, 0x09_22c8,
      0x09_2310, 0x09_23c8, 0x09_2490, 0x09_544c
    ],
    // 81 entries, one per movement type, ending two bytes before
    // gObjectEventGraphicsInfoPointers at 0x08505620 — the packing agrees with
    // the count in `include/constants/event_object_movement.h`.
    byteLength: 81,
    entryStride: 1,
    entryCount: 81,
    description:
      'Direction each movement type faces when the map loads, indexed by ObjectEventTemplate.movementType. DIR_SOUTH is 1, DIR_NORTH 2, DIR_WEST 3, DIR_EAST 4.'
  },
  movementTypeHasRange: {
    symbol: 'sMovementTypeHasRange',
    baselineAddress: 0x0850557c,
    // One reference: it is read in exactly one place, the spawn path that
    // promotes a zero range to one.
    referenceSites: [0x08_d778],
    byteLength: 81,
    entryStride: 1,
    entryCount: 81,
    description:
      'TRUE for movement types whose wandering is bounded by movementRangeX/Y. A zero range on one of these behaves as one tile.'
  },
  objectEventPalettes: {
    symbol: 'sObjectEventSpritePalettes',
    baselineAddress: 0x0850bbc8,
    referenceSites: [0x08_e8bc, 0x08_e950, 0x08_e9a8],
    byteLength: 0x120,
    entryStride: 8,
    entryCount: 36,
    description:
      'Overworld sprite palettes as { data pointer, tag } pairs. Objects name a palette by tag, not by index, so this is searched rather than subscripted.'
  },
  healLocations: {
    symbol: 'sHealLocations',
    baselineAddress: 0x0859f53c,
    // One literal pool holds the address, found by scanning for it. One is
    // enough to anchor a table that is never relocated — every operation here
    // writes in place — but it is recorded rather than trusting the baseline,
    // because a table located only by its original address is a guess.
    referenceSites: [0x12_2c80],
    byteLength: 22 * 8,
    // Measured, not taken from the struct. `struct HealLocation` is six bytes —
    // s8 group, s8 map, u16 x, u16 y — but the array steps eight, with two
    // trailing bytes that are zero in all 22 vanilla entries. Reading it at six
    // finds Petalburg where Slateport should be.
    entryStride: 8,
    // A compile-time constant in this build: GetHealLocation bounds-checks with
    // ARRAY_COUNT(sHealLocations) and GetHealLocationIndexByMap loops to it,
    // both of which compile to immediates. The table can be edited freely and
    // cannot be lengthened without patching code.
    entryCount: 22,
    description:
      'Where the player respawns after a whiteout and arrives when flying. Each entry names a map and a tile on it. Verified against the decompilation: entry 0 is Littleroot Brendan house 2F at 4,2 and entry 2 is Petalburg City at 20,17.'
  },
  regionMapEntries: {
    symbol: 'gRegionMapEntries',
    baselineAddress: 0x085a147c,
    referenceSites: [0x12_3b44, 0x12_3d54, 0x12_459c, 0x12_4654, 0x13_d814],
    byteLength: 1704,
    entryStride: 8,
    entryCount: 213,
    description:
      'Region map sections, indexed by MapHeader.regionMapSectionId. Each entry is x, y, width, height, then a pointer to the name the game shows the player. Names use the Gen III text encoding, not ASCII.'
  },
  regionMapTiles: {
    symbol: 'sRegionMapBg_GfxLZ',
    baselineAddress: 0x0859f77c,
    referenceSites: [0x12_2e14, 0x12_2e24],
    byteLength: 0xd64,
    entryStride: null,
    entryCount: null,
    description:
      'LZ77-compressed 8bpp tiles for the region map background. Decompresses to 14912 bytes: 233 tiles of 64 bytes, one byte per pixel.'
  },
  regionMapTilemap: {
    symbol: 'sRegionMapBg_TilemapLZ',
    baselineAddress: 0x085a04e0,
    referenceSites: [0x12_2e60, 0x12_2e70],
    byteLength: 0x34c,
    entryStride: null,
    entryCount: null,
    description:
      'LZ77-compressed affine tilemap for the region map background. Decompresses to 4096 bytes: 64 x 64 one-byte tile ids, no flip or palette bits.'
  },
  regionMapPalette: {
    symbol: 'sRegionMapBg_Pal',
    baselineAddress: 0x0859f73c,
    referenceSites: [0x12_2e90],
    byteLength: 0x40,
    entryStride: 2,
    entryCount: 32,
    description:
      'BGR555 palette for the region map background, loaded at BG palette bank 7, so pixel bytes are absolute indices from 112.'
  },
  regionMapSectionLayout: {
    symbol: 'sRegionMap_MapSectionLayout',
    baselineAddress: 0x085a096c,
    referenceSites: [0x12_38a8],
    byteLength: 420,
    entryStride: 1,
    entryCount: 420,
    description:
      'The 28 x 15 grid of MAPSEC ids the region map cursor reads, one byte per cell. Independent of the graphical tilemap; 0xD5 marks an empty cell.'
  }
}

/**
 * Map group arrays, in the order `gMapGroups` points at them.
 *
 * Nothing in the ROM records how many maps a group holds. The counts below come
 * from the distance between consecutive `gMapGroup_*` symbols, which is why the
 * profile has to carry them.
 */
const EMERALD_US_MAP_GROUPS: readonly MapGroupDefinition[] = [
  { index: 0, symbol: 'gMapGroup_TownsAndRoutes', mapCount: 57 },
  { index: 1, symbol: 'gMapGroup_IndoorLittleroot', mapCount: 5 },
  { index: 2, symbol: 'gMapGroup_IndoorOldale', mapCount: 5 },
  { index: 3, symbol: 'gMapGroup_IndoorDewford', mapCount: 6 },
  { index: 4, symbol: 'gMapGroup_IndoorLavaridge', mapCount: 7 },
  { index: 5, symbol: 'gMapGroup_IndoorFallarbor', mapCount: 8 },
  { index: 6, symbol: 'gMapGroup_IndoorVerdanturf', mapCount: 9 },
  { index: 7, symbol: 'gMapGroup_IndoorPacifidlog', mapCount: 7 },
  { index: 8, symbol: 'gMapGroup_IndoorPetalburg', mapCount: 7 },
  { index: 9, symbol: 'gMapGroup_IndoorSlateport', mapCount: 14 },
  { index: 10, symbol: 'gMapGroup_IndoorMauville', mapCount: 8 },
  { index: 11, symbol: 'gMapGroup_IndoorRustboro', mapCount: 17 },
  { index: 12, symbol: 'gMapGroup_IndoorFortree', mapCount: 10 },
  { index: 13, symbol: 'gMapGroup_IndoorLilycove', mapCount: 23 },
  { index: 14, symbol: 'gMapGroup_IndoorMossdeep', mapCount: 13 },
  { index: 15, symbol: 'gMapGroup_IndoorSootopolis', mapCount: 15 },
  { index: 16, symbol: 'gMapGroup_IndoorEverGrande', mapCount: 15 },
  { index: 17, symbol: 'gMapGroup_IndoorRoute104', mapCount: 2 },
  { index: 18, symbol: 'gMapGroup_IndoorRoute111', mapCount: 2 },
  { index: 19, symbol: 'gMapGroup_IndoorRoute112', mapCount: 2 },
  { index: 20, symbol: 'gMapGroup_IndoorRoute114', mapCount: 3 },
  { index: 21, symbol: 'gMapGroup_IndoorRoute116', mapCount: 1 },
  { index: 22, symbol: 'gMapGroup_IndoorRoute117', mapCount: 1 },
  { index: 23, symbol: 'gMapGroup_IndoorRoute121', mapCount: 1 },
  { index: 24, symbol: 'gMapGroup_Dungeons', mapCount: 108 },
  { index: 25, symbol: 'gMapGroup_IndoorDynamic', mapCount: 61 },
  { index: 26, symbol: 'gMapGroup_SpecialArea', mapCount: 89 },
  { index: 27, symbol: 'gMapGroup_IndoorRoute104Prototype', mapCount: 2 },
  { index: 28, symbol: 'gMapGroup_IndoorRoute109', mapCount: 1 },
  { index: 29, symbol: 'gMapGroup_IndoorRoute110', mapCount: 13 },
  { index: 30, symbol: 'gMapGroup_IndoorRoute113', mapCount: 1 },
  { index: 31, symbol: 'gMapGroup_IndoorRoute123', mapCount: 1 },
  { index: 32, symbol: 'gMapGroup_IndoorRoute119', mapCount: 3 },
  { index: 33, symbol: 'gMapGroup_IndoorRoute124', mapCount: 1 }
]

export const EMERALD_US_MAP_PROFILE: MapProfileDefinition = {
  identity: EMERALD_US_IDENTITY,
  // Littleroot's border and grid pointers sit 8 bytes apart: four 16-bit
  // metatiles, i.e. a 2x2 block.
  border: { width: 2, height: 2 },
  tileset: {
    tilesInPrimary: 512,
    tilesTotal: 1024,
    metatilesInPrimary: 512,
    metatilesTotal: 1024,
    // Primary supplies banks 0-5, secondary 6-12, indexed absolutely in both.
    palettesInPrimary: 6,
    palettesTotal: 13,
    attributeBytes: 2
  },
  regionMap: {
    tilemapWidth: 64,
    tilemapHeight: 64,
    tileCount: 233,
    // LoadPalette targets BG_PLTT_ID(7): bank 7 of 16 colours each.
    paletteBaseIndex: 112,
    layoutWidth: 28,
    layoutHeight: 15,
    // MAPCURSOR_X_MIN and MAPCURSOR_Y_MIN in region_map.c.
    cursorOffsetX: 1,
    cursorOffsetY: 2
  },
  encounters: {
    land: { weights: [20, 20, 10, 10, 10, 10, 5, 5, 4, 4, 1, 1] },
    water: { weights: [60, 30, 5, 4, 1] },
    rockSmash: { weights: [60, 30, 5, 4, 1] },
    fishing: {
      weights: [70, 30, 60, 20, 20, 40, 40, 15, 4, 1],
      groups: [
        'Old Rod',
        'Old Rod',
        'Good Rod',
        'Good Rod',
        'Good Rod',
        'Super Rod',
        'Super Rod',
        'Super Rod',
        'Super Rod',
        'Super Rod'
      ]
    }
  },
  roots: EMERALD_US_ROOTS,
  mapGroups: EMERALD_US_MAP_GROUPS
}
