import { randomUUID } from 'node:crypto'
import type {
  ChangeSetPreview,
  EventScriptEditRequest,
  MapScriptAddRequest,
  MapScriptRemoveRequest
} from '@gen3/contracts'
import {
  appendStatement,
  compilePory,
  indexPory,
  loadSymbolRegistry,
  MAP_SCRIPT_HEADERS,
  parseMapScriptEntries,
  planMapScriptConversion,
  planMapWrite,
  planPoryFileWrite,
  readMap,
  readMapScriptFile,
  readProjectScriptLabels,
  renderTopLevel,
  replaceStatement,
  setEventScript,
  type PoryMapScriptEntry
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A project map's arrival triggers — the `mapscripts` block — added and removed.
 *
 * These are where a story's beats hang: "when the player walks in, if the plot
 * is at step three, run this". On a ROM the table is a list of addresses and
 * adding one means finding free space; here it is six lines in the map's own
 * `scripts.pory`, which is why a project can offer to *write* the script as
 * well as point at one, and a ROM cannot.
 *
 * Two facts shape everything below:
 *
 * - **The block is the table.** There is exactly one `mapscripts <Map>_MapScripts`
 *   per map and the generated header names it, so adding an entry edits that
 *   block in place rather than writing a second one. A map still on the
 *   importer's stub has no `.pory` at all and gets one, holding the block it
 *   needs plus the new entry.
 * - **The game runs the first entry of each type.** A second `ON_TRANSITION`
 *   never runs, so it is refused by name instead of being written where nobody
 *   would ever see it.
 *
 * Every write is compiled by the project's own poryscript before it is staged,
 * so a preview that appears has already built once.
 */

export class ProjectMapScriptError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectMapScriptError'
  }
}

/** `MAP_SCRIPT_*` by the number the contract carries, from the project's own header. */
function typeNameOf(session: ExpansionDocumentSession, type: number): string {
  // Read on its own rather than from the session's shared registry: these run
  // 1 to 7, and a registry keeps the first name it saw for a value, so merging
  // them changes what every other reader resolves a small number back into.
  const types = loadSymbolRegistry(session.rootPath, { headers: [...MAP_SCRIPT_HEADERS] })
  for (const [name, value] of types.values) {
    if (value === type && name.startsWith('MAP_SCRIPT_')) return name
  }
  throw new ProjectMapScriptError(`This project declares no MAP_SCRIPT_ constant worth ${type}`)
}

/** The short name a minted script takes, so `MAP_SCRIPT_ON_TRANSITION` reads as `OnTransition`. */
function suffixOf(typeName: string): string {
  return typeName
    .replace(/^MAP_SCRIPT_ON_/u, '')
    .replace(/_TABLE$/u, '')
    .split('_')
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join('')
}

interface MapScriptFile {
  readonly mapName: string
  /** The `.pory` as it reads now, the stub's empty block included. */
  readonly text: string
  readonly blockName: string
  readonly entries: readonly PoryMapScriptEntry[]
  /** Null when the block has to be created rather than replaced. */
  readonly blockText: string | null
}

function readBlock(session: ExpansionDocumentSession, mapName: string): MapScriptFile {
  const file = readMapScriptFile(session.rootPath, mapName)
  if (file.source === 'asm' && !file.stub) {
    throw new ProjectMapScriptError(
      `${file.incPath} is hand-written assembly. Convert it to poryscript in the Scripts workspace first.`
    )
  }

  const blockName = `${mapName}_MapScripts`
  const text =
    file.source === 'pory'
      ? (planMapScriptConversion(session.rootPath, mapName).before ?? '')
      : `mapscripts ${blockName} {}\n`

  const block = indexPory(text).statements.find(
    (statement) => statement.kind === 'mapscripts' && statement.name === blockName
  )

  return {
    mapName,
    text,
    blockName,
    entries: block === undefined ? [] : parseMapScriptEntries(block.text),
    blockText: block?.text ?? null
  }
}

/** Replaces the map-scripts block with one holding `entries`, or adds it. */
function withEntries(file: MapScriptFile, entries: readonly PoryMapScriptEntry[]): string {
  const rendered = renderTopLevel({
    kind: 'mapscripts',
    name: file.blockName,
    entries: [...entries]
  })
  if (file.blockText === null) return appendStatement(file.text, rendered)

  const block = indexPory(file.text).statements.find(
    (statement) => statement.kind === 'mapscripts' && statement.name === file.blockName
  )
  if (block === undefined) return appendStatement(file.text, rendered)
  return replaceStatement(file.text, block, rendered)
}

function stage(
  session: ExpansionDocumentSession,
  mapName: string,
  text: string,
  reason: string
): ChangeSetPreview {
  const compiled = compilePory(session.rootPath, text)
  if (!compiled.ok) {
    throw new ProjectMapScriptError(
      compiled.line === null
        ? `poryscript refused this: ${compiled.message}`
        : `poryscript refused this at line ${compiled.line}: ${compiled.message}`
    )
  }

  const plan = planPoryFileWrite(session.rootPath, mapName, text, reason)
  const id = randomUUID()
  session.stage(id, plan)
  const delta = (plan.after ?? '').length - (plan.before ?? '').length

  return {
    id,
    title: reason,
    changedByteCount: Math.abs(delta),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That leaves the file as it is' : null,
    patches: [],
    files: [{ path: plan.file, summary: reason, byteDelta: delta }]
  }
}

export function previewProjectMapScriptAdd(
  session: ExpansionDocumentSession,
  request: MapScriptAddRequest
): ChangeSetPreview {
  const mapName = session.groups.groups[request.group]?.[request.number]
  if (!mapName) {
    throw new ProjectMapScriptError(`No map at group ${request.group}, number ${request.number}`)
  }

  const typeName = typeNameOf(session, request.type)
  const file = readBlock(session, mapName)
  if (file.entries.some((entry) => entry.type === typeName)) {
    throw new ProjectMapScriptError(
      `${mapName} already has a ${typeName} entry, and the game runs only the first of each type — a second would never run.`
    )
  }

  // Reuse what was chosen, or write one. A story beat has nothing to reuse,
  // which is why "write a new one" is the offer that matters here.
  let text = file.text
  let label = request.label ?? ''
  let wrote = false
  if (label === '') {
    const labels = readProjectScriptLabels(session.rootPath)
    const stem = `${mapName}_${suffixOf(typeName)}`
    label = stem
    for (let suffix = 2; labels.byName.has(label); suffix += 1) label = `${stem}_${suffix}`
    // `end` rather than `release`: nothing was locked, because nothing was
    // being talked to — the player walked in.
    text = appendStatement(text, `script ${label} {\n    end\n}`)
    wrote = true
  }

  const withEntry = withEntries({ ...file, text }, [
    ...file.entries,
    { type: typeName, script: label }
  ])

  return stage(
    session,
    mapName,
    withEntry,
    wrote
      ? `Run ${label} on ${typeName
          .replace(/^MAP_SCRIPT_/u, '')
          .toLowerCase()
          .replace(/_/gu, ' ')}`
      : `Run ${label} when ${mapName} ${typeName
          .replace(/^MAP_SCRIPT_ON_/u, '')
          .toLowerCase()
          .replace(/_/gu, ' ')} happens`
  )
}

export function previewProjectMapScriptRemove(
  session: ExpansionDocumentSession,
  request: MapScriptRemoveRequest
): ChangeSetPreview {
  const mapName = session.groups.groups[request.group]?.[request.number]
  if (!mapName) {
    throw new ProjectMapScriptError(`No map at group ${request.group}, number ${request.number}`)
  }

  const file = readBlock(session, mapName)
  const entry = file.entries[request.index]
  if (entry === undefined) {
    throw new ProjectMapScriptError(`${mapName} has no level script ${request.index + 1}`)
  }

  const remaining = file.entries.filter((_, index) => index !== request.index)
  // The script itself is left where it is. It may be reached from somewhere
  // else, and deleting a body because one table stopped naming it is how a
  // map loses work nobody asked it to lose. The Scripts workspace is where
  // an orphan gets removed, with the file in front of you.
  return stage(
    session,
    mapName,
    withEntries(file, remaining),
    `Stop running ${'script' in entry && entry.script !== '' ? entry.script : entry.type} on ${mapName}`
  )
}

/**
 * Points one of a map's events at a script that already exists.
 *
 * The other half of "give this person a script": that one writes a new body,
 * this one reuses a body somebody already wrote — two signs saying the same
 * thing, four trainers sharing an approach. A ROM does it by storing an
 * address; here it is a label, and the label must already be declared
 * somewhere the assembler will see, or the map would name something that is
 * not there and the failure would arrive twenty minutes into a build.
 */
export function previewProjectEventScript(
  session: ExpansionDocumentSession,
  request: EventScriptEditRequest
): ChangeSetPreview {
  const mapName = session.groups.groups[request.group]?.[request.number]
  if (!mapName) {
    throw new ProjectMapScriptError(`No map at group ${request.group}, number ${request.number}`)
  }

  const label = request.label ?? ''
  if (label !== '') {
    const declared = readProjectScriptLabels(session.rootPath).byName.has(label)
    if (!declared) {
      throw new ProjectMapScriptError(
        `Nothing in this project declares ${label}, so the build would fail on it.`
      )
    }
  }

  const map = readMap(session.rootPath, mapName, session.groups)
  const plan = planMapWrite(
    map,
    setEventScript(request.kind, request.index, label === '' ? '0x0' : label)
  )
  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That event already runs exactly this' : null,
    patches: [],
    files: [
      {
        path: plan.path.startsWith(session.rootPath)
          ? plan.path.slice(session.rootPath.length + 1)
          : plan.path,
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}
