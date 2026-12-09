import { indexPory } from './pory'

/**
 * One script's own text, found in the file that declares it.
 *
 * The map's events list can say what a script *does* — that is `pory-summary` —
 * and can edit the words it shows — that is `pory-message`. What it could not
 * do is show you the script. A ROM has had that since the beginning: expanding
 * a row opens the decoded script in place. On a project the same button walked
 * you out of the map and into a file, which is the right way in when you mean
 * to rewrite something and far too much when you want to know what a branch
 * checks.
 *
 * A project has it easier than a ROM here: the script is already text somebody
 * wrote, so nothing has to be decoded, walked or recognised. What is needed is
 * where it starts, where it ends, and which names in it are worth following.
 */

export interface ScriptBlock {
  readonly label: string
  /** One-based, so it lines up with an editor and with a compiler's complaint. */
  readonly line: number
  /** Exactly as written, indentation included. */
  readonly text: string
}

/**
 * Every labelled block in a piece of assembly.
 *
 * A label sits alone on its line and ends in `:` or `::`; everything to the
 * next one is its body. Text blocks come back like any other — `.string` is a
 * body as much as `msgbox` is, and telling them apart is the caller's business,
 * not this function's.
 */
export function asmBlocks(text: string): ReadonlyMap<string, ScriptBlock> {
  const blocks = new Map<string, ScriptBlock>()
  let label = ''
  let from = 0
  let line = 1
  const close = (at: number): void => {
    if (label !== '') blocks.set(label, { label, line, text: text.slice(from, at) })
  }
  for (const match of text.matchAll(/^(\w+)::?[ \t]*$/gmu)) {
    close(match.index)
    label = match[1]
    from = match.index + match[0].length
    // Counted rather than tracked: this runs once per file, on a redraw that
    // already read the file, and a wrong line number is worse than a slow one.
    line = text.slice(0, match.index).split('\n').length
  }
  close(text.length)
  return blocks
}

/** Every `script` a piece of poryscript declares, with its braces. */
export function poryBlocks(text: string): ReadonlyMap<string, ScriptBlock> {
  const blocks = new Map<string, ScriptBlock>()
  for (const statement of indexPory(text).statements) {
    if (statement.name === null) continue
    if (statement.kind !== 'script' && statement.kind !== 'text' && statement.kind !== 'movement') {
      continue
    }
    blocks.set(statement.name, {
      label: statement.name,
      line: statement.startLine,
      text: statement.text
    })
  }
  return blocks
}

/**
 * The names in a script worth offering to follow.
 *
 * Deliberately everything that looks like a label rather than a list of the
 * commands that take one: a project may define its own macros, and a follow
 * that is offered and turns out to lead nowhere is checked by the caller
 * against what the project actually declares. Constants are the one thing
 * excluded outright — `FLAG_`, `VAR_`, `ITEM_` and their kin are values, and a
 * list of every flag a script touches is not a list of places to go.
 */
export function labelsIn(text: string): readonly string[] {
  const seen = new Set<string>()
  // Strings hold prose, and prose holds words that look like anything.
  const body = text.replace(/"(?:\\.|[^"\\])*"/gu, '""')
  for (const match of body.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/gu)) {
    const name = match[0]
    if (CONSTANT.test(name) || !LABELLY.test(name)) continue
    seen.add(name)
  }
  return [...seen]
}

const CONSTANT =
  /^(?:FLAG|VAR|ITEM|SPECIES|TRAINER|MOVE|MUS|SE|OBJ_EVENT_GFX|MSGBOX|BG_EVENT|MAP_SCRIPT|B_|TYPE|ABILITY|HOLD_EFFECT|CONTEST|WEATHER|PARTY|STD|LOCALID|TRAINER_TYPE|MOVEMENT_TYPE)_/u

/** What a label is called in this project: it says what it is in its own name. */
const LABELLY = /(?:EventScript|_Script|Script_|Movement|Text|MapScripts)/u
