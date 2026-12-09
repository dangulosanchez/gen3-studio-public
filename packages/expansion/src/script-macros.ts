import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * What the project's script macros are called, read from the project.
 *
 * Three facts an emitter needs that live in assembly rather than in a header,
 * and that this tool must not assume, because each one has already changed
 * between vanilla and expansion:
 *
 * - **Which command macros exist.** `asm/macros/event.inc` and command macro
 *   files included by `data/event_scripts.s` declare them;
 *   `applymovementat` and `waitmovementat` are vanilla names expansion folded
 *   into optional arguments of `applymovement`/`waitmovement`.
 * - **What a movement action is called.** `asm/macros/movement.inc` maps each
 *   `MOVEMENT_ACTION_*` constant to its macro, and the macro is what a
 *   `movement` block says: `walk_left`, not `walk_normal_left`. The numeric
 *   values agree with vanilla (measured: 158 of 158, 2026-09-07), the names do
 *   not.
 * - **Which specials imply a waitstate.** `data/specials.inc` marks some
 *   `def_special … waitstate=1`, and the `special` macro then emits a
 *   `waitstate` of its own. A ROM script that says `special X` then
 *   `waitstate` must be emitted as `special(X)` alone, or the game waits twice.
 */

export interface ScriptMacros {
  /** Every `.macro` in the event command macro sources. */
  readonly commands: ReadonlySet<string>
  /** `MOVEMENT_ACTION_WALK_NORMAL_LEFT` → `walk_left`. */
  readonly movementMacros: ReadonlyMap<string, string>
  /** Special names whose macro appends a waitstate. */
  readonly waitstateSpecials: ReadonlySet<string>
  /** Every special the table declares, in table order. */
  readonly specials: readonly string[]
  /**
   * Assembler symbols the command sources set — `MSGBOX_DEFAULT = 4`, `YES = 1`,
   * `STD_OBTAIN_ITEM = 0` — which scripts name and no header declares.
   */
  readonly symbols: ReadonlySet<string>
  /**
   * Each command's parameters and the comment written above it — what an
   * editor needs to offer a form for a step, and help for a command, without
   * a table of its own that would drift from the project's macros.
   */
  readonly signatures: ReadonlyMap<string, MacroSignature>
}

export interface MacroParameter {
  readonly name: string
  readonly required: boolean
  /** `amount=1` → `1`; null when there is none. */
  readonly defaultValue: string | null
}

export interface MacroSignature {
  readonly parameters: readonly MacroParameter[]
  /** The `@` comment lines directly above the `.macro`, joined; empty when there are none. */
  readonly help: string
}

export const EVENT_MACROS_PATH = 'asm/macros/event.inc'
export const MOVEMENT_MACROS_PATH = 'asm/macros/movement.inc'
export const SPECIALS_PATH = 'data/specials.inc'

const EVENT_SCRIPTS_PATH = 'data/event_scripts.s'

const MACRO = /^\s*\.macro\s+([A-Za-z_][A-Za-z0-9_]*)/gmu
const SYMBOL = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*[^\n]+$/gmu
const MOVEMENT_ACTION =
  /create_movement_action\s+([A-Za-z_][A-Za-z0-9_]*)\s*,\s*(MOVEMENT_ACTION_[A-Z0-9_]+)/gu
const DEF_SPECIAL = /^\s*def_special\s+([A-Za-z_][A-Za-z0-9_]*)([^\n]*)$/gmu

export function parseScriptMacros(event: string, movement: string, specials: string): ScriptMacros {
  event = stripBlockComments(event)
  const commands = new Set<string>()
  for (const match of event.matchAll(MACRO)) commands.add(match[1])
  const symbols = new Set<string>()
  for (const match of event.matchAll(SYMBOL)) symbols.add(match[1])

  const movementMacros = new Map<string, string>()
  for (const match of movement.matchAll(MOVEMENT_ACTION)) {
    // First declaration wins: `walk_left` and `walk_normal_left`-style aliases
    // can both name one constant, and the first is the one the project uses.
    if (!movementMacros.has(match[2])) movementMacros.set(match[2], match[1])
  }

  const waitstateSpecials = new Set<string>()
  const names: string[] = []
  for (const match of specials.matchAll(DEF_SPECIAL)) {
    names.push(match[1])
    if (/waitstate\s*=\s*1/u.test(match[2])) waitstateSpecials.add(match[1])
  }

  return {
    commands,
    movementMacros,
    waitstateSpecials,
    specials: names,
    symbols,
    signatures: parseSignatures(event)
  }
}

/** `.macro giveitem item:req, amount=1` and the `@` lines above it. */
function parseSignatures(event: string): Map<string, MacroSignature> {
  const signatures = new Map<string, MacroSignature>()
  const lines = event.split(/\r?\n/u)
  lines.forEach((line, index) => {
    const macro = /^\s*\.macro\s+([A-Za-z_][A-Za-z0-9_]*)\s*(.*)$/u.exec(line)
    if (macro === null || signatures.has(macro[1])) return
    const parameters = macro[2]
      .split(/\s*,\s*|\s+(?=[A-Za-z_][A-Za-z0-9_]*(?::|=|\s|$))/u)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [head, ...rest] = part.split('=')
        const [name, qualifier] = head.split(':')
        return {
          name: name.trim(),
          required: qualifier?.trim() === 'req',
          defaultValue: rest.length > 0 ? rest.join('=').trim() : null
        }
      })
    const help: string[] = []
    for (let above = index - 1; above >= 0; above -= 1) {
      const comment = /^\s*(?:@|\/\/)\s?(.*)$/u.exec(lines[above])
      if (comment === null) break
      help.unshift(comment[1].trim())
    }
    signatures.set(macro[1], { parameters, help: help.join(' ') })
  })
  return signatures
}

function stripBlockComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, (comment) => comment.replace(/[^\r\n]/gu, ' '))
}

export function readScriptMacros(rootPath: string): ScriptMacros {
  const read = (file: string): string => readFileSync(join(rootPath, file), 'utf8')
  const root = realpathSync(rootPath)
  const visited = new Set<string>()
  const sources: string[] = []

  // Only explicit command-source includes: the generic asm/macros.inc umbrella
  // also loads map, battle and movement macros, which are not event commands.
  // Like parseScriptMacros, this reads declarations, not preprocessor conditions.
  const commandSource = (file: string): boolean =>
    /^asm\/macros\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.inc$/u.test(file) &&
    file !== MOVEMENT_MACROS_PATH
  const includes = (source: string): string[] =>
    [
      ...stripBlockComments(source).matchAll(
        /^[\t ]*\.include[\t ]+"([^"]+)"[\t ]*(?:(?:@|\/\/)[^\r\n]*)?\r?$/gmu
      )
    ]
      .map((match) => match[1])
      .filter(commandSource)
  const visit = (file: string): void => {
    const path = realpathSync(resolve(root, file))
    const within = relative(root, path)
    if (isAbsolute(within) || within === '..' || within.startsWith(`..${sep}`)) return
    if (visited.has(path)) return
    visited.add(path)
    const source = readFileSync(path, 'utf8')
    sources.push(source)
    for (const included of includes(source)) visit(included)
  }

  visit(EVENT_MACROS_PATH)
  if (existsSync(join(root, EVENT_SCRIPTS_PATH))) {
    for (const included of includes(read(EVENT_SCRIPTS_PATH))) visit(included)
  }
  return parseScriptMacros(sources.join('\n'), read(MOVEMENT_MACROS_PATH), read(SPECIALS_PATH))
}
