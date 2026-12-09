import type { FieldDefinition } from './record-write'

/**
 * Map header fields that can be written where they sit.
 *
 * The four pointers are absent: a layout, event list, script table, or
 * connection list address is a reference, and changing one belongs to the
 * reference graph rather than to a field edit.
 *
 * `mapLayoutId` is absent for a subtler reason. It indexes `gMapLayouts`, and
 * the header separately holds the resolved pointer; writing one without the
 * other leaves a header that disagrees with itself. Assigning a different
 * layout is a two-field operation, not a field edit.
 */
export const MAP_HEADER_FIELDS: readonly FieldDefinition[] = [
  {
    key: 'music',
    label: 'Default music',
    offset: 0x10,
    encoding: 'u16',
    minimum: 0,
    maximum: 0xffff,
    note: 'Runtime code overrides this while surfing, diving, and during story events.'
  },
  {
    key: 'regionMapSectionId',
    label: 'Region section',
    offset: 0x14,
    encoding: 'u8',
    minimum: 0,
    maximum: 0xff,
    note: 'Chooses the name the game shows the player. Many maps share one.'
  },
  {
    key: 'cave',
    // The struct field is `cave`, but the game only ever asks it one question:
    // does this map start dark, and can Flash light it? 7 vanilla maps say yes
    // — all of them in group 24 — and 511 say no.
    label: 'Requires Flash',
    offset: 0x15,
    encoding: 'u8',
    minimum: 0,
    maximum: 0xff,
    presentation: 'flag',
    note:
      'Starts the map dark. Its two readers disagree about anything other than 0 or 1: ' +
      'SetDefaultFlashLevel tests `if (!gMapHeader.cave)`, so any non-zero value darkens the ' +
      'map, while SetUpFieldMove_Flash tests `gMapHeader.cave == TRUE`, so only 1 lets the ' +
      'player use Flash. A 2 is therefore dark with no way to light it.'
  },
  { key: 'weather', label: 'Weather', offset: 0x16, encoding: 'u8', minimum: 0, maximum: 0xff },
  { key: 'mapType', label: 'Map type', offset: 0x17, encoding: 'u8', minimum: 0, maximum: 0xff },
  {
    key: 'allowCycling',
    label: 'Cycling',
    offset: 0x1a,
    encoding: 'bit',
    bit: 0,
    minimum: 0,
    maximum: 1
  },
  {
    key: 'allowEscaping',
    label: 'Escape Rope / Dig',
    offset: 0x1a,
    encoding: 'bit',
    bit: 1,
    minimum: 0,
    maximum: 1
  },
  {
    key: 'allowRunning',
    label: 'Running',
    offset: 0x1a,
    encoding: 'bit',
    bit: 2,
    minimum: 0,
    maximum: 1
  },
  {
    key: 'showMapName',
    label: 'Show map name',
    offset: 0x1a,
    encoding: 'bit',
    bit: 3,
    minimum: 0,
    maximum: 1
  },
  {
    key: 'battleType',
    label: 'Battle scene',
    offset: 0x1b,
    encoding: 'u8',
    minimum: 0,
    maximum: 0xff
  }
]

/**
 * Connection fields.
 *
 * The connection count and the array pointer are absent: changing either grows
 * or moves the list.
 */
export const MAP_CONNECTION_FIELDS: readonly FieldDefinition[] = [
  {
    key: 'direction',
    label: 'Direction',
    offset: 0,
    encoding: 'u8',
    minimum: 0,
    maximum: 6,
    note: '1 south, 2 north, 3 west, 4 east, 5 dive, 6 emerge.'
  },
  {
    key: 'offset',
    label: 'Offset',
    offset: 4,
    // Signed, as the note always said and the reader always assumed: 18 of
    // vanilla's 148 connections are negative and one is -100. Declared `u32`
    // with a floor of zero, those read back as ~4.29 billion and no negative
    // offset could be typed or dragged — a neighbour could only ever be nudged
    // one way.
    encoding: 's32',
    minimum: -0x80000000,
    maximum: 0x7fffffff,
    note: 'Signed shift along the shared edge, in metatiles. Negative moves the neighbour up or left.'
  },
  {
    key: 'group',
    label: 'Destination group',
    offset: 8,
    encoding: 'u8',
    minimum: 0,
    maximum: 0xff
  },
  { key: 'number', label: 'Destination map', offset: 9, encoding: 'u8', minimum: 0, maximum: 0xff }
]

/** One wild encounter slot: a level range and a species. */
export const ENCOUNTER_SLOT_FIELDS: readonly FieldDefinition[] = [
  { key: 'minLevel', label: 'Min level', offset: 0, encoding: 'u8', minimum: 1, maximum: 100 },
  { key: 'maxLevel', label: 'Max level', offset: 1, encoding: 'u8', minimum: 1, maximum: 100 },
  { key: 'species', label: 'Species', offset: 2, encoding: 'u16', minimum: 0, maximum: 0xffff }
]

/** The encounter rate sits in the area's info record, not in a slot. */
export const ENCOUNTER_AREA_FIELDS: readonly FieldDefinition[] = [
  {
    key: 'encounterRate',
    label: 'Encounter rate',
    offset: 0,
    encoding: 'u8',
    minimum: 0,
    maximum: 0xff,
    note: 'How often a step triggers anything, separate from which slot is chosen.'
  }
]
