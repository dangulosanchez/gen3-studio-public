import { randomUUID } from 'node:crypto'
import {
  describeFlyableRequirements,
  planFlagDeclaration,
  planFlyDestinationEdit,
  planFlyLocationAdd,
  planFlyRowAdd,
  planMapsecTypeCase,
  readFlyDestinations,
  readHealLocationsJson,
  NO_HEAL_LOCATION,
  type FlyDestinationTable,
  type FlySetupPlan
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectFlyDestinationEditRequest,
  ProjectFlyDestinationsView,
  ProjectFlyableRequirements,
  ProjectMakeFlyablePreview,
  ProjectMakeFlyableRequest
} from '@gen3/contracts'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

/**
 * Where flying goes, from a project's `region_map.c`.
 *
 * The companion to heal locations and a different question from them: a heal
 * location is *where you arrive*, this is *which place on the region map sends
 * you there*. Both are needed to move a town's fly point.
 *
 * `fly-destinations.ts` carries the facts. Two of them decide this layer's
 * shape, and both are about absence:
 *
 * **There are two ways to have no row, and only one is fixable here.**
 * `sMapHealLocations` is a C array indexed by MAPSEC. This project's array is
 * 192 slots holding 154 rows over 245 declared sections, so 38 sections fall in
 * holes the compiler zero-fills — group 0, number 0, which here is
 * `MAP_PETALBURG_CITY` rather than a null — and 53 have ids past the end of the
 * array, where the game reads off the end. The second set is every place this
 * hack added. None is flyable today, which is the only reason it is not a live
 * bug, and no edit to a line can fix it: the array has to grow first.
 *
 * **The registry is shared rather than rebuilt.** The reader wants
 * `map_groups.h`, the region map sections and `heal_locations.json`, all of
 * which the session already holds. Passing them in is what keeps this a
 * millisecond read instead of a second one.
 */
export const FLY_DESTINATIONS_UNAVAILABLE: ProjectFlyDestinationsView = {
  status: 'unavailable',
  reason: "Fly destinations here come from a project's region_map.c; this session is a ROM",
  sourcePath: '',
  rows: [],
  arrayLength: 0,
  declaredRows: 0,
  flyableTypes: [],
  mapChoices: [],
  healLocationChoices: [],
  undeclaredSections: [],
  notes: []
}

export function readFlyDestinationsForProject(
  session: ExpansionDocumentSession
): ProjectFlyDestinationsView {
  let table: ReturnType<typeof readFlyDestinations>
  try {
    table = readFlyDestinations(session.rootPath, { sections: session.regionMapSections })
  } catch (cause) {
    return {
      ...FLY_DESTINATIONS_UNAVAILABLE,
      reason:
        cause instanceof Error ? cause.message : "This project's fly destinations could not be read"
    }
  }

  return {
    status: 'ready',
    reason: '',
    sourcePath: table.sourcePath,
    rows: table.rows.map((row) => ({
      mapSecId: row.mapSecId,
      mapSec: row.mapSec,
      sectionName: row.sectionName,
      shape: row.shape,
      mapId: row.mapId,
      groupMap: row.groupMap,
      numberMap: row.numberMap,
      group: row.group,
      number: row.number,
      healLocation: row.healLocation,
      healLocationId: row.healLocationId,
      declared: row.declared,
      withinArray: row.withinArray,
      notFlyable: row.notFlyable,
      unlockFlag: row.unlockFlag,
      mapsecType: row.mapsecType,
      codeOverride: row.codeOverride,
      codeOverrideExpression: row.codeOverrideExpression,
      source: row.source,
      line: row.line,
      notes: [...row.notes]
    })),
    arrayLength: table.arrayLength,
    declaredRows: table.declaredRows,
    flyableTypes: [...table.flyableTypes],
    mapChoices: [...session.symbols.values.keys()].filter((name) => name.startsWith('MAP_')).sort(),
    healLocationChoices: healLocationNames(session.rootPath),
    undeclaredSections: [...table.undeclaredSections],
    notes: [...table.notes]
  }
}

/**
 * Every heal location a person could fly to, plus the one that means "don't".
 *
 * `HEAL_LOCATION_NONE` is not in the file — the file is the list of real ones
 * and the constant is the zero before them — but it is a legitimate answer for
 * this box, so the picker has to offer it.
 */
function healLocationNames(rootPath: string): string[] {
  try {
    return [NO_HEAL_LOCATION, ...readHealLocationsJson(rootPath).locations.map((row) => row.id)]
  } catch {
    // A project whose heal locations cannot be read still gets the box; it
    // just gets it without suggestions, which is where it started.
    return []
  }
}

export function previewProjectFlyDestinationEdit(
  session: ExpansionDocumentSession,
  request: ProjectFlyDestinationEditRequest
): ChangeSetPreview {
  const plan = planFlyDestinationEdit(
    session.rootPath,
    request.mapSec,
    { mapId: request.mapId, healLocation: request.healLocation },
    { sections: session.regionMapSections }
  )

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
    blockedReason: plan.unchanged ? 'That row already says what you asked for' : null,
    patches: [],
    files: [
      {
        path: relative,
        // The notes carry the thing worth seeing before applying: a row the
        // compiled fly switch decides for itself is a row the game never reads,
        // and an edit to it is real, saved, and inert.
        summary:
          plan.notes.length > 0
            ? `${describe(plan.changes)} — ${plan.notes.join('; ')}`
            : describe(plan.changes),
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

/** `group, number and healLocation` — which columns of the row moved. */
function describe(changes: readonly { column: string }[]): string {
  const columns = [...new Set(changes.map((change) => change.column))]
  if (columns.length === 0) return 'No column changed'
  if (columns.length === 1) return `${columns[0]} changed`
  return `${columns.slice(0, -1).join(', ')} and ${columns[columns.length - 1]} changed`
}

/**
 * Everything one place needs to be flown to, as a single change.
 *
 * Making a place flyable is not one edit. `region_map.c` holds three separate
 * things — a row in `sMapHealLocations` saying where you land, a `case` in
 * `GetMapsecType` deciding the place is flyable at all, and an entry in
 * `sFlyLocations` drawing the icon — and a flag declaration lives in
 * `flags.h`. A person asking for a fly point means all four; offering four
 * buttons would mean a project that builds after the first click and is wrong
 * until the fourth.
 *
 * **Three of them rewrite the same file, so they are chained rather than
 * batched.** Each planner reads `region_map.c` to make its plan and refuses on
 * apply if the file moved since — which is exactly what an earlier plan in the
 * same change set would have done to it. So each is planned against the
 * previous one's output and the results are folded into one plan per file: the
 * `before` is what is on disk now, the `after` is the end state, and the
 * precondition holds for the whole thing.
 *
 * `flags.h` stays its own plan, batched with the first, so undo takes both back
 * together.
 *
 * **What this cannot do is reported rather than skipped.** A flag has to be set
 * by something, and that something is a `setflag` in the town's map script —
 * scripts are not a domain this backend writes yet. And a place with no
 * rectangle on the region map cannot be selected by the player however complete
 * these four are, because the cursor resolves its position through the map's
 * own layout grid.
 */
export function previewMakeFlyable(
  session: ExpansionDocumentSession,
  request: ProjectMakeFlyableRequest
): ProjectMakeFlyablePreview {
  const sections = session.regionMapSections
  const table = readFlyDestinations(session.rootPath, { sections })
  const row = table.byMapSec.get(request.mapSec)
  if (!row) {
    throw new Error(`${request.mapSec} is not a section this project declares`)
  }

  const steps: FlySetupPlan[] = []
  const notes: string[] = []

  // `flags.h` first, because the two `region_map.c` steps below name the flag
  // it declares and a reviewer reading the change set should meet it first.
  let flagPlan: FlySetupPlan | null = null
  if (request.flag !== undefined && request.declareFlag) {
    flagPlan = planFlagDeclaration(session.rootPath, request.flag)
    notes.push(...flagPlan.notes)
  }

  // Chained: each plan is made against the last one's output, so the folded
  // plan's `after` is the end state and nothing is planned against a file that
  // an earlier step in the same change set has already rewritten.
  let source: string | undefined
  const chain = (plan: FlySetupPlan): void => {
    steps.push(plan)
    notes.push(...plan.notes)
    source = plan.after
  }

  if (!row.declared) {
    chain(
      planFlyRowAdd(
        session.rootPath,
        request.mapSec,
        { mapId: request.mapId, healLocation: request.healLocation },
        { sections, source, allowUndeclaredHealLocation: request.allowUndeclaredHealLocation }
      )
    )
  }

  if (!row.hasMapsecTypeCase) {
    chain(
      planMapsecTypeCase(
        session.rootPath,
        request.mapSec,
        { flag: request.flag },
        { sections, source }
      )
    )
  }

  if (!row.hasFlyIcon) {
    // The icon needs a flag and the case does not, so the flagless choice skips
    // this step rather than inventing one. `CreateFlyDestIcons` draws an entry's
    // icon and only *lights* it when its flag is set — an entry with a flag
    // nothing sets is a permanently greyed-out town on a map you can already
    // fly to, which is worse than no icon at all.
    if (request.flag === undefined) {
      notes.push(
        `No icon will be drawn for ${request.mapSec} on the region map: the icon's lit state comes from a flag, and this change sets none. Flying there works; the town is simply not marked.`
      )
    } else {
      chain(
        planFlyLocationAdd(
          session.rootPath,
          request.mapSec,
          { flag: request.flag, regionMapType: request.regionMapType },
          { sections, source }
        )
      )
    }
  }

  if (steps.length === 0 && flagPlan === null) {
    throw new Error(
      `${request.mapSec} already has its row, its case and its fly icon — nothing here is left to write`
    )
  }

  const plans: FlySetupPlan[] = []
  if (flagPlan !== null) plans.push(flagPlan)
  if (steps.length > 0) plans.push(fold(steps))

  const id = randomUUID()
  session.stage(
    id,
    plans.length === 1
      ? plans[0]
      : batchPlan(`Make ${label(row.sectionName, request.mapSec)} flyable`, plans)
  )

  // Said on the preview rather than after applying: both are things the person
  // still has to do, and one of them is the difference between a build that
  // compiles and a fly point the player can actually reach.
  if (request.flag !== undefined) {
    notes.push(
      `Something must set ${request.flag} — vanilla does it with a setflag in the town's map script, which this backend does not write yet`
    )
  }
  if (!row.onRegionMap) {
    notes.push(
      `${request.mapSec} has no rectangle on the region map, so the cursor cannot be moved onto it yet however complete these edits are`
    )
  }

  return {
    id,
    title: `Make ${label(row.sectionName, request.mapSec)} flyable`,
    changedByteCount: plans.reduce(
      (total, plan) => total + Math.abs(plan.after.length - plan.before.length),
      0
    ),
    canApply: plans.some((plan) => !plan.unchanged),
    blockedReason: plans.every((plan) => plan.unchanged)
      ? 'Those files already say all of this'
      : null,
    patches: [],
    files: plans.map((plan) => ({
      path: relativeTo(session.rootPath, plan.path),
      summary: describeSteps(plan),
      byteDelta: plan.after.length - plan.before.length
    })),
    notes
  }
}

/**
 * What one section still needs, for a panel to draw as a checklist.
 *
 * Copied field by field rather than returned as-is: the domain type uses
 * readonly arrays and the contract's is mutable, and spreading it here is what
 * keeps the two free to diverge without one silently constraining the other.
 */
export function readFlyableRequirements(
  session: ExpansionDocumentSession,
  mapSec: string
): ProjectFlyableRequirements {
  const table: FlyDestinationTable = readFlyDestinations(session.rootPath, {
    sections: session.regionMapSections
  })
  const found = describeFlyableRequirements(table, mapSec)
  return {
    mapSec: found.mapSec,
    mapSecId: found.mapSecId,
    requirements: found.requirements.map((requirement) => ({
      id: requirement.id,
      label: requirement.label,
      satisfied: requirement.satisfied,
      detail: requirement.detail,
      planner: requirement.planner
    })),
    missing: [...found.missing],
    complete: found.complete,
    flyable: found.flyable,
    notes: [...found.notes]
  }
}

/**
 * Several plans against one file, as one plan.
 *
 * The first plan's `before` and the last one's `after`: the intermediate states
 * were never on disk and nothing should be able to stop half way through them.
 */
function fold(steps: readonly FlySetupPlan[]): FlySetupPlan {
  const first = steps[0]
  const last = steps[steps.length - 1]
  return {
    path: first.path,
    before: first.before,
    after: last.after,
    reason: steps.map((step) => step.reason).join('; '),
    unchanged: first.before === last.after,
    wasCanonical: steps.every((step) => step.wasCanonical),
    changes: steps.flatMap((step) => step.changes),
    notes: steps.flatMap((step) => step.notes)
  }
}

function describeSteps(plan: FlySetupPlan): string {
  const kinds = [...new Set(plan.changes.map((change) => change.kind))]
  return kinds.length === 0 ? plan.reason : kinds.join(', ')
}

function label(sectionName: string, mapSec: string): string {
  return sectionName === '' ? mapSec : sectionName
}

function relativeTo(rootPath: string, path: string): string {
  return path.startsWith(rootPath) ? path.slice(rootPath.length + 1) : path
}
