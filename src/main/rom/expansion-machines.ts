import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs'
import { extname, join, relative } from 'node:path'
import type {
  ChangeSetPreview,
  EggMoveEditRequest,
  LearnTablesView,
  MachineMoveEditRequest
} from '@gen3/contracts'
import {
  addEggMove,
  loadSymbolRegistry,
  planLearnsetWrite,
  readSpecies,
  readSpeciesLearnset,
  readSpeciesSymbols,
  readTable,
  removeEggMove,
  stringField,
  TMHM_CONSTANTS_PATH,
  projectSpeciesIcon,
  type LearnsetEdit,
  type MapWritePlan
} from '@gen3/expansion'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'
import { readProjectTrainerClassSummaries } from './expansion-trainer-classes'

/**
 * Machines and egg moves, answered from a project — the panel Species never
 * covered. `learnsets.ts`'s doc comment sets the rule this reuses: egg moves
 * are a table-valued field, edited as rows and written back as the array the
 * file already uses. `learnset-write.ts` already parses `egg_moves.h` and
 * writes it (`readSpeciesLearnset`, `addEggMove`, `removeEggMove`,
 * `planLearnsetWrite`); this module only converts the panel's numeric ids to
 * and from the move and species names that reader speaks.
 *
 * **Where machines live is not where the brief guessed, and it is worth
 * stating why.** `src/data/items.h`'s `[ITEM_TM_FOCUS_PUNCH]` entry has no
 * field naming a move — no `.move`, no `.holdEffectParam`. The name in the
 * designator *is* the move, and it is generated: `include/constants/items.h`
 * builds `ITEM_TM_FOCUS_PUNCH = ITEM_TM01` from `FOREACH_TM(F) F(FOCUS_PUNCH)
 * ...` in `include/constants/tms_hms.h`, and `include/item.h`'s
 * `GetItemTMHMMoveId` switches on that same macro to answer `MOVE_FOCUS_PUNCH`
 * — the function `ItemIdToBattleMoveId` actually calls when a TM is used. This
 * is the project's version of the ROM's `sTMHMMoves`: a table Species compat
 * never touches, kept apart from the item's name, price and description on
 * purpose (`learn-tables.ts`'s own doc comment says the same of the ROM:
 * "Compatibility says whether a species can learn TM26; nothing said TM26 is
 * Earthquake"). So the edit that actually changes what TM01 teaches is a
 * token in `tms_hms.h`'s `FOREACH_TM` list, not a line in `items.h`.
 *
 * **That token rename has one knock-on file, not zero.** `items.h`'s
 * `[ITEM_TM_FOCUS_PUNCH]` designator names a symbol that only exists because
 * `tms_hms.h` still calls `F(FOCUS_PUNCH)`; renaming that call without also
 * renaming the designator leaves `items.h` referring to an identifier the
 * build no longer generates, which does not compile. So one machine edit
 * writes two files: the macro list that decides the move, and the item
 * table's designator, kept in lockstep with it.
 *
 * **Nor is it two files project-wide.** `ITEM_TM_FOCUS_PUNCH` is the name
 * the whole project uses for TM01 — hidden items and object events in
 * `map.json`, `.pory`/`.inc` scripts, and C source all name a TM by this
 * generated constant, never by its numeric `ITEM_TM01`. A real `make rom` of
 * a scratch copy with only `tms_hms.h` and `items.h` rewritten produced
 * exactly one link error: `undefined reference to 'ITEM_TM_FOCUS_PUNCH'`
 * from `Route115_ObjectEvents`, where a hidden-item event still named the
 * old constant. `planConstantRename` below is what closes that gap: every
 * whole-word occurrence of the old constant anywhere the project could name
 * it, renamed in the same plan, so the batch either lands whole or not at
 * all.
 */

const ITEMS_PATH = 'src/data/items.h'

/* -------------------------------------------------------------------------- */
/* Machines                                                                   */
/* -------------------------------------------------------------------------- */

interface MachineToken {
  readonly name: string
  /** Character offset of the name itself (not the `F(` around it) in `source`. */
  readonly start: number
  readonly length: number
}

interface MachineTable {
  readonly path: string
  readonly source: string
  readonly tm: readonly MachineToken[]
  readonly hm: readonly MachineToken[]
}

/**
 * `FOREACH_TM`/`FOREACH_HM`, with the character offset of each move name.
 *
 * The same two blocks `learnset-write.ts`'s `readMachineMoves` matches — this
 * mirrors its regexes exactly, so the two agree on order and count — but that
 * function only returns the names. A splice needs to know *where* each one
 * sits, which is the part worth a second reader for.
 */
function readMachineTable(rootPath: string): MachineTable {
  const path = join(rootPath, TMHM_CONSTANTS_PATH)
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch {
    return { path, source: '', tm: [], hm: [] }
  }
  return {
    path,
    source,
    tm: extractCalls(source, 'FOREACH_TM'),
    hm: extractCalls(source, 'FOREACH_HM')
  }
}

function extractCalls(source: string, macro: string): MachineToken[] {
  const padded = `${source}\n\n`
  const block = new RegExp(`#define\\s+${macro}\\(F\\)([\\s\\S]*?)\\n\\s*\\n`).exec(padded)
  if (!block) return []

  const bodyStart = block.index + block[0].indexOf(block[1])
  const tokens: MachineToken[] = []
  for (const call of block[1].matchAll(/\bF\(\s*([A-Z0-9_]+)\s*\)/g)) {
    const nameStart = bodyStart + (call.index ?? 0) + call[0].indexOf(call[1])
    tokens.push({ name: call[1], start: nameStart, length: call[1].length })
  }
  return tokens
}

function machineLabel(index: number, tmCount: number): string {
  return index < tmCount
    ? `TM${String(index + 1).padStart(2, '0')}`
    : `HM${String(index - tmCount + 1).padStart(2, '0')}`
}

function projectMoveNames(rootPath: string): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  for (const record of readTable(rootPath, 'moves').records) {
    const name = stringField(record, 'name')
    if (name !== null) names.set(record.key, name)
  }
  return names
}

function readProjectMachines(rootPath: string): {
  readonly machines: LearnTablesView['machines']
  readonly issues: readonly string[]
} {
  const table = readMachineTable(rootPath)
  const issues: string[] = []
  if (table.tm.length === 0 && table.hm.length === 0) {
    issues.push(
      `${TMHM_CONSTANTS_PATH}: FOREACH_TM and FOREACH_HM could not be read, so no machines are shown.`
    )
  }

  const moveRegistry = loadSymbolRegistry(rootPath, { headers: ['moves.h'] })
  const moveNames = projectMoveNames(rootPath)
  const tokens = [...table.tm, ...table.hm]
  let unresolved = 0

  const machines = tokens.map((token, index) => {
    const constant = `MOVE_${token.name}`
    const moveId = moveRegistry.values.get(constant)
    if (moveId === undefined) unresolved += 1
    return {
      index,
      label: machineLabel(index, table.tm.length),
      moveId: moveId ?? 0,
      moveName: moveNames.get(constant) ?? constant
    }
  })

  if (unresolved > 0) {
    issues.push(
      `${TMHM_CONSTANTS_PATH}: ${unresolved} machine move${unresolved === 1 ? '' : 's'} named there are ` +
        `not declared in include/constants/moves.h, and show as move 0.`
    )
  }

  return { machines, issues }
}

function projectMoveCatalog(rootPath: string): LearnTablesView['moveCatalog'] {
  const registry = loadSymbolRegistry(rootPath, { headers: ['moves.h'] })
  const names = projectMoveNames(rootPath)
  const byId = new Map<number, string>()
  for (const [constant, id] of registry.values) {
    if (!constant.startsWith('MOVE_') || byId.has(id)) continue
    byId.set(id, names.get(constant) ?? constant)
  }
  return [...byId.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.id - b.id)
}

/**
 * Renames one machine's item-table designator to match a new move token.
 *
 * Only the `[ITEM_TM_<NAME>]`/`[ITEM_HM_<NAME>]` designator changes — the
 * item's `.name`, `.price` and `.description` are positional (`"TM01"`), not
 * move-based, and stay exactly as written. Returns null, with a note, for a
 * project whose `items.h` does not declare the entry this slot's old token
 * names: the machine still changes in `tms_hms.h` either way.
 */
function planItemsDesignatorRename(
  rootPath: string,
  kind: 'TM' | 'HM',
  oldToken: string,
  newToken: string,
  notes: string[]
): MapWritePlan | null {
  if (oldToken === newToken) return null

  const path = join(rootPath, ITEMS_PATH)
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch {
    notes.push(
      `${ITEMS_PATH} could not be read, so its ITEM_${kind}_${oldToken} row keeps that name.`
    )
    return null
  }

  const pattern = new RegExp(`\\[\\s*ITEM_${kind}_${oldToken}\\s*\\]`)
  const match = pattern.exec(source)
  if (!match) {
    notes.push(
      `${ITEMS_PATH} declares no ITEM_${kind}_${oldToken} entry, so no row there was renamed; ` +
        `${TMHM_CONSTANTS_PATH} still changed.`
    )
    return null
  }

  const replaced = match[0].replace(oldToken, newToken)
  const after =
    source.slice(0, match.index) + replaced + source.slice(match.index + match[0].length)

  return {
    path,
    before: source,
    after,
    reason: `ITEM_${kind}_${oldToken} is now ITEM_${kind}_${newToken}`,
    unchanged: false,
    wasCanonical: true
  }
}

/* -------------------------------------------------------------------------- */
/* Project-wide constant rename                                              */
/* -------------------------------------------------------------------------- */

/**
 * Where the rename scan looks, matching what actually names a TM/HM item:
 * hidden items and object events in `map.json`, `.pory` script source and
 * its compiled `.inc`, and C source and headers under `src` and `include`.
 * Nothing outside these three roots names an item by its `ITEM_TM_`/
 * `ITEM_HM_` constant.
 */
const RENAME_ROOTS: ReadonlyArray<{
  readonly dir: string
  readonly extensions: readonly string[]
}> = [
  { dir: 'data', extensions: ['.json', '.pory', '.inc'] },
  { dir: 'src', extensions: ['.c', '.h'] },
  { dir: 'include', extensions: ['.h'] }
]

const RENAME_SKIP_DIRECTORIES = new Set(['.git', 'build'])

/**
 * Every file the rename scan should read, skipping a `.inc` that has a
 * sibling `.pory` — that file is the poryscript compiler's own output, not a
 * second source, the same rule `symbol-usage.ts`'s census applies to flags
 * and variables. A map not yet converted to poryscript has only the `.inc`,
 * which is then the real source and is walked.
 */
function* walkRenameCandidates(rootPath: string): Generator<string> {
  for (const { dir, extensions } of RENAME_ROOTS) {
    yield* walkForRename(join(rootPath, dir), extensions)
  }
}

function* walkForRename(directory: string, extensions: readonly string[]): Generator<string> {
  let entries: Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (RENAME_SKIP_DIRECTORIES.has(entry.name)) continue
      yield* walkForRename(join(directory, entry.name), extensions)
    } else if (entry.isFile()) {
      const extension = extname(entry.name)
      if (!extensions.includes(extension)) continue
      if (extension === '.inc') {
        const pory = join(directory, `${entry.name.slice(0, -'.inc'.length)}.pory`)
        if (existsSync(pory)) continue
      }
      yield join(directory, entry.name)
    }
  }
}

/** Whole-word occurrences of `constant` on each line of `source`. */
function countMatchingLines(source: string, constant: string): number {
  const line = new RegExp(`\\b${constant}\\b`)
  return source.split('\n').filter((text) => line.test(text)).length
}

/**
 * Renames one project constant everywhere it is named outside the two files
 * the machine edit itself already rewrote.
 *
 * A plain whole-word text replacement, not a symbol-aware one — the same
 * trade `symbol-usage.ts` makes for the same files, and the right one here:
 * a `.pory`/`.inc`/`.c`/`.h` front end that actually parsed these languages
 * does not exist in this codebase, and the constant's spelling is specific
 * enough (`ITEM_TM_FOCUS_PUNCH`, not `TM`) that a whole-word match cannot
 * catch anything but the item itself.
 */
function planConstantRename(
  rootPath: string,
  oldConstant: string,
  newConstant: string,
  exclude: ReadonlySet<string>
): MapWritePlan[] {
  const pattern = new RegExp(`\\b${oldConstant}\\b`, 'g')
  const plans: MapWritePlan[] = []

  for (const path of walkRenameCandidates(rootPath)) {
    if (exclude.has(path)) continue

    const before = readFileSync(path, 'utf8')
    pattern.lastIndex = 0
    if (!pattern.test(before)) continue

    const lines = countMatchingLines(before, oldConstant)
    pattern.lastIndex = 0
    const after = before.replace(pattern, newConstant)

    plans.push({
      path,
      before,
      after,
      reason: `${relative(rootPath, path)}: ${lines} line${lines === 1 ? '' : 's'} renamed from ${oldConstant} to ${newConstant}`,
      unchanged: false,
      wasCanonical: true
    })
  }

  return plans
}

/**
 * Refuses a rename that would give two machines of the same kind the same
 * item constant — `F(POUND)` twice in `FOREACH_TM` generates `ITEM_TM_POUND`
 * twice, which does not compile. `FOREACH_HM` having its own `POUND` is a
 * different constant (`ITEM_HM_POUND`) and does not collide, so only the
 * target's own list is checked.
 */
function findTokenCollisions(
  sameKindTokens: readonly MachineToken[],
  target: MachineToken,
  newToken: string
): readonly MachineToken[] {
  return sameKindTokens.filter((token) => token !== target && token.name === newToken)
}

export function previewMachineMoveEditForProject(
  session: ExpansionDocumentSession,
  request: MachineMoveEditRequest
): ChangeSetPreview {
  const rootPath = session.rootPath
  const table = readMachineTable(rootPath)
  const tokens = [...table.tm, ...table.hm]
  const target = tokens[request.index]
  if (!target) {
    throw new Error(
      `This project declares ${tokens.length} machines (TM01–${machineLabel(
        Math.max(tokens.length - 1, 0),
        table.tm.length
      )}); there is no machine ${request.index}.`
    )
  }

  const moveRegistry = loadSymbolRegistry(rootPath, { headers: ['moves.h'] })
  const newName = moveRegistry.names.get(request.moveId)
  if (!newName || !newName.startsWith('MOVE_')) {
    throw new Error(
      `Move ${request.moveId} is not one this project's include/constants/moves.h declares, so it ` +
        `cannot be written into ${TMHM_CONSTANTS_PATH}.`
    )
  }
  const newToken = newName.slice('MOVE_'.length)
  const label = machineLabel(request.index, table.tm.length)
  const kind: 'TM' | 'HM' = request.index < table.tm.length ? 'TM' : 'HM'

  const notes: string[] = []
  const plans: MapWritePlan[] = []

  if (target.name !== newToken) {
    const sameKindTokens = kind === 'TM' ? table.tm : table.hm
    const collisions = findTokenCollisions(sameKindTokens, target, newToken)
    if (collisions.length > 0) {
      const collisionLabels = collisions.map((token) =>
        machineLabel(tokens.indexOf(token), table.tm.length)
      )
      throw new Error(
        `ITEM_${kind}_${newToken} already exists: ${collisionLabels.length} other machine` +
          `${collisionLabels.length === 1 ? '' : 's'} (${collisionLabels.join(', ')}) already ` +
          `teaches ${newName}, so ${label} cannot rename to it too without two machines colliding ` +
          `on the same item constant.`
      )
    }

    const after =
      table.source.slice(0, target.start) +
      newToken +
      table.source.slice(target.start + target.length)
    plans.push({
      path: table.path,
      before: table.source,
      after,
      reason: `${label} teaches ${newName}`,
      unchanged: false,
      wasCanonical: true
    })

    const itemsPlan = planItemsDesignatorRename(rootPath, kind, target.name, newToken, notes)
    if (itemsPlan) plans.push(itemsPlan)

    const oldConstant = `ITEM_${kind}_${target.name}`
    const newConstant = `ITEM_${kind}_${newToken}`
    const exclude = new Set([table.path, join(rootPath, ITEMS_PATH)])
    plans.push(...planConstantRename(rootPath, oldConstant, newConstant, exclude))
  }

  return stage(session, plans, `${label} already teaches ${newName}`, notes)
}

/* -------------------------------------------------------------------------- */
/* Egg moves                                                                  */
/* -------------------------------------------------------------------------- */

function titleCase(screamingSnake: string): string {
  return screamingSnake
    .toLowerCase()
    .split('_')
    .filter((part) => part !== '')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function speciesDisplayName(
  constant: string,
  speciesRecords: ReturnType<typeof readSpecies>
): string {
  const record = speciesRecords.byKey.get(constant)
  const declared = record ? stringField(record, 'speciesName') : null
  return declared ?? titleCase(constant.replace(/^SPECIES_/, ''))
}

function readProjectEggMoves(rootPath: string): {
  readonly eggMoves: LearnTablesView['eggMoves']
  readonly issues: readonly string[]
} {
  const symbols = readSpeciesSymbols(rootPath)
  const speciesRegistry = loadSymbolRegistry(rootPath, { headers: ['species.h'] })
  const moveRegistry = loadSymbolRegistry(rootPath, { headers: ['moves.h'] })
  const moveNames = projectMoveNames(rootPath)
  const speciesRecords = readSpecies(rootPath)
  const issues: string[] = []

  const eggMoves: Array<LearnTablesView['eggMoves'][number]> = []
  for (const entry of symbols.values()) {
    if (entry.egg === null) continue
    const id = speciesRegistry.values.get(entry.species)
    if (id === undefined) continue

    let learnset: ReturnType<typeof readSpeciesLearnset>
    try {
      learnset = readSpeciesLearnset(rootPath, entry.species)
    } catch (cause) {
      issues.push(cause instanceof Error ? cause.message : `${entry.species}: could not be read`)
      continue
    }

    eggMoves.push({
      species: id,
      speciesName: speciesDisplayName(entry.species, speciesRecords),
      // Coloured by the shared icon palette the game uses, not the species'
      // battle palette — those give a black Poochyena and a beige Tentacool.
      // `species-icons.ts` reads `.iconPalIndex` and the six palette files.
      speciesIcon: projectSpeciesIcon(rootPath, entry.species),
      moves: learnset.eggMoves.map((move) => moveRegistry.values.get(move) ?? 0),
      moveNames: learnset.eggMoves.map((move) => moveNames.get(move) ?? move)
    })
  }

  eggMoves.sort((a, b) => a.species - b.species)
  return { eggMoves, issues }
}

/**
 * The panel sends every move it wants a species to have; `addEggMove` and
 * `removeEggMove` add or remove one at a time. This is the multiset diff
 * between the two, matched positionally so a move present in both is left
 * alone rather than removed and re-added — which matters because `addEggMove`
 * refuses a move the array already has.
 */
function diffEggMoves(
  current: readonly string[],
  desired: readonly string[]
): { readonly removed: readonly string[]; readonly added: readonly string[] } {
  const remaining = [...current]
  const added: string[] = []
  for (const move of desired) {
    const index = remaining.indexOf(move)
    if (index === -1) added.push(move)
    else remaining.splice(index, 1)
  }
  return { removed: remaining, added }
}

export function previewEggMoveEditForProject(
  session: ExpansionDocumentSession,
  request: EggMoveEditRequest
): ChangeSetPreview {
  const rootPath = session.rootPath
  const speciesRegistry = loadSymbolRegistry(rootPath, { headers: ['species.h'] })
  const moveRegistry = loadSymbolRegistry(rootPath, { headers: ['moves.h'] })

  const speciesConstant = speciesRegistry.names.get(request.species)
  if (!speciesConstant) {
    throw new Error(
      `Species ${request.species} is not one this project's include/constants/species.h declares.`
    )
  }

  const current = readSpeciesLearnset(rootPath, speciesConstant)
  if (current.eggSymbol === null) {
    throw new Error(
      `${speciesConstant} states no .eggMoveLearnset of its own — its entry is written by a macro ` +
        `— so there is no array here to edit.`
    )
  }

  const desiredNames: string[] = []
  for (const moveId of request.moves) {
    const name = moveRegistry.names.get(moveId)
    if (!name || !name.startsWith('MOVE_')) {
      throw new Error(
        `Move ${moveId} is not one this project's include/constants/moves.h declares.`
      )
    }
    desiredNames.push(name)
  }

  const { removed, added } = diffEggMoves(current.eggMoves, desiredNames)
  const label = `${speciesDisplayName(speciesConstant, readSpecies(rootPath))}'s egg moves`

  if (removed.length === 0 && added.length === 0) {
    return stage(session, [], `${label} already read that way`, [])
  }

  const edits: LearnsetEdit[] = [
    ...removed.map((move) => removeEggMove(speciesConstant, move)),
    ...added.map((move) => addEggMove(speciesConstant, move))
  ]

  const plan = planLearnsetWrite(rootPath, edits)
  return stage(session, [plan], `${label} already read that way`, plan.notes)
}

/* -------------------------------------------------------------------------- */
/* Combined read                                                             */
/* -------------------------------------------------------------------------- */

export function readLearnTablesForProject(session: ExpansionDocumentSession): LearnTablesView {
  const machines = readProjectMachines(session.rootPath)
  const eggMoves = readProjectEggMoves(session.rootPath)
  // Trainer Classes reads this view too, so the third table is filled here
  // rather than through a second channel the renderer would have to choose
  // between -- the choice belongs in main, and this is main.
  const classes = readProjectTrainerClassSummaries(session)

  return {
    machines: machines.machines,
    eggMoves: eggMoves.eggMoves,
    classes: [...classes.classes],
    moveCatalog: projectMoveCatalog(session.rootPath),
    issues: [...machines.issues, ...eggMoves.issues, ...classes.issues]
  }
}

/* -------------------------------------------------------------------------- */
/* Staging                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * One or more file rewrites, staged as the preview the card will apply.
 *
 * Copied from `expansion-learnsets.ts`'s helper of the same name: batched
 * with `batchPlan` when there is more than one file, because a machine edit
 * that renamed the move in `tms_hms.h` but not the designator in `items.h`
 * would leave the project in a state that does not compile.
 */
function stage(
  session: ExpansionDocumentSession,
  plans: readonly MapWritePlan[],
  unchangedReason: string,
  notes: readonly string[]
): ChangeSetPreview {
  const changed = plans.filter((plan) => !plan.unchanged)
  const id = randomUUID()
  const reason = plans[0]?.reason ?? 'Nothing to change'

  if (changed.length > 0) {
    session.stage(id, changed.length === 1 ? changed[0] : batchPlan(reason, changed))
  }

  return {
    id,
    title: reason,
    changedByteCount: changed.reduce(
      (total, plan) => total + Math.abs(plan.after.length - plan.before.length),
      0
    ),
    canApply: changed.length > 0,
    blockedReason: changed.length > 0 ? null : unchangedReason,
    patches: [],
    files: changed.map((plan) => ({
      path: relative(session.rootPath, plan.path),
      summary: notes.length > 0 ? `${plan.reason} — ${notes.join('; ')}` : plan.reason,
      byteDelta: plan.after.length - plan.before.length
    }))
  }
}
