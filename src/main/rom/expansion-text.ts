import { randomUUID } from 'node:crypto'
import {
  planTextReplacement,
  previewText,
  searchProjectText,
  terminatorIsWritten,
  type ProjectString
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectTextEditRequest,
  ProjectTextSearchRequest,
  ProjectTextSearchResult,
  ProjectTextString
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Searching and rewriting the text a project declares.
 *
 * `project-text.ts` carries the facts about the five forms and the escapes.
 * Two of them shape this layer:
 *
 * **Search, never the whole index.** The project declares 29,501 strings over
 * 5,018 files. Sending them all would be a payload nobody reads and a renderer
 * that stalls; a query and a cap is the whole interface. The index itself is
 * cached on the session, so the second search costs nothing and an applied edit
 * drops it.
 *
 * **Raw text crosses the bridge, and a decoded copy rides beside it.** The
 * charmap defines `\n`, `\l` and `\p` as three different controls that all
 * *look* like a line break, so a panel that showed only the decoded form could
 * not write back what it displayed. `preview` is for reading and `text` is what
 * an edit is expressed against.
 */
export const PROJECT_TEXT_UNAVAILABLE: ProjectTextSearchResult = {
  status: 'unavailable',
  reason: "Project text comes from a checkout's sources; this session is a ROM",
  query: '',
  total: 0,
  truncated: false,
  strings: [],
  indexed: 0,
  filesScanned: 0,
  generated: []
}

export function searchTextForProject(
  session: ExpansionDocumentSession,
  request: ProjectTextSearchRequest
): ProjectTextSearchResult {
  const index = session.text

  // An empty query is not an error and not a reason to send 29,501 records: it
  // is the state the panel opens in, and the honest answer is the size of the
  // haystack with nothing in the list.
  const matches =
    request.query === ''
      ? []
      : searchProjectText(index, request.query, {
          caseSensitive: request.caseSensitive,
          includeGenerated: request.includeGenerated
        })

  return {
    status: 'ready',
    reason: '',
    query: request.query,
    total: matches.length,
    truncated: matches.length > request.limit,
    strings: matches.slice(0, request.limit).map(toWire),
    indexed: index.strings.length,
    filesScanned: index.filesScanned,
    generated: index.generated.map((entry) => ({ file: entry.file, source: entry.source }))
  }
}

export function previewProjectTextEdit(
  session: ExpansionDocumentSession,
  request: ProjectTextEditRequest
): ChangeSetPreview {
  const target = session.text.byId.get(request.id)
  if (!target) {
    throw new Error(
      `No string at ${request.id} in this project — search again, the file may have moved`
    )
  }

  const plan = planTextReplacement(session.rootPath, target, request.text)
  const id = randomUUID()
  session.stage(id, plan)

  // How many lines the edit rewrites, which is the number worth showing: a
  // ten-line text box whose last line changed is one line in the diff, and
  // saying so is what tells somebody the write was surgical.
  const lines = plan.ops.reduce((total, op) => total + Math.max(op.remove, op.insert.length), 0)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That text is already what the file says' : null,
    patches: [],
    files: [
      {
        path: plan.file,
        summary:
          plan.notes.length > 0
            ? `${lines} ${lines === 1 ? 'line' : 'lines'} — ${plan.notes.join('; ')}`
            : `${lines} ${lines === 1 ? 'line' : 'lines'}`,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

function toWire(entry: ProjectString): ProjectTextString {
  return {
    id: entry.id,
    file: entry.file,
    line: entry.line,
    column: entry.column,
    endLine: entry.endLine,
    form: entry.form,
    symbol: entry.symbol,
    declaration: entry.declaration,
    text: entry.text,
    preview: previewText(entry.text),
    terminated: entry.terminated,
    terminatorIsWritten: terminatorIsWritten(entry.form),
    generatedFrom: entry.generatedFrom,
    conditional: entry.conditional,
    partCount: entry.parts.length
  }
}
