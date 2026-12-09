import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { blankComments, readDesignatedArray, splitTopLevel, type SourceSpan } from './c-reader'
import { readPartyFile, PARTY_FILES, type PartyFileKey } from './party-reader'

/**
 * The trainer classes a source project declares, and editing one of them.
 *
 * A class is the second half of every trainer's identity: `TRAINER_SAWYER_1`
 * supplies the name Sawyer, and `TRAINER_CLASS_HIKER` supplies the word HIKER
 * printed before it, the multiplier on the prize money he pays, and the ball
 * his party is thrown in. The `.party` files name a class and stop there;
 * nothing in this package could read or change what the class itself says.
 *
 * **Three facts about expansion 1.17 shaped this module, all measured against
 * the project it was written for rather than taken from vanilla.**
 *
 * **1. The table is in `src/battle_main.c`, not under `src/data/`.** There is no
 * `gTrainerClassNames` and no `sTrainerMoneyTable`; expansion folded both into
 * one `const struct TrainerClass gTrainerClasses[TRAINER_CLASS_COUNT]`, which
 * sits between the type-info include and `sTurnActionsFuncsTable` in the middle
 * of a 6,000-line engine file. Grepping the old symbol names finds nothing.
 *
 * **2. A class does not decide battle music, and cannot be made to.**
 * `struct TrainerClass` in `include/data.h` is
 * `{ u8 name[13]; u8 money; u16 ball; }` — three fields, none of them a song.
 * Encounter music is per *trainer*: `GetTrainerEncounterMusicId` returns
 * `gTrainers[difficulty][id].encounterMusic`, which is the `Music:` line of a
 * `.party` file, and `PlayTrainerEncounterMusic` switches on that. So a class
 * editor that offered a music field would be offering to write a field that
 * does not exist. Changing a trainer's battle music is a `.party` edit and
 * belongs to `party-write.ts`.
 *
 * **3. The columns are positional and usually truncated, and an absent column
 * is a default rather than a zero.** Every row is written
 * `[TRAINER_CLASS_X] = { _("NAME"), money, ball }`, with no `.field =`
 * designators, and most rows stop early: of this project's 116, twelve write
 * only a name and ninety-two write no ball. The game
 * reads `gTrainerClasses[c].money ?: 5` in `battle_script_commands.c` and
 * `gTrainerClasses[c].ball ?: BALL_POKE` in `trainer_util.c`, so a missing
 * money column means 5 and a missing ball column means a Poké Ball. A reader
 * that reported 0 for those would be reporting a number the game never uses,
 * and a writer that wanted to set the ball of a name-only row has to fill the
 * money column first, because C positional initialisers have no way to skip one.
 *
 * Editing follows this package's usual discipline: a plan holds
 * `{ path, before, after }`, `apply` refuses if the file moved since planning,
 * `invert` restores the exact bytes, and **no edit re-emits a row or the
 * table** — only the source span of a changed value is replaced, so the FRLG
 * block's aligned `=` column and the Emerald block's single spaces both survive
 * an edit to either.
 */

/* -------------------------------------------------------------------------- */
/* Where everything lives                                                      */
/* -------------------------------------------------------------------------- */

/** Relative to the project root, as every path in this module is. */
export const TRAINER_CLASS_TABLE_PATH = 'src/battle_main.c'
export const TRAINER_CLASS_TABLE_SYMBOL = 'gTrainerClasses'

/** The enum that decides which class constants exist at all. */
export const TRAINER_CLASS_ENUM_PATH = 'include/constants/trainers.h'
export const TRAINER_CLASS_ENUM_NAME = 'TrainerClassID'

/** Where `struct TrainerClass` states the width of each column. */
export const TRAINER_CLASS_STRUCT_PATH = 'include/data.h'
export const TRAINER_CLASS_STRUCT_NAME = 'TrainerClass'

/** Where the ball column's vocabulary is declared. */
export const POKEBALL_PATH = 'include/constants/pokeball.h'
export const POKEBALL_ENUM_NAME = 'PokeBall'

/** The byte table `preproc` compiles `_("...")` through. */
export const CHARMAP_PATH = 'charmap.txt'

/**
 * What the game substitutes for an omitted column.
 *
 * Not this module's opinion: `battle_script_commands.c` writes
 * `.money ?: 5` and `trainer_util.c` writes `.ball ?: BALL_POKE`. The table's
 * own header comment states the same two defaults, which is the closest thing
 * the project has to documentation for them.
 */
export const DEFAULT_TRAINER_CLASS_MONEY = 5
export const DEFAULT_TRAINER_CLASS_BALL = 'BALL_POKE'

/** Fallbacks used only when the struct or the enum cannot be read. */
const FALLBACK_NAME_CAPACITY = 13
const FALLBACK_MONEY_MAX = 255
const FALLBACK_MONEY_TYPE = 'u8'

const CLASS_CONSTANT = /^TRAINER_CLASS_[A-Z0-9_]*$/
const IDENTIFIER = /^[A-Za-z_]\w*$/
const INTEGER = /^[-+]?(?:\d+|0[xX][0-9a-fA-F]+)$/

export class TrainerClassError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TrainerClassError'
  }
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                     */
/* -------------------------------------------------------------------------- */

/** Which of the three columns a value belongs to. */
export type TrainerClassColumn = 'name' | 'money' | 'ball'

export interface TrainerClassRow {
  /** `TRAINER_CLASS_HIKER`, and how every other file refers to this class. */
  readonly constant: string
  /**
   * The enum value, which is the index a compiled `.party` file stores.
   *
   * Null when the table keys a row by something `enum TrainerClassID` does not
   * declare — which does not compile, and is worth surfacing rather than
   * silently numbering.
   */
  readonly id: number | null
  /** One-based line of the row in `battle_main.c`. */
  readonly line: number

  /** The name column exactly as written, macro and quotes included: `_("HIKER")`. */
  readonly nameText: string
  /** The literal inside it, `HIKER`; null when the column is not a string literal. */
  readonly name: string | null
  /**
   * Bytes the name compiles to, terminator excluded.
   *
   * `{PKMN}` is two bytes and `♂` is one, so this is not `name.length`. Null
   * when `charmap.txt` could not be read or does not cover a character in it.
   */
  readonly nameBytes: number | null

  /** The money column as written, or null when the row stops before it. */
  readonly moneyText: string | null
  /** Its value when it is a plain integer literal; null when absent or computed. */
  readonly money: number | null
  /** What the game multiplies by — `money ?: 5`. Null only when money is computed. */
  readonly effectiveMoney: number | null

  /** The ball column as written, or null when the row stops before it. */
  readonly ballText: string | null
  /** Its value when it is a bare identifier; null when absent or an expression. */
  readonly ball: string | null
  /** What the game throws — `ball ?: BALL_POKE`. Null only when ball is an expression. */
  readonly effectiveBall: string | null

  /**
   * Columns past the third.
   *
   * `struct TrainerClass` has three fields, so a fourth would not compile. Kept
   * rather than dropped because a reader that silently ignores text in the
   * source it is displaying is the failure this package keeps guarding against.
   */
  readonly extraColumns: readonly string[]

  /**
   * True when all three columns are plain values a routine edit can replace.
   *
   * False for the seven rows whose ball is a
   * `B_TRAINER_CLASS_POKE_BALLS >= GEN_8 ? ... : ...` ternary — Hiker, Beauty,
   * Leader, both Fishermen and both Breeders — and for anything else with
   * structure in it.
   */
  readonly canonical: boolean

  /** A `Class:` label a `.party` file can write to reach this constant. */
  readonly partyLabel: string
  /** Trainer ids whose `Class:` resolves here. Empty unless `countUsage`. */
  readonly trainers: readonly string[]
}

export interface TrainerClassTable {
  /** Absolute, as a writer will open it. */
  readonly path: string
  /** In enum order, with any row the enum does not declare appended. */
  readonly rows: readonly TrainerClassRow[]
  readonly byConstant: ReadonlyMap<string, TrainerClassRow>
  /** Every member of `enum TrainerClassID`, in order, `TRAINER_CLASS_COUNT` excluded. */
  readonly declared: readonly string[]
  /**
   * Declared classes the table has no row for.
   *
   * Legal C — the array is sized by `TRAINER_CLASS_COUNT` and the gaps zero-fill
   * — and it means a nameless class worth 5 and throwing a Poké Ball. Empty in
   * the project this was written against; a hack that adds a class to the enum
   * and forgets the row lands here.
   */
  readonly withoutRow: readonly string[]
  /** Rows keyed by a constant the enum does not declare. */
  readonly undeclared: readonly string[]
  /** `13`, from `u8 name[13]` — the terminator is one of the thirteen. */
  readonly nameCapacity: number
  /** `255`, from `u8 money`. */
  readonly moneyMax: number
  /** The C type that bound came from — `u8` — so a refusal can name it. */
  readonly moneyType: string
  /** Ball names `pokeball.h` declares, which is the ball column's whole vocabulary. */
  readonly balls: readonly string[]
  /** True when trainer usage was counted; the `trainers` lists are empty otherwise. */
  readonly countedUsage: boolean
  readonly notes: readonly string[]
}

export interface TrainerClassReadOptions {
  /** `battle_main.c`'s text, instead of reading it from disk. */
  readonly source?: string
  /**
   * Also read the `.party` files and fill in each row's `trainers`.
   *
   * Off by default because it is the expensive half: the four files hold ~1,500
   * trainers and parsing them costs seconds, while the table itself is a
   * hundred-odd lines. A panel that only lists classes should not pay for it.
   */
  readonly countUsage?: boolean
  /** Which `.party` files to count from; all four by default. */
  readonly usageFiles?: readonly PartyFileKey[]
}

/**
 * Reads every trainer class the project declares.
 *
 * The enum leads and the table follows, rather than the other way round: the
 * enum is what decides a class exists, and a class it declares with no row is a
 * real (if odd) state that a table-first reader would not be able to report.
 */
export function readTrainerClasses(
  rootPath: string,
  options: TrainerClassReadOptions = {}
): TrainerClassTable {
  const path = join(rootPath, TRAINER_CLASS_TABLE_PATH)
  const notes: string[] = []
  const source = options.source ?? readSource(path, TRAINER_CLASS_TABLE_PATH)

  const declared = readClassEnum(rootPath, notes)
  const layout = readStructLayout(rootPath, notes)
  const balls = readBallNames(rootPath, notes)
  const widths = readCharmapWidths(rootPath, notes)

  // Blanked once and threaded through: `readColumns` runs per row, and blanking
  // a 230 kB battle_main.c a hundred and sixteen times is most of a read.
  const blanked = blankComments(source)
  const entries = readDesignatedArray(source, TRAINER_CLASS_TABLE_SYMBOL)
  if (entries.size === 0) {
    throw new TrainerClassError(
      `${TRAINER_CLASS_TABLE_PATH} declares no ${TRAINER_CLASS_TABLE_SYMBOL} this reader can ` +
        `find. In expansion 1.17 it is a designated array of struct TrainerClass; a project that ` +
        `has moved or renamed it needs this module pointed at the new home.`
    )
  }

  const usage = options.countUsage === true ? countClassUsage(rootPath, options, notes) : null

  const order = [...declared.keys()]
  for (const key of entries.keys()) if (!declared.has(key)) order.push(key)

  const rows: TrainerClassRow[] = []
  const withoutRow: string[] = []
  const undeclared: string[] = []

  for (const constant of order) {
    const entry = entries.get(constant)
    if (!entry) {
      withoutRow.push(constant)
      continue
    }
    if (!declared.has(constant)) undeclared.push(constant)
    rows.push(
      buildRow(constant, declared.get(constant) ?? null, source, blanked, entry, widths, usage)
    )
  }

  if (withoutRow.length > 0) {
    notes.push(
      `${withoutRow.length} class(es) are declared in ${TRAINER_CLASS_ENUM_NAME} with no row in ` +
        `${TRAINER_CLASS_TABLE_SYMBOL} — ${withoutRow.join(', ')}. Those zero-fill: no name, ` +
        `money ${DEFAULT_TRAINER_CLASS_MONEY}, ${DEFAULT_TRAINER_CLASS_BALL}.`
    )
  }
  if (undeclared.length > 0) {
    notes.push(
      `${TRAINER_CLASS_TABLE_SYMBOL} keys ${undeclared.join(', ')}, which ${TRAINER_CLASS_ENUM_PATH} ` +
        `does not declare. That does not compile.`
    )
  }

  const overlong = rows.filter(
    (row) => row.nameBytes !== null && row.nameBytes > layout.nameCapacity - 1
  )
  if (overlong.length > 0) {
    notes.push(
      `${overlong.map((row) => row.constant).join(', ')} write a name that does not fit ` +
        `u8 name[${layout.nameCapacity}] with its terminator.`
    )
  }

  return {
    path,
    rows,
    byConstant: new Map(rows.map((row) => [row.constant, row])),
    declared: order.filter((constant) => declared.has(constant)),
    withoutRow,
    undeclared,
    nameCapacity: layout.nameCapacity,
    moneyMax: layout.moneyMax,
    moneyType: layout.moneyType,
    balls,
    countedUsage: usage !== null,
    notes
  }
}

/** The row a constant names, or null. Convenience over `byConstant`. */
export function findTrainerClass(
  table: TrainerClassTable,
  constant: string
): TrainerClassRow | null {
  return table.byConstant.get(constant) ?? null
}

/* -------------------------------------------------------------------------- */
/* Columns                                                                     */
/* -------------------------------------------------------------------------- */

interface Columns {
  /** Spans into the whole file, so a writer can splice by them directly. */
  readonly spans: readonly SourceSpan[]
  /** Where a fourth column would be inserted: just after the third's last byte. */
  readonly appendAt: number
}

/**
 * The comma-separated values inside a row's braces.
 *
 * `readDesignatedArray` hands back `{ _("HIKER"), 10, BALL_ULTRA }` — braces
 * included — so the braces are stripped here rather than in every caller. The
 * offsets returned index the *file*, which is what makes a splice possible
 * without re-emitting anything around it.
 */
function readColumns(
  source: string,
  blanked: string,
  entry: SourceSpan,
  constant: string
): Columns {
  const open = blanked.indexOf('{', entry.start)
  if (open === -1 || open >= entry.end) {
    throw new TrainerClassError(
      `${constant} is written ${collapse(entry.text)}, which is not a braced initialiser this ` +
        `module can take apart into name, money and ball`
    )
  }
  let close = entry.end - 1
  while (close > open && blanked[close] !== '}') close -= 1
  if (close <= open) {
    throw new TrainerClassError(
      `${constant}'s initialiser is not closed in ${TRAINER_CLASS_TABLE_PATH}`
    )
  }

  const body = source.slice(open + 1, close)
  const spans = splitTopLevel(body).map((part) => ({
    text: part.text,
    start: open + 1 + part.start,
    end: open + 1 + part.start + part.text.length
  }))

  return { spans, appendAt: spans.length > 0 ? spans[spans.length - 1].end : open + 1 }
}

function buildRow(
  constant: string,
  id: number | null,
  source: string,
  blanked: string,
  entry: SourceSpan,
  widths: ReadonlyMap<string, number> | null,
  usage: ReadonlyMap<string, string[]> | null
): TrainerClassRow {
  const columns = readColumns(source, blanked, entry, constant)
  const nameText = columns.spans[0]?.text ?? ''
  const moneyText = columns.spans[1]?.text ?? null
  const ballText = columns.spans[2]?.text ?? null

  const name = stringLiteralIn(nameText)
  const money = moneyText === null ? null : integerValue(moneyText)
  const ball = ballText !== null && IDENTIFIER.test(ballText) ? ballText : null

  return {
    constant,
    id,
    line: lineOf(source, entry.start),
    nameText,
    name,
    nameBytes: name === null || widths === null ? null : measureGameString(name, widths),
    moneyText,
    money,
    effectiveMoney: effectiveMoney(moneyText, money),
    ballText,
    ball,
    effectiveBall: effectiveBall(ballText, ball),
    extraColumns: columns.spans.slice(3).map((span) => span.text),
    canonical:
      name !== null &&
      (moneyText === null || money !== null) &&
      (ballText === null || ball !== null) &&
      columns.spans.length <= 3,
    partyLabel: trainerClassPartyLabel(constant),
    trainers: usage?.get(constant) ?? []
  }
}

/**
 * What the game multiplies by.
 *
 * `?: 5` fires on zero as well as on absence, so a row that writes 0 pays the
 * same as one that stops after its name — which is why this is not
 * `money ?? DEFAULT`. Null means the column is an expression nobody evaluated.
 */
function effectiveMoney(moneyText: string | null, money: number | null): number | null {
  if (moneyText === null) return DEFAULT_TRAINER_CLASS_MONEY
  if (money === null) return null
  return money === 0 ? DEFAULT_TRAINER_CLASS_MONEY : money
}

/**
 * What the game throws.
 *
 * `BALL_STRANGE` is 0 in `pokeball.h`, so writing it is indistinguishable from
 * leaving the column out and `?: BALL_POKE` turns both into a Poké Ball.
 */
function effectiveBall(ballText: string | null, ball: string | null): string | null {
  if (ballText === null) return DEFAULT_TRAINER_CLASS_BALL
  if (ball === null) return null
  return ball === 'BALL_STRANGE' ? DEFAULT_TRAINER_CLASS_BALL : ball
}

/* -------------------------------------------------------------------------- */
/* Writing                                                                     */
/* -------------------------------------------------------------------------- */

export interface TrainerClassChanges {
  /**
   * The display name, without the `_("...")` around it — `HIKER`.
   *
   * The macro form of the column is preserved rather than chosen: a row written
   * `_("HIKER")` keeps its `_()`, and one written `"HIKER"` keeps its bare
   * literal. Which of the two a project uses is the project's business.
   */
  readonly name?: string
  /** The prize-money multiplier, 0–255. The game multiplies `4 * level * this`. */
  readonly money?: number
  /** A ball constant `pokeball.h` declares — `BALL_ULTRA`. */
  readonly ball?: string
}

export interface TrainerClassChange {
  readonly constant: string
  readonly column: TrainerClassColumn
  /** Empty when the column did not exist and this edit added it. */
  readonly before: string
  readonly after: string
  /** One-based line of the value in `battle_main.c`. */
  readonly line: number
}

export interface TrainerClassWritePlan {
  /** Absolute, as `applyTrainerClassWrite` will open it. */
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  /** True when the edit made no difference, so nothing needs writing. */
  readonly unchanged: boolean
  /**
   * False when the row was not three plain values.
   *
   * Not a warning about this write — only the columns that change are replaced
   * — but the answer a panel needs before it shows three plain input boxes for
   * a row whose ball is a build-time ternary.
   */
  readonly wasCanonical: boolean
  readonly changes: readonly TrainerClassChange[]
  /** Observations that do not stop the write. */
  readonly notes: readonly string[]
}

export interface TrainerClassWriteOptions {
  /** `battle_main.c`'s text, for composing two plans without touching disk between. */
  readonly source?: string
  /**
   * Overwrite a column whose current value is an expression the build resolves.
   *
   * Seven rows here write
   * `B_TRAINER_CLASS_POKE_BALLS >= GEN_8 ? BALL_ULTRA : BALL_POKE`. Replacing
   * that with `BALL_ULTRA` is not "setting the ball" — it deletes a
   * configuration switch the author put there and changes what one of two
   * builds produces, silently. So it is refused by default and this is the
   * caller saying they know.
   */
  readonly replaceConditionalValues?: boolean
  /** Pre-read table, when the caller already has one. */
  readonly table?: TrainerClassTable
}

/**
 * Prepares a rewrite of one class, without performing it.
 *
 * Each replacement is the span of one value inside the braces; the row's
 * spacing, its neighbours and the comments around it do not move. The one case
 * that inserts rather than replaces is a truncated row — setting the ball of
 * `{ _("TEAM AQUA") }` has to write a money column too, because C positional
 * initialisers cannot skip one — and it appends inside the existing braces.
 */
export function planTrainerClassEdit(
  rootPath: string,
  constant: string,
  changes: TrainerClassChanges,
  options: TrainerClassWriteOptions = {}
): TrainerClassWritePlan {
  if (changes.name === undefined && changes.money === undefined && changes.ball === undefined) {
    throw new TrainerClassError(
      'A trainer class edit has to change the name, the money, or the ball. There is no music ' +
        'column: struct TrainerClass is { name, money, ball }, and encounter music is a per-' +
        'trainer field in the .party files.'
    )
  }

  const path = join(rootPath, TRAINER_CLASS_TABLE_PATH)
  const before = options.source ?? readSource(path, TRAINER_CLASS_TABLE_PATH)
  const table = options.table ?? readTrainerClasses(rootPath, { source: before })
  const notes: string[] = []

  requireDeclaredClass(constant, table)

  const entry = readDesignatedArray(before, TRAINER_CLASS_TABLE_SYMBOL).get(constant)
  if (!entry) {
    throw new TrainerClassError(
      `${TRAINER_CLASS_ENUM_PATH} declares ${constant}, but ${TRAINER_CLASS_TABLE_SYMBOL} has no ` +
        `row for it, so there is no name, money or ball in the source to change — the array ` +
        `zero-fills that slot. Adding the row is a different edit from rewriting one.`
    )
  }

  const columns = readColumns(before, blankComments(before), entry, constant)
  // `[X] = {}` is legal C and reads fine — a nameless class — but there is no
  // name span to replace and no first column to append after, so every branch
  // below would be operating on a row that is not there.
  if (columns.spans.length === 0) {
    throw new TrainerClassError(
      `${constant}'s initialiser is empty, so it has no name column to rewrite and nothing for a ` +
        `money or ball column to follow. Writing the row from nothing is a different edit.`
    )
  }
  const row = table.byConstant.get(constant)
  const replacements: Replacement[] = []
  const additions: { column: TrainerClassColumn; text: string }[] = []

  if (changes.name !== undefined) {
    const widths = readCharmapWidths(rootPath, notes)
    const text = renderName(changes.name, columns.spans[0], table, widths, notes)
    replacements.push(replace(before, constant, 'name', columns.spans[0], text))
  }

  if (changes.money !== undefined) {
    const text = renderMoney(changes.money, table, notes)
    const span = columns.spans[1]
    if (span) {
      requireReplaceable(constant, 'money', span, options)
      replacements.push(replace(before, constant, 'money', span, text))
    } else {
      additions.push({ column: 'money', text })
      notes.push(`${constant} had no money column; one was added inside its braces.`)
    }
  }

  if (changes.ball !== undefined) {
    const text = requireBallConstant(changes.ball, table)
    const span = columns.spans[2]
    if (span) {
      requireReplaceable(constant, 'ball', span, options)
      replacements.push(replace(before, constant, 'ball', span, text))
    } else {
      if (!columns.spans[1] && changes.money === undefined) {
        // Positional initialisers cannot skip a column, so the money the row
        // was already getting from `?: 5` has to be written down before a ball
        // can follow it. `5` and an absent column mean the same number.
        additions.push({ column: 'money', text: String(DEFAULT_TRAINER_CLASS_MONEY) })
        notes.push(
          `${constant} had neither column, so money was written as ` +
            `${DEFAULT_TRAINER_CLASS_MONEY} — what the game was already using for it — to give ` +
            `the ball a position to sit in.`
        )
      }
      additions.push({ column: 'ball', text })
      notes.push(`${constant} had no ball column; one was added inside its braces.`)
    }
    if (text === 'BALL_STRANGE') {
      notes.push(
        `BALL_STRANGE is 0 and the game reads .ball ?: ${DEFAULT_TRAINER_CLASS_BALL}, so this ` +
          `class will still throw a Poké Ball.`
      )
    }
  }

  const appended = additions.map((addition) => `, ${addition.text}`).join('')
  const after = splice(
    before,
    replacements,
    appended === '' ? null : { at: columns.appendAt, text: appended }
  )
  verifyOnlyThisRowChanged(before, after, constant)

  if (row && !row.canonical) {
    notes.push(
      `${constant} is written ${collapse(entry.text)}, which is not three plain values. Only the ` +
        `columns this edit changes were rewritten.`
    )
  }
  if (row && row.extraColumns.length > 0) {
    notes.push(
      `${constant} has ${row.extraColumns.length} column(s) past the third — ` +
        `${row.extraColumns.join(', ')} — and struct TrainerClass has three fields.`
    )
  }

  const changeList: TrainerClassChange[] = [
    ...replacements.map((item) => ({
      constant,
      column: item.column,
      before: item.before,
      after: item.after,
      line: item.line
    })),
    // An added column has no `before`: the row stopped short of it and the game
    // was reading a default.
    ...additions.map((addition) => ({
      constant,
      column: addition.column,
      before: '',
      after: addition.text,
      line: lineOf(before, columns.appendAt)
    }))
  ]

  return {
    path,
    before,
    after,
    reason: reasonFor(constant, changes),
    unchanged: after === before,
    wasCanonical: row?.canonical ?? false,
    changes: changeList,
    notes
  }
}

export function applyTrainerClassWrite(plan: TrainerClassWritePlan): void {
  if (plan.unchanged) return

  // Refuse if the file moved under us since planning, rather than clobbering
  // somebody else's edit — the precondition every writer in this package holds.
  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new TrainerClassError(
      `${plan.path} changed since this edit was planned; re-read the trainer classes and try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

export function invertTrainerClassWrite(plan: TrainerClassWritePlan): TrainerClassWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    wasCanonical: plan.wasCanonical,
    changes: plan.changes.map((change) => ({
      constant: change.constant,
      column: change.column,
      before: change.after,
      after: change.before,
      line: change.line
    })),
    notes: []
  }
}

/* -------------------------------------------------------------------------- */
/* Validating one value                                                        */
/* -------------------------------------------------------------------------- */

interface Replacement extends TrainerClassChange {
  readonly start: number
  readonly end: number
}

function replace(
  source: string,
  constant: string,
  column: TrainerClassColumn,
  span: SourceSpan,
  text: string
): Replacement {
  return {
    constant,
    column,
    before: span.text,
    after: text,
    line: lineOf(source, span.start),
    start: span.start,
    end: span.end
  }
}

function requireDeclaredClass(constant: string, table: TrainerClassTable): void {
  if (!IDENTIFIER.test(constant)) {
    throw new TrainerClassError(
      `A trainer class is a preprocessor name, so it must be an identifier, not ` +
        `${JSON.stringify(constant)}`
    )
  }
  if (table.declared.includes(constant)) return
  // With the enum unreadable the table itself is the only vocabulary there is;
  // refusing every class because a header moved would be worse than trusting
  // the rows, and `readTrainerClasses` has already said so in its notes.
  if (table.declared.length === 0 && table.byConstant.has(constant)) return

  if (!CLASS_CONSTANT.test(constant)) {
    const guess = trainerClassConstantFor(constant)
    throw new TrainerClassError(
      `${constant} is not a class constant; every member of ${TRAINER_CLASS_ENUM_NAME} is ` +
        `TRAINER_CLASS_*` +
        (table.declared.includes(guess) ? `. Did you mean ${guess}?` : '')
    )
  }
  throw new TrainerClassError(
    `${TRAINER_CLASS_ENUM_PATH} declares no ${constant}. Its ${TRAINER_CLASS_ENUM_NAME} has ` +
      `${table.declared.length} members${nearest(constant, table.declared)}`
  )
}

/**
 * Turns a display name into the column text, checking it against `u8 name[13]`.
 *
 * The length check is the reason this is not a string concatenation. Thirteen
 * bytes of text plus a terminator does not fit in thirteen, and the compiler's
 * complaint about it — `initializer-string for array of chars is too long` —
 * arrives an hour later at the end of a build, naming a line in a generated
 * file. Measuring against `charmap.txt` catches it here, and counts `{PKMN}` as
 * the two bytes it compiles to rather than as six characters.
 */
function renderName(
  name: string,
  span: SourceSpan,
  table: TrainerClassTable,
  widths: ReadonlyMap<string, number> | null,
  notes: string[]
): string {
  if (name.includes('"')) {
    throw new TrainerClassError(
      `A trainer class name cannot contain a double quote; ${JSON.stringify(name)} would end the ` +
        `string literal early`
    )
  }
  if (name.includes('\\')) {
    throw new TrainerClassError(
      `A trainer class name cannot contain a backslash; ${JSON.stringify(name)} would be read as ` +
        `an escape by preproc and this module has no way to measure what it compiles to`
    )
  }

  if (widths) {
    const bytes = measureGameString(name, widths)
    if (bytes === null) {
      throw new TrainerClassError(
        `${CHARMAP_PATH} has no entry for ${JSON.stringify(firstUnmapped(name, widths))} in ` +
          `${JSON.stringify(name)}, so preproc cannot compile it`
      )
    }
    if (bytes > table.nameCapacity - 1) {
      throw new TrainerClassError(
        `${JSON.stringify(name)} is ${bytes} bytes and struct TrainerClass declares ` +
          `u8 name[${table.nameCapacity}], which has to hold the terminator too — ` +
          `${table.nameCapacity - 1} bytes at most`
      )
    }
    if (bytes !== [...name].length) {
      notes.push(
        `${JSON.stringify(name)} compiles to ${bytes} bytes, not ${[...name].length}; ` +
          `${CHARMAP_PATH} gives some of its characters more than one.`
      )
    }
  }

  // Preserve the macro the row already uses rather than picking one.
  return /^_\s*\(/.test(span.text) ? `_("${name}")` : `"${name}"`
}

function renderMoney(money: number, table: TrainerClassTable, notes: string[]): string {
  if (!Number.isInteger(money)) {
    throw new TrainerClassError(`A prize money multiplier is a whole number, not ${money}`)
  }
  if (money < 0 || money > table.moneyMax) {
    throw new TrainerClassError(
      `${money} does not fit the money column; struct TrainerClass declares it ` +
        `${table.moneyType}, so 0–${table.moneyMax}`
    )
  }
  if (money === 0) {
    notes.push(
      `battle_script_commands.c reads .money ?: ${DEFAULT_TRAINER_CLASS_MONEY}, so 0 pays out as ` +
        `${DEFAULT_TRAINER_CLASS_MONEY}, not as nothing.`
    )
  }
  return String(money)
}

function requireBallConstant(ball: string, table: TrainerClassTable): string {
  const wanted = ball.trim()
  if (!IDENTIFIER.test(wanted)) {
    throw new TrainerClassError(
      `The ball column takes a constant, not ${JSON.stringify(ball)}. A number would compile and ` +
        `would delete the project's own vocabulary from a hand-maintained file.`
    )
  }
  if (table.balls.includes(wanted)) return wanted
  throw new TrainerClassError(
    `${POKEBALL_PATH} declares no ${wanted}. It declares ${table.balls.length} ball names` +
      `${nearest(wanted, table.balls)}`
  )
}

/**
 * Refuses to overwrite a value the build computes.
 *
 * `data-table-write.ts` records why at length: a plain set over
 * `B_TRAINER_CLASS_POKE_BALLS >= GEN_8 ? BALL_ULTRA : BALL_POKE` reads as
 * "setting the ball" and is actually deleting a switch that decides what one of
 * two builds produces. The refusal quotes the expression so the caller can see
 * what they were about to lose.
 */
function requireReplaceable(
  constant: string,
  column: TrainerClassColumn,
  span: SourceSpan,
  options: TrainerClassWriteOptions
): void {
  if (options.replaceConditionalValues === true) return
  const plain = column === 'money' ? INTEGER.test(span.text) : IDENTIFIER.test(span.text)
  if (plain) return
  throw new TrainerClassError(
    `${constant}'s ${column} is written ${collapse(span.text)}, which the build evaluates rather ` +
      `than a value this module can safely overwrite. Pass replaceConditionalValues to replace ` +
      `it anyway, knowing the conditional goes with it.`
  )
}

/* -------------------------------------------------------------------------- */
/* Splicing, and proving nothing else moved                                    */
/* -------------------------------------------------------------------------- */

function splice(
  source: string,
  replacements: readonly Replacement[],
  append: { at: number; text: string } | null
): string {
  const edits: { start: number; end: number; text: string }[] = replacements.map((item) => ({
    start: item.start,
    end: item.end,
    text: item.after
  }))
  if (append) edits.push({ start: append.at, end: append.at, text: append.text })
  edits.sort((a, b) => a.start - b.start)

  let out = ''
  let cursor = 0
  for (const edit of edits) {
    out += source.slice(cursor, edit.start) + edit.text
    cursor = edit.end
  }
  return out + source.slice(cursor)
}

/**
 * Asserts the file still holds the same rows, and that only this one differs.
 *
 * A statement about the bytes written rather than a judgement about the data,
 * which is the only kind of check available here: the module has no way to know
 * whether `BALL_DIVE` suits a Hiker, but it can know that Hiker's neighbours
 * were not touched and that no row appeared or vanished.
 */
function verifyOnlyThisRowChanged(before: string, after: string, constant: string): void {
  const oldRows = readDesignatedArray(before, TRAINER_CLASS_TABLE_SYMBOL)
  const newRows = readDesignatedArray(after, TRAINER_CLASS_TABLE_SYMBOL)

  if (oldRows.size !== newRows.size) {
    throw new TrainerClassError(
      `Editing ${constant} changed ${TRAINER_CLASS_TABLE_SYMBOL} from ${oldRows.size} rows to ` +
        `${newRows.size}; the edit was not written`
    )
  }
  for (const [key, span] of oldRows) {
    const updated = newRows.get(key)
    if (!updated) {
      throw new TrainerClassError(
        `Editing ${constant} removed ${key} from ${TRAINER_CLASS_TABLE_SYMBOL}; the edit was not ` +
          `written`
      )
    }
    if (key !== constant && updated.text !== span.text) {
      throw new TrainerClassError(
        `Editing ${constant} also changed ${key}, from ${collapse(span.text)} to ` +
          `${collapse(updated.text)}; the edit was not written`
      )
    }
  }
}

/* -------------------------------------------------------------------------- */
/* The three files the table is only meaningful against                        */
/* -------------------------------------------------------------------------- */

/** `enum TrainerClassID` in declaration order, `TRAINER_CLASS_COUNT` dropped. */
function readClassEnum(rootPath: string, notes: string[]): Map<string, number> {
  const members = new Map<string, number>()
  const source = tryRead(join(rootPath, TRAINER_CLASS_ENUM_PATH))
  if (source === null) {
    notes.push(
      `${TRAINER_CLASS_ENUM_PATH} could not be read, so every row was taken on trust rather than ` +
        `checked against ${TRAINER_CLASS_ENUM_NAME}.`
    )
    return members
  }

  for (const [name, value] of readEnum(source, TRAINER_CLASS_ENUM_NAME)) {
    // The count sentinel is not a class; a panel that listed it would offer an
    // editor for a row the array does not have.
    if (name === 'TRAINER_CLASS_COUNT') continue
    members.set(name, value)
  }
  if (members.size === 0) {
    notes.push(
      `${TRAINER_CLASS_ENUM_PATH} declares no enum ${TRAINER_CLASS_ENUM_NAME} this reader can ` +
        `read, so the class list is whatever ${TRAINER_CLASS_TABLE_SYMBOL} happens to key.`
    )
  }
  return members
}

/**
 * Reads `enum NAME { A, B = 3, C }` into names and values.
 *
 * Implicit numbering is honoured and an explicit `= <integer>` overrides it. An
 * explicit value that is an *expression* stops the numbering rather than
 * guessing past it: a wrong class id is a wrong sprite and a wrong name in
 * battle, and nothing complains.
 */
function readEnum(source: string, name: string): Map<string, number> {
  const members = new Map<string, number>()
  const blanked = blankComments(source)
  const head = new RegExp(`\\benum\\s+${name}\\s*\\{`).exec(blanked)
  if (!head) return members

  const open = head.index + head[0].length - 1
  const close = blanked.indexOf('}', open)
  if (close === -1) return members

  let next = 0
  for (const part of splitTopLevel(blanked.slice(open + 1, close))) {
    const match = /^([A-Za-z_]\w*)\s*(?:=\s*([\s\S]+))?$/.exec(part.text.trim())
    if (!match) continue
    if (match[2] !== undefined) {
      const explicit = integerValue(match[2].trim())
      if (explicit === null) return members
      next = explicit
    }
    members.set(match[1], next)
    next += 1
  }
  return members
}

interface StructLayout {
  readonly nameCapacity: number
  readonly moneyMax: number
  readonly moneyType: string
}

/**
 * The column widths, from `struct TrainerClass` rather than from memory.
 *
 * Hardcoding 13 and 255 would be right today and silently wrong the day the
 * user widens the name to fit a longer class, which is exactly the kind of edit
 * a hack makes. The struct is three lines and reading it is cheap.
 */
function readStructLayout(rootPath: string, notes: string[]): StructLayout {
  const source = tryRead(join(rootPath, TRAINER_CLASS_STRUCT_PATH))
  const body = source
    ? new RegExp(`\\bstruct\\s+${TRAINER_CLASS_STRUCT_NAME}\\s*\\{([^}]*)\\}`).exec(
        blankComments(source)
      )?.[1]
    : undefined

  if (body === undefined) {
    notes.push(
      `${TRAINER_CLASS_STRUCT_PATH} declares no struct ${TRAINER_CLASS_STRUCT_NAME} this reader ` +
        `can find, so names were checked against ${FALLBACK_NAME_CAPACITY} bytes and money ` +
        `against ${FALLBACK_MONEY_MAX} — expansion 1.17's values, not this project's.`
    )
    return {
      nameCapacity: FALLBACK_NAME_CAPACITY,
      moneyMax: FALLBACK_MONEY_MAX,
      moneyType: FALLBACK_MONEY_TYPE
    }
  }

  const capacity = /\bname\s*\[\s*(\d+)\s*\]/.exec(body)
  const moneyType = /\b(u8|u16|u32|s8|s16|s32)\s+money\s*[;:]/.exec(body)
  const maxima: Readonly<Record<string, number>> = {
    u8: 255,
    u16: 65535,
    u32: 4294967295,
    s8: 127,
    s16: 32767,
    s32: 2147483647
  }

  return {
    nameCapacity: capacity ? Number.parseInt(capacity[1], 10) : FALLBACK_NAME_CAPACITY,
    moneyMax: moneyType ? maxima[moneyType[1]] : FALLBACK_MONEY_MAX,
    moneyType: moneyType ? moneyType[1] : FALLBACK_MONEY_TYPE
  }
}

/** Every ball name `pokeball.h` declares — the enum plus its `#define`s. */
function readBallNames(rootPath: string, notes: string[]): string[] {
  const source = tryRead(join(rootPath, POKEBALL_PATH))
  if (source === null) {
    notes.push(`${POKEBALL_PATH} could not be read, so a ball name cannot be checked.`)
    return []
  }
  const blanked = blankComments(source)
  const names = [...readEnum(blanked, POKEBALL_ENUM_NAME).keys()].filter(
    // A count sentinel is not a ball. `BALL_RANDOM` is a `#define` on top of it
    // and is kept: `trainer_util.c` accepts it.
    (name) => name !== 'POKEBALL_COUNT'
  )
  for (const match of blanked.matchAll(/^[ \t]*#[ \t]*define[ \t]+(BALL_\w+)/gm)) {
    if (!names.includes(match[1])) names.push(match[1])
  }
  return names
}

/* -------------------------------------------------------------------------- */
/* Measuring a name the way preproc will                                       */
/* -------------------------------------------------------------------------- */

/**
 * `charmap.txt` as a width table: one entry per character or `{PLACEHOLDER}`.
 *
 * Widths, not byte values, because that is the only question this module asks
 * of it. Most entries are one byte; `{PKMN}` is `53 54` and every `{STR_VAR_n}`
 * is `FD nn`, so a name's length in characters is not its length in the array.
 */
export function readCharmapWidths(
  rootPath: string,
  notes: string[] = []
): ReadonlyMap<string, number> | null {
  const source = tryRead(join(rootPath, CHARMAP_PATH))
  if (source === null) {
    notes.push(`${CHARMAP_PATH} could not be read, so class names were not measured in bytes.`)
    return null
  }

  const widths = new Map<string, number>()
  // Two shapes: `'x' = HH` for a literal character and `NAME = HH HH` for a
  // placeholder. `@` opens a comment, and the apostrophe is written `'\''`.
  const line = /^[ \t]*(?:'(\\?.)'|([A-Za-z_]\w*))[ \t]*=[ \t]*((?:[0-9A-Fa-f]{2}[ \t]*)+)/gm
  for (const match of source.matchAll(line)) {
    const key = match[1] !== undefined ? match[1].replace(/^\\/, '') : match[2]
    const bytes = match[3].trim().split(/[ \t]+/).length
    // First definition wins: the file's Hiragana block reuses byte values under
    // different characters, and nothing there should redefine an ASCII width.
    if (!widths.has(key)) widths.set(key, bytes)
  }

  return widths
}

/**
 * How many bytes `_("...")` compiles this text to, terminator excluded.
 *
 * Null when the charmap has no entry for something in it, which is preproc's
 * own failure and is worth reporting as "this will not compile" rather than as
 * a guess at a length.
 */
export function measureGameString(
  text: string,
  widths: ReadonlyMap<string, number>
): number | null {
  let bytes = 0
  let index = 0

  while (index < text.length) {
    if (text[index] === '{') {
      const close = text.indexOf('}', index)
      if (close !== -1) {
        const width = widths.get(text.slice(index + 1, close))
        if (width === undefined) return null
        bytes += width
        index = close + 1
        continue
      }
    }
    // Iterated by code point so an astral character is one lookup, not two.
    const character = String.fromCodePoint(text.codePointAt(index) as number)
    const width = widths.get(character)
    if (width === undefined) return null
    bytes += width
    index += character.length
  }

  return bytes
}

function firstUnmapped(text: string, widths: ReadonlyMap<string, number>): string {
  let index = 0
  while (index < text.length) {
    if (text[index] === '{') {
      const close = text.indexOf('}', index)
      if (close !== -1) {
        const key = text.slice(index + 1, close)
        if (!widths.has(key)) return `{${key}}`
        index = close + 1
        continue
      }
    }
    const character = String.fromCodePoint(text.codePointAt(index) as number)
    if (!widths.has(character)) return character
    index += character.length
  }
  return ''
}

/* -------------------------------------------------------------------------- */
/* The bridge to the .party files                                              */
/* -------------------------------------------------------------------------- */

/**
 * The constant a `.party` file's `Class:` label compiles to.
 *
 * `trainerproc`'s `fprint_constant`, character for character: letters upper-
 * cased, digits kept, apostrophes dropped, everything else becomes `_`, and the
 * `TRAINER_CLASS_` prefix added unless the label already carries it. That is
 * why `Class: Swimmer M` and `Class: TRAINER_CLASS_SWIMMER_M` are the same
 * class, and why counting usage by string equality on the label would
 * undercount.
 */
export function trainerClassConstantFor(label: string): string {
  const trimmed = label.trim()
  if (trimmed === '') return 'TRAINER_CLASS_NONE'

  let body = ''
  for (const character of trimmed) {
    if (/[A-Z0-9]/.test(character)) body += character
    else if (/[a-z]/.test(character)) body += character.toUpperCase()
    else if (character === "'") continue
    else body += '_'
  }
  return body.startsWith('TRAINER_CLASS_') ? body : `TRAINER_CLASS_${body}`
}

/**
 * A `Class:` label that reaches this constant.
 *
 * Title case over the underscores, which is the style the project's own
 * `.party` files are written in — `Swimmer M`, `Team Rocket Frlg`. Where the
 * round trip does not hold the constant itself is returned, because
 * `trainerproc` accepts that spelling too and a label that resolves elsewhere
 * would be worse than an ugly one.
 */
export function trainerClassPartyLabel(constant: string): string {
  const stem = constant.replace(/^TRAINER_CLASS_/, '')
  const label = stem
    .split('_')
    .map((word) => (word === '' ? '' : word[0] + word.slice(1).toLowerCase()))
    .join(' ')
  return trainerClassConstantFor(label) === constant ? label : constant
}

function countClassUsage(
  rootPath: string,
  options: TrainerClassReadOptions,
  notes: string[]
): Map<string, string[]> {
  const usage = new Map<string, string[]>()
  const keys = options.usageFiles ?? (Object.keys(PARTY_FILES) as PartyFileKey[])

  for (const key of keys) {
    const relative = PARTY_FILES[key]
    let trainers: readonly { id: string; trainerClass: string | null }[]
    try {
      trainers = readPartyFile(rootPath, relative).trainers
    } catch (cause) {
      notes.push(
        `${relative} could not be read (${(cause as Error).message}), so its trainers are missing ` +
          `from the usage counts.`
      )
      continue
    }
    for (const trainer of trainers) {
      // A trainer with no `Class:` gets TRAINER_CLASS_PKMN_TRAINER_1 from
      // trainerproc, per the format's own documentation in trainers.party.
      const constant =
        trainer.trainerClass === null
          ? 'TRAINER_CLASS_PKMN_TRAINER_1'
          : trainerClassConstantFor(trainer.trainerClass)
      const list = usage.get(constant)
      if (list) list.push(trainer.id)
      else usage.set(constant, [trainer.id])
    }
  }

  return usage
}

/* -------------------------------------------------------------------------- */
/* Small shared helpers                                                        */
/* -------------------------------------------------------------------------- */

function readSource(path: string, relative: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch (cause) {
    throw new TrainerClassError(`Could not read ${relative}: ${(cause as Error).message}`)
  }
}

function tryRead(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** The literal inside `_("X")` or `"X"`, or null when the text is neither. */
function stringLiteralIn(text: string): string | null {
  const match = /^(?:_\s*\(\s*)?"((?:[^"\\]|\\.)*)"\s*\)?$/.exec(text.trim())
  return match ? match[1] : null
}

function integerValue(text: string): number | null {
  const trimmed = text.trim()
  if (!INTEGER.test(trimmed)) return null
  return /^[-+]?0[xX]/.test(trimmed)
    ? Number.parseInt(trimmed.replace(/^\+/, ''), 16)
    : Number.parseInt(trimmed, 10)
}

function lineOf(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === '\n') line += 1
  }
  return line
}

/** For an error message: one line, quoted, and short enough to read. */
function collapse(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return JSON.stringify(single.length > 90 ? `${single.slice(0, 87)}...` : single)
}

/**
 * A "did you mean" clause, or nothing.
 *
 * Only offered for a candidate sharing a real prefix with what was asked for.
 * A refusal that guesses wildly is worse than one that just says no.
 */
function nearest(wanted: string, candidates: readonly string[]): string {
  let best: string | null = null
  let bestShared = 0
  for (const candidate of candidates) {
    let shared = 0
    while (
      shared < wanted.length &&
      shared < candidate.length &&
      wanted[shared] === candidate[shared]
    ) {
      shared += 1
    }
    if (shared > bestShared) {
      bestShared = shared
      best = candidate
    }
  }
  return best !== null && bestShared >= wanted.length - 4 && bestShared > 4
    ? `; the closest it declares is ${best}`
    : ''
}

function reasonFor(constant: string, changes: TrainerClassChanges): string {
  const parts: string[] = []
  if (changes.name !== undefined) parts.push(`name to ${JSON.stringify(changes.name)}`)
  if (changes.money !== undefined) parts.push(`money to ${changes.money}`)
  if (changes.ball !== undefined) parts.push(`ball to ${changes.ball}`)
  return `Set ${constant}'s ${parts.join(', ')}`
}
