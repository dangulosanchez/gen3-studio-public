import { randomUUID } from 'node:crypto'
import {
  inspectDataField,
  planDataTableWrite,
  setDataField,
  setDataFieldExpression
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectDataFieldInspection,
  ProjectDataTableEditRequest
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Editing the species, item, move and ability tables.
 *
 * These are C source, and a quarter of their field statements are expressions
 * the build evaluates rather than values a tool can set. `data-table-write.ts`
 * carries the argument in full; the part that shapes this layer is that the
 * refusal has to reach the person *before* they type, not after.
 *
 * So there are two channels and not one. `inspectProjectDataField` answers
 * "would a plain edit be accepted here, and if not why" for a single field, and
 * a panel greys the box out. Letting somebody fill in a number and then telling
 * them the field is a ternary is a worse version of the same information.
 */
export function inspectProjectDataField(
  session: ExpansionDocumentSession,
  kind: ProjectDataTableEditRequest['kind'],
  entry: string,
  field: string
): ProjectDataFieldInspection {
  const found = inspectDataField(session.rootPath, kind, entry, field)
  return {
    kind,
    entry: found.key,
    field: found.field,
    sourcePath: found.sourcePath,
    text: found.text,
    line: found.line,
    valueKind: found.valueKind,
    editable: found.editable,
    reason: found.reason,
    entryHasBranch: found.entryHasBranch
  }
}

export function previewProjectDataTableEdit(
  session: ExpansionDocumentSession,
  request: ProjectDataTableEditRequest
): ChangeSetPreview {
  // Two functions rather than one with a flag, because the writer names them
  // differently on purpose: a reviewer reading a call site can see which path
  // an edit took. Passing the flag through preserves that at this boundary.
  const edit = request.asExpression
    ? setDataFieldExpression(request.kind, request.entry, request.field, request.value)
    : setDataField(request.kind, request.entry, request.field, request.value)

  const plan = planDataTableWrite(session.rootPath, edit)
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
    blockedReason: plan.unchanged ? 'That field already reads that way' : null,
    patches: [],
    files: [
      {
        path: relative,
        // The plan's notes name entries carrying a preprocessor branch. Said
        // here because `ChangeSetPreview` has nowhere else to put them, and a
        // branch in the entry being edited is worth seeing before applying.
        summary: plan.notes.length > 0 ? `${plan.reason} — ${plan.notes.join('; ')}` : plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}
