import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import { ProjectTrainerReader } from '@gen3/expansion'
import type {
  ChangeSetPreview,
  TrainerAssetRequest,
  TrainerAssetsResult,
  TrainerFieldChoicesResult,
  TrainerPartyEditRequest
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * The Trainers *catalog editor*, answered from a project's `.party` files.
 *
 * Distinct from `expansion-trainers.ts` beside it, and the difference is the
 * point of this workstream: that module reshapes the same files for the
 * project-only report panel, while this one answers the channels the ROM's own
 * editor calls, so a project user gets the instrument rather than a second view
 * of the data.
 *
 * Three channels the ROM's Trainers editor already calls, given a project's
 * answer: the party edit the slot cards prepare, the sprites a picker previews,
 * and the class and music names that stop those fields being numbers. The
 * fourth — the catalog's own read and list — arrives through
 * `expansion-tables.ts`, which picks this reader for the `trainers` editor id
 * exactly where it picks `ProjectTableReader` for `species`.
 *
 * The reader is held per session because the four `.party` files hold ~1,500
 * trainers and parsing them costs seconds; it re-reads itself when the files
 * change, so an applied edit and an edit made in a text editor beside this one
 * both reach the next read. Its sprite caches live behind the same handle,
 * which is why the party channel and the catalog must share one instance
 * rather than each building their own.
 */
const readers = new WeakMap<ExpansionDocumentSession, ProjectTrainerReader>()

export function projectTrainerReader(session: ExpansionDocumentSession): ProjectTrainerReader {
  const held = readers.get(session)
  if (held) return held

  const reader = new ProjectTrainerReader(session.rootPath, 'trainers')
  readers.set(session, reader)
  return reader
}

/**
 * The party editor's prepare, as a file plan.
 *
 * `expectedPartyPointer` and `expectedPartyFlags` cross the wire because the
 * ROM needs them — the first says which bytes to repoint, the second how wide a
 * record is. Neither exists here: a `.party` file states each Pokémon as its
 * own block, so there is nothing to allocate and nothing to repoint, and the
 * precondition that matters is the one `planPartyWrite` holds anyway (the file
 * has not moved since the plan was made). They are read and ignored rather than
 * checked against invented values.
 *
 * Everything else in the request is carried through untouched. `source`,
 * `removeSlots` and `trainer` describe things only a `.party` file has, and the
 * reader is where they become lines; nothing is interpreted on the way past.
 */
export function previewProjectTrainerPartyEdit(
  session: ExpansionDocumentSession,
  request: TrainerPartyEditRequest
): ChangeSetPreview {
  const plan = projectTrainerReader(session).planPartyEdit({
    trainerId: request.trainerId,
    hasCustomMoves: request.hasCustomMoves,
    hasHeldItems: request.hasHeldItems,
    members: request.members,
    removeSlots: request.removeSlots,
    trainer: request.trainer
  })

  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That party already reads that way' : null,
    // A project edit is a file rewrite, not a set of ROM patches; the file row
    // below is where its change list lives.
    patches: [],
    files: [
      {
        path: relative(session.rootPath, plan.path),
        summary: plan.notes.length > 0 ? `${plan.reason} — ${plan.notes.join('; ')}` : plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

/**
 * Pictures for values the editor is *considering*, not the ones it holds.
 *
 * Item icons come back empty: they are one sheet per item under
 * `graphics/items/icons` and no reader in this lane resolves that table. The
 * ROM path already answers that way for a profile that cannot read them, so a
 * picker without icons is a shape the renderer handles rather than a new one.
 */
export function readProjectTrainerAssets(
  session: ExpansionDocumentSession,
  request: TrainerAssetRequest
): TrainerAssetsResult {
  const assets = projectTrainerReader(session).assets({
    speciesIds: request.speciesIds,
    portraitIds: request.portraitIds
  })
  return {
    species: assets.species.map((entry) => ({ id: entry.id, image: entry.image })),
    items: [],
    portraits: assets.portraits.map((entry) => ({ id: entry.id, image: entry.image }))
  }
}

/** Class, encounter-music and AI-behaviour names, from the project's headers. */
export function readProjectTrainerFieldChoices(
  session: ExpansionDocumentSession
): TrainerFieldChoicesResult {
  const choices = projectTrainerReader(session).choices()
  return {
    classes: choices.classes.map((choice) => ({ value: choice.value, label: choice.label })),
    encounterMusic: choices.encounterMusic.map((choice) => ({
      value: choice.value,
      label: choice.label
    })),
    aiFlags: choices.aiFlags.map((choice) => ({ value: choice.value, label: choice.label })),
    portraitCount: choices.portraitCount
  }
}
