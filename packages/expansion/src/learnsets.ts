import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { blankComments, splitTopLevel } from './c-reader'
import {
  addLevelUpMove,
  planLearnsetWrite,
  readLevelUpSelection,
  readSpeciesLearnset,
  removeLevelUpMove,
  setLevelUpMoveLevel,
  type LearnsetEdit
} from './learnset-write'
import { loadSymbolRegistry, resolve, type SymbolRegistry } from './symbols'

/**
 * A species' level-up learnset and its evolutions, as **rows** a project can
 * edit, addressed by the numeric ids the ROM's own species editor speaks.
 *
 * ## The rule this module sets, for every table-valued field after it
 *
 * **A table-valued field is edited as rows, and written back as the macro list
 * the file already uses. It is never shown as macro text in a box, and it is
 * never refused the way a computed scalar is.**
 *
 * `project-table-reader.ts` refuses `.genderRatio = PERCENT_FEMALE(12.5)` for
 * edit, and it is right to: that is one number the build computes from an
 * expression, and putting `12` in the box would state a value the game
 * disagrees with. `.evolutions = EVOLUTION({EVO_LEVEL, 16, SPECIES_IVYSAUR})`
 * looks like the same shape and is the opposite case. It is not a scalar with
 * a hidden value — it is a *list*, every element of which is already three
 * plain values, and the editor has had a control for exactly that list since
 * the ROM side was built. The same goes for `sBulbasaurLevelUpLearnset[]`.
 * So the test is not "is this written as a macro" but "does the macro stand
 * for one computed value, or for a table of stated ones". A table gets rows.
 *
 * Two consequences worth stating, because the next lane will meet both:
 *
 * - **Rows are spliced, not re-emitted.** A row the edit did not change keeps
 *   its own source text, comments, conditions and all. Only the changed rows
 *   are rewritten, so `git diff` shows the edit and nothing else — and a
 *   `CONDITIONS({IF_MIN_FRIENDSHIP, …})` tail this contract has no field for
 *   survives a change to the level beside it.
 * - **What cannot be spliced is refused in a sentence, not guessed.** Several
 *   of this project's evolution lists put `#if P_GEN_4_CROSS_EVOS` *inside*
 *   the macro's arguments; adding or removing a row there would have to
 *   re-emit the list and would drop the arms. That is refused with the reason,
 *   which is the same courtesy the scalar refusal already pays.
 *
 * ## Two things measured on the hack, either of which is easy to assume wrong
 *
 * **A level-up edit does not land in `gen_1.h`.** The nine
 * `level_up_learnsets/gen_N.h` files are not nine slices of the dex; each one
 * declares *every* learnset as that generation's games had it, and
 * `src/pokemon.c` includes exactly one of them through a `P_LVL_UP_LEARNSETS`
 * chain. Editing Bulbasaur in `gen_1.h` because Bulbasaur is a Kanto species
 * changes nothing the built ROM contains. `learnset-write.ts` worked this out
 * first and owns the reading and the line splicing here; this module only
 * converts between its move *names* and the editor's move *numbers*.
 *
 * **Move ids run past the contract's `0x1ff`.** That cap is the ROM's nine-bit
 * move field. This project declares 956 moves and 5,299 of its 9,936 learnset
 * arrays name at least one above 511, so a project read hands them back as
 * they are and the project's own edit request is parsed with the cap widened
 * to sixteen bits. Refusing instead would put over half the dex out of reach
 * of a card that can plainly show it.
 */

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

/** One level-up row: the level, and the move as the editor numbers it. */
export interface LearnsetRow {
  readonly level: number
  readonly move: number
}

/** Another species pointing at the same array. `id` is its numeric species id. */
export interface LearnsetSharer {
  readonly id: string
  readonly describedBy: string
}

export interface ProjectLearnsetView {
  readonly species: number
  /** `sBulbasaurLevelUpLearnset`, or null where the entry names none. */
  readonly symbol: string | null
  readonly entries: readonly LearnsetRow[]
  /** Every species naming this array, this one included, as the ROM reports it. */
  readonly sharedWith: readonly LearnsetSharer[]
  readonly notes: readonly string[]
}

/** One evolution row. `parameter` means whatever the method says it means. */
export interface EvolutionRow {
  readonly method: number
  readonly parameter: number
  readonly target: number
}

export interface ProjectEvolutionView {
  readonly species: number
  readonly slotCount: number
  /** `EVO_*` in enum order, so the index is the method's value. */
  readonly methodLabels: readonly string[]
  readonly slots: readonly EvolutionRow[]
  readonly notes: readonly string[]
}

/**
 * One file rewrite.
 *
 * Structurally a `MapWritePlan`, which is what makes it a `ProjectWritePlan`
 * the session can stage, apply, invert and undo with no new case: the
 * operation genuinely is the map writer's — compare the file to the bytes the
 * plan was made against, refuse if it moved, write the rest.
 */
export interface SpeciesTableWritePlan {
  /** Absolute, as the writer will open it. */
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly unchanged: boolean
  readonly wasCanonical: boolean
  /** Observations that do not stop the write. */
  readonly notes: readonly string[]
}

const SPECIES_DIRECTORY = 'src/data/pokemon/species_info'
const LEVEL_UP_DIRECTORY = 'src/data/pokemon/level_up_learnsets'
const POKEMON_HEADER = 'pokemon.h'

/**
 * Constants headers, read one at a time rather than merged.
 *
 * Separately, because turning a number back into a name needs to know *which*
 * namespace to look in — `1` is `SPECIES_BULBASAUR`, `ITEM_MASTER_BALL`,
 * `MOVE_POUND` and `EVO_LEVEL` all at once — and a merged registry answers
 * with whichever it happened to see first.
 */
const HEADER_FOR_PREFIX: readonly (readonly [string, string])[] = [
  ['SPECIES_', 'species.h'],
  ['ITEM_', 'items.h'],
  ['MOVE_', 'moves.h'],
  ['MAP_', 'map_groups.h'],
  ['TYPE_', POKEMON_HEADER]
]

const FALLBACK_HEADERS = [POKEMON_HEADER, 'species.h', 'items.h', 'moves.h', 'map_groups.h']

export class SpeciesTableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SpeciesTableError'
  }
}

/* -------------------------------------------------------------------------- */
/* The reader                                                                 */
/* -------------------------------------------------------------------------- */

interface SpeciesSite {
  readonly key: string
  /** Relative to the project root. */
  readonly relative: string
  /** Offsets of the entry's braced body in that file. */
  readonly bodyStart: number
  readonly bodyEnd: number
}

interface EvolutionGroup {
  /** Offsets of the `{`…`}` in the file. */
  readonly start: number
  readonly end: number
  readonly row: EvolutionRow
  /** The three head fields exactly as written. */
  readonly tokens: readonly string[]
  /** Everything after the third field — a `CONDITIONS(...)` call, usually. */
  readonly tail: readonly string[]
}

interface EvolutionStatement {
  readonly relative: string
  /** Offsets of `.evolutions` and of one past the newline that ends it. */
  readonly statementStart: number
  readonly statementEnd: number
  /** Offsets inside `EVOLUTION(` … `)`. */
  readonly argsStart: number
  readonly argsEnd: number
  readonly groups: readonly EvolutionGroup[]
  /** True when a `#if` sits inside the macro's arguments. */
  readonly conditional: boolean
}

/**
 * Held per session, because a single read walks 3.5 MB of species files.
 *
 * The entry index is behind a `mtimeMs`/`size` check on the files it was built
 * from, so an edit made in a text editor beside this one reaches the next read
 * — the same bargain `learnset-write.ts` and `ProjectTableReader` strike, and
 * for the same reason.
 */
export class ProjectSpeciesTables {
  readonly #rootPath: string
  readonly #registries = new Map<string, SymbolRegistry>()
  #sites: { fingerprint: string; byKey: Map<string, SpeciesSite> } | null = null
  #methodLabels: readonly string[] | null = null
  #mergedRegistry: SymbolRegistry | null = null
  #speciesByNumber: Map<number, string> | null = null

  constructor(rootPath: string) {
    this.#rootPath = rootPath
  }

  get rootPath(): string {
    return this.#rootPath
  }

  /**
   * `SPECIES_BULBASAUR` for 1.
   *
   * Resolved through `constants/species.h` and restricted to the species the
   * data files actually declare, so a number that names a constant with no
   * entry behind it is refused rather than answered with an empty card.
   */
  speciesKey(species: number): string {
    if (!this.#speciesByNumber) {
      const byNumber = new Map<number, string>()
      for (const key of this.#speciesSites().keys()) {
        const id = this.speciesId(key)
        if (id !== null && !byNumber.has(id)) byNumber.set(id, key)
      }
      this.#speciesByNumber = byNumber
    }
    const key = this.#speciesByNumber.get(species)
    if (key === undefined) {
      throw new SpeciesTableError(`This project declares no species #${species}.`)
    }
    return key
  }

  speciesId(key: string): number | null {
    return resolve(this.#registry('species.h'), key)
  }

  /* ---------------------------------------------------------------------- */
  /* Level-up learnsets                                                     */
  /* ---------------------------------------------------------------------- */

  learnset(species: number): ProjectLearnsetView {
    const key = this.speciesKey(species)
    const read = readSpeciesLearnset(this.#rootPath, key)
    const moves = this.#registry('moves.h')
    const notes = [...read.notes]

    const entries: LearnsetRow[] = []
    for (const entry of read.levelUpMoves) {
      const move = resolve(moves, entry.move)
      if (move === null) {
        notes.push(
          `${entry.move} is not a move this project's moves.h declares, so it is not shown.`
        )
        continue
      }
      entries.push({ level: entry.level, move })
    }

    const sharedWith: LearnsetSharer[] = []
    for (const sharer of [key, ...read.sharedWith.filter((other) => other !== key)]) {
      const id = this.speciesId(sharer)
      if (id === null) continue
      sharedWith.push({ id: String(id), describedBy: sharer })
    }

    return { species, symbol: read.levelUpSymbol, entries, sharedWith, notes }
  }

  /**
   * The rows the card sends, as the smallest set of add/remove/move edits.
   *
   * Diffed rather than re-emitted, because `learnset-write.ts` splices lines
   * and re-emitting would rewrite sixty untouched lines to change one.
   */
  planLearnsetEdit(
    species: number,
    rows: readonly LearnsetRow[],
    acceptShared: boolean
  ): SpeciesTableWritePlan[] {
    const key = this.speciesKey(species)
    const view = this.learnset(species)

    if (view.symbol === null) {
      throw new SpeciesTableError(
        `${key} names no .levelUpLearnset — its entry is written by a macro — so there is no ` +
          `array to edit. Add the field by hand first.`
      )
    }
    const others = view.sharedWith.filter((sharer) => sharer.id !== String(species))
    if (others.length > 0 && !acceptShared) {
      throw new SpeciesTableError(
        `${view.symbol} is also named by ${others.map((one) => one.describedBy).join(', ')}. ` +
          `Editing it changes their level-up moves too — accept that, or detach first.`
      )
    }

    const edits = this.#diffLearnset(key, view.entries, rows)
    const path = join(this.#rootPath, readLevelUpSelection(this.#rootPath).relativePath)
    if (edits.length === 0) {
      const held = readFileSync(path, 'utf8')
      return [
        {
          path,
          before: held,
          after: held,
          reason: `${key}'s level-up learnset already reads that way`,
          unchanged: true,
          wasCanonical: true,
          notes: []
        }
      ]
    }

    const plan = planLearnsetWrite(this.#rootPath, edits)
    return [
      {
        path: plan.path,
        before: plan.before,
        after: plan.after,
        reason: `Rewrite ${key}'s level-up learnset`,
        unchanged: plan.unchanged,
        wasCanonical: plan.wasCanonical,
        notes: plan.notes
      }
    ]
  }

  /**
   * Gives this species its own copy of a shared array.
   *
   * The copy goes into **every** `gen_N.h` that declares the shared symbol,
   * not only the one the build currently compiles. Copying into one would work
   * today and break the build the moment somebody moved `P_LVL_UP_LEARNSETS`,
   * with an undeclared-symbol error eight files away from the edit that caused
   * it.
   */
  planLearnsetDetach(species: number): SpeciesTableWritePlan[] {
    const key = this.speciesKey(species)
    const view = this.learnset(species)
    if (view.symbol === null) {
      throw new SpeciesTableError(
        `${key} names no .levelUpLearnset, so there is nothing to detach.`
      )
    }
    if (view.sharedWith.length < 2) {
      throw new SpeciesTableError(
        `${view.symbol} is named by ${key} alone, so it is already this species' own copy.`
      )
    }

    const fresh = `s${pascalCase(key.slice('SPECIES_'.length))}LevelUpLearnset`
    const plans: SpeciesTableWritePlan[] = []

    for (const file of this.#listing(LEVEL_UP_DIRECTORY)) {
      const relative = `${LEVEL_UP_DIRECTORY}/${file}`
      const before = this.#read(relative)
      const source = locateArray(before, view.symbol)
      if (!source) continue
      if (locateArray(before, fresh)) {
        throw new SpeciesTableError(
          `${relative} already declares ${fresh}, so a copy under that name would collide with it.`
        )
      }

      const copy = before.slice(source.start, source.end).replace(view.symbol, fresh)
      plans.push({
        path: join(this.#rootPath, relative),
        before,
        after: `${before.slice(0, source.end)}\n\n${copy}${before.slice(source.end)}`,
        reason: `Copy ${view.symbol} as ${fresh} in ${file}`,
        unchanged: false,
        wasCanonical: true,
        notes: []
      })
    }

    if (plans.length === 0) {
      throw new SpeciesTableError(
        `No file under ${LEVEL_UP_DIRECTORY} declares ${view.symbol}, so there is nothing to copy.`
      )
    }

    plans.push(this.#repointLearnset(key, view.symbol, fresh))
    return plans
  }

  /* ---------------------------------------------------------------------- */
  /* Evolutions                                                             */
  /* ---------------------------------------------------------------------- */

  /** `EVO_*` in enum order; the index is the value a slot's `method` carries. */
  methodLabels(): readonly string[] {
    if (this.#methodLabels) return this.#methodLabels

    const source = blankComments(this.#read(`include/constants/${POKEMON_HEADER}`))
    const block = /enum\s+EvolutionMethods\s*\{([^}]*)\}/.exec(source)
    if (!block) {
      throw new SpeciesTableError(
        `include/constants/${POKEMON_HEADER} declares no enum EvolutionMethods, so the evolution ` +
          `methods this project has cannot be listed.`
      )
    }

    const registry = this.#registry(POKEMON_HEADER)
    const labels: string[] = []
    for (const raw of block[1].split(',')) {
      const name = raw.trim().replace(/\s*=[\s\S]*$/, '')
      if (!/^[A-Za-z_]\w*$/.test(name)) continue
      const value = resolve(registry, name)
      if (value === null || value < 0) continue
      while (labels.length <= value) labels.push('')
      labels[value] = name
    }

    this.#methodLabels = labels
    return labels
  }

  /**
   * The slots, padded the way a ROM's fixed-width table would be.
   *
   * The ROM gives every species the same number of slots and marks the unused
   * ones with method 0; a project file simply stops. Padding to at least eight
   * is what lets the same card offer an empty row to fill in — and a species
   * that already states more than eight keeps all of them, so this project's
   * ten-row Eevee is not silently truncated to the ROM's shape.
   */
  evolutions(species: number): ProjectEvolutionView {
    const key = this.speciesKey(species)
    const statement = this.#evolutionStatement(key)
    const groups = statement?.groups ?? []
    const notes: string[] = []

    for (const group of groups) {
      group.tokens.forEach((token, index) => {
        if (/^-?\d+$/.test(token) || /^0[xX][0-9a-fA-F]+$/.test(token)) return
        if (resolve(this.#merged(), token) === null) {
          notes.push(
            `${key}'s evolution states ${token} as its ` +
              `${['method', 'parameter', 'species'][index]}, which no constants header this ` +
              `reader loads declares, so it reads as 0.`
          )
        }
      })
    }
    if (statement?.conditional) {
      notes.push(
        `${key}'s evolution list has a #if inside the macro, so rows can be changed in place but ` +
          `not added or removed here.`
      )
    }

    const slotCount = Math.max(groups.length, 8)
    const slots: EvolutionRow[] = groups.map((group) => group.row)
    while (slots.length < slotCount) slots.push({ method: 0, parameter: 0, target: 0 })

    return { species, slotCount, methodLabels: this.methodLabels(), slots, notes }
  }

  planEvolutionEdit(species: number, slots: readonly EvolutionRow[]): SpeciesTableWritePlan[] {
    const key = this.speciesKey(species)
    const site = this.#requireSite(key)
    const statement = this.#evolutionStatement(key)
    const before = this.#read(site.relative)
    // A slot with nothing in it is the ROM's padding, not an evolution to
    // write. `{EVO_NONE, 0, SPECIES_X}` is a real row and survives, because it
    // names a species.
    const wanted = slots.filter(
      (slot) => slot.method !== 0 || slot.parameter !== 0 || slot.target !== 0
    )

    const notes: string[] = []
    let after: string

    if (statement && wanted.length === statement.groups.length) {
      // The ordinary case, and the only one that keeps every condition: each
      // row is spliced where it stands, back to front so the offsets ahead of
      // an edit are still the offsets it was measured at.
      after = before
      for (let index = statement.groups.length - 1; index >= 0; index -= 1) {
        const group = statement.groups[index]
        const replacement = this.#renderGroup(group, wanted[index], notes)
        if (replacement === null) continue
        after = after.slice(0, group.start) + replacement + after.slice(group.end)
      }
    } else if (statement?.conditional) {
      throw new SpeciesTableError(
        `${key}'s evolution list has a #if inside EVOLUTION(...), so a row cannot be added or ` +
          `removed without dropping one of its arms. Change the rows it already has, or edit ` +
          `${site.relative} by hand.`
      )
    } else if (statement && wanted.length === 0) {
      after = before.slice(0, statement.statementStart) + before.slice(statement.statementEnd)
    } else if (statement) {
      after =
        before.slice(0, statement.argsStart) +
        this.#renderRows(wanted, notes) +
        before.slice(statement.argsEnd)
    } else if (wanted.length === 0) {
      after = before
    } else {
      const at = this.#insertionPoint(site, before)
      after =
        before.slice(0, at) +
        `        .evolutions = EVOLUTION(${this.#renderRows(wanted, notes)}),\n` +
        before.slice(at)
    }

    return [
      {
        path: join(this.#rootPath, site.relative),
        before,
        after,
        reason: `Rewrite ${key}'s evolutions`,
        unchanged: after === before,
        wasCanonical: true,
        notes
      }
    ]
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * Pairs the rows the card sent against the rows the file states.
   *
   * Within one move name, both sides are sorted by level and zipped: the first
   * `n` pairs become level changes where they differ, and the tail on either
   * side becomes an add or a remove. Matching by position instead would call a
   * reordered list a wholesale replacement, and the card sorts before it sends.
   */
  #diffLearnset(
    key: string,
    current: readonly LearnsetRow[],
    wanted: readonly LearnsetRow[]
  ): LearnsetEdit[] {
    const names = this.#registry('moves.h').names
    const nameOf = (move: number): string => {
      const name = names.get(move)
      if (name === undefined) {
        throw new SpeciesTableError(
          `Move #${move} is not one this project's moves.h declares, so it cannot be written into ` +
            `a learnset by name.`
        )
      }
      return name
    }

    const byMove = new Map<string, { current: number[]; wanted: number[] }>()
    const bucket = (move: string): { current: number[]; wanted: number[] } => {
      let held = byMove.get(move)
      if (!held) byMove.set(move, (held = { current: [], wanted: [] }))
      return held
    }
    for (const row of current) bucket(nameOf(row.move)).current.push(row.level)
    for (const row of wanted) bucket(nameOf(row.move)).wanted.push(row.level)

    const edits: LearnsetEdit[] = []
    for (const [move, sides] of byMove) {
      const was = [...sides.current].sort((a, b) => a - b)
      const now = [...sides.wanted].sort((a, b) => a - b)
      const paired = Math.min(was.length, now.length)
      for (let index = 0; index < paired; index += 1) {
        if (was[index] !== now[index]) {
          edits.push(setLevelUpMoveLevel(key, was[index], move, now[index]))
        }
      }
      for (const level of was.slice(paired)) edits.push(removeLevelUpMove(key, level, move))
      for (const level of now.slice(paired)) edits.push(addLevelUpMove(key, level, move))
    }
    return edits
  }

  /** Points the species' `.levelUpLearnset` at another array. */
  #repointLearnset(key: string, from: string, to: string): SpeciesTableWritePlan {
    const site = this.#requireSite(key)
    const before = this.#read(site.relative)
    const body = blankComments(before).slice(site.bodyStart, site.bodyEnd)
    const match = new RegExp(`\\.\\s*levelUpLearnset\\s*=\\s*${from}\\b`).exec(body)
    if (!match) {
      throw new SpeciesTableError(
        `${site.relative} does not state .levelUpLearnset = ${from} for ${key}, so there is ` +
          `nothing to repoint.`
      )
    }

    const at = site.bodyStart + match.index
    return {
      path: join(this.#rootPath, site.relative),
      before,
      after: before.slice(0, at) + match[0].replace(from, to) + before.slice(at + match[0].length),
      reason: `Point ${key} at ${to}`,
      unchanged: false,
      wasCanonical: true,
      notes: []
    }
  }

  /** One row's replacement text, or null when the row did not change. */
  #renderGroup(group: EvolutionGroup, wanted: EvolutionRow, notes: string[]): string | null {
    if (
      group.row.method === wanted.method &&
      group.row.parameter === wanted.parameter &&
      group.row.target === wanted.target
    ) {
      return null
    }

    const method =
      group.row.method === wanted.method
        ? group.tokens[0]
        : this.#nameFor(wanted.method, this.methodLabels()[wanted.method], notes)
    const target =
      group.row.target === wanted.target
        ? group.tokens[2]
        : this.#nameFor(wanted.target, this.#registry('species.h').names.get(wanted.target), notes)
    const parameter =
      group.row.parameter === wanted.parameter
        ? group.tokens[1]
        : this.#parameterText(method, wanted.parameter, notes)

    return `{${[method, parameter, target, ...group.tail].join(', ')}}`
  }

  /** A whole `EVOLUTION(...)` argument list, for the cases that cannot splice. */
  #renderRows(rows: readonly EvolutionRow[], notes: string[]): string {
    return rows
      .map((row) => {
        const method = this.#nameFor(row.method, this.methodLabels()[row.method], notes)
        const target = this.#nameFor(
          row.target,
          this.#registry('species.h').names.get(row.target),
          notes
        )
        return `{${method}, ${this.#parameterText(method, row.parameter, notes)}, ${target}}`
      })
      .join(',\n                                ')
  }

  /**
   * A changed parameter as the file would write it.
   *
   * Item-valued methods get the `ITEM_*` name; everything else gets the plain
   * number, which is what a level already is. A method whose parameter means
   * something this does not know is written as a number and said so, rather
   * than being handed a name from the wrong namespace.
   */
  #parameterText(method: string, value: number, notes: string[]): string {
    if (method === 'EVO_ITEM' || method === 'EVO_TRADE') {
      if (value === 0) return '0'
      const name = this.#registry('items.h').names.get(value)
      if (name) return name
      notes.push(`Item #${value} has no ITEM_ name in this project, so it is written as a number.`)
      return String(value)
    }
    if (method !== 'EVO_LEVEL' && method !== 'EVO_LEVEL_BATTLE_ONLY' && value !== 0) {
      notes.push(
        `${method}'s parameter is written as the number ${value}; this reader does not know which ` +
          `constants it is named from.`
      )
    }
    return String(value)
  }

  #nameFor(value: number, name: string | undefined, notes: string[]): string {
    if (name !== undefined && name !== '') return name
    notes.push(`#${value} has no constant name in this project, so it is written as a number.`)
    return String(value)
  }

  /** Where a missing `.evolutions` goes: after `.levelUpLearnset`, else last. */
  #insertionPoint(site: SpeciesSite, source: string): number {
    const body = blankComments(source).slice(site.bodyStart, site.bodyEnd)
    const match = /\.\s*levelUpLearnset\s*=\s*[A-Za-z_]\w*\s*,[^\n]*\n/.exec(body)
    if (match) return site.bodyStart + match.index + match[0].length
    const tail = body.lastIndexOf('\n')
    return site.bodyStart + (tail === -1 ? body.length : tail + 1)
  }

  #evolutionStatement(key: string): EvolutionStatement | null {
    const site = this.#requireSite(key)
    const source = this.#read(site.relative)
    const blanked = blankComments(source)
    const body = blanked.slice(site.bodyStart, site.bodyEnd)

    const opening = /\.\s*evolutions\s*=\s*EVOLUTION\s*\(/.exec(body)
    if (!opening) return null

    const fieldAt = site.bodyStart + opening.index
    const argsStart = fieldAt + opening[0].length
    // Back to the start of the line, so removing the statement takes its
    // indentation with it rather than leaving the next line hanging.
    let statementStart = fieldAt
    while (statementStart > 0 && /[ \t]/.test(blanked[statementStart - 1])) statementStart -= 1
    const argsEnd = matchClose(blanked, argsStart - 1, '(', ')')
    if (argsEnd === null) {
      throw new SpeciesTableError(
        `${key}'s .evolutions in ${site.relative} has no closing bracket this reader can find.`
      )
    }

    let statementEnd = argsEnd + 1
    while (/[ \t]/.test(blanked[statementEnd] ?? '')) statementEnd += 1
    if (blanked[statementEnd] === ',') statementEnd += 1
    while (/[ \t]/.test(blanked[statementEnd] ?? '')) statementEnd += 1
    if (blanked[statementEnd] === '\n') statementEnd += 1

    const groups: EvolutionGroup[] = []
    let index = argsStart
    while (index < argsEnd) {
      if (blanked[index] !== '{') {
        index += 1
        continue
      }
      const close = matchClose(blanked, index, '{', '}')
      if (close === null || close > argsEnd) break
      groups.push(this.#readGroup(source, index, close + 1))
      index = close + 1
    }

    return {
      relative: site.relative,
      statementStart,
      statementEnd,
      argsStart,
      argsEnd,
      groups,
      conditional: /^[ \t]*#/m.test(blanked.slice(argsStart, argsEnd))
    }
  }

  #readGroup(source: string, start: number, end: number): EvolutionGroup {
    const parts = splitTopLevel(source.slice(start + 1, end - 1)).map((part) => part.text)
    const tokens = [parts[0] ?? '0', parts[1] ?? '0', parts[2] ?? '0']
    return {
      start,
      end,
      tokens,
      tail: parts.slice(3),
      row: {
        method: this.#value(tokens[0]),
        parameter: this.#value(tokens[1]),
        target: this.#value(tokens[2])
      }
    }
  }

  /** A token as a number: a literal, a constant from its own header, or 0. */
  #value(token: string): number {
    if (/^-?\d+$/.test(token)) return Number.parseInt(token, 10)
    if (/^0[xX][0-9a-fA-F]+$/.test(token)) return Number.parseInt(token.slice(2), 16)

    for (const [prefix, header] of HEADER_FOR_PREFIX) {
      if (!token.startsWith(prefix)) continue
      const value = resolve(this.#registry(header), token)
      if (value !== null) return value
    }
    const merged = resolve(this.#merged(), token)
    return merged === null ? 0 : merged
  }

  #merged(): SymbolRegistry {
    this.#mergedRegistry ??= loadSymbolRegistry(this.#rootPath, { headers: FALLBACK_HEADERS })
    return this.#mergedRegistry
  }

  #registry(header: string): SymbolRegistry {
    let held = this.#registries.get(header)
    if (!held) {
      held = loadSymbolRegistry(this.#rootPath, { headers: [header] })
      this.#registries.set(header, held)
    }
    return held
  }

  #requireSite(key: string): SpeciesSite {
    const site = this.#speciesSites().get(key)
    if (!site) throw new SpeciesTableError(`This project declares no ${key}.`)
    return site
  }

  #speciesSites(): Map<string, SpeciesSite> {
    const files = this.#listing(SPECIES_DIRECTORY)
    const fingerprint = files
      .map((file) => {
        const stat = statSync(join(this.#rootPath, SPECIES_DIRECTORY, file))
        return `${file}:${stat.mtimeMs}:${stat.size}`
      })
      .join('|')
    if (this.#sites && this.#sites.fingerprint === fingerprint) return this.#sites.byKey

    const byKey = new Map<string, SpeciesSite>()
    for (const file of files) {
      const relative = `${SPECIES_DIRECTORY}/${file}`
      const blanked = blankComments(this.#read(relative))
      for (const match of blanked.matchAll(/\[\s*(SPECIES_\w+)\s*\]\s*=\s*\{/g)) {
        const open = match.index + match[0].length - 1
        const close = matchClose(blanked, open, '{', '}')
        if (close === null || byKey.has(match[1])) continue
        byKey.set(match[1], { key: match[1], relative, bodyStart: open + 1, bodyEnd: close })
      }
    }

    this.#sites = { fingerprint, byKey }
    this.#speciesByNumber = null
    return byKey
  }

  #listing(directory: string): string[] {
    try {
      return readdirSync(join(this.#rootPath, directory))
        .filter((name) => name.endsWith('.h'))
        .sort()
    } catch {
      throw new SpeciesTableError(`${directory} is not readable`)
    }
  }

  #read(relative: string): string {
    try {
      return readFileSync(join(this.#rootPath, relative), 'utf8')
    } catch {
      throw new SpeciesTableError(`${relative} is not readable`)
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Small shared helpers                                                       */
/* -------------------------------------------------------------------------- */

/** The whole `static const struct LevelUpMove sym[] = { … };` declaration. */
function locateArray(source: string, symbol: string): { start: number; end: number } | null {
  const blanked = blankComments(source)
  const pattern = new RegExp(
    `static\\s+const\\s+struct\\s+LevelUpMove\\s+${symbol}\\s*\\[\\s*\\]\\s*=\\s*\\{`
  )
  const match = pattern.exec(blanked)
  if (!match) return null

  const open = match.index + match[0].length - 1
  const close = matchClose(blanked, open, '{', '}')
  if (close === null) return null

  let end = close + 1
  if (blanked[end] === ';') end += 1
  return { start: match.index, end }
}

function matchClose(source: string, open: number, opener: string, closer: string): number | null {
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === opener) depth += 1
    else if (source[index] === closer) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return null
}

/** `MR_MIME` becomes `MrMime`, which is how the arrays are already named. */
function pascalCase(key: string): string {
  return key
    .split('_')
    .filter((part) => part !== '')
    .map((part) => part[0].toUpperCase() + part.slice(1).toLowerCase())
    .join('')
}
