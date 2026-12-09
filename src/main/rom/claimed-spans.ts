import { measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import type { ClaimedSpan } from '@gen3/rom-alloc'
import {
  GBA_NULL_POINTER,
  GbaAddressSpace,
  type GbaPointer,
  type RomImage,
  type RomOffset
} from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import {
  bdpcmByteLength,
  isPlausibleWaveData,
  readSong,
  readSongBlocks,
  readToneData,
  readWaveData,
  SONG_ENTRY_SIZE,
  SONG_HEADER_SIZE,
  TONE_DATA_SIZE,
  TONE_TYPE_CGB_MASK,
  TONE_TYPE_KEY_SPLIT,
  TONE_TYPE_PERCUSSION,
  WAVE_DATA_HEADER_SIZE
} from '@gen3/rom-audio'
import {
  BG_EVENT_SIZE,
  BYTES_PER_TILE,
  COORD_EVENT_SIZE,
  decodeTileset,
  isConditionalScriptType,
  layoutForMap,
  MAP_CONNECTION_SIZE,
  MAP_CONNECTIONS_SIZE,
  MAP_EVENTS_SIZE,
  MAP_HEADER_SIZE,
  MAP_LAYOUT_SIZE,
  MAP_SCRIPT_CONDITION_SIZE,
  MAP_SCRIPT_ENTRY_SIZE,
  mapGridByteLength,
  mapKeyToString,
  METATILE_BYTES,
  OBJECT_EVENT_SIZE,
  OBJECT_GRAPHICS_INFO_SIZE,
  PALETTE_BYTES,
  readMapConnections,
  readMapEvents,
  readMapIndex,
  readMapLayoutTable,
  readMapScripts,
  readObjectGraphicsInventory,
  readRegionMapSections,
  readTilesetGraphics,
  SPRITE_PALETTE_BYTES,
  SPRITE_PALETTE_ENTRY_SIZE,
  TILESET_SIZE,
  WARP_EVENT_SIZE,
  type MapProfileDefinition,
  type RootTable
} from '@gen3/rom-maps'
import { decodeMovementProgram, resolveStdScripts, walkScriptGraph } from '@gen3/rom-scripts'
import {
  applyConfiguredTableExtents,
  resolveAnchoredOffsets,
  type TableProfileDefinition
} from '@gen3/rom-tables'
import { GEN3_TEXT_TERMINATOR } from '@gen3/rom-text'
import { collectMapScriptRoots } from './script-roots'
import {
  TITLE_SCREEN_ASSET_IDS,
  TITLE_SCREEN_PALETTE_IDS,
  TITLE_SCREEN_PROFILE_REGISTRY,
  TITLE_SCREEN_TILEMAP_IDS,
  type TitleScreenRoot
} from '@gen3/rom-title'

/**
 * Everything this repository can name, expressed as byte spans.
 *
 * `rom-alloc` deliberately cannot find claims for itself: it depends on
 * `rom-core` alone, so it has no way to know what a tileset or a species table
 * is. This module is the other half of that bargain — it knows about every
 * capability package and turns their decoded structures into the claim list the
 * survey's second signal tests against. It lives in main for the same reason
 * the script corpus does: composing `rom-maps`, `rom-tables`, and `rom-scripts`
 * is exactly what those sibling packages must not do to each other.
 *
 * **It is not complete, and it never claims to be.** `unclaimed` carries the
 * holes that are known; the ones that are not known are what §4.3's other two
 * signals exist to catch. The measured demonstration is in the spec's §2.5: 30
 * runs of `0xFF` inside tile graphics that this collector did not cover in its
 * first version, and every one of them offered as free space.
 *
 * Nothing here writes. Every function takes a `RomImage`, which cannot be
 * written through, and returns spans.
 */
export interface ClaimSourceSummary {
  readonly source: string
  readonly spans: number
  readonly bytes: number
}

export interface ClaimCollection {
  readonly claims: readonly ClaimedSpan[]
  /** Per-source totals, largest first, for reporting what the list covers. */
  readonly bySource: readonly ClaimSourceSummary[]
  /** Structures a reader could not resolve. Each one is a span not claimed. */
  readonly issues: readonly string[]
  /**
   * Structures known to exist and knowingly not claimed.
   *
   * Written by hand, because an honest list of holes is worth more than a
   * claim of completeness, and a hole nobody wrote down is indistinguishable
   * from a hole nobody found.
   */
  readonly unclaimed: readonly string[]
}

export interface ClaimOptions {
  readonly mapProfile: MapProfileDefinition
  readonly tableProfile: TableProfileDefinition
}

/** Longest text block worth trusting a terminator search for. */
const MAX_TEXT_BYTES = 4096
/** Longest mart list worth trusting a terminator search for. */
const MAX_MART_ENTRIES = 64
/** `SpriteFrameImage` is a pointer followed by its byte length. */
const SPRITE_FRAME_IMAGE_SIZE = 8

/**
 * Accumulates claims, dropping anything that does not fit the open image.
 *
 * A structure whose pointer does not resolve is a claim that cannot be made,
 * not a reason to abandon the rest — the same report-rather-than-throw rule the
 * readers follow. Every drop that means something is recorded in `issues`.
 */
class ClaimBuilder {
  readonly claims: ClaimedSpan[] = []
  readonly issues: string[] = []
  readonly #space: GbaAddressSpace
  readonly #counts = new Map<string, { spans: number; bytes: number }>()
  readonly #seen = new Set<string>()

  constructor(private readonly rom: RomImage) {
    this.#space = new GbaAddressSpace(rom.size)
  }

  /** Claims a span given by ROM offset. */
  at(start: RomOffset | null, length: number, owner: string, source: string): boolean {
    if (start === null || length <= 0) return false
    if (start < 0 || start + length > this.rom.size) return false

    // Sharing is the norm here — 137 map events point at one script block, and
    // 406 maps at one layout — so the same span arrives many times. A duplicate
    // claim protects nothing extra and would make the totals read as coverage
    // when they are really traffic.
    const key = `${start}:${length}`
    if (this.#seen.has(key)) return true
    this.#seen.add(key)

    this.claims.push({ span: { start, length }, owner })
    const tally = this.#counts.get(source) ?? { spans: 0, bytes: 0 }
    tally.spans += 1
    tally.bytes += length
    this.#counts.set(source, tally)
    return true
  }

  /** Claims a span given by stored GBA pointer. A null pointer is not a claim. */
  via(pointer: GbaPointer, length: number, owner: string, source: string): boolean {
    if (pointer === GBA_NULL_POINTER) return false
    return this.at(this.#space.tryToOffset(pointer), length, owner, source)
  }

  offsetOf(pointer: GbaPointer): RomOffset | null {
    if (pointer === GBA_NULL_POINTER) return null
    return this.#space.tryToOffset(pointer)
  }

  /** An LZ77 stream's true stored length, or null when it does not read as one. */
  lz77Length(offset: RomOffset): number | null {
    return measureGbaLz77(this.rom, offset)
  }

  note(detail: string): void {
    this.issues.push(detail)
  }

  summary(): ClaimSourceSummary[] {
    return [...this.#counts]
      .map(([source, tally]) => ({ source, ...tally }))
      .sort((left, right) => right.bytes - left.bytes)
  }
}

/**
 * Where a root table currently lives, following a relocation.
 *
 * Never the profile's baseline address. A hack that moved a table rewrote its
 * literal-pool sites, so the baseline points at whatever now occupies the old
 * address — which on an expanded ROM is frequently free space, meaning a
 * baseline-derived claim protects the wrong bytes twice over.
 */
function resolveRootOffset(rom: RomImage, root: RootTable): RomOffset | null {
  const { resolved } = resolveTableAnchor(rom, root)
  return resolved?.offset ?? null
}

export function collectClaimedSpans(rom: RomImage, options: ClaimOptions): ClaimCollection {
  const builder = new ClaimBuilder(rom)
  const { mapProfile } = options

  // The same two rewrites `resolveTableDefinition` applies before any editor
  // reads a table: follow anchors to where this ROM keeps each table, then
  // apply the measured extent overrides. Entity counts drawn from the baseline
  // profile would be right on vanilla and wrong on an expansion hack — where a
  // vanilla-length claim offers the new species' rows and sprites as free
  // space. Every claim function below receives the resolved profile.
  const tableProfile = applyConfiguredTableExtents(
    rom,
    options.tableProfile.anchors
      ? resolveAnchoredOffsets(rom, options.tableProfile, options.tableProfile.anchors).value
      : options.tableProfile
  ).value

  claimRootTables(rom, builder, mapProfile)
  claimMapStructures(rom, builder, mapProfile)
  claimTilesets(rom, builder, mapProfile)
  claimObjectGraphics(rom, builder, mapProfile)
  claimRegionMap(rom, builder, mapProfile)
  claimTitleScreen(rom, builder, mapProfile)
  claimEntityTables(rom, builder, tableProfile)
  claimSongs(rom, builder, tableProfile)
  claimTrainerParties(rom, builder, tableProfile)
  claimScriptGraph(rom, builder, mapProfile)

  return {
    claims: builder.claims,
    bySource: builder.summary(),
    issues: builder.issues,
    unclaimed: KNOWN_HOLES
  }
}

/**
 * What this collector knows it does not cover.
 *
 * Kept beside the code that would have to change to shorten it. Anything here
 * can still be offered as free space, so each line is a live risk rather than a
 * tidiness note.
 */
const KNOWN_HOLES: readonly string[] = [
  'Code. Every instruction in the ROM, and the literal pools between functions.',
  'Tileset animation frames. The callback is code; the frames it copies are data nothing here decodes.',
  'Overworld sprite frames past the first for unrecognised rigs. All nine frames of the proven standard-human rig are claimed; other SpriteFrameImage array lengths are not guessed.',
  'OAM data, subsprite tables, animation and affine-animation scripts named by an ObjectEventGraphicsInfo.',
  'Battle, menu, and interface graphics other than the Emerald title screen. Nothing in the repository decodes them, so nothing here can name them.',
  'Cry audio. `cryDetails` describes its tables, but the sample graph is not yet part of this inventory.',
  'Learnsets and evolution tables reached by pointer from a claimed row rather than declared as a source span.',
  'Item, move, and ability description strings reached by pointer from a claimed row.',
  'Scripts reachable only from `gStdScripts`, from code, or through a computed branch (Q9).',
  'The 4,729 unresolved `callstd` edges the script walk reports in vanilla.'
]

/**
 * Claims the complete graph reached by every live song-table entry.
 *
 * Audio is unusually dangerous to a fill-byte allocator: silence and sample
 * tails can contain long runs of 0xFF, while track blocks and nested
 * voicegroups are reached entirely by pointers. Claiming only the song table
 * would therefore protect the index and hand out the music. This walk covers
 * headers, every track/pattern block, voicegroup entries, key-split tables,
 * nested banks, and the stored payload of every plausible DirectSound sample.
 */
function claimSongs(rom: RomImage, builder: ClaimBuilder, profile: TableProfileDefinition): void {
  // `collectClaimedSpans` hands over the anchor- and extent-resolved profile,
  // so these offsets are already where this ROM keeps its tables.
  const details = profile.songDetails
  if (!details) return

  builder.at(details.tableOffset, details.slotCount * SONG_ENTRY_SIZE, 'song table', 'song audio')

  const voicegroups = new Set<number>()
  for (let songId = 0; songId < details.slotCount; songId += 1) {
    let song: ReturnType<typeof readSong>
    try {
      song = readSong(rom, details.tableOffset, songId)
    } catch (cause) {
      builder.note(
        `song ${songId} could not be read while claiming audio: ${cause instanceof Error ? cause.message : String(cause)}`
      )
      continue
    }
    if (!song.header || song.headerOffset === null) continue

    builder.at(
      song.headerOffset,
      SONG_HEADER_SIZE + song.header.trackCount * 4,
      `song ${songId} header`,
      'song audio'
    )
    voicegroups.add(builder.offsetOf(song.header.voicegroup) ?? -1)

    try {
      for (const block of readSongBlocks(rom, song.headerOffset).values()) {
        builder.at(block.offset, block.length, `song ${songId} score block`, 'song audio')
      }
    } catch (cause) {
      builder.note(
        `song ${songId} blocks could not be claimed: ${cause instanceof Error ? cause.message : String(cause)}`
      )
    }
  }

  voicegroups.delete(-1)
  const visited = new Set<number>()
  for (const offset of voicegroups) claimVoicegroup(rom, builder, offset, visited, 0)
}

/** A bank is byte-indexed, and MP2K voice commands can address all 128 slots. */
const VOICEGROUP_ENTRIES = 128
const VOICEGROUP_BYTES = VOICEGROUP_ENTRIES * TONE_DATA_SIZE
const MAXIMUM_VOICEGROUP_DEPTH = 3
/** CGB wave RAM holds 32 four-bit samples in sixteen bytes. */
const CGB_WAVE_BYTES = 16

function claimVoicegroup(
  rom: RomImage,
  builder: ClaimBuilder,
  offset: number,
  visited: Set<number>,
  depth: number
): void {
  if (visited.has(offset) || depth >= MAXIMUM_VOICEGROUP_DEPTH) return
  if (offset < 0 || offset + TONE_DATA_SIZE > rom.size) return
  visited.add(offset)

  const length = Math.min(VOICEGROUP_BYTES, rom.size - offset)
  builder.at(offset, length, `voicegroup 0x${offset.toString(16)}`, 'song instruments')

  for (let voice = 0; voice < VOICEGROUP_ENTRIES; voice += 1) {
    const entry = offset + voice * TONE_DATA_SIZE
    if (entry + TONE_DATA_SIZE > rom.size) break
    const tone = readToneData(rom, entry)
    const nested = tone.type & (TONE_TYPE_KEY_SPLIT | TONE_TYPE_PERCUSSION)

    if (nested !== 0) {
      const nestedOffset = builder.offsetOf(tone.wave)
      if ((tone.type & TONE_TYPE_KEY_SPLIT) !== 0) {
        // A split voice stores the 128-key selection table in its envelope
        // field, where a normal DirectSound voice stores ADSR bytes.
        builder.via(
          rom.readU32LE(entry + 8),
          VOICEGROUP_ENTRIES,
          `voicegroup 0x${offset.toString(16)} key-split map`,
          'song instruments'
        )
      }
      if (nestedOffset !== null) claimVoicegroup(rom, builder, nestedOffset, visited, depth + 1)
      continue
    }

    const cgb = tone.type & TONE_TYPE_CGB_MASK
    if (cgb === 3) {
      builder.via(
        tone.wave,
        CGB_WAVE_BYTES,
        `voicegroup 0x${offset.toString(16)} wave voice ${voice}`,
        'song samples'
      )
      continue
    }
    if (cgb !== 0) continue

    const sampleOffset = builder.offsetOf(tone.wave)
    if (sampleOffset === null || sampleOffset + WAVE_DATA_HEADER_SIZE > rom.size) continue
    const wave = readWaveData(rom, sampleOffset)
    if (!isPlausibleWaveData(wave, rom.size)) continue
    const payload = wave.compressed ? bdpcmByteLength(wave.sampleCount) : wave.sampleCount
    builder.at(
      sampleOffset,
      WAVE_DATA_HEADER_SIZE + payload,
      `voicegroup 0x${offset.toString(16)} sample for voice ${voice}`,
      'song samples'
    )
  }
}

/**
 * Claims the live title payloads, including streams moved by an earlier edit.
 *
 * Roots are claimed independently. If one hacked asset is malformed, the
 * other eleven must stay protected instead of disappearing from the inventory
 * merely because the complete title model could not be assembled.
 */
function claimTitleScreen(
  rom: RomImage,
  builder: ClaimBuilder,
  profile: MapProfileDefinition
): void {
  const titleProfile = TITLE_SCREEN_PROFILE_REGISTRY.get(profile.identity.id)
  if (!titleProfile) return

  for (const id of TITLE_SCREEN_ASSET_IDS) {
    const asset = titleProfile.assets[id]
    claimTitleRoot(rom, builder, asset.root, `${asset.label} title graphics`)
  }
  for (const id of TITLE_SCREEN_TILEMAP_IDS) {
    const tilemap = titleProfile.tilemaps[id]
    claimTitleRoot(rom, builder, tilemap.root, `${tilemap.label} title tilemap`)
  }
  for (const id of TITLE_SCREEN_PALETTE_IDS) {
    const palette = titleProfile.palettes[id]
    claimTitleRoot(rom, builder, palette.root, `${palette.label} title palette`)
  }
}

function claimTitleRoot(
  rom: RomImage,
  builder: ClaimBuilder,
  root: TitleScreenRoot,
  owner: string
): void {
  const resolution = resolveTableAnchor(rom, root)
  for (const issue of resolution.issues) builder.note(`${issue.symbol}: ${issue.detail}`)
  for (const warning of resolution.warnings) builder.note(`${warning.symbol}: ${warning.detail}`)
  if (!resolution.resolved) return

  let length = root.decodedLength
  if (root.compression === 'lz77') {
    const measured = builder.lz77Length(resolution.resolved.offset)
    if (measured === null) {
      builder.note(
        `${root.symbol} at 0x${resolution.resolved.offset.toString(16)} is not a complete GBA LZ77 stream`
      )
      return
    }
    // The bytes after a shortened stream may already belong to unrelated hack
    // data. A baseline address never turns the retail length into live capacity.
    length = measured
  }

  if (!builder.at(resolution.resolved.offset, length, owner, 'title screen')) {
    builder.note(
      `${root.symbol} span at 0x${resolution.resolved.offset.toString(16)} does not fit this ROM`
    )
  }
}

function claimRootTables(
  rom: RomImage,
  builder: ClaimBuilder,
  profile: MapProfileDefinition
): void {
  for (const root of Object.values(profile.roots)) {
    const offset = resolveRootOffset(rom, root)
    if (offset === null) {
      builder.note(`${root.symbol} could not be located in this ROM`)
      continue
    }
    builder.at(offset, root.byteLength, `${root.symbol} root table`, 'map root tables')
  }
}

function claimMapStructures(
  rom: RomImage,
  builder: ClaimBuilder,
  profile: MapProfileDefinition
): void {
  const index = readMapIndex(rom, profile)

  for (const map of index.maps) {
    const name = mapKeyToString(map.key)
    builder.at(map.headerOffset, MAP_HEADER_SIZE, `map ${name} header`, 'map headers')

    builder.via(map.header.events, MAP_EVENTS_SIZE, `map ${name} MapEvents header`, 'map events')
    const events = readMapEvents(rom, map.header)
    const arrays: [readonly { recordOffset: RomOffset }[], number, string][] = [
      [events.objects, OBJECT_EVENT_SIZE, 'object events'],
      [events.warps, WARP_EVENT_SIZE, 'warps'],
      [events.coordEvents, COORD_EVENT_SIZE, 'coord events'],
      [events.bgEvents, BG_EVENT_SIZE, 'background events']
    ]
    for (const [records, stride, label] of arrays) {
      const first = records[0]
      if (first) {
        builder.at(
          first.recordOffset,
          records.length * stride,
          `map ${name} ${label}`,
          'map events'
        )
      }
    }

    const scripts = readMapScripts(rom, map.header)
    // Five bytes an entry plus the one-byte terminator: the table whose stride
    // puts 641 of its 709 pointers on an unaligned offset (§2.4).
    builder.via(
      map.header.scripts,
      scripts.entries.length * MAP_SCRIPT_ENTRY_SIZE + 1,
      `map ${name} script table`,
      'map scripts'
    )
    for (const entry of scripts.entries) {
      if (!isConditionalScriptType(entry.type) || entry.conditions.length === 0) continue
      builder.via(
        entry.script ?? GBA_NULL_POINTER,
        entry.conditions.length * MAP_SCRIPT_CONDITION_SIZE + 2,
        `map ${name} ${entry.typeLabel} conditions`,
        'map scripts'
      )
    }

    // Two claims, not one. A connection list is a header that *points at* its
    // records, and in vanilla the records sit immediately **before** the
    // header — map 0.0's are at 0x4866d4 with its header at 0x4866ec. Claiming
    // one contiguous span forward from the header therefore left every set of
    // records unclaimed, which the allocator would read as free space, while
    // over-claiming the bytes that follow.
    const connections = readMapConnections(rom, map.header)
    builder.via(
      map.header.connections,
      MAP_CONNECTIONS_SIZE,
      `map ${name} connection list`,
      'map connections'
    )
    if (connections.connections.length > 0) {
      builder.at(
        connections.connections[0].recordOffset,
        connections.connections.length * MAP_CONNECTION_SIZE,
        `map ${name} connection records`,
        'map connections'
      )
    }
  }

  const layouts = readMapLayoutTable(rom, profile)
  const borderBytes = profile.border.width * profile.border.height * 2
  for (const [ordinal, layout] of layouts.layouts.entries()) {
    if (!layout) continue
    const label = `layout ${ordinal + 1}`
    builder.via(layout.map, mapGridByteLength(layout), `${label} grid`, 'map grids')
    builder.via(layout.border, borderBytes, `${label} border block`, 'map borders')
  }
  for (const map of index.maps) {
    if (!layoutForMap(layouts, map.header)) continue
    builder.via(
      map.header.layout,
      MAP_LAYOUT_SIZE,
      `layout record for map ${mapKeyToString(map.key)}`,
      'layout records'
    )
  }
}

/**
 * Every tileset any layout reaches, with its five spans.
 *
 * Enumerated from the layouts rather than through `analyseTilesetUsage`: that
 * function answers which *slots* of one named tileset are in use, walking all
 * 518 maps to do it, so asking it about all 65 tilesets would cost 65 map walks
 * and still not report an extent. `readTilesetGraphics` already derives the one
 * number that decides the metatile and attribute lengths — how many metatiles a
 * tileset holds, taken from the gap to its attribute table — so the extents come
 * from the same reader the map renderer uses.
 */
function claimTilesets(rom: RomImage, builder: ClaimBuilder, profile: MapProfileDefinition): void {
  const layouts = readMapLayoutTable(rom, profile)
  const pointers = new Set<GbaPointer>()

  for (const layout of layouts.layouts) {
    if (!layout) continue
    for (const pointer of [layout.primaryTileset, layout.secondaryTileset]) {
      if (pointer !== GBA_NULL_POINTER) pointers.add(pointer)
    }
  }

  for (const pointer of pointers) {
    const headerOffset = builder.offsetOf(pointer)
    if (headerOffset === null) {
      builder.note(`Tileset pointer 0x${pointer.toString(16)} does not address this ROM`)
      continue
    }

    const label = `tileset 0x${headerOffset.toString(16)}`
    builder.at(headerOffset, TILESET_SIZE, `${label} header`, 'tileset headers')

    const graphics = readTilesetGraphics(rom, pointer, profile)
    const tileset = graphics?.tileset ?? decodeTileset(rom, headerOffset)

    const tilesOffset = builder.offsetOf(tileset.tiles)
    if (tilesOffset === null) {
      builder.note(`${label} tile graphics pointer does not address this ROM`)
    } else if (tileset.isCompressed) {
      // The header stores the *decompressed* size, so the stored span can only
      // be had by walking the stream. Claiming a guess here would either strand
      // bytes or hand out live pixels.
      const stored = builder.lz77Length(tilesOffset)
      if (stored === null) {
        builder.note(`${label} is marked compressed but does not read as LZ77`)
      } else {
        builder.at(tilesOffset, stored, `${label} tiles (LZ77 stream)`, 'tileset tiles')
      }
    } else {
      // An uncompressed blob is DMA'd whole into VRAM, so its extent is the
      // half of the tile space this tileset owns rather than anything stored.
      const capacity = tileset.isSecondary
        ? profile.tileset.tilesTotal - profile.tileset.tilesInPrimary
        : profile.tileset.tilesInPrimary
      builder.at(
        tilesOffset,
        capacity * BYTES_PER_TILE,
        `${label} tiles (uncompressed)`,
        'tileset tiles'
      )
    }

    builder.via(tileset.palettes, PALETTE_BYTES, `${label} palettes`, 'tileset palettes')

    const metatileCount = graphics?.metatileCount ?? 0
    if (metatileCount <= 0) {
      builder.note(`${label} metatile count could not be established`)
      continue
    }
    builder.via(
      tileset.metatiles,
      metatileCount * METATILE_BYTES,
      `${label} metatiles`,
      'tileset metatiles'
    )
    builder.via(
      tileset.metatileAttributes,
      metatileCount * profile.tileset.attributeBytes,
      `${label} metatile attributes`,
      'tileset attributes'
    )
  }
}

/**
 * Overworld sprite descriptors, every proven standard-human frame, the first
 * frame of other rigs, and every palette.
 *
 * The field offsets mirror `readObjectEventSprite`, which resolves the same
 * chain but returns pixels rather than extents. The ROM-backed suite
 * cross-checks the two against each other so this copy cannot drift silently.
 *
 * Palettes are claimed by walking the whole table rather than by resolving the
 * tags objects actually use: a tag nothing currently references still occupies
 * its 32 bytes, and an allocator that reclaimed them would corrupt the first
 * hack that pointed an object at it.
 */
function claimObjectGraphics(
  rom: RomImage,
  builder: ClaimBuilder,
  profile: MapProfileDefinition
): void {
  const graphicsRoot = profile.roots.objectEventGraphics
  const paletteRoot = profile.roots.objectEventPalettes
  const tableOffset = resolveRootOffset(rom, graphicsRoot)
  const paletteTableOffset = resolveRootOffset(rom, paletteRoot)
  const inventory = readObjectGraphicsInventory(rom, profile)
  const inventoryById = new Map(inventory.entries.map((entry) => [entry.graphicsId, entry]))

  if (tableOffset !== null) {
    const count = graphicsRoot.entryCount ?? Math.floor(graphicsRoot.byteLength / 4)
    for (let graphicsId = 0; graphicsId < count; graphicsId += 1) {
      const pointerOffset = tableOffset + graphicsId * 4
      if (pointerOffset + 4 > rom.size) break

      const infoOffset = builder.offsetOf(rom.readU32LE(pointerOffset))
      if (infoOffset === null || infoOffset + OBJECT_GRAPHICS_INFO_SIZE > rom.size) continue

      const label = `overworld graphics ${graphicsId}`
      builder.at(infoOffset, OBJECT_GRAPHICS_INFO_SIZE, `${label} descriptor`, 'overworld sprites')

      const width = rom.readS16LE(infoOffset + 8)
      const height = rom.readS16LE(infoOffset + 10)
      if (width <= 0 || height <= 0 || width % 8 !== 0 || height % 8 !== 0) continue

      const imagesOffset = builder.offsetOf(rom.readU32LE(infoOffset + 0x1c))
      if (imagesOffset === null || imagesOffset + SPRITE_FRAME_IMAGE_SIZE > rom.size) continue
      const decoded = inventoryById.get(graphicsId)
      if (decoded?.rig === 'standard-human-16x32') {
        builder.at(
          imagesOffset,
          decoded.frames.length * SPRITE_FRAME_IMAGE_SIZE,
          `${label} standard frame table`,
          'overworld sprites'
        )
        for (const frame of decoded.frames) {
          builder.at(
            frame.dataOffset,
            frame.size,
            `${label} frame ${frame.index} pixels`,
            'overworld sprites'
          )
        }
      } else {
        builder.at(
          imagesOffset,
          SPRITE_FRAME_IMAGE_SIZE,
          `${label} frame table, first entry`,
          'overworld sprites'
        )
        // Trust the SpriteFrameImage record's own extent. Some legal graphics
        // deliberately store a smaller first image than descriptor geometry.
        const frameBytes = rom.readU16LE(imagesOffset + 4)
        builder.via(
          rom.readU32LE(imagesOffset),
          frameBytes,
          `${label} frame 0 pixels`,
          'overworld sprites'
        )
      }
    }
  } else {
    builder.note(`${graphicsRoot.symbol} could not be located in this ROM`)
  }

  if (paletteTableOffset === null) {
    builder.note(`${paletteRoot.symbol} could not be located in this ROM`)
    return
  }

  const paletteCount =
    paletteRoot.entryCount ?? Math.floor(paletteRoot.byteLength / SPRITE_PALETTE_ENTRY_SIZE)
  for (let index = 0; index < paletteCount; index += 1) {
    const entry = paletteTableOffset + index * SPRITE_PALETTE_ENTRY_SIZE
    if (entry + SPRITE_PALETTE_ENTRY_SIZE > rom.size) break
    builder.via(
      rom.readU32LE(entry),
      SPRITE_PALETTE_BYTES,
      `overworld sprite palette, tag 0x${rom.readU16LE(entry + 4).toString(16)}`,
      'overworld sprites'
    )
  }
}

function claimRegionMap(rom: RomImage, builder: ClaimBuilder, profile: MapProfileDefinition): void {
  for (const root of [profile.roots.regionMapTiles, profile.roots.regionMapTilemap]) {
    const offset = resolveRootOffset(rom, root)
    if (offset === null) continue
    const stored = builder.lz77Length(offset)
    if (stored === null) {
      builder.note(`${root.symbol} does not read as an LZ77 stream`)
      continue
    }
    // Replaces the root-table claim, which used the reference build's span to
    // the next symbol; the stream's own length is the one the ROM agrees with.
    builder.at(offset, stored, `${root.symbol} (LZ77 stream)`, 'region map graphics')
  }

  const sections = readRegionMapSections(rom, profile)
  for (const section of sections.sections) {
    if (!section) continue
    builder.via(
      section.nameAddress,
      section.nameByteLength,
      `region section ${section.id} name`,
      'region section names'
    )
  }
  for (const issue of sections.issues) builder.note(`region map: ${issue.detail}`)
}

/**
 * Entity table rows, and the species graphics reached from them.
 *
 * Every offset goes through anchor resolution before it becomes a claim.
 * Source tables carry their own `referenceSites` and re-vote here; the detail
 * definitions — sprite tables, lookups, the Pokédex — arrive already resolved
 * through the profile's `anchors` map, the same path `RomTableReader` takes.
 * Claiming the baseline offsets instead would be correct on vanilla and wrong
 * on exactly the ROMs where being wrong costs something.
 */
function claimEntityTables(
  rom: RomImage,
  builder: ClaimBuilder,
  profile: TableProfileDefinition
): void {
  const claimedSources = new Set<string>()

  for (const table of Object.values(profile.tables)) {
    for (const source of table.sources) {
      // Views share sources with the table they project, so the same span
      // arrives several times; claiming it once keeps the totals honest.
      if (claimedSources.has(source.id + '@' + source.romOffset)) continue
      claimedSources.add(source.id + '@' + source.romOffset)

      const { resolved } = resolveTableAnchor(rom, {
        symbol: source.symbol,
        baselineAddress: (0x0800_0000 + source.romOffset) >>> 0,
        referenceSites: source.referenceSites ?? []
      })
      const offset = resolved?.offset ?? (source.referenceSites?.length ? null : source.romOffset)
      if (offset === null) {
        builder.note(`${source.symbol} could not be located in this ROM`)
        continue
      }
      builder.at(offset, source.byteLength, `${source.symbol} rows`, 'entity tables')
    }
  }

  const details = profile.speciesDetails
  if (!details) return

  builder.at(
    details.nationalDex.romOffset,
    details.nationalDex.entryCount * 2,
    'national dex numbers',
    'entity tables'
  )
  builder.at(
    details.pokedex.romOffset,
    details.pokedex.entryCount * details.pokedex.entryStride,
    'pokedex entries',
    'entity tables'
  )
  for (const [name, lookup] of Object.entries(details.lookups)) {
    builder.at(
      lookup.romOffset,
      lookup.entryCount * lookup.entryStride,
      `${name} name lookup`,
      'entity tables'
    )
  }

  const sprites = details.sprites
  const speciesCount = profile.tables['species']?.entityCount ?? 0
  const spriteTables: [number, string][] = [
    [sprites.frontTableOffset, 'front sprite'],
    [sprites.backTableOffset, 'back sprite'],
    [sprites.normalPaletteTableOffset, 'palette'],
    [sprites.shinyPaletteTableOffset, 'shiny palette']
  ]

  for (const [tableOffset, label] of spriteTables) {
    builder.at(
      tableOffset,
      speciesCount * sprites.tableStride,
      `species ${label} table`,
      'species graphics'
    )

    for (let speciesId = 0; speciesId < speciesCount; speciesId += 1) {
      const entry = tableOffset + speciesId * sprites.tableStride
      if (entry + 4 > rom.size) break

      const dataOffset = builder.offsetOf(rom.readU32LE(entry))
      if (dataOffset === null) continue
      const stored = builder.lz77Length(dataOffset)
      if (stored === null) continue
      builder.at(
        dataOffset,
        stored,
        `species ${speciesId} ${label} (LZ77 stream)`,
        'species graphics'
      )
    }
  }
}

/**
 * Claims the variable-stride party payload reached by every trainer row.
 *
 * The row selects an 8-byte or 16-byte member format through its low flag
 * bits. Party pointers are commonly shared, so ClaimBuilder's span dedupe is
 * important here: aliases are protected once without inflating coverage.
 */
function claimTrainerParties(
  rom: RomImage,
  builder: ClaimBuilder,
  profile: TableProfileDefinition
): void {
  const table = profile.tables['trainers']
  const details = profile.trainerDetails
  if (!table || !details) return
  const source = table.sources.find((entry) => entry.id === 'trainers')
  if (!source) {
    builder.note('gTrainers source is absent, so trainer parties could not be claimed')
    return
  }
  const { resolved } = resolveTableAnchor(rom, {
    symbol: source.symbol,
    baselineAddress: (0x0800_0000 + source.romOffset) >>> 0,
    referenceSites: source.referenceSites ?? []
  })
  const tableOffset = resolved?.offset ?? (source.referenceSites?.length ? null : source.romOffset)
  if (tableOffset === null) {
    builder.note('gTrainers could not be located, so trainer parties could not be claimed')
    return
  }
  const fieldOffset = (key: string): number | null => {
    const field = table.fields.find((entry) => entry.key === key)
    return field && 'offset' in field ? field.offset : null
  }
  const flagsOffset = fieldOffset('partyFlags')
  const sizeOffset = fieldOffset('partySize')
  const pointerOffset = fieldOffset('partyPointer')
  if (flagsOffset === null || sizeOffset === null || pointerOffset === null) {
    builder.note('gTrainers party fields are incomplete, so trainer parties could not be claimed')
    return
  }

  for (let trainerId = 0; trainerId < table.entityCount; trainerId += 1) {
    const row = tableOffset + trainerId * source.entryStride
    if (row + source.entryStride > rom.size) break
    const partySize = rom.readU8(row + sizeOffset)
    if (partySize === 0) continue
    if (partySize > 6) {
      builder.note(`trainer ${trainerId} declares an invalid party size of ${partySize}`)
      continue
    }
    const flags = rom.readU8(row + flagsOffset)
    const stride = flags & details.partyFlags.customMovesMask ? 16 : 8
    if (
      !builder.via(
        rom.readU32LE(row + pointerOffset),
        partySize * stride,
        `trainer ${trainerId} party`,
        'trainer parties'
      )
    ) {
      builder.note(`trainer ${trainerId} party pointer does not resolve in this ROM`)
    }
  }
}

/**
 * The 292 KB §2.4 decodes: script blocks, movement programs, text, mart lists.
 *
 * Blocks come back with an exact length from the walker. The other three are
 * terminated rather than sized, so their extent is searched for and capped; a
 * cap that fires understates a claim, which is why the caps sit far above any
 * real value.
 */
function claimScriptGraph(
  rom: RomImage,
  builder: ClaimBuilder,
  profile: MapProfileDefinition
): void {
  const graph = walkScriptGraph(rom, collectMapScriptRoots(rom, profile), {
    maxBlocks: 65536,
    stdScripts: resolveStdScripts(rom)
  })
  for (const block of graph.blocks.values()) {
    builder.at(block.offset, block.length, 'script block', 'script blocks')
  }

  for (const resource of graph.resources) {
    if (resource.offset === null) continue

    if (resource.domain === 'movement') {
      const program = decodeMovementProgram(rom, resource.offset)
      builder.at(resource.offset, program.length, 'movement program', 'movement programs')
      continue
    }

    if (resource.domain === 'text') {
      const length = terminatedLength(rom, resource.offset, MAX_TEXT_BYTES)
      builder.at(resource.offset, length, 'text block', 'text blocks')
      continue
    }

    if (resource.domain === 'mart') {
      // Two bytes an item id, terminated by a zero id.
      let length = 0
      while (length < MAX_MART_ENTRIES * 2 && resource.offset + length + 1 < rom.size) {
        const item = rom.readU16LE(resource.offset + length)
        length += 2
        if (item === 0) break
      }
      builder.at(resource.offset, length, 'mart list', 'mart lists')
    }
  }
}

function terminatedLength(rom: RomImage, offset: RomOffset, cap: number): number {
  for (let length = 0; length < cap; length += 1) {
    if (offset + length >= rom.size) return length
    if (rom.readU8(offset + length) === GEN3_TEXT_TERMINATOR) return length + 1
  }
  return cap
}
