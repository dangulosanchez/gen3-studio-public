import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Resolving the names a source project uses back to the numbers the editors
 * were built around.
 *
 * The binary backend reads `graphics_id: 7`. A source project says
 * `OBJ_EVENT_GFX_TWIN`, and the number only exists after the compiler has run.
 * Something has to close that gap, and the contracts are the wrong place — they
 * model game concepts and should not learn about C.
 *
 * **This registry is derived, never persisted.** The project already declares
 * what exists, in `include/constants/`, and it is the authority. Writing a
 * parallel `symbols.json` would create a second source of truth that drifts the
 * moment anyone adds a map in Porymap. The one thing that *is* persisted lives
 * elsewhere: the mapping from a binary ROM's numeric identities to these names,
 * which has no source of truth anywhere and is a fact about the old artefact.
 *
 * Scope is C enums and simple `#define`s, which is what the constants headers
 * are. Anything computed — `(IS_FRLG ? A : B)`, arithmetic on other symbols —
 * is deliberately skipped rather than half-evaluated, because a wrong number
 * here draws the wrong sprite and nothing complains.
 */

export interface SymbolRegistry {
  /** Every resolved name, in one flat namespace, as the C preprocessor sees it. */
  readonly values: ReadonlyMap<string, number>
  /** Reverse lookup, first name wins where two names share a value. */
  readonly names: ReadonlyMap<number, string>
}

export interface RegistryLoadOptions {
  /** Headers to read, relative to `directory`. */
  readonly headers: readonly string[]
  /**
   * Where those headers live, when they are not constants.
   *
   * `include/config/` declares the same shape — plain `#define`s over literals
   * and over each other — and a reader whose data depends on a build toggle
   * (`OW_BERRY_YIELD_RATE`, and the `GEN_*` ladder it compares against) needs
   * those numbers by exactly this mechanism. Defaulting to `include/constants`
   * keeps every existing caller unchanged.
   */
  readonly directory?: string
}

/**
 * The headers the map domain needs.
 *
 * Kept explicit rather than globbing the directory: reading all of them costs
 * little but pulls hundreds of battle and item constants into a namespace where
 * a collision would silently shadow something. A reader asks for what it needs.
 */
/**
 * Map-script types, kept *out* of the map domain deliberately.
 *
 * `MAP_SCRIPT_ON_LOAD` is 1 and its siblings run to 7. `names` keeps the first
 * declaration of each value, so merging a header of very small numbers into a
 * shared registry changes what every other reader resolves 1 to 7 back into —
 * a whole class of quiet wrong answers for one convenience. A reader that
 * needs these asks for them on their own.
 */
export const MAP_SCRIPT_HEADERS = ['map_scripts.h'] as const

export const MAP_DOMAIN_HEADERS = [
  'event_objects.h',
  'event_object_movement.h',
  'map_types.h',
  // Sign facing directions, so an imported background event says which way the
  // player must stand rather than falling back to "any".
  'event_bg.h',
  'weather.h',
  'region_map_sections.h',
  'map_groups.h',
  // Generated from layouts.json. Needed so a mint can see that a layout id is
  // already taken — expansion's FireRed layouts own the unsuffixed
  // `LAYOUT_ROUTE1` names exactly as its maps own `MAP_ROUTE1`.
  'layouts.h',
  'metatile_behaviors.h',
  // Needed to write a map header back, not to read one: a changed music or
  // battle scene has to become a name again, and there is no name to find if
  // the registry never loaded these.
  'songs.h',
  'battle.h',
  'flags.h',
  'vars.h',
  'items.h',
  // Last, so a species never becomes the first name for a number another
  // header names: needed only to read and write OBJ_EVENT_GFX_SPECIES(...).
  'species.h'
] as const

export function loadSymbolRegistry(
  rootPath: string,
  options: RegistryLoadOptions = { headers: MAP_DOMAIN_HEADERS }
): SymbolRegistry {
  const values = new Map<string, number>()

  for (const header of options.headers) {
    let source: string
    try {
      source = readFileSync(
        join(rootPath, options.directory ?? 'include/constants', header),
        'utf8'
      )
    } catch {
      // A header this project does not have is not an error. Expansion adds and
      // removes them, and a reader that needs a missing symbol will say so with
      // the symbol's name, which is a better message than a path.
      continue
    }
    collectEnums(stripComments(source), values)
    collectDefines(stripComments(source), values)
  }

  const names = new Map<number, string>()
  for (const [name, value] of values) {
    if (!names.has(value)) names.set(value, name)
  }

  return { values, names }
}

export function resolve(registry: SymbolRegistry, name: string): number | null {
  return registry.values.get(name) ?? null
}

/**
 * Resolves a field that may be a name, a decimal string, or already a number.
 *
 * Map JSON is inconsistent about this by design — `trainer_sight_or_berry_tree_id`
 * is the string `"0"`, `flag` is either `"0"` or `FLAG_HIDE_...`, and `x` is a
 * real number. Callers should not each reinvent the three cases.
 */
export function resolveValue(registry: SymbolRegistry, raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '') return null
  if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10)
  if (/^0[xX][0-9a-fA-F]+$/.test(trimmed)) return Number.parseInt(trimmed.slice(2), 16)
  return speciesGraphicsId(registry, trimmed) ?? resolve(registry, trimmed)
}

/**
 * A Pokémon as somebody standing on a map: `OBJ_EVENT_GFX_SPECIES(LILLIPUP)`.
 *
 * Expansion gives every species an overworld sprite (the followers), and an
 * object event wears one through these function-like macros in
 * `event_objects.h`: the species number with `OBJ_EVENT_MON` set, plus a bit
 * each for shiny and female. A registry of `#define NAME VALUE` cannot see a
 * macro with an argument, so these were "not a value this project resolves"
 * and every Pokémon on a map read as graphics 0. The bits are spelled `(1u <<
 * 14)` and so on in the header; they are layout, not configuration.
 */
export const OBJ_EVENT_MON = 1 << 14
export const OBJ_EVENT_MON_SHINY = 1 << 13
export const OBJ_EVENT_MON_FEMALE = 1 << 12
const SPECIES_GRAPHICS = /^OBJ_EVENT_GFX_SPECIES(_SHINY)?(_FEMALE)?\(\s*(\w+)\s*\)$/u

export function speciesGraphicsId(registry: SymbolRegistry, text: string): number | null {
  const match = SPECIES_GRAPHICS.exec(text)
  if (!match) return null
  const species = registry.values.get(`SPECIES_${match[3]}`)
  if (species === undefined) return null
  return (
    species |
    OBJ_EVENT_MON |
    (match[1] ? OBJ_EVENT_MON_SHINY : 0) |
    (match[2] ? OBJ_EVENT_MON_FEMALE : 0)
  )
}

/** The macro call that writes `graphicsId`, or null when it is not a Pokémon one. */
export function speciesGraphicsName(registry: SymbolRegistry, graphicsId: number): string | null {
  if ((graphicsId & OBJ_EVENT_MON) === 0) return null
  const species = graphicsId & ~(OBJ_EVENT_MON | OBJ_EVENT_MON_SHINY | OBJ_EVENT_MON_FEMALE)
  let name: string | null = null
  for (const [candidate, value] of registry.values) {
    if (value === species && candidate.startsWith('SPECIES_')) {
      name = candidate.slice('SPECIES_'.length)
      break
    }
  }
  if (name === null) return null
  const shiny = graphicsId & OBJ_EVENT_MON_SHINY ? '_SHINY' : ''
  const female = graphicsId & OBJ_EVENT_MON_FEMALE ? '_FEMALE' : ''
  return `OBJ_EVENT_GFX_SPECIES${shiny}${female}(${name})`
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
}

/**
 * Walks `enum { A, B = 4, C }` and assigns C's numbering rules.
 *
 * Implicit entries continue from the last value, explicit ones reset the
 * counter. Both forms occur in expansion's headers, so neither can be assumed.
 * An entry whose value is an expression we do not evaluate stops the run: from
 * that point the counter is unknown, and guessing would number every later
 * member wrongly, which is far worse than leaving them unresolved.
 */
function collectEnums(source: string, into: Map<string, number>): void {
  // `enum __attribute__((packed)) { ... }` is how ten of this project's
  // constants headers are written, species and items among them. A pattern that
  // allows only a tag between `enum` and `{` matches none of them and resolves
  // zero species — silently, because an empty registry looks the same as a
  // header that declares nothing.
  const enumPattern = /enum\s+(?:__attribute__\s*\(\([^)]*\)\)\s*)?(?:[A-Za-z_]\w*\s*)?\{([^}]*)\}/g

  for (const match of source.matchAll(enumPattern)) {
    let next = 0
    let stopped = false

    for (const rawEntry of match[1].split(',')) {
      const entry = rawEntry.trim()
      if (entry === '') continue

      const assignment = entry.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/s)
      if (assignment) {
        const value = evaluateSimple(assignment[2].trim(), into)
        if (value === null) {
          stopped = true
          continue
        }
        into.set(assignment[1], value)
        next = value + 1
        stopped = false
        continue
      }

      const bare = entry.match(/^([A-Za-z_]\w*)$/)
      if (!bare) {
        stopped = true
        continue
      }
      if (stopped) continue

      into.set(bare[1], next)
      next += 1
    }
  }
}

function collectDefines(source: string, into: Map<string, number>): void {
  const definePattern = /^[ \t]*#define[ \t]+([A-Za-z_]\w*)[ \t]+([^\n\\]+)$/gm

  for (const match of source.matchAll(definePattern)) {
    const name = match[1]
    if (into.has(name)) continue
    const value = evaluateSimple(match[2].trim(), into)
    if (value !== null) into.set(name, value)
  }
}

/**
 * Evaluates the small set of value expressions the constants headers use.
 *
 * Literals, another symbol, a parenthesised wrapper, one symbol offset by a
 * literal, and — since it turned out to matter more than anything else here —
 * `|` over `<<`.
 *
 * The offset form is not optional: expansion's sixteen runtime graphics slots
 * are `#define OBJ_EVENT_GFX_VAR_0 (OBJ_EVENT_GFX_VARS + 0x0)`, and a reader
 * that skipped them would fail to resolve the sprite on every map that uses a
 * variable NPC.
 *
 * **`|` and `<<` are how every map constant is written.** `map_groups.h` is
 * generated as `MAP_ROUTE1 = (19 | (37 << 8))`, so a reader without them
 * returns null for all 939 of them — and the registry then holds no map
 * constants at all. During migration a missing registry entry can look like
 * a name is available, causing a collision with an existing map constant.
 *
 * Still not a C expression evaluator, and deliberately not: `(IS_FRLG ? A : B)`
 * depends on a build configuration this reader cannot see, and returning either
 * arm would be a confident wrong answer. The rule is that a form is evaluated
 * only when its value is unambiguous from the headers alone.
 */
function evaluateSimple(expression: string, known: ReadonlyMap<string, number>): number | null {
  const text = unwrap(expression)

  // Lowest precedence first, so `19 | (37 << 8)` splits at the bar. Only split
  // on a top-level operator — one inside parentheses belongs to a sub-term.
  const bar = splitTopLevel(text, '|')
  if (bar) {
    const left = evaluateSimple(bar[0], known)
    const right = evaluateSimple(bar[1], known)
    return left === null || right === null ? null : (left | right) >>> 0
  }

  const shift = splitTopLevel(text, '<<')
  if (shift) {
    const left = evaluateSimple(shift[0], known)
    const right = evaluateSimple(shift[1], known)
    return left === null || right === null ? null : (left << right) >>> 0
  }

  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10)
  if (/^0[xX][0-9a-fA-F]+$/.test(text)) return Number.parseInt(text.slice(2), 16)
  if (/^[A-Za-z_]\w*$/.test(text)) return known.get(text) ?? null

  const offset = text.match(/^([A-Za-z_]\w*)\s*([+-])\s*(0[xX][0-9a-fA-F]+|\d+)$/)
  if (offset) {
    const base = known.get(offset[1])
    if (base === undefined) return null
    const literal = offset[3].toLowerCase().startsWith('0x')
      ? Number.parseInt(offset[3].slice(2), 16)
      : Number.parseInt(offset[3], 10)
    return offset[2] === '+' ? base + literal : base - literal
  }

  return null
}

/** Strips wrapping parentheses, but only ones that actually wrap the whole term. */
function unwrap(expression: string): string {
  let text = expression.trim()
  while (text.startsWith('(') && text.endsWith(')')) {
    let depth = 0
    let wraps = true
    for (let index = 0; index < text.length - 1; index += 1) {
      if (text[index] === '(') depth += 1
      else if (text[index] === ')') depth -= 1
      // `(a) | (b)` closes its first group before the end: the outer brackets
      // are not a wrapper, and stripping them would corrupt the expression.
      if (depth === 0) {
        wraps = false
        break
      }
    }
    if (!wraps) return text
    text = text.slice(1, -1).trim()
  }
  return text
}

/** Splits on the last top-level occurrence of an operator, for left association. */
function splitTopLevel(text: string, operator: string): [string, string] | null {
  let depth = 0
  for (let index = text.length - operator.length; index >= 0; index -= 1) {
    const character = text[index]
    if (character === ')') depth += 1
    else if (character === '(') depth -= 1
    else if (
      depth === 0 &&
      text.startsWith(operator, index) &&
      // `<<` must not be read as two shifts, and `|` must not match `||`.
      text[index - 1] !== operator[0] &&
      text[index + operator.length] !== operator[0]
    ) {
      const left = text.slice(0, index).trim()
      const right = text.slice(index + operator.length).trim()
      if (left !== '' && right !== '') return [left, right]
    }
  }
  return null
}
