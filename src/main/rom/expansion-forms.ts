import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import { z } from 'zod'
import { ProjectSpeciesForms, type FormsWritePlan } from '@gen3/expansion'
import type { ChangeSetPreview, SpeciesFormsResult } from '@gen3/contracts'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

/**
 * The species editor's Forms card, answered from a project — and only from a
 * project, because a ROM has no counterpart for either table. Two channels:
 * a read and a combined preview over `form_species_tables.h` and
 * `form_change_tables.h`, staged the way `expansion-learnsets.ts` stages a
 * learnset or an evolution list. `packages/expansion/src/forms.ts` owns the
 * file reading and splicing and carries the reasoning for how a guarded row
 * is removed without moving its `#if`/`#endif`; this module only turns that
 * into the wire shape and stages the result.
 */
const readers = new WeakMap<ExpansionDocumentSession, ProjectSpeciesForms>()

function projectSpeciesForms(session: ExpansionDocumentSession): ProjectSpeciesForms {
  const held = readers.get(session)
  if (held) return held

  const reader = new ProjectSpeciesForms(session.rootPath)
  readers.set(session, reader)
  return reader
}

export function readProjectSpeciesForms(
  session: ExpansionDocumentSession,
  species: number
): SpeciesFormsResult {
  const view = projectSpeciesForms(session).forms(species)
  return {
    species: view.species,
    formSpeciesSymbol: view.formSpeciesSymbol,
    formSpecies: [...view.formSpecies],
    formChangeSymbol: view.formChangeSymbol,
    formChanges: view.formChanges.map((row) => ({
      method: row.method,
      targetSpecies: row.targetSpecies,
      ...(row.param1 === undefined ? {} : { param1: row.param1 }),
      ...(row.param2 === undefined ? {} : { param2: row.param2 })
    })),
    // The reader's own `sharedWith` includes the species itself, the same
    // convention `learnsets.ts` uses; a "shared with" notice means everyone
    // *else*, so self is dropped here rather than asking every caller to.
    sharedWith: view.sharedWith
      .filter((sharer) => sharer.id !== String(species))
      .map((sharer) => sharer.describedBy),
    methodOptions: [...view.methodOptions]
  }
}

const formChangeRowRequestSchema = z.object({
  method: z.string().min(1).max(64),
  targetSpecies: z.number().int().nonnegative(),
  param1: z.union([z.string(), z.number()]).optional(),
  param2: z.union([z.string(), z.number()]).optional()
})

const previewSpeciesFormsEditSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.number().int().nonnegative(),
  formSpecies: z.array(z.number().int().nonnegative()).max(32),
  formChanges: z.array(formChangeRowRequestSchema).max(32)
})

export function previewProjectSpeciesFormsEdit(
  session: ExpansionDocumentSession,
  input: unknown
): ChangeSetPreview {
  const request = previewSpeciesFormsEditSchema.parse(input)
  const plans = projectSpeciesForms(session).planFormsEdit(
    request.species,
    request.formSpecies,
    request.formChanges
  )
  return stage(session, plans, 'That species’ forms already read that way')
}

/**
 * One or more file rewrites, staged as the preview the card will apply.
 *
 * Batched when both tables change, or when a species with neither table yet
 * gets both created plus its two pointer lines — three files, one preview,
 * because a species pointing at a symbol only one of those files declares is
 * not a state this tool should ever be able to leave on disk.
 */
function stage(
  session: ExpansionDocumentSession,
  plans: readonly FormsWritePlan[],
  unchangedReason: string
): ChangeSetPreview {
  const changed = plans.filter((plan) => !plan.unchanged)
  const id = randomUUID()
  const reason = plans[0]?.reason ?? 'Nothing to change'
  const notes = plans.flatMap((plan) => plan.notes)

  if (changed.length > 0) {
    session.stage(id, changed.length === 1 ? changed[0] : batchPlan(reason, changed))
  }

  return {
    id,
    title: reason,
    changedByteCount: changed.reduce(
      (total, plan) => total + Math.abs(plan.after.length - plan.before.length),
      0
    ),
    canApply: changed.length > 0,
    blockedReason: changed.length > 0 ? null : unchangedReason,
    patches: [],
    files: changed.map((plan) => ({
      path: relative(session.rootPath, plan.path),
      summary: notes.length > 0 ? `${plan.reason} — ${notes.join('; ')}` : plan.reason,
      byteDelta: plan.after.length - plan.before.length
    }))
  }
}
