import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readFieldsIn, readKeyedBlocks, firstStringLiteral, type SourceSpan } from './c-reader'
import { readEngineConfigHeader } from './engine-config'
import { loadSymbolRegistry, resolveValue, type SymbolRegistry } from './symbols'

/**
 * Berries and natures, as a source project states them.
 *
 * The ROM reader beside this one (`src/main/rom/flavour-tables.ts`) walks two
 * fixed-stride tables. A project states the same two subjects as C, and not in
 * the same shape either — this is not a transcription of that reader with
 * `readFileSync` in front of it, and pretending otherwise is how a value ends
 * up under a label that means something else:
 *
 * - **A berry's fields are nested one level deeper.** `gBerries[]` holds a
 *   `struct Berry`, whose `.info` is the `struct BerryInfo` that carries the
 *   name, the firmness and the five flavours. The outer level is Natural Gift,
 *   Berry Crush and four graphics pointers.
 * - **Half the values are build-configuration dependent.** `.maxYield` is
 *   `YIELD_RATE(3, 5, 15, 20)` and `.growthDuration` is
 *   `GROWTH_DURATION(12, 12, 18, 24, 16, 24)`; which argument the game compiles
 *   is decided by `OW_BERRY_YIELD_RATE` and `OW_BERRY_GROWTH_RATE` in
 *   `include/config/overworld.h`. Reading the first argument, or the macro call
 *   as text, would be a confident wrong answer on any project that has moved
 *   those toggles — and moving them is the point of having them.
 * - **`growthDuration` is not `stageDuration`.** The ROM byte is hours per
 *   growth *stage*; the project field is hours for the whole plant, which
 *   `GetStageDurationByBerryType` divides by four (or by six, under
 *   `OW_BERRY_SIX_STAGES`). Same berry, same plant, numbers four times apart.
 *   Nothing here converts one into the other: each backend reports what it
 *   states, and `stageDurationLabel` in the view says which is on screen.
 * - **A nature is a pair of stats, not five signed bytes.** `gNaturesInfo`
 *   carries `.statUp` and `.statDown` as `enum Stat`, and a neutral nature
 *   states the same stat twice — `HARDY` is `STAT_ATK` up and `STAT_ATK` down.
 *   The five-column row the editor draws is derived from that pair here, so
 *   both backends hand the panel the same shape.
 *
 * Nothing in this module writes. A project's berry table is C with macros in
 * it, and putting a number back through that is a separate job from being able
 * to see one.
 */

/** `enum BerryId`, which is where berry ids come from. */
const ITEMS_HEADER = join('include', 'constants', 'items.h')
/** The `#define FOREACH_BERRY(F)` list that enum expands. */
const BERRIES_HEADER = join('include', 'constants', 'berries.h')
const BERRY_SOURCE = join('src', 'berry.c')
const NATURE_SOURCE = join('src', 'pokemon.c')

/** Config headers, in include order: `overworld.h` builds on `general.h`'s `GEN_*`. */
const CONFIG_HEADERS = ['general.h', 'overworld.h'] as const
/** Constants headers: firmness and colour from one, `enum Stat` and the natures from the other. */
const CONSTANT_HEADERS = ['berry.h', 'pokemon.h'] as const

export interface ProjectBerry {
  /** Its position in `enum BerryId`, so a row can be compared across backends. */
  readonly id: number
  /** `BERRY_ID_CHERI` — the identity a project actually has. */
  readonly constant: string
  readonly name: string
  readonly firmness: number
  readonly firmnessName: string
  /** Tenths of a centimetre, as the Berry Master reports it. */
  readonly size: number
  readonly maxYield: number
  readonly minYield: number
  /** Hours for the whole plant, not per stage. See the note above. */
  readonly growthDuration: number
  readonly spicy: number
  readonly dry: number
  readonly sweet: number
  readonly bitter: number
  readonly sour: number
  readonly smoothness: number
  /**
   * Fields this reader found but could not turn into a number, as written.
   *
   * Kept per berry rather than thrown: one unrecognised macro in one field is
   * not a reason to hide the other eleven, and the text is what a person needs
   * in order to see what their project says.
   */
  readonly unresolved: readonly UnresolvedField[]
}

export interface UnresolvedField {
  readonly field: string
  readonly text: string
}

export interface ProjectNature {
  readonly id: number
  /** `NATURE_LONELY`. */
  readonly constant: string
  readonly name: string
  /** Five values: Attack, Defense, Speed, Sp. Attack, Sp. Defense. */
  readonly modifiers: readonly number[]
  readonly unresolved: readonly UnresolvedField[]
}

export interface ProjectFlavourTables {
  readonly berries: readonly ProjectBerry[]
  readonly natures: readonly ProjectNature[]
  /** Firmness words in id order, read from the project's own enum. */
  readonly firmnessLabels: readonly string[]
  /**
   * How many stages this project's plants pass through.
   *
   * `OW_BERRY_SIX_STAGES` decides it, and it is the difference between a
   * `growthDuration` of 24 meaning six hours a stage and four. Reported rather
   * than applied, for the reason in the module note.
   */
  readonly growthStages: number
  /**
   * How many characters a berry name has room for, plus its terminator.
   *
   * `BERRY_NAME_LENGTH` is 6 in expansion and 7 in the ROM table, which is why
   * this project's Maranga is spelled `Marnga` with the reason in a comment
   * beside it. A panel that offered the ROM's seven would let someone type a
   * name their own project truncates.
   */
  readonly nameCapacity: number
  /** What went wrong at file level, in the voice the map readers use. */
  readonly issues: readonly string[]
}

/**
 * Berry id order, from the enum that declares it.
 *
 * `enum BerryId` is `BERRY_ID_NONE`, then `FOREACH_BERRY(UNPACK_BERRY_ID)`,
 * then a trailing E-Reader slot — so the numbers exist only after the
 * preprocessor has run, and `loadSymbolRegistry`, which reads enums and plain
 * defines, resolves none of them.
 *
 * Expanding that one list macro is enough, and reading the enum around it
 * rather than the list alone is what keeps the last berry honest:
 * `BERRY_ID_ENGIMA_E_READER` is declared *after* the list and `gBerries` states
 * it, so a reader built on the list alone has a berry it cannot number and has
 * to guess.
 *
 * Entries with an `=` are skipped. `NUM_BERRIES = BERRY_ID_ENGIMA_E_READER` is
 * another name for the slot above it, not a slot of its own.
 */
export function readBerryIdOrder(rootPath: string): Map<string, number> {
  const order = new Map<string, number>()

  const enumBody = readEnumBody(rootPath, ITEMS_HEADER, 'BerryId')
  if (enumBody === null) return order

  let next = 0
  for (const rawEntry of enumBody.split(',')) {
    let entry = rawEntry.replace(/\/\/[^\n]*/gu, '').trim()

    // The list macro carries its own commas, so it is written without one
    // after it and the slot declared next shares this part:
    // `FOREACH_BERRY(UNPACK_BERRY_ID)\n    BERRY_ID_ENGIMA_E_READER`. Taking
    // the part as the macro and moving on drops that slot — which is a berry
    // `gBerries` states, and it is the last one.
    const list = /^FOREACH_BERRY\s*\([^)]*\)/u.exec(entry)
    if (list) {
      for (const name of readBerryListMacro(rootPath)) {
        order.set(`BERRY_ID_${name}`, next)
        next += 1
      }
      entry = entry.slice(list[0].length).trim()
    }

    if (entry === '' || entry.includes('=')) continue

    const name = /^([A-Za-z_]\w*)$/u.exec(entry)
    if (!name) continue
    order.set(name[1], next)
    next += 1
  }

  return order
}

/** The names inside `#define FOREACH_BERRY(F) F(CHERI) …`, in order. */
function readBerryListMacro(rootPath: string): readonly string[] {
  let source: string
  try {
    source = readFileSync(join(rootPath, BERRIES_HEADER), 'utf8')
  } catch {
    return []
  }

  const start = source.indexOf('#define FOREACH_BERRY')
  if (start === -1) return []

  // The macro runs until a line that does not end in a backslash.
  let end = start
  for (const line of source.slice(start).split('\n')) {
    end += line.length + 1
    if (!line.trimEnd().endsWith('\\')) break
  }

  return [...source.slice(start, end).matchAll(/\bF\(\s*([A-Za-z_]\w*)\s*\)/gu)].map(
    (match) => match[1]
  )
}

/** The body of `enum <tag> { … }` in one header, or null if it declares none. */
function readEnumBody(rootPath: string, header: string, tag: string): string | null {
  let source: string
  try {
    source = readFileSync(join(rootPath, header), 'utf8')
  } catch {
    return null
  }
  const found = new RegExp(
    `enum\\s+(?:__attribute__\\s*\\(\\([^)]*\\)\\)\\s*)?${tag}\\s*\\{([^}]*)\\}`,
    'u'
  ).exec(source)
  return found === null ? null : found[1]
}

export function readProjectFlavourTables(rootPath: string): ProjectFlavourTables {
  const issues: string[] = []
  const symbols = mergeRegistries(
    loadSymbolRegistry(rootPath, { headers: [...CONFIG_HEADERS], directory: 'include/config' }),
    loadSymbolRegistry(rootPath, { headers: [...CONSTANT_HEADERS] })
  )

  return {
    berries: readBerries(rootPath, symbols, issues),
    natures: readNatures(rootPath, symbols, issues),
    firmnessLabels: readFirmnessLabels(rootPath),
    growthStages: readGrowthStages(rootPath),
    nameCapacity: readBerryNameCapacity(rootPath),
    issues
  }
}

/**
 * Six stages or four, from the toggle that decides it.
 *
 * Asked of `readEngineConfigHeader` rather than of the symbol registry, because
 * the registry resolves *numbers* and this value is `TRUE`. `TRUE` is declared
 * in `include/gba/types.h`, nowhere near the headers a data reader loads, so it
 * resolves to nothing — and `nothing` is falsy, which would have read every
 * six-stage project as a four-stage one and said so confidently. The config
 * reader hands back the token as written, which is the question being asked.
 */
function readGrowthStages(rootPath: string): number {
  let value: string
  try {
    value =
      readEngineConfigHeader(rootPath, 'overworld.h').rows.find(
        (row) => row.name === 'OW_BERRY_SIX_STAGES'
      )?.value ?? 'FALSE'
  } catch {
    return 4
  }
  const trimmed = value.trim()
  if (trimmed === 'FALSE' || trimmed === '0') return 4
  return trimmed === 'TRUE' || /^[1-9]\d*$/u.test(trimmed) ? 6 : 4
}

/**
 * `BERRY_NAME_LENGTH + 1`, from the header that declares the struct.
 *
 * `global.berry.h` is not a constants header, so the symbol registry does not
 * see it, and one define is not worth loading a file full of struct
 * definitions into a shared namespace for. Seven is the fallback because it is
 * what the struct has said since vanilla.
 */
function readBerryNameCapacity(rootPath: string): number {
  try {
    const source = readFileSync(join(rootPath, 'include', 'global.berry.h'), 'utf8')
    const found = /^[ \t]*#define[ \t]+BERRY_NAME_LENGTH[ \t]+(\d+)/mu.exec(source)
    if (found) return Number.parseInt(found[1], 10) + 1
  } catch {
    // Fall through to the struct's long-standing width.
  }
  return 7
}

function readBerries(
  rootPath: string,
  symbols: SymbolRegistry,
  issues: string[]
): readonly ProjectBerry[] {
  const path = join(rootPath, BERRY_SOURCE)
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (cause) {
    issues.push(`${BERRY_SOURCE}: ${(cause as Error).message}`)
    return []
  }

  const ids = readBerryIdOrder(rootPath)
  const macros = readFunctionMacros(source)
  const firmness = readFirmnessLabels(rootPath)
  const berries: ProjectBerry[] = []

  for (const block of readKeyedBlocks(source, 'BERRY_ID_')) {
    // `BERRY_ID_NONE` is the "no berry planted" sentinel — `?????`, no flavours,
    // no firmness — and listing it as a berry would put a row in the editor
    // that nobody can plant. The ROM table has no such slot to begin with.
    if (block.key === 'BERRY_ID_NONE') continue

    const outer = readFieldsIn(block.body)
    const info = outer.get('info')
    if (!info) {
      issues.push(`${BERRY_SOURCE}: ${block.key} states no .info block`)
      continue
    }

    const fields = readFieldsIn(innerBody(info))
    const unresolved: UnresolvedField[] = []
    // A field a designated initialiser omits is zero in C, and several are
    // omitted on purpose. Absent is therefore 0 with nothing reported; present
    // but unreadable is what `unresolved` is for.
    const number = (field: string): number => {
      const span = fields.get(field)
      if (!span) return 0
      const value = evaluate(span.text, symbols, macros)
      if (value === null) {
        unresolved.push({ field, text: span.text })
        return 0
      }
      return value
    }

    const firmnessValue = number('firmness')
    const nameSpan = fields.get('name')
    const name = nameSpan ? firstStringLiteral(nameSpan.text) : null
    if (nameSpan && name === null) unresolved.push({ field: 'name', text: nameSpan.text })

    const id = ids.get(block.key)
    if (id === undefined) {
      issues.push(`${ITEMS_HEADER}: enum BerryId does not declare ${block.key}`)
    }

    berries.push({
      id: id ?? berries.length + 1,
      constant: block.key,
      // The constant is the honest fallback, exactly as `speciesDisplayName`
      // does it: `BERRY_ID_CHERI` on screen says "this project declares no name
      // here", where an empty cell would say nothing at all.
      name: name ?? block.key,
      firmness: firmnessValue,
      firmnessName: firmness[firmnessValue] ?? `#${firmnessValue}`,
      size: number('size'),
      maxYield: number('maxYield'),
      minYield: number('minYield'),
      growthDuration: number('growthDuration'),
      spicy: number('spicy'),
      dry: number('dry'),
      sweet: number('sweet'),
      bitter: number('bitter'),
      sour: number('sour'),
      smoothness: number('smoothness'),
      unresolved
    })
  }

  return berries.sort((left, right) => left.id - right.id)
}

/**
 * The five-column row, from the two stats a project actually states.
 *
 * `enum Stat` runs `STAT_HP, STAT_ATK, … STAT_SPDEF`, and the nature columns
 * are that enum without HP — so `STAT_ATK` is column 0. A nature whose rise and
 * fall name the same stat is neutral, which is how all five of expansion's
 * neutral natures are written and why the two are compared before either is
 * applied.
 */
function natureModifiers(up: number | null, down: number | null): readonly number[] {
  const row = [0, 0, 0, 0, 0]
  if (up === null || down === null || up === down) return row
  if (up >= 1 && up <= 5) row[up - 1] = 1
  if (down >= 1 && down <= 5) row[down - 1] = -1
  return row
}

function readNatures(
  rootPath: string,
  symbols: SymbolRegistry,
  issues: string[]
): readonly ProjectNature[] {
  const path = join(rootPath, NATURE_SOURCE)
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (cause) {
    issues.push(`${NATURE_SOURCE}: ${(cause as Error).message}`)
    return []
  }

  const macros = readFunctionMacros(source)
  const natures: ProjectNature[] = []

  for (const block of readKeyedBlocks(source, 'NATURE_')) {
    const fields = readFieldsIn(block.body)
    const unresolved: UnresolvedField[] = []

    const stat = (field: string): number | null => {
      const span = fields.get(field)
      if (!span) return null
      const value = evaluate(span.text, symbols, macros)
      if (value === null) unresolved.push({ field, text: span.text })
      return value
    }

    const nameSpan = fields.get('name')
    const name = nameSpan ? firstStringLiteral(nameSpan.text) : null
    if (nameSpan && name === null) unresolved.push({ field: 'name', text: nameSpan.text })

    const id = resolveValue(symbols, block.key)
    if (id === null) {
      issues.push(`${NATURE_SOURCE}: ${block.key} is not a constant this project declares`)
      continue
    }

    natures.push({
      id,
      constant: block.key,
      name: name ?? block.key,
      modifiers: natureModifiers(stat('statUp'), stat('statDown')),
      unresolved
    })
  }

  return natures.sort((left, right) => left.id - right.id)
}

/**
 * Firmness words, in the order the project's own enum declares them.
 *
 * Hardcoding the six would work today and be wrong the moment a hack adds one,
 * and the whole point of reading a project is that it is the authority.
 */
export function readFirmnessLabels(rootPath: string): readonly string[] {
  let source: string
  try {
    source = readFileSync(join(rootPath, 'include', 'constants', 'berry.h'), 'utf8')
  } catch {
    return []
  }

  const body = /enum\s+BerryFirmness\s*\{([^}]*)\}/u.exec(source)
  if (!body) return []

  return body[1]
    .split(',')
    .map((entry) => entry.replace(/\/\/[^\n]*/gu, '').trim())
    .filter((entry) => entry.startsWith('BERRY_FIRMNESS_'))
    .map((entry) => titleCase(entry.slice('BERRY_FIRMNESS_'.length)))
}

/** `VERY_SOFT` reads as "Very soft", which is the word the Berry Tag shows. */
function titleCase(constant: string): string {
  const words = constant.toLowerCase().split('_')
  if (words.length === 0) return constant
  return [words[0].charAt(0).toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ')
}

interface FunctionMacro {
  readonly parameters: readonly string[]
  readonly body: string
}

/**
 * `#define NAME(a, b) body` in one file, for the two that berry data needs.
 *
 * Deliberately textual and one definition deep: `GROWTH_DURATION` and
 * `YIELD_RATE` are written in `berry.c` immediately above the table they serve,
 * and a hack that adds a third of the same shape gets it for free. Anything
 * else stays unevaluated and is reported, which is the rule `c-reader.ts` sets.
 */
function readFunctionMacros(source: string): ReadonlyMap<string, FunctionMacro> {
  const macros = new Map<string, FunctionMacro>()
  const pattern = /^[ \t]*#define[ \t]+([A-Za-z_]\w*)\(([^)]*)\)[ \t]+([^\n]*)$/gmu

  for (const match of source.matchAll(pattern)) {
    if (macros.has(match[1])) continue
    macros.set(match[1], {
      parameters: match[2]
        .split(',')
        .map((parameter) => parameter.trim())
        .filter((parameter) => parameter !== ''),
      body: match[3].trim()
    })
  }
  return macros
}

/**
 * The expression forms berry and nature data are written in, and no others.
 *
 * Over `resolveValue`'s literals and symbols this adds exactly three: a call to
 * a macro declared in the same file, a comparison, and a conditional. That is
 * what `OW_BERRY_COLORS == GEN_6_XY ? BERRY_COLOR_PURPLE : BERRY_COLOR_BLUE`
 * and the two yield macros need, and it stops there on purpose — `c-reader.ts`
 * is explicit that the end state of "one more syntax case" is a C front end
 * nobody asked for. An unrecognised form returns null and the caller reports
 * the text, so an editor shows what the file says rather than a wrong number.
 */
function evaluate(
  expression: string,
  symbols: SymbolRegistry,
  macros: ReadonlyMap<string, FunctionMacro>,
  depth = 0
): number | null {
  // A macro whose body invokes itself would otherwise not terminate. The
  // deepest real chain is `GROWTH_DURATION`'s six generations, which nests five
  // conditionals under one macro expansion; this is well past that and still
  // bounded.
  if (depth > 32) return null
  const text = unwrap(expression.trim())

  const conditional = splitConditional(text)
  if (conditional) {
    const condition = evaluate(conditional.condition, symbols, macros, depth + 1)
    if (condition === null) return null
    return evaluate(
      condition !== 0 ? conditional.whenTrue : conditional.whenFalse,
      symbols,
      macros,
      depth + 1
    )
  }

  const comparison = splitComparison(text)
  if (comparison) {
    const left = evaluate(comparison.left, symbols, macros, depth + 1)
    const right = evaluate(comparison.right, symbols, macros, depth + 1)
    if (left === null || right === null) return null
    return compare(comparison.operator, left, right) ? 1 : 0
  }

  const call = /^([A-Za-z_]\w*)\s*\(([\s\S]*)\)$/u.exec(text)
  if (call) {
    const macro = macros.get(call[1])
    if (!macro) return null
    const args = splitArguments(call[2])
    if (args.length !== macro.parameters.length) return null
    return evaluate(substitute(macro, args), symbols, macros, depth + 1)
  }

  return resolveValue(symbols, text)
}

function compare(operator: string, left: number, right: number): boolean {
  switch (operator) {
    case '==':
      return left === right
    case '!=':
      return left !== right
    case '>=':
      return left >= right
    case '<=':
      return left <= right
    case '>':
      return left > right
    default:
      return left < right
  }
}

/**
 * Whole-word parameter substitution, in one pass.
 *
 * One pass and not one replace per parameter: replacing them in turn rescans
 * text a previous parameter already produced, so an argument that happens to
 * contain a later parameter's name would be substituted a second time. Nothing
 * in these files does that today, and a reader that only works while that holds
 * is the kind of thing nobody remembers when it stops holding.
 */
function substitute(macro: FunctionMacro, args: readonly string[]): string {
  if (macro.parameters.length === 0) return macro.body
  const pattern = new RegExp(
    `\\b(?:${macro.parameters.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|')})\\b`,
    'gu'
  )
  return macro.body.replace(pattern, (found) => {
    const index = macro.parameters.indexOf(found)
    return index === -1 ? found : `(${args[index]})`
  })
}

interface Conditional {
  readonly condition: string
  readonly whenTrue: string
  readonly whenFalse: string
}

/**
 * Splits `a ? b : c` at the *first* top-level `?`.
 *
 * `?:` is right-associative, so the chain `x == A ? a : x == B ? b : c` has to
 * keep everything after the first colon together as one expression — splitting
 * at the last `?` would pair the wrong arms and hand back a plausible number
 * from the wrong generation.
 */
function splitConditional(text: string): Conditional | null {
  let depth = 0
  let question = -1

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '(' || character === '[') depth += 1
    else if (character === ')' || character === ']') depth -= 1
    else if (depth === 0 && character === '?') {
      question = index
      break
    }
  }
  if (question === -1) return null

  // The matching colon is the first one at this depth with no nested `?` still
  // open before it.
  let pending = 0
  depth = 0
  for (let index = question + 1; index < text.length; index += 1) {
    const character = text[index]
    if (character === '(' || character === '[') depth += 1
    else if (character === ')' || character === ']') depth -= 1
    else if (depth === 0 && character === '?') pending += 1
    else if (depth === 0 && character === ':') {
      if (pending === 0) {
        return {
          condition: text.slice(0, question),
          whenTrue: text.slice(question + 1, index),
          whenFalse: text.slice(index + 1)
        }
      }
      pending -= 1
    }
  }
  return null
}

const COMPARISONS = ['==', '!=', '>=', '<=', '>', '<'] as const

function splitComparison(
  text: string
): { readonly left: string; readonly operator: string; readonly right: string } | null {
  let depth = 0
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '(' || character === '[') depth += 1
    else if (character === ')' || character === ']') depth -= 1
    else if (depth === 0) {
      for (const operator of COMPARISONS) {
        if (!text.startsWith(operator, index)) continue
        return {
          left: text.slice(0, index),
          operator,
          right: text.slice(index + operator.length)
        }
      }
    }
  }
  return null
}

function splitArguments(text: string): string[] {
  const args: string[] = []
  let depth = 0
  let start = 0

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '(' || character === '[' || character === '{') depth += 1
    else if (character === ')' || character === ']' || character === '}') depth -= 1
    else if (character === ',' && depth === 0) {
      args.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  const last = text.slice(start).trim()
  if (last !== '' || args.length > 0) args.push(last)
  return args
}

/** Strips parentheses that wrap the whole term, and only those. */
function unwrap(expression: string): string {
  let text = expression.trim()
  while (text.startsWith('(') && text.endsWith(')')) {
    let depth = 0
    let wraps = true
    for (let index = 0; index < text.length - 1; index += 1) {
      if (text[index] === '(') depth += 1
      else if (text[index] === ')') depth -= 1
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

/**
 * The inside of a `{ … }` value, so `.info`'s fields can be read as fields.
 *
 * The offsets are carried along for shape only. `readFieldsIn` already reports
 * a field's span as the whole `.name = value` part rather than the value, and
 * nothing here writes; a writer would have to locate its own bytes.
 */
function innerBody(span: SourceSpan): SourceSpan {
  const open = span.text.indexOf('{')
  const close = span.text.lastIndexOf('}')
  if (open === -1 || close <= open) return span
  return {
    text: span.text.slice(open + 1, close),
    start: span.start + open + 1,
    end: span.start + close
  }
}

/** Config first: nothing in the constants headers redeclares a toggle. */
function mergeRegistries(config: SymbolRegistry, constants: SymbolRegistry): SymbolRegistry {
  const values = new Map(constants.values)
  for (const [name, value] of config.values) values.set(name, value)

  const names = new Map<number, string>()
  for (const [name, value] of values) {
    if (!names.has(value)) names.set(value, name)
  }
  return { values, names }
}
