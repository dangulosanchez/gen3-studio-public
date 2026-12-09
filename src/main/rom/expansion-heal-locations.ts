import { randomUUID } from 'node:crypto'
import {
  planHealLocationAdd,
  planHealLocationMove,
  planHealLocationRemove,
  planRespawnEdit,
  readHealLocationsJson,
  type HealLocationWritePlan
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  HealLocationSummary,
  ProjectHealLocationEditRequest,
  ProjectHealLocationsView
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Heal locations, from the panel's request to a staged write.
 *
 * `heal-locations.ts` carries the facts about the file. The two that shape this
 * layer:
 *
 * **A declared respawn coordinate and an effective one are different things.**
 * An absent `respawn_x` means `DEFAULT_POKEMON_CENTER_X`, so writing 7 where
 * nothing was declared looks like a no-op and actually pins a number that used
 * to follow the template. Both cross the bridge; a panel showing only the
 * effective one would make that edit invisible.
 *
 * **File order is the enum.** A record's constant is its index plus one, and
 * `sHealLocations` is indexed by it — so adding appends and never inserts, and
 * removing renumbers everything after it. Scripts name the constant and survive
 * that; a save file stores the number and does not, which is why the removal's
 * reason says how many it moves.
 */
export const HEAL_LOCATIONS_UNAVAILABLE: ProjectHealLocationsView = {
  status: 'unavailable',
  reason: "Heal locations come from a project's JSON; this session is a ROM",
  sourcePath: '',
  locations: []
}

/**
 * The same places, in the shape the map inspector's panel reads.
 *
 * That panel asks `readHealLocations` for every heal point and shows the ones
 * on the open map. It is a ROM channel, so on a project it threw and the panel
 * caught the failure and showed nothing — a map that heals the player looked
 * exactly like one that does not. The two shapes differ only in how a map is
 * named: a project stores `MAP_OLDALE_TOWN` where a ROM stores a group and a
 * number, so the id is resolved through the project's own index and a record
 * naming a map this project does not build is left out rather than pointed at
 * 0.0.
 */
export function readHealLocationSummariesForProject(
  session: ExpansionDocumentSession
): HealLocationSummary[] {
  const view = readHealLocationsForProject(session)
  if (view.status !== 'ready') return []

  const summaries: HealLocationSummary[] = []
  for (const location of view.locations) {
    const name = session.groups.positions.has(location.map)
      ? location.map
      : (session.mapIds.get(location.map) ?? '')
    const position = name === '' ? undefined : session.groups.positions.get(name)
    if (!position) continue

    summaries.push({
      index: location.index,
      group: position.group,
      number: position.number,
      mapName: name,
      x: location.x,
      y: location.y
    })
  }
  return summaries
}

export function readHealLocationsForProject(
  session: ExpansionDocumentSession
): ProjectHealLocationsView {
  let file: ReturnType<typeof readHealLocationsJson>
  try {
    file = readHealLocationsJson(session.rootPath)
  } catch (cause) {
    return {
      status: 'unavailable',
      reason: cause instanceof Error ? cause.message : 'The heal locations could not be read',
      sourcePath: '',
      locations: []
    }
  }

  return {
    status: 'ready',
    reason: '',
    sourcePath: file.sourcePath,
    locations: file.locations.map((location) => ({
      index: location.index,
      id: location.id,
      map: location.map,
      x: location.x,
      y: location.y,
      respawnMap: location.respawnMap,
      respawnNpc: location.respawnNpc,
      respawnX: location.respawnX,
      respawnY: location.respawnY,
      effectiveRespawnX: location.effectiveRespawnX,
      effectiveRespawnY: location.effectiveRespawnY
    }))
  }
}

export function previewProjectHealLocationEdit(
  session: ExpansionDocumentSession,
  request: ProjectHealLocationEditRequest
): ChangeSetPreview {
  const plan = planFor(session, request.edit)
  const id = randomUUID()
  session.stage(id, plan)

  const relative = plan.path.startsWith(session.rootPath)
    ? plan.path.slice(session.rootPath.length + 1)
    : plan.path

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That change leaves the file as it is' : null,
    patches: [],
    files: [
      {
        path: relative,
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

function planFor(
  session: ExpansionDocumentSession,
  edit: ProjectHealLocationEditRequest['edit']
): HealLocationWritePlan {
  const root = session.rootPath

  switch (edit.kind) {
    case 'move':
      return planHealLocationMove(root, edit.id, {
        map: edit.map,
        x: edit.x,
        y: edit.y
      })

    case 'respawn':
      // `null` deletes a field and a number writes one, which are different
      // edits: deleting `respawn_x` hands the coordinate back to the
      // template's default, writing 7 pins it there for good.
      return planRespawnEdit(root, edit.id, {
        respawnMap: edit.respawnMap,
        respawnNpc: edit.respawnNpc,
        respawnX: edit.respawnX,
        respawnY: edit.respawnY
      })

    case 'add':
      return planHealLocationAdd(root, {
        id: edit.id,
        map: edit.map,
        x: edit.x,
        y: edit.y,
        respawnMap: edit.respawnMap,
        respawnNpc: edit.respawnNpc
      })

    case 'remove':
      return planHealLocationRemove(root, edit.id)
  }
}
