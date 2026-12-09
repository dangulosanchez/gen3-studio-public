import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Reading a project's trainers, which live in `.party` files.
 *
 * **`src/data/trainers.h` is generated from these files.** A reader pointed at
 * the header parses a build artefact, and any edit written back there is gone
 * on the next `make`. The `.party` files are the source of truth; the header is
 * output.
 *
 * The format is Showdown's team syntax with expansion's own trainer header
 * above each party, and it is read by `tools/trainerproc/main.c`. The grammar
 * below was taken from that program rather than from Showdown, because the two
 * differ in exactly the places that matter — expansion adds `Class`, `Pic`,
 * `Music`, `AI`, `Mugshot`, party pools and difficulty tiers, and it accepts
 * both the human spelling (`Choice Specs`) and the constant (`ITEM_CHOICE_SPECS`).
 *
 * **The same philosophy as `c-reader.ts` applies here: unparsed never means
 * lost.** Every line of the file is owned by some record and kept verbatim, so
 * a future writer can re-emit a trainer it only half understands. That is not a
 * nicety — the format is still growing (Tera types, Dynamax, party pools and
 * per-mon tags all arrived after the file's own documentation was written), and
 * a reader that silently dropped what it did not recognise would quietly delete
 * a trainer's pool rules the first time somebody nudged their level.
 *
 * `reassemble` is the enforcement: it rebuilds the file byte for byte from the
 * records, and the test suite runs it over every `.party` file in the project.
 */

export const PARTY_FILES = {
  trainers: 'src/data/trainers.party',
  trainersFrlg: 'src/data/trainers_frlg.party',
  battlePartners: 'src/data/battle_partners.party',
  debugTrainers: 'src/data/debug_trainers.party'
} as const

export type PartyFileKey = keyof typeof PARTY_FILES

/**
 * What `trainerproc` fills in when a Pokémon does not say.
 *
 * From the initialiser in `main()`. A file can override both with
 * `#pragma trainerproc level` / `ivs`, which is why the pragmas are modelled
 * rather than skipped as build noise: a file carrying `level 5` means every
 * level-less Pokémon in it is level five, not level one hundred.
 */
export const TRAINERPROC_DEFAULT_LEVEL = 100
export const TRAINERPROC_DEFAULT_IV = 31

/** How a line was understood. Every line in the file gets exactly one. */
export type PartyLineRole =
  | 'blank'
  | 'comment'
  | 'pragma'
  | 'section'
  | 'trainer-field'
  | 'pokemon-header'
  | 'pokemon-field'
  | 'pokemon-move'
  | 'unrecognised'

export interface PartyLine {
  /** One-based, so it matches what `trainerproc` prints in its errors. */
  readonly number: number
  /** The line exactly as written, with no trimming and no comment stripping. */
  readonly text: string
  readonly role: PartyLineRole
  /** The attribute key as written, for the two field roles; null otherwise. */
  readonly key: string | null
}

export interface StatSpread {
  readonly hp: number | null
  readonly attack: number | null
  readonly defense: number | null
  readonly spAttack: number | null
  readonly spDefense: number | null
  readonly speed: number | null
  /** As written, because the order of the stats is the author's and not ours. */
  readonly text: string
  /** Stat labels outside the six, reported rather than dropped. */
  readonly unknownLabels: readonly string[]
}

export interface PartyPokemon {
  /** `Wobbuffet`, or `SPECIES_WOBBUFFET` — whichever spelling the file used. */
  readonly species: string
  readonly nickname: string | null
  /** `M` or `F` as written, and null when the line does not say. */
  readonly gender: string | null
  readonly heldItem: string | null
  readonly level: number | null
  readonly ability: string | null
  readonly nature: string | null
  readonly ball: string | null
  readonly happiness: number | null
  readonly shiny: boolean | null
  readonly gigantamax: boolean | null
  readonly dynamaxLevel: number | null
  readonly teraType: string | null
  readonly evs: StatSpread | null
  readonly ivs: StatSpread | null
  readonly moves: readonly string[]
  /** Party-pool tags, split on `/`. */
  readonly tags: readonly string[]
  /**
   * Every `Key: value` on this Pokémon, in file order, as written.
   *
   * The typed fields above are a convenience over this, never a replacement.
   */
  readonly fields: ReadonlyMap<string, string>
  readonly moveLines: readonly PartyLine[]
  readonly lines: readonly PartyLine[]
  readonly line: number
}

export interface PartyTrainer {
  /** `TRAINER_SAWYER_1`, and how the rest of the project refers to this trainer. */
  readonly id: string
  readonly sourcePath: string
  readonly line: number
  /**
   * The display name.
   *
   * Empty string and null are different answers. `TRAINER_NONE` and
   * `PARTNER_NONE` declare `Name:` with nothing after it on purpose — they are
   * the zero entries of their tables — so an empty name is data, not a failed
   * read.
   */
  readonly name: string | null
  readonly trainerClass: string | null
  readonly pic: string | null
  readonly gender: string | null
  readonly music: string | null
  readonly items: readonly string[]
  readonly aiFlags: readonly string[]
  readonly doubleBattle: boolean | null
  readonly battleType: string | null
  readonly mugshot: string | null
  readonly startingStatus: string | null
  readonly difficulty: string | null
  readonly partySize: number | null
  readonly multiParty: string | null
  readonly poolRules: string | null
  readonly poolPickFunctions: string | null
  readonly poolPrune: string | null
  /** Set when this trainer borrows another's party instead of declaring one. */
  readonly copyPool: string | null
  readonly macro: string | null
  /** Every trainer-level `Key: value`, in file order, as written. */
  readonly fields: ReadonlyMap<string, string>
  readonly party: readonly PartyPokemon[]
  /** Every line from the `=== id ===` to the one before the next section. */
  readonly lines: readonly PartyLine[]
}

export interface PartyPragma {
  readonly name: string
  readonly value: string
  readonly line: number
}

export interface UnknownPartyKey {
  readonly key: string
  readonly scope: 'trainer' | 'pokemon'
  readonly line: number
}

export interface PartyDocument {
  readonly sourcePath: string
  /**
   * Everything before the first `=== id ===`.
   *
   * In `trainers.party` that is the format's own documentation, seventy-odd
   * lines of it, and it is the only place the optional fields are written down.
   */
  readonly preamble: readonly PartyLine[]
  readonly trainers: readonly PartyTrainer[]
  readonly pragmas: readonly PartyPragma[]
  /** Lines whose *shape* the reader does not understand. */
  readonly unrecognised: readonly PartyLine[]
  /** Well-formed attributes carrying a key outside the known set. */
  readonly unknownKeys: readonly UnknownPartyKey[]
  /** False for a file with no final newline, so `reassemble` can be exact. */
  readonly endsWithNewline: boolean
}

export class PartyReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PartyReadError'
  }
}

/**
 * The trainer-level keys `trainerproc` accepts.
 *
 * `Back Pic` appears in that program's own error message but has no branch
 * behind it in 1.17.1, so it is deliberately absent here — listing it would
 * claim support the engine does not have. It would arrive as an unknown key,
 * which is the honest answer.
 */
const TRAINER_KEYS = new Set([
  'Name',
  'Class',
  'Pic',
  'Gender',
  'Music',
  'Items',
  'AI',
  'Double Battle',
  'Battle Type',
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
])

const POKEMON_KEYS = new Set([
  'Level',
  'Ability',
  'IVs',
  'EVs',
  'Ball',
  'Happiness',
  'Nature',
  'Shiny',
  'Dynamax Level',
  'Gigantamax',
  'Tera Type',
  'Tags'
])

export function readPartyFile(rootPath: string, relativePath: string): PartyDocument {
  const path = join(rootPath, relativePath)
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch {
    throw new PartyReadError(`Could not read ${path}`)
  }
  return parsePartySource(source, path)
}

/** The four `.party` files the game builds from, in `PARTY_FILES` order. */
export function readPartyFiles(rootPath: string): PartyDocument[] {
  return Object.values(PARTY_FILES).map((relative) => readPartyFile(rootPath, relative))
}

export function findTrainer(document: PartyDocument, id: string): PartyTrainer | null {
  return document.trainers.find((trainer) => trainer.id === id) ?? null
}

/**
 * The file rebuilt from its records, byte for byte.
 *
 * This is the proof that nothing was dropped, and it is cheap enough to assert
 * on every file in the project. If a shape is ever added that the reader cannot
 * place, this is what fails — loudly, at read time — instead of the loss
 * surfacing as a trainer that quietly forgot its held items.
 */
export function reassemble(document: PartyDocument): string {
  const lines: PartyLine[] = [...document.preamble]
  for (const trainer of document.trainers) lines.push(...trainer.lines)
  const text = lines.map((line) => line.text).join('\n')
  return document.endsWithNewline ? `${text}\n` : text
}

/** Every line the document owns, in file order. */
export function documentLines(document: PartyDocument): PartyLine[] {
  const lines: PartyLine[] = [...document.preamble]
  for (const trainer of document.trainers) lines.push(...trainer.lines)
  return lines
}

interface RawLine {
  readonly number: number
  readonly text: string
  /** The text with block-comment runs blanked, which is what parses. */
  readonly code: string
}

export function parsePartySource(source: string, sourcePath: string): PartyDocument {
  const endsWithNewline = source.endsWith('\n')
  const split = source.split('\n')
  if (endsWithNewline) split.pop()

  const state = { inComment: false }
  const raw: RawLine[] = split.map((text, index) => ({
    number: index + 1,
    text,
    code: blankComments(text, state)
  }))

  const sectionStarts: number[] = []
  raw.forEach((line, index) => {
    if (SECTION.test(line.code.trim())) sectionStarts.push(index)
  })

  const context: ParseContext = {
    sourcePath,
    pragmas: [],
    unrecognised: [],
    unknownKeys: []
  }

  const firstSection = sectionStarts.length > 0 ? sectionStarts[0] : raw.length
  const preamble = raw.slice(0, firstSection).map((line) => classifyPreamble(line, context))

  const trainers = sectionStarts.map((start, index) => {
    const end = index + 1 < sectionStarts.length ? sectionStarts[index + 1] : raw.length
    return parseTrainer(raw.slice(start, end), context)
  })

  return {
    sourcePath,
    preamble,
    trainers,
    pragmas: context.pragmas,
    unrecognised: context.unrecognised,
    unknownKeys: context.unknownKeys,
    endsWithNewline
  }
}

interface ParseContext {
  readonly sourcePath: string
  readonly pragmas: PartyPragma[]
  readonly unrecognised: PartyLine[]
  readonly unknownKeys: UnknownPartyKey[]
}

const SECTION = /^===\s*([A-Za-z0-9_']+)\s*===$/
const ATTRIBUTE = /^([A-Za-z_][A-Za-z0-9_'\- ]*?)\s*:\s*(.*)$/
const NATURE = /^([A-Za-z0-9_']+)\s+Nature$/
const MOVE = /^-\s*(.*)$/
const PRAGMA = /^#pragma\s+trainerproc\s+([A-Za-z0-9_']+)\s*(.*)$/

/**
 * Blanks block-comment runs while keeping every offset, across line boundaries.
 *
 * Only block comments. The format's own documentation says `//` is not a
 * comment, and it means it: `Items: Potion / Potion` is two items, and a
 * C-style line-comment rule would eat the second one.
 */
function blankComments(text: string, state: { inComment: boolean }): string {
  let out = ''
  let index = 0

  while (index < text.length) {
    if (state.inComment) {
      const close = text.indexOf('*/', index)
      if (close === -1) {
        out += ' '.repeat(text.length - index)
        index = text.length
        continue
      }
      out += ' '.repeat(close + 2 - index)
      index = close + 2
      state.inComment = false
      continue
    }

    const open = text.indexOf('/*', index)
    if (open === -1) {
      out += text.slice(index)
      index = text.length
      continue
    }
    out += text.slice(index, open)
    index = open
    state.inComment = true
  }

  return out
}

function classifyPreamble(line: RawLine, context: ParseContext): PartyLine {
  const code = line.code.trim()
  if (code === '') return line.text.trim() === '' ? blank(line) : comment(line)

  const pragma = PRAGMA.exec(code)
  if (pragma) {
    context.pragmas.push({ name: pragma[1], value: pragma[2].trim(), line: line.number })
    return { number: line.number, text: line.text, role: 'pragma', key: null }
  }

  return unrecognised(line, context)
}

function parseTrainer(block: readonly RawLine[], context: ParseContext): PartyTrainer {
  const section = SECTION.exec(block[0].code.trim())
  if (!section) {
    throw new PartyReadError(`${context.sourcePath}:${block[0].number} is not a section header`)
  }

  const lines: PartyLine[] = [
    { number: block[0].number, text: block[0].text, role: 'section', key: null }
  ]
  const fields = new Map<string, string>()
  const party: PartyPokemon[] = []

  // The header runs until the blank line that must precede the first Pokémon.
  // Anything that is not an attribute ends it early, because a species line is
  // the only other thing that can legally appear here, and `Type: Null` is a
  // species — the ambiguity `trainerproc` documents and resolves the same way,
  // by only looking for a header at the start of a block.
  let index = 1
  for (; index < block.length; index += 1) {
    const line = block[index]
    const code = line.code.trim()
    if (code === '') {
      lines.push(line.text.trim() === '' ? blank(line) : comment(line))
      if (line.text.trim() === '') {
        index += 1
        break
      }
      continue
    }

    const attribute = ATTRIBUTE.exec(code)
    if (!attribute) break

    const key = attribute[1]
    const value = attribute[2].trim()
    if (!fields.has(key)) fields.set(key, value)
    if (!TRAINER_KEYS.has(key)) {
      context.unknownKeys.push({ key, scope: 'trainer', line: line.number })
    }
    lines.push({ number: line.number, text: line.text, role: 'trainer-field', key })
  }

  // What remains is blank-line-separated Pokémon blocks.
  let pending: RawLine[] = []
  const flush = (): void => {
    if (pending.length === 0) return
    party.push(parsePokemon(pending, lines, context))
    pending = []
  }

  for (; index < block.length; index += 1) {
    const line = block[index]
    if (line.text.trim() === '') {
      flush()
      lines.push(blank(line))
      continue
    }
    // A comment-only line does not end a Pokémon: trainerproc sees the blanked
    // text, and a blanked line inside a block is not the blank line the format
    // uses as its separator.
    if (line.code.trim() === '' && pending.length === 0) {
      lines.push(comment(line))
      continue
    }
    pending.push(line)
  }
  flush()

  const list = (key: string): readonly string[] => splitList(fields.get(key))
  const text = (key: string): string | null => fields.get(key) ?? null

  return {
    id: section[1],
    sourcePath: context.sourcePath,
    line: block[0].number,
    name: text('Name'),
    trainerClass: text('Class'),
    pic: text('Pic'),
    gender: text('Gender'),
    music: text('Music'),
    items: list('Items'),
    aiFlags: list('AI'),
    doubleBattle: yesNo(fields.get('Double Battle')),
    battleType: text('Battle Type'),
    mugshot: text('Mugshot'),
    startingStatus: text('Starting Status'),
    difficulty: text('Difficulty'),
    partySize: integer(fields.get('Party Size')),
    multiParty: text('Multi Party'),
    poolRules: text('Pool Rules'),
    poolPickFunctions: text('Pool Pick Functions'),
    poolPrune: text('Pool Prune'),
    copyPool: text('Copy Pool'),
    macro: text('Macro'),
    fields,
    party,
    lines
  }
}

function parsePokemon(
  block: readonly RawLine[],
  trainerLines: PartyLine[],
  context: ParseContext
): PartyPokemon {
  const own: PartyLine[] = []
  const moveLines: PartyLine[] = []
  const fields = new Map<string, string>()
  const moves: string[] = []

  const header = parsePokemonHeader(block[0].code.trim())
  const headerLine: PartyLine = header
    ? { number: block[0].number, text: block[0].text, role: 'pokemon-header', key: null }
    : unrecognised(block[0], context)
  own.push(headerLine)
  trainerLines.push(headerLine)

  for (let index = 1; index < block.length; index += 1) {
    const line = block[index]
    const code = line.code.trim()

    if (code === '') {
      const kept = line.text.trim() === '' ? blank(line) : comment(line)
      own.push(kept)
      trainerLines.push(kept)
      continue
    }

    const move = MOVE.exec(code)
    if (move) {
      moves.push(move[1].trim())
      const kept: PartyLine = {
        number: line.number,
        text: line.text,
        role: 'pokemon-move',
        key: null
      }
      own.push(kept)
      moveLines.push(kept)
      trainerLines.push(kept)
      continue
    }

    // `Brave Nature` is the same attribute as `Nature: Brave`; trainerproc
    // synthesises the key, and so do we, so a caller sees one shape.
    const nature = NATURE.exec(code)
    const attribute = nature ? null : ATTRIBUTE.exec(code)
    const key = nature ? 'Nature' : attribute?.[1]
    const value = nature ? nature[1] : attribute?.[2].trim()

    if (key === undefined || value === undefined) {
      const kept = unrecognised(line, context)
      own.push(kept)
      trainerLines.push(kept)
      continue
    }

    if (!fields.has(key)) fields.set(key, value)
    if (!POKEMON_KEYS.has(key)) {
      context.unknownKeys.push({ key, scope: 'pokemon', line: line.number })
    }
    const kept: PartyLine = { number: line.number, text: line.text, role: 'pokemon-field', key }
    own.push(kept)
    trainerLines.push(kept)
  }

  const text = (key: string): string | null => fields.get(key) ?? null

  return {
    species: header?.species ?? block[0].code.trim(),
    nickname: header?.nickname ?? null,
    gender: header?.gender ?? null,
    heldItem: header?.item ?? null,
    level: integer(fields.get('Level')),
    ability: text('Ability'),
    nature: text('Nature'),
    ball: text('Ball'),
    happiness: integer(fields.get('Happiness')),
    shiny: yesNo(fields.get('Shiny')),
    gigantamax: yesNo(fields.get('Gigantamax')),
    dynamaxLevel: integer(fields.get('Dynamax Level')),
    teraType: text('Tera Type'),
    evs: parseStats(fields.get('EVs')),
    ivs: parseStats(fields.get('IVs')),
    moves,
    tags: splitList(fields.get('Tags')),
    fields,
    moveLines,
    lines: own,
    line: block[0].number
  }
}

export interface PokemonHeader {
  readonly nickname: string | null
  readonly species: string
  readonly gender: string | null
  readonly item: string | null
}

/**
 * `Alfred (Abra) (M) @ Eviolite` and its four shorter forms.
 *
 * Transcribed from `parse_pokemon_header`, and the transcription matters,
 * because the obvious reading of this line is wrong in two ways.
 *
 * **A single parenthesised letter is a gender; anything longer is the species.**
 * So `Nidoran (M)` is the male Nidoran while `Buffie (Wobbuffet)` is a nicknamed
 * Wobbuffet, and the two are told apart purely by length.
 *
 * **Species names contain spaces, and some of them end in a lone gender
 * letter.** `Nidoran M`, `Nidoran F` and `Mr Mime` are species; splitting the
 * line on whitespace to find a trailing gender turns the two Nidoran into a
 * species that does not exist. Only the parenthesised form is a gender.
 */
export function parsePokemonHeader(line: string): PokemonHeader | null {
  const cursor = { text: line, index: 0 }

  const first = matchSpeciesIdentifier(cursor)
  if (first === null) return null

  let nickname: string | null = null
  let species = first
  let gender: string | null = null

  skipSpaces(cursor)
  if (consume(cursor, '(')) {
    const second = matchSpeciesIdentifier(cursor)
    if (second === null || !consume(cursor, ')')) return null

    skipSpaces(cursor)
    if (consume(cursor, '(')) {
      const third = matchHumanIdentifier(cursor)
      if (third === null || !consume(cursor, ')')) return null
      nickname = first
      species = second
      gender = third
    } else if (second.length === 1) {
      species = first
      gender = second
    } else {
      nickname = first
      species = second
    }
  }

  let item: string | null = null
  skipSpaces(cursor)
  if (consume(cursor, '@')) {
    skipSpaces(cursor)
    item = matchHumanIdentifier(cursor)
    if (item === null) return null
  }

  skipSpaces(cursor)
  if (cursor.index !== cursor.text.length) return null

  return { nickname, species, gender, item }
}

interface Cursor {
  readonly text: string
  index: number
}

/**
 * The identifier classes are `trainerproc`'s, character for character.
 *
 * Species allow `:` — which is why `Type: Null` reads as an attribute unless a
 * header is expected — and allow anything above U+007F, for the species whose
 * names carry accents.
 */
const SPECIES_CHARS = /[A-Za-z0-9_\-: .' \u0080-\uFFFF]/
const HUMAN_FIRST = /[A-Za-z_\- ']/
const HUMAN_CHARS = /[A-Za-z0-9_\- ']/

function matchSpeciesIdentifier(cursor: Cursor): string | null {
  return matchIdentifier(cursor, SPECIES_CHARS, SPECIES_CHARS)
}

function matchHumanIdentifier(cursor: Cursor): string | null {
  return matchIdentifier(cursor, HUMAN_FIRST, HUMAN_CHARS)
}

/** Runs to the last character in the class, then gives back trailing spaces. */
function matchIdentifier(cursor: Cursor, first: RegExp, rest: RegExp): string | null {
  const start = cursor.index
  let end = start
  let index = start

  while (index < cursor.text.length) {
    const character = cursor.text[index]
    if (!(index === start ? first : rest).test(character)) break
    index += 1
    if (character !== ' ') end = index
  }

  if (end === start) return null
  cursor.index = end
  return cursor.text.slice(start, end)
}

function skipSpaces(cursor: Cursor): void {
  while (cursor.index < cursor.text.length && /\s/.test(cursor.text[cursor.index]))
    cursor.index += 1
}

function consume(cursor: Cursor, character: string): boolean {
  if (cursor.text[cursor.index] !== character) return false
  cursor.index += 1
  return true
}

const STAT_FIELDS: Record<string, keyof Omit<StatSpread, 'text' | 'unknownLabels'>> = {
  HP: 'hp',
  Atk: 'attack',
  Def: 'defense',
  SpA: 'spAttack',
  SpD: 'spDefense',
  Spe: 'speed'
}

/**
 * `0 HP / 0 Atk / 0 Def / 0 SpA / 0 SpD / 0 Spe` and friends.
 *
 * **Zero is a value, not an absence.** Fifteen hundred of this project's
 * Pokémon declare all-zero IVs, because that is what the retail game gave its
 * trainers; a reader that treated `0` as "unset" and fell back to the
 * `trainerproc` default would hand every vanilla trainer perfect thirty-ones
 * and make the whole game harder with nothing in the diff to show for it.
 * An unlisted stat is null here, and only an unlisted stat.
 */
export function parseStats(text: string | undefined): StatSpread | null {
  if (text === undefined) return null

  const spread: Record<string, number | null> = {
    hp: null,
    attack: null,
    defense: null,
    spAttack: null,
    spDefense: null,
    speed: null
  }
  const unknownLabels: string[] = []

  for (const part of text.split('/')) {
    const match = /^\s*(-?\d+)\s+([A-Za-z]+)\s*$/.exec(part)
    if (!match) {
      if (part.trim() !== '') unknownLabels.push(part.trim())
      continue
    }
    const field = STAT_FIELDS[match[2]]
    if (field === undefined) {
      unknownLabels.push(match[2])
      continue
    }
    spread[field] = Number.parseInt(match[1], 10)
  }

  return {
    hp: spread.hp,
    attack: spread.attack,
    defense: spread.defense,
    spAttack: spread.spAttack,
    spDefense: spread.spDefense,
    speed: spread.speed,
    text,
    unknownLabels
  }
}

/** `A / B / C`, which is how the format spells every list it has. */
function splitList(value: string | undefined): readonly string[] {
  if (value === undefined || value.trim() === '') return []
  return value
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

function yesNo(value: string | undefined): boolean | null {
  if (value === undefined) return null
  if (value === 'Yes') return true
  if (value === 'No') return false
  return null
}

function integer(value: string | undefined): number | null {
  if (value === undefined) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isNaN(parsed) ? null : parsed
}

function blank(line: RawLine): PartyLine {
  return { number: line.number, text: line.text, role: 'blank', key: null }
}

function comment(line: RawLine): PartyLine {
  return { number: line.number, text: line.text, role: 'comment', key: null }
}

function unrecognised(line: RawLine, context: ParseContext): PartyLine {
  const kept: PartyLine = {
    number: line.number,
    text: line.text,
    role: 'unrecognised',
    key: null
  }
  context.unrecognised.push(kept)
  return kept
}
