import { randomUUID } from 'node:crypto'
import {
  addPokemon,
  editPokemon,
  editTrainer,
  findTrainer,
  planPartyWrite,
  readPartyFile,
  PARTY_FILES,
  removePokemon,
  type PartyDocument,
  type PartyEdit,
  type PartyTrainer
} from '@gen3/expansion'
import type { ProjectTrainerEditPreview, ProjectTrainerEditRequest } from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Editing a trainer, from the renderer's request to a staged write.
 *
 * The writer does the hard part — see `party-write.ts` — and this is the thin
 * layer that finds the file the trainer lives in and turns a request into one
 * of its four edits.
 *
 * **`src/data/trainers.h` is generated from these files.** Nothing here writes
 * it; an edit landed there is gone on the next `make`.
 *
 * The plan goes on the session's stack like any other, so undo is the ordinary
 * one. A `PartyWritePlan` is a text file with `before` bytes and a precondition,
 * which is what `applyMapWrite` already does — it dispatches there by shape
 * rather than getting a second implementation of the same three lines.
 */
export function previewProjectTrainerEdit(
  session: ExpansionDocumentSession,
  request: ProjectTrainerEditRequest
): ProjectTrainerEditPreview {
  const { document } = locate(session, request.trainerId, request.file)

  const plan = planPartyWrite(document, editFor(request))
  const id = randomUUID()
  session.stage(id, plan)

  const relative = plan.path.startsWith(session.rootPath)
    ? plan.path.slice(session.rootPath.length + 1)
    : plan.path
  // The writer's reason already names the trainer, so the title says which of
  // the four files it landed in instead — the one thing the reason cannot know
  // and the panel cannot see from the trainer alone.
  const file = relative.split('/').pop() ?? relative
  return {
    id,
    title: `${plan.reason} in ${file}`,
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
    ],
    notes: [...plan.notes],
    wasCanonical: plan.wasCanonical
  }
}

/** The four edits, which the request's discriminant names directly. */
function editFor(request: ProjectTrainerEditRequest): PartyEdit {
  const edit = request.edit
  switch (edit.kind) {
    case 'trainer':
      return editTrainer(request.trainerId, edit.changes)
    case 'pokemon':
      return editPokemon(request.trainerId, edit.index, edit.changes)
    case 'add-pokemon':
      return addPokemon(request.trainerId, edit.pokemon)
    case 'remove-pokemon':
      return removePokemon(request.trainerId, edit.index)
  }
}

/**
 * Which of the project's `.party` files holds a trainer.
 *
 * Searched rather than passed in, because the panel lists trainers and not
 * files. **But an id is not quite unique**: `TRAINER_NONE` is declared in both
 * `trainers.party` and `trainers_frlg.party`. One in 1,482, and enough that
 * "take the first match" is the wrong rule — it would make the FireRed record
 * unreachable and edit the Hoenn one in its place, silently.
 *
 * So an ambiguous id without a `file` is refused. Nothing here picks.
 */
function locate(
  session: ExpansionDocumentSession,
  trainerId: string,
  file: ProjectTrainerEditRequest['file']
): { document: PartyDocument; trainer: PartyTrainer } {
  // Read fresh rather than from a cache. A `.party` file carries line numbers
  // that every edit is expressed against, so a document parsed before an
  // earlier write describes a file that has moved — and the plan's precondition
  // would catch it, but only after the person had seen a preview of the wrong
  // thing.
  // One file when the caller said which, four when it did not. `trainers.party`
  // holds 1,483 trainers and parsing all four costs a second or so — worth
  // paying to answer "which file is this in", and not worth paying when the
  // answer already came with the question.
  const keys = file ? [file] : (Object.keys(PARTY_FILES) as (keyof typeof PARTY_FILES)[])
  const found: { document: PartyDocument; trainer: PartyTrainer; key: string }[] = []

  for (const key of keys) {
    let document: PartyDocument
    try {
      document = readPartyFile(session.rootPath, PARTY_FILES[key])
    } catch {
      continue
    }
    const trainer = findTrainer(document, trainerId)
    if (trainer) found.push({ document, trainer, key })
  }

  if (found.length === 0) {
    throw new Error(`No trainer called ${trainerId} in this project's .party files`)
  }

  if (file) {
    const wanted = found.find((entry) => entry.key === file)
    if (!wanted) throw new Error(`${trainerId} is not declared in ${file}`)
    return wanted
  }

  if (found.length > 1) {
    throw new Error(
      `${trainerId} is declared in ${found.map((entry) => entry.key).join(' and ')}; ` +
        `say which file this edit is for`
    )
  }

  return found[0]
}
