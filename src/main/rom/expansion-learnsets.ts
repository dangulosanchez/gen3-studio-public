import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import { z } from 'zod'
import { ProjectSpeciesTables, type SpeciesTableWritePlan } from '@gen3/expansion'
import type {
  ChangeSetPreview,
  EvolutionEditRequest,
  EvolutionEntriesResult,
  LearnsetEntriesResult,
  PreviewLearnsetDetachRequest
} from '@gen3/contracts'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

/**
 * The species editor's learnset and evolution cards, answered from a project.
 *
 * Five channels the ROM's own species editor already calls — nothing new is
 * offered and nothing in the renderer changes. What arrives is a numeric
 * species id and rows; what goes back is the same shape `learnset-edit.ts` and
 * `evolution-edit.ts` return for a ROM. The reader that turns that into lines
 * of C is `packages/expansion/src/learnsets.ts`, and **the rule it sets for
 * every table-valued field after it is in that module's doc comment**: a table
 * is edited as rows and written back as the macro list the file uses, never
 * shown as macro text and never refused the way a computed scalar is.
 *
 * `previewMachineMoveEdit` and `previewEggMoveEdit` are deliberately not here.
 * Teachable moves are generated from `all_learnables.json` by
 * `tools/learnset_helpers/make_teachables.py` and egg moves live in their own
 * file; both have a reader in `learnset-write.ts` already and belong to
 * whichever lane takes Machines & Egg Moves.
 */
const readers = new WeakMap<ExpansionDocumentSession, ProjectSpeciesTables>()

export function projectSpeciesTables(session: ExpansionDocumentSession): ProjectSpeciesTables {
  const held = readers.get(session)
  if (held) return held

  const reader = new ProjectSpeciesTables(session.rootPath)
  readers.set(session, reader)
  return reader
}

export function readProjectLearnsetEntries(
  session: ExpansionDocumentSession,
  species: number
): LearnsetEntriesResult {
  const view = projectSpeciesTables(session).learnset(species)
  return {
    species: view.species,
    entries: view.entries.map((entry) => ({ level: entry.level, move: entry.move })),
    sharedWith: view.sharedWith.map((sharer) => ({
      id: sharer.id,
      describedBy: sharer.describedBy
    }))
  }
}

/**
 * The card's edit request, with the move cap widened for a project.
 *
 * The contract's `move` runs to `0x1ff` because that is the ROM's nine-bit
 * move field. This project declares 956 moves, and 5,299 of its 9,936 level-up
 * arrays name at least one above 511 — Bulbasaur's does not, most of the dex's
 * does. Parsing the project's own request against the ROM's ceiling would
 * refuse the card for over half the species the moment it read them back
 * unchanged. Everything else about the request is the contract's, including
 * the 63-row limit, which the file has no reason to exceed either.
 */
const projectLearnsetEditSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.number().int().nonnegative(),
  entries: z
    .array(
      z.object({
        level: z.number().int().min(0).max(100),
        move: z.number().int().min(1).max(0xffff)
      })
    )
    .max(63),
  acceptShared: z.boolean()
})

export function previewProjectLearnsetEdit(
  session: ExpansionDocumentSession,
  input: unknown
): ChangeSetPreview {
  const request = projectLearnsetEditSchema.parse(input)
  return stage(
    session,
    projectSpeciesTables(session).planLearnsetEdit(
      request.species,
      request.entries,
      request.acceptShared
    ),
    'That learnset already reads that way'
  )
}

export function previewProjectLearnsetDetach(
  session: ExpansionDocumentSession,
  request: PreviewLearnsetDetachRequest
): ChangeSetPreview {
  return stage(
    session,
    projectSpeciesTables(session).planLearnsetDetach(request.species),
    'That species already has its own learnset'
  )
}

export function readProjectEvolutionSlots(
  session: ExpansionDocumentSession,
  species: number
): EvolutionEntriesResult {
  const view = projectSpeciesTables(session).evolutions(species)
  return {
    species: view.species,
    slotCount: view.slotCount,
    methodLabels: [...view.methodLabels],
    slots: view.slots.map((slot) => ({
      method: slot.method,
      parameter: slot.parameter,
      target: slot.target
    }))
  }
}

export function previewProjectEvolutionEdit(
  session: ExpansionDocumentSession,
  request: EvolutionEditRequest
): ChangeSetPreview {
  return stage(
    session,
    projectSpeciesTables(session).planEvolutionEdit(request.species, request.slots),
    'Those evolutions already read that way'
  )
}

/**
 * One or more file rewrites, staged as the preview the card will apply.
 *
 * Batched when there is more than one, because a detach that copied the array
 * into nine generation files and did not repoint the species would leave the
 * project stating an array nobody names — the two halves are one change or
 * they are a bug.
 */
function stage(
  session: ExpansionDocumentSession,
  plans: readonly SpeciesTableWritePlan[],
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
    // A project edit is a file rewrite, not a set of ROM patches; the file
    // rows below are where its change list lives.
    patches: [],
    files: changed.map((plan) => ({
      path: relative(session.rootPath, plan.path),
      summary: notes.length > 0 ? `${plan.reason} — ${notes.join('; ')}` : plan.reason,
      byteDelta: plan.after.length - plan.before.length
    }))
  }
}
