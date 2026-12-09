import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type {
  ChangeSetPreview,
  ConnectionOffsetPreview,
  ConnectionOffsetRequestPayload,
  ConnectionPairPreview,
  ConnectionRemovePreview,
  MapConnectionAddRequest,
  MapConnectionRemoveRequest,
  EventEditRequest,
  EventMovesRequest,
  EventRemovalsRequest,
  EncounterAreaAddRequest,
  EncounterAreaRemoveRequest,
  EncounterEntryAddRequest,
  MapEventAddRequest,
  MapEventRemoveRequest,
  LayoutDetachPreview,
  MapLayoutResizeRequest,
  MapCreatePreview,
  MapCreateRequestPayload,
  MapGroupList,
  MapKeyRequest,
  MapPaintRequest,
  MapRemovalReportPayload,
  MapRemovePreview,
  RegionCellEditRequest,
  RegionSectionEditRequest,
  RegionSectionRenameRequest,
  RegionSectionRenamePreview,
  MapTilesetChangePreview,
  MapTilesetChangeRequest,
  TilesetCatalogEntry,
  TilesetCatalogResult,
  MapRecordEditRequest,
  BgEventKindPreview,
  BgEventKindRequestPayload,
  TilesetEditRequest,
  TilesetEditResult
} from '@gen3/contracts'
import { tilesetEditResultSchema } from '@gen3/contracts'
import {
  addConnection,
  addEvent,
  asConnectionDirection,
  draftFromProjectTileset,
  combineEdits,
  editEvent,
  editMapHeader,
  planAreaAdd,
  planAreaRateEdit,
  planAreaRemove,
  planEncounterEntryAdd,
  planLayoutPaint,
  planLayoutResize,
  planEmit,
  planGroupMembership,
  planLayoutEntry,
  planLayoutTilesetChange,
  planTilesetMetatileWrite,
  planTilesetPaletteWrite,
  layoutIdFor,
  mapIdFor,
  planMapCreate,
  emitJson,
  PATHS,
  planScriptInclude,
  type EmitFile,
  planSlotEdit,
  planMapWrite,
  connectionDirectionName,
  mirroredOffset,
  offsetConnection,
  oppositeDirection,
  removeConnection,
  removeEvent,
  resolveValue,
  type EncounterWritePlan,
  type ExpansionMap,
  type MapWritePlan,
  type TilesetWritePlan,
  planRegionLayoutPaint,
  planHealLocationShift,
  readConnections,
  readHealLocationsJson,
  type ConnectionDirectionName,
  type HealLocationFile,
  type HealLocationWritePlan,
  type MapEdit
} from '@gen3/expansion'
import {
  blocks,
  describeDraftLocation,
  validateTilesetDraft,
  withAttributes,
  withColor,
  withEntry,
  anchorShift,
  describeBlockers,
  resizeBlockers,
  seamShift,
  type EdgeSeam,
  type MapEdge,
  type MapProfileDefinition,
  type PlacedOnMap,
  type ResizeShift
} from '@gen3/rom-maps'
import { BG_EVENT_KINDS } from './bg-event-kind'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'
import { sharedLayoutRefusal } from './map-layout-resize'
import { LONGEST_VANILLA_SECTION_NAME } from './region-section-rename'

/**
 * Turning an editor operation on a project into a previewed, stageable write.
 *
 * The point of this module is that the renderer does not change. It sends the
 * same `MapPaintRequest` it sends for a ROM and gets back the same
 * `ChangeSetPreview`; only the arm of that preview differs — `files` instead of
 * `patches`, because a project edit is a file rather than bytes at an offset.
 *
 * Staging matters as much as planning. The plan is held under the id the
 * renderer is shown, so the thing a person approves is the thing that gets
 * written — not a fresh plan computed later against a file that may have moved
 * under us in between.
 */

export function previewProjectPaint(
  session: ExpansionDocumentSession,
  request: MapPaintRequest
): ChangeSetPreview {
  const name = session.groups.groups[request.group]?.[request.number]
  if (!name) throw new Error(`No map at group ${request.group}, number ${request.number}`)

  const map = session.map(name)
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) throw new Error(`${name} names layout ${map.layout}, which does not exist`)

  // The bound the binary backend enforces in `prepareCellWrites`: past the
  // secondary's last block an id paints nothing the game can draw. A stamp
  // lifted from a map with a larger tileset is how one arrives here.
  const secondary = layout.secondaryTileset ? session.tileset(layout.secondaryTileset) : null
  const metatileCount = 512 + (secondary?.metatileCount ?? 0)
  for (const edit of request.edits) {
    if (edit.metatileId !== undefined && edit.metatileId >= metatileCount)
      throw new Error(`Metatile ${edit.metatileId} is not supplied by this map's tilesets`)
  }

  const planned = planLayoutPaint(
    session.rootPath,
    layout,
    session.layoutGrid(layout),
    request.edits
  )
  // The history lists a project change by its plan's reason, so a title the
  // renderer gave becomes the reason.
  const plan = request.title ? { ...planned, reason: request.title } : planned

  const id = randomUUID()
  session.stage(id, plan)

  // A layout is shared. Painting it reaches every map that names it, and that
  // is worth saying before the edit rather than after — the same warning the
  // binary backend gives, and easier to trigger here because a project makes
  // sharing a layout a one-line change.
  const sharedBy = session.layouts.layouts.length
    ? [...session.groups.positions.keys()].filter(
        (other) => session.map(other).layout === layout.id
      ).length
    : 1
  const shared = sharedBy > 1 ? ` — shared by ${sharedBy} maps` : ''

  return {
    id,
    title: request.title ? `${plan.reason}${shared}` : `${plan.reason} on ${name}${shared}`,
    changedByteCount: plan.changedCells * 2,
    canApply: plan.changedCells > 0,
    blockedReason: plan.changedCells > 0 ? null : 'Those tiles already hold what you painted',
    patches: [],
    files: [
      {
        path: layout.blockdataPath,
        summary: `${plan.reason}${shared}`,
        // Block data never changes length; a paint rewrites cells in place.
        byteDelta: 0
      }
    ]
  }
}

/**
 * An event edit on a project, staged the same way a paint is.
 *
 * The map that owns the events is the one written — a map sharing another's
 * events has none of its own, and editing "its" events means editing the
 * owner's. That is worth saying in the preview title, because the change
 * reaches every map that shares them.
 */
export function previewProjectEventEdit(
  session: ExpansionDocumentSession,
  request: EventEditRequest
): ChangeSetPreview {
  const { map, owner, shared } = eventTarget(session, request.group, request.number)

  const plan = planMapWrite(
    owner,
    editEvent(session.symbols, request.kind, request.index, warpAware(session, request))
  )
  return stagePlan(session, plan, map.name, shared)
}

/**
 * Several events moved, as one rewrite of the map's file.
 *
 * The reason this exists rather than a loop over `previewProjectEventEdit`:
 * the writer refuses a plan whose file changed since it was made, so applying
 * the first move invalidated the plans already made for the rest and a range
 * failed with "map.json changed since this edit was planned". Composed into
 * one edit there is one plan, one write, and one entry in the history.
 */
export function previewProjectEventMoves(
  session: ExpansionDocumentSession,
  request: EventMovesRequest
): ChangeSetPreview {
  const { map, owner, shared } = eventTarget(session, request.group, request.number)

  const edits = request.moves.map((move) =>
    editEvent(session.symbols, move.kind, move.index, { x: move.x, y: move.y })
  )
  const reason =
    request.title ??
    (request.moves.length === 1
      ? `Move ${request.moves[0]?.kind} ${request.moves[0]?.index}`
      : `Move ${request.moves.length} events`)

  const staged = stagePlan(
    session,
    planMapWrite(owner, combineEdits(reason, edits)),
    map.name,
    shared
  )
  // A given title already names the map.
  return request.title ? { ...staged, title: request.title } : staged
}

/**
 * Several events removed, as one rewrite of the map's file.
 *
 * Applied highest index first within each kind. Removing an event shifts every
 * later one in the same array down by one, so ascending order would delete the
 * wrong people from the second removal onwards — quietly, since every index
 * involved still exists. Sorting is done here rather than asked of the caller
 * because the caller cannot see the arrays.
 */
export function previewProjectEventRemovals(
  session: ExpansionDocumentSession,
  request: EventRemovalsRequest
): ChangeSetPreview {
  const { map, owner, shared } = eventTarget(session, request.group, request.number)

  // An object a script names cannot go — `removeEvent` refuses it, because
  // deleting it deletes the `LOCALID_` constant and every script using it
  // stops linking. Selecting a rectangle over a town catches those NPCs
  // whether or not they were meant, and failing the whole range over one of
  // them makes the gesture useless on exactly the maps that have a story.
  // They are kept back instead; not deleting something is always safe.
  const named = new Set<number>()
  const objects = (owner.raw.object_events ?? []) as Record<string, unknown>[]
  objects.forEach((object, index) => {
    const localId = object['local_id']
    if (typeof localId === 'string' && localId !== '' && localId !== '0') named.add(index)
  })

  const removable = request.removals.filter(
    (one) => !(one.kind === 'object' && named.has(one.index))
  )
  if (removable.length === 0) {
    const first = request.removals.find((one) => one.kind === 'object' && named.has(one.index))
    const label = first ? String(objects[first.index]?.['local_id']) : 'a script'
    throw new Error(
      `Nothing was removed: ${request.removals.length === 1 ? 'that object is' : 'every object selected is'} ` +
        `named by scripts (${label}). Clear the references first, or clear the local id.`
    )
  }

  const kept = request.removals.length - removable.length
  const ordered = [...removable].sort((a, b) =>
    a.kind === b.kind ? b.index - a.index : a.kind.localeCompare(b.kind)
  )
  const reason =
    (ordered.length === 1
      ? `Remove ${ordered[0]?.kind} ${ordered[0]?.index}`
      : `Remove ${ordered.length} events`) + (kept > 0 ? `, keeping ${kept} named by scripts` : '')
  const edits = ordered.map((one) => removeEvent(one.kind, one.index))

  return stagePlan(session, planMapWrite(owner, combineEdits(reason, edits)), map.name, shared)
}

/**
 * A warp's destination, in the vocabulary the project stores it in.
 *
 * The one field where the two backends genuinely disagree about what the
 * answer *is*. A ROM warp holds a group and a map number, so that is what the
 * editor sends; a project warp holds `dest_map: "MAP_GRANITE_CAVE_1F"`, and
 * the writer had no field of either name — so choosing a destination answered
 * "a warp event has no field called destinationGroup" and there was no way to
 * point a warp anywhere on a project at all.
 *
 * Translated here rather than in the renderer because only the session knows
 * the project's map table, and translated to the map's *own* declared id
 * rather than a name built from the directory: the two are conventionally
 * related and nothing enforces it, which is the same reason reads go through
 * `mapIds`.
 */
function warpAware(
  session: ExpansionDocumentSession,
  request: EventEditRequest
): Record<string, number | string> {
  const changes: Record<string, number | string> = { ...request.changes }
  if (request.kind !== 'warp') return changes

  const group = changes['destinationGroup']
  const number = changes['destinationNumber']
  if (group === undefined && number === undefined) return changes

  // Either half may be absent when only the other moved, so the one that is
  // not changing is read from the warp as it stands.
  const warp = session.map(session.groups.groups[request.group]?.[request.number] ?? '')
  const current = warp.warpEvents[request.index]
  const at = session.groups.positions.get(
    session.mapIds.get(String(current?.dest_map ?? '')) ?? String(current?.dest_map ?? '')
  )
  const toGroup = typeof group === 'number' ? group : (at?.group ?? 0)
  const toNumber = typeof number === 'number' ? number : (at?.number ?? 0)

  const name = session.groups.groups[toGroup]?.[toNumber]
  if (!name) {
    throw new Error(`This project has no map at group ${toGroup}, number ${toNumber}`)
  }

  delete changes['destinationGroup']
  delete changes['destinationNumber']
  changes['destinationMap'] = session.map(name).id
  return changes
}

/**
 * A sign, a buried item and a secret base entrance, swapped for one another.
 *
 * All three are the same kind of record with a different `type` in it, so a
 * sign placed where an item was wanted used to mean deleting it and starting
 * again — throwing away its position for nothing. The ROM has had this control
 * for a while; a project had it on screen and it did nothing, because the
 * control compared a byte and a project has no byte.
 *
 * Crossing between the three throws work away and says so. A sign's script and
 * an item's identity are not the same field under a different name, and moving
 * between them cannot carry one across — so what goes is named in the terms of
 * what it is now, and the fields the new kind needs are written with the
 * defaults the decomp's own maps use.
 */
export function previewProjectBgEventKind(
  session: ExpansionDocumentSession,
  request: BgEventKindRequestPayload
): BgEventKindPreview {
  const target = BG_EVENT_KINDS.find((entry) =>
    request.key === undefined ? entry.value === request.kind : entry.key === request.key
  )
  if (!target) {
    throw new Error(`${request.key ?? request.kind} is not a background event kind.`)
  }

  const { map, owner, shared } = eventTarget(session, request.group, request.number)
  const raw = owner.bgEvents[request.index] as Record<string, unknown> | undefined
  if (!raw) throw new Error(`${owner.name} has no sign or hidden item ${request.index + 1}.`)

  const fromType = String(raw.type ?? '')
  const from = BG_EVENT_KINDS.find(
    (entry) => entry.key === bgKindKeyOfRecord(fromType, String(raw.player_facing_dir ?? ''))
  )
  if (from?.key === target.key) throw new Error('That is already what this event is.')

  const crossesFamily = from?.family !== target.family
  const discarded = !crossesFamily
    ? ''
    : fromType === 'sign'
      ? `its script ${String(raw.script ?? '0x0')}`
      : fromType === 'hidden_item'
        ? `${String(raw.item ?? 'its item')} and the flag ${String(raw.flag ?? '0')}`
        : `secret base id ${String(raw.secret_base_id ?? 0)}`

  const plan = planMapWrite(owner, {
    reason: `Make ${owner.name} background event ${request.index + 1} ${target.label.toLowerCase()}`,
    apply: (document) => {
      const events = document.bg_events
      if (!Array.isArray(events) || !events[request.index]) {
        throw new Error(`${owner.name} has no background event ${request.index + 1}`)
      }
      const event = events[request.index] as Record<string, unknown>
      // Everything the old kind owned goes, so no field survives into a record
      // where it means nothing — which is what a file the build reads would
      // otherwise carry forever.
      for (const field of BG_FIELDS) delete event[field]
      event.type = TYPE_OF[target.family]
      if (target.family === 'sign') {
        event.player_facing_dir = FACING_OF[target.key]
        // Kept when it stays a sign: the whole point of the five sign kinds is
        // that they are the same sign read from different sides.
        event.script = crossesFamily ? '0x0' : String(raw.script ?? '0x0')
      } else if (target.family === 'hidden-item') {
        // The defaults the decomp's own maps use for a fresh one. `flag` is
        // what remembers it has been picked up, and there is nothing sensible
        // to guess — `0` is visibly wrong rather than quietly wrong.
        event.item = 'ITEM_NONE'
        event.flag = '0'
        event.quantity = 1
        event.underfoot = false
      } else {
        event.secret_base_id = 0
      }
    }
  })

  return {
    ...stagePlan(session, plan, map.name, shared),
    fromLabel: from?.label ?? fromType,
    toLabel: target.label,
    payloadCleared: crossesFamily,
    discarded
  }
}

/** Every field any of the three kinds owns, so a swap leaves none of the old one. */
const BG_FIELDS = [
  'script',
  'player_facing_dir',
  'item',
  'flag',
  'quantity',
  'underfoot',
  'secret_base_id'
] as const

const TYPE_OF: Readonly<Record<'sign' | 'hidden-item' | 'secret-base', string>> = {
  sign: 'sign',
  'hidden-item': 'hidden_item',
  'secret-base': 'secret_base'
}

const FACING_OF: Readonly<Record<string, string>> = {
  'sign-any': 'BG_EVENT_PLAYER_FACING_ANY',
  'sign-north': 'BG_EVENT_PLAYER_FACING_NORTH',
  'sign-south': 'BG_EVENT_PLAYER_FACING_SOUTH',
  'sign-east': 'BG_EVENT_PLAYER_FACING_EAST',
  'sign-west': 'BG_EVENT_PLAYER_FACING_WEST'
}

/** The same reading the map render does, kept here so a write and a row agree. */
function bgKindKeyOfRecord(type: string, facing: string): string {
  if (type === 'hidden_item') return 'hidden-item'
  if (type === 'secret_base') return 'secret-base'
  if (type !== 'sign') return ''
  const side = /^BG_EVENT_PLAYER_FACING_(NORTH|SOUTH|EAST|WEST)$/u.exec(facing)
  return side === null ? 'sign-any' : `sign-${side[1].toLowerCase()}`
}

export function previewProjectEventRemove(
  session: ExpansionDocumentSession,
  request: MapEventRemoveRequest
): ChangeSetPreview {
  const { map, owner, shared } = eventTarget(session, request.group, request.number)

  const plan = planMapWrite(owner, removeEvent(request.kind, request.index))
  return stagePlan(session, plan, map.name, shared)
}

function eventTarget(
  session: ExpansionDocumentSession,
  group: number,
  number: number
): { map: ExpansionMap; owner: ExpansionMap; shared: string | null } {
  const name = session.groups.groups[group]?.[number]
  if (!name) throw new Error(`No map at group ${group}, number ${number}`)

  const map = session.map(name)
  if (!map.sharedEventsMap) return { map, owner: map, shared: null }

  return { map, owner: session.map(map.sharedEventsMap), shared: map.sharedEventsMap }
}

function stagePlan(
  session: ExpansionDocumentSession,
  plan: MapWritePlan,
  mapName: string,
  shared: string | null
): ChangeSetPreview {
  const id = randomUUID()
  session.stage(id, plan)

  const where = shared ? `${mapName}, whose events live on ${shared}` : mapName
  const byteDelta = plan.after.length - plan.before.length

  return {
    id,
    title: `${plan.reason} on ${where}`,
    changedByteCount: Math.abs(byteDelta),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That change leaves the file as it is' : null,
    patches: [],
    files: [
      {
        path: plan.path.slice(session.rootPath.length + 1),
        // Said here rather than only in the docs: a file the tool is about to
        // rewrite that was not canonically formatted will also be reindented,
        // and the diff will carry lines nobody edited.
        summary: plan.wasCanonical
          ? plan.reason
          : `${plan.reason} — this file is not canonically formatted, so the diff will also reindent it`,
        byteDelta
      }
    ]
  }
}

export function previewProjectEventAdd(
  session: ExpansionDocumentSession,
  request: MapEventAddRequest
): ChangeSetPreview {
  const { map, owner, shared } = eventTarget(session, request.group, request.number)

  const plan = planMapWrite(
    owner,
    addEvent(session.symbols, request.kind, request.values, request.bgKind, request.copyOf)
  )
  return stagePlan(session, plan, map.name, shared)
}

/**
 * A map header edit.
 *
 * Unlike events, this always writes the map's own file — a map that shares
 * events still has its own header, and its music and weather are its own.
 */
export function previewProjectRecordEdit(
  session: ExpansionDocumentSession,
  request: MapRecordEditRequest
): ChangeSetPreview {
  const name = session.groups.groups[request.group]?.[request.number]
  if (!name) throw new Error(`No map at group ${request.group}, number ${request.number}`)

  if (request.target.record === 'header') {
    const plan = planMapWrite(session.map(name), editMapHeader(session.symbols, request.changes))
    return stagePlan(session, plan, name, null)
  }

  if (request.target.record === 'encounter-area') {
    const rate = request.changes.encounterRate
    if (rate === undefined) {
      throw new Error('The only editable field on an encounter area is its rate')
    }
    return stageEncounter(
      session,
      planAreaRateEdit(session.rootPath, session.map(name).id, request.target.area, rate)
    )
  }

  if (request.target.record === 'encounter-slot') {
    return stageEncounter(
      session,
      planSlotEdit(
        session.rootPath,
        session.encounterSymbols,
        session.map(name).id,
        request.target.area,
        request.target.slot,
        {
          species: request.changes.species,
          minLevel: request.changes.minLevel,
          maxLevel: request.changes.maxLevel
        }
      )
    )
  }

  if (request.target.record === 'connection') {
    // Only the offset is editable in place. Changing which map a connection
    // leads to is `previewProjectConnectionAdd` — it replaces the join and
    // writes the far map's half, which an in-place field edit would not.
    const offset = request.changes.offset
    if (offset === undefined) {
      throw new Error('The only editable field on a connection is its offset')
    }
    return previewProjectConnectionOffset(session, {
      sessionId: '',
      group: request.group,
      number: request.number,
      index: request.target.index,
      offset
    })
  }

  // Every record kind is handled, so this is unreachable and the compiler
  // knows it. Left as an exhaustiveness check rather than deleted: a fifth kind
  // added to the union fails here at build time instead of falling through to
  // whichever branch happened to be last.
  const unhandled: never = request.target
  throw new Error(`Editing a ${JSON.stringify(unhandled)} record is not built for projects yet`)
}

export function previewProjectAreaAdd(
  session: ExpansionDocumentSession,
  request: EncounterAreaAddRequest
): ChangeSetPreview {
  const map = requireMap(session, request.group, request.number)
  return stageEncounter(
    session,
    planAreaAdd(session.rootPath, map.id, request.kind, request.encounterRate)
  )
}

export function previewProjectAreaRemove(
  session: ExpansionDocumentSession,
  request: EncounterAreaRemoveRequest
): ChangeSetPreview {
  const map = requireMap(session, request.group, request.number)
  return stageEncounter(session, planAreaRemove(session.rootPath, map.id, request.kind))
}

export function previewProjectEntryAdd(
  session: ExpansionDocumentSession,
  request: EncounterEntryAddRequest
): ChangeSetPreview {
  const map = requireMap(session, request.group, request.number)
  return stageEncounter(session, planEncounterEntryAdd(session.rootPath, map.id))
}

function requireMap(
  session: ExpansionDocumentSession,
  group: number,
  number: number
): ExpansionMap {
  const name = session.groups.groups[group]?.[number]
  if (!name) throw new Error(`No map at group ${group}, number ${number}`)
  return session.map(name)
}

/**
 * Stages an encounter plan.
 *
 * The reason already names the version where one applies — the plan builder
 * appends it — so an edit that landed on a FireRed table says so in the preview
 * rather than appearing to do nothing in the game somebody is playing.
 */
function stageEncounter(
  session: ExpansionDocumentSession,
  plan: EncounterWritePlan
): ChangeSetPreview {
  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That change leaves the file as it is' : null,
    patches: [],
    files: [
      {
        path: plan.path.slice(session.rootPath.length + 1),
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

/* --------------------------------------------------------------- connections */

/**
 * Joining two maps, both halves in one change.
 *
 * The far map's file is written in the same batch, so undo takes both back and
 * a failure between them cannot leave a map joined to a neighbour that does not
 * join back — which reads as an engine bug rather than as one write that did
 * not land.
 *
 * A destination outside the project is not an error. It is a one-way join, said
 * so in `oneSided`, and the panel shows that rather than pretending both halves
 * were written.
 */
export function previewProjectConnectionAdd(
  session: ExpansionDocumentSession,
  request: MapConnectionAddRequest
): ConnectionPairPreview {
  const nearName = requireName(session, request.group, request.number)
  const direction = connectionDirectionName(request.direction)
  if (!direction) throw new Error(`${request.direction} is not a connection direction`)

  const near = session.map(nearName)
  const farName = session.groups.groups[request.destinationGroup]?.[request.destinationNumber]
  if (!farName) {
    throw new Error(
      `No map at group ${request.destinationGroup}, number ${request.destinationNumber}`
    )
  }
  const far = session.map(farName)

  const nearPlan = planMapWrite(
    near,
    addConnection({ map: far.id, offset: request.offset, direction })
  )

  if (!request.mirror) {
    return {
      ...stagePlan(session, nearPlan, nearName, null),
      reciprocal: null,
      oneSided: 'A one-way join was asked for'
    }
  }

  const farPlan = planMapWrite(
    far,
    addConnection({
      map: near.id,
      offset: mirroredOffset(direction, request.offset),
      direction: oppositeDirection(direction)
    })
  )

  return {
    ...stageBatch(session, `Connect ${nearName} ${direction} to ${farName}`, [nearPlan, farPlan]),
    reciprocal: {
      group: request.destinationGroup,
      number: request.destinationNumber,
      // The far map's connection list is rewritten whole and ordered, so the
      // new entry's index is where the sort put it, not where it was appended.
      index: farPlanIndex(farPlan, near.id)
    },
    oneSided: ''
  }
}

export function previewProjectConnectionRemove(
  session: ExpansionDocumentSession,
  request: MapConnectionRemoveRequest
): ConnectionRemovePreview {
  const nearName = requireName(session, request.group, request.number)
  const near = session.map(nearName)
  const existing = near.connections[request.index]
  if (!existing) throw new Error(`${nearName} has no connection ${request.index}`)

  const nearPlan = planMapWrite(
    near,
    removeConnection(asConnectionDirection(existing.direction), existing.map)
  )
  const emptiedList = near.connections.length === 1

  // The far map is found by the constant the connection names, not by a group
  // and number the caller supplied — the record itself is the only thing that
  // says which map this actually joins.
  const farName = request.mirror ? directoryFor(session, existing.map) : null
  if (!farName) {
    return {
      ...stagePlan(session, nearPlan, nearName, null),
      reciprocal: null,
      oneSided: request.mirror
        ? `${existing.map} is not a map in this project`
        : 'Only this side was asked for',
      emptiedList
    }
  }

  const far = session.map(farName)
  const farPlan = planMapWrite(
    far,
    removeConnection(oppositeDirection(asConnectionDirection(existing.direction)), near.id)
  )

  return {
    ...stageBatch(session, `Disconnect ${nearName} from ${farName}`, [nearPlan, farPlan]),
    reciprocal: null,
    oneSided: '',
    emptiedList
  }
}

/**
 * Sliding a join along its shared edge.
 *
 * Both halves again, and the far one takes the negated offset: each map
 * measures the shift from its own side, so writing the same number to both
 * moves the maps apart instead of together.
 */
export function previewProjectConnectionOffset(
  session: ExpansionDocumentSession,
  request: ConnectionOffsetRequestPayload
): ConnectionOffsetPreview {
  const nearName = requireName(session, request.group, request.number)
  const near = session.map(nearName)
  const existing = near.connections[request.index]
  if (!existing) throw new Error(`${nearName} has no connection ${request.index}`)

  const nearPlan = planMapWrite(
    near,
    offsetConnection(asConnectionDirection(existing.direction), request.offset)
  )
  const farName = directoryFor(session, existing.map)
  const plans = [nearPlan]

  if (farName) {
    plans.push(
      planMapWrite(
        session.map(farName),
        offsetConnection(
          oppositeDirection(asConnectionDirection(existing.direction)),
          mirroredOffset(asConnectionDirection(existing.direction), request.offset)
        )
      )
    )
  }

  const preview =
    plans.length === 1
      ? stagePlan(session, nearPlan, nearName, null)
      : stageBatch(session, `Shift ${nearName} ↔ ${farName}`, plans)

  return {
    ...preview,
    offset: request.offset,
    reciprocal: null,
    oneSided: farName ? '' : `${existing.map} is not a map in this project`
  }
}

/** Where a freshly written connection ended up, since the list is kept ordered. */
function farPlanIndex(plan: MapWritePlan, towards: string): number {
  const after = JSON.parse(plan.after) as { connections?: { map: string }[] }
  const at = (after.connections ?? []).findIndex((entry) => entry.map === towards)
  return at < 0 ? 0 : at
}

/** The directory a `MAP_*` constant names, or null when the project has none. */
function directoryFor(session: ExpansionDocumentSession, id: string): string | null {
  for (const group of session.groups.groups) {
    for (const name of group) {
      try {
        if (session.map(name).id === id) return name
      } catch {
        continue
      }
    }
  }
  return null
}

function requireName(session: ExpansionDocumentSession, group: number, number: number): string {
  const name = session.groups.groups[group]?.[number]
  if (!name) throw new Error(`No map at group ${group}, number ${number}`)
  return name
}

/** One preview over several file writes, staged as a single undoable change. */
function stageBatch(
  session: ExpansionDocumentSession,
  reason: string,
  plans: readonly MapWritePlan[]
): ChangeSetPreview {
  const id = randomUUID()
  session.stage(id, batchPlan(reason, plans))

  const unchanged = plans.every((plan) => plan.unchanged)
  return {
    id,
    title: reason,
    changedByteCount: plans.reduce(
      (total, plan) => total + Math.abs(plan.after.length - plan.before.length),
      0
    ),
    canApply: !unchanged,
    blockedReason: unchanged ? 'That change leaves both files as they are' : null,
    patches: [],
    files: plans.map((plan) => ({
      path: plan.path.slice(session.rootPath.length + 1),
      summary: plan.wasCanonical
        ? plan.reason
        : `${plan.reason} — this file is not canonically formatted, so the diff will also reindent it`,
      byteDelta: plan.after.length - plan.before.length
    }))
  }
}

/* ------------------------------------------------------------------- resize */

/**
 * Changing a map's dimensions.
 *
 * Two files that must agree — `map.bin` has no header saying how wide it is,
 * `layouts.json` does — so they go as one batch. Written separately, a reader
 * sees bytes and a declared size that disagree, which this tool's own painter
 * refuses and the game draws as garbage.
 *
 * Shrinking loses cells, and the count is in the preview rather than only in
 * the outcome. Nothing here asks twice; the panel has the number before the
 * button.
 */
export function previewProjectLayoutResize(
  session: ExpansionDocumentSession,
  request: MapLayoutResizeRequest
): ChangeSetPreview {
  const name = session.groups.groups[request.group]?.[request.number]
  if (!name) throw new Error(`No map at group ${request.group}, number ${request.number}`)

  const map = session.map(name)
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) throw new Error(`${name} names layout ${map.layout}, which does not exist`)

  // A layout is shared, and resizing one reaches every map that names it —
  // which is a different thing from painting a shared layout, because the maps
  // that share it are silently made a size nobody chose for them.
  const sharers = [...session.groups.positions.keys()].filter(
    (other) => session.map(other).layout === layout.id
  )
  if (sharers.length > 1 && !request.acceptShared) {
    throw new Error(
      `${layout.id} is shared by ${sharers.length} maps (${sharers.slice(0, 4).join(', ')}` +
        `${sharers.length > 4 ? ', …' : ''}); resizing it changes all of them`
    )
  }

  // An anchor asks for everything on the map to stay with its ground; without
  // one this is the resize it always was, and checks nothing it never checked.
  const shift = anchorShift(request.anchor, layout, request)
  const moves = shift.dx !== 0 || shift.dy !== 0
  let carried: (MapWritePlan | HealLocationWritePlan)[] = []
  let scriptNote = ''
  if (request.anchor !== undefined) {
    if (moves && sharers.length > 1) throw new Error(sharedLayoutRefusal(sharers.length))
    const borrower = [...session.groups.positions.keys()].find(
      (other) => session.map(other).sharedEventsMap === name
    )
    if (moves && (map.sharedEventsMap || borrower)) {
      // The events are one list read on two maps; moving them for this one
      // misplaces them on the other.
      throw new Error(
        `${map.sharedEventsMap ? `${name} borrows the events of ${map.sharedEventsMap}` : `${borrower} borrows ${name}'s events`}, ` +
          'so moving them would move them on both maps. Keep the top-left corner fixed.'
      )
    }

    const onMap = projectPlacements(session, map)
    const blockers = resizeBlockers(layout, request, shift, onMap.placed, onMap.seams)
    if (blockers.length > 0) throw new Error(describeBlockers(blockers))
    if (moves) {
      carried = projectMovePlans(session, map, shift, onMap.seams)
      const references = scriptCoordinateReferences(session.rootPath, map)
      if (references.length > 0) {
        scriptNote =
          ` — ${references.length} script line${references.length === 1 ? '' : 's'} place ` +
          `things here by coordinate and were not changed: ${references.slice(0, 3).join('; ')}` +
          `${references.length > 3 ? '; …' : ''}`
      }
    }
  }

  const plan = planLayoutResize(
    session.rootPath,
    layout,
    request.width,
    request.height,
    {
      metatileId: request.fillMetatileId,
      collision: request.fillCollision,
      elevation: request.fillElevation
    },
    { x: shift.dx, y: shift.dy }
  )

  const id = randomUUID()
  session.stage(id, batchPlan(plan.blockData.reason, [plan.blockData, plan.index, ...carried]))

  const shared = sharers.length > 1 ? ` — shared by ${sharers.length} maps` : ''
  const lost =
    plan.droppedCells > 0
      ? `, losing ${plan.droppedCells} cell${plan.droppedCells === 1 ? '' : 's'}`
      : ''

  return {
    id,
    title: `Resize ${name} to ${request.width}×${request.height}${lost}${shared}${scriptNote}`,
    changedByteCount:
      Math.abs(plan.blockData.after.length - plan.blockData.before.length) +
      Math.abs(plan.index.after.length - plan.index.before.length) +
      carried.reduce(
        (total, moved) => total + Math.abs(moved.after.length - moved.before.length),
        0
      ),
    canApply: !(
      plan.index.unchanged && plan.blockData.after.length === plan.blockData.before.length
    ),
    blockedReason:
      plan.index.unchanged && plan.blockData.after.length === plan.blockData.before.length
        ? 'That map is already this size'
        : null,
    patches: [],
    files: [
      {
        path: layout.blockdataPath,
        summary: `${plan.blockData.reason}${shared}${lost}`,
        byteDelta: plan.blockData.after.length - plan.blockData.before.length
      },
      {
        path: 'data/layouts/layouts.json',
        summary: plan.index.wasCanonical
          ? plan.index.reason
          : `${plan.index.reason} — this file is not canonically formatted, so the diff will also reindent it`,
        byteDelta: plan.index.after.length - plan.index.before.length
      },
      ...carried.map((moved) => ({
        path: relative(session.rootPath, moved.path),
        summary: moved.wasCanonical
          ? moved.reason
          : `${moved.reason} — this file is not canonically formatted, so the diff will also reindent it`,
        byteDelta: moved.after.length - moved.before.length
      }))
    ]
  }
}

/** The project's edge words, as the compass names the shared planner uses. */
const EDGE_FOR_DIRECTION: Readonly<Record<string, MapEdge>> = {
  up: 'North',
  down: 'South',
  left: 'West',
  right: 'East'
}

const EVENT_LISTS = [
  ['object_events', 'person'],
  ['warp_events', 'warp'],
  ['coord_events', 'trigger'],
  ['bg_events', 'sign']
] as const

interface ProjectSeam extends EdgeSeam {
  readonly direction: ConnectionDirectionName
  readonly towards: string
  /** The neighbour's directory, when the project has it. */
  readonly farName: string | null
}

/**
 * What stands on a project map, and its edge connections.
 *
 * Heal points come from `heal_locations.json`, both halves: where flying lands
 * and where a whiteout wakes you. A project without that file (pokeemerald
 * before the JSON move keeps them in a header) has none this can see, and so
 * none it can move — said here because it is the one thing a resize of such a
 * project would leave behind.
 */
function projectPlacements(
  session: ExpansionDocumentSession,
  map: ExpansionMap
): { placed: PlacedOnMap[]; seams: ProjectSeam[] } {
  const lists: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
    object_events: map.objectEvents,
    warp_events: map.warpEvents,
    coord_events: map.coordEvents,
    bg_events: map.bgEvents
  }
  const placed: PlacedOnMap[] = EVENT_LISTS.flatMap(([list, word]) =>
    lists[list].map((event, index) => ({
      name:
        typeof event.local_id === 'string'
          ? `${word} ${index} (${event.local_id})`
          : `${word} ${index}`,
      x: Number(event.x),
      y: Number(event.y)
    }))
  )

  let heal: HealLocationFile | null = null
  try {
    heal = readHealLocationsJson(session.rootPath)
  } catch {
    heal = null
  }
  for (const record of heal?.locations ?? []) {
    if (record.map === map.id) placed.push({ name: record.id, x: record.x, y: record.y })
    if (record.respawnMap === map.id) {
      placed.push({
        name: `${record.id}'s respawn point`,
        x: record.effectiveRespawnX,
        y: record.effectiveRespawnY
      })
    }
  }

  const seams: ProjectSeam[] = []
  for (const connection of map.connections) {
    const edge = EDGE_FOR_DIRECTION[connection.direction]
    if (!edge) continue
    const farName = directoryFor(session, connection.map)
    const farLayout = farName ? session.layouts.byId.get(session.map(farName).layout) : undefined
    seams.push({
      name: connection.map,
      edge,
      offset: connection.offset,
      neighbourLength: farLayout
        ? edge === 'West' || edge === 'East'
          ? farLayout.height
          : farLayout.width
        : 1,
      direction: asConnectionDirection(connection.direction),
      towards: connection.map,
      farName
    })
  }
  return { placed, seams }
}

/**
 * The files that carry everything along: this map's `map.json`, each
 * neighbour's, and `heal_locations.json` when a point is on this map.
 *
 * Edited in place rather than through `offsetConnection`, which re-sorts the
 * whole list — fine for a drag, but here it would reorder a connection list
 * nobody asked to touch. The neighbour's half moves by the opposite amount:
 * the same rule `previewProjectConnectionOffset` writes with `mirroredOffset`,
 * applied as a change to what the far file holds, so a pair a hack made
 * asymmetric on purpose stays as it was.
 */
function projectMovePlans(
  session: ExpansionDocumentSession,
  map: ExpansionMap,
  shift: ResizeShift,
  seams: readonly ProjectSeam[]
): (MapWritePlan | HealLocationWritePlan)[] {
  const plans: (MapWritePlan | HealLocationWritePlan)[] = [
    planMapWrite(map, {
      reason: `Move everything on ${map.name} by ${shift.dx}, ${shift.dy}`,
      apply: (document) => {
        for (const [list] of EVENT_LISTS) {
          for (const event of (document[list] ?? []) as Record<string, unknown>[]) {
            event.x = Number(event.x) + shift.dx
            event.y = Number(event.y) + shift.dy
          }
        }
        for (const connection of readConnections(document)) {
          const edge = EDGE_FOR_DIRECTION[connection.direction]
          if (edge) {
            ;(connection as { offset: number }).offset += seamShift(edge, shift)
          }
        }
      }
    })
  ]

  const farEdits = new Map<string, MapEdit[]>()
  for (const seam of seams) {
    const delta = seamShift(seam.edge, shift)
    if (delta === 0 || !seam.farName) continue
    const back = oppositeDirection(seam.direction)
    const edits = farEdits.get(seam.farName) ?? []
    edits.push({
      reason: `Move the ${back} connection to ${map.id} by ${-delta}`,
      apply: (document) => {
        for (const connection of readConnections(document)) {
          if (connection.direction === back && connection.map === map.id) {
            ;(connection as { offset: number }).offset -= delta
          }
        }
      }
    })
    farEdits.set(seam.farName, edits)
  }
  for (const [farName, edits] of farEdits) {
    const reason = edits.length === 1 ? edits[0].reason : `Move ${farName}'s connections back`
    plans.push(planMapWrite(session.map(farName), combineEdits(reason, edits)))
  }

  const heal = planHealLocationShift(session.rootPath, map.id, shift.dx, shift.dy)
  if (heal) plans.push(heal)
  return plans.filter((plan) => !plan.unchanged)
}

/** Script commands that name a tile on the map they run on. */
const OWN_COORDINATE_COMMANDS = /\b(setobjectxy|setobjectxyperm|setmetatile)\b/u

/**
 * Lines of script that will not follow the map, found by reading them.
 *
 * Not fixed — a coordinate in a script is an argument among others and only
 * its author knows which tile it meant — but cheap to find on a project: this
 * map's own scripts for the commands that name a tile, and every script for a
 * warp onto this map by x and y (a warp by id follows the warp event, which
 * moved). About two thousand small files; a fraction of a second.
 */
function scriptCoordinateReferences(rootPath: string, map: ExpansionMap): string[] {
  const warpHere = new RegExp(
    `\\b(warp\\w*|set\\w*warp)\\b\\s*\\(?\\s*${map.id}\\s*,\\s*[^,\\s)]+\\s*,\\s*[^,\\s)]+`,
    'u'
  )
  const files: string[] = []
  const mapsRoot = join(rootPath, 'data/maps')
  for (const directory of readdirSync(mapsRoot)) {
    // Where a map is written in poryscript, its `scripts.inc` is the compiler's
    // output, and reading both would report every line twice.
    const pory = join(mapsRoot, directory, 'scripts.pory')
    files.push(existsSync(pory) ? pory : join(mapsRoot, directory, 'scripts.inc'))
  }
  try {
    for (const file of readdirSync(join(rootPath, 'data/scripts'))) {
      if (file.endsWith('.inc')) files.push(join(rootPath, 'data/scripts', file))
    }
  } catch {
    // A project without shared scripts has none to search.
  }
  const ownDirectory = join(mapsRoot, map.name)

  const found: string[] = []
  for (const file of files) {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const own = file.startsWith(`${ownDirectory}/`)
    if (!text.includes(map.id) && !(own && OWN_COORDINATE_COMMANDS.test(text))) continue
    text.split('\n').forEach((line, at) => {
      if (warpHere.test(line) || (own && OWN_COORDINATE_COMMANDS.test(line))) {
        found.push(`${relative(rootPath, file)}:${at + 1}`)
      }
    })
  }
  return found
}

/* ------------------------------------------------------------------ tilesets */

/**
 * The tilesets a project declares, as the picker's catalog.
 *
 * Keyed by symbol, because that is what a project has — a ROM's entries are
 * keyed by address, and everything that selects one uses `key` so the same
 * picker serves both. `usedByName` is the first map that draws with it, which
 * is the only human handle a tileset gets in either backend.
 */
export function listProjectTilesets(session: ExpansionDocumentSession): TilesetCatalogResult {
  const usedBy = new Map<string, string[]>()
  for (const directory of session.groups.positions.keys()) {
    let layoutId: string
    try {
      layoutId = session.map(directory).layout
    } catch {
      continue
    }
    const layout = session.layouts.byId.get(layoutId)
    if (!layout) continue
    for (const symbol of [layout.primaryTileset, layout.secondaryTileset]) {
      const list = usedBy.get(symbol) ?? []
      list.push(directory)
      usedBy.set(symbol, list)
    }
  }

  const layoutsUsing = new Map<string, number>()
  for (const layout of session.layouts.layouts) {
    for (const symbol of [layout.primaryTileset, layout.secondaryTileset]) {
      layoutsUsing.set(symbol, (layoutsUsing.get(symbol) ?? 0) + 1)
    }
  }

  const entries: TilesetCatalogEntry[] = []
  for (const [symbol, source] of session.tilesetSources) {
    const maps = usedBy.get(symbol) ?? []
    let metatileCount = 0
    try {
      metatileCount = session.tileset(symbol)?.metatileCount ?? 0
    } catch {
      metatileCount = 0
    }

    entries.push({
      key: symbol,
      // A project's tilesets are files. There is no address, and saying zero
      // would be a number somebody could act on.
      address: null,
      symbol,
      isSecondary: source.isSecondary,
      // Source tilesets are stored uncompressed; the build compresses them.
      isCompressed: false,
      metatileCount,
      layoutCount: layoutsUsing.get(symbol) ?? 0,
      mapCount: maps.length,
      usedByLabel: source.relativePath,
      usedByName: maps[0] ?? '',
      issues: []
    })
  }

  const byName = (a: TilesetCatalogEntry, b: TilesetCatalogEntry): number =>
    a.symbol.localeCompare(b.symbol)

  return {
    primary: entries.filter((entry) => !entry.isSecondary).sort(byName),
    secondary: entries.filter((entry) => entry.isSecondary).sort(byName),
    issues: []
  }
}

/**
 * Re-tiling a map, which means re-tiling its layout.
 *
 * Tilesets belong to the layout, not the map — so every map on that layout is
 * re-tiled together or none is, and `acceptShared` is what makes that a
 * decision rather than a surprise. The same rule the binary backend applies,
 * and easier to hit here because a project makes layout sharing a one-line
 * change.
 *
 * The analysis the ROM path returns is about metatiles that would stop
 * existing. This reports the honest zero rather than computing a number it has
 * not measured: the cells are unchanged, and whether a metatile id still means
 * the same picture depends on the new tileset's content, which belongs in the
 * renderer's own comparison rather than in a made-up count here.
 */
export function previewProjectTilesetChange(
  session: ExpansionDocumentSession,
  request: MapTilesetChangeRequest
): MapTilesetChangePreview {
  const name = session.groups.groups[request.group]?.[request.number]
  if (!name) throw new Error(`No map at group ${request.group}, number ${request.number}`)

  const map = session.map(name)
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) throw new Error(`${name} names layout ${map.layout}, which does not exist`)

  const primary = request.primary ?? layout.primaryTileset
  const secondary = request.secondary ?? layout.secondaryTileset

  for (const [role, symbol] of [
    ['primary', primary],
    ['secondary', secondary]
  ] as const) {
    if (!session.tilesetSources.has(symbol)) {
      throw new Error(`This project declares no ${role} tileset called ${symbol}`)
    }
  }

  const sharers = mapsOnLayout(session, layout.id)
  if (sharers.length > 1 && !request.acceptShared) {
    throw new Error(
      `${layout.id} is shared by ${sharers.length} maps; re-tiling it changes all of them`
    )
  }

  const plan = planLayoutTilesetChange(session.rootPath, layout, primary, secondary)
  const id = randomUUID()
  session.stage(id, plan)

  const empty = {
    cells: 0,
    primaryCells: 0,
    secondaryCells: 0,
    distinctPrimary: 0,
    distinctSecondary: 0,
    highestPrimaryLocal: -1,
    highestSecondaryLocal: -1,
    unavailable: [],
    unavailableCells: 0
  }

  return {
    id,
    title: `Re-tile ${layout.id} with ${primary} and ${secondary}`,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That layout already uses those tilesets' : null,
    patches: [],
    files: [
      {
        path: 'data/layouts/layouts.json',
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ],
    affectedMaps: sharers.map((directory) => {
      const position = session.groups.positions.get(directory)
      return { group: position?.group ?? 0, number: position?.number ?? 0, name: directory }
    }),
    analysis: empty,
    borderAnalysis: null
  }
}

/** Every grouped map whose `map.json` names this layout. */
function mapsOnLayout(session: ExpansionDocumentSession, layoutId: string): string[] {
  return [...session.groups.positions.keys()].filter((other) => {
    try {
      return session.map(other).layout === layoutId
    } catch {
      return false
    }
  })
}

/**
 * Giving a map its own copy of a layout it shares.
 *
 * The project half of `previewMapLayoutDetach`: the same files New map writes
 * for "A copy of it" — `data/layouts/<Map>/map.bin` and `border.bin` copied
 * byte for byte, a `LAYOUT_<MAP>` entry cloned from the shared one — plus the
 * map's `layout` field repointed. One plan, so undo takes all four back.
 *
 * The map whose name the shared layout already carries keeps it: Route7 on
 * `LAYOUT_ROUTE7` would mint the id it already has. Detach the other map.
 */
export function previewProjectLayoutDetach(
  session: ExpansionDocumentSession,
  request: { readonly group: number; readonly number: number }
): LayoutDetachPreview {
  const name = requireName(session, request.group, request.number)
  const map = session.map(name)
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) throw new Error(`${name} names layout ${map.layout}, which does not exist`)

  const sharers = mapsOnLayout(session, layout.id)
  if (sharers.length < 2) throw new Error(`${name} already has ${layout.id} to itself`)
  const id = layoutIdFor(name)
  if (id === layout.id) {
    throw new Error(`${layout.id} is named after ${name}; detach one of the other maps instead`)
  }

  const reason = `Give ${name} its own layout, ${id}, copied from ${layout.id}`
  const write = planMapWrite(map, {
    reason,
    apply: (document) => {
      document.layout = id
    }
  })
  const files: EmitFile[] = [
    {
      path: `data/layouts/${name}/map.bin`,
      contents: new Uint8Array(readFileSync(join(session.rootPath, layout.blockdataPath)))
    },
    {
      path: `data/layouts/${name}/border.bin`,
      contents: new Uint8Array(readFileSync(join(session.rootPath, layout.borderPath)))
    },
    ...planLayoutEntry(session.rootPath, {
      id,
      directory: name,
      width: layout.width,
      height: layout.height,
      primaryTileset: layout.primaryTileset,
      secondaryTileset: layout.secondaryTileset,
      copyOf: layout.id
    }),
    { path: relative(session.rootPath, write.path), contents: write.after, mode: 'rewrite' }
  ]

  const stageId = randomUUID()
  session.stage(stageId, planEmit(session.rootPath, reason, files))
  return {
    id: stageId,
    title: reason,
    changedByteCount: files.reduce((total, file) => total + file.contents.length, 0),
    canApply: true,
    blockedReason: null,
    patches: [],
    files: files.map((file) => ({
      path: file.path,
      summary: file.mode === 'rewrite' ? reason : 'new file',
      byteDelta: file.contents.length
    })),
    // Its index once appended, which is how a project map's `layoutId` reads.
    layoutId: session.layouts.layouts.length,
    stillSharing: sharers
      .filter((other) => other !== name)
      .map((other) => {
        const position = session.groups.positions.get(other)
        return { group: position?.group ?? 0, number: position?.number ?? 0 }
      })
  }
}

/**
 * Capacities `validateTilesetDraft` needs, for a project.
 *
 * Only `.tileset` of a `MapProfileDefinition` is ever read by the validator —
 * see its own capacities comment — so the rest of the shape is never
 * constructed here. The numbers are vanilla Emerald's, the same ones
 * `expansion-map-render.ts` already hardcodes for the primary split
 * (`METATILES_IN_PRIMARY`, `TILES_IN_PRIMARY`, `PALETTES_IN_PRIMARY`) and, per
 * `DEFAULT_CAPACITIES` in `@gen3/expansion`, "vanilla Emerald's split, which
 * expansion keeps by default" — real for every project this editor has been
 * measured against, and wrong only for a hack that has widened
 * `include/constants/global.fieldmap.h`, which nothing in this codebase reads
 * yet.
 */
const PROJECT_TILESET_CAPACITIES: MapProfileDefinition['tileset'] = {
  tilesInPrimary: 512,
  tilesTotal: 1024,
  metatilesInPrimary: 512,
  metatilesTotal: 1024,
  palettesInPrimary: 6,
  palettesTotal: 13,
  attributeBytes: 2
}

/**
 * Editing a project tileset's metatiles, attributes, tiles or one colour.
 *
 * The renderer sends the same `TilesetEditRequest` it sends for a ROM and
 * reads back the same `TilesetEditResult` — the draft, the validator and the
 * diagnostics payload are `@gen3/rom-maps`'s, shared with the ROM path
 * byte-for-byte; only where the edit lands differs, `tileset-write.ts` rather
 * than a `ChangeSet` patch.
 *
 * Tile pixel edits are refused rather than attempted: `tiles.png` is an
 * indexed PNG whose IDAT would need re-encoding the way
 * `species-graphics-write.ts` does for a species sheet, and nothing here does
 * that yet for a tileset sheet.
 */
export function previewProjectTilesetEdit(
  session: ExpansionDocumentSession,
  request: TilesetEditRequest
): TilesetEditResult {
  const name = session.groups.groups[request.group]?.[request.number]
  if (!name) throw new Error(`No map at group ${request.group}, number ${request.number}`)

  const map = session.map(name)
  const layout = session.layouts.byId.get(map.layout)
  if (!layout) throw new Error(`${name} names layout ${map.layout}, which does not exist`)

  const symbol = request.tileset === 'primary' ? layout.primaryTileset : layout.secondaryTileset
  if (!symbol) throw new Error(`This map has no ${request.tileset} tileset`)

  const source = session.tilesetSources.get(symbol)
  const data = session.tileset(symbol)
  if (!source || !data) {
    throw new Error(`This project declares no ${request.tileset} tileset called ${symbol}`)
  }

  const sharedByMapCount = session.mapsPerTileset.get(symbol) ?? 0
  if (sharedByMapCount > 1 && !request.acceptShared) {
    throw new Error(
      `This tileset is loaded by ${sharedByMapCount} maps, so editing it changes all of them. ` +
        'Confirm the shared edit to continue.'
    )
  }

  let draft = draftFromProjectTileset(data)

  if (request.edit.target === 'metatile') {
    const { index: metatileIndex, entries, behavior, layerType } = request.edit
    if (metatileIndex >= draft.metatiles.length) {
      throw new Error(`Metatile ${metatileIndex} is not in this tileset`)
    }

    for (const entry of entries) {
      draft = withEntry(draft, metatileIndex, entry.slot, {
        tileId: entry.tileId,
        palette: entry.palette,
        flipHorizontal: entry.flipHorizontal,
        flipVertical: entry.flipVertical,
        raw: 0
      })
    }

    if (behavior !== undefined || layerType !== undefined) {
      const current = draft.attributes[metatileIndex]
      draft = withAttributes(draft, metatileIndex, {
        behavior: behavior ?? current.behavior,
        layerType: layerType ?? current.layerType,
        raw: current.raw
      })
    }
  } else if (request.edit.target === 'colour') {
    draft = withColor(draft, request.edit.paletteBank, request.edit.index, request.edit.color)
  } else {
    throw new Error(
      'Tile pixel edits are not yet supported for a pokeemerald-expansion project; ' +
        `edit ${source.relativePath}/tiles.png directly and reopen the project`
    )
  }

  const diagnostics = validateTilesetDraft(
    draft,
    { tileset: PROJECT_TILESET_CAPACITIES } as MapProfileDefinition,
    {
      pairedTileCount: PROJECT_TILESET_CAPACITIES.tilesTotal,
      sharedByMapCount,
      // A project's tileset animation, if any, lives in an `anim/` directory
      // rather than behind a callback address; nothing here resolves it yet,
      // so the advisory that would name it is silently skipped rather than
      // guessed.
      animationCallback: 0
    }
  )

  const payload = diagnostics.map((diagnostic) => ({
    severity: diagnostic.severity,
    code: diagnostic.code,
    message: diagnostic.message,
    reason: diagnostic.reason,
    where: describeDraftLocation(diagnostic.at)
  }))

  if (blocks(diagnostics)) {
    return tilesetEditResultSchema.parse({ status: 'blocked', diagnostics: payload, preview: null })
  }

  const reason = `Edit ${request.tileset} tileset of ${name}`

  const touched: TilesetWritePlan[] =
    request.edit.target === 'metatile'
      ? planTilesetMetatileWrite(session.rootPath, source, data, draft, reason).filter(
          (plan) => !plan.unchanged
        )
      : (() => {
          const plan = planTilesetPaletteWrite(
            session.rootPath,
            source,
            request.edit.paletteBank,
            request.edit.index,
            request.edit.color,
            reason
          )
          return plan.unchanged ? [] : [plan]
        })()

  if (touched.length === 0) throw new Error('This edit leaves the tileset unchanged')

  const finalPlan = touched.length === 1 ? touched[0] : batchPlan(reason, touched)
  const id = randomUUID()
  session.stage(id, finalPlan)

  const files = touched.map((plan) => {
    const relativePath = plan.path.startsWith(session.rootPath)
      ? plan.path.slice(session.rootPath.length + 1)
      : plan.path
    return {
      path: relativePath,
      summary: plan.reason,
      byteDelta: plan.after.length - plan.before.length
    }
  })

  const changedByteCount = touched.reduce(
    (sum, plan) => sum + countChangedBytes(plan.before, plan.after),
    0
  )

  return tilesetEditResultSchema.parse({
    status: 'ready',
    diagnostics: payload,
    preview: {
      id,
      title: reason,
      changedByteCount,
      canApply: true,
      blockedReason: null,
      patches: [],
      files
    }
  })
}

/** How many bytes actually differ between two buffers, for a preview's byte count. */
function countChangedBytes(before: Uint8Array, after: Uint8Array): number {
  let count = 0
  for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
    if (before[index] !== after[index]) count += 1
  }
  return count
}

/* ------------------------------------------------------------ create/remove */

/**
 * Groups a new map could join.
 *
 * A project's groups are named arrays in `map_groups.json`, so there is no
 * packing to check and no way for adding a map to be impossible — which is what
 * `canAddMaps` is about on a ROM, where the arrays are contiguous and adding
 * one can need the whole table relocated.
 */
export function listProjectMapGroups(session: ExpansionDocumentSession): MapGroupList {
  return {
    groups: session.groups.groupOrder.map((label, index) => ({
      index,
      label,
      mapCount: session.groups.groups[index]?.length ?? 0
    })),
    canAddMaps: true,
    reason: '',
    needsName: true
  }
}

/**
 * Making a new map in a project.
 *
 * Every file goes in one `EmitPlan`, so a create that lands half-way is not a
 * state anybody has to clean up: undo takes back the map, its layout, and the
 * four index files it edited, together.
 *
 * Refuses a name the project already uses rather than adapting it. A create is
 * authoring — the person typed the name — so quietly making `SunsetHarbour_2`
 * answers a question they did not ask. The import adapts because there a
 * collision is discovered, not chosen.
 */
export function previewProjectMapCreate(
  session: ExpansionDocumentSession,
  request: MapCreateRequestPayload
): MapCreatePreview {
  const directory = (request.name ?? '').trim()
  if (directory === '') {
    throw new Error('A new map in a project needs a name; a ROM can use a number, a project cannot')
  }

  const groupName = session.groups.groupOrder[request.group]
  if (!groupName) throw new Error(`This project has no map group ${request.group}`)

  const id = mapIdFor(directory)
  if (resolveValue(session.symbols, id) !== null) {
    throw new Error(`${id} already exists; choose another name`)
  }
  for (const existing of session.groups.positions.keys()) {
    if (existing === directory) throw new Error(`data/maps/${directory} already exists`)
  }

  const sourceName = session.groups.groups[request.layout.group]?.[request.layout.number] ?? ''
  if (!sourceName) {
    throw new Error(
      `No map at group ${request.layout.group}, number ${request.layout.number} to take a layout from`
    )
  }
  const donor = session.map(sourceName)
  const sourceLayout = session.layouts.byId.get(donor.layout)
  if (!sourceLayout) throw new Error(`${sourceName} names a layout this project does not have`)

  // The warp being sent here, and the warp back out that answers it — the
  // same pair a ROM create writes, so "Send an existing warp here" means the
  // same thing on both documents rather than being quietly dropped here.
  const sending = request.reachableFrom ? warpToSend(session, request.reachableFrom) : null
  // Where the player arrives is a tile in the *new* map: the donor's own first
  // doorway, since the layout came from it, or the middle when it has none.
  const door = donor.warpEvents[0]

  const plan = planMapCreate(session.rootPath, {
    directory,
    groupName,
    // The donor's song when unspecified, as on a ROM. Never an empty string:
    // `mapjson` refuses an empty field outright — "Value for 'music' cannot be
    // empty" — so there is no such thing as leaving it out and letting a
    // default stand.
    music: request.music === undefined ? donor.music : symbolFor(session, 'MUS_', request.music),
    header: {
      region: donor.region,
      requiresFlash: donor.requiresFlash,
      weather: donor.weather,
      mapType: donor.mapType,
      allowCycling: donor.allowCycling,
      allowEscaping: donor.allowEscaping,
      allowRunning: donor.allowRunning,
      showMapName: donor.showMapName,
      battleScene: donor.battleScene
    },
    exit:
      sending && request.reachableFrom
        ? {
            x: door ? Number(door.x) : Math.floor(sourceLayout.width / 2),
            y: door ? Number(door.y) : Math.floor(sourceLayout.height / 2),
            elevation: door ? Number(door.elevation) : 3,
            destMap: sending.id,
            destWarpId: request.reachableFrom.warpIndex
          }
        : undefined,
    // The donor's place on the region map, as on a ROM, rather than a new
    // section per map. A section id is a byte: the user's hack already
    // declares 253, so minting one per create broke the build on the third
    // new map with `MAPSEC_NONE` overflowing to 256 in `landmark.c`. Giving a
    // map a place of its own is the region map's job, one map at a time.
    regionMapSection:
      request.regionMapSectionId === undefined
        ? donor.regionMapSection
        : symbolFor(session, 'MAPSEC_', request.regionMapSectionId),
    layout: {
      kind: request.layout.kind,
      from: {
        id: sourceLayout.id,
        name: sourceLayout.name,
        width: sourceLayout.width,
        height: sourceLayout.height,
        primaryTileset: sourceLayout.primaryTileset,
        secondaryTileset: sourceLayout.secondaryTileset,
        blockdataPath: sourceLayout.blockdataPath,
        borderPath: sourceLayout.borderPath
      },
      width: request.layout.kind === 'blank' ? request.layout.width : undefined,
      height: request.layout.kind === 'blank' ? request.layout.height : undefined
    }
  })

  const files: EmitFile[] = [...plan.files]
  files.push(...planGroupMembership(session.rootPath, groupName, directory))
  if (plan.layoutIsPrivate) {
    files.push(
      ...planLayoutEntry(session.rootPath, {
        id: plan.layoutId,
        directory,
        width: plan.width,
        height: plan.height,
        primaryTileset: sourceLayout.primaryTileset,
        secondaryTileset: sourceLayout.secondaryTileset,
        copyOf: sourceLayout.id
      })
    )
  }
  files.push(...planScriptInclude(session.rootPath, directory))

  // The warp that leads in, rewritten last so it names a map the same plan
  // creates. `dest_warp_id` keeps the shape the file already gives it.
  const summaries = new Map<string, string>()
  if (sending && request.reachableFrom) {
    const index = request.reachableFrom.warpIndex
    const write = planMapWrite(sending, {
      reason: `Send ${sending.name} warp ${index} to ${directory}`,
      apply: (document) => {
        const warp = (document.warp_events as Record<string, unknown>[])[index]
        warp.dest_map = mapIdFor(directory)
        warp.dest_warp_id = typeof warp.dest_warp_id === 'number' ? 0 : '0'
      }
    })
    const path = relative(session.rootPath, write.path)
    files.push({ path, contents: write.after, mode: 'rewrite' })
    summaries.set(path, write.reason)
  }

  const emit = planEmit(session.rootPath, `Create ${directory}`, files)
  const id2 = randomUUID()
  session.stage(id2, emit)

  return {
    id: id2,
    title: `Create ${directory} in ${groupName}`,
    changedByteCount: files.reduce(
      (total, file) =>
        total + (typeof file.contents === 'string' ? file.contents.length : file.contents.length),
      0
    ),
    canApply: true,
    blockedReason: null,
    patches: [],
    files: files.map((file) => ({
      path: file.path,
      summary:
        summaries.get(file.path) ??
        (file.mode === 'rewrite' ? `${directory} registered` : 'new file'),
      byteDelta: typeof file.contents === 'string' ? file.contents.length : file.contents.length
    })),
    group: request.group,
    number: session.groups.groups[request.group]?.length ?? 0,
    // A project's layouts are named, not numbered. Zero here means "no number
    // to give", and `layoutIsPrivate` beside it is the field that carries the
    // fact worth knowing.
    layoutId: 0,
    layoutName: plan.layoutId,
    layoutIsPrivate: plan.layoutIsPrivate,
    // Absent rather than (0, 0) when nothing leads here, since (0, 0) is a
    // real tile.
    reachableFrom:
      sending && request.reachableFrom
        ? `${sending.name} warp ${request.reachableFrom.warpIndex}`
        : '',
    arrivesAt: plan.exit,
    arrivalIsBlocked: plan.exitIsBlocked,
    width: plan.width,
    height: plan.height
  }
}

/**
 * The map whose warp a new map's entrance is borrowed from.
 *
 * Refused when the map borrows its events from another: its warps live in
 * that other map's file, and rewriting them would move every map sharing it.
 */
function warpToSend(
  session: ExpansionDocumentSession,
  from: { readonly group: number; readonly number: number; readonly warpIndex: number }
): ExpansionMap {
  const name = session.groups.groups[from.group]?.[from.number]
  if (!name) throw new Error(`No map at group ${from.group}, number ${from.number} to lead from`)
  const map = session.map(name)
  if (map.sharedEventsMap) {
    throw new Error(
      `${name} borrows its warps from ${map.sharedEventsMap}; send one of that map's warps instead`
    )
  }
  if (!map.warpEvents[from.warpIndex]) throw new Error(`${name} has no warp ${from.warpIndex}`)
  return map
}

/**
 * What removing a map would break.
 *
 * Reported before anything is done, because the references are the whole
 * question: a map nothing points at can go, and a map a warp arrives at leaves
 * a door onto nothing. Scripts are *not* scanned — a project's scripts are
 * assembly this tool does not parse — and `scriptsChecked` says so rather than
 * letting an empty list read as "nothing refers to it".
 */
export function describeProjectMapRemoval(
  session: ExpansionDocumentSession,
  request: MapKeyRequest
): MapRemovalReportPayload {
  const name = session.groups.groups[request.group]?.[request.number]
  if (!name) throw new Error(`No map at group ${request.group}, number ${request.number}`)

  const map = session.map(name)
  const references: { kind: 'warp' | 'connection'; describedBy: string }[] = []

  for (const other of session.groups.positions.keys()) {
    if (other === name) continue
    let document
    try {
      document = session.map(other)
    } catch {
      continue
    }
    document.warpEvents.forEach((warp, index) => {
      if (String(warp.dest_map) === map.id) {
        references.push({ kind: 'warp', describedBy: `${other} warp ${index}` })
      }
    })
    for (const connection of document.connections) {
      if (connection.map === map.id) {
        references.push({ kind: 'connection', describedBy: `${other} ${connection.direction}` })
      }
    }
  }

  const groupCount = session.groups.groups[request.group]?.length ?? 0
  return {
    group: request.group,
    number: request.number,
    isLastInGroup: request.number === groupCount - 1,
    groupCount,
    references,
    // A project's scripts are assembly, and nothing here reads them. Saying so
    // is the difference between "nothing refers to this" and "nothing looked".
    scriptsChecked: false,
    canRemove: references.length === 0,
    blockedReason:
      references.length === 0
        ? ''
        : `${references.length} other map${references.length === 1 ? '' : 's'} still lead here`
  }
}

/**
 * Taking a map out of a project.
 *
 * Removes it from the two index files and leaves its directory on disk. That is
 * the deliberate asymmetry with create: unregistering a map is reversible by
 * re-registering it, while deleting a hand-drawn layout is not reversible by
 * anything. `abandonedBytes` reports what is left rather than pretending it was
 * reclaimed.
 *
 * Refuses while anything still leads here, because a warp to a map that no
 * longer exists does not build — and unlike the ROM backend, where a dangling
 * warp is a bad pointer, here it is an undefined constant that stops the link
 * with a message about a symbol rather than about a map somebody removed.
 */
export function previewProjectMapRemove(
  session: ExpansionDocumentSession,
  request: MapKeyRequest
): MapRemovePreview {
  const report = describeProjectMapRemoval(session, request)
  const name = session.groups.groups[request.group]?.[request.number] as string
  const map = session.map(name)

  if (!report.canRemove) {
    throw new Error(
      `${name} cannot be removed: ${report.blockedReason}. ` +
        `Remove those warps and connections first, or they will not build.`
    )
  }

  const groupName = session.groups.groupOrder[request.group]
  const groupsPath = `${PATHS.mapDirectory}/map_groups.json`
  const groups = JSON.parse(readFileSync(join(session.rootPath, groupsPath), 'utf8')) as Record<
    string,
    unknown
  >
  const members = groups[groupName]
  if (!Array.isArray(members)) throw new Error(`map_groups.json has no list for ${groupName}`)
  groups[groupName] = members.filter((entry) => entry !== name)

  const files: EmitFile[] = [{ path: groupsPath, contents: emitJson(groups), mode: 'rewrite' }]

  // The layout goes only when nothing else is on it. A layout is shared, and
  // removing one map must not take the ground out from under the others.
  const layout = session.layouts.byId.get(map.layout)
  const sharers = [...session.groups.positions.keys()].filter((other) => {
    if (other === name) return false
    try {
      return session.map(other).layout === map.layout
    } catch {
      return false
    }
  })

  if (layout && sharers.length === 0) {
    const layoutsPath = 'data/layouts/layouts.json'
    const index = JSON.parse(readFileSync(join(session.rootPath, layoutsPath), 'utf8')) as {
      layouts?: Record<string, unknown>[]
    }
    index.layouts = (index.layouts ?? []).filter((entry) => entry.id !== layout.id)
    files.push({ path: layoutsPath, contents: emitJson(index), mode: 'rewrite' })
  }

  const emit = planEmit(session.rootPath, `Remove ${name}`, files)
  const id = randomUUID()
  session.stage(id, emit)

  let abandonedBytes = 0
  for (const relative of [`${PATHS.mapDirectory}/${name}`, `data/layouts/${name}`]) {
    abandonedBytes += directorySize(join(session.rootPath, relative))
  }

  return {
    id,
    title: `Remove ${name} from ${groupName}`,
    changedByteCount: files.reduce((total, file) => total + String(file.contents).length, 0),
    canApply: true,
    blockedReason: null,
    patches: [],
    files: files.map((file) => ({
      path: file.path,
      summary: `${name} unregistered`,
      byteDelta: 0
    })),
    report,
    abandonedBytes
  }
}

/** Bytes left on disk, so the report can say what was not reclaimed. */
function directorySize(path: string): number {
  let total = 0
  let entries: { name: string; isDirectory: () => boolean }[]
  try {
    entries = readdirSync(path, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += directorySize(child)
    else {
      try {
        total += statSync(child).size
      } catch {
        // Vanished between listing and measuring; not worth failing a preview.
      }
    }
  }
  return total
}

/** A constant with this value and prefix, or the number when none has it. */
function symbolFor(session: ExpansionDocumentSession, prefix: string, value: number): string {
  for (const [name, held] of session.symbols.values) {
    if (held === value && name.startsWith(prefix)) return name
  }
  return String(value)
}

/* ---------------------------------------------------------------- region map */

/**
 * Where a place sits on the region map.
 *
 * The one field an imported map cannot bring across: a ROM's region map is a
 * drawn grid, and where a *new* place belongs on it is a decision nobody has
 * made yet. So an import writes the section with **no rectangle at all** —
 * legal, and how eleven of upstream's own sections are written — and this is
 * what turns that into a position.
 *
 * Setting a rectangle is what makes a section placed. There is deliberately no
 * way here to make one unplaced again by writing `0,0 0x0`: that is a real
 * rectangle of zero size, not an absence, and the difference is the whole
 * reason the reader tracks `declaresRectangle`.
 */
export function previewProjectRegionSectionEdit(
  session: ExpansionDocumentSession,
  request: RegionSectionEditRequest
): ChangeSetPreview {
  const index = session.regionMapSections
  const record = index.sections[request.sectionId]
  if (!record) {
    throw new Error(`This project has no region map section ${request.sectionId}`)
  }

  const path = 'src/data/region_map/region_map_sections.json'
  const before = readFileSync(join(session.rootPath, path), 'utf8')
  const document = JSON.parse(before) as { map_sections?: Record<string, unknown>[] }

  const entry = (document.map_sections ?? []).find((candidate) => candidate.id === record.symbol)
  if (!entry) throw new Error(`region_map_sections.json has no entry for ${record.symbol}`)

  entry.x = request.x
  entry.y = request.y
  entry.width = request.width
  entry.height = request.height

  const after = emitJson(document)
  const id = randomUUID()
  session.stage(id, {
    path: join(session.rootPath, path),
    before,
    after,
    reason: `Place ${record.symbol} at ${request.x},${request.y}`,
    unchanged: after === before,
    wasCanonical: emitJson(JSON.parse(before)) === before
  })

  const wasPlaced = record.declaresRectangle
  return {
    id,
    title: wasPlaced
      ? `Move ${record.name || record.symbol} to ${request.x},${request.y}`
      : `Place ${record.name || record.symbol} at ${request.x},${request.y}`,
    changedByteCount: Math.abs(after.length - before.length),
    canApply: after !== before,
    blockedReason: after === before ? 'That section is already there' : null,
    patches: [],
    files: [
      {
        path,
        summary: `${record.symbol} → ${request.x},${request.y} ${request.width}×${request.height}`,
        byteDelta: after.length - before.length
      }
    ]
  }
}

/**
 * The runtime's map-name buffer, from `MAP_NAME_LENGTH` in
 * `include/region_map.h`. Every place that draws a section's name copies into
 * it through `GetMapName(dest, id, MAP_NAME_LENGTH)`, a bounded copy, so a
 * name past this length is not merely long -- the bytes past it are never
 * copied, on every screen that draws a map name. Where the ROM side only
 * flags this as `longerThanVanilla` (nothing in the ROM's byte layout stops a
 * longer string, so it is a display note, not a refusal), a project write
 * refuses instead: there is no reason to let a source file declare a name the
 * built game can never show in full.
 */
const PROJECT_MAP_NAME_LENGTH = 16

/**
 * Replaces one section's `"name"` value in `region_map_sections.json` text,
 * without re-serializing anything around it.
 *
 * `previewProjectRegionSectionEdit`, just above, rewrites the whole document
 * through `emitJson` and accepts whatever that reformats along the way -- fine
 * for a bounds edit, where a plain `JSON.stringify` round-trip has always come
 * back canonical. This file does not: several vanilla names carry a `é`
 * escape (`POKéMON`) that `JSON.stringify` does not reproduce -- it emits
 * the raw UTF-8 character instead -- so a full re-emit rewrites every accented
 * name in the file, not just the one being renamed. A rename only ever touches
 * one string, so it is spliced in place instead: the same shape
 * `previewProjectRegionCellEdit`, below, uses for `region_map_layout.h`,
 * applied to JSON text rather than a C array.
 */
function spliceSectionName(
  before: string,
  symbol: string,
  name: string
): { readonly after: string; readonly changed: boolean } {
  const idNeedle = `"id": "${symbol}"`
  const idIndex = before.indexOf(idNeedle)
  if (idIndex < 0) {
    throw new Error(`region_map_sections.json has no entry for ${symbol}`)
  }
  // This entry's text runs up to the next entry's "id" field, or the end of
  // the array -- whichever comes first.
  const nextIdIndex = before.indexOf('"id":', idIndex + idNeedle.length)
  const entryEnd = nextIdIndex >= 0 ? nextIdIndex : before.length
  const entryText = before.slice(idIndex, entryEnd)
  const encoded = `"name": ${JSON.stringify(name)}`

  const nameField = /"name":\s*"(?:[^"\\]|\\.)*"/.exec(entryText)
  if (nameField) {
    const start = idIndex + nameField.index
    const end = start + nameField[0].length
    return {
      after: before.slice(0, start) + encoded + before.slice(end),
      changed: before.slice(start, end) !== encoded
    }
  }

  // A section with no declared name (only MAPSEC_DYNAMIC, in a vanilla
  // project) has nothing to splice -- add the field, in the same style every
  // other entry already writes it in, right after its "id" line.
  const idLineEnd = before.indexOf('\n', idIndex)
  const indentMatch = /^([ \t]*)"id"/.exec(entryText)
  const indent = indentMatch ? indentMatch[1] : '      '
  return {
    after: before.slice(0, idLineEnd) + `\n${indent}${encoded},` + before.slice(idLineEnd),
    changed: true
  }
}

/**
 * Renames a region map section in a project.
 *
 * `region_map_sections.json` is authoritative for a section's declared name --
 * `readRegionMapSectionIndex` says why: `region_map_entries.h` holds the same
 * data in a form that is easier to parse and is regenerated from this file on
 * every build, so writing there would be overwritten by the next `make`.
 *
 * A project's source has no pooled string storage to share the way a ROM's
 * byte layout does -- every section names its own JSON field -- so `scope` is
 * accepted for contract parity with the ROM request but has nothing to choose
 * between: renaming one section's field never touches another's.
 */
export function previewProjectRegionSectionRename(
  session: ExpansionDocumentSession,
  request: RegionSectionRenameRequest
): RegionSectionRenamePreview {
  const index = session.regionMapSections
  const record = index.sections[request.sectionId]
  if (!record) {
    throw new Error(`This project has no region map section ${request.sectionId}`)
  }
  if (request.name.length > PROJECT_MAP_NAME_LENGTH) {
    throw new Error(
      `"${request.name}" is ${request.name.length} characters. The game copies a map name into a ` +
        `${PROJECT_MAP_NAME_LENGTH}-character buffer (MAP_NAME_LENGTH in include/region_map.h), so anything ` +
        'longer never reaches the screen.'
    )
  }

  const path = 'src/data/region_map/region_map_sections.json'
  const before = readFileSync(join(session.rootPath, path), 'utf8')
  const { after, changed } = spliceSectionName(before, record.symbol, request.name)

  const id = randomUUID()
  session.stage(id, {
    path: join(session.rootPath, path),
    before,
    after,
    reason: `Rename ${record.symbol} to ${request.name}`,
    unchanged: !changed,
    // A splice: every byte the rename did not touch is exactly as it was, so
    // there is no re-emitted shape for this to be compared against.
    wasCanonical: true
  })

  return {
    id,
    title: `Rename ${record.name || record.symbol} to ${request.name}`,
    changedByteCount: Math.abs(after.length - before.length),
    canApply: changed,
    blockedReason: changed ? null : 'That section is already named that',
    patches: [],
    files: [
      {
        path,
        summary: `${record.symbol} → "${request.name}"`,
        byteDelta: after.length - before.length
      }
    ],
    sharedWith: [request.sectionId],
    longerThanVanilla: request.name.length > LONGEST_VANILLA_SECTION_NAME
  }
}

/**
 * Paints region map cells in a project, the way the ROM workspace asks for it.
 *
 * The workspace sends `{x, y, sectionId}` per cell because that is what a ROM
 * grid holds; a project's `region_map_layout` names sections by symbol, so
 * each id is resolved through the section index before `planRegionLayoutPaint`
 * splices the new names into the source. The plan is staged like the section
 * placement above, and the workspace's existing `applyChangeSet` -- which
 * already dispatches to a project -- writes it. Nothing on the ROM side of the
 * workspace had to learn that a second backend exists.
 */
export function previewProjectRegionCellEdit(
  session: ExpansionDocumentSession,
  request: RegionCellEditRequest
): ChangeSetPreview {
  const index = session.regionMapSections
  const cells = request.edits.map((edit) => {
    const record = index.sections[edit.sectionId]
    if (!record) throw new Error(`This project has no region map section ${edit.sectionId}`)
    return { x: edit.x, y: edit.y, mapSec: record.symbol }
  })

  const plan = planRegionLayoutPaint(session.rootPath, cells, { sections: index })
  const path = relative(session.rootPath, plan.path)
  const id = randomUUID()
  session.stage(id, {
    path: plan.path,
    before: plan.before,
    after: plan.after,
    reason: plan.reason,
    unchanged: plan.unchanged,
    // A splice: every byte the paint did not touch is exactly as it was, so
    // there is no re-emitted shape for this to be compared against.
    wasCanonical: true
  })

  const count = plan.changes.length
  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'Those cells already hold those sections' : null,
    patches: [],
    files: [
      {
        path,
        summary: `${count} ${count === 1 ? 'cell' : 'cells'} repainted${plan.notes.length > 0 ? ` · ${plan.notes[0]}` : ''}`,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

/**
 * Sections a project has that nobody has put on the map.
 *
 * Not a finding and not an error — a new place has to be drawn before it has a
 * position, and every imported map arrives in this state. Worth listing because
 * otherwise the only way to notice is to open the region map and find nothing
 * where a town should be.
 */
export function listUnplacedSections(
  session: ExpansionDocumentSession
): { readonly symbol: string; readonly name: string; readonly id: number }[] {
  return session.regionMapSections.sections
    .filter((section) => !section.declaresRectangle && section.symbol !== '')
    .map((section) => ({ symbol: section.symbol, name: section.name, id: section.id }))
}
