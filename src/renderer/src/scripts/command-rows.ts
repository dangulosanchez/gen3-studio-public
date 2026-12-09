import type { ScriptBlockSpec, ScriptCommandSpec } from '@gen3/contracts'
import { allCommandDefinitions, stdScriptIndex } from '@gen3/rom-scripts'

/**
 * How a raw script command reads and is typed back, everywhere this app
 * edits one: one line, `mnemonic 0xVALUE, 0xVALUE`, positional and in hex —
 * the same shape `formatScript` already prints, editable instead of
 * read-only. Shared between `ScriptViewer.tsx`'s block recompile editor and
 * the script creator, since both edit the exact same raw-command shape.
 *
 * Two exceptions, both authoring-only (a *decoded* command from an existing
 * block never carries either): `msgbox "text", 0xTYPE`, the one idiom whose
 * argument isn't a number, and every mnemonic in `LABEL_OPERAND_INDEX`
 * below, whose destination is always a block label rather than a number —
 * a hand-typed numeric pointer for these was refused before block labels
 * existed, so nothing is lost by making a label the only accepted shape.
 * `giveitem`/`finditem`/`givedecoration` are already all-numeric, the exact
 * shape a raw command line already parses, so they need no special case.
 */

/** A whole number, decimal or `0x`-prefixed hex — how this app shows values throughout. */
export function parseOperandValue(text: string): number | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  const value = trimmed.toLowerCase().startsWith('0x') ? parseInt(trimmed, 16) : Number(trimmed)
  return Number.isInteger(value) && value >= 0 ? value : null
}

const MSGBOX_ROW = /^msgbox\s+"((?:[^"\\]|\\.)*)"\s*,\s*(.+)$/u
const APPLYMOVEMENT_ROW = /^applymovement\s+(0x[0-9a-fA-F]+|\d+)\s*,\s*\[([^\]]*)\]\s*$/u
/**
 * trainerbattle idioms this app can author, mirroring the real pret
 * convenience macros (`trainerbattle_single`, `trainerbattle_double`, ...)
 * rather than exposing all 13 raw battle-type values numerically — mnemonic
 * → how many quoted dialogue arguments it takes. Hand-derived once from
 * `@gen3/rom-scripts`'s `trainer-battle.ts` shape table, kept as a small
 * hand list rather than an `@gen3/rom-scripts` import (unlike
 * `stdScriptIndex`/`allCommandDefinitions()` below, this shape table is
 * idiom-only — invisible to the mechanical command definitions, so there's
 * nothing to derive it from).
 */
export const TRAINER_BATTLE_IDIOM_TEXT_COUNT: Readonly<Record<string, number>> = {
  trainerbattle_single: 2,
  trainerbattle_no_intro: 1,
  trainerbattle_double: 3,
  trainerbattle_rematch: 2,
  trainerbattle_rematch_double: 3
}
const TRAINER_BATTLE_IDIOM_ROW =
  /^(trainerbattle_single|trainerbattle_no_intro|trainerbattle_double|trainerbattle_rematch|trainerbattle_rematch_double)\s+(.+)$/u
const QUOTED_TOKEN = /^"((?:[^"\\]|\\.)*)"$/u
/** `message "text"` and its five siblings — one quoted string, nothing else. */
const TEXT_PTR_IDIOM_ROW =
  /^(message|braillemessage|messageautoscroll|loadhelp|messageinstant|pokenavcall)\s+"((?:[^"\\]|\\.)*)"\s*$/u
/** `pokemart [item item ...]` and its two decoration siblings. */
const POKEMART_ROW = /^(pokemart|pokemartdecoration|pokemartdecoration2)\s*\[([^\]]*)\]\s*$/u
/** A label reference — `loop`, or XSE-style `@loop`. The `@` is accepted, never stored. */
const IDENTIFIER = /^@?[A-Za-z_]\w*$/u
const LABEL_LINE = /^([A-Za-z_]\w*):$/u
/** XSE's own way to start a labeled section, accepted alongside `name:`. */
const ORG_DIRECTIVE_LINE = /^#org\s+@([A-Za-z_]\w*)$/u
/** XSE's own directive, recognized only as the script's first content line. */
const DYNAMIC_DIRECTIVE = /^#dynamic\s+(0x[0-9a-fA-F]+|\d+)$/u

/**
 * Which positional operand a block label resolves into, per mnemonic — must
 * match `script-create.ts`'s own table. `goto_if_set`/`goto_if_eq` and their
 * siblings are sugar for `checkflag`/`compare_var_to_value` plus one of
 * these four raw branches, so they take the same one label, just after one
 * or two more leading numeric operands (the flag, or the variable and its
 * comparison value) than the raw form has.
 */
export const LABEL_OPERAND_INDEX: Readonly<Record<string, number>> = {
  goto: 0,
  call: 0,
  goto_if: 1,
  call_if: 1,
  goto_if_set: 1,
  goto_if_unset: 1,
  call_if_set: 1,
  call_if_unset: 1,
  goto_if_lt: 2,
  goto_if_eq: 2,
  goto_if_gt: 2,
  goto_if_le: 2,
  goto_if_ge: 2,
  goto_if_ne: 2,
  call_if_lt: 2,
  call_if_eq: 2,
  call_if_gt: 2,
  call_if_le: 2,
  call_if_ge: 2,
  call_if_ne: 2
}

/**
 * The name domains an operand token can be typed in — flags/variables (a
 * registry plus this project's own renames) and the ROM-table entities
 * (typeable identifiers synthesized server-side: `ITEM_ORAN_BERRY`,
 * `SPECIES_TREECKO`, `MOVE_POUND`, `TRAINER_YOUNGSTER_CALVIN`, and a
 * special's own registry name like `HealPlayerParty`).
 */
export type OperandNameDomain =
  'flag' | 'variable' | 'item' | 'species' | 'move' | 'trainer' | 'special'

/**
 * Name→id lookups, fetched once per session (`useScriptNameResolver`) and
 * threaded through as an optional argument, so every function below stays
 * pure and synchronous with no resolver given, exactly as it always has
 * been. Every lookup is optional — a resolver built before the entity
 * tables existed, or a test fixture that only cares about one domain,
 * degrades to numeric-only parsing for the rest.
 */
/** Every name a domain can complete to, sorted — for the operand typeahead. */
export type OperandNameCandidates = Partial<Record<OperandNameDomain, readonly string[]>>

export interface ScriptNameResolver {
  readonly flag?: (name: string) => number | null
  readonly variable?: (name: string) => number | null
  readonly item?: (name: string) => number | null
  readonly species?: (name: string) => number | null
  readonly move?: (name: string) => number | null
  readonly trainer?: (name: string) => number | null
  readonly special?: (name: string) => number | null
  /** Enumerable form of the same names, for the typeahead; parsing never reads it. */
  readonly candidates?: OperandNameCandidates
}

/**
 * Numeric always wins when it parses — `setflag 0x900` is never
 * reinterpreted as a name — so a resolver can only ever add acceptance, not
 * change what an existing numeric script means. With no resolver given
 * (the default everywhere below), this is exactly `parseOperandValue`.
 */
function parseOperandOrName(
  text: string,
  domain: OperandNameDomain,
  resolver: ScriptNameResolver | undefined
): number | null {
  const numeric = parseOperandValue(text)
  if (numeric !== null) return numeric
  return resolver?.[domain]?.(text.trim()) ?? null
}

/**
 * Which positional operands of the REAL opcodes carry a nameable domain,
 * derived mechanically from `allCommandDefinitions()` rather than
 * hand-listed — a hand list here was tried and found wrong by omission
 * (missed `copyvar`'s second operand, `specialvar`, `getplayerxy`,
 * `checkcoins`, `setworldmapflag`), the same drift risk
 * `TRAINER_BATTLE_IDIOM_TEXT_COUNT` above is small and static enough to
 * accept but a 227-opcode table is not. Deliberately excludes
 * `'var-or-literal'` (`setorcopyvar`'s second operand) — that domain's raw
 * value is genuinely dual-purpose in the ROM's own encoding depending on
 * range, not a name to resolve.
 */
const NAMEABLE_DOMAINS: ReadonlySet<string> = new Set([
  'flag',
  'variable',
  'item',
  'species',
  'move',
  'trainer',
  'special'
] satisfies OperandNameDomain[])

function rawOperandDomains(): ReadonlyMap<string, ReadonlyMap<number, OperandNameDomain>> {
  const byMnemonic = new Map<string, Map<number, OperandNameDomain>>()
  for (const definition of allCommandDefinitions()) {
    const domains = new Map<number, OperandNameDomain>()
    definition.operands.forEach((operand, index) => {
      if (NAMEABLE_DOMAINS.has(operand.domain)) {
        domains.set(index, operand.domain as OperandNameDomain)
      }
    })
    if (domains.size > 0) byMnemonic.set(definition.mnemonic, domains)
  }
  return byMnemonic
}

const RAW_OPERAND_DOMAINS = rawOperandDomains()

/**
 * The idiom-only mnemonics' own nameable leading operand — invisible to
 * `allCommandDefinitions()`, since these aren't real opcodes, so they can't
 * be derived the way the raw table above is. Mirrors `LABEL_OPERAND_INDEX`'s
 * own list of the branch mnemonics; `giveitem`/`finditem` are the item
 * idioms (`trainerbattle_*` resolves its trainer inside its own parser).
 */
const IDIOM_OPERAND_DOMAINS: Readonly<Record<string, Readonly<Record<number, OperandNameDomain>>>> =
  {
    goto_if_set: { 0: 'flag' },
    goto_if_unset: { 0: 'flag' },
    call_if_set: { 0: 'flag' },
    call_if_unset: { 0: 'flag' },
    goto_if_lt: { 0: 'variable' },
    goto_if_eq: { 0: 'variable' },
    goto_if_gt: { 0: 'variable' },
    goto_if_le: { 0: 'variable' },
    goto_if_ge: { 0: 'variable' },
    goto_if_ne: { 0: 'variable' },
    call_if_lt: { 0: 'variable' },
    call_if_eq: { 0: 'variable' },
    call_if_gt: { 0: 'variable' },
    call_if_le: { 0: 'variable' },
    call_if_ge: { 0: 'variable' },
    call_if_ne: { 0: 'variable' },
    giveitem: { 0: 'item' },
    finditem: { 0: 'item' }
  }

/** The name domain of one positional operand, or null for plain numeric. */
export function operandDomainAt(mnemonic: string, index: number): OperandNameDomain | null {
  return (
    IDIOM_OPERAND_DOMAINS[mnemonic]?.[index] ??
    RAW_OPERAND_DOMAINS.get(mnemonic)?.get(index) ??
    null
  )
}

export interface OperandTokenSpan {
  /** Index in `value` of the token's first character. */
  readonly start: number
  /** Index in `value` right after the token. */
  readonly end: number
  /** What's typed so far, up to the caret — for filtering candidates. */
  readonly partial: string
}

/**
 * The comma-delimited operand token the caret sits in on the current line —
 * for the name typeahead, which needs both the typed prefix and exactly
 * what span to replace on accept, the same two things
 * `currentMovementActionSpan` supplies for movement lists. Null while the
 * caret is inside a quoted or bracketed span (those have their own
 * affordances), before the mnemonic is finished, or on a comment.
 */
export function currentOperandTokenSpan(value: string, caret: number): OperandTokenSpan | null {
  const lineStart = currentLineStart(value, caret)
  const nextNewline = value.indexOf('\n', lineStart)
  const lineEnd = nextNewline === -1 ? value.length : nextNewline
  const line = value.slice(lineStart, lineEnd)

  const whitespace = /\s/u.exec(line)
  if (whitespace === null) return null
  const rest = line.slice(whitespace.index + 1)
  const restOffset = lineStart + whitespace.index + 1
  const absoluteCaret = Math.max(lineStart, Math.min(caret, value.length))
  if (absoluteCaret < restOffset) return null

  // Walk top-level structure up to the caret; bail inside quotes/brackets
  // or past a live comment, then take the token around the caret.
  let tokenStart = restOffset
  for (let i = 0; i < rest.length && restOffset + i < absoluteCaret; i += 1) {
    const char = rest[i]
    if (char === '"') {
      let scan = i + 1
      while (scan < rest.length) {
        if (rest[scan] === '\\') {
          scan += 2
          continue
        }
        if (rest[scan] === '"') break
        scan += 1
      }
      if (absoluteCaret <= restOffset + scan) return null
      i = scan
      tokenStart = restOffset + scan + 1
      continue
    }
    if (char === '[') {
      let scan = i + 1
      while (scan < rest.length && rest[scan] !== ']') scan += 1
      if (absoluteCaret <= restOffset + scan) return null
      i = scan
      tokenStart = restOffset + scan + 1
      continue
    }
    if (char === "'") return null
    if (char === ',') tokenStart = restOffset + i + 1
  }

  while (tokenStart < absoluteCaret && /\s/u.test(value[tokenStart])) tokenStart += 1
  let end = absoluteCaret
  while (end < lineEnd && !/[\s,'"[\]]/u.test(value[end])) end += 1

  return { start: tokenStart, end, partial: value.slice(tokenStart, absoluteCaret) }
}

/**
 * Tries `name:` first, then XSE's own `#org @name` — either starts a block,
 * the bare (`@`-free) name returned either way. Unlike `#dynamic` (a
 * once-at-the-top concept), `#org` is recognized on any line: a real script
 * has one `#org` section per block, not just its first. A trailing comment
 * (`loop: ' the main loop`) is stripped before either regex runs — both are
 * end-anchored, so a comment left in place would make an otherwise-valid
 * label line fail to match.
 */
function matchBlockLabelLine(line: string): string | null {
  const stripped = stripComment(line)
  const colon = LABEL_LINE.exec(stripped)
  if (colon !== null) return colon[1]
  const org = ORG_DIRECTIVE_LINE.exec(stripped)
  return org !== null ? org[1] : null
}

function unescapeQuotedText(raw: string): string {
  return raw.replace(/\\(.)/gu, '$1')
}

function escapeQuotedText(text: string): string {
  return text.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')
}

/**
 * Splits operand text on top-level commas, respecting a quoted span's own
 * commas — the same scan `currentOperandContext` already does for caret
 * tracking, reused here to actually extract the tokens. `null` on an
 * unterminated quote, the one shape nothing downstream could make sense of.
 */
function splitTopLevelTokens(operandText: string): readonly string[] | null {
  const tokens: string[] = []
  let current = ''
  let inQuotes = false
  for (let index = 0; index < operandText.length; index += 1) {
    const char = operandText[index]
    if (inQuotes) {
      current += char
      if (char === '\\') {
        current += operandText[index + 1] ?? ''
        index += 1
        continue
      }
      if (char === '"') inQuotes = false
      continue
    }
    if (char === '"') {
      inQuotes = true
      current += char
      continue
    }
    if (char === ',') {
      tokens.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  if (inQuotes) return null
  tokens.push(current.trim())
  return tokens
}

/**
 * XSE's own line-comment marker. Strips everything from the first live
 * (non-quoted) `'` onward — a single linear scan, same shape as
 * `splitTopLevelTokens`, so a `'` inside `msgbox`'s or a trainerbattle
 * idiom's quoted text (an apostrophe in real dialogue, e.g. `"Can't go
 * there"`) is just text, never a comment start, however many quoted spans
 * come before it on the line. An unterminated quote returns the line
 * unchanged — a missing closing quote should still fail to parse exactly as
 * it does today, not be silently truncated at a `'` that was never really a
 * comment.
 */
function stripComment(line: string): string {
  let inQuotes = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (inQuotes) {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === '"') inQuotes = false
      continue
    }
    if (char === '"') {
      inQuotes = true
      continue
    }
    if (char === "'") return line.slice(0, index).trim()
  }
  return line.trim()
}

/** A line that's blank, or nothing but a comment, once trimmed. */
function isBlankOrComment(line: string): boolean {
  return stripComment(line).length === 0
}

/**
 * `trainerbattle_single 0xID, "intro", "defeat"` and its four siblings — a
 * trainer id followed by exactly as many quoted dialogue strings as
 * `TRAINER_BATTLE_IDIOM_TEXT_COUNT` declares. No local id: the real pret
 * convenience macros of the same name never take one either — every one of
 * them hardcodes `LOCALID_NONE` (0), letting the trainer-battle system use
 * its own sight-based detection instead of a specific map object.
 */
function parseTrainerBattleIdiomRow(
  mnemonic: string,
  operandText: string,
  resolver: ScriptNameResolver | undefined
): ScriptCommandSpec | null {
  const textCount = TRAINER_BATTLE_IDIOM_TEXT_COUNT[mnemonic]
  const tokens = splitTopLevelTokens(operandText)
  if (tokens === null || tokens.length !== 1 + textCount) return null

  const trainerId = parseOperandOrName(tokens[0], 'trainer', resolver)
  if (trainerId === null) return null

  const texts: string[] = []
  for (const token of tokens.slice(1)) {
    const match = QUOTED_TOKEN.exec(token)
    if (match === null) return null
    texts.push(unescapeQuotedText(match[1]))
  }
  return { mnemonic, operands: [trainerId], texts }
}

/** `mnemonic 0xVALUE, 0xVALUE` — one line per raw command, editable. */
export function formatCommandRow(command: ScriptCommandSpec): string {
  if (command.mnemonic === 'msgbox' && command.text !== undefined) {
    const type = command.operands[0] ?? 0
    return `msgbox "${escapeQuotedText(command.text)}", 0x${type.toString(16)}`
  }
  if (command.mnemonic === 'applymovement' && command.movements !== undefined) {
    const local = command.operands[0] ?? 0
    return `applymovement 0x${local.toString(16)}, [${command.movements.join(' ')}]`
  }
  const trainerBattleTextCount = TRAINER_BATTLE_IDIOM_TEXT_COUNT[command.mnemonic]
  if (trainerBattleTextCount !== undefined && command.texts !== undefined) {
    if (command.texts.length !== trainerBattleTextCount || command.operands.length !== 1) {
      throw new Error(`${command.mnemonic} is missing its operand/text slots.`)
    }
    const [trainerId] = command.operands
    const quoted = command.texts.map((text) => `"${escapeQuotedText(text)}"`)
    return `${command.mnemonic} 0x${trainerId.toString(16)}, ${quoted.join(', ')}`
  }
  // message/braillemessage/messageautoscroll/loadhelp/messageinstant/
  // pokenavcall — msgbox already returned above, so reaching here with
  // `text` set means one of these six single-text-pointer idioms.
  if (command.text !== undefined) {
    return `${command.mnemonic} "${escapeQuotedText(command.text)}"`
  }
  // pokemart/pokemartdecoration/pokemartdecoration2.
  if (command.martItems !== undefined) {
    const items = command.martItems.map((value) => `0x${value.toString(16)}`).join(' ')
    return `${command.mnemonic} [${items}]`
  }
  const labelIndex = LABEL_OPERAND_INDEX[command.mnemonic]
  if (labelIndex !== undefined && command.labelRef !== undefined) {
    if (command.operands.length <= labelIndex) {
      // A spec with a labelRef should always carry a placeholder at its
      // label position (parseLabelRow always writes one) — this only
      // fires for a hand-constructed spec (an example) that skipped it,
      // which would otherwise silently format as an unparseable line.
      throw new Error(`${command.mnemonic} is missing its label operand slot.`)
    }
    const tokens = command.operands.map((value, index) =>
      index === labelIndex ? (command.labelRef as string) : `0x${value.toString(16)}`
    )
    return `${command.mnemonic} ${tokens.join(', ')}`
  }
  const operands = command.operands.map((value) => `0x${value.toString(16)}`).join(', ')
  return operands.length > 0 ? `${command.mnemonic} ${operands}` : command.mnemonic
}

/** `goto`/`call`/`goto_if`/`call_if` — every operand but the label is a number. */
function parseLabelRow(
  mnemonic: string,
  operandText: string,
  resolver: ScriptNameResolver | undefined
): ScriptCommandSpec | null {
  const labelIndex = LABEL_OPERAND_INDEX[mnemonic]
  const tokens = operandText.split(',').map((token) => token.trim())
  if (tokens.length !== labelIndex + 1) return null

  const labelToken = tokens[labelIndex]
  if (!IDENTIFIER.test(labelToken)) return null
  // Canonical labelRef is always the bare name — `@loop` and `loop` refer to
  // the same block, and nothing downstream (script-create.ts, the contracts
  // schema) needs to know an `@` was ever typed.
  const labelName = labelToken.startsWith('@') ? labelToken.slice(1) : labelToken

  const operands: number[] = []
  for (const [index, token] of tokens.entries()) {
    if (index === labelIndex) {
      operands.push(0) // placeholder — resolved server-side once every block is allocated
      continue
    }
    const domain = operandDomainAt(mnemonic, index)
    const value =
      domain === null ? parseOperandValue(token) : parseOperandOrName(token, domain, resolver)
    if (value === null) return null
    operands.push(value)
  }
  return { mnemonic, operands, labelRef: labelName }
}

/** The inverse of `formatCommandRow` — null when the line doesn't parse. */
export function parseCommandRow(
  text: string,
  resolver?: ScriptNameResolver
): ScriptCommandSpec | null {
  const trimmed = stripComment(text.trim())
  if (trimmed.length === 0) return null

  const msgbox = MSGBOX_ROW.exec(trimmed)
  if (msgbox !== null) {
    // Numeric always wins; MSGBOX_YESNO et al. are static and need no
    // resolver — every index has a name, unlike flags/variables.
    const type = parseOperandValue(msgbox[2]) ?? stdScriptIndex(msgbox[2].trim())
    if (type === null) return null
    return { mnemonic: 'msgbox', operands: [type], text: unescapeQuotedText(msgbox[1]) }
  }

  const movement = APPLYMOVEMENT_ROW.exec(trimmed)
  if (movement !== null) {
    const local = parseOperandValue(movement[1])
    if (local === null) return null
    const tokens = movement[2].trim().length === 0 ? [] : movement[2].trim().split(/\s+/u)
    return { mnemonic: 'applymovement', operands: [local], movements: tokens }
  }

  const trainerBattleIdiom = TRAINER_BATTLE_IDIOM_ROW.exec(trimmed)
  if (trainerBattleIdiom !== null) {
    return parseTrainerBattleIdiomRow(trainerBattleIdiom[1], trainerBattleIdiom[2], resolver)
  }

  const textPtr = TEXT_PTR_IDIOM_ROW.exec(trimmed)
  if (textPtr !== null) {
    return { mnemonic: textPtr[1], operands: [], text: unescapeQuotedText(textPtr[2]) }
  }

  const pokemart = POKEMART_ROW.exec(trimmed)
  if (pokemart !== null) {
    const itemText = pokemart[2].trim()
    // Identifiers are space-free by construction, so a space-separated
    // bracket list holds them as naturally as it holds numbers.
    const items =
      itemText.length === 0
        ? []
        : itemText.split(/\s+/u).map((token) => parseOperandOrName(token, 'item', resolver))
    if (items.some((value) => value === null)) return null
    return { mnemonic: pokemart[1], operands: [], martItems: items as number[] }
  }

  const [mnemonic, ...rest] = trimmed.split(/\s+/u)
  const operandText = rest.join(' ').trim()

  if (mnemonic in LABEL_OPERAND_INDEX) return parseLabelRow(mnemonic, operandText, resolver)

  if (operandText.length === 0) return { mnemonic, operands: [] }

  const operands = operandText.split(',').map((token, index) => {
    const domain = operandDomainAt(mnemonic, index)
    return domain === null ? parseOperandValue(token) : parseOperandOrName(token, domain, resolver)
  })
  if (operands.some((value) => value === null)) return null
  return { mnemonic, operands: operands as number[] }
}

/** A whole script as one notepad-style block of text, one command per line. */
export function formatCommandLines(commands: readonly ScriptCommandSpec[]): string {
  return commands.map(formatCommandRow).join('\n')
}

export interface ParsedCommandLines {
  readonly commands: readonly ScriptCommandSpec[] | null
  /** 1-indexed among all lines, blank ones included, so it points at what's on screen. */
  readonly firstBadLine: number | null
}

/**
 * The inverse of `formatCommandLines`. Blank lines are ignored rather than
 * refused — spacing for readability, the same courtesy a real text editor
 * gives you, not a second command.
 */
export function parseCommandLines(text: string, resolver?: ScriptNameResolver): ParsedCommandLines {
  const commands: ScriptCommandSpec[] = []
  for (const [index, line] of text.split('\n').entries()) {
    if (isBlankOrComment(line.trim())) continue
    const parsed = parseCommandRow(line, resolver)
    if (parsed === null) return { commands: null, firstBadLine: index + 1 }
    commands.push({ ...parsed, sourceLine: index + 1 })
  }
  return { commands, firstBadLine: null }
}

/**
 * A whole script as one or more labeled blocks, for Script Creator — the
 * block-recompile editor in `ScriptViewer.tsx` keeps using
 * `parseCommandLines`/`formatCommandLines` unchanged, since reshaping one
 * existing block was never a labels concept, and never allocates a new
 * top-level script the way authoring from nothing does.
 *
 * A line reading `name:` on its own starts a new block named `name`;
 * everything after it, up to the next label or the end of the text, is
 * that block's commands. No label anywhere → one implicit, unlabeled
 * block, byte-for-byte the same shape `parseCommandLines` already
 * produces — every script written before block labels existed still
 * parses exactly as it always did.
 *
 * One more directive, XSE's own: `#dynamic 0x800000` on its own as the
 * very first content line sets where this request's free-space search
 * should start looking, instead of wherever the survey's own order
 * begins — the same convention XSE uses ahead of a run of `#org`
 * sections. Recognized only there, not on any later line, so "from here
 * onward" always means the whole script rather than raising a question
 * about what a mid-script placement would even mean for an idiom's own
 * resource (msgbox text, an applymovement list) allocated earlier in the
 * same request. The line is otherwise treated exactly like a blank one —
 * skipped, not counted as a command or a label — so every other line's
 * reported position is unaffected by whether the directive is present.
 */
export interface ParsedScriptBlocks {
  readonly blocks: readonly ScriptBlockSpec[] | null
  /** 1-indexed among all lines, blank ones included, so it points at what's on screen. */
  readonly firstBadLine: number | null
  /** The `#dynamic` value, if the first content line gave one. `null` searches unbiased. */
  readonly dynamicOffset: number | null
}

export function parseScriptBlocks(text: string, resolver?: ScriptNameResolver): ParsedScriptBlocks {
  const lines = text.split('\n')
  const firstContentLine = lines.findIndex((line) => !isBlankOrComment(line))
  if (firstContentLine === -1) return { blocks: [], firstBadLine: null, dynamicOffset: null }

  const directiveMatch = DYNAMIC_DIRECTIVE.exec(stripComment(lines[firstContentLine].trim()))
  let dynamicOffset: number | null = null
  if (directiveMatch !== null) {
    dynamicOffset = parseOperandValue(directiveMatch[1])
    if (dynamicOffset === null) {
      return { blocks: null, firstBadLine: firstContentLine + 1, dynamicOffset: null }
    }
  }
  const isDirectiveLine = (index: number): boolean =>
    directiveMatch !== null && index === firstContentLine

  const hasAnyLabel = lines.some(
    (line, index) => !isDirectiveLine(index) && matchBlockLabelLine(line.trim()) !== null
  )

  if (!hasAnyLabel) {
    const withoutDirective = lines.map((line, index) => (isDirectiveLine(index) ? '' : line))
    const { commands, firstBadLine } = parseCommandLines(withoutDirective.join('\n'), resolver)
    if (commands === null) return { blocks: null, firstBadLine, dynamicOffset }
    return {
      blocks: commands.length === 0 ? [] : [{ commands: [...commands] }],
      firstBadLine: null,
      dynamicOffset
    }
  }

  const firstBlockLine = lines.findIndex(
    (line, index) => !isDirectiveLine(index) && !isBlankOrComment(line)
  )
  if (firstBlockLine === -1) return { blocks: [], firstBadLine: null, dynamicOffset }
  if (matchBlockLabelLine(lines[firstBlockLine].trim()) === null) {
    return { blocks: null, firstBadLine: firstBlockLine + 1, dynamicOffset }
  }

  const blocks: ScriptBlockSpec[] = []
  let label: string | null = null
  let commands: ScriptCommandSpec[] = []

  const flush = (): void => {
    if (label !== null) blocks.push({ label, commands })
  }

  for (const [index, rawLine] of lines.entries()) {
    if (isDirectiveLine(index)) continue
    const line = rawLine.trim()
    if (isBlankOrComment(line)) continue

    const matchedLabel = matchBlockLabelLine(line)
    if (matchedLabel !== null) {
      flush()
      label = matchedLabel
      commands = []
      continue
    }

    const parsed = parseCommandRow(rawLine, resolver)
    if (parsed === null) return { blocks: null, firstBadLine: index + 1, dynamicOffset }
    commands.push({ ...parsed, sourceLine: index + 1 })
  }
  flush()

  return { blocks, firstBadLine: null, dynamicOffset }
}

export function formatScriptBlocks(blocks: readonly ScriptBlockSpec[]): string {
  if (blocks.length === 1 && blocks[0].label === undefined) {
    return formatCommandLines(blocks[0].commands)
  }
  return blocks
    .map((block) => [`${block.label ?? ''}:`, ...block.commands.map(formatCommandRow)].join('\n'))
    .join('\n\n')
}

/** Index of the first character of the line containing `caret`. */
export function currentLineStart(value: string, caret: number): number {
  if (caret <= 0) return 0
  const lastNewline = value.lastIndexOf('\n', caret - 1)
  return lastNewline === -1 ? 0 : lastNewline + 1
}

/**
 * The mnemonic-in-progress at `caret`, for the typeahead — the text from
 * the current line's start up to `caret`, as long as no whitespace has
 * been typed yet. Once a space appears (now authoring operands, not a
 * mnemonic) this returns `null`. Returns an empty `token` when the caret
 * sits at the very start of the line — the caller decides whether an
 * empty prefix should show anything (`filterCommandSuggestions` already
 * treats one as "nothing typed yet").
 */
export function leadingMnemonicToken(
  value: string,
  caret: number
): { readonly token: string; readonly start: number } | null {
  const start = currentLineStart(value, caret)
  const clampedCaret = Math.max(start, Math.min(caret, value.length))
  const beforeCaret = value.slice(start, clampedCaret)
  if (/\s/u.test(beforeCaret)) return null
  return { token: beforeCaret, start }
}

export interface OperandContext {
  readonly mnemonic: string
  /** 0-indexed position of the operand the caret currently sits within. */
  readonly operandIndex: number
}

/**
 * The complement of `leadingMnemonicToken`: once the line's leading token
 * is followed by whitespace (mnemonic finished, now authoring operands),
 * this is the mnemonic and which operand the caret is on, counting commas
 * outside a quoted span or a bracketed span so a comma inside `msgbox`'s
 * quoted text, or (defensively — `applymovement`'s own tokens are
 * space-separated, so this never actually fires today) inside an
 * `applymovement` movement list, doesn't split it. Returns `null` exactly
 * when `leadingMnemonicToken` would return non-null (no whitespace typed
 * on the line yet).
 */
export function currentOperandContext(value: string, caret: number): OperandContext | null {
  const start = currentLineStart(value, caret)
  const clampedCaret = Math.max(start, Math.min(caret, value.length))
  const line = value.slice(start, clampedCaret)
  const whitespace = /\s/u.exec(line)
  if (whitespace === null) return null

  const mnemonic = line.slice(0, whitespace.index)
  const rest = line.slice(whitespace.index + 1)

  let operandIndex = 0
  let inQuotes = false
  let inBrackets = false
  for (let i = 0; i < rest.length; i += 1) {
    const char = rest[i]
    if (inQuotes) {
      if (char === '\\') {
        i += 1
        continue
      }
      if (char === '"') inQuotes = false
      continue
    }
    if (inBrackets) {
      if (char === ']') inBrackets = false
      continue
    }
    if (char === '"') {
      inQuotes = true
      continue
    }
    if (char === '[') {
      inBrackets = true
      continue
    }
    // A live `'` starts a comment — stop counting. Without this, a caret
    // sitting inside a comment that happens to contain a stray comma would
    // report the wrong operand index; the comment is never real content.
    if (char === "'") break
    if (char === ',') operandIndex += 1
  }

  return { mnemonic, operandIndex }
}

export interface MsgboxTextSpan {
  /** Index in `value` of the first character inside the quotes. */
  readonly start: number
  /** Index in `value` at the closing quote (or the line's end, if unterminated). */
  readonly end: number
}

/**
 * If the caret sits inside the `operandIndex`-th operand's quoted text on
 * the current line (including right at either edge), that quoted span's
 * raw bounds — for Script Creator's line-break/placeholder toolbar, which
 * only makes sense to offer while actually inside the quotes: an escape
 * token inserted outside them would sit outside the string literal instead
 * of becoming part of the message.
 *
 * Walks the line the same way `currentOperandContext` counts operands (top
 * -level commas, skipping over a quoted span's or bracket list's own
 * commas) rather than anchoring on any one mnemonic's shape — `msgbox`'s
 * text is always operand 0, but a `trainerbattle_*` idiom's dialogue
 * strings can sit at operand 2, 3, or 4 depending on which one and which
 * argument.
 */
export function currentQuotedTextSpan(
  value: string,
  caret: number,
  operandIndex: number
): MsgboxTextSpan | null {
  const lineStart = currentLineStart(value, caret)
  const nextNewline = value.indexOf('\n', lineStart)
  const lineEnd = nextNewline === -1 ? value.length : nextNewline
  const line = value.slice(lineStart, lineEnd)

  const whitespace = /\s/u.exec(line)
  if (whitespace === null) return null
  const rest = line.slice(whitespace.index + 1)
  const restOffset = lineStart + whitespace.index + 1

  let currentIndex = 0
  let i = 0
  while (i < rest.length) {
    const char = rest[i]
    if (char === ',') {
      currentIndex += 1
      i += 1
      continue
    }
    if (char === '[') {
      let scan = i + 1
      while (scan < rest.length && rest[scan] !== ']') scan += 1
      i = scan + 1
      continue
    }
    // A live `'` starts a comment — nothing real ever follows it on the
    // same line, so there's no quoted span left to find.
    if (char === "'") return null
    if (char === '"') {
      let scan = i + 1
      while (scan < rest.length) {
        if (rest[scan] === '\\') {
          scan += 2
          continue
        }
        if (rest[scan] === '"') break
        scan += 1
      }
      if (currentIndex === operandIndex) {
        const start = restOffset + i + 1
        const end = restOffset + scan
        const absoluteCaret = Math.max(lineStart, Math.min(caret, value.length))
        return absoluteCaret >= start && absoluteCaret <= end ? { start, end } : null
      }
      i = scan + 1
      continue
    }
    i += 1
  }
  return null
}

/** `msgbox`'s own text is always operand 0 — the common case, kept as a thin wrapper. */
export function currentMsgboxTextSpan(value: string, caret: number): MsgboxTextSpan | null {
  return currentQuotedTextSpan(value, caret, 0)
}

export interface MovementActionSpan {
  /** Index in `value` of the first character of the token the caret is in or immediately after. */
  readonly start: number
  /** Index in `value` of the character right after the token. */
  readonly end: number
  /** The partial token typed so far, for filtering candidates. */
  readonly partial: string
}

/**
 * If the current line is an `applymovement ..., [...]` row and the caret
 * sits inside the bracket span, which whitespace-delimited sub-token the
 * caret is on — for the movement-action typeahead, which needs both what's
 * been typed so far (to filter candidates) and exactly what text span to
 * replace on accept. Unlike `currentMsgboxTextSpan`, which only ever needs
 * one whole span since msgbox's text has no sub-structure, a movement list
 * has multiple tokens and the caret is always on exactly one of them.
 */
export function currentMovementActionSpan(value: string, caret: number): MovementActionSpan | null {
  const lineStart = currentLineStart(value, caret)
  const nextNewline = value.indexOf('\n', lineStart)
  const lineEnd = nextNewline === -1 ? value.length : nextNewline
  const line = value.slice(lineStart, lineEnd)

  const opening = /^applymovement\s+(?:0x[0-9a-fA-F]+|\d+)\s*,\s*\[/u.exec(line)
  if (opening === null) return null

  const bracketStart = lineStart + opening[0].length
  const closeIndex = line.indexOf(']', opening[0].length)
  const bracketEnd = closeIndex === -1 ? lineEnd : lineStart + closeIndex

  const absoluteCaret = Math.max(lineStart, Math.min(caret, value.length))
  if (absoluteCaret < bracketStart || absoluteCaret > bracketEnd) return null

  let start = absoluteCaret
  while (start > bracketStart && !/\s/u.test(value[start - 1])) start -= 1
  let end = absoluteCaret
  while (end < bracketEnd && !/\s/u.test(value[end])) end += 1

  return { start, end, partial: value.slice(start, absoluteCaret) }
}
