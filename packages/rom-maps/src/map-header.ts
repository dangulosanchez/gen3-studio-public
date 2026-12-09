import {
  BinaryReader,
  BinaryWriter,
  type GbaPointer,
  type RomImage,
  type RomOffset
} from '@gen3/rom-core'

export const MAP_HEADER_SIZE = 0x1c

/**
 * Music values that are not song ids.
 *
 * `MUS_NONE` means the map has no music of its own and whatever is already
 * playing continues — 22 Emerald maps use it. `MUS_ROUTE118` is a sentinel the
 * engine replaces at runtime from the player's position, so no song has that id
 * either. Treating either as an id renders nothing, or worse, garbage.
 */
export const MUS_NONE = 0xffff
export const MUS_SPLIT_BY_POSITION = 0x7fff

/** Songs `MUS_SPLIT_BY_POSITION` resolves to, west then east. */
export const SPLIT_MUSIC_SONG_IDS = [360, 402] as const

/** Replaces a map's music while the player is surfing. */
export const MUS_SURF = 365
/** The theme every wild battle uses. */
export const MUS_VS_WILD = 474

export function isPlayableMapMusic(music: number): boolean {
  return music !== MUS_NONE && music !== MUS_SPLIT_BY_POSITION
}

/**
 * Bit positions inside the map header's flag byte.
 *
 * The decomp declares `showMapName` as a five-bit field so the struct matches,
 * but only its lowest bit carries meaning. Bits 4 to 7 are unused and are zero
 * in every vanilla Emerald header; they are preserved rather than assumed.
 */
const FLAG_ALLOW_CYCLING = 1 << 0
const FLAG_ALLOW_ESCAPING = 1 << 1
const FLAG_ALLOW_RUNNING = 1 << 2
const FLAG_SHOW_MAP_NAME = 1 << 3
const FLAG_UNUSED_MASK = 0xf0

export interface MapHeader {
  /** Stored address of this map's layout. Never null in vanilla Emerald. */
  readonly layout: GbaPointer
  readonly events: GbaPointer
  readonly scripts: GbaPointer
  readonly connections: GbaPointer

  /**
   * The map's default background music.
   *
   * Runtime code overrides this for surfing, diving, and story states, so it
   * describes the map's default rather than everything a player can hear.
   */
  readonly music: number

  /**
   * One-based index into `gMapLayouts`.
   *
   * The entry for a map is `gMapLayouts[layoutId - 1]`. Treating this as
   * zero-based silently loads a neighbouring map's layout instead of failing.
   */
  readonly layoutId: number

  readonly regionMapSectionId: number
  readonly cave: number
  readonly weather: number
  readonly mapType: number

  readonly allowCycling: boolean
  readonly allowEscaping: boolean
  readonly allowRunning: boolean
  readonly showMapName: boolean

  readonly battleType: number

  /** Bytes 0x18-0x19. Zero in every vanilla header, preserved regardless. */
  readonly filler: Uint8Array
  /** The whole flag byte, so unused bits survive a decode/encode round trip. */
  readonly flagsRaw: number
  readonly raw: Uint8Array
}

export function decodeMapHeader(rom: RomImage, offset: RomOffset): MapHeader {
  const raw = rom.readBytes(offset, MAP_HEADER_SIZE)
  const reader = new BinaryReader(rom, offset)

  const layout = reader.pointer()
  const events = reader.pointer()
  const scripts = reader.pointer()
  const connections = reader.pointer()
  const music = reader.u16()
  const layoutId = reader.u16()
  const regionMapSectionId = reader.u8()
  const cave = reader.u8()
  const weather = reader.u8()
  const mapType = reader.u8()
  const filler = reader.bytes(2)
  const flagsRaw = reader.u8()
  const battleType = reader.u8()

  return {
    layout,
    events,
    scripts,
    connections,
    music,
    layoutId,
    regionMapSectionId,
    cave,
    weather,
    mapType,
    allowCycling: (flagsRaw & FLAG_ALLOW_CYCLING) !== 0,
    allowEscaping: (flagsRaw & FLAG_ALLOW_ESCAPING) !== 0,
    allowRunning: (flagsRaw & FLAG_ALLOW_RUNNING) !== 0,
    showMapName: (flagsRaw & FLAG_SHOW_MAP_NAME) !== 0,
    battleType,
    filler,
    flagsRaw,
    raw
  }
}

export function encodeMapHeader(header: MapHeader): Uint8Array {
  // Named flags own bits 0-3; whatever the ROM held in bits 4-7 is carried
  // through untouched so an unknown bit cannot be zeroed by an unrelated edit.
  const flags =
    (header.flagsRaw & FLAG_UNUSED_MASK) |
    (header.allowCycling ? FLAG_ALLOW_CYCLING : 0) |
    (header.allowEscaping ? FLAG_ALLOW_ESCAPING : 0) |
    (header.allowRunning ? FLAG_ALLOW_RUNNING : 0) |
    (header.showMapName ? FLAG_SHOW_MAP_NAME : 0)

  return new BinaryWriter(MAP_HEADER_SIZE)
    .pointer(header.layout)
    .pointer(header.events)
    .pointer(header.scripts)
    .pointer(header.connections)
    .u16(header.music)
    .u16(header.layoutId)
    .u8(header.regionMapSectionId)
    .u8(header.cave)
    .u8(header.weather)
    .u8(header.mapType)
    .bytes(header.filler)
    .u8(flags)
    .u8(header.battleType)
    .toBytes()
}
