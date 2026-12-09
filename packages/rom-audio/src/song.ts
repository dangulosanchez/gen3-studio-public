import { GbaAddressSpace, RomImage, type GbaPointer } from '@gen3/rom-core'

/** One `gSongTable` entry: a header pointer and the players that may own it. */
export const SONG_ENTRY_SIZE = 8

/** Bytes before the first track pointer in a `SongHeader`. */
export const SONG_HEADER_SIZE = 8

/** Tracks a single MP2K song may declare. The engine allocates far fewer. */
const MAXIMUM_TRACK_COUNT = 16

export interface SongEntry {
  readonly header: GbaPointer
  /** Which music player owns this song; 0 is the melodic player. */
  readonly musicPlayer: number
  /** Second player index, which mirrors the first in every vanilla entry. */
  readonly secondaryPlayer: number
}

export interface SongHeader {
  readonly trackCount: number
  readonly blockCount: number
  readonly priority: number
  readonly reverb: number
  /** The instrument bank this song's `voice` commands index. */
  readonly voicegroup: GbaPointer
  readonly tracks: readonly GbaPointer[]
}

export function readSongEntry(rom: RomImage, romOffset: number): SongEntry {
  return {
    header: rom.readU32LE(romOffset),
    musicPlayer: rom.readU16LE(romOffset + 4),
    secondaryPlayer: rom.readU16LE(romOffset + 6)
  }
}

export function readSongHeader(rom: RomImage, romOffset: number): SongHeader {
  const trackCount = rom.readU8(romOffset)
  const tracks: GbaPointer[] = []
  for (let track = 0; track < trackCount; track += 1) {
    tracks.push(rom.readU32LE(romOffset + SONG_HEADER_SIZE + track * 4))
  }

  return {
    trackCount,
    blockCount: rom.readU8(romOffset + 1),
    priority: rom.readU8(romOffset + 2),
    reverb: rom.readU8(romOffset + 3),
    voicegroup: rom.readU32LE(romOffset + 4),
    tracks
  }
}

/**
 * Whether a header describes a real song.
 *
 * A `SongHeader` is unusually self-describing — it states its own track count
 * and is followed by exactly that many pointers — so a candidate can be checked
 * structurally instead of guessed at. That is what makes locating the song
 * table by scanning reliable rather than a heuristic.
 */
export function isPlausibleSongHeader(rom: RomImage, romOffset: number): boolean {
  if (romOffset < 0 || romOffset + SONG_HEADER_SIZE > rom.size) return false

  const trackCount = rom.readU8(romOffset)
  if (trackCount < 1 || trackCount > MAXIMUM_TRACK_COUNT) return false
  if (romOffset + SONG_HEADER_SIZE + trackCount * 4 > rom.size) return false

  const addressSpace = new GbaAddressSpace(rom.size)
  if (addressSpace.tryToOffset(rom.readU32LE(romOffset + 4)) === null) return false

  for (let track = 0; track < trackCount; track += 1) {
    const pointer = rom.readU32LE(romOffset + SONG_HEADER_SIZE + track * 4)
    if (addressSpace.tryToOffset(pointer) === null) return false
  }
  return true
}

export interface SongSummary {
  readonly songId: number
  readonly headerOffset: number | null
  readonly header: SongHeader | null
  readonly entry: SongEntry
}

/**
 * Reads a song table entry and, when it leads somewhere real, its header.
 *
 * A table may legitimately contain null and dangling entries, so an unreadable
 * song is reported as one rather than throwing.
 */
export function readSong(rom: RomImage, tableOffset: number, songId: number): SongSummary {
  const entryOffset = tableOffset + songId * SONG_ENTRY_SIZE
  const entry = readSongEntry(rom, entryOffset)
  const headerOffset = new GbaAddressSpace(rom.size).tryToOffset(entry.header)

  if (headerOffset === null || !isPlausibleSongHeader(rom, headerOffset)) {
    return { songId, headerOffset: null, header: null, entry }
  }
  return { songId, headerOffset, header: readSongHeader(rom, headerOffset), entry }
}
