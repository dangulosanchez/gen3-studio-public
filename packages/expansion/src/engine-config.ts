import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The expansion's own settings: `#define NAME VALUE // comment` in
 * `include/config/*.h`.
 *
 * Nothing else in this repo reads this directory, and it is the most
 * configurable thing about the expansion — 22 headers (`test.h` is a build
 * fixture, not user config), most lines shaped exactly like
 * `#define B_CRIT_CHANCE GEN_LATEST // Chances of landing a critical hit. …`.
 * A line is Tier 2 the way a data-table field is: no JSON round-trip to lean
 * on, so a write replaces only the value token and leaves the name, the
 * padding before it, and the comment untouched — the same discipline
 * `data-table-write.ts` uses on `gSpeciesInfo`.
 *
 * **The value's shape decides whether a form may touch it.** `GEN_LATEST`
 * through `GEN_9` and `TRUE`/`FALSE` are closed sets; a bare integer (decimal
 * or `0x…`, optionally negative) is a number box. Everything else — a
 * parenthesised expression like `(R_BUTTON)`, an arithmetic sum like
 * `GEN_COUNT + 1`, or a bare name like `FLAG_BADGE01_GET` used as another
 * define's value — is `expression`: shown as source and refused for edit,
 * the same call `project-table-reader.ts` makes for a species field it
 * cannot safely turn into a box. `species_enabled.h`'s 539 `P_FAMILY_*`
 * toggles are exactly this case: each one's value is a `P_GEN_N_POKEMON`
 * name, not a literal, so they read but do not edit here.
 *
 * **A line can hold more than a name says.** `caps.h`'s `B_EV_CAP_TYPE` line
 * ends with a `//` comment that itself contains the text `#define
 * B_EV_CAP_VARIABLE 12 // …` — a second definition typed after the first
 * one's comment marker with no newline between them. The C preprocessor
 * never sees it: everything after `//` is a comment to end of line, so that
 * text is inert, and the real `B_EV_CAP_VARIABLE` is its own line right
 * after. This reader is line-oriented for the same reason the compiler is —
 * it never matches `#define` except at the start of a physical line — so
 * that inert text is read as (long) comment prose and not as a second row.
 */

export const ENGINE_CONFIG_DIR = 'include/config'

/**
 * The 22 headers this panel shows, in the order the panel lists them.
 *
 * `test.h` is the 23rd file in the directory and is deliberately absent: its
 * own first lines say it exists for the test suite, not for a hack's
 * configuration, and every value in it either does nothing outside a build
 * running its own tests or actively breaks a normal one.
 */
export const ENGINE_CONFIG_HEADERS: readonly string[] = [
  'ai.h',
  'battle.h',
  'caps.h',
  'contest.h',
  'debug.h',
  'dexnav.h',
  'fishing.h',
  'follower_npc.h',
  'general.h',
  'item.h',
  'map_preview_screen.h',
  'name_box.h',
  'overworld.h',
  'pokedex_plus_hgss.h',
  'pokemon.h',
  'pokerus.h',
  'quickstart.h',
  'save.h',
  'species_enabled.h',
  'summary_screen.h',
  'text.h',
  'wild_encounter.h'
]

/**
 * The known headers, then any other a project added, alphabetically.
 *
 * A hack adds its own config the same way expansion does — this one keeps the
 * wind and hail tuning in `overworld_weather.h` — and a fixed list would hide
 * exactly the settings written for this game. `test.h` stays out either way.
 */
export function engineConfigHeaders(rootPath: string): string[] {
  let present: string[] = []
  try {
    present = readdirSync(join(rootPath, ENGINE_CONFIG_DIR))
  } catch {
    // Reading a known header reports the missing directory with its path.
  }
  const extras = present
    .filter((name) => name.endsWith('.h') && name !== 'test.h')
    .filter((name) => !ENGINE_CONFIG_HEADERS.includes(name))
    .sort()
  return [...ENGINE_CONFIG_HEADERS, ...extras]
}

export type EngineConfigValueKind = 'generation' | 'boolean' | 'number' | 'expression'

export interface EngineConfigRow {
  readonly name: string
  readonly value: string
  readonly valueKind: EngineConfigValueKind
  readonly comment: string
  /** 1-based line number, for display — a write looks the name up fresh. */
  readonly line: number
}

export interface EngineConfigHeader {
  readonly header: string
  readonly title: string
  readonly rows: readonly EngineConfigRow[]
}

export class EngineConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EngineConfigError'
  }
}

/**
 * A staged rewrite of one header's text.
 *
 * Shaped exactly like `MapWritePlan` / `HealLocationWritePlan` — `path`,
 * `before`, `after`, `reason`, `unchanged`, `wasCanonical` — on purpose:
 * `ExpansionDocumentSession`'s write dispatch recognises none of the other
 * plan shapes' discriminants (`changedCells`, `ops`, `asset`, `kind`,
 * `changedPixels`, `file`) in this one, so it falls through to the generic
 * text writer that already drives every plan shaped this way. `wasCanonical`
 * is always `true` here — a header has no canonical serializer to compare
 * against, and this writer never reformats a line it does not touch.
 */
export interface EngineConfigWritePlan {
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly unchanged: boolean
  readonly wasCanonical: boolean
}

const GENERATION_VALUE = /^GEN_(LATEST|[1-9])$/
const NUMBER_VALUE = /^-?(0[xX][0-9A-Fa-f]+|[0-9]+)$/
/** `#define`, the name, the whitespace run after it, then the rest of the line. */
const DEFINE_LINE = /^(#define[ \t]+)(\S+)([ \t]+)(.*)$/

export function classifyEngineConfigValue(value: string): EngineConfigValueKind {
  if (GENERATION_VALUE.test(value)) return 'generation'
  if (value === 'TRUE' || value === 'FALSE') return 'boolean'
  if (NUMBER_VALUE.test(value)) return 'number'
  return 'expression'
}

interface ParsedDefineLine {
  readonly name: string
  readonly value: string
  readonly comment: string
}

/**
 * One physical line, if it is a `#define NAME VALUE` this reader can show.
 *
 * Returns null for anything else: a blank line, a section comment, the
 * `#ifndef`/`#endif` guard, and — the one that matters — the include guard's
 * own `#define GUARD_CONFIG_X_H`, which this regex would otherwise match with
 * an empty value. `GUARD_` is reserved for exactly that line in every header
 * here, so name-prefix is enough to tell it apart without inspecting position.
 */
function parseDefineLine(line: string): ParsedDefineLine | null {
  const match = DEFINE_LINE.exec(line)
  if (!match) return null
  const [, , name, , remainder] = match
  if (name.startsWith('GUARD_')) return null

  const commentIndex = remainder.indexOf('//')
  const valuePart = commentIndex === -1 ? remainder : remainder.slice(0, commentIndex)
  const comment = commentIndex === -1 ? '' : remainder.slice(commentIndex + 2).trim()
  const value = valuePart.trimEnd()
  if (value.length === 0) return null

  return { name, value, comment }
}

const TITLE_OVERRIDES: Readonly<Record<string, string>> = {
  'ai.h': 'AI',
  'dexnav.h': 'DexNav',
  'follower_npc.h': 'Follower NPC',
  'pokedex_plus_hgss.h': 'Pokédex Plus HGSS',
  'pokemon.h': 'Pokémon',
  'pokerus.h': 'Pokérus'
}

/** A human title from the file name — `battle.h` becomes `Battle`. */
function titleFor(header: string): string {
  const override = TITLE_OVERRIDES[header]
  if (override !== undefined) return override
  return header
    .replace(/\.h$/, '')
    .split('_')
    .map((word) => (word.length === 0 ? word : word[0].toUpperCase() + word.slice(1)))
    .join(' ')
}

function headerPath(rootPath: string, header: string): string {
  if (!engineConfigHeaders(rootPath).includes(header)) {
    throw new EngineConfigError(`${header} is not one of this project's config headers`)
  }
  return join(rootPath, ENGINE_CONFIG_DIR, header)
}

export function readEngineConfigHeader(rootPath: string, header: string): EngineConfigHeader {
  const path = headerPath(rootPath, header)

  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (cause) {
    throw new EngineConfigError(`Could not read ${path}: ${(cause as Error).message}`)
  }

  const rows: EngineConfigRow[] = []
  const lines = source.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const parsed = parseDefineLine(lines[index])
    if (parsed === null) continue
    rows.push({
      name: parsed.name,
      value: parsed.value,
      valueKind: classifyEngineConfigValue(parsed.value),
      comment: parsed.comment,
      line: index + 1
    })
  }

  return { header, title: titleFor(header), rows }
}

/** Every header, in `ENGINE_CONFIG_HEADERS` order. */
export function readEngineConfig(rootPath: string): EngineConfigHeader[] {
  return engineConfigHeaders(rootPath).map((header) => readEngineConfigHeader(rootPath, header))
}

/**
 * Replaces only the value token of one `#define` line, keeping its name,
 * leading padding and trailing comment exactly where they were.
 *
 * The comment's column is preserved when the new value is no longer than the
 * old one, by padding the replacement out to the width the old value plus its
 * trailing spaces occupied. A longer value cannot preserve that column
 * without touching text this writer does not own, so it keeps whatever
 * padding was there (at least the one space most lines carry) and lets the
 * comment shift right — the same trade-off a hand edit would make.
 */
function buildDefineLine(line: string, newValue: string): string {
  const match = DEFINE_LINE.exec(line)
  if (!match) throw new EngineConfigError(`Line does not look like a #define: ${line}`)
  const [, prefix, name, gap, remainder] = match

  const commentIndex = remainder.indexOf('//')
  const valuePart = commentIndex === -1 ? remainder : remainder.slice(0, commentIndex)
  const commentPart = commentIndex === -1 ? '' : remainder.slice(commentIndex)
  const oldValue = valuePart.trimEnd()
  const trailingSpaces = valuePart.slice(oldValue.length)

  const newValuePart =
    newValue.length <= valuePart.length
      ? newValue.padEnd(valuePart.length)
      : newValue + trailingSpaces

  return `${prefix}${name}${gap}${newValuePart}${commentPart}`
}

function refusalFor(name: string, header: string, value: string): string {
  return (
    `${name} is written as ${value} in ${header}, and that is an expression the build ` +
    `evaluates, not a value this form can safely replace. Edit ${header} directly to change it.`
  )
}

/**
 * Stages a rewrite of one define's value.
 *
 * Looks the name up fresh in the file rather than trusting a line number a
 * reader may have handed back minutes ago — cheap here, since a header is at
 * most a few hundred lines, and it is what keeps a write correct if the file
 * changed since the panel last read it. `applyMapWrite`'s own precondition
 * (refuse if the file moved since `before` was captured) still catches a
 * change that lands between this call and Apply.
 */
export function planEngineConfigEdit(
  rootPath: string,
  header: string,
  name: string,
  value: string
): EngineConfigWritePlan {
  const path = headerPath(rootPath, header)
  const before = readFileSync(path, 'utf8')
  const lines = before.split('\n')

  let targetIndex = -1
  let target: ParsedDefineLine | null = null
  for (let index = 0; index < lines.length; index += 1) {
    const parsed = parseDefineLine(lines[index])
    if (parsed !== null && parsed.name === name) {
      targetIndex = index
      target = parsed
      break
    }
  }
  if (targetIndex === -1 || target === null) {
    throw new EngineConfigError(`${header} does not declare ${name}`)
  }

  if (classifyEngineConfigValue(target.value) === 'expression') {
    throw new EngineConfigError(refusalFor(name, header, target.value))
  }
  if (classifyEngineConfigValue(value) === 'expression') {
    throw new EngineConfigError(
      `${value} is not a generation, TRUE/FALSE or a plain number, so ${name} cannot be set ` +
        `to it through this form.`
    )
  }

  // A comment ending `(min-max)` states the range the build enforces; refusing
  // here says so before a build fails on it.
  const range = /\((-?\d+)-(-?\d+)\)\.?$/.exec(target.comment)
  if (range && classifyEngineConfigValue(value) === 'number') {
    const number = Number(value)
    if (number < Number(range[1]) || number > Number(range[2])) {
      throw new EngineConfigError(`${name} must be from ${range[1]} to ${range[2]}`)
    }
  }

  lines[targetIndex] = buildDefineLine(lines[targetIndex], value)
  const after = lines.join('\n')

  return {
    path,
    before,
    after,
    reason: `Set ${name} to ${value} in ${header}`,
    unchanged: after === before,
    wasCanonical: true
  }
}
