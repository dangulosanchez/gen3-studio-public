import { readFileSync, writeFileSync } from 'node:fs'
import type { ExpansionMap } from './maps'

/**
 * Writing a map back, without disturbing anything we did not mean to change.
 *
 * Tier 1 ownership says the tool may regenerate `map.json` whole. That is only
 * safe because of two properties this module is responsible for, and both are
 * verified against every map in the project rather than asserted:
 *
 * **Unknown fields survive.** Edits are applied to the object the file was
 * parsed from, so a field no reader models — `floor_number`, a clone object's
 * `target_map`, something expansion adds next month — is written back exactly
 * as it arrived. A schema-driven writer would drop them silently.
 *
 * **The bytes match Porymap's.** `JSON.stringify(value, null, 2)` plus a
 * trailing newline reproduces these files exactly, so a map the tool touches
 * shows only the lines that actually changed. Reordering keys or reindenting
 * would make every edit a whole-file diff, which costs the ability to review a
 * change with `git diff` — the thing standing in for byte-level undo.
 *
 * `JSON.parse` preserves insertion order for string keys, which is what makes
 * that possible: the parsed object already remembers where Porymap put things.
 */

/** Porymap's format: two-space indent, trailing newline. */
export function serializeMapJson(document: Record<string, unknown>): string {
  return `${JSON.stringify(document, null, 2)}\n`
}

/**
 * Confirms a file survives a parse and re-serialise unchanged.
 *
 * Measured across this project: 95 of its 935 maps do *not*, and every one of
 * those differences is whitespace — stray indentation from hand edits, 2,893
 * lines of it, with no data difference anywhere. So the writer is safe on them;
 * what it is not is quiet. Touch one object on `Route120` and the diff also
 * reindents forty unrelated lines, which is exactly the noise that makes
 * `git diff` stop working as the review surface for an edit.
 *
 * The fix is `normalizeMapJson`, run once and committed on its own, rather than
 * having every subsequent edit carry a reformat it did not ask for.
 */
export function roundTripsExactly(path: string): boolean {
  const original = readFileSync(path, 'utf8')
  try {
    return serializeMapJson(JSON.parse(original) as Record<string, unknown>) === original
  } catch {
    return false
  }
}

export interface NormalizeResult {
  /** Files whose bytes changed. */
  readonly reformatted: readonly string[]
  /** Files that could not be parsed, and so were left alone. */
  readonly unreadable: readonly string[]
}

/**
 * Rewrites maps into canonical form, changing no data.
 *
 * Deliberately separate from any editing operation, and deliberately all-at-
 * once: a formatting change should be one reviewable commit that touches only
 * whitespace, not a surprise rider on an unrelated edit. Verified per file
 * before writing — if a rewrite would alter the parsed value, that file is
 * skipped rather than "normalised".
 */
export function normalizeMapJson(paths: readonly string[], dryRun = false): NormalizeResult {
  const reformatted: string[] = []
  const unreadable: string[] = []

  for (const path of paths) {
    let original: string
    let parsed: Record<string, unknown>
    try {
      original = readFileSync(path, 'utf8')
      parsed = JSON.parse(original) as Record<string, unknown>
    } catch {
      unreadable.push(path)
      continue
    }

    const next = serializeMapJson(parsed)
    if (next === original) continue

    // Whitespace only, always. A rewrite that changed a value would mean the
    // serialiser disagrees with the parser about something, and no amount of
    // formatting benefit is worth writing that to disk.
    if (JSON.stringify(JSON.parse(next)) !== JSON.stringify(parsed)) {
      unreadable.push(path)
      continue
    }

    reformatted.push(path)
    if (!dryRun) writeFileSync(path, next, 'utf8')
  }

  return { reformatted, unreadable }
}

export interface MapEdit {
  /** What changed, for the change list and the commit message. */
  readonly reason: string
  /** Applied to a deep copy of the parsed document. */
  readonly apply: (document: Record<string, unknown>) => void
}

/**
 * Several edits to one map, applied as one.
 *
 * Each is applied to the same parsed document, so the result is a single
 * rewrite of a single file — which is what makes a range of eight moves one
 * undo rather than eight, and what stops the first write invalidating the
 * plans made for the rest.
 */
export function combineEdits(reason: string, edits: readonly MapEdit[]): MapEdit {
  return {
    reason,
    apply: (document) => {
      for (const edit of edits) edit.apply(document)
    }
  }
}

export interface MapWritePlan {
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  /** True when the edit made no difference, so nothing needs writing. */
  readonly unchanged: boolean
  /**
   * False when the file was not canonically formatted before this edit.
   *
   * The edit is still safe — no data is lost either way — but its diff will
   * also carry a reindentation of untouched lines, which is what stops
   * `git diff` from being a usable review of what the tool did.
   *
   * The caller's move is to normalise *this file* first, as its own commit,
   * then apply the edit. Not to normalise the whole project: on a checkout
   * that has not diverged from upstream, most non-canonical files belong to
   * upstream, and rewriting them trades a clean diff you wanted for a merge
   * conflict you did not.
   */
  readonly wasCanonical: boolean
}

/**
 * Prepares a write without performing it.
 *
 * Mirrors how the binary side works — plan, show, then apply — so the same
 * preview-and-confirm path in the UI serves both backends. Holding `before`
 * also makes the write invertible without depending on git, which is what
 * keeps undo exact while the file-diff change set is being built out.
 */
export function planMapWrite(map: ExpansionMap, edit: MapEdit): MapWritePlan {
  const before = readFileSync(map.sourcePath, 'utf8')

  // Structured-clone rather than mutate: a failed edit must not leave the
  // in-memory map half-changed, and the caller may still be holding it.
  const document = JSON.parse(before) as Record<string, unknown>
  edit.apply(document)
  const after = serializeMapJson(document)

  return {
    path: map.sourcePath,
    before,
    after,
    reason: edit.reason,
    unchanged: after === before,
    wasCanonical: serializeMapJson(JSON.parse(before) as Record<string, unknown>) === before
  }
}

export function applyMapWrite(plan: MapWritePlan): void {
  if (plan.unchanged) return

  // The precondition the binary backend gets from `before` bytes: refuse if the
  // file moved under us since planning, rather than clobbering someone's edit.
  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new Error(
      `${plan.path} changed since this edit was planned; re-read the map and try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

/** Undo, by the same route and with the same precondition check. */
export function invertMapWrite(plan: MapWritePlan): MapWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    // The forward write left the file canonical, so the undo starts from one.
    wasCanonical: true
  }
}

/**
 * The formatting-only write to make before an edit to a non-canonical file.
 *
 * Returned separately so it can be its own commit. Applying both in one go
 * would put us back where we started: a diff that mixes a reindent with a
 * change, and no way to review either.
 */
export function planCanonicalize(path: string): MapWritePlan | null {
  const before = readFileSync(path, 'utf8')
  const after = serializeMapJson(JSON.parse(before) as Record<string, unknown>)
  if (after === before) return null

  return {
    path,
    before,
    after,
    reason: 'Canonicalise formatting (no data change)',
    unchanged: false,
    wasCanonical: false
  }
}

export interface ObjectEventFields {
  readonly graphicsId: string
  readonly x: number
  readonly y: number
  readonly elevation?: number
  readonly movementType?: string
  readonly movementRangeX?: number
  readonly movementRangeY?: number
  readonly trainerType?: string
  readonly sightRadius?: string
  readonly script?: string
  readonly flag?: string
}

/**
 * Appends a person to a map.
 *
 * **Appended, never inserted.** The binary backend has the same rule for the
 * same reason: warps are addressed by array index from other maps, so a record
 * placed anywhere but the end silently redirects every warp pointing past it.
 * Object events are addressed by `local_id` rather than index, so the hazard is
 * smaller here — but `dest_warp_id` in the warp array is exactly index-based,
 * and one rule across all four arrays is easier to keep than four.
 *
 * Field order matches what Porymap emits, so an added object looks like the
 * ones around it instead of announcing which tool wrote it.
 */
export function addObjectEvent(fields: ObjectEventFields): MapEdit {
  return {
    reason: `Add ${fields.graphicsId} at (${fields.x}, ${fields.y})`,
    apply: (document) => {
      const events = Array.isArray(document.object_events) ? document.object_events : []
      events.push({
        graphics_id: fields.graphicsId,
        x: fields.x,
        y: fields.y,
        elevation: fields.elevation ?? 3,
        movement_type: fields.movementType ?? 'MOVEMENT_TYPE_FACE_DOWN',
        movement_range_x: fields.movementRangeX ?? 0,
        movement_range_y: fields.movementRangeY ?? 0,
        trainer_type: fields.trainerType ?? 'TRAINER_TYPE_NONE',
        trainer_sight_or_berry_tree_id: fields.sightRadius ?? '0',
        script: fields.script ?? '0x0',
        flag: fields.flag ?? '0'
      })
      document.object_events = events
    }
  }
}

/**
 * Moves an existing object to a new tile.
 *
 * Addressed by array index because that is what the editor's event list shows
 * and what a canvas drag knows. Anything else about the object — its script,
 * its flag, fields this tool has never heard of — is left exactly as it was.
 */
export function moveObjectEvent(index: number, x: number, y: number): MapEdit {
  return {
    reason: `Move object ${index} to (${x}, ${y})`,
    apply: (document) => {
      const events = document.object_events
      if (!Array.isArray(events) || index < 0 || index >= events.length) {
        throw new Error(`This map has no object event at index ${index}`)
      }
      const event = events[index] as Record<string, unknown>
      event.x = x
      event.y = y
    }
  }
}
