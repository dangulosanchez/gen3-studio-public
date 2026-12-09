import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import { planEngineConfigEdit, readEngineConfig } from '@gen3/expansion'
import type { ChangeSetPreview, EngineConfigEditRequest, EngineConfigView } from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Engine Config, the one project-only panel in this workstream.
 *
 * There is no ROM counterpart to dispatch to — `include/config/*.h` is
 * compiled away before a ROM exists, so this is exactly the exception
 * `06-project-parity.md` describes rather than a loophole from it: a subject
 * with nothing to dispatch to gets its own panel, in the existing grammar.
 *
 * `engine-config.ts` in `@gen3/expansion` does the parsing and the line-level
 * write; this module only turns its results into what the bridge carries and
 * stages the write on the session so Apply/undo/redo work the same as every
 * other project edit.
 */

export function readEngineConfigForProject(session: ExpansionDocumentSession): EngineConfigView {
  // Rebuilt into plain mutable objects: the reader's rows are `readonly` for
  // its own callers' safety, and the contract's zod-inferred shape is not,
  // so the two types are not assignable to each other despite matching field
  // for field.
  return {
    headers: readEngineConfig(session.rootPath).map((header) => ({
      header: header.header,
      title: header.title,
      rows: header.rows.map((row) => ({
        name: row.name,
        value: row.value,
        valueKind: row.valueKind,
        comment: row.comment,
        line: row.line
      }))
    }))
  }
}

export function previewEngineConfigEdit(
  session: ExpansionDocumentSession,
  request: EngineConfigEditRequest
): ChangeSetPreview {
  const plan = planEngineConfigEdit(session.rootPath, request.header, request.name, request.value)

  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That toggle already reads that way' : null,
    // A project edit is a file rewrite, not a set of ROM patches; the file row
    // below is where its change list lives.
    patches: [],
    files: [
      {
        path: relative(session.rootPath, plan.path),
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}
