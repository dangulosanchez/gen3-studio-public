import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ProjectScriptView, ProjectScriptViewRequest } from '@gen3/contracts'
import {
  asmBlocks,
  labelsIn,
  poryBlocks,
  readMap,
  readMapScriptFile,
  readProjectScriptLabels,
  type ExpansionMap,
  type ScriptBlock
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * One of a project's scripts, read in the row that runs it.
 *
 * Measured on this project's own maps: 79% of scripted events are a message
 * and are edited in place. The rest are the interesting ones — a branch, a
 * scene, a trainer with an approach — and for those the events list could say
 * what they were and not show them. The Scripts workspace is the right way in
 * when you mean to rewrite a file; it is far too much when you want to know
 * what a branch checks.
 *
 * A project has it easier than a ROM here: the script is already text somebody
 * wrote, so nothing is decoded, walked or recognised, and what comes back is
 * the file's own bytes. The one piece of work is knowing which names in it are
 * worth following — and offering only the ones the project really declares,
 * because a name that leads nowhere is a build failure rather than a journey.
 */

const ARRAYS: Readonly<Record<'object' | 'coord' | 'background', keyof ExpansionMap>> = {
  object: 'objectEvents',
  coord: 'coordEvents',
  background: 'bgEvents'
}

/** Nothing to show, said in words worth putting on screen. */
function nothing(reason: string): ProjectScriptView {
  return {
    status: 'unavailable',
    reason,
    label: '',
    file: '',
    line: 0,
    source: 'pory',
    text: '',
    reaches: []
  }
}

export function readProjectScriptView(
  session: ExpansionDocumentSession,
  request: ProjectScriptViewRequest
): ProjectScriptView {
  const mapName = session.groups.groups[request.group]?.[request.number]
  if (!mapName) return nothing(`No map at group ${request.group}, number ${request.number}`)

  let label = request.label ?? ''
  if (label === '') {
    if (request.kind === undefined || request.index === undefined) {
      return nothing('Nothing was asked for.')
    }
    const map = readMap(session.rootPath, mapName, session.groups)
    const events = map[ARRAYS[request.kind]]
    const raw = Array.isArray(events)
      ? (events[request.index] as Record<string, unknown> | undefined)
      : undefined
    if (raw === undefined) {
      return nothing(`${mapName} has no ${request.kind} event ${request.index + 1}.`)
    }
    label = typeof raw.script === 'string' ? raw.script.trim() : ''
    if (label === '' || label === '0x0') return nothing('This one runs no script yet.')
  }

  // The map's own file first, so the common case never pays for the project
  // scan — and so a label a map declares is read from that map even if some
  // other file happens to declare the same name.
  const own = fileOf(session.rootPath, mapName)
  const here = own === null ? undefined : own.blocks.get(label)
  const found =
    own !== null && here !== undefined
      ? { block: here, file: own.file, source: own.source, blocks: own.blocks }
      : elsewhere(session.rootPath, label)

  if (found === null) {
    return nothing(
      `Nothing in this project declares ${label}. The build would fail on it, and the Problems list says so.`
    )
  }

  const declared = readProjectScriptLabels(session.rootPath).byName
  const reaches = labelsIn(found.block.text)
    .filter((name) => name !== label && declared.has(name))
    .map((name) => ({
      label: name,
      here: found.blocks.has(name),
      // A block of words is read, not visited. Told apart by what it holds
      // rather than by what it is called, because a project names these
      // however it likes.
      isText: isWords(found.blocks.get(name)?.text ?? '')
    }))
    .sort((left, right) => Number(left.isText) - Number(right.isText))

  return {
    status: 'ready',
    reason: '',
    label,
    file: found.file,
    line: found.block.line,
    source: found.source,
    text: found.block.text,
    reaches
  }
}

interface ScriptFile {
  readonly file: string
  readonly source: 'pory' | 'asm'
  readonly blocks: ReadonlyMap<string, ScriptBlock>
}

/** A map's own script file, whichever of the two forms it is in. */
function fileOf(rootPath: string, mapName: string): ScriptFile | null {
  const map = readMapScriptFile(rootPath, mapName)
  const file = map.source === 'pory' ? map.poryPath : map.incPath
  if (file === null) return null
  return read(rootPath, file)
}

function read(rootPath: string, file: string): ScriptFile | null {
  let text: string
  try {
    text = readFileSync(join(rootPath, file), 'utf8')
  } catch {
    return null
  }
  const source = file.endsWith('.pory') ? 'pory' : 'asm'
  return { file, source, blocks: source === 'pory' ? poryBlocks(text) : asmBlocks(text) }
}

/** A label another file declares — a shared script, a neighbouring map's. */
function elsewhere(
  rootPath: string,
  label: string
): {
  block: ScriptBlock
  file: string
  source: 'pory' | 'asm'
  blocks: ReadonlyMap<string, ScriptBlock>
} | null {
  const at = readProjectScriptLabels(rootPath).byName.get(label)
  if (at === undefined) return null
  const file = read(rootPath, at.file)
  const block = file?.blocks.get(label)
  if (file === null || block === undefined) return null
  return { block, file: file.file, source: file.source, blocks: file.blocks }
}

/** A block that is words rather than commands. */
function isWords(text: string): boolean {
  return /\.string\s+"/u.test(text) || /^\s*text\s+\w+\s*\{/u.test(text)
}
