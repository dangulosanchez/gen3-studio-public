import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EditorEntityResult, EntityPageResult } from '@gen3/contracts'
import { readKeyedBlocks, readFieldsIn, splitTopLevel, type SourceSpan } from './c-reader'
import { loadSymbolRegistry, resolve, type SymbolRegistry } from './symbols'
import { parseStringMacroField, renderStringMacroField, continuationIndentOf } from './data-table-write'

/** A trade field's value: every catalog field here is a plain scalar. */
export type TradeFieldValue = string | number | boolean | null

interface TradeEntityQuery {
  readonly search: string
  readonly offset: number
  readonly limit: number
}

/**
 * A project's in-game trades, from `src/data/trade.h`.
 *
 * `struct InGameTrade` (declared inline in `src/trade.c`, not a header — there
 * is no `struct` for `project-table-reader.ts`'s `readTable` to key off) does
 * not fit that reader's one-scalar-field-per-statement model: two of its
 * fields, `.ivs` and `.conditions`, are six- and five-element array literals,
 * and this reader has to reach *into* them for `hpIv`, `cool` and their
 * siblings. Everything else about the shape — `[KEY] = { .field = value, ... }`
 * — is the same designated-array-of-structs style `readKeyedBlocks` already
 * reads for species, so this module reuses that primitive directly rather
 * than reimplementing it, and stays its own file for the reason `songs.ts` is
 * its own file: the record shape does not match `DataRecord`.
 *
 * **Write scope is narrow on purpose.** Only `.nickname`, `.species` and
 * `.heldItem` — and `.requestedSpecies`, which is a trade's other species
 * slot — are ever written. Every other field (OT identity, IVs, contest
 * stats, personality, mail, sheen) is read and shown, never edited: nothing
 * about this reader can tell whether a hack's trade script depends on the
 * exact personality or OT id it ships with, and the ROM editor does not
 * offer to change them either.
 */

export const TRADE_FILE = 'src/data/trade.h'
const KEY_PREFIX = 'INGAME_TRADE_'
const IDENTIFIER = /^[A-Za-z_]\w*$/

export class TradeReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TradeReadError'
  }
}

export class TradeWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TradeWriteError'
  }
}

export interface TradeWritePlan {
  /** Absolute, as the session's generic file writer expects. */
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly unchanged: boolean
  readonly wasCanonical: boolean
}

interface TradeRecord {
  readonly key: string
  readonly index: number
  readonly fields: ReadonlyMap<string, SourceSpan>
}

/**
 * `.ivs = {hp, atk, def, speed, spAtk, spDef}` — `NUM_STATS` order, per
 * `struct InGameTrade` in `src/trade.c` and `enum Stats` in
 * `include/constants/pokemon.h`.
 */
const IV_KEYS = ['hpIv', 'attackIv', 'defenseIv', 'speedIv', 'specialAttackIv', 'specialDefenseIv']

/**
 * `.conditions = {cool, beauty, cute, smart, tough}` — `CONTEST_CATEGORIES_COUNT`
 * order, per `enum ContestCategories` in `include/constants/global.h`.
 */
const CONDITION_KEYS = ['cool', 'beauty', 'cute', 'smart', 'tough']

function tradePath(rootPath: string): string {
  return join(rootPath, TRADE_FILE)
}

function readSource(rootPath: string): string {
  try {
    return readFileSync(tradePath(rootPath), 'utf8')
  } catch {
    throw new TradeReadError(`${TRADE_FILE} is not readable`)
  }
}

function readRecords(source: string): readonly TradeRecord[] {
  return readKeyedBlocks(source, KEY_PREFIX).map((block, index) => ({
    key: block.key,
    index,
    fields: readFieldsIn(block.body)
  }))
}

/** `enum InGameTradeID` in `include/constants/trade.h` — a plain, unguarded enum. */
function tradeSymbols(rootPath: string): SymbolRegistry {
  return loadSymbolRegistry(rootPath, { headers: ['trade.h'] })
}

function speciesSymbols(rootPath: string): SymbolRegistry {
  return loadSymbolRegistry(rootPath, { headers: ['species.h'] })
}

function itemSymbols(rootPath: string): SymbolRegistry {
  return loadSymbolRegistry(rootPath, { headers: ['items.h'] })
}

/**
 * `enum Gender { MALE, FEMALE, GENDER_COUNT }` in `include/constants/global.h`.
 *
 * Read from the project rather than assumed, the same way every other symbol
 * here is — a hack that renumbered this enum (nobody has reason to, but this
 * reader does not get to assume) is read correctly rather than silently wrong.
 */
function genderSymbols(rootPath: string): SymbolRegistry {
  return loadSymbolRegistry(rootPath, { headers: ['global.h'] })
}

function fieldText(record: TradeRecord, name: string): string | null {
  const span = record.fields.get(name)
  return span === undefined ? null : span.text
}

function unwrapString(text: string | null): string | null {
  if (text === null) return null
  const literals = [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1])
  if (literals.length === 0) return null
  return literals.join('').replace(/\\(.)/g, '$1')
}

function numericLiteral(text: string | null): number | null {
  if (text === null) return null
  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10)
  if (/^0[xX][0-9a-fA-F]+$/.test(text)) return Number.parseInt(text.slice(2), 16)
  return null
}

/**
 * `.mailNum` is a `u8` that stores `-1` as `0xFF` — `#define MAIL_NONE 0xFF`
 * in `include/constants/items.h` is the unsigned spelling of the same byte.
 * The catalog's box is signed (`-1` to `0x7f`), so the sentinel is translated
 * rather than shown as 255, which would read as a real mail slot.
 */
function mailNumberValue(text: string | null): number | null {
  if (text === 'MAIL_NONE') return -1
  const plain = numericLiteral(text)
  return plain === null ? null : plain
}

function genderValue(registry: SymbolRegistry, text: string | null): number | null {
  if (text === null) return null
  return resolve(registry, text)
}

/** Splits `{5, 4, 5, 4, 4, 4}` into its comma-separated element texts. */
function arrayElements(text: string | null): readonly string[] | null {
  if (text === null) return null
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  return splitTopLevel(trimmed.slice(1, -1)).map((span) => span.text.trim())
}

function revisionOf(record: TradeRecord): string {
  const hash = createHash('sha1').update(record.key)
  for (const [name, span] of record.fields) hash.update(' ').update(name).update('=').update(span.text)
  return hash.digest('hex').slice(0, 16)
}

function entityId(key: string): string {
  return `trades:${key}`
}

function keyFromEntityId(entityId: string): string {
  if (!entityId.startsWith('trades:')) {
    throw new TradeWriteError(`Entity ${entityId} does not belong to the trades editor`)
  }
  return entityId.slice('trades:'.length)
}

function labelOf(record: TradeRecord): string {
  return unwrapString(fieldText(record, 'nickname')) ?? record.key
}

export function projectTradeCount(rootPath: string): number {
  return readRecords(readSource(rootPath)).length
}

export function listProjectTrades(rootPath: string, query: TradeEntityQuery): EntityPageResult {
  const source = readSource(rootPath)
  const records = readRecords(source)
  const symbols = tradeSymbols(rootPath)
  const search = query.search.trim().toLocaleLowerCase()

  const matches: EntityPageResult['items'][number][] = []
  for (const record of records) {
    const label = labelOf(record)
    const haystack = `${label} ${record.key}`.toLocaleLowerCase()
    if (search && !haystack.includes(search)) continue
    const numericId = resolve(symbols, record.key)
    matches.push({
      id: entityId(record.key),
      label,
      description: `#${record.index}`,
      ...(numericId === null ? {} : { numericId })
    })
  }

  return { items: matches.slice(query.offset, query.offset + query.limit), total: matches.length }
}

export function readProjectTradeEntity(rootPath: string, id: string): EditorEntityResult {
  const key = keyFromEntityId(id)
  const source = readSource(rootPath)
  const records = readRecords(source)
  const record = records.find((candidate) => candidate.key === key)
  if (!record) throw new TradeReadError(`This project declares no ${key}`)

  const species = speciesSymbols(rootPath)
  const items = itemSymbols(rootPath)
  const gender = genderSymbols(rootPath)

  const values: Record<string, TradeFieldValue> = {}

  const requestedSpecies = resolve(species, fieldText(record, 'requestedSpecies') ?? '')
  if (requestedSpecies !== null) values.requestedSpecies = requestedSpecies
  const offeredSpecies = resolve(species, fieldText(record, 'species') ?? '')
  if (offeredSpecies !== null) values.offeredSpecies = offeredSpecies
  const nickname = unwrapString(fieldText(record, 'nickname'))
  if (nickname !== null) values.nickname = nickname
  const heldItem = resolve(items, fieldText(record, 'heldItem') ?? '')
  if (heldItem !== null) values.heldItem = heldItem

  const otName = unwrapString(fieldText(record, 'otName'))
  if (otName !== null) values.otName = otName
  const otId = numericLiteral(fieldText(record, 'otId'))
  if (otId !== null) values.otId = otId
  const otGender = genderValue(gender, fieldText(record, 'otGender'))
  if (otGender !== null) values.otGender = otGender
  const abilitySlot = numericLiteral(fieldText(record, 'abilityNum'))
  if (abilitySlot !== null) values.abilitySlot = abilitySlot
  const personality = numericLiteral(fieldText(record, 'personality'))
  if (personality !== null) values.personality = personality
  const mailNumber = mailNumberValue(fieldText(record, 'mailNum'))
  if (mailNumber !== null) values.mailNumber = mailNumber
  const sheen = numericLiteral(fieldText(record, 'sheen'))
  if (sheen !== null) values.sheen = sheen

  const ivs = arrayElements(fieldText(record, 'ivs'))
  if (ivs) {
    IV_KEYS.forEach((fieldKey, index) => {
      const value = numericLiteral(ivs[index] ?? null)
      if (value !== null) values[fieldKey] = value
    })
  }

  const conditions = arrayElements(fieldText(record, 'conditions'))
  if (conditions) {
    CONDITION_KEYS.forEach((fieldKey, index) => {
      const value = numericLiteral(conditions[index] ?? null)
      if (value !== null) values[fieldKey] = value
    })
  }

  return { id: entityId(record.key), revision: revisionOf(record), values }
}

/** Value-only span of one field within a record, the way a writer needs it. */
function fieldSite(
  record: TradeRecord,
  source: string,
  field: string
): { readonly start: number; readonly end: number; readonly text: string } {
  const span = record.fields.get(field)
  if (!span) throw new TradeWriteError(`${record.key} does not declare .${field}`)

  const raw = source.slice(span.start, span.end)
  const end = span.start + raw.trimEnd().length
  const start = end - span.text.length
  if (source.slice(start, end) !== span.text) {
    throw new TradeWriteError(
      `The value of .${field} on ${record.key} could not be located exactly in ${TRADE_FILE}; ` +
        `refusing to write a span this tool is not certain of.`
    )
  }
  if (span.text.includes('//') || span.text.includes('/*')) {
    throw new TradeWriteError(
      `The value of .${field} on ${record.key} has a comment inside it, and replacing the span ` +
        `would take the comment with it. Edit this one by hand.`
    )
  }
  return { start, end, text: span.text }
}

interface FieldEdit {
  readonly start: number
  readonly end: number
  readonly text: string
}

function planSymbolField(
  record: TradeRecord,
  source: string,
  sourceField: string,
  registry: SymbolRegistry,
  editorKey: string,
  change: { readonly before: TradeFieldValue; readonly after: TradeFieldValue }
): FieldEdit {
  const site = fieldSite(record, source, sourceField)
  if (!IDENTIFIER.test(site.text)) {
    throw new TradeWriteError(
      `${record.key}.${sourceField} is written as ${site.text}, not a plain name; this tool will ` +
        `not replace it with a guess.`
    )
  }
  const current = resolve(registry, site.text)
  if (current === null || typeof change.before !== 'number' || current !== change.before) {
    throw new TradeWriteError(`${editorKey} changed after it was opened. Reload the entry and try again.`)
  }
  if (typeof change.after !== 'number') {
    throw new TradeWriteError(`${editorKey} takes a number, not ${typeof change.after}`)
  }
  const name = registry.names.get(change.after)
  if (name === undefined) {
    throw new TradeWriteError(
      `This project's constants do not name the value ${change.after}, so ${editorKey} cannot be ` +
        `set to it without guessing a symbol.`
    )
  }
  return { start: site.start, end: site.end, text: name }
}

function planNicknameField(
  record: TradeRecord,
  source: string,
  change: { readonly before: TradeFieldValue; readonly after: TradeFieldValue }
): FieldEdit {
  const site = fieldSite(record, source, 'nickname')
  const macro = parseStringMacroField(site.text)
  if (!macro) {
    throw new TradeWriteError(`${record.key}.nickname no longer reads as a plain string macro; reload the entry.`)
  }
  const current = unwrapString(site.text)
  if (current === null || typeof change.before !== 'string' || current !== change.before) {
    throw new TradeWriteError('nickname changed after it was opened. Reload the entry and try again.')
  }
  if (typeof change.after !== 'string') {
    throw new TradeWriteError(`nickname takes text, not ${typeof change.after}`)
  }
  const value = change.after.replace(/\s+/g, ' ').trim()
  const indent = continuationIndentOf(site.text, '            ')
  return { start: site.start, end: site.end, text: renderStringMacroField(macro.call, value, indent) }
}

const WRITABLE_FIELDS: ReadonlySet<string> = new Set([
  'nickname',
  'offeredSpecies',
  'requestedSpecies',
  'heldItem'
])

export function tradeWritableFields(): readonly string[] {
  return [...WRITABLE_FIELDS]
}

export function planProjectTradeUpdate(
  rootPath: string,
  update: {
    readonly entityId: string
    readonly baseRevision: string
    readonly changes: Readonly<Record<string, { readonly before: TradeFieldValue; readonly after: TradeFieldValue }>>
  }
): TradeWritePlan {
  const key = keyFromEntityId(update.entityId)
  const path = tradePath(rootPath)
  const source = readSource(rootPath)
  const records = readRecords(source)
  const record = records.find((candidate) => candidate.key === key)
  if (!record) throw new TradeWriteError(`This project declares no ${key}`)

  if (revisionOf(record) !== update.baseRevision) {
    throw new TradeWriteError(`${key} changed after it was loaded; reload it before editing`)
  }

  const changes = Object.entries(update.changes)
  if (changes.length === 0) throw new TradeWriteError('This update contains no changes')

  const species = speciesSymbols(rootPath)
  const items = itemSymbols(rootPath)

  const edits: FieldEdit[] = []
  const reasons: string[] = []
  for (const [editorKey, change] of changes) {
    if (change.before === change.after) throw new TradeWriteError(`${editorKey} has not changed`)
    if (editorKey === 'nickname') {
      edits.push(planNicknameField(record, source, change))
      reasons.push(`nickname to ${String(change.after)}`)
    } else if (editorKey === 'offeredSpecies') {
      edits.push(planSymbolField(record, source, 'species', species, editorKey, change))
      reasons.push(`offered species to #${String(change.after)}`)
    } else if (editorKey === 'requestedSpecies') {
      edits.push(planSymbolField(record, source, 'requestedSpecies', species, editorKey, change))
      reasons.push(`requested species to #${String(change.after)}`)
    } else if (editorKey === 'heldItem') {
      edits.push(planSymbolField(record, source, 'heldItem', items, editorKey, change))
      reasons.push(`held item to #${String(change.after)}`)
    } else {
      throw new TradeWriteError(`${editorKey} is not a field this project reader writes for trades`)
    }
  }

  // Applied from the end of the file backwards, so an earlier edit's offsets
  // stay valid while a later one is spliced in.
  edits.sort((a, b) => b.start - a.start)
  let after = source
  for (const edit of edits) after = after.slice(0, edit.start) + edit.text + after.slice(edit.end)

  return {
    path,
    before: source,
    after,
    reason: `Set ${key} ${reasons.join(', ')}`,
    unchanged: after === source,
    wasCanonical: true
  }
}
