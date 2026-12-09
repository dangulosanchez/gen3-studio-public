import { applyChangeSet } from '@gen3/operations'
import type { DeclaredReference } from '@gen3/rom-alloc'
import { BinaryWriter, GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  anchorShift,
  describeBlockers,
  resizeBlockers,
  seamShift,
  NO_SHIFT,
  type EdgeSeam,
  type MapEdge,
  type PlacedOnMap,
  type ResizeAnchor,
  type ResizeShift,
  ConnectionDirection,
  decodeMapLayout,
  encodeMapCell,
  healLocationsOnMap,
  layoutForMap,
  layoutPointerAt,
  mapGridByteLength,
  mapKeyToString,
  readGridAtOffset,
  readHealLocations,
  readMapConnections,
  readMapEvents,
  readMapIndex,
  readMapLayoutTable,
  MapGrid,
  growGrid,
  type MapCell,
  type MapDescriptor,
  type MapHeader,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import { reciprocalConnection } from './map-connection-remove'
import { mapsSharingEvents } from './map-event-add'
import {
  isPayloadRefusal,
  planOwnedPayload,
  type Consumer,
  type MetadataPatch,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason,
  type SemanticImpact
} from './owned-payload'

/**
 * Resizing a map's layout grid: the case `owned-payload.ts`'s own doc comment
 * names as one of the three payloads that motivated it — "a grid resizes and
 * its width and height change with it."
 *
 * A layout's grid has exactly **one** physical pointer to it: the `map` field
 * inside the one `MapLayout` struct. Sharing here means several *map headers*
 * point at the same layout struct (`gMapLayouts[layoutId]`), not several
 * pointers to the grid itself — the same fact `previewMapPaint` already relies
 * on when painting cells in place. So the owner list this operation declares
 * is always length 1; the gate that actually stops an accidental multi-map
 * edit is `SemanticImpact`, exactly as `owned-payload.ts` intends.
 *
 * With no `anchor` in the request, resize is anchored at the grid's origin —
 * growing adds rows/columns at the far edge, shrinking drops them there — and
 * nothing standing on the map is touched, exactly as before anchors existed.
 * With one, the content shifts by `anchorShift` (`rom-maps/resize-anchor.ts`)
 * and so does everything placed on it: every event, this map's heal-table
 * rows, and both halves of each edge connection, all as metadata patches in
 * the same change set. A crop that would strand any of them is refused by
 * `resizeBlockers`, the same list the dialog shows. The border
 * (`layout.border`) is untouched: Emerald stores no per-layout border size,
 * so "border resize" is not a meaningful operation on its own layout struct.
 */

/**
 * Offset of the `map` field within `MAP_LAYOUT_SIZE`.
 *
 * `decodeMapLayout` reads width(4), height(4), **border**(4), then `map`(4) —
 * the border pointer sits between the dimensions and the grid pointer, so this
 * is 12, not 8.
 */
const LAYOUT_MAP_POINTER_OFFSET = 12

/**
 * Crops or pads a grid. Pure — no ROM, no allocation.
 *
 * `shift` is where the old top-left corner lands in the new grid, from
 * `anchorShift`; the default is the original behaviour, anchored at the
 * origin. Whatever lands outside is dropped. Whatever is uncovered gets the
 * fill cell when one is named, and otherwise grows from the edge beside it
 * (`growGrid`) — one rule either way, so an anchored grow fills its new rows
 * exactly as a bottom-right grow does.
 */
export function resizeGrid(
  grid: MapGrid,
  width: number,
  height: number,
  fillCell?: MapCell,
  shift: ResizeShift = NO_SHIFT
): MapGrid {
  if (!fillCell) {
    const old = new Uint16Array(grid.width * grid.height)
    for (let y = 0; y < grid.height; y += 1)
      for (let x = 0; x < grid.width; x += 1) old[y * grid.width + x] = grid.raw(x, y) as number
    return new MapGrid(width, height, growGrid(old, grid.width, grid.height, width, height, shift))
  }
  const cells = new Uint16Array(width * height)
  cells.fill(encodeMapCell(fillCell))

  for (let y = Math.max(0, shift.dy); y < Math.min(height, grid.height + shift.dy); y += 1) {
    for (let x = Math.max(0, shift.dx); x < Math.min(width, grid.width + shift.dx); x += 1) {
      cells[y * width + x] = grid.raw(x - shift.dx, y - shift.dy) as number
    }
  }

  return new MapGrid(width, height, cells)
}

/**
 * Why an anchored resize of a shared layout is refused rather than done.
 *
 * Moving the content of a shared layout moves it under every map that uses it,
 * so all of their events would have to move too. Those maps are nearly all
 * interiors — fifteen Pokémon Centres share one layout in the user's hack —
 * whose scripts place nurses and clerks by coordinate, and nothing here can
 * rewrite a script. Doing it one map at a time, after a detach, keeps that a
 * choice somebody made about one map.
 */
export function sharedLayoutRefusal(count: number): string {
  return (
    `This layout is shared by ${count} maps, and moving its content would move it under all ` +
    'of them. Give this map its own layout first (Layout → Detach), or keep the top-left ' +
    'corner fixed.'
  )
}

/**
 * Every map whose header currently resolves to the same layout struct.
 *
 * Mirrors the filter `previewMapPaint` already uses to gate shared-layout
 * painting (`register-studio-handlers.ts`): `header.layout` is the resolved
 * pointer the engine loads, so pointer equality is what "shares this layout"
 * means, independent of which one-based `layoutId` each header happens to
 * store.
 */
export function mapsSharingLayout(
  maps: readonly MapDescriptor[],
  layoutPointer: number
): Consumer[] {
  return maps
    .filter((descriptor) => descriptor.header.layout === layoutPointer)
    .map((descriptor) => ({
      id: mapKeyToString(descriptor.key),
      describedBy: `map ${mapKeyToString(descriptor.key)}`
    }))
}

export interface MapLayoutResizeRequest {
  readonly key: MapKey
  readonly width: number
  readonly height: number
  readonly fillCell?: MapCell
  /** What to do when this layout is shared. `exclusive` refuses if it turns out to be. */
  readonly policy: SemanticImpact['policy']
  /** Absent is the original top-left resize, which moves and checks nothing else. */
  readonly anchor?: ResizeAnchor
}

function refuse(reason: PayloadRefusalReason, detail: string): PayloadOutcome<MapGrid> {
  return { refusal: { reason, detail, consumers: [] } }
}

function differences(intended: MapGrid, observed: MapGrid): string[] {
  const problems: string[] = []
  if (observed.width !== intended.width || observed.height !== intended.height) {
    return [
      `it reads back as ${observed.width}x${observed.height}, not ${intended.width}x${intended.height}`
    ]
  }
  for (let y = 0; y < intended.height && problems.length < 8; y += 1) {
    for (let x = 0; x < intended.width && problems.length < 8; x += 1) {
      const expected = intended.raw(x, y)
      const actual = observed.raw(x, y)
      if (expected !== actual) {
        problems.push(
          `cell (${x}, ${y}) reads 0x${actual?.toString(16)}, not 0x${expected?.toString(16)}`
        )
      }
    }
  }
  return problems
}

export function planMapLayoutResize(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapLayoutResizeRequest,
  options: OwnedPayloadOptions
): PayloadOutcome<MapGrid> {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const layoutPointer = layoutPointerAt(rom, profile, descriptor.header.layoutId)
  const layoutOffset = layoutPointer === null ? null : space.tryToOffset(layoutPointer)
  if (layoutPointer === null || layoutOffset === null) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} has no resolvable layout.`)
  }

  const layout = decodeMapLayout(rom, layoutOffset)
  const gridOffset = space.tryToOffset(layout.map)
  if (gridOffset === null) {
    return refuse(
      'out-of-bounds',
      `Layout ${descriptor.header.layoutId}'s grid pointer does not address this ROM.`
    )
  }

  const currentGrid = readGridAtOffset(rom, gridOffset, layout.width, layout.height, 'mapGrid')
  if (!currentGrid.grid) {
    return refuse(
      'out-of-bounds',
      `Layout ${descriptor.header.layoutId}'s current grid does not read: ` +
        currentGrid.issues.map((issue) => issue.detail).join('; ')
    )
  }

  const shift = anchorShift(request.anchor, layout, request)
  const intended = resizeGrid(
    currentGrid.grid,
    request.width,
    request.height,
    request.fillCell,
    shift
  )
  const consumers = mapsSharingLayout(index.maps, layoutPointer)
  const requestedConsumer = consumers.find(
    (consumer) => consumer.id === mapKeyToString(request.key)
  ) ?? { id: mapKeyToString(request.key), describedBy: `map ${mapKeyToString(request.key)}` }

  // An anchor asks for everything on the map to stay with its ground; without
  // one this is the resize it always was, and checks nothing it never checked.
  let onMap: RomPlacements | null = null
  if (request.anchor !== undefined) {
    const moves = shift.dx !== 0 || shift.dy !== 0
    if (moves && consumers.length > 1) {
      return refuse('unacknowledged-consumers', sharedLayoutRefusal(consumers.length))
    }
    // A layout of its own is not enough: a map can share its *events* with
    // maps that have their own layouts — retail Emerald's twelve contest halls
    // read one list — and moving that list for this map moves every hall's
    // people. The project backend refuses the same case.
    if (moves) {
      const borrowers = mapsSharingEvents(index.maps, descriptor.header.events).filter(
        (sharer) => sharer.id !== mapKeyToString(request.key)
      )
      if (borrowers.length > 0) {
        return refuse(
          'unacknowledged-consumers',
          `Map ${mapKeyToString(request.key)} shares its events with ` +
            `${borrowers.map((sharer) => sharer.id).join(', ')}, so moving them would move ` +
            'them on those maps too. Keep the top-left corner fixed.'
        )
      }
    }
    const gathered = romPlacements(rom, profile, request.key, descriptor.header)
    if (typeof gathered === 'string') {
      // Nothing to move when the ground stays put, so an unreadable list is
      // only a reason to refuse when it would have to travel. A top-left grow
      // of such a map worked before anchors existed and still does.
      if (moves) return refuse('out-of-bounds', gathered)
    } else {
      const blockers = resizeBlockers(layout, request, shift, gathered.placed, gathered.seams)
      if (blockers.length > 0) return refuse('out-of-bounds', describeBlockers(blockers))
      // A heal row is stored unsigned. One already off the map can be shifted
      // below zero, which it cannot hold — refused rather than thrown.
      const negative = gathered.placed.find(
        (thing) => !thing.signed && (thing.x + shift.dx < 0 || thing.y + shift.dy < 0)
      )
      if (negative) {
        return refuse(
          'out-of-bounds',
          `${negative.name} at ${negative.x}, ${negative.y} would move to a negative position, ` +
            'which it cannot store. Move it onto the map first.'
        )
      }
      onMap = gathered
    }
  }

  const owners: DeclaredReference[] = [
    {
      offset: layoutOffset + LAYOUT_MAP_POINTER_OFFSET,
      describedBy: `layout ${descriptor.header.layoutId} map pointer`
    }
  ]
  const metadata: MetadataPatch[] = [
    {
      offset: layoutOffset,
      bytes: new BinaryWriter(4).s32(request.width).toBytes(),
      describedBy: `layout ${descriptor.header.layoutId} width`
    },
    {
      offset: layoutOffset + 4,
      bytes: new BinaryWriter(4).s32(request.height).toBytes(),
      describedBy: `layout ${descriptor.header.layoutId} height`
    },
    ...(onMap ? movePatches(onMap, shift) : [])
  ]

  const outcome = planOwnedPayload<MapGrid>(
    rom,
    {
      source: { start: gridOffset, length: mapGridByteLength(layout) },
      payload: intended.toBytes(),
      owners,
      metadata,
      impact: { consumers, requestedConsumer, policy: request.policy },
      decode: (image, at) => {
        const result = readGridAtOffset(image, at, request.width, request.height, 'mapGrid')
        if (!result.grid) throw new Error(result.issues.map((issue) => issue.detail).join('; '))
        return result.grid
      },
      intended,
      differences,
      describedBy: `map ${mapKeyToString(request.key)} layout ${descriptor.header.layoutId} grid`
    },
    { ...options, alignment: options.alignment ?? 2 }
  )
  if (isPayloadRefusal(outcome) || !onMap || (shift.dx === 0 && shift.dy === 0)) return outcome

  // The grid is read back by the payload planner; what moved with it is read
  // back here, through the same decoders the editor draws from.
  const problems = movedProblems(
    applyChangeSet(rom, outcome.plan.changeSet),
    profile,
    request.key,
    onMap,
    shift
  )
  return problems.length > 0
    ? refuse('verification-failed', `What stands on the map did not move: ${problems.join('; ')}.`)
    : outcome
}

/* ------------------------------------------- what moves with the content */

/** One record with an x and a y side by side, as every event and heal point stores them. */
interface RomPlaced extends PlacedOnMap {
  /** Offset of x; y is the two bytes after it. */
  readonly at: number
  readonly signed: boolean
}

interface RomSeam extends EdgeSeam {
  /** Index in this map's connection list, for the read-back. */
  readonly index: number
  readonly recordOffset: number
  /** The neighbour's connection back, when it has one. */
  readonly far: {
    readonly key: MapKey
    readonly index: number
    readonly recordOffset: number
    readonly offset: number
  } | null
}

interface RomPlacements {
  readonly placed: readonly RomPlaced[]
  readonly seams: readonly RomSeam[]
}

/** Where x sits in each kind of event record: four bytes in for an object, first otherwise. */
const EVENT_KINDS = [
  { array: 'objects', name: 'person', xAt: 4 },
  { array: 'warps', name: 'warp', xAt: 0 },
  { array: 'coordEvents', name: 'trigger', xAt: 0 },
  { array: 'bgEvents', name: 'sign', xAt: 0 }
] as const

/** Offset of the signed shift inside a 12-byte connection record. */
const CONNECTION_OFFSET_FIELD = 4

const EDGE_NAMES: Readonly<Partial<Record<ConnectionDirection, MapEdge>>> = {
  [ConnectionDirection.North]: 'North',
  [ConnectionDirection.South]: 'South',
  [ConnectionDirection.West]: 'West',
  [ConnectionDirection.East]: 'East'
}

/**
 * Every record on a ROM map whose coordinates belong to its grid.
 *
 * Events, heal points that land on this map, and edge connections with their
 * far halves. A string is a reason nothing can be moved: an event array or a
 * connection list that does not read cannot be shifted, and shifting the rest
 * would split the map from part of what stands on it.
 */
function romPlacements(
  rom: RomImage,
  profile: MapProfileDefinition,
  key: MapKey,
  header: MapHeader
): RomPlacements | string {
  const events = readMapEvents(rom, header)
  if (events.invalidKinds.size > 0) {
    return (
      `This map's ${[...events.invalidKinds].join(', ')} cannot be read, so they cannot be ` +
      'moved with it. Resize keeping the top-left corner fixed.'
    )
  }
  const placed: RomPlaced[] = EVENT_KINDS.flatMap((kind) =>
    events[kind.array].map((event, index) => ({
      name: `${kind.name} ${index}`,
      x: event.x,
      y: event.y,
      at: event.recordOffset + kind.xAt,
      signed: true
    }))
  )
  for (const heal of healLocationsOnMap(readHealLocations(rom, profile), key)) {
    placed.push({
      name: `heal location ${heal.index + 1}`,
      x: heal.x,
      y: heal.y,
      at: heal.recordOffset + 2,
      signed: false
    })
  }

  const connections = readMapConnections(rom, header)
  if (!connections.valid) {
    return "This map's connections cannot be read, so they cannot be moved with it."
  }
  const index = readMapIndex(rom, profile)
  const layouts = readMapLayoutTable(rom, profile)
  const seams: RomSeam[] = []
  connections.connections.forEach((connection, at) => {
    const edge = EDGE_NAMES[connection.direction]
    // Dive and emerge join two maps in the same place; they have no offset.
    if (!edge) return
    const farDescriptor = index.get(connection.destination)
    const farLayout = farDescriptor ? layoutForMap(layouts, farDescriptor.header) : null
    const partner = reciprocalConnection(rom, profile, key, connection)
    const farRecord =
      partner && farDescriptor
        ? readMapConnections(rom, index.get(partner.key)!.header).connections[partner.index]
        : undefined
    seams.push({
      name: `map ${mapKeyToString(connection.destination)}`,
      edge,
      offset: connection.offset,
      neighbourLength: farLayout
        ? edge === 'West' || edge === 'East'
          ? farLayout.height
          : farLayout.width
        : 1,
      index: at,
      recordOffset: connection.recordOffset,
      far:
        partner && farRecord
          ? {
              key: partner.key,
              index: partner.index,
              recordOffset: farRecord.recordOffset,
              offset: farRecord.offset
            }
          : null
    })
  })

  return { placed, seams }
}

/**
 * The writes that carry everything along.
 *
 * A connection moves on both sides: this map's offset by the shift, the
 * neighbour's way back by the opposite amount — the rule `planConnectionOffset`
 * measured across all 134 vanilla pairs, applied as a change to whatever the
 * far half holds rather than as a fresh negation, so a pair a hack has made
 * asymmetric on purpose stays as asymmetric as it was.
 */
function movePatches(onMap: RomPlacements, shift: ResizeShift): MetadataPatch[] {
  if (shift.dx === 0 && shift.dy === 0) return []
  const patches: MetadataPatch[] = onMap.placed.map((thing) => {
    const writer = new BinaryWriter(4)
    const x = thing.x + shift.dx
    const y = thing.y + shift.dy
    return {
      offset: thing.at,
      bytes: (thing.signed ? writer.s16(x).s16(y) : writer.u16(x).u16(y)).toBytes(),
      describedBy: `move ${thing.name} to ${x}, ${y}`
    }
  })
  for (const seam of onMap.seams) {
    const delta = seamShift(seam.edge, shift)
    if (delta === 0) continue
    patches.push({
      offset: seam.recordOffset + CONNECTION_OFFSET_FIELD,
      bytes: new BinaryWriter(4).s32(seam.offset + delta).toBytes(),
      describedBy: `${seam.edge.toLowerCase()} connection offset ${seam.offset + delta}`
    })
    if (seam.far) {
      patches.push({
        offset: seam.far.recordOffset + CONNECTION_OFFSET_FIELD,
        bytes: new BinaryWriter(4).s32(seam.far.offset - delta).toBytes(),
        describedBy: `${seam.name}'s connection back, offset ${seam.far.offset - delta}`
      })
    }
  }
  return patches
}

/** Reads every moved record back and says which one is not where it was sent. */
function movedProblems(
  candidate: RomImage,
  profile: MapProfileDefinition,
  key: MapKey,
  onMap: RomPlacements,
  shift: ResizeShift
): string[] {
  const index = readMapIndex(candidate, profile)
  const after = romPlacements(candidate, profile, key, index.get(key)!.header)
  if (typeof after === 'string') return [after]

  const problems: string[] = []
  onMap.placed.forEach((thing, at) => {
    const moved = after.placed[at]
    if (moved?.x !== thing.x + shift.dx || moved.y !== thing.y + shift.dy) {
      problems.push(`${thing.name} reads ${moved?.x}, ${moved?.y}`)
    }
  })
  for (const seam of onMap.seams) {
    const delta = seamShift(seam.edge, shift)
    const near = readMapConnections(candidate, index.get(key)!.header).connections[seam.index]
    if (near?.offset !== seam.offset + delta) problems.push(`the ${seam.edge} connection`)
    if (seam.far) {
      const far = readMapConnections(candidate, index.get(seam.far.key)!.header).connections[
        seam.far.index
      ]
      if (far?.offset !== seam.far.offset - delta) problems.push(`${seam.name}'s connection back`)
    }
  }
  return problems
}
