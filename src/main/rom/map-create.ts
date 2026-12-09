import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  AllocationSession,
  isRefusal,
  RomPointerScan,
  surveyFreeSpace,
  type ClaimedSpan,
  type FreeSpaceReport
} from '@gen3/rom-alloc'
import {
  appendEventRecord,
  decodeMapCell,
  encodeMapCell,
  layoutForMap,
  MAP_HEADER_SIZE,
  MAP_LAYOUT_SIZE,
  mapKeyToString,
  measureGroupExtents,
  measureLayoutTableExtent,
  readMapEvents,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  type MapGrid,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'

/**
 * Adding a map to the game.
 *
 * The thing every other Gen 3 map editor can do and this one could not, and the
 * reason it could not was a measurement, not a write: **a map's number is its
 * index into its group's pointer array**, so growing a group means knowing
 * where that array ends, and a group's length is not stored anywhere.
 *
 * `measureGroupExtents` answers it — the arrays are emitted back to back with
 * `gMapGroups` last, so each ends where the next begins — and that answer is
 * what this operation is built on. It is also what this operation must not
 * break: growing one array by relocating it alone would strand it in free space
 * where its end is unmeasurable, so the **whole packed block moves as a unit**,
 * 2,208 bytes of it in a stock Emerald, and stays packed.
 *
 * ## Nothing here patches code
 *
 * Confirmed against the reference build rather than assumed:
 *
 * ```c
 * struct MapHeader const *const Overworld_GetMapHeaderByGroupAndId(u16 mapGroup, u16 mapNum)
 * {
 *     return gMapGroups[mapGroup][mapNum];
 * }
 * ```
 *
 * Two indexes and no bounds check, and no per-group count exists anywhere in
 * the image to keep in agreement. A new entry is simply there. Verified in a
 * real emulator before this file was written.
 *
 * ## What a new map is made of
 *
 * A header, an event bundle, a script table, and a layout — plus the slot that
 * names it. The header is 28 bytes; the script table is a single terminator;
 * the event bundle is a 20-byte header whose four arrays may all be empty,
 * which is a state `planOwnedPayload` learned to create only recently.
 */

export class MapCreateError extends Error {}

/**
 * Generous, and finite. Vanilla's largest dimension is 140 and `readGridAt`
 * refuses past 4,096; a bound here turns a typo into a sentence rather than a
 * request to allocate half the ROM.
 */
const MAX_NEW_DIMENSION = 1024

/**
 * What an empty map is made of.
 *
 * Filling with metatile 0 is the obvious choice and the wrong one: in Emerald's
 * primary tilesets slot 0 is void, so a "blank" map would be a black rectangle
 * the player cannot stand on, and every tile would have to be repainted before
 * the map was worth looking at.
 *
 * The donor's **most common cell** is a far better answer, and it is measured
 * rather than guessed: it is whatever that map is mostly made of, which for a
 * route is grass and for a house is floorboards — carrying its collision and
 * elevation with it, so the result is ground somebody can walk on in art that
 * matches the tilesets the layout just borrowed.
 */
function blankCell(grid: MapGrid, override: number | undefined): number {
  if (override !== undefined) {
    return encodeMapCell({ metatileId: override, collision: 0, elevation: 3 })
  }
  const counts = new Map<number, number>()
  for (const raw of grid.cells) counts.set(raw, (counts.get(raw) ?? 0) + 1)
  let best = grid.cells[0] ?? 0
  let seen = -1
  for (const [raw, count] of counts) {
    if (count > seen) {
      best = raw
      seen = count
    }
  }
  return best
}

/** A script table that ends immediately: the map runs nothing on entry. */
const EMPTY_SCRIPT_TABLE = Uint8Array.from([0])
const EVENT_HEADER_SIZE = 20
const LAYOUT_MAP_POINTER = 0x0c

export type NewMapLayout =
  /**
   * Point at a map's existing layout.
   *
   * Cheapest, and correct when the new map is deliberately another copy of
   * something — but editing it afterwards edits the original too, which the
   * caller is told rather than protected from.
   */
  | { readonly kind: 'share'; readonly from: MapKey }
  /**
   * A private copy of a map's layout, grid included.
   *
   * The grid is copied, not blanked: a mapper starting from a room they like
   * and editing it is the normal way to build, and an empty grid is one paint
   * stroke away from the same thing.
   */
  | { readonly kind: 'copy'; readonly from: MapKey }
  /**
   * A new grid of chosen size, in another map's tilesets.
   *
   * What "add a map" usually means. The tilesets and the border come from a
   * donor because a layout cannot exist without them and choosing art is a
   * separate act from choosing a size — the tileset picker in the Layout panel
   * is where that decision belongs afterwards.
   */
  | {
      readonly kind: 'blank'
      readonly from: MapKey
      readonly width: number
      readonly height: number
      /** Absent means "whatever this donor is mostly made of". See `blankCell`. */
      readonly fillMetatileId?: number
    }

export interface MapCreateRequest {
  readonly group: number
  readonly layout: NewMapLayout
  /** Header fields; anything absent is taken from the layout's donor map. */
  readonly music?: number
  readonly regionMapSectionId?: number
  readonly weather?: number
  readonly mapType?: number
  /**
   * An existing warp to redirect here, so the map is reachable.
   *
   * A map nothing leads to is a map nobody can visit. Offered rather than
   * required, because a hacker may be about to write the warp themselves.
   */
  readonly reachableFrom?: { readonly key: MapKey; readonly warpIndex: number }
  /**
   * The tile the way out stands on, when the caller knows better than the
   * donor's first warp: a building placed from the catalogue names the
   * doormat its door leads to, since a house's warp 0 can be its stairs, or
   * (in the user's hack) a row below the room.
   */
  readonly arrival?: { readonly x: number; readonly y: number; readonly elevation: number }
}

export interface MapCreateOptions {
  readonly survey?: FreeSpaceReport
  readonly claimed?: readonly ClaimedSpan[]
  readonly pointerScan?: RomPointerScan
  /**
   * Offer nothing below this ROM offset.
   *
   * A new map is five separate allocations — layout, grid, events, script
   * table, header, and the group block — and they all share one session, so one
   * floor biases the whole map rather than parts of it landing on either side
   * of a line the hacker drew.
   */
  readonly minOffset?: RomOffset
}

export interface PlannedMapCreate {
  readonly changeSet: ChangeSet
  /** The key the new map answers to. Its number is its index in the group. */
  readonly key: MapKey
  readonly layoutId: number
  /** True when the layout is a private copy rather than the donor's own. */
  readonly layoutIsPrivate: boolean
  /** The new map's dimensions, which a blank one chooses and a copy inherits. */
  readonly width: number
  readonly height: number
  /** Where the block moved to, since it is the largest thing this writes. */
  readonly blockMovedTo: RomOffset
  readonly bytesWritten: number
  /**
   * The packed block this moved out of.
   *
   * 2,208 bytes in a stock Emerald, abandoned once per map added. Reported so
   * the room can be offered back rather than quietly lost.
   */
  readonly released: readonly {
    readonly start: number
    readonly length: number
    readonly why: string
  }[]
  /** Set when an existing warp was redirected to reach the new map. */
  readonly reachableFrom: string | null
  /**
   * The tile the player lands on, in the new map's own coordinates.
   *
   * Worth returning rather than assuming: it is the one thing about a new map
   * that can be wrong in a way nothing else catches.
   */
  readonly arrivesAt: { readonly x: number; readonly y: number } | null
  /** True when that tile is impassable. Reported, never refused. */
  readonly arrivalIsBlocked: boolean
}

export function planMapCreate(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapCreateRequest,
  options: MapCreateOptions = {}
): PlannedMapCreate {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)

  const measured = measureGroupExtents(rom, profile)
  if (!measured.packedBlock || measured.tableWithinBlock === null) {
    throw new MapCreateError(
      "This ROM's map group arrays are not laid out one after another, so where a group ends " +
        'cannot be measured — and a map added to a group whose length is a guess would be a map ' +
        'this tool could not find again. ' +
        measured.issues.map((issue) => issue.detail).join(' ')
    )
  }

  const group = measured.groups.find((candidate) => candidate.index === request.group)
  if (!group) throw new MapCreateError(`This ROM has no map group ${request.group}.`)

  const donorKey = request.layout.from
  const donor = index.get(donorKey)
  if (!donor) {
    throw new MapCreateError(`Map ${mapKeyToString(donorKey)} is not in this ROM.`)
  }

  const key: MapKey = { group: request.group, number: group.count }

  // --- Allocation. One session, so nothing is handed out twice.
  const pointerScan = options.pointerScan ?? RomPointerScan.of(rom)
  const survey =
    options.survey ??
    surveyFreeSpace(rom, { claims: options.claimed ?? [], fillByte: 0xff, pointerScan })
  const session = new AllocationSession(survey, { minOffset: options.minOffset })
  const take = (size: number, alignment: number, why: string): RomOffset => {
    const proposal = session.propose(size, alignment, why)
    if (isRefusal(proposal)) {
      throw new MapCreateError(
        `No room for ${why}: ${proposal.refusal.detail}. Largest free run is ` +
          `${proposal.refusal.largestAvailable} B.`
      )
    }
    return proposal.allocation.span.start
  }

  const writes: { offset: RomOffset; bytes: Uint8Array; reason: string }[] = []

  // --- The layout.
  let layoutPointer = donor.header.layout
  let layoutId = donor.header.layoutId
  let layoutIsPrivate = false
  let newWidth = 0
  let newHeight = 0
  /** The cell a blank map is filled with, or null when the grid was copied. */
  let blankFill: number | null = null

  if (request.layout.kind === 'copy' || request.layout.kind === 'blank') {
    const layouts = readMapLayoutTable(rom, profile)
    const donorLayout = layoutForMap(layouts, donor.header)
    const layoutOffset = space.tryToOffset(donor.header.layout)
    if (!donorLayout || layoutOffset === null) {
      throw new MapCreateError(`Map ${mapKeyToString(donorKey)} has no readable layout to copy.`)
    }
    const grid = readMapGrid(rom, donorLayout)
    const gridOffset = space.tryToOffset(donorLayout.map)
    if (!grid.grid || gridOffset === null) {
      throw new MapCreateError(`Map ${mapKeyToString(donorKey)}'s grid could not be read.`)
    }

    // Struct and grid in one allocation, so the struct's `map` field names
    // bytes that travel with it — the same shape detach uses.
    const blank = request.layout.kind === 'blank' ? request.layout : null
    if (blank) {
      for (const [label, value] of [
        ['Width', blank.width],
        ['Height', blank.height]
      ] as const) {
        if (!Number.isInteger(value) || value < 1 || value > MAX_NEW_DIMENSION) {
          throw new MapCreateError(
            `${label} must be a whole number between 1 and ${MAX_NEW_DIMENSION}; got ${value}.`
          )
        }
      }
    }

    const width = blank ? blank.width : grid.grid.width
    const height = blank ? blank.height : grid.grid.height
    const gridBytes = width * height * 2
    const copy = new Uint8Array(MAP_LAYOUT_SIZE + gridBytes)
    // The donor's record carries the two tilesets and the border pointer, which
    // is all a new layout needs from it. A border is read-only art with no
    // per-map state and vanilla shares them freely, so it is shared here too.
    copy.set(rom.readBytes(layoutOffset, MAP_LAYOUT_SIZE))

    if (blank) {
      const fill = blankCell(grid.grid, blank.fillMetatileId)
      blankFill = fill
      const view = new DataView(copy.buffer)
      for (let cell = 0; cell < width * height; cell += 1) {
        view.setUint16(MAP_LAYOUT_SIZE + cell * 2, fill, true)
      }
      new BinaryWriter(4)
        .s32(width)
        .toBytes()
        .forEach((byte, at) => {
          copy[at] = byte
        })
      new BinaryWriter(4)
        .s32(height)
        .toBytes()
        .forEach((byte, at) => {
          copy[4 + at] = byte
        })
    } else {
      copy.set(rom.readBytes(gridOffset, gridBytes), MAP_LAYOUT_SIZE)
    }

    const copyAt = take(copy.length, 4, `a private layout for map ${mapKeyToString(key)}`)
    copy.set(
      new BinaryWriter(4).u32(space.toPointer(copyAt + MAP_LAYOUT_SIZE)).toBytes(),
      LAYOUT_MAP_POINTER
    )
    writes.push({
      offset: copyAt,
      bytes: copy,
      reason: `Layout and grid for map ${mapKeyToString(key)}`
    })

    // Grow gMapLayouts by one. Ids are one-based: gMapLayouts[id - 1].
    const slots = measureLayoutTableExtent(rom, profile).entries
    const stride = profile.roots.mapLayouts.entryStride ?? 4
    const tableOffset = space.tryToOffset(profile.roots.mapLayouts.baselineAddress)
    const located = tableOffset === null ? null : tableOffset
    if (located === null) throw new MapCreateError('The layout table could not be located.')

    layoutId = slots + 1
    if (layoutId > 0xffff) throw new MapCreateError('The layout table cannot grow past a u16 id.')

    const table = new Uint8Array(slots * stride + stride)
    table.set(rom.readBytes(located, slots * stride))
    table.set(new BinaryWriter(4).u32(space.toPointer(copyAt)).toBytes(), slots * stride)
    const tableAt = take(table.length, 4, 'the grown layout table')
    writes.push({ offset: tableAt, bytes: table, reason: 'Map layout table, one slot longer' })

    for (const site of profile.roots.mapLayouts.referenceSites) {
      const at = space.tryToOffset(site) ?? site
      writes.push({
        offset: at,
        bytes: new BinaryWriter(4).u32(space.toPointer(tableAt)).toBytes(),
        reason: 'Repoint gMapLayouts'
      })
    }

    layoutPointer = space.toPointer(copyAt)
    layoutIsPrivate = true
    newWidth = width
    newHeight = height
  }

  // --- Events: a bundle with nothing in it, and optionally one warp back out.
  const donorLayout = layoutForMap(readMapLayoutTable(rom, profile), donor.header)
  const layoutWidth = newWidth || donorLayout?.width || 0
  const layoutHeight = newHeight || donorLayout?.height || 0
  let warpPointer = 0
  let warpCount = 0
  let arrival: { x: number; y: number; elevation: number } | null = null
  let arrivalIsBlocked = false
  if (request.reachableFrom) {
    const fromMap = index.get(request.reachableFrom.key)
    if (!fromMap) {
      throw new MapCreateError(
        `Map ${mapKeyToString(request.reachableFrom.key)} is not in this ROM.`
      )
    }
    const fromEvents = readMapEvents(rom, fromMap.header)
    const warp = fromEvents.warps[request.reachableFrom.warpIndex]
    if (!warp) {
      throw new MapCreateError(
        `Map ${mapKeyToString(request.reachableFrom.key)} has no warp ${request.reachableFrom.warpIndex}.`
      )
    }
    // Where the player *arrives*, which is a tile in the new map — not in the
    // map they left. Those are different coordinate spaces, and using the
    // source warp's position put the exit at (14, 8) of an 11x9 room: off the
    // map entirely. The donor's own first warp is the right answer, because the
    // layout came from that map and its doorways are real tiles on it.
    const donorEvents = readMapEvents(rom, donor.header)
    const donorDoor = donorEvents.warps[0]
    arrival = request.arrival
      ? { ...request.arrival }
      : donorDoor
        ? { x: donorDoor.x, y: donorDoor.y, elevation: donorDoor.elevation }
        : // A layout with no doorway of its own: the middle is at least inside it,
          // and the author is told where to find it.
          {
            x: Math.max(0, Math.floor(layoutWidth / 2)),
            y: Math.max(0, Math.floor(layoutHeight / 2)),
            elevation: 3
          }

    if (arrival.x >= layoutWidth || arrival.y >= layoutHeight) {
      // A blank map is the common way to reach this: the doorway came from a
      // donor whose grid is a different shape, so it can fall outside a smaller
      // one. Clamped rather than refused, because the size the author asked for
      // matters more than the tile the donor happened to use.
      arrival = {
        x: Math.min(arrival.x, Math.max(0, layoutWidth - 1)),
        y: Math.min(arrival.y, Math.max(0, layoutHeight - 1)),
        elevation: arrival.elevation
      }
    }

    // Whether the player can stand there. Not a refusal — somebody about to
    // paint the room does not need stopping — but it is the one thing about a
    // new map that stays invisible until a player walks into it.
    //
    // Read from whatever the new map will actually contain: the fill for a
    // blank one, the donor's own grid for a copy or a share. Reading the
    // donor's grid in both cases would answer for a map that is not being made.
    if (blankFill !== null) {
      arrivalIsBlocked = decodeMapCell(blankFill).collision !== 0
    } else if (donorLayout) {
      const cell = readMapGrid(rom, donorLayout).grid?.get(arrival.x, arrival.y)
      arrivalIsBlocked = cell ? cell.collision !== 0 : false
    }

    const built = appendEventRecord(new Uint8Array(0), 'warp', {
      x: arrival.x,
      y: arrival.y,
      elevation: arrival.elevation,
      destinationWarpId: request.reachableFrom.warpIndex,
      destinationNumber: request.reachableFrom.key.number,
      destinationGroup: request.reachableFrom.key.group
    })
    const warpAt = take(built.bytes.length, 4, `the way out of map ${mapKeyToString(key)}`)
    writes.push({
      offset: warpAt,
      bytes: built.bytes,
      reason: `Warp out of map ${mapKeyToString(key)}`
    })
    warpPointer = space.toPointer(warpAt)
    warpCount = built.count
  }

  const eventsAt = take(EVENT_HEADER_SIZE, 4, `map ${mapKeyToString(key)}'s events`)
  const eventHeader = new Uint8Array(EVENT_HEADER_SIZE)
  eventHeader[1] = warpCount
  new DataView(eventHeader.buffer).setUint32(8, warpPointer >>> 0, true)
  writes.push({
    offset: eventsAt,
    bytes: eventHeader,
    reason: `Event header for map ${mapKeyToString(key)}`
  })

  const scriptsAt = take(EMPTY_SCRIPT_TABLE.length, 1, `map ${mapKeyToString(key)}'s script table`)
  writes.push({
    offset: scriptsAt,
    bytes: EMPTY_SCRIPT_TABLE,
    reason: 'An empty level script table'
  })

  // --- The header.
  const headerAt = take(MAP_HEADER_SIZE, 4, `map ${mapKeyToString(key)}'s header`)
  const header = new BinaryWriter(MAP_HEADER_SIZE)
    .u32(layoutPointer)
    .u32(space.toPointer(eventsAt))
    .u32(space.toPointer(scriptsAt))
    .u32(0)
    .u16(request.music ?? donor.header.music)
    .u16(layoutId)
    .u8(request.regionMapSectionId ?? donor.header.regionMapSectionId)
    .u8(donor.header.cave)
    .u8(request.weather ?? donor.header.weather)
    .u8(request.mapType ?? donor.header.mapType)
    .bytes(new Uint8Array(2))
    .u8(donor.header.flagsRaw)
    .u8(donor.header.battleType)
    .toBytes()
  writes.push({ offset: headerAt, bytes: header, reason: `Header for map ${mapKeyToString(key)}` })

  // --- The packed block, one entry longer.
  const block = measured.packedBlock
  assertNothingOutsidePointsInto(rom, profile, block, pointerScan)

  const grown = growPackedBlock(rom, space, measured, request.group, space.toPointer(headerAt))
  const blockAt = take(grown.bytes.length, 4, 'the grown map group block')
  // The pointers inside the block name addresses relative to where it lands, so
  // they can only be written once the allocation is known.
  const finished = grown.relocate(blockAt)
  writes.push({
    offset: blockAt,
    bytes: finished.bytes,
    reason: 'Map group arrays and table, one entry longer'
  })

  for (const site of profile.roots.mapGroups.referenceSites) {
    const at = space.tryToOffset(site) ?? site
    const holds = rom.readU32LE(at)
    if (holds !== space.toPointer(block.start + (measured.tableWithinBlock ?? 0))) {
      throw new MapCreateError(
        `The declared reference at 0x${at.toString(16)} does not point at gMapGroups, so ` +
          'repointing it would move something else.'
      )
    }
    writes.push({
      offset: at,
      bytes: new BinaryWriter(4).u32(space.toPointer(finished.tableAt)).toBytes(),
      reason: 'Repoint gMapGroups'
    })
  }

  // --- Reachability: redirect the chosen warp last, so it names a map that now
  // exists in the same change set.
  let reachableFrom: string | null = null
  if (request.reachableFrom) {
    const fromMap = index.get(request.reachableFrom.key)!
    const warp = readMapEvents(rom, fromMap.header).warps[request.reachableFrom.warpIndex]!
    writes.push({
      offset: warp.recordOffset + 5,
      bytes: Uint8Array.from([0, key.number, key.group]),
      reason: `Send ${mapKeyToString(request.reachableFrom.key)} warp ${request.reachableFrom.warpIndex} to the new map`
    })
    reachableFrom = `${mapKeyToString(request.reachableFrom.key)} warp ${request.reachableFrom.warpIndex}`
  }

  const builder = new ChangeSetBuilder(rom, `Add map ${mapKeyToString(key)}`)
  for (const write of writes) builder.patch(write.offset, write.bytes, write.reason)
  const changeSet = builder.build()

  // --- Verified through the ordinary reader, on every map rather than the new
  // one: the block this moved is what every map in the game is found through,
  // so "the new one resolves" is not nearly enough of a check.
  const applied = applyChangeSet(rom, changeSet)
  const after = readMapIndex(applied, profile)
  if (after.maps.length !== index.maps.length + 1) {
    throw new MapCreateError(
      `Verification failed: the ROM reads back ${after.maps.length} maps, not ${index.maps.length + 1}.`
    )
  }
  for (const original of index.maps) {
    const now = after.get(original.key)
    if (!now || now.headerAddress !== original.headerAddress) {
      throw new MapCreateError(
        `Verification failed: map ${mapKeyToString(original.key)} no longer resolves to its own header.`
      )
    }
  }
  const made = after.get(key)
  if (!made) throw new MapCreateError('Verification failed: the new map does not read back.')
  if (made.header.layoutId !== layoutId) {
    throw new MapCreateError('Verification failed: the new map does not name its layout.')
  }
  if (!layoutForMap(readMapLayoutTable(applied, profile), made.header)) {
    throw new MapCreateError("Verification failed: the new map's layout id does not resolve.")
  }

  return {
    changeSet,
    key,
    layoutId,
    layoutIsPrivate,
    width: newWidth,
    height: newHeight,
    blockMovedTo: blockAt,
    bytesWritten: changeSet.changedByteCount,
    reachableFrom,
    released: [
      { start: block.start, length: block.length, why: 'the map group block it moved out of' }
    ],
    arrivesAt: arrival ? { x: arrival.x, y: arrival.y } : null,
    arrivalIsBlocked
  }
}

/**
 * Refuses when anything outside the block points into it.
 *
 * The block may be moved because exactly one thing outside it names it — the
 * literal `gMapGroups` is loaded from. Every other pointer into it lives inside
 * it (the table naming its own arrays) and travels with the payload. A hack
 * that added a second reference from code would have that reference left
 * pointing at abandoned bytes, so this refuses rather than half-moves.
 */
function assertNothingOutsidePointsInto(
  rom: RomImage,
  profile: MapProfileDefinition,
  block: { readonly start: RomOffset; readonly length: number },
  pointerScan: RomPointerScan
): void {
  const space = new GbaAddressSpace(rom.size)
  const declared = new Set(
    profile.roots.mapGroups.referenceSites.map((site) => space.tryToOffset(site) ?? site)
  )
  const outside = pointerScan
    .referrersInto(block)
    .matches.filter(
      (match) => match.offset < block.start || match.offset >= block.start + block.length
    )
    .filter((match) => !declared.has(match.offset))
    // A word claiming to point into an array of 4-byte pointers, at an offset
    // the stride cannot produce, is not a reference to it — the same rule
    // `map-layout-detach.ts` applies to the layout table. Both hits in a stock
    // Emerald are of exactly this shape: 0xD4C holds 0x0848607A and 0xD6E holds
    // 0x08486062, and the bytes around them are Thumb instructions (`7a 60` is
    // `str r2,[r7,#4]`) being read as a word rather than a literal pool.
    .filter((match) => (match.targetOffset - block.start) % 4 === 0)

  if (outside.length > 0) {
    const where = outside
      .slice(0, 4)
      .map((match) => `0x${match.offset.toString(16).toUpperCase()}`)
      .join(', ')
    throw new MapCreateError(
      `${outside.length} place${outside.length === 1 ? '' : 's'} outside the map group block ` +
        `point${outside.length === 1 ? 's' : ''} into it (${where}), and moving the block would ` +
        'leave them pointing at bytes nothing maintains. Adding a map is refused rather than ' +
        'breaking them.'
    )
  }
}

/** Rebuilds the packed block with one more entry in the named group. */
function growPackedBlock(
  rom: RomImage,
  space: GbaAddressSpace,
  measured: ReturnType<typeof measureGroupExtents>,
  group: number,
  newHeaderPointer: number
): {
  readonly bytes: Uint8Array
  readonly relocate: (at: RomOffset) => { bytes: Uint8Array; tableAt: RomOffset }
} {
  const block = measured.packedBlock!
  const ordered = [...measured.groups].sort((left, right) => left.offset - right.offset)
  const size = block.length + 4

  return {
    bytes: new Uint8Array(size),
    relocate: (at: RomOffset) => {
      const bytes = new Uint8Array(size)
      const view = new DataView(bytes.buffer)
      const starts = new Map<number, RomOffset>()
      let cursor = 0

      for (const entry of ordered) {
        starts.set(entry.index, at + cursor)
        for (let slot = 0; slot < entry.count; slot += 1) {
          view.setUint32(cursor, rom.readU32LE(entry.offset + slot * 4) >>> 0, true)
          cursor += 4
        }
        // The new map goes on the end of its own group, because a map's number
        // is its index: inserting anywhere else would renumber every map after
        // it, and every warp in the game that names one.
        if (entry.index === group) {
          view.setUint32(cursor, newHeaderPointer >>> 0, true)
          cursor += 4
        }
      }

      const tableAt = at + cursor
      for (const entry of [...measured.groups].sort((left, right) => left.index - right.index)) {
        view.setUint32(cursor, space.toPointer(starts.get(entry.index)!) >>> 0, true)
        cursor += 4
      }
      if (cursor !== size) {
        throw new MapCreateError(`The grown block is ${cursor} B where ${size} B was allocated.`)
      }
      return { bytes, tableAt }
    }
  }
}
