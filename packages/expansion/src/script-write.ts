import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { MapEdit } from './map-write'
import { renderProgram, type PoryProgram } from './pory'
import { MAP_SCRIPTS_INC, MAP_SCRIPTS_PORY, readMapScriptFile } from './project-scripts'

/**
 * Writing a map's poryscript, and pointing an event at a script.
 *
 * Two files change when a person gets a script: `scripts.pory` gains the
 * script, and `map.json` gains the label. They are separate plans on purpose —
 * the map side goes through `planMapWrite` like every other map edit, so it
 * keeps that writer's canonical-form guarantee — and a caller applies both or
 * neither.
 *
 * A `.pory` write is whole-file. Unlike `.string` edits in `project-text.ts`,
 * which had to be surgical because a `.inc` is hand-written assembly full of
 * things this tool does not model, a `.pory` this tool wrote is a rendering
 * of a `PoryProgram` and can be re-rendered whole. A hand-edited `.pory` is
 * edited through `replaceStatement`/`appendStatement` in `pory.ts` and then
 * written through the same plan, with `before` guarding against drift.
 *
 * The plan carries `null` for an absent file, so creating and deleting are
 * the same shape as editing and invert the same way.
 */

export class ScriptWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScriptWriteError'
  }
}

export interface ScriptFilePlan {
  /** Absolute, for the write. */
  readonly path: string
  /** Project-relative, for the change list. */
  readonly file: string
  /** Null when the file did not exist. */
  readonly before: string | null
  /** Null when the write removes the file. */
  readonly after: string | null
  readonly reason: string
  readonly unchanged: boolean
}

function relativePoryPath(mapName: string): string {
  return `data/maps/${mapName}/${MAP_SCRIPTS_PORY}`
}

/** Plans writing `after` as the map's `scripts.pory`, creating it if absent. */
export function planPoryFileWrite(
  rootPath: string,
  mapName: string,
  after: string,
  reason: string
): ScriptFilePlan {
  const file = relativePoryPath(mapName)
  const path = join(rootPath, file)
  const before = existsSync(path) ? readFileSync(path, 'utf8') : null
  return { path, file, before, after, reason, unchanged: before === after }
}

/** The same, from a program rather than text. */
export function planPoryProgramWrite(
  rootPath: string,
  mapName: string,
  program: PoryProgram,
  reason: string
): ScriptFilePlan {
  return planPoryFileWrite(rootPath, mapName, renderProgram(program), reason)
}

export function applyScriptFileWrite(plan: ScriptFilePlan): void {
  if (plan.unchanged) return

  const exists = existsSync(plan.path)
  if (plan.before === null && exists) {
    throw new ScriptWriteError(
      `${plan.file} was created since this write was planned; re-read and try again`
    )
  }
  if (plan.before !== null) {
    if (!exists) throw new ScriptWriteError(`${plan.file} was removed since this write was planned`)
    const current = readFileSync(plan.path, 'utf8')
    if (current !== plan.before) {
      throw new ScriptWriteError(
        `${plan.file} changed since this write was planned; re-read and try again`
      )
    }
  }

  if (plan.after === null) {
    unlinkSync(plan.path)
    return
  }
  mkdirSync(dirname(plan.path), { recursive: true })
  writeFileSync(plan.path, plan.after, 'utf8')
}

export function invertScriptFileWrite(plan: ScriptFilePlan): ScriptFilePlan {
  return {
    path: plan.path,
    file: plan.file,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged
  }
}

/**
 * Moves a map from hand-written assembly to poryscript.
 *
 * Two shapes, both from the poryscript README's own conversion advice:
 *
 * - The importer's stub (`<Map>_MapScripts::` / `.byte 0`) becomes the empty
 *   `mapscripts <Map>_MapScripts {}`, which compiles to the same two lines.
 * - Anything else is wrapped verbatim in a `raw` block, so the compiled `.inc`
 *   is byte-for-byte what it was. The scripts are then poryscript in name
 *   only, and can be rewritten one at a time afterwards.
 *
 * The existing `.inc` is left in place: the Makefile's rule regenerates it
 * from the new `.pory` on the next build, because the `.pory` is newer. Nothing
 * is deleted, so a build that has not run yet still assembles the old text.
 */
export function planMapScriptConversion(rootPath: string, mapName: string): ScriptFilePlan {
  const current = readMapScriptFile(rootPath, mapName)
  const file = relativePoryPath(mapName)
  const path = join(rootPath, file)

  if (current.source === 'pory') {
    const before = readFileSync(path, 'utf8')
    return {
      path,
      file,
      before,
      after: before,
      reason: `${mapName} already uses poryscript`,
      unchanged: true
    }
  }
  if (current.source === 'none') {
    throw new ScriptWriteError(`${mapName} has no ${MAP_SCRIPTS_INC} to convert`)
  }

  const asm = readFileSync(join(rootPath, current.incPath as string), 'utf8')
  const mapScripts = `${mapName}_MapScripts`

  if (current.stub) {
    return {
      path,
      file,
      before: null,
      after: `mapscripts ${mapScripts} {}\n`,
      reason: `Convert ${mapName} to poryscript (empty map-scripts table)`,
      unchanged: false
    }
  }

  if (asm.includes('`')) {
    throw new ScriptWriteError(
      `${current.incPath} contains a backtick, which a raw block cannot hold; convert it by hand`
    )
  }

  const body = asm.replace(/\s+$/u, '')
  return {
    path,
    file,
    before: null,
    after: `# Converted from ${MAP_SCRIPTS_INC} verbatim. Rewrite blocks as poryscript when you touch them.\nraw \`\n${body}\n\`\n`,
    reason: `Convert ${mapName} to poryscript (assembly kept verbatim in a raw block)`,
    unchanged: false
  }
}

export type EventScriptKind = 'object' | 'coord' | 'background'

const EVENT_ARRAYS: Readonly<Record<EventScriptKind, string>> = {
  object: 'object_events',
  coord: 'coord_events',
  background: 'bg_events'
}

const LABEL = /^[A-Za-z_][A-Za-z0-9_]*$/u

/**
 * Points an event at a script label, or at nothing with `"0x0"`.
 *
 * Whether the label exists is not checked here — that is
 * `unresolvedScriptReferences` in `project-scripts.ts`, run by the caller
 * with the file it is about to write included — because the label may be the
 * one being created in the same operation.
 */
export function setEventScript(kind: EventScriptKind, index: number, script: string): MapEdit {
  const value = script.trim()
  if (value !== '0x0' && !LABEL.test(value)) {
    throw new ScriptWriteError(
      `'${script}' is not a script label; expected a name like Map_EventScript_Thing, or 0x0`
    )
  }
  return {
    reason:
      value === '0x0'
        ? `Detach ${kind} ${index} from its script`
        : `Point ${kind} ${index} at ${value}`,
    apply: (document) => {
      const events = document[EVENT_ARRAYS[kind]]
      if (!Array.isArray(events) || index < 0 || index >= events.length) {
        throw new ScriptWriteError(`This map has no ${kind} event at index ${index}`)
      }
      const event = events[index] as Record<string, unknown>
      if (kind === 'background' && event.type !== 'sign') {
        throw new ScriptWriteError(
          `Background event ${index} is a ${String(event.type)}, and only signs run scripts`
        )
      }
      event.script = value
    }
  }
}
