import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { blankComments, findDeclarationBody, splitTopLevel } from './c-reader'
import { loadSymbolRegistry, resolve, type SymbolRegistry } from './symbols'

/**
 * A species' forms — the id table and the change table — as rows a project
 * can edit, addressed by the numeric ids the ROM's own species editor speaks.
 *
 * The ROM has no counterpart for either table: Mega Evolution, Gigantamax and
 * every other form change are entirely this project's feature, so unlike
 * every other card in `packages/expansion`, there is no ROM half to dispatch
 * to. `learnsets.ts` sets the rule this module follows for a table-valued
 * field — **rows in, the file's own macro list out, only the changed rows
 * rewritten** — and this is that rule's second application, over two files
 * instead of one directory.
 *
 * ## What the two files look like
 *
 * `src/data/pokemon/form_species_tables.h` declares one `u16[]` per species
 * that has forms, ending in the sentinel `FORM_SPECIES_END`:
 *
 * ```c
 * static const u16 sVenusaurFormSpeciesIdTable[] = {
 *     SPECIES_VENUSAUR,
 * #if P_MEGA_EVOLUTIONS
 *     SPECIES_VENUSAUR_MEGA,
 * #endif
 * #if P_GIGANTAMAX_FORMS
 *     SPECIES_VENUSAUR_GMAX,
 * #endif
 *     FORM_SPECIES_END,
 * };
 * ```
 *
 * `src/data/pokemon/form_change_tables.h` declares one `struct FormChange[]`
 * per species, ending in `{FORM_CHANGE_TERMINATOR}` — **not** `FORM_CHANGE_END`,
 * which does not exist in this project; the task that first wrote this reader
 * checked the file rather than trust a remembered name. A row is
 * positional — `{method, targetSpecies, param1, param2, param3, param4}` per
 * `struct FormChange` in `pokemon.h` — and most rows state only the first two
 * or three: `{FORM_CHANGE_FAINT, SPECIES_VENUSAUR}` reverts on faint with no
 * parameter at all.
 *
 * Both files wrap **individual rows**, not just whole tables, in `#if`/`#endif`
 * — `P_MEGA_EVOLUTIONS`, `P_GIGANTAMAX_FORMS` — and a species' own table is
 * additionally wrapped in `#if P_FAMILY_X` at the declaration level. None of
 * that blocks a row-level edit the way a `#if` *inside* a macro's argument
 * list blocks `learnsets.ts`'s evolution rows: here every row, guarded or not,
 * sits on its own line ending in its own comma, so removing one row removes
 * exactly that line and leaves any `#if`/`#endif` around it standing — an
 * empty `#if P_GIGANTAMAX_FORMS` / `#endif` is legal C and costs nothing to
 * compile. Adding a row inserts a new, unconditional line before the
 * sentinel. Only *changing* a row in place risks the guard: that is a
 * same-line token replacement and never touches the `#if`/`#endif` either.
 *
 * ## The parameter rule
 *
 * `targetSpecies` is always resolved to the number the editor speaks, because
 * it is always `SPECIES_*`. `param1`/`param2` are kept as the constant text
 * the file already states — `ITEM_VENUSAURITE`, `HP_HIGHER_THAN`, `DAY` — and
 * resolved to a number only when the token is plainly `SPECIES_*`, `ITEM_*` or
 * `MOVE_*`, the three namespaces this reader loads. Guessing at
 * `FormChangeBattleHPPercentArguments` or the dozen other small enums the
 * header declares would mean loading every constants header there is; keeping
 * the text is the same bargain `data-table-write.ts` strikes for a symbol it
 * does not validate.
 *
 * A row using `param3`/`param4` — the HP-threshold and move-based form changes
 * — is read (its extra fields survive untouched on every row this reader does
 * not rewrite) but refused for edit with the reason, the same courtesy
 * `learnsets.ts` pays a conditional evolution list.
 */

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

export interface FormChangeRow {
  /** `FORM_CHANGE_BATTLE_MEGA_EVOLUTION_ITEM`, exactly as the file spells it. */
  readonly method: string
  readonly targetSpecies: number
  readonly param1?: string | number
  readonly param2?: string | number
}

/** Another species pointing at the same table. */
export interface FormsSharer {
  readonly id: string
  readonly describedBy: string
}

export interface ProjectSpeciesFormsView {
  readonly species: number
  /** `sVenusaurFormSpeciesIdTable`, or null where the entry names none. */
  readonly formSpeciesSymbol: string | null
  readonly formSpecies: readonly number[]
  /** `sVenusaurFormChangeTable`, or null where the entry names none. */
  readonly formChangeSymbol: string | null
  readonly formChanges: readonly FormChangeRow[]
  readonly sharedWith: readonly FormsSharer[]
  /** `FORM_CHANGE_*` in enum order, for the card's method picker. */
  readonly methodOptions: readonly string[]
  readonly notes: readonly string[]
}

/** One file rewrite — the same shape `learnsets.ts`'s `SpeciesTableWritePlan` is. */
export interface FormsWritePlan {
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly unchanged: boolean
  readonly wasCanonical: boolean
  readonly notes: readonly string[]
}

const SPECIES_DIRECTORY = 'src/data/pokemon/species_info'
const FORM_SPECIES_FILE = 'src/data/pokemon/form_species_tables.h'
const FORM_CHANGE_FILE = 'src/data/pokemon/form_change_tables.h'
const FORM_CHANGE_TYPES_HEADER = 'form_change_types.h'
const SPECIES_HEADER = 'species.h'
const ROW_INDENT = '    '

export class SpeciesFormsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SpeciesFormsError'
  }
}

/* -------------------------------------------------------------------------- */
/* Row-level file reading                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One element of a brace- or comma-delimited array, addressed precisely
 * enough to splice.
 *
 * `lineStart`/`lineEnd` bound the row's *own physical line* — its indentation,
 * its token, its trailing comma and the newline after it — which is what a
 * removal deletes. `tokenStart`/`tokenEnd` bound just the value, which is what
 * an in-place change replaces. Both stop short of any `#if`/`#endif` line
 * around the row: those are text this reader found in front of or behind the
 * row, never inside these spans, so neither operation ever touches them.
 */
interface ArrayRow {
  readonly text: string
  readonly lineStart: number
  readonly lineEnd: number
  readonly tokenStart: number
  readonly tokenEnd: number
}

const BLANK_LINE = /^[ \t]*\n/
const DIRECTIVE_LINE = /^[ \t]*#[^\n]*(\n|$)/

/** How far into a `splitTopLevel` part's text its row properly starts. */
function leadingDirectivesLength(text: string): number {
  let index = 0
  for (;;) {
    const rest = text.slice(index)
    const blank = BLANK_LINE.exec(rest)
    if (blank) {
      index += blank[0].length
      continue
    }
    const directive = DIRECTIVE_LINE.exec(rest)
    if (directive) {
      index += directive[0].length
      continue
    }
    return index
  }
}

/**
 * Every top-level element of a `{ ... }` array body, and which one (if any)
 * is the terminator — `FORM_SPECIES_END` or `{FORM_CHANGE_TERMINATOR}` — kept
 * out of the row list because it states no data of its own.
 */
function readArrayRows(
  source: string,
  bodyStart: number,
  bodyEnd: number,
  isTerminator: (rowText: string) => boolean
): { rows: ArrayRow[]; terminator: ArrayRow | null } {
  const bodyText = source.slice(bodyStart, bodyEnd)
  const rows: ArrayRow[] = []
  let terminator: ArrayRow | null = null

  for (const part of splitTopLevel(bodyText)) {
    const prefixLength = leadingDirectivesLength(part.text)
    const afterDirectives = part.text.slice(prefixLength)
    const indentLength = afterDirectives.length - afterDirectives.trimStart().length
    const tokenText = afterDirectives.slice(indentLength)
    if (tokenText === '') continue

    const tokenStart = bodyStart + part.start + prefixLength + indentLength
    const tokenEnd = bodyStart + part.end
    let lineEnd = tokenEnd
    if (source[lineEnd] === ',') lineEnd += 1
    while (source[lineEnd] === ' ' || source[lineEnd] === '\t') lineEnd += 1
    if (source[lineEnd] === '\n') lineEnd += 1

    const row: ArrayRow = {
      text: tokenText,
      lineStart: tokenStart - indentLength,
      lineEnd,
      tokenStart,
      tokenEnd
    }
    if (isTerminator(tokenText)) terminator = row
    else rows.push(row)
  }

  return { rows, terminator }
}

/** The `{...}` group's own top-level fields, as raw tokens. */
function groupFields(rowText: string): string[] {
  const trimmed = rowText.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return []
  return splitTopLevel(trimmed.slice(1, -1)).map((part) => part.text.trim())
}

/* -------------------------------------------------------------------------- */
/* The reader/writer                                                          */
/* -------------------------------------------------------------------------- */

interface SpeciesSite {
  readonly key: string
  readonly relative: string
  readonly bodyStart: number
  readonly bodyEnd: number
}

/**
 * Held per session — a full read walks every species file plus both form
 * tables — and re-derived when any of them change on disk, the bargain every
 * other reader in this package strikes.
 */
export class ProjectSpeciesForms {
  readonly #rootPath: string
  #sites: { fingerprint: string; byKey: Map<string, SpeciesSite> } | null = null
  #speciesRegistry: SymbolRegistry | null = null
  #itemRegistry: SymbolRegistry | null = null
  #moveRegistry: SymbolRegistry | null = null
  #speciesByNumber: Map<number, string> | null = null
  #methodOptions: readonly string[] | null = null

  constructor(rootPath: string) {
    this.#rootPath = rootPath
  }

  get rootPath(): string {
    return this.#rootPath
  }

  speciesKey(species: number): string {
    if (!this.#speciesByNumber) {
      const byNumber = new Map<number, string>()
      for (const key of this.#speciesSites().keys()) {
        const id = resolve(this.#species(), key)
        if (id !== null && !byNumber.has(id)) byNumber.set(id, key)
      }
      this.#speciesByNumber = byNumber
    }
    const key = this.#speciesByNumber.get(species)
    if (key === undefined) {
      throw new SpeciesFormsError(`This project declares no species #${species}.`)
    }
    return key
  }

  /** `FORM_CHANGE_*` in the enum order `include/constants/form_change_types.h` declares them. */
  methodOptions(): readonly string[] {
    if (this.#methodOptions) return this.#methodOptions

    const source = blankComments(this.#read(`include/constants/${FORM_CHANGE_TYPES_HEADER}`))
    const block = /enum\s+FormChanges\s*\{([^}]*)\}/.exec(source)
    if (!block) {
      throw new SpeciesFormsError(
        `include/constants/${FORM_CHANGE_TYPES_HEADER} declares no enum FormChanges, so this ` +
          `project's form change methods cannot be listed.`
      )
    }

    const options: string[] = []
    for (const raw of block[1].split(',')) {
      const name = raw.trim().replace(/\s*=[\s\S]*$/, '')
      if (!/^FORM_CHANGE_\w+$/.test(name) || name === 'FORM_CHANGE_TERMINATOR') continue
      options.push(name)
    }

    this.#methodOptions = options
    return options
  }

  forms(species: number): ProjectSpeciesFormsView {
    const key = this.speciesKey(species)
    const site = this.#requireSite(key)
    const notes: string[] = []

    const body = blankComments(this.#read(site.relative)).slice(site.bodyStart, site.bodyEnd)
    const formSpeciesSymbol = fieldSymbol(body, 'formSpeciesIdTable')
    const formChangeSymbol = fieldSymbol(body, 'formChangeTable')

    const formSpecies: number[] = []
    if (formSpeciesSymbol) {
      const source = this.#read(FORM_SPECIES_FILE)
      const declaration = findDeclarationBody(source, formSpeciesSymbol)
      if (!declaration) {
        notes.push(
          `${FORM_SPECIES_FILE} declares no ${formSpeciesSymbol}, though ${key} names it.`
        )
      } else {
        const { rows } = readArrayRows(
          source,
          declaration.start,
          declaration.end,
          (text) => text === 'FORM_SPECIES_END'
        )
        for (const row of rows) {
          const value = resolve(this.#species(), row.text)
          if (value === null) {
            notes.push(`${formSpeciesSymbol} names ${row.text}, which is not a species this ` +
              `project declares, so it is not shown.`)
            continue
          }
          formSpecies.push(value)
        }
      }
    }

    const formChanges: FormChangeRow[] = []
    if (formChangeSymbol) {
      const source = this.#read(FORM_CHANGE_FILE)
      const declaration = findDeclarationBody(source, formChangeSymbol)
      if (!declaration) {
        notes.push(`${FORM_CHANGE_FILE} declares no ${formChangeSymbol}, though ${key} names it.`)
      } else {
        const { rows } = readArrayRows(
          source,
          declaration.start,
          declaration.end,
          (text) => groupFields(text)[0] === 'FORM_CHANGE_TERMINATOR'
        )
        for (const row of rows) {
          const fields = groupFields(row.text)
          if (fields.length === 0) {
            notes.push(`${formChangeSymbol} states a row this reader cannot parse: ${row.text}`)
            continue
          }
          if (fields.length > 4) {
            notes.push(
              `${formChangeSymbol}'s ${fields[0]} row states a third or fourth parameter, which ` +
                `this reader has no field for; it is left untouched but not offered for edit.`
            )
            continue
          }
          formChanges.push({
            method: fields[0],
            targetSpecies: fields[1] === undefined ? 0 : this.#resolveSpecies(fields[1], notes),
            ...(fields[2] === undefined ? {} : { param1: this.#resolveParam(fields[2], notes) }),
            ...(fields[3] === undefined ? {} : { param2: this.#resolveParam(fields[3], notes) })
          })
        }
      }
    }

    // A Mega Evolution or Gigantamax form's own species entry names the same
    // two symbols its base form does — that is how the engine finds a form's
    // family from any member of it, not two species accidentally sharing one
    // array. `formSpecies` is that family's own member list, so a "sharer"
    // already listed there is excluded: real sharing is a symbol named by a
    // species this table does not itself claim as one of its forms.
    const sharedWith = this.#sharers(key, formSpeciesSymbol, formChangeSymbol).filter(
      (sharer) => !formSpecies.includes(Number(sharer.id))
    )

    return {
      species,
      formSpeciesSymbol,
      formSpecies,
      formChangeSymbol,
      formChanges,
      sharedWith,
      methodOptions: this.methodOptions(),
      notes
    }
  }

  /**
   * The rows the card sends, as add/remove splices against the id table.
   *
   * Matched by *value*, not position: `sVenusaurFormSpeciesIdTable` is a set
   * of forms a species has, not a sequence, and a species removed from the
   * middle should not be read as "every row after it moved".
   */
  planFormSpeciesEdit(species: number, wanted: readonly number[]): FormsWritePlan[] {
    const key = this.speciesKey(species)
    const view = this.forms(species)
    const others = view.sharedWith.filter((sharer) => sharer.id !== String(species))
    if (others.length > 0) {
      throw new SpeciesFormsError(
        `${view.formSpeciesSymbol ?? 'this table'} is also named by ` +
          `${others.map((one) => one.describedBy).join(', ')}. Editing it changes their forms too.`
      )
    }

    if (view.formSpeciesSymbol === null) {
      throw new SpeciesFormsError(
        `${key} names no .formSpeciesIdTable yet — there is no array to edit. Use planFormsEdit, ` +
          `which creates both tables together, so the species never points at one this project ` +
          `does not also declare a form change table for.`
      )
    }

    const path = join(this.#rootPath, FORM_SPECIES_FILE)
    const before = this.#read(FORM_SPECIES_FILE)
    const declaration = findDeclarationBody(before, view.formSpeciesSymbol)
    if (!declaration) {
      throw new SpeciesFormsError(`${FORM_SPECIES_FILE} declares no ${view.formSpeciesSymbol}.`)
    }
    const { rows, terminator } = readArrayRows(
      before,
      declaration.start,
      declaration.end,
      (text) => text === 'FORM_SPECIES_END'
    )
    if (!terminator) {
      throw new SpeciesFormsError(
        `${view.formSpeciesSymbol} has no FORM_SPECIES_END this reader can find; edit it by hand.`
      )
    }

    const current = rows.map((row) => ({ row, value: resolve(this.#species(), row.text) }))
    const toRemove = current.filter((entry) => !wanted.includes(entry.value ?? Number.NaN))
    const toAdd = wanted.filter(
      (value) => !current.some((entry) => entry.value === value)
    )

    let after = before
    // Removed back to front, so an earlier row's offsets are untouched by a
    // later removal.
    for (const entry of [...toRemove].reverse()) {
      after = after.slice(0, entry.row.lineStart) + after.slice(entry.row.lineEnd)
    }
    if (toAdd.length > 0) {
      const insertAt = this.#reinsertionPoint(
        terminator,
        toRemove.map((entry) => entry.row)
      )
      const inserted = toAdd
        .map((value) => `${ROW_INDENT}${this.#nameFor(value, this.#species().names.get(value))},\n`)
        .join('')
      after = after.slice(0, insertAt) + inserted + after.slice(insertAt)
    }

    return [
      {
        path,
        before,
        after,
        reason: `Rewrite ${key}'s form species table`,
        unchanged: after === before,
        wasCanonical: true,
        notes: []
      }
    ]
  }

  /** Same shape as `planFormSpeciesEdit`, over `sVenusaurFormChangeTable`. */
  planFormChangesEdit(species: number, wanted: readonly FormChangeRow[]): FormsWritePlan[] {
    const key = this.speciesKey(species)
    const view = this.forms(species)
    const others = view.sharedWith.filter((sharer) => sharer.id !== String(species))
    if (others.length > 0) {
      throw new SpeciesFormsError(
        `${view.formChangeSymbol ?? 'this table'} is also named by ` +
          `${others.map((one) => one.describedBy).join(', ')}. Editing it changes their forms too.`
      )
    }

    if (view.formChangeSymbol === null) {
      throw new SpeciesFormsError(
        `${key} names no .formChangeTable yet — there is no array to edit. Use planFormsEdit, ` +
          `which creates both tables together, so the species never points at one this project ` +
          `does not also declare a form species table for.`
      )
    }

    const path = join(this.#rootPath, FORM_CHANGE_FILE)
    const before = this.#read(FORM_CHANGE_FILE)
    const declaration = findDeclarationBody(before, view.formChangeSymbol)
    if (!declaration) {
      throw new SpeciesFormsError(`${FORM_CHANGE_FILE} declares no ${view.formChangeSymbol}.`)
    }
    const { rows, terminator } = readArrayRows(
      before,
      declaration.start,
      declaration.end,
      (text) => groupFields(text)[0] === 'FORM_CHANGE_TERMINATOR'
    )
    if (!terminator) {
      throw new SpeciesFormsError(
        `${view.formChangeSymbol} has no {FORM_CHANGE_TERMINATOR} this reader can find; edit it ` +
          `by hand.`
      )
    }
    if (rows.length !== view.formChanges.length) {
      throw new SpeciesFormsError(
        `${view.formChangeSymbol} states a row this reader could not attribute to a field — a ` +
          `third or fourth parameter, most likely — so it will not edit the table until that row ` +
          `is changed by hand.`
      )
    }

    const notes: string[] = []
    let after = before

    if (wanted.length === rows.length) {
      // Same count: each row is compared and, where it differs, spliced in
      // place — the only path that can change a guarded row without moving
      // its `#if`/`#endif`.
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const replacement = this.#renderChangeIfDifferent(view.formChanges[index], wanted[index], notes)
        if (replacement === null) continue
        after = after.slice(0, rows[index].tokenStart) + replacement + after.slice(rows[index].tokenEnd)
      }
    } else {
      // A different count is a set of additions and removals: rows whose
      // rendered text is not among the wanted rows are removed: rows wanted
      // but not currently present are appended before the terminator.
      const wantedText = wanted.map((row) => this.#renderChangeRow(row, notes))
      const currentText = rows.map((_row, index) => this.#renderChangeRow(view.formChanges[index], notes))

      const removeIndexes = new Set<number>()
      const claimed = new Array(wantedText.length).fill(false)
      currentText.forEach((text, index) => {
        const match = wantedText.findIndex((candidate, wi) => !claimed[wi] && candidate === text)
        if (match === -1) removeIndexes.add(index)
        else claimed[match] = true
      })
      const additions = wantedText.filter((_text, index) => !claimed[index])

      for (let index = rows.length - 1; index >= 0; index -= 1) {
        if (!removeIndexes.has(index)) continue
        after = after.slice(0, rows[index].lineStart) + after.slice(rows[index].lineEnd)
      }
      if (additions.length > 0) {
        const insertAt = this.#reinsertionPoint(
          terminator,
          rows.filter((_row, index) => removeIndexes.has(index))
        )
        const inserted = additions.map((text) => `${ROW_INDENT}${text},\n`).join('')
        after = after.slice(0, insertAt) + inserted + after.slice(insertAt)
      }
    }

    return [
      {
        path,
        before,
        after,
        reason: `Rewrite ${key}'s form change table`,
        unchanged: after === before,
        wasCanonical: true,
        notes
      }
    ]
  }

  /** Both tables in one batchable call — what `previewSpeciesFormsEdit` stages. */
  planFormsEdit(
    species: number,
    formSpecies: readonly number[],
    formChanges: readonly FormChangeRow[]
  ): FormsWritePlan[] {
    const view = this.forms(species)
    // A creation needs both tables written together, or the species would
    // point at a symbol only one file declares.
    if (view.formSpeciesSymbol === null && view.formChangeSymbol === null) {
      return this.#createFormsTables(this.speciesKey(species), formSpecies, formChanges)
    }
    return [...this.planFormSpeciesEdit(species, formSpecies), ...this.planFormChangesEdit(species, formChanges)]
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  #renderChangeIfDifferent(
    current: FormChangeRow,
    wanted: FormChangeRow,
    notes: string[]
  ): string | null {
    if (formChangeRowsEqual(current, wanted)) return null
    return `{${this.#renderChangeRow(wanted, notes)}}`
  }

  #renderChangeRow(row: FormChangeRow, notes: string[]): string {
    const fields = [
      row.method,
      this.#nameFor(row.targetSpecies, this.#species().names.get(row.targetSpecies)),
      ...(row.param1 === undefined ? [] : [this.#paramText(row.param1)]),
      ...(row.param2 === undefined ? [] : [this.#paramText(row.param2)])
    ]
    if (!/^FORM_CHANGE_\w+$/.test(row.method)) {
      notes.push(`${row.method} does not look like a FORM_CHANGE_* constant; written as given.`)
    }
    return fields.join(', ')
  }

  #paramText(value: string | number): string {
    return typeof value === 'number' ? String(value) : value
  }

  #resolveSpecies(token: string, notes: string[]): number {
    if (/^-?\d+$/.test(token)) return Number.parseInt(token, 10)
    const value = resolve(this.#species(), token)
    if (value !== null) return value
    notes.push(`${token} is not a species this project declares; read as 0.`)
    return 0
  }

  #resolveParam(token: string, notes: string[]): string | number {
    if (/^-?\d+$/.test(token)) return Number.parseInt(token, 10)
    if (/^0[xX][0-9a-fA-F]+$/.test(token)) return Number.parseInt(token.slice(2), 16)
    if (token.startsWith('SPECIES_')) {
      const value = resolve(this.#species(), token)
      if (value !== null) return value
      notes.push(`${token} is not a species this project declares; kept as text.`)
    }
    if (token.startsWith('ITEM_')) {
      const value = resolve(this.#items(), token)
      if (value !== null) return value
      notes.push(`${token} is not an item this project declares; kept as text.`)
    }
    if (token.startsWith('MOVE_')) {
      const value = resolve(this.#moves(), token)
      if (value !== null) return value
      notes.push(`${token} is not a move this project declares; kept as text.`)
    }
    // Every other namespace — HP_HIGHER_THAN, DAY, an ability — is kept as
    // the text the file already states rather than guessed at; see the
    // module doc comment.
    return token
  }

  #nameFor(value: number, name: string | undefined): string {
    return name ?? String(value)
  }

  /**
   * Where a value-diff's additions go: right where the terminator's own row
   * sat in the *before* text, shifted left by every row removed ahead of it —
   * which is every row this reader ever removes, the terminator being the
   * last row a table states.
   */
  #reinsertionPoint(terminator: ArrayRow, removed: readonly ArrayRow[]): number {
    const shift = removed.reduce((total, row) => total + (row.lineEnd - row.lineStart), 0)
    return terminator.lineStart - shift
  }

  /** New, unconditional tables plus the two pointer lines on the species entry. */
  #createFormsTables(
    key: string,
    formSpecies: readonly number[],
    formChanges: readonly FormChangeRow[]
  ): FormsWritePlan[] {
    if (formSpecies.length === 0 && formChanges.length === 0) {
      throw new SpeciesFormsError(`${key} has no forms to add; add a row first.`)
    }
    const pascal = pascalCase(key.slice('SPECIES_'.length))
    const speciesSymbol = `s${pascal}FormSpeciesIdTable`
    const changeSymbol = `s${pascal}FormChangeTable`
    const notes: string[] = []

    const speciesFile = this.#read(FORM_SPECIES_FILE)
    if (findDeclarationBody(speciesFile, speciesSymbol)) {
      throw new SpeciesFormsError(`${FORM_SPECIES_FILE} already declares ${speciesSymbol}.`)
    }
    const speciesRows = formSpecies
      .map((value) => `${ROW_INDENT}${this.#nameFor(value, this.#species().names.get(value))},\n`)
      .join('')
    const speciesBlock =
      `static const u16 ${speciesSymbol}[] = {\n${speciesRows}${ROW_INDENT}FORM_SPECIES_END,\n};\n`

    const changeFile = this.#read(FORM_CHANGE_FILE)
    if (findDeclarationBody(changeFile, changeSymbol)) {
      throw new SpeciesFormsError(`${FORM_CHANGE_FILE} already declares ${changeSymbol}.`)
    }
    const changeRows = formChanges
      .map((row) => `${ROW_INDENT}{${this.#renderChangeRow(row, notes)}},\n`)
      .join('')
    const changeBlock =
      `static const struct FormChange ${changeSymbol}[] =\n{\n${changeRows}${ROW_INDENT}` +
      `{FORM_CHANGE_TERMINATOR},\n};\n`

    const site = this.#requireSite(key)
    const entryFile = this.#read(site.relative)
    const insertAt = this.#pointerInsertionPoint(site, entryFile)
    const pointerLines =
      `        .formSpeciesIdTable = ${speciesSymbol},\n        .formChangeTable = ${changeSymbol},\n`

    return [
      {
        path: join(this.#rootPath, FORM_SPECIES_FILE),
        before: speciesFile,
        after: `${speciesFile}\n${speciesBlock}`,
        reason: `Add ${speciesSymbol}`,
        unchanged: false,
        wasCanonical: true,
        notes: []
      },
      {
        path: join(this.#rootPath, FORM_CHANGE_FILE),
        before: changeFile,
        after: `${changeFile}\n${changeBlock}`,
        reason: `Add ${changeSymbol}`,
        unchanged: false,
        wasCanonical: true,
        notes
      },
      {
        path: join(this.#rootPath, site.relative),
        before: entryFile,
        after: entryFile.slice(0, insertAt) + pointerLines + entryFile.slice(insertAt),
        reason: `Point ${key} at its new form tables`,
        unchanged: false,
        wasCanonical: true,
        notes: []
      }
    ]
  }

  /** Where the two pointer fields go on a species with neither yet: after `.levelUpLearnset`, else last. */
  #pointerInsertionPoint(site: SpeciesSite, source: string): number {
    const body = blankComments(source).slice(site.bodyStart, site.bodyEnd)
    const match = /\.\s*levelUpLearnset\s*=\s*[A-Za-z_]\w*\s*,[^\n]*\n/.exec(body)
    if (match) return site.bodyStart + match.index + match[0].length
    const tail = body.lastIndexOf('\n')
    return site.bodyStart + (tail === -1 ? body.length : tail + 1)
  }

  /**
   * Every species naming either symbol, self included — filtered to "not
   * this table's own family" by `forms()`, the same way `learnsets.ts`
   * leaves the filtering on `id !== species` to its own callers.
   *
   * Grouped by file rather than read per site: `gen_1_families.h` alone
   * declares over a hundred species, and re-reading and re-blanking a 1.3 MB
   * file once per one of them is what first made this method time out
   * against a real project.
   */
  #sharers(key: string, formSpeciesSymbol: string | null, formChangeSymbol: string | null): FormsSharer[] {
    if (!formSpeciesSymbol && !formChangeSymbol) return []
    const sharers: FormsSharer[] = []

    const byFile = new Map<string, SpeciesSite[]>()
    for (const site of this.#speciesSites().values()) {
      const list = byFile.get(site.relative)
      if (list) list.push(site)
      else byFile.set(site.relative, [site])
    }

    for (const [relative, sites] of byFile) {
      const blanked = blankComments(this.#read(relative))
      for (const site of sites) {
        const body = blanked.slice(site.bodyStart, site.bodyEnd)
        const otherSpecies = fieldSymbol(body, 'formSpeciesIdTable')
        const otherChange = fieldSymbol(body, 'formChangeTable')
        const shares =
          (formSpeciesSymbol !== null && otherSpecies === formSpeciesSymbol) ||
          (formChangeSymbol !== null && otherChange === formChangeSymbol)
        if (!shares) continue
        const id = resolve(this.#species(), site.key)
        if (id === null) continue
        sharers.push({ id: String(id), describedBy: site.key })
      }
    }

    if (sharers.every((sharer) => sharer.describedBy !== key)) {
      const id = resolve(this.#species(), key)
      if (id !== null) sharers.unshift({ id: String(id), describedBy: key })
    }
    return sharers
  }

  #species(): SymbolRegistry {
    this.#speciesRegistry ??= loadSymbolRegistry(this.#rootPath, { headers: [SPECIES_HEADER] })
    return this.#speciesRegistry
  }

  #items(): SymbolRegistry {
    this.#itemRegistry ??= loadSymbolRegistry(this.#rootPath, { headers: ['items.h'] })
    return this.#itemRegistry
  }

  #moves(): SymbolRegistry {
    this.#moveRegistry ??= loadSymbolRegistry(this.#rootPath, { headers: ['moves.h'] })
    return this.#moveRegistry
  }

  #requireSite(key: string): SpeciesSite {
    const site = this.#speciesSites().get(key)
    if (!site) throw new SpeciesFormsError(`This project declares no ${key}.`)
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
      throw new SpeciesFormsError(`${directory} is not readable`)
    }
  }

  #read(relative: string): string {
    try {
      return readFileSync(join(this.#rootPath, relative), 'utf8')
    } catch {
      throw new SpeciesFormsError(`${relative} is not readable`)
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Small shared helpers                                                       */
/* -------------------------------------------------------------------------- */

function fieldSymbol(blankedBody: string, field: string): string | null {
  const match = new RegExp(`\\.\\s*${field}\\s*=\\s*([A-Za-z_]\\w*)\\s*,`).exec(blankedBody)
  return match ? match[1] : null
}

function formChangeRowsEqual(a: FormChangeRow, b: FormChangeRow): boolean {
  return (
    a.method === b.method &&
    a.targetSpecies === b.targetSpecies &&
    a.param1 === b.param1 &&
    a.param2 === b.param2
  )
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

/** `MR_MIME` becomes `MrMime`, matching how the tables are already named. */
function pascalCase(key: string): string {
  return key
    .split('_')
    .filter((part) => part !== '')
    .map((part) => part[0].toUpperCase() + part.slice(1).toLowerCase())
    .join('')
}
