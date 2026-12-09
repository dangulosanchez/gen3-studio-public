import { readFileSync, writeFileSync } from 'node:fs'
import {
  findTrainer,
  parsePartySource,
  type PartyDocument,
  type PartyLine,
  type PartyPokemon,
  type PartyTrainer
} from './party-reader'

/**
 * Writing a project's trainers back to their `.party` files.
 *
 * **`src/data/trainers.h` is generated from these files**, so it is not written
 * here and must not be written anywhere. The `.party` file is the source; the
 * header is what `tools/trainerproc` makes of it, and an edit landed there is
 * gone on the next `make`.
 *
 * The plan/apply/invert shape is `map-write.ts`'s, for the same reasons: the
 * plan holds the bytes it replaces, so undo is exact without git, and apply
 * refuses if the file moved since the plan was made. What is different is the
 * unit of change.
 *
 * **A map is re-emitted whole; a `.party` file is edited line by line.** JSON
 * has a canonical form the tool can reproduce byte for byte, so regenerating a
 * `map.json` costs nothing. This format has no canonical form — it is
 * hand-written text whose blank lines, key order, stat order and comments are
 * an author's, and two spellings of every value (`Choice Specs` and
 * `ITEM_CHOICE_SPECS`) are equally correct. Re-serialising a trainer to change
 * its level would rewrite all of that, and the diff would stop being a review
 * of what the tool did. So every edit here compiles to a small set of line
 * operations against the lines the reader already numbered, and a line nobody
 * asked about is never retyped.
 *
 * `wasCanonical` carries the same message `map-write.ts` uses it for, scoped to
 * the trainers an edit touches: this record is not in the shape we would have
 * written. It is never acted on silently — `planPartyCanonicalize` is the
 * separate, formatting-only write, so a reflow can be its own commit instead of
 * a rider on an unrelated change.
 *
 * **What is not validated, deliberately.** A trainer with no Pokémon is the
 * zero entry every table opens with. All-zero IVs are the retail data on 1,545
 * of this project's 3,451 Pokémon. A Pokémon listing no moves is asking the
 * engine for its level-up set. A party of ten is a pool trainer, and party
 * pools are why `Party Size` exists. None of those are defects and none are
 * refused here. The one thing that is refused is an edit whose result the
 * reader can no longer parse, which is a statement about the bytes rather than
 * about the data.
 */

export class PartyWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PartyWriteError'
  }
}

/* -------------------------------------------------------------------------- */
/* Line operations                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A change to one run of lines, addressed the way the reader numbers them.
 *
 * `remove: 0` is a pure insertion, an empty `insert` a pure deletion, and one
 * of each is a replacement. Everything an edit wants to do to a `.party` file
 * is expressible as a handful of these, which is what keeps untouched lines
 * genuinely untouched rather than re-emitted identically by luck.
 */
export interface PartyLineOp {
  /** One-based, matching `PartyLine.number`. */
  readonly at: number
  readonly remove: number
  readonly insert: readonly string[]
}

/** Scratch space an edit shares with the plan that runs it. */
export interface PartyEditContext {
  readonly document: PartyDocument
  /** Things worth telling the user that are not reasons to refuse. */
  readonly notes: string[]
}

export interface PartyEdit {
  /** Which trainer this touches, so the plan can report on its formatting. */
  readonly trainerId: string
  /** What changed, for the change list and the commit message. */
  readonly reason: string
  readonly plan: (context: PartyEditContext) => readonly PartyLineOp[]
}

export interface PartyWritePlan {
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  /** True when the edit made no difference, so nothing needs writing. */
  readonly unchanged: boolean
  /**
   * False when a trainer this edit touches was not in the shape we would write.
   *
   * The edit is still surgical either way — nothing outside the changed lines
   * moves — so unlike the map writer this is not a warning about diff noise
   * from *this* write. It is the answer to "does this record already look like
   * one the tool wrote", which is what a caller needs before offering to tidy
   * it. `planPartyCanonicalize` is that tidy, separately.
   */
  readonly wasCanonical: boolean
  /** Observations that do not stop the write. */
  readonly notes: readonly string[]
}

/**
 * Applies operations to a line array.
 *
 * Ascending with a running offset, so two operations at the same line have a
 * defined order: an insertion lands before a replacement at that line, which is
 * what a new field ranking ahead of an existing one means.
 */
function applyLineOps(lines: readonly string[], ops: readonly PartyLineOp[]): string[] {
  const sorted = [...ops].sort((a, b) => a.at - b.at || a.remove - b.remove)

  let previousEnd = 0
  for (const op of sorted) {
    if (op.at < 1 || op.at + op.remove - 1 > lines.length) {
      throw new PartyWriteError(`An edit addressed line ${op.at}, which this file does not have`)
    }
    if (op.at < previousEnd) {
      throw new PartyWriteError(`Two changes overlap at line ${op.at}`)
    }
    previousEnd = op.at + op.remove
  }

  const out = [...lines]
  let delta = 0
  for (const op of sorted) {
    out.splice(op.at - 1 + delta, op.remove, ...op.insert)
    delta += op.insert.length - op.remove
  }
  return out
}

/* -------------------------------------------------------------------------- */
/* Rendering one line                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Where a key goes when a record does not already have it.
 *
 * Measured over the whole checkout rather than taken from the format's own
 * documentation, which lists the fields in a different order from the one every
 * file uses. 1,260 of this project's trainers write exactly
 * `Name, Class, Pic, Gender, Music, Double Battle, AI`, and every other order
 * seen except one hand-edited debug trainer is a subsequence of the list below.
 */
const TRAINER_KEY_ORDER: readonly string[] = [
  'Name',
  'Class',
  'Pic',
  'Gender',
  'Music',
  'Items',
  'Battle Type',
  'Double Battle',
  'AI',
  'Mugshot',
  'Starting Status',
  'Difficulty',
  'Party Size',
  'Multi Party',
  'Pool Rules',
  'Pool Pick Functions',
  'Pool Prune',
  'Copy Pool',
  'Macro'
]

/**
 * The same, for a Pokémon, and taken from the richest real example in the
 * project — the `Bubbles (Wobbuffet)` fixture, which is the only Pokémon
 * anywhere that writes nine attributes at once.
 *
 * `Nature` first is not a guess: all fourteen nature lines in this checkout are
 * written above `Level`, in the bare `Brave Nature` form.
 */
const POKEMON_KEY_ORDER: readonly string[] = [
  'Nature',
  'Level',
  'Ability',
  'IVs',
  'EVs',
  'Happiness',
  'Shiny',
  'Ball',
  'Dynamax Level',
  'Gigantamax',
  'Tera Type',
  'Tags'
]

/** `Brave Nature`, which `trainerproc` accepts as a synonym for `Nature: Brave`. */
const BARE_NATURE = /^[A-Za-z0-9_']+[ \t]+Nature[ \t]*$/
const PLAIN_IDENTIFIER = /^[A-Za-z0-9_']+$/

function indentOf(line: PartyLine): string {
  return /^[ \t]*/.exec(line.text)?.[0] ?? ''
}

/**
 * `Key: value`, and `Key:` when the value is empty.
 *
 * The empty form is not a degenerate case to normalise away: `TRAINER_NONE` and
 * `PARTNER_NONE` declare `Name:` with nothing after it, and writing
 * `Name: ` with a trailing space would put whitespace-only noise in the diff of
 * the two most-read entries in the file.
 */
function fieldText(indent: string, key: string, value: string): string {
  return value === '' ? `${indent}${key}:` : `${indent}${key}: ${value}`
}

/**
 * A nature line in whichever of its two spellings applies.
 *
 * `bare` keeps the form the file already used, so nudging a partner's nature
 * does not also rewrite `Brave Nature` as `Nature: Brave` in a diff that was
 * supposed to be one word. A value that is not a single identifier — anything
 * this function was not expecting — falls back to the keyed form, which cannot
 * be misread.
 */
function natureText(indent: string, value: string, bare: boolean): string {
  return bare && PLAIN_IDENTIFIER.test(value)
    ? `${indent}${value} Nature`
    : fieldText(indent, 'Nature', value)
}

function moveText(indent: string, move: string): string {
  return `${indent}- ${move}`
}

/**
 * `Alfred (Abra) (M) @ Eviolite`, rebuilt from its four parts.
 *
 * The inverse of `parsePokemonHeader`, and it inherits that function's one
 * genuine ambiguity: a parenthesised run is a gender when it is exactly one
 * character long and a species otherwise. A nickname over a one-character
 * species would therefore come back as a gender, so it is refused rather than
 * written — no species is one character, so nothing real is being turned away.
 */
export interface PokemonHeaderParts {
  readonly nickname: string | null
  readonly species: string
  readonly gender: string | null
  readonly heldItem: string | null
}

export function renderPokemonHeader(header: PokemonHeaderParts): string {
  if (header.species === '') {
    throw new PartyWriteError('A Pokémon needs a species; the header line has nothing else in it')
  }
  if (header.nickname !== null && header.species.length === 1) {
    throw new PartyWriteError(
      `"${header.nickname} (${header.species})" would read back as a gender marker, not a nickname`
    )
  }

  let text = header.nickname === null ? header.species : `${header.nickname} (${header.species})`
  if (header.gender !== null) text += ` (${header.gender})`
  if (header.heldItem !== null) text += ` @ ${header.heldItem}`
  return text
}

/* -------------------------------------------------------------------------- */
/* Stat spreads                                                               */
/* -------------------------------------------------------------------------- */

export type StatKey = 'hp' | 'attack' | 'defense' | 'spAttack' | 'spDefense' | 'speed'

/** A stat named here is set; `null` drops it; one left out is not touched. */
export type StatChange = Partial<Record<StatKey, number | null>>

const STAT_LABELS: readonly (readonly [StatKey, string])[] = [
  ['hp', 'HP'],
  ['attack', 'Atk'],
  ['defense', 'Def'],
  ['spAttack', 'SpA'],
  ['spDefense', 'SpD'],
  ['speed', 'Spe']
]

const STAT_PART = /^([ \t]*)(-?\d+)([ \t]+)([A-Za-z]+)([ \t]*)$/

/**
 * A stat line with some stats changed and the rest left exactly as written.
 *
 * **Order is the author's.** `EVs: 252 Atk / 252 Def / 6 SpA` is how the
 * partners file spells it, not HP-first, and the spacing around each `/` varies
 * between hand-edited entries. So this walks the existing text, substitutes the
 * numbers it was asked for in place, and leaves every other character alone —
 * including a run it does not recognise as a stat at all, which is kept rather
 * than dropped.
 *
 * A stat the line does not mention is appended, because an absent stat is not
 * zero: it is `trainerproc`'s default, 31 for an IV, and rewriting the whole
 * spread to add one would change five values nobody asked about.
 *
 * Returns null when nothing is left, which the caller turns into removing the
 * line rather than writing an empty `IVs:`.
 */
export function mergeStats(current: string | null, change: StatChange): string | null {
  const wanted = new Map<string, number | null>()
  for (const [key, label] of STAT_LABELS) {
    const value = change[key]
    if (value !== undefined) wanted.set(label, value)
  }

  const parts: string[] = []
  const seen = new Set<string>()

  if (current !== null && current !== '') {
    for (const part of current.split('/')) {
      const match = STAT_PART.exec(part)
      if (!match) {
        parts.push(part)
        continue
      }
      const label = match[4]
      if (!wanted.has(label)) {
        parts.push(part)
        continue
      }
      seen.add(label)
      const next = wanted.get(label)
      if (next === null || next === undefined) continue
      parts.push(`${match[1]}${next}${match[3]}${label}${match[5]}`)
    }
  }

  for (const [, label] of STAT_LABELS) {
    if (seen.has(label)) continue
    const value = wanted.get(label)
    if (value === null || value === undefined) continue
    if (parts.length === 0) {
      parts.push(`${value} ${label}`)
      continue
    }
    if (!/[ \t]$/.test(parts[parts.length - 1])) parts[parts.length - 1] += ' '
    parts.push(` ${value} ${label}`)
  }

  const text = parts.join('/').replace(/[ \t]+$/, '')
  return text.trim() === '' ? null : text
}

/* -------------------------------------------------------------------------- */
/* Changes, in the vocabulary the reader hands back                           */
/* -------------------------------------------------------------------------- */

/**
 * What to change about one Pokémon.
 *
 * Every field is optional and means three things by three values: absent leaves
 * it alone, `null` removes the line, and a value writes it. Strings are written
 * **verbatim** — no symbol lookup, no spelling correction — because the format
 * accepts `Choice Specs` and `ITEM_CHOICE_SPECS` equally and only the caller
 * knows which vocabulary the file it is editing speaks.
 */
export interface PokemonChange {
  readonly species?: string
  readonly nickname?: string | null
  readonly gender?: string | null
  readonly heldItem?: string | null
  readonly level?: number | null
  readonly ability?: string | null
  readonly nature?: string | null
  readonly ball?: string | null
  readonly happiness?: number | null
  readonly shiny?: boolean | null
  readonly gigantamax?: boolean | null
  readonly dynamaxLevel?: number | null
  readonly teraType?: string | null
  readonly tags?: readonly string[] | null
  readonly ivs?: StatChange | null
  readonly evs?: StatChange | null
  /**
   * The move list, replaced whole.
   *
   * An empty array clears it, which is not the same as leaving it alone: a
   * Pokémon with no move lines asks the engine for the last four moves it
   * learns by level-up, and that is a real thing to want.
   */
  readonly moves?: readonly string[]
  /** Anything else the format grows, by the key it uses. `null` removes it. */
  readonly fields?: Readonly<Record<string, string | null>>
}

/** A Pokémon to add. Only the species is required, as in the format itself. */
export interface NewPokemon extends PokemonChange {
  readonly species: string
}

/** What to change about the trainer itself. Same three-valued convention. */
export interface TrainerChange {
  readonly name?: string | null
  readonly trainerClass?: string | null
  readonly pic?: string | null
  readonly gender?: string | null
  readonly music?: string | null
  readonly items?: readonly string[] | null
  readonly aiFlags?: readonly string[] | null
  readonly doubleBattle?: boolean | null
  readonly battleType?: string | null
  readonly mugshot?: string | null
  readonly startingStatus?: string | null
  readonly difficulty?: string | null
  readonly partySize?: number | null
  readonly multiParty?: string | null
  readonly poolRules?: string | null
  readonly poolPickFunctions?: string | null
  readonly poolPrune?: string | null
  readonly copyPool?: string | null
  readonly macro?: string | null
  readonly fields?: Readonly<Record<string, string | null>>
}

type KeyedValue = readonly [key: string, value: string | null]

/** `A / B / C`, which is how the format spells every list it has. */
function renderList(values: readonly string[]): string {
  return values.join(' / ')
}

function yesNo(value: boolean): string {
  return value ? 'Yes' : 'No'
}

/**
 * Orders a change's keys the way the file writes them.
 *
 * Not cosmetic: two new keys can land at the same insertion point, and they are
 * emitted in this order when they do.
 */
function ordered(pairs: KeyedValue[], order: readonly string[]): KeyedValue[] {
  return [...pairs].sort((a, b) => {
    const left = order.indexOf(a[0])
    const right = order.indexOf(b[0])
    return (left === -1 ? order.length : left) - (right === -1 ? order.length : right)
  })
}

function trainerChangeFields(change: TrainerChange): KeyedValue[] {
  const pairs: KeyedValue[] = []
  const put = (key: string, value: string | null | undefined): void => {
    if (value !== undefined) pairs.push([key, value])
  }

  put('Name', change.name)
  put('Class', change.trainerClass)
  put('Pic', change.pic)
  put('Gender', change.gender)
  put('Music', change.music)
  if (change.items !== undefined) {
    pairs.push(['Items', change.items === null ? null : renderList(change.items)])
  }
  put('Battle Type', change.battleType)
  if (change.doubleBattle !== undefined) {
    pairs.push(['Double Battle', change.doubleBattle === null ? null : yesNo(change.doubleBattle)])
  }
  if (change.aiFlags !== undefined) {
    pairs.push(['AI', change.aiFlags === null ? null : renderList(change.aiFlags)])
  }
  put('Mugshot', change.mugshot)
  put('Starting Status', change.startingStatus)
  put('Difficulty', change.difficulty)
  if (change.partySize !== undefined) {
    pairs.push(['Party Size', change.partySize === null ? null : String(change.partySize)])
  }
  put('Multi Party', change.multiParty)
  put('Pool Rules', change.poolRules)
  put('Pool Pick Functions', change.poolPickFunctions)
  put('Pool Prune', change.poolPrune)
  put('Copy Pool', change.copyPool)
  put('Macro', change.macro)

  for (const [key, value] of Object.entries(change.fields ?? {})) pairs.push([key, value])
  return ordered(pairs, TRAINER_KEY_ORDER)
}

/**
 * The attribute lines a Pokémon change implies.
 *
 * `current` is the Pokémon being changed, or null when one is being created,
 * and it is only consulted for the stat spreads — which merge into what is
 * already written rather than replacing it.
 */
function pokemonChangeFields(change: PokemonChange, current: PartyPokemon | null): KeyedValue[] {
  const pairs: KeyedValue[] = []
  const put = (key: string, value: string | null | undefined): void => {
    if (value !== undefined) pairs.push([key, value])
  }

  put('Nature', change.nature)
  if (change.level !== undefined) {
    pairs.push(['Level', change.level === null ? null : String(change.level)])
  }
  put('Ability', change.ability)
  if (change.ivs !== undefined) {
    pairs.push([
      'IVs',
      change.ivs === null ? null : mergeStats(current?.ivs?.text ?? null, change.ivs)
    ])
  }
  if (change.evs !== undefined) {
    pairs.push([
      'EVs',
      change.evs === null ? null : mergeStats(current?.evs?.text ?? null, change.evs)
    ])
  }
  if (change.happiness !== undefined) {
    pairs.push(['Happiness', change.happiness === null ? null : String(change.happiness)])
  }
  if (change.shiny !== undefined) {
    pairs.push(['Shiny', change.shiny === null ? null : yesNo(change.shiny)])
  }
  put('Ball', change.ball)
  if (change.dynamaxLevel !== undefined) {
    pairs.push(['Dynamax Level', change.dynamaxLevel === null ? null : String(change.dynamaxLevel)])
  }
  if (change.gigantamax !== undefined) {
    pairs.push(['Gigantamax', change.gigantamax === null ? null : yesNo(change.gigantamax)])
  }
  put('Tera Type', change.teraType)
  if (change.tags !== undefined) {
    pairs.push(['Tags', change.tags === null ? null : renderList(change.tags)])
  }

  for (const [key, value] of Object.entries(change.fields ?? {})) pairs.push([key, value])
  return ordered(pairs, POKEMON_KEY_ORDER)
}

/* -------------------------------------------------------------------------- */
/* Field-line surgery                                                         */
/* -------------------------------------------------------------------------- */

interface FieldScope {
  /** Every line the record owns, in file order. */
  readonly lines: readonly PartyLine[]
  readonly role: 'trainer-field' | 'pokemon-field'
  readonly order: readonly string[]
  /** The line a first field would follow when the record has none. */
  readonly anchor: number
  /** Indentation for a line this scope has to invent. */
  readonly indent: string
}

/**
 * Replaces, removes and inserts attribute lines, and touches nothing else.
 *
 * The three cases are deliberately not one case. A key the record already has
 * keeps its line number, its indentation and — for a nature — its spelling, so
 * changing a level moves one line and no other. A key it does not have is
 * inserted at the first existing field that outranks it, which puts it where a
 * person would have put it without disturbing an order they chose.
 */
function fieldOps(scope: FieldScope, changes: readonly KeyedValue[]): PartyLineOp[] {
  const ops: PartyLineOp[] = []
  const existingFields = scope.lines.filter((line) => line.role === scope.role)
  const inserts = new Map<number, string[]>()

  for (const [key, value] of changes) {
    const existing = existingFields.find((line) => line.key === key)

    if (existing) {
      if (value === null) {
        ops.push({ at: existing.number, remove: 1, insert: [] })
        continue
      }
      const indent = indentOf(existing)
      const text =
        key === 'Nature'
          ? natureText(indent, value, BARE_NATURE.test(existing.text.trim()))
          : fieldText(indent, key, value)
      if (text !== existing.text) ops.push({ at: existing.number, remove: 1, insert: [text] })
      continue
    }

    if (value === null) continue

    const at = insertionPoint(scope, existingFields, key)
    const text =
      key === 'Nature' ? natureText(scope.indent, value, true) : fieldText(scope.indent, key, value)
    const bucket = inserts.get(at)
    if (bucket) bucket.push(text)
    else inserts.set(at, [text])
  }

  for (const [at, texts] of inserts) ops.push({ at, remove: 0, insert: texts })
  return ops
}

function insertionPoint(
  scope: FieldScope,
  existingFields: readonly PartyLine[],
  key: string
): number {
  const rank = scope.order.indexOf(key)
  if (rank !== -1) {
    for (const line of existingFields) {
      const other = line.key === null ? -1 : scope.order.indexOf(line.key)
      if (other !== -1 && other > rank) return line.number
    }
  }
  if (existingFields.length > 0) return existingFields[existingFields.length - 1].number + 1
  return scope.anchor + 1
}

/* -------------------------------------------------------------------------- */
/* Locating things                                                            */
/* -------------------------------------------------------------------------- */

function requireTrainer(document: PartyDocument, id: string): PartyTrainer {
  const trainer = findTrainer(document, id)
  if (!trainer) {
    throw new PartyWriteError(`${document.sourcePath} has no trainer called ${id}`)
  }
  return trainer
}

function requirePokemon(trainer: PartyTrainer, index: number): PartyPokemon {
  const pokemon = trainer.party[index]
  if (!pokemon) {
    throw new PartyWriteError(
      `${trainer.id} has ${trainer.party.length} Pokémon, so there is none at index ${index}`
    )
  }
  return pokemon
}

/** The last line of a trainer that is not blank, which is where a party grows. */
function lastContentLine(trainer: PartyTrainer): PartyLine {
  for (let index = trainer.lines.length - 1; index >= 0; index -= 1) {
    if (trainer.lines[index].role !== 'blank') return trainer.lines[index]
  }
  return trainer.lines[0]
}

function lineAt(trainer: PartyTrainer, number: number): PartyLine | undefined {
  return trainer.lines.find((line) => line.number === number)
}

/* -------------------------------------------------------------------------- */
/* The edits                                                                  */
/* -------------------------------------------------------------------------- */

/** Changes the trainer's own fields — name, class, AI flags, items, the rest. */
export function editTrainer(trainerId: string, change: TrainerChange): PartyEdit {
  const changes = trainerChangeFields(change)
  return {
    trainerId,
    reason: `Edit ${trainerId} (${changes.map(([key]) => key).join(', ')})`,
    plan: ({ document }) => {
      const trainer = requireTrainer(document, trainerId)
      return fieldOps(
        {
          lines: trainer.lines,
          role: 'trainer-field',
          order: TRAINER_KEY_ORDER,
          anchor: trainer.line,
          indent: ''
        },
        changes
      )
    }
  }
}

/**
 * Changes one Pokémon in a trainer's party.
 *
 * Addressed by index, because that is what a party list shows and what nothing
 * else in the format can name — a party may hold two identical Wobbuffet, and
 * a pool trainer holds ten.
 */
export function editPokemon(trainerId: string, index: number, change: PokemonChange): PartyEdit {
  return {
    trainerId,
    reason: `Edit ${trainerId} Pokémon ${index + 1}`,
    plan: ({ document }) => {
      const trainer = requireTrainer(document, trainerId)
      const pokemon = requirePokemon(trainer, index)
      const ops: PartyLineOp[] = []

      const headerChanged =
        change.species !== undefined ||
        change.nickname !== undefined ||
        change.gender !== undefined ||
        change.heldItem !== undefined

      if (headerChanged) {
        const headerLine = pokemon.lines[0]
        if (headerLine.role !== 'pokemon-header') {
          throw new PartyWriteError(
            `${trainerId}:${headerLine.number} is not a header this reader understands, ` +
              `so its species and held item cannot be edited without guessing at the rest`
          )
        }
        const text =
          indentOf(headerLine) +
          renderPokemonHeader({
            nickname: change.nickname !== undefined ? change.nickname : pokemon.nickname,
            species: change.species !== undefined ? change.species : pokemon.species,
            gender: change.gender !== undefined ? change.gender : pokemon.gender,
            heldItem: change.heldItem !== undefined ? change.heldItem : pokemon.heldItem
          })
        if (text !== headerLine.text) {
          ops.push({ at: headerLine.number, remove: 1, insert: [text] })
        }
      }

      ops.push(
        ...fieldOps(
          {
            lines: pokemon.lines,
            role: 'pokemon-field',
            order: POKEMON_KEY_ORDER,
            anchor: pokemon.line,
            indent: indentOf(pokemon.lines[0])
          },
          pokemonChangeFields(change, pokemon)
        )
      )

      if (change.moves !== undefined) ops.push(...moveOps(pokemon, change.moves))
      return ops
    }
  }
}

/**
 * Replaces a Pokémon's move list.
 *
 * The whole new list goes where the first move line was, and every other move
 * line is deleted individually. Doing it that way rather than replacing the
 * span from first move to last means a line that is not a move — a comment
 * somebody left between two of them — is left exactly where it was instead of
 * being swallowed by the range.
 */
function moveOps(pokemon: PartyPokemon, moves: readonly string[]): PartyLineOp[] {
  const indent =
    pokemon.moveLines.length > 0 ? indentOf(pokemon.moveLines[0]) : indentOf(pokemon.lines[0])
  const texts = moves.map((move) => moveText(indent, move))

  if (pokemon.moveLines.length === 0) {
    if (texts.length === 0) return []
    // Moves have to be the last lines of a Pokémon: `trainerproc` parses every
    // attribute first and stops at the first line that is not one.
    const last = pokemon.lines[pokemon.lines.length - 1]
    return [{ at: last.number + 1, remove: 0, insert: texts }]
  }

  const ops: PartyLineOp[] = [{ at: pokemon.moveLines[0].number, remove: 1, insert: texts }]
  for (const line of pokemon.moveLines.slice(1)) {
    ops.push({ at: line.number, remove: 1, insert: [] })
  }
  return ops
}

/**
 * Appends a Pokémon to a trainer's party.
 *
 * **Appended, never inserted**, matching the map writer's rule for the same
 * kind of reason: the engine reads a party in order and several trainer scripts
 * address a member by its slot, so a record placed anywhere but the end shifts
 * every slot after it.
 *
 * It goes after the trainer's last non-blank line with one blank line ahead of
 * it, which is the format's separator and the one thing `trainerproc` insists
 * on. That single rule covers both cases correctly: a trainer with a party gets
 * the new Pokémon after the last one, and a trainer with none gets it after the
 * header — reusing the blank line that was already terminating the header
 * rather than adding a second one.
 */
export function addPokemon(trainerId: string, pokemon: NewPokemon): PartyEdit {
  return {
    trainerId,
    reason: `Add ${pokemon.species} to ${trainerId}`,
    plan: ({ document, notes }) => {
      const trainer = requireTrainer(document, trainerId)

      // Six is the engine's party size, and a seventh member never battles.
      // Not a refusal: a pool trainer legitimately declares more and picks from
      // them, and this project's own fixtures have one holding ten.
      if (trainer.party.length >= 6 && trainer.poolRules === null) {
        notes.push(
          `${trainerId} will have ${trainer.party.length + 1} Pokémon; only the first six battle ` +
            `unless the trainer declares Pool Rules`
        )
      }

      const anchor = lastContentLine(trainer)
      return [{ at: anchor.number + 1, remove: 0, insert: ['', ...renderPokemon(pokemon)] }]
    }
  }
}

/** The lines a new Pokémon is written as. */
function renderPokemon(pokemon: NewPokemon): string[] {
  const lines = [
    renderPokemonHeader({
      nickname: pokemon.nickname ?? null,
      species: pokemon.species,
      gender: pokemon.gender ?? null,
      heldItem: pokemon.heldItem ?? null
    })
  ]

  for (const [key, value] of pokemonChangeFields(pokemon, null)) {
    if (value === null) continue
    lines.push(key === 'Nature' ? natureText('', value, true) : fieldText('', key, value))
  }

  for (const move of pokemon.moves ?? []) lines.push(moveText('', move))
  return lines
}

/**
 * Removes a Pokémon, and the blank line that separated it from the next one.
 *
 * The blank taken is the one **after** the Pokémon, not the one before, and the
 * difference matters for the first member of a party: the blank ahead of it is
 * the separator the format's own documentation requires between a trainer's
 * header and its party, and taking that one instead would leave a species line
 * where `trainerproc` is still looking for `Key: value`. Only when there is no
 * blank after — the last Pokémon at the end of a file — is the one before
 * taken.
 */
export function removePokemon(trainerId: string, index: number): PartyEdit {
  return {
    trainerId,
    reason: `Remove Pokémon ${index + 1} from ${trainerId}`,
    plan: ({ document }) => {
      const trainer = requireTrainer(document, trainerId)
      const pokemon = requirePokemon(trainer, index)

      const first = pokemon.lines[0].number
      const last = pokemon.lines[pokemon.lines.length - 1].number

      const after = lineAt(trainer, last + 1)
      if (after?.role === 'blank') {
        return [{ at: first, remove: last - first + 2, insert: [] }]
      }

      const before = lineAt(trainer, first - 1)
      if (before?.role === 'blank') {
        return [{ at: first - 1, remove: last - first + 2, insert: [] }]
      }

      return [{ at: first, remove: last - first + 1, insert: [] }]
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Canonical form                                                             */
/* -------------------------------------------------------------------------- */

/**
 * A trainer rendered the way this module would write one from scratch.
 *
 * Used for two things and neither of them is an edit: to answer
 * `wasCanonical`, and to build the formatting-only write that
 * `planPartyCanonicalize` offers separately. Values come through as written —
 * this reorders and respaces, it never respells.
 */
export function renderTrainerLines(trainer: PartyTrainer): string[] {
  const lines = [`=== ${trainer.id} ===`]

  const keys = [
    ...TRAINER_KEY_ORDER.filter((key) => trainer.fields.has(key)),
    ...[...trainer.fields.keys()].filter((key) => !TRAINER_KEY_ORDER.includes(key))
  ]
  for (const key of keys) lines.push(fieldText('', key, trainer.fields.get(key) ?? ''))

  for (const pokemon of trainer.party) {
    lines.push('')
    lines.push(...renderExistingPokemon(pokemon))
  }

  return lines
}

function renderExistingPokemon(pokemon: PartyPokemon): string[] {
  const header = pokemon.lines[0]
  const lines = [
    header.role === 'pokemon-header'
      ? renderPokemonHeader({
          nickname: pokemon.nickname,
          species: pokemon.species,
          gender: pokemon.gender,
          heldItem: pokemon.heldItem
        })
      : header.text
  ]

  const keys = [
    ...POKEMON_KEY_ORDER.filter((key) => pokemon.fields.has(key)),
    ...[...pokemon.fields.keys()].filter((key) => !POKEMON_KEY_ORDER.includes(key))
  ]
  for (const key of keys) {
    const value = pokemon.fields.get(key) ?? ''
    lines.push(key === 'Nature' ? natureText('', value, true) : fieldText('', key, value))
  }

  for (const move of pokemon.moves) lines.push(moveText('', move))
  return lines
}

function withoutTrailingBlanks(lines: readonly string[]): string[] {
  const out = [...lines]
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop()
  return out
}

/**
 * Whether a trainer is already written the way this module would write it.
 *
 * Trailing blank lines are ignored on both sides: how many separate a trainer
 * from the next `===` is a property of the file, not of the trainer, and the
 * last trainer in a file has none at all.
 */
export function isCanonicalTrainer(trainer: PartyTrainer): boolean {
  const actual = withoutTrailingBlanks(trainer.lines.map((line) => line.text))
  const rendered = withoutTrailingBlanks(renderTrainerLines(trainer))
  return (
    actual.length === rendered.length && actual.every((text, index) => text === rendered[index])
  )
}

/**
 * A fingerprint of everything the reader models about a trainer.
 *
 * Field order is sorted out of it on purpose, because reordering keys is what
 * canonicalising *does*. What must not change is the set of keys, their values
 * as written, the party, and every move.
 */
function trainerFingerprint(trainer: PartyTrainer): string {
  const sortedFields = (fields: ReadonlyMap<string, string>): [string, string][] =>
    [...fields].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

  return JSON.stringify({
    id: trainer.id,
    fields: sortedFields(trainer.fields),
    party: trainer.party.map((pokemon) => ({
      species: pokemon.species,
      nickname: pokemon.nickname,
      gender: pokemon.gender,
      heldItem: pokemon.heldItem,
      fields: sortedFields(pokemon.fields),
      moves: pokemon.moves
    }))
  })
}

/* -------------------------------------------------------------------------- */
/* Plan, apply, invert                                                        */
/* -------------------------------------------------------------------------- */

function splitSource(source: string): { lines: string[]; endsWithNewline: boolean } {
  const endsWithNewline = source.endsWith('\n')
  const lines = source.split('\n')
  if (endsWithNewline) lines.pop()
  return { lines, endsWithNewline }
}

function joinSource(lines: readonly string[], endsWithNewline: boolean): string {
  const text = lines.join('\n')
  return endsWithNewline ? `${text}\n` : text
}

/**
 * Prepares a write without performing it.
 *
 * Reads the file rather than trusting the document it was handed, because the
 * document may be minutes old and the plan's whole value is that its `before`
 * is what is on disk. Several edits run in sequence with a re-parse between
 * them, so the second one addresses the line numbers the first one left behind
 * instead of the ones it was written against.
 */
export function planPartyWrite(
  document: PartyDocument,
  edits: PartyEdit | readonly PartyEdit[]
): PartyWritePlan {
  const list = Array.isArray(edits) ? (edits as readonly PartyEdit[]) : [edits as PartyEdit]
  if (list.length === 0) throw new PartyWriteError('A write needs at least one edit')

  const path = document.sourcePath
  const before = readFileSync(path, 'utf8')
  const original = parsePartySource(before, path)

  const notes: string[] = []
  let current = before
  let parsed = original

  for (const edit of list) {
    const ops = edit.plan({ document: parsed, notes })
    const { lines, endsWithNewline } = splitSource(current)
    current = joinSource(applyLineOps(lines, ops), endsWithNewline)
    parsed = parsePartySource(current, path)
  }

  // The one refusal: a result the format's own grammar can no longer read.
  // That is a statement about the bytes we produced, not a judgement about the
  // data — an all-zero spread, an empty party and a moveless Pokémon all pass.
  if (parsed.unrecognised.length > original.unrecognised.length) {
    const line = parsed.unrecognised[parsed.unrecognised.length - 1]
    throw new PartyWriteError(
      `This edit would write a line the format cannot read — ${path}:${line.number} ${line.text}`
    )
  }
  const ids = (candidate: PartyDocument): string => candidate.trainers.map((t) => t.id).join(',')
  if (ids(parsed) !== ids(original)) {
    throw new PartyWriteError(`This edit would change which trainers ${path} declares`)
  }

  const touched = new Set(list.map((edit) => edit.trainerId))
  const wasCanonical = [...touched].every((id) => {
    const trainer = findTrainer(original, id)
    return trainer === null || isCanonicalTrainer(trainer)
  })

  return {
    path,
    before,
    after: current,
    reason: list.map((edit) => edit.reason).join('; '),
    unchanged: current === before,
    wasCanonical,
    notes
  }
}

export function applyPartyWrite(plan: PartyWritePlan): void {
  if (plan.unchanged) return

  // Refuse if the file moved under us since planning, rather than clobbering
  // somebody else's edit — the same precondition the map writer holds.
  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new PartyWriteError(
      `${plan.path} changed since this edit was planned; re-read the trainers and try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

/** Undo, by the same route and with the same precondition check. */
export function invertPartyWrite(plan: PartyWritePlan): PartyWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    wasCanonical: true,
    notes: []
  }
}

/**
 * The formatting-only write for one trainer, offered separately.
 *
 * Separate for the reason the map writer keeps `planCanonicalize` apart: a
 * reflow mixed into an edit produces a diff that reviews neither. Returns null
 * when the trainer is already canonical, so a caller can offer this only when
 * there is something to offer.
 *
 * It refuses a trainer carrying comments or lines the reader could not place,
 * because canonicalising means re-emitting from the model and the model does
 * not hold those. Refusing is not a judgement on the trainer — the surgical
 * edits above work on it perfectly well.
 */
export function planPartyCanonicalize(
  document: PartyDocument,
  trainerId: string
): PartyWritePlan | null {
  const path = document.sourcePath
  const before = readFileSync(path, 'utf8')
  const parsed = parsePartySource(before, path)
  const trainer = requireTrainer(parsed, trainerId)

  const stray = trainer.lines.find(
    (line) => line.role === 'comment' || line.role === 'unrecognised'
  )
  if (stray) {
    throw new PartyWriteError(
      `${path}:${stray.number} is a comment or a line this reader could not place, and ` +
        `reformatting ${trainerId} would delete it. Edit the trainer in place instead.`
    )
  }
  if (isCanonicalTrainer(trainer)) return null

  // Replace the trainer's own lines and leave its trailing blank run alone —
  // that separator belongs to the file's layout, not to this record.
  const body = withoutTrailingBlanks(trainer.lines.map((line) => line.text))
  const first = trainer.lines[0].number
  const rendered = withoutTrailingBlanks(renderTrainerLines(trainer))

  const { lines, endsWithNewline } = splitSource(before)
  const after = joinSource(
    applyLineOps(lines, [{ at: first, remove: body.length, insert: rendered }]),
    endsWithNewline
  )

  // Formatting only, always. A reflow that changed a value would mean the
  // renderer disagrees with the reader, and no amount of tidiness is worth
  // writing that to a file the build reads.
  const rewritten = parsePartySource(after, path)
  const moved = findTrainer(rewritten, trainerId)
  if (!moved || trainerFingerprint(moved) !== trainerFingerprint(trainer)) {
    throw new PartyWriteError(`Reformatting ${trainerId} would change its data; refusing`)
  }

  return {
    path,
    before,
    after,
    reason: `Canonicalise ${trainerId} formatting (no data change)`,
    unchanged: after === before,
    wasCanonical: false,
    notes: []
  }
}
