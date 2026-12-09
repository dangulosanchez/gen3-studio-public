import { randomUUID } from 'node:crypto'
import type {
  ChangeSetPreview,
  ProjectEventMessageEdit,
  ProjectEventMessagesRequest,
  ProjectEventMessagesView,
  ProjectTextEncoding
} from '@gen3/contracts'
import {
  CHARMAP_PATH,
  compilePory,
  encodeCharmapText,
  parseCharmapEncoder,
  findMessages,
  messagePreview,
  messageProblem,
  planPoryFileWrite,
  readMap,
  readMapScriptFile,
  replaceMessage,
  findAsmMessages,
  indexPory,
  parseTextSource,
  planTextReplacement,
  readProjectTextFile,
  type ExpansionMap,
  type PoryMessage,
  type ProjectString
} from '@gen3/expansion'
import { applyPoryTextReplacements, asQuotedPieces, toAutoString } from '@gen3/rom-text'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { readProjectTextMetrics } from './expansion-text-metrics'

/**
 * What one event says, read and rewritten from the map.
 *
 * The fast path for the commonest edit on a map. Over half of everything
 * standing on one is a single `msgbox`, and until now changing a line of it
 * meant leaving the map, finding the label in the Scripts workspace, finding
 * the string inside the label, and editing poryscript — the right way in for a
 * story beat and far too much ceremony for "this sign should say Route 2".
 *
 * A ROM has had this for as long as the script viewer has: a text argument in
 * the inspector is a text box you click into. This is that, for a project.
 *
 * Deliberately narrow. Only the strings a script *shows* are offered, and
 * everything else about the script stays where it is — this is not a second
 * script editor, it is the words. Both kinds of map are served: poryscript,
 * where a message is usually inline in its `msgbox`, and hand-written assembly
 * — most of a project, since upstream ships only `scripts.inc` — where the
 * `msgbox` names a label and the words are `.string` lines under it. Those are
 * written through `project-text.ts`, which already rewrites a `.string` run
 * surgically and refuses a file that changed since it was read. Converting a
 * map to poryscript used to be the price of editing a line of it.
 */

export class ProjectEventMessageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectEventMessageError'
  }
}

const ARRAYS: Readonly<Record<ProjectEventMessagesRequest['kind'], keyof ExpansionMap>> = {
  object: 'objectEvents',
  coord: 'coordEvents',
  background: 'bgEvents'
}

interface Located {
  readonly kind: 'pory'
  readonly mapName: string
  readonly label: string
  readonly poryPath: string
  readonly text: string
  readonly messages: readonly PoryMessage[]
}

/** An assembly script's words: `.string` runs under the labels its commands name. */
interface LocatedAsm {
  readonly kind: 'asm'
  readonly mapName: string
  readonly label: string
  /** Set when the assembly is a `raw` block of this `.pory`: compiled before staging. */
  readonly poryPath: string | null
  readonly messages: readonly {
    readonly command: string
    readonly target: ProjectString
    readonly sharedAs: string | null
  }[]
}

/** The map, the event, its script label and the words in it — or why there are none. */
function locate(
  session: ExpansionDocumentSession,
  request: ProjectEventMessagesRequest
): Located | LocatedAsm | { reason: string } {
  const mapName = session.groups.groups[request.group]?.[request.number]
  if (!mapName) return { reason: `No map at group ${request.group}, number ${request.number}` }

  const map = readMap(session.rootPath, mapName, session.groups)
  const events = map[ARRAYS[request.kind]]
  const raw = Array.isArray(events) ? (events[request.index] as Record<string, unknown>) : undefined
  if (raw === undefined) {
    return { reason: `${mapName} has no ${request.kind} event ${request.index + 1}` }
  }

  const label = typeof raw.script === 'string' ? raw.script.trim() : ''
  if (label === '' || label === '0x0') {
    return { reason: 'This one runs no script yet, so there is nothing it says.' }
  }

  const file = readMapScriptFile(session.rootPath, mapName)
  if (file.source !== 'pory' || file.poryPath === null) {
    if (file.incPath === null) return { reason: `${mapName} has no scripts file.` }
    return locateAsm(session, mapName, label, file.incPath)
  }

  const text = readFileSync(join(session.rootPath, file.poryPath), 'utf8')
  const messages = findMessages(text, label)
  if (messages.length === 0) {
    const raw = locateInRaw(session, mapName, label, file.poryPath, text)
    if (raw !== null) return raw
    // A label this map does not declare is the common case: a cut tree, a
    // nurse, a script on another map. Editing those from here would change
    // every map that uses one, which is a decision for the workspace.
    return {
      reason: file.declared.has(label)
        ? `${label} shows no message of its own.`
        : `${label} is written somewhere other than this map, so it is edited there.`
    }
  }

  return { kind: 'pory', mapName, label, poryPath: file.poryPath, text, messages }
}

function locateAsm(
  session: ExpansionDocumentSession,
  mapName: string,
  label: string,
  incPath: string
): LocatedAsm | { reason: string } {
  const source = readFileSync(join(session.rootPath, incPath), 'utf8')
  const references = findAsmMessages(source, label)
  if (references.length === 0) {
    return {
      reason: new RegExp(`^${label}::?`, 'mu').test(source)
        ? `${label} shows no message of its own.`
        : `${label} is written somewhere other than this map, so it is edited there.`
    }
  }

  // The map's own strings first: nearly every one lives at the bottom of the
  // same file. The project-wide index — five thousand files, held on the
  // session — only for the labels that are not, which are the shared ones.
  const local = new Map<string, ProjectString>()
  for (const entry of readProjectTextFile(session.rootPath, incPath)) {
    if (entry.symbol !== null && entry.form === '.string') local.set(entry.symbol, entry)
  }
  const messages: LocatedAsm['messages'][number][] = []
  for (const reference of references) {
    const target =
      local.get(reference.textLabel) ??
      session.text.strings.find(
        (entry) => entry.symbol === reference.textLabel && entry.form === '.string'
      )
    // A script label an operand names — where a trainer goes after the battle,
    // say — declares no words, and is not a message.
    if (target === undefined) continue
    const uses = source.match(new RegExp(`\\b${reference.textLabel}\\b`, 'gu'))?.length ?? 0
    const shared = target.file !== incPath || uses > 2
    messages.push({
      command: reference.command,
      target,
      sharedAs: shared ? reference.textLabel : null
    })
  }
  if (messages.length === 0) return { reason: `${label} shows no message of its own.` }
  return { kind: 'asm', mapName, label, poryPath: null, messages }
}

/**
 * A script still in the `raw` block a conversion left it in.
 *
 * Converting a map wraps its whole `scripts.inc` in `raw \`…\`` so it is
 * byte-for-byte what it was, and until now that made every word on the map
 * uneditable here — the poryscript reader sees one opaque statement. The
 * lines inside are assembly, so they are read as assembly where they sit:
 * the `.string` runs keep their line numbers in the `.pory`, and the same
 * surgical writer rewrites them there.
 */
function locateInRaw(
  session: ExpansionDocumentSession,
  mapName: string,
  label: string,
  poryPath: string,
  text: string
): LocatedAsm | null {
  const raws = indexPory(text).statements.filter((statement) => statement.kind === 'raw')
  const block = raws
    .map((statement) => text.slice(statement.start, statement.end))
    .find((body) => new RegExp(`^\\s*${label}::?\\s*$`, 'mu').test(body))
  if (block === undefined) return null
  const strings = new Map<string, ProjectString>()
  for (const entry of parseTextSource(text, poryPath, 'asm')) {
    if (entry.symbol !== null && entry.form === '.string') strings.set(entry.symbol, entry)
  }
  const messages: LocatedAsm['messages'][number][] = []
  // Words written in another file — a trainer's, in `data/text/trainers.inc` —
  // are found in the project's index and written there, not in this `.pory`.
  for (const reference of findAsmMessages(block, label)) {
    const here = strings.get(reference.textLabel)
    const target =
      here ??
      session.text.strings.find(
        (entry) => entry.symbol === reference.textLabel && entry.form === '.string'
      )
    if (target === undefined) continue
    const uses = text.match(new RegExp(`\\b${reference.textLabel}\\b`, 'gu'))?.length ?? 0
    messages.push({
      command: reference.command,
      target,
      sharedAs: here === undefined || uses > 2 ? reference.textLabel : null
    })
  }
  return messages.length === 0 ? null : { kind: 'asm', mapName, label, poryPath, messages }
}

/** A `.string` run's words without the `$` the file writes after them. */
const wordsOf = (target: ProjectString): string =>
  target.terminated ? target.text.slice(0, -1) : target.text

export function readProjectEventMessages(
  session: ExpansionDocumentSession,
  request: ProjectEventMessagesRequest
): ProjectEventMessagesView {
  const found = locate(session, request)
  if ('reason' in found) {
    return { status: 'unavailable', reason: found.reason, label: '', messages: [] }
  }
  if (found.kind === 'asm') {
    return {
      status: 'ready',
      reason: '',
      label: found.label,
      messages: found.messages.map((message) => ({
        text: wordsOf(message.target),
        preview: messagePreview(wordsOf(message.target)),
        command: message.command,
        sharedAs: message.sharedAs,
        form: 'plain' as const,
        format: null
      }))
    }
  }
  return {
    status: 'ready',
    reason: '',
    label: found.label,
    messages: found.messages.map((message) => ({
      text: message.text,
      preview: messagePreview(message.text),
      command: message.command,
      sharedAs: message.sharedAs,
      form: message.form,
      format: message.format
    }))
  }
}

export function previewProjectEventMessage(
  session: ExpansionDocumentSession,
  request: ProjectEventMessageEdit
): ChangeSetPreview {
  const found = locate(session, request)
  if ('reason' in found) throw new ProjectEventMessageError(found.reason)

  if (found.kind === 'asm') return previewAsmMessage(session, found, request)

  const message = found.messages[request.messageIndex]
  if (message === undefined) {
    throw new ProjectEventMessageError(`${found.label} has no message ${request.messageIndex + 1}`)
  }

  // Shorthands the project's font config defines (`\e` for é, …) are text
  // too; they are checked as what they become, the way the build reads them.
  const metrics = readProjectTextMetrics(session)
  const problem = messageProblem(applyPoryTextReplacements(metrics.config, request.text), {
    form: message.form
  })
  if (problem !== null) throw new ProjectEventMessageError(problem)

  const after = replaceMessage(found.text, message, written(found.text, message, request.text))
  // Compiled before it is staged, so a preview that appears has already built
  // once — the same promise every other project script write makes.
  const compiled = compilePory(session.rootPath, after)
  if (!compiled.ok) {
    throw new ProjectEventMessageError(
      compiled.line === null
        ? `poryscript refused this: ${compiled.message}`
        : `poryscript refused this at line ${compiled.line}: ${compiled.message}`
    )
  }

  const shown = request.text.replace(/\\[nlp]/gu, ' ').trim()
  const plan = planPoryFileWrite(
    session.rootPath,
    found.mapName,
    after,
    `${found.label} says “${shown.length > 48 ? `${shown.slice(0, 47)}…` : shown}”`
  )
  const id = randomUUID()
  session.stage(id, plan)
  const delta = (plan.after ?? '').length - (plan.before ?? '').length

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(delta),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That is what it says already' : null,
    patches: [],
    files: [{ path: plan.file, summary: plan.reason, byteDelta: delta }]
  }
}

/**
 * An assembly message rewritten through `planTextReplacement`: the `.string`
 * run under its label, re-emitted one directive per line of the box, lines
 * that did not change left alone, the `$` kept where the file had one.
 */
function previewAsmMessage(
  session: ExpansionDocumentSession,
  found: LocatedAsm,
  request: ProjectEventMessageEdit
): ChangeSetPreview {
  const message = found.messages[request.messageIndex]
  if (message === undefined) {
    throw new ProjectEventMessageError(`${found.label} has no message ${request.messageIndex + 1}`)
  }
  const problem = messageProblem(request.text)
  if (problem !== null) throw new ProjectEventMessageError(problem)

  const plan = planTextReplacement(
    session.rootPath,
    message.target,
    message.target.terminated ? `${request.text}$` : request.text,
    { kind: 'asm' }
  )
  if (message.target.file === found.poryPath) {
    // Inside a `.pory`, so it goes through poryscript like any other edit of
    // one. Words the raw block names from another file are an ordinary
    // `.string` edit there.
    const compiled = compilePory(session.rootPath, plan.after)
    if (!compiled.ok) {
      throw new ProjectEventMessageError(
        compiled.line === null
          ? `poryscript refused this: ${compiled.message}`
          : `poryscript refused this at line ${compiled.line}: ${compiled.message}`
      )
    }
  }
  const id = randomUUID()
  const shown = request.text.replace(/\\[nlp]/gu, ' ').trim()
  session.stage(id, {
    ...plan,
    reason: `${found.label} says “${shown.length > 48 ? `${shown.slice(0, 47)}…` : shown}”`
  })
  const lines = plan.ops.reduce((total, op) => total + Math.max(op.remove, op.insert.length), 0)
  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That is what it says already' : null,
    patches: [],
    files: [
      {
        path: plan.file,
        summary: `${lines} ${lines === 1 ? 'line' : 'lines'}`,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

/**
 * The words as they go into the file: in the form they came out of it.
 *
 * A message written as several quoted pieces — one per line of the box, the
 * way vanilla and `format()` lay text out — is written back that way, lined up
 * under its first quote, so the diff is the lines that changed rather than
 * the whole message folded onto one line. A multi-line string stays one,
 * with its own continuation indent, whenever the lexer would read the edit
 * back to the same text. Anything else is one piece, which can say anything.
 */
function written(fileText: string, message: PoryMessage, text: string): string {
  const quoteAt = message.start - 1
  const lineStart = fileText.lastIndexOf('\n', quoteAt) + 1
  const underQuote = fileText.slice(lineStart, quoteAt).replace(/[^\t]/gu, ' ')
  if (message.form === 'auto') {
    const original = fileText.slice(message.start, message.end)
    const continued = /\n([ \t]*)\S/u.exec(original)?.[1]
    return toAutoString(text, continued ?? `${underQuote} `) ?? text
  }
  if (message.pieces > 1) return asQuotedPieces(text, underQuote).slice(1, -1)
  return text
}

/**
 * Source text as the bytes this project's build will emit, for measuring.
 *
 * The charmap is read per call rather than held: it is one small file, and a
 * held copy would go stale the moment somebody adds a glyph to it.
 */
export function encodeProjectTexts(
  session: ExpansionDocumentSession,
  texts: readonly string[]
): ProjectTextEncoding[] {
  const encoder = parseCharmapEncoder(readFileSync(join(session.rootPath, CHARMAP_PATH), 'utf8'))
  return texts.map((text) => {
    const { bytes, problem } = encodeCharmapText(encoder, text)
    return { bytes: [...bytes], problem }
  })
}
