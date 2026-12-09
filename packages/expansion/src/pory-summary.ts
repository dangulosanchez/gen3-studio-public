import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { indexPory } from './pory'
import { asmBlocks } from './script-body'
import {
  readMapScriptFile,
  readProjectScriptLabels,
  type ProjectScriptLabels
} from './project-scripts'

/**
 * What a script *does*, read out of the poryscript that says so.
 *
 * The events list on a ROM answers three questions in the row itself — who is
 * this, what do they do, what do they say — because the ROM side decodes the
 * script and classifies it. A project showed a label instead: `Person 1` and
 * `ExampleTown_EventScript_Npc1`, which is the filename of the answer rather
 * than the answer. The sentence was sitting in a text file the whole time.
 *
 * So this reads it. Not a parser — a reader of the shapes that actually
 * occur. Measured across the user's 62 imported maps (432 scripts): 53% are a
 * single `msgbox`, 18% are a trainer battle, 10% talk with one branch. Those
 * three shapes are most of a game, and naming them turns a list of labels into
 * a list of people.
 *
 * Deliberately shallow. A script whose shape is not one of these reports no
 * archetype rather than a guess, exactly as the ROM's recogniser does, and the
 * row falls back to naming the script. A wrong label here would be worse than
 * none: it is the thing a person scans instead of opening the file.
 */

export interface ScriptArchetype {
  readonly id: string
  readonly label: string
  /** `likely` reads a shape; `certain` reads one deciding command. */
  readonly confidence: 'certain' | 'likely'
  readonly detail: string
}

export interface ScriptSummary {
  /** The first thing this script shows the player, as plain prose. */
  readonly firstText: string
  readonly archetype: ScriptArchetype | null
}

/**
 * Scripts every map shares, which no map declares.
 *
 * An object pointing at `EventScript_CutTree` has no body in its own file —
 * the body lives in `data/scripts/`, and the sprite plus the shared label is
 * the whole meaning. Recognising these by name is how a cut tree reads as a
 * cut tree rather than as an unresolved label.
 */
const SHARED_LABELS: Readonly<Record<string, { id: string; label: string }>> = {
  EventScript_CutTree: { id: 'cut-tree', label: 'Cut tree' },
  EventScript_RockSmash: { id: 'smashable-rock', label: 'Smashable rock' },
  EventScript_StrengthBoulder: { id: 'boulder', label: 'Strength boulder' },
  BerryTreeScript: { id: 'berry-tree', label: 'Berry tree' },
  Common_EventScript_PkmnCenterNurse: { id: 'nurse', label: 'Nurse' },
  Common_EventScript_ShowPokemonCenterSign: { id: 'sign', label: 'Sign' },
  Common_EventScript_FindItem: { id: 'item-ball', label: 'Item ball' },
  Common_EventScript_HiddenItemScript: { id: 'hidden-item', label: 'Hidden item' }
}

/**
 * The four arrow glyphs, as the game draws them rather than as the file spells
 * them.
 *
 * `charmap.txt` gives byte 7B two names — `LEFT_ARROW` and the katakana `ロ` —
 * and the importer wrote the katakana, because that is the spelling it found
 * first. The file is right either way and the game draws an arrow; a row that
 * says "Route 1 ロ Example Town" is not. Display only: nothing here rewrites
 * the file.
 */
const ARROW_GLYPHS: Readonly<Record<string, string>> = {
  ル: '↑',
  レ: '↓',
  ロ: '←',
  ワ: '→'
}

/** `OBJ_EVENT_GFX_BRENDAN_NORMAL` → `Brendan Normal`, the ROM catalogue's own wording. */
export function spriteLabel(graphicsId: string): string {
  // `OBJ_EVENT_GFX_SPECIES_SHINY(LILLIPUP)` → `Lillipup (shiny)`.
  const species = /^OBJ_EVENT_GFX_SPECIES(_SHINY)?(_FEMALE)?\((\w+)\)$/u.exec(graphicsId)
  if (species) {
    const notes = [species[1] && 'shiny', species[2] && 'female'].filter(Boolean)
    const name = spriteLabel(`OBJ_EVENT_GFX_${species[3]}`)
    return notes.length > 0 ? `${name} (${notes.join(', ')})` : name
  }
  const stem = graphicsId.replace(/^OBJ_EVENT_GFX_/u, '')
  if (stem === '' || stem === graphicsId) return graphicsId
  return stem
    .toLowerCase()
    .split('_')
    .map((word) => (word === '' ? '' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')
}

/**
 * The first thing this script shows the player.
 *
 * `trainerbattle_single` carries its own opening line as an argument, and it
 * runs *before* the `msgbox` that follows it — which is the line you see only
 * after winning. Reading the first `msgbox` therefore made every trainer row
 * quote its own defeat speech.
 */
function firstTextOf(body: string, texts: ReadonlyMap<string, string>): string {
  const call = /\b(?:trainerbattle\w*|msgbox|message)\b[\s(]/u.exec(body)
  if (call === null) return ''

  const open = call.index + call[0].length
  // Poryscript brackets its arguments; assembly writes them to the end of the
  // line. Both are a comma-separated list, which is all this needs — and the
  // assembly form is cut at the line end before it gets here rather than by a
  // rule inside the splitter, because poryscript wraps a long message over
  // several lines and a splitter that stopped at the first one read a third of
  // what somebody wrote and, worse, offered to overwrite only that third.
  const args = call[0].endsWith('(')
    ? splitArguments(body, open)
    : splitArguments(`${lineFrom(body, open)},`, 0)
  if (args.length === 0) return ''

  const resolve = (argument: string): string => {
    const quoted = [...argument.matchAll(/"((?:\\.|[^"\\])*)"/gu)].map((match) => match[1])
    // Several strings in one argument are one message continued — that is what
    // `format("…" "…")` is — so they join. Several *arguments* are not.
    if (quoted.length > 0) return plainly(quoted.join(''))
    const named = /^\s*([A-Za-z_]\w*)\s*$/u.exec(argument)
    return named === null ? '' : (texts.get(named[1]) ?? '')
  }

  if (!call[0].startsWith('trainerbattle')) return resolve(args[0])

  // A trainer battle's arguments start with who it is and, in the raw macro
  // form, how the battle runs; the first one that is words is the challenge.
  // Taking the first *string* instead glued the challenge to the speech they
  // make after losing, which is the next argument along.
  for (const argument of args) {
    const text = resolve(argument)
    if (text !== '') return text
  }
  return ''
}

/** The arguments of a call whose opening bracket is just before `open`, unsplit by nesting. */
export function splitArguments(body: string, open: number): string[] {
  const args: string[] = []
  let depth = 1
  let start = open
  for (let index = open; index < body.length; index += 1) {
    const char = body[index]
    if (char === '"') {
      index += 1
      while (index < body.length && body[index] !== '"') index += body[index] === '\\' ? 2 : 1
      continue
    }
    if (char === '(' || char === '[') depth += 1
    else if (char === ')' || char === ']') {
      depth -= 1
      if (depth === 0) {
        args.push(body.slice(start, index))
        return args
      }
    } else if (char === ',' && depth === 1) {
      args.push(body.slice(start, index))
      start = index + 1
    }
  }
  return args
}

/**
 * Escapes and markup out, so a row shows a sentence rather than source.
 *
 * `{PLAYER}` stays: the rest of this codebase writes placeholders in that form,
 * and a line reading "MOM: {PLAYER}, we're here!" is the line. What goes is the
 * display control — `{COLOR RED}`, `{PAUSE 16}` — which is how the words are
 * drawn rather than what they are, and the `$` that ends an assembly string.
 * Control is told apart by taking an argument, which is nearly all of it.
 */
function plainly(text: string): string {
  return text
    .replace(/\\[nlp]/gu, ' ')
    .replace(/\{(?:[^}]* [^}]*|PAUSE_UNTIL_PRESS|WAIT_SE|WAIT_BUTTON)\}/gu, '')
    .replace(/\\"/gu, '"')
    .replace(/[ルレロワ]/gu, (glyph) => ARROW_GLYPHS[glyph] ?? glyph)
    .replace(/\$$/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

function classify(body: string, firstText: string): ScriptArchetype | null {
  const has = (pattern: RegExp): boolean => pattern.test(body)
  const named = (pattern: RegExp): string => pattern.exec(body)?.[1] ?? ''

  if (has(/\btrainerbattle\w*\b/u)) {
    const who = named(/\btrainerbattle\w*\b[\s(]+(TRAINER_\w+)/u)
    return {
      id: 'trainer',
      label: 'Trainer',
      confidence: 'certain',
      detail: who === '' ? '' : who.replace(/^TRAINER_/u, '').replace(/_/gu, ' ')
    }
  }
  if (has(/\bpokemart\w*\b/u)) {
    return { id: 'shop', label: 'Shop', confidence: 'certain', detail: '' }
  }
  if (has(/\b(?:giveitem|additem|finditem)\b/u)) {
    const item = named(/\b(?:giveitem|additem|finditem)\b[\s(]+(ITEM_\w+)/u)
    return {
      id: 'gives-item',
      label: 'Gives an item',
      confidence: 'certain',
      detail: item === '' ? '' : item.replace(/^ITEM_/u, '').replace(/_/gu, ' ')
    }
  }
  if (has(/\bbraillemessage\b/u)) {
    // The words are braille glyphs; printing them would show a row of dots.
    return {
      id: 'braille',
      label: 'Braille',
      confidence: 'certain',
      detail: 'Writing on the wall, readable in the game once you can read braille'
    }
  }
  if (has(/\b(?:setwildbattle|dowildbattle)\b/u)) {
    return { id: 'wild-battle', label: 'Wild battle', confidence: 'certain', detail: '' }
  }
  if (has(/\bgivemon\b/u)) {
    return { id: 'gives-pokemon', label: 'Gives a Pokémon', confidence: 'certain', detail: '' }
  }
  if (has(/\b(?:warp|warpsilent|warpdoor|setwarp)\b/u)) {
    return { id: 'warps', label: 'Moves the player', confidence: 'certain', detail: '' }
  }
  if (has(/\bapplymovement\b/u)) {
    return {
      id: 'scene',
      label: 'A scene',
      confidence: 'likely',
      detail: 'Moves people about, so it is probably a cutscene rather than a chat'
    }
  }
  if (firstText !== '') {
    // One message and nothing else is a conversation and certainly nothing
    // more; a branch means it says different things at different times, which
    // is worth telling apart on the row.
    // Poryscript writes a branch as `if`; assembly writes it as a jump that
    // only sometimes happens. They mean the same thing on the row.
    const branching = has(/^\s*(?:if|switch|while)\b/mu) || has(/\b(?:goto|call)_if_\w+\b/u)
    return branching
      ? {
          id: 'conditional-talk',
          label: 'Talks, conditionally',
          confidence: 'likely',
          detail: 'Says different things depending on a flag or a variable'
        }
      : { id: 'talk', label: 'Talks', confidence: 'certain', detail: '' }
  }
  return null
}

/** The rest of the line beginning at `from`. */
function lineFrom(body: string, from: number): string {
  const end = body.indexOf('\n', from)
  return body.slice(from, end === -1 ? body.length : end)
}

/**
 * The same reading, of a map whose scripts are still assembly.
 *
 * Most maps in a ported project are: the importer turns one map at a time into
 * poryscript, and everything it has not reached is vanilla `scripts.inc`. Those
 * maps are browsed just as often, and a row that goes blank on them says the
 * tool only understands what it wrote itself.
 *
 * Assembly differs from poryscript in two ways that matter here and no others:
 * a label ends with `::` instead of opening a brace, and a command's arguments
 * run to the end of the line instead of sitting in brackets.
 */
function summariseAsm(text: string): ReadonlyMap<string, ScriptSummary> {
  const blocks = new Map<string, string>()
  for (const [name, block] of asmBlocks(text)) blocks.set(name, block.text)

  const texts = new Map<string, string>()
  for (const [name, body] of blocks) {
    const strings = [...body.matchAll(/\.string\s+"((?:\\.|[^"\\])*)"/gu)].map((m) => m[1])
    if (strings.length > 0) texts.set(name, plainly(strings.join('')))
  }
  for (const name of texts.keys()) blocks.delete(name)
  return summariseBodies(blocks, texts)
}

/**
 * Bodies to summaries, following a script that only sends you somewhere else.
 *
 * A surprising number do nothing but `goto`: the Silph Co. doors all defer to
 * one locked-door script, a tower's owner calls the script that does the
 * talking. Reading only the body in front of you leaves every one of those rows
 * blank while the answer is two lines away, so this follows the jump — a few
 * hops, never in a circle, and only when the script itself said nothing.
 */
function summariseBodies(
  bodies: ReadonlyMap<string, string>,
  texts: ReadonlyMap<string, string>
): ReadonlyMap<string, ScriptSummary> {
  const summaries = new Map<string, ScriptSummary>()
  for (const [name, body] of bodies) {
    const firstText = firstTextOf(body, texts)
    summaries.set(name, { firstText, archetype: classify(body, firstText) })
  }

  for (const [name, summary] of summaries) {
    if (summary.firstText !== '' || summary.archetype !== null) continue
    const seen = new Set<string>([name])
    let at = name
    for (let hop = 0; hop < 3; hop += 1) {
      const jump = /\b(?:goto|call)\b[\s(]+([A-Za-z_]\w*)/u.exec(bodies.get(at) ?? '')
      if (jump === null || seen.has(jump[1])) break
      seen.add(jump[1])
      at = jump[1]
      const reached = summaries.get(at)
      if (reached !== undefined && (reached.firstText !== '' || reached.archetype !== null)) {
        summaries.set(name, reached)
        break
      }
    }
  }
  return summaries
}

const cache = new Map<string, { text: string; summaries: ReadonlyMap<string, ScriptSummary> }>()

/**
 * Every script a map's own file declares, summarised.
 *
 * Cached against the file's own text, so an edit invalidates it and a redraw
 * does not re-read a thousand maps.
 */
export function summariseMapScripts(
  rootPath: string,
  mapName: string
): ReadonlyMap<string, ScriptSummary> {
  const file = readMapScriptFile(rootPath, mapName)
  const path = file.source === 'pory' ? file.poryPath : file.incPath
  if (path === null) return new Map()

  let text: string
  try {
    text = readFileSync(join(rootPath, path), 'utf8')
  } catch {
    return new Map()
  }

  const key = `${rootPath}\u0000${mapName}`
  const held = cache.get(key)
  if (held !== undefined && held.text === text) return held.summaries

  if (file.source !== 'pory') {
    const fromAsm = summariseAsm(text)
    cache.set(key, { text, summaries: fromAsm })
    return fromAsm
  }

  const summaries = summarisePory(text)
  cache.set(key, { text, summaries })
  return summaries
}

/** Every script a piece of poryscript declares, summarised. */
function summarisePory(text: string): ReadonlyMap<string, ScriptSummary> {
  const index = indexPory(text)
  const texts = new Map<string, string>()
  const bodies = new Map<string, string>()
  for (const statement of index.statements) {
    if (statement.name === null) continue
    if (statement.kind === 'text') {
      const lines = [...statement.text.matchAll(/"((?:\\.|[^"\\])*)"/gu)].map((match) => match[1])
      texts.set(statement.name, plainly(lines.join('')))
    } else if (statement.kind === 'script') {
      bodies.set(statement.name, statement.text.slice(statement.text.indexOf('{') + 1))
    }
  }
  return summariseBodies(bodies, texts)
}

/** A label no map declares — a cut tree, a nurse — recognised by name alone. */
export function sharedScriptSummary(label: string): ScriptSummary | null {
  const known = SHARED_LABELS[label]
  if (known === undefined) return null
  return {
    firstText: '',
    archetype: { ...known, confidence: 'certain', detail: 'Shared by every map that uses one' }
  }
}

/**
 * The scripts a map points at that are written somewhere else.
 *
 * Three quarters of a map's events run a script the map declares, and those are
 * read straight out of its own file. The rest are not: a house points at the
 * town's script, a berry tree and a cut tree point at `data/scripts`, the
 * Pyramid's squares all point at one script on a different map. Every one of
 * those rows was blank. The project already knows which file declares each
 * label — that is what `readProjectScriptLabels` is — so this follows it.
 */
export function projectScriptSummary(
  rootPath: string,
  mapName: string,
  label: string
): ScriptSummary | null {
  if (label === '') return null

  const own = summariseMapScripts(rootPath, mapName).get(label)
  if (own !== undefined) return own

  // A friendly name for the handful everything shares — a cut tree reads as a
  // cut tree, not as the four commands that make one.
  const shared = sharedScriptSummary(label)
  if (shared !== null) return shared

  const where = labelIndex(rootPath).byName.get(label)
  if (where === undefined) return null
  return summariseFile(join(rootPath, where.file)).get(label) ?? null
}

/**
 * Where every label in the project is declared, kept for a moment at a time.
 *
 * The scan reads every script file, which is a second on a real project and far
 * too much to do per row. It is also only consulted for a label the map's own
 * file does not declare, and a stale answer here shows a line of dialogue that
 * is a few seconds old — so a short hold is the right trade, and an edit still
 * appears without restarting anything.
 */
const FRESH_FOR_MS = 2000
const indexes = new Map<string, { at: number; labels: ProjectScriptLabels }>()

function labelIndex(rootPath: string): ProjectScriptLabels {
  const held = indexes.get(rootPath)
  const now = Date.now()
  if (held !== undefined && now - held.at < FRESH_FOR_MS) return held.labels
  const labels = readProjectScriptLabels(rootPath)
  indexes.set(rootPath, { at: now, labels })
  return labels
}

/** One script file's summaries, held while the file itself is unchanged. */
const files = new Map<string, { stamp: number; summaries: ReadonlyMap<string, ScriptSummary> }>()

function summariseFile(absolute: string): ReadonlyMap<string, ScriptSummary> {
  let stamp: number
  let text: string
  try {
    stamp = statSync(absolute).mtimeMs
    const held = files.get(absolute)
    if (held !== undefined && held.stamp === stamp) return held.summaries
    text = readFileSync(absolute, 'utf8')
  } catch {
    return new Map()
  }

  const summaries = absolute.endsWith('.pory') ? summarisePory(text) : summariseAsm(text)
  files.set(absolute, { stamp, summaries })
  return summaries
}
