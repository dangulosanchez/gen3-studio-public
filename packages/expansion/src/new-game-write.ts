import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { blankComments, findDeclarationBody, splitTopLevel, type SourceSpan } from './c-reader'
import { loadSymbolRegistry, resolve, type SymbolRegistry } from './symbols'

/**
 * What a new game does, as a source project states it — and rewriting it.
 *
 * The ROM backend patches compiled ARM to move the start, change the money and
 * swap the starters. A project says all three in C, in four different files,
 * and none of them look like the ROM's three tables. Everything below was read
 * out of pokeemerald-expansion 1.17 rather than carried over from vanilla, and
 * two of the things found there are the reason this module is shaped the way it
 * is.
 *
 * **The start is not a constant in `NewGameInitData`.** It is two
 * `SetWarpDestination` calls inside `WarpToTruck`, one guarded by `IS_FRLG` and
 * one by its `else`. `IS_FRLG` is `include/constants/global.h` reacting to
 * `FIRERED`/`LEAFGREEN`, which the Makefile only defines for `make firered` /
 * `make leafgreen`, so exactly one of the two calls is the start of any given
 * build and the other is dead code in it. A reader that reported "the start" as
 * a single value would be right half the time and silently wrong the rest, so
 * every call is reported with the build it applies to, and an edit that does not
 * say which one it means gets the one this build compiles.
 *
 * The same shape decides the starters. `sStarterMon` in `src/starter_choose.c`
 * holds three *macros* — `GRASS_STARTER`, `FIRE_STARTER`, `WATER_STARTER` —
 * each defined ten lines above as `(IS_FRLG ? SPECIES_BULBASAUR : SPECIES_TREECKO)`.
 * So the array element is not a species and never was; the species is one arm of
 * a ternary in a `#define`. Writing `SPECIES_X` over the array element would
 * compile and would leave the project's own macro defined and unused, which is
 * why this writes the arm instead.
 *
 * **`-1, -1` is not "position unknown".** `SetPlayerCoordsFromWarp` takes a
 * valid `warpId` first, then non-negative `x`/`y`, and only then falls back to
 * the middle of the map. The Emerald truck call passes `WARP_ID_NONE, -1, -1`,
 * so the player starts at the centre of `MAP_INSIDE_OF_TRUCK` — a real answer, and
 * one a panel has to be able to show as "centre of the map" rather than as blank
 * fields.
 *
 * Two rules are inherited from `fly-destinations.ts` and hold here without
 * change. A map is written `MAP_GROUP(MAP_X), MAP_NUM(MAP_X)`, because the two
 * numbers are the preprocessor's output and nobody puts them in a hand-edited
 * file on purpose. And a constant the project does not declare is refused by
 * name — `SPECIES_`, `ITEM_`, `MAP_` and `DIFFICULTY_` all resolve out of
 * `include/constants/`, and a name that is not in there is a build error rather
 * than a difference of opinion.
 *
 * Every write is a splice of the span of one value. Nothing is re-emitted: not
 * the call, not the array, not the `#define`. After splicing, the produced text
 * is re-read with the same finders and required to differ from the original at
 * exactly the addressed values — an independent check that catches a splice that
 * landed on the wrong offsets before it reaches somebody's build.
 */

/** `WarpToTruck`, `SetMoney`, `SetCoins` and the difficulty all live here. */
export const NEW_GAME_PATH = 'src/new_game.c'

/** `sStarterMon` and the three `*_STARTER` macros behind it. */
export const STARTERS_PATH = 'src/starter_choose.c'

/** `sMalePresetNames` / `sFemalePresetNames`, offered on the naming screen. */
export const PRESET_NAMES_PATH = 'src/main_menu.c'

/** `sNewGamePCItems`, the only items a new save begins with. */
export const PC_ITEMS_PATH = 'src/player_pc.c'

/** The function every other new-game fact is read out of. */
const INIT_FUNCTION = 'NewGameInitData'

export const STARTER_SYMBOL = 'sStarterMon'
export const MALE_PRESET_SYMBOL = 'sMalePresetNames'
export const FEMALE_PRESET_SYMBOL = 'sFemalePresetNames'
export const PC_ITEMS_SYMBOL = 'sNewGamePCItems'

const WARP_CALL = 'SetWarpDestination'
const MONEY_CALL = 'SetMoney'
const COINS_CALL = 'SetCoins'
const DIFFICULTY_CALL = 'SetCurrentDifficultyLevel'

const IDENTIFIER = /^[A-Za-z_]\w*$/
const MAP_CONSTANT = /^MAP_[A-Za-z0-9_]*$/
const SPECIES_CONSTANT = /^SPECIES_[A-Za-z0-9_]*$/
const ITEM_CONSTANT = /^ITEM_[A-Za-z0-9_]*$/
const DIFFICULTY_CONSTANT = /^DIFFICULTY_[A-Za-z0-9_]*$/

/**
 * The headers a new game's vocabulary comes from, and only those.
 *
 * `symbols.ts` warns that loading every header pulls hundreds of names into one
 * namespace where a collision shadows something silently, so each of these is
 * here for a named refusal: maps for the start, species for the starters, items
 * for the PC box, difficulty for the level `NewGameInitData` sets, coins for
 * `MAX_COINS`, and `global.h` for `PLAYER_NAME_LENGTH`.
 */
const NEW_GAME_HEADERS = [
  'map_groups.h',
  'species.h',
  'items.h',
  'difficulty.h',
  'coins.h',
  'global.h'
] as const

/** `include/money.h` is not under `include/constants/`, so it is read by hand. */
const MONEY_HEADER = 'include/money.h'

/** Used only if `include/money.h` cannot be read; a read that falls back says so. */
const ASSUMED_MAX_MONEY = 999999

/** Used only if `global.h` does not declare it. Emerald's value. */
const ASSUMED_NAME_LENGTH = 7

export class NewGameError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NewGameError'
  }
}

/* -------------------------------------------------------------------------- */
/* What a new game does                                                       */
/* -------------------------------------------------------------------------- */

/** Which builds compile a given start call. */
export type StartAppliesTo =
  /** No guard at all — every build takes it. */
  | 'always'
  /** Behind `IS_FRLG` (or `#ifdef FIRERED`): the FireRed/LeafGreen builds. */
  | 'frlg'
  /** The `else` of that, or `!IS_FRLG`: the Emerald build. */
  | 'non-frlg'
  /** Guarded by something this reader does not interpret. `condition` says what. */
  | 'unknown'

/** How a start call names its destination map, mirroring `FlyRowShape`. */
export type StartMapShape =
  /** `MAP_GROUP(MAP_X), MAP_NUM(MAP_X)` — both macros name one map. */
  | 'pair'
  /** The two macros name different maps. Kept apart, never collapsed. */
  | 'split'
  /** Neither argument is a `MAP_GROUP`/`MAP_NUM` macro. */
  | 'literal'

export interface NewGameStart {
  /** Position among the start calls, and the handle an edit addresses one by. */
  readonly index: number
  /** The guard's text as written, or null when the call has no guard. */
  readonly condition: string | null
  readonly appliesTo: StartAppliesTo
  /** Null when `appliesTo` is `unknown` — the reader will not guess. */
  readonly active: boolean | null
  readonly shape: StartMapShape
  /** The map both macros name, or null unless `shape` is `pair`. */
  readonly mapId: string | null
  readonly groupMap: string | null
  readonly numberMap: string | null
  /** Resolved from `map_groups.h`; null when the project does not declare it. */
  readonly group: number | null
  readonly number: number | null
  /** `WARP_ID_NONE`, as written. */
  readonly warpId: string
  /** The x argument as written — `-1` is a value, see `positionMeaning`. */
  readonly x: string
  readonly y: string
  /** Where the player actually lands, in a sentence, per `SetPlayerCoordsFromWarp`. */
  readonly positionMeaning: string
  /** The whole call as written, for a caller that wants to show it. */
  readonly source: string
  /** One-based line in `new_game.c`. */
  readonly line: number
}

/** A number or constant `NewGameInitData` passes to one of its setters. */
export interface NewGameValue {
  /** The argument exactly as written — `3000`, or `DIFFICULTY_NORMAL`. */
  readonly expression: string
  /** Its value when it is a literal or a resolvable constant, else null. */
  readonly value: number | null
  readonly line: number
}

export interface StarterSlot {
  /** 0, 1, 2 — the order `sStarterMon` declares, which is the order Birch offers. */
  readonly index: number
  /** The array element as written: `GRASS_STARTER`. */
  readonly entry: string
  /** The `#define` the element names, when it is one this file declares. */
  readonly macro: string | null
  /** The two arms of the macro's `IS_FRLG` ternary, when it is one. */
  readonly frlgSpecies: string | null
  readonly nonFrlgSpecies: string | null
  /** The species this build compiles, resolved through the macro when there is one. */
  readonly species: string | null
  readonly speciesId: number | null
  /** False when nothing in the chain is a plain species constant this tool can move. */
  readonly editable: boolean
  /** Set when `editable` is false, saying what was found instead. */
  readonly reason: string | null
  /** One-based line of the value a write would replace. */
  readonly line: number
}

export interface PcItemSlot {
  readonly index: number
  /** `ITEM_POTION`, as written. */
  readonly item: string
  readonly itemId: number | null
  /** The quantity as written — the array terminates on `ITEM_NONE` *or* on `0`. */
  readonly quantity: string
  readonly quantityValue: number | null
  /** False for the `{ ITEM_NONE, 0 }` terminator, which is not an item. */
  readonly given: boolean
  readonly line: number
}

export type PresetGender = 'male' | 'female'

export interface PresetName {
  readonly index: number
  /** The text between the quotes. */
  readonly name: string
  readonly line: number
}

export interface NewGameSetup {
  readonly rootPath: string
  /**
   * The build the Makefile produces by default.
   *
   * `GAME_VERSION ?= EMERALD` at the top of the Makefile, overridden to FIRERED
   * or LEAFGREEN only by `make firered` / `make leafgreen`. It decides which
   * arm of every `IS_FRLG` in this domain is live, so it is read rather than
   * assumed, and a caller building the other target can pass its own.
   */
  readonly gameVersion: string
  readonly frlgBuild: boolean
  /** The function the start calls were found in — `WarpToTruck` today. */
  readonly warpFunction: string
  /** Every `SetWarpDestination` in it, in order. */
  readonly starts: readonly NewGameStart[]
  /** The one this build compiles, or null when that is not a single call. */
  readonly activeStart: NewGameStart | null
  /** `SetMoney(&gSaveBlock1Ptr->money, ...)`. */
  readonly money: NewGameValue | null
  readonly coins: NewGameValue | null
  /** `SetCurrentDifficultyLevel(...)` — expansion sets one, vanilla has none. */
  readonly difficulty: NewGameValue | null
  readonly starters: readonly StarterSlot[]
  readonly pcItems: readonly PcItemSlot[]
  readonly presetNames: Readonly<Record<PresetGender, readonly PresetName[]>>
  /**
   * Flags `NewGameInitData` sets before handing over — badges included.
   *
   * Empty in this project, which is the answer to "does a new game start with
   * badges": no, and there is nowhere it could be hiding, because `ClearSav1`
   * has already zeroed the flag block by the time this runs.
   */
  readonly flagsSet: readonly string[]
  /** Items put straight into the bag. Empty: `ClearBag()` is the only bag call. */
  readonly bagItems: readonly string[]
  /**
   * Whether the save stores a rival name a person could edit.
   *
   * It does not, on an Emerald build. `gSaveBlock1Ptr->rivalName` is only
   * written under `IS_FRLG`, and `ExpandPlaceholder_RivalName` returns
   * `gText_ExpandedPlaceholder_May`/`_Brendan` by the player's gender — so the
   * rival's name is a text string, not a new-game setting, and this says so
   * instead of offering a field that would do nothing.
   */
  readonly rivalName: string | null
  readonly maxMoney: number
  readonly playerNameLength: number
  /** Anything read that a panel should show but that is not itself a setting. */
  readonly notes: readonly string[]
}

export interface NewGameReadOptions {
  readonly symbols?: SymbolRegistry
  /** Overrides the Makefile's default target, for reading a `make firered` build. */
  readonly frlgBuild?: boolean
}

/**
 * Everything a "what does a new game do" panel needs, in one call.
 *
 * Four files, because that is where the answers are; a caller that had to make
 * four reads would also have to know which file holds which, and that is this
 * module's knowledge and not a panel's.
 */
export function readNewGameSetup(rootPath: string, options: NewGameReadOptions = {}): NewGameSetup {
  const notes: string[] = []
  const symbols = options.symbols ?? loadSymbolRegistry(rootPath, { headers: NEW_GAME_HEADERS })

  const gameVersion = readGameVersion(rootPath, notes)
  const frlgBuild = options.frlgBuild ?? gameVersion !== 'EMERALD'

  const newGame = readSource(rootPath, NEW_GAME_PATH)
  const starterSource = tryReadSource(rootPath, STARTERS_PATH, notes)
  const presetSource = tryReadSource(rootPath, PRESET_NAMES_PATH, notes)
  const pcSource = tryReadSource(rootPath, PC_ITEMS_PATH, notes)

  const warps = findStartCalls(newGame, notes)
  const starts = warps.calls.map((_, index) =>
    describeStart(newGame, warps, index, frlgBuild, symbols)
  )
  const live = starts.filter((start) => start.active === true)
  if (live.length !== 1) {
    notes.push(
      live.length === 0
        ? `No ${WARP_CALL} in ${warps.functionName} applies to a ${gameVersion} build, so this ` +
            `reader cannot say where a new game starts.`
        : `${live.length} of ${warps.functionName}'s ${WARP_CALL} calls apply to a ${gameVersion} ` +
            `build; the last one to run wins and this reader will not guess which that is.`
    )
  }

  // Stated as a note rather than left for somebody to infer from a null field:
  // the rival's name is only a save value under IS_FRLG, and on an Emerald build
  // it is `gText_ExpandedPlaceholder_May`/`_Brendan` chosen by the player's
  // gender in `ExpandPlaceholder_RivalName`. Editing it is a text change.
  notes.push(
    frlgBuild
      ? 'The rival is named on the naming screen and stored in the save; a new game does not fix it.'
      : 'This build stores no rival name. `ExpandPlaceholder_RivalName` returns ' +
          'gText_ExpandedPlaceholder_May or _Brendan by the player’s gender, so changing the rival’s ' +
          'name is a text edit in src/strings.c, not a new-game setting.'
  )

  const init = requireFunctionBody(newGame, INIT_FUNCTION)
  const money = valueAt(newGame, findCalls(newGame, init, MONEY_CALL)[0], 1, symbols)
  const coins = valueAt(newGame, findCalls(newGame, init, COINS_CALL)[0], 0, symbols)
  const difficulty = valueAt(newGame, findCalls(newGame, init, DIFFICULTY_CALL)[0], 0, symbols)
  if (money === null) notes.push(`${INIT_FUNCTION} makes no ${MONEY_CALL} call.`)

  return {
    rootPath,
    gameVersion,
    frlgBuild,
    warpFunction: warps.functionName,
    starts,
    activeStart: live.length === 1 ? live[0] : null,
    money,
    coins,
    difficulty,
    starters:
      starterSource === null ? [] : readStarters(starterSource, frlgBuild, symbols, notes).slots,
    pcItems: pcSource === null ? [] : readPcItems(pcSource, symbols, notes).slots,
    presetNames: {
      male: presetSource === null ? [] : readPresets(presetSource, MALE_PRESET_SYMBOL, notes),
      female: presetSource === null ? [] : readPresets(presetSource, FEMALE_PRESET_SYMBOL, notes)
    },
    flagsSet: callArguments(newGame, init, 'FlagSet'),
    bagItems: callArguments(newGame, init, 'AddBagItem'),
    rivalName: null,
    maxMoney: readMaxMoney(rootPath, notes),
    playerNameLength: resolve(symbols, 'PLAYER_NAME_LENGTH') ?? ASSUMED_NAME_LENGTH,
    notes
  }
}

/* -------------------------------------------------------------------------- */
/* The write contract                                                         */
/* -------------------------------------------------------------------------- */

export interface NewGameChange {
  /** `start.map`, `money`, `starter[0]`, `preset.male[3]`, `pcItem[0].quantity`. */
  readonly field: string
  readonly before: string
  readonly after: string
  /** One-based line of the value in its own file. */
  readonly line: number
}

export interface NewGameWritePlan {
  /** Absolute, as `applyNewGameWrite` will open it. */
  readonly path: string
  /** The same file relative to the project root, for a message a person reads. */
  readonly relativePath: string
  readonly before: string
  readonly after: string
  readonly reason: string
  /** True when the edit made no difference, so nothing needs writing. */
  readonly unchanged: boolean
  readonly changes: readonly NewGameChange[]
  /** Observations that do not stop the write. */
  readonly notes: readonly string[]
}

export interface NewGameWriteOptions {
  readonly symbols?: SymbolRegistry
  /**
   * The file's text, instead of reading it from disk.
   *
   * Lets a caller chain two plans over one file — set the money and the start in
   * one change set — by passing the first plan's `after` to the second. A plan
   * made against the file on disk would fail its own precondition once the first
   * had been applied.
   */
  readonly source?: string
  /** Overrides the Makefile's default target; see `NewGameSetup.gameVersion`. */
  readonly frlgBuild?: boolean
}

export function applyNewGameWrite(plan: NewGameWritePlan): void {
  if (plan.unchanged) return

  // Refuse if the file moved under us since planning, rather than clobbering
  // somebody else's edit — the precondition every writer in this package holds.
  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new NewGameError(
      `${plan.relativePath} changed since this edit was planned; re-read the new game setup and ` +
        `try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

export function invertNewGameWrite(plan: NewGameWritePlan): NewGameWritePlan {
  return {
    path: plan.path,
    relativePath: plan.relativePath,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    changes: plan.changes.map((change) => ({
      field: change.field,
      before: change.after,
      after: change.before,
      line: change.line
    })),
    notes: []
  }
}

/* -------------------------------------------------------------------------- */
/* new_game.c — the start, the money, the coins, the difficulty               */
/* -------------------------------------------------------------------------- */

export interface NewGameChanges {
  /**
   * Where a new game starts, as a map constant — `MAP_EXAMPLE_TOWN`.
   *
   * Written as `MAP_GROUP(MAP_X), MAP_NUM(MAP_X)`, which is how the call is
   * written today and how the project names maps everywhere else. There is
   * deliberately no way to pass a group and a number.
   */
  readonly startMapId?: string
  /** `-1` for "wherever `warpId` says", which for `WARP_ID_NONE` is the map's centre. */
  readonly startX?: number
  readonly startY?: number
  /** A warp id, or `WARP_ID_NONE`. Numbers and the constant are both accepted. */
  readonly startWarpId?: string | number
  readonly money?: number
  readonly coins?: number
  /** A `DIFFICULTY_*` constant. */
  readonly difficulty?: string
}

export interface StartEditOptions extends NewGameWriteOptions {
  /**
   * Which `SetWarpDestination` to rewrite, when the guard makes it ambiguous.
   *
   * Left off, the edit goes to the call this build compiles. Passing an index
   * is how a caller edits the FireRed start from an Emerald checkout, and the
   * only way to edit at all when the guard is one this reader does not read.
   */
  readonly startIndex?: number
}

/**
 * Prepares a rewrite of the new-game values in `new_game.c`, without performing it.
 *
 * Only the arguments that change are replaced, each one the span of a single
 * argument inside its call. Nothing else moves — not the call's spacing, not the
 * `IS_FRLG` branch it sits in, not the surrounding function.
 */
export function planNewGameEdit(
  rootPath: string,
  changes: NewGameChanges,
  options: StartEditOptions = {}
): NewGameWritePlan {
  const wanted = Object.entries(changes).filter(([, value]) => value !== undefined)
  if (wanted.length === 0) {
    throw new NewGameError('A new game edit has to change at least one value')
  }

  const path = join(rootPath, NEW_GAME_PATH)
  const before = options.source ?? readSource(rootPath, NEW_GAME_PATH)
  const notes: string[] = []
  const symbols = options.symbols ?? loadSymbolRegistry(rootPath, { headers: NEW_GAME_HEADERS })
  const frlgBuild = options.frlgBuild ?? readGameVersion(rootPath, notes) !== 'EMERALD'

  const replacements: Replacement[] = []
  const touchesStart =
    changes.startMapId !== undefined ||
    changes.startX !== undefined ||
    changes.startY !== undefined ||
    changes.startWarpId !== undefined

  if (touchesStart) {
    const warps = findStartCalls(before, notes)
    const starts = warps.calls.map((_, index) =>
      describeStart(before, warps, index, frlgBuild, symbols)
    )
    const index = chooseStart(starts, warps.functionName, options.startIndex)
    const call = warps.calls[index]
    const start = starts[index]

    if (changes.startMapId !== undefined) {
      const mapId = requireMapConstant(changes.startMapId, symbols)
      replace(
        replacements,
        before,
        `start[${index}].map.group`,
        call.args[0],
        `MAP_GROUP(${mapId})`
      )
      replace(replacements, before, `start[${index}].map.number`, call.args[1], `MAP_NUM(${mapId})`)
      if (start.shape !== 'pair') {
        notes.push(
          `The call read ${start.groupMap ?? call.args[0].text} / ` +
            `${start.numberMap ?? call.args[1].text} before this edit; both arguments were ` +
            `rewritten to name ${mapId}.`
        )
      }
    }
    if (changes.startWarpId !== undefined) {
      replace(
        replacements,
        before,
        `start[${index}].warpId`,
        call.args[2],
        warpIdText(changes.startWarpId)
      )
    }
    if (changes.startX !== undefined) {
      replace(
        replacements,
        before,
        `start[${index}].x`,
        call.args[3],
        coordinate(changes.startX, 'x')
      )
    }
    if (changes.startY !== undefined) {
      replace(
        replacements,
        before,
        `start[${index}].y`,
        call.args[4],
        coordinate(changes.startY, 'y')
      )
    }
    if (start.active !== true) {
      notes.push(
        `This is ${warps.functionName}'s call for ${describeApplies(start)}, which is not what ` +
          `this checkout builds. The edit is real; it will not change where a new game starts ` +
          `until that build is made.`
      )
    }
  }

  const init = requireFunctionBody(before, INIT_FUNCTION)

  if (changes.money !== undefined) {
    const call = requireCall(before, init, MONEY_CALL, 2)
    replace(
      replacements,
      before,
      'money',
      call.args[1],
      String(requireMoney(changes.money, rootPath, notes))
    )
  }
  if (changes.coins !== undefined) {
    const call = requireCall(before, init, COINS_CALL, 1)
    replace(
      replacements,
      before,
      'coins',
      call.args[0],
      String(requireCoins(changes.coins, symbols))
    )
  }
  if (changes.difficulty !== undefined) {
    const call = requireCall(before, init, DIFFICULTY_CALL, 1)
    replace(
      replacements,
      before,
      'difficulty',
      call.args[0],
      requireDifficulty(changes.difficulty, symbols)
    )
  }

  const after = splice(before, replacements)
  verifyOnlyTheseChanged(before, after, replacements, (source) => newGameInventory(source))

  return plan(path, NEW_GAME_PATH, before, after, replacements, reasonFor(changes), notes)
}

/* -------------------------------------------------------------------------- */
/* starter_choose.c — the three Birch offers                                  */
/* -------------------------------------------------------------------------- */

export interface StarterEdit {
  /** 0, 1 or 2 — the order `sStarterMon` declares. */
  readonly slot: number
  /** A `SPECIES_*` constant this project declares. */
  readonly species: string
}

/**
 * Prepares a rewrite of one or more starters, without performing it.
 *
 * The value replaced is the arm of the `IS_FRLG` ternary this build compiles,
 * not the array element — see the file comment. When a project has flattened the
 * macros to plain species constants, the array element *is* the value and that
 * is what moves; either way it is one identifier's span.
 */
export function planStarterEdit(
  rootPath: string,
  edits: readonly StarterEdit[],
  options: NewGameWriteOptions = {}
): NewGameWritePlan {
  if (edits.length === 0) throw new NewGameError('A starter edit has to change at least one slot')

  const path = join(rootPath, STARTERS_PATH)
  const before = options.source ?? readSource(rootPath, STARTERS_PATH)
  const notes: string[] = []
  const symbols = options.symbols ?? loadSymbolRegistry(rootPath, { headers: NEW_GAME_HEADERS })
  const frlgBuild = options.frlgBuild ?? readGameVersion(rootPath, notes) !== 'EMERALD'

  const { slots, spans } = readStarters(before, frlgBuild, symbols, notes)
  refuseDuplicates(
    edits.map((edit) => `slot ${edit.slot}`),
    'starter'
  )
  const replacements: Replacement[] = []

  for (const edit of edits) {
    const slot = slots[edit.slot]
    if (!slot) {
      throw new NewGameError(
        `${STARTER_SYMBOL} declares ${slots.length} starters, so there is no slot ${edit.slot}`
      )
    }
    if (!slot.editable) {
      throw new NewGameError(
        `Starter slot ${edit.slot} cannot be rewritten: ${slot.reason ?? 'it is not a species constant'}`
      )
    }
    replace(
      replacements,
      before,
      `starter[${edit.slot}]`,
      spans[edit.slot],
      requireSpeciesConstant(edit.species, symbols)
    )
  }

  const after = splice(before, replacements)
  verifyOnlyTheseChanged(before, after, replacements, (source) =>
    starterInventory(source, frlgBuild, symbols)
  )

  const named = edits.map((edit) => `slot ${edit.slot} to ${edit.species.trim()}`).join(', ')
  return plan(path, STARTERS_PATH, before, after, replacements, `Set starter ${named}`, notes)
}

/* -------------------------------------------------------------------------- */
/* player_pc.c — what is waiting in the PC                                    */
/* -------------------------------------------------------------------------- */

export interface PcItemEdit {
  readonly index: number
  /** An `ITEM_*` constant this project declares. */
  readonly item?: string
  readonly quantity?: number
}

/**
 * Prepares a rewrite of existing `sNewGamePCItems` rows, without performing it.
 *
 * Rewrites rows; it does not add or remove them. The array terminates on the
 * first row whose item is `ITEM_NONE` *or* whose quantity is zero, so appending
 * means moving the terminator too — a different edit, and one a caller should
 * make deliberately rather than have inferred from a row index it passed.
 */
export function planPcItemEdit(
  rootPath: string,
  edits: readonly PcItemEdit[],
  options: NewGameWriteOptions = {}
): NewGameWritePlan {
  if (edits.length === 0) throw new NewGameError('A PC item edit has to change at least one row')

  const path = join(rootPath, PC_ITEMS_PATH)
  const before = options.source ?? readSource(rootPath, PC_ITEMS_PATH)
  const notes: string[] = []
  const symbols = options.symbols ?? loadSymbolRegistry(rootPath, { headers: NEW_GAME_HEADERS })

  refuseDuplicates(
    edits.map((edit) => `row ${edit.index}`),
    'PC item'
  )
  const { slots, spans } = readPcItems(before, symbols, notes)
  const replacements: Replacement[] = []

  for (const edit of edits) {
    const slot = slots[edit.index]
    if (!slot) {
      throw new NewGameError(
        `${PC_ITEMS_SYMBOL} has ${slots.length} rows, so there is no row ${edit.index}. Adding one ` +
          `means moving the { ITEM_NONE, 0 } terminator as well, which this tool does not do.`
      )
    }
    if (edit.item === undefined && edit.quantity === undefined) {
      throw new NewGameError(`PC item row ${edit.index} was given neither an item nor a quantity`)
    }
    if (edit.item !== undefined) {
      const item = requireItemConstant(edit.item, symbols)
      replace(replacements, before, `pcItem[${edit.index}].item`, spans[edit.index].item, item)
      if (!slot.given && item !== 'ITEM_NONE') {
        notes.push(
          `Row ${edit.index} was the terminator; ${PC_ITEMS_SYMBOL} now runs past it to row ` +
            `${edit.index + 1}, so check that a { ITEM_NONE, 0 } row still follows.`
        )
      }
    }
    if (edit.quantity !== undefined) {
      if (!Number.isInteger(edit.quantity) || edit.quantity < 0 || edit.quantity > 0xffff) {
        throw new NewGameError(
          `A PC item quantity is a u16, so ${edit.quantity} cannot be written; give 0 to 65535`
        )
      }
      replace(
        replacements,
        before,
        `pcItem[${edit.index}].quantity`,
        spans[edit.index].quantity,
        String(edit.quantity)
      )
    }
  }

  const after = splice(before, replacements)
  verifyOnlyTheseChanged(before, after, replacements, (source) => pcItemInventory(source, symbols))

  const named = edits.map((edit) => `row ${edit.index}`).join(', ')
  return plan(path, PC_ITEMS_PATH, before, after, replacements, `Set PC item ${named}`, notes)
}

/* -------------------------------------------------------------------------- */
/* main_menu.c — the names the naming screen offers                           */
/* -------------------------------------------------------------------------- */

export interface PresetNameEdit {
  readonly gender: PresetGender
  readonly index: number
  readonly name: string
}

/**
 * Prepares a rewrite of preset player names, without performing it.
 *
 * Only the text between the quotes moves; `COMPOUND_STRING(...)` stays. The two
 * arrays are deliberately addressed separately even though `NUM_PRESET_NAMES` is
 * the smaller of their lengths: shortening one silently drops names off the end
 * of the other, and a caller should see that as its own decision.
 */
export function planPresetNameEdit(
  rootPath: string,
  edits: readonly PresetNameEdit[],
  options: NewGameWriteOptions = {}
): NewGameWritePlan {
  if (edits.length === 0)
    throw new NewGameError('A preset name edit has to change at least one name')

  const path = join(rootPath, PRESET_NAMES_PATH)
  const before = options.source ?? readSource(rootPath, PRESET_NAMES_PATH)
  const notes: string[] = []
  const symbols = options.symbols ?? loadSymbolRegistry(rootPath, { headers: NEW_GAME_HEADERS })
  const limit = resolve(symbols, 'PLAYER_NAME_LENGTH') ?? ASSUMED_NAME_LENGTH

  refuseDuplicates(
    edits.map((edit) => `${edit.gender} ${edit.index}`),
    'preset name'
  )
  const replacements: Replacement[] = []
  for (const edit of edits) {
    const symbol = edit.gender === 'male' ? MALE_PRESET_SYMBOL : FEMALE_PRESET_SYMBOL
    const spans = presetSpans(before, symbol)
    const span = spans[edit.index]
    if (!span) {
      throw new NewGameError(
        `${symbol} holds ${spans.length} names, so there is no name ${edit.index}`
      )
    }
    replace(
      replacements,
      before,
      `preset.${edit.gender}[${edit.index}]`,
      span,
      requirePresetName(edit.name, limit, symbol)
    )
  }

  const after = splice(before, replacements)
  verifyOnlyTheseChanged(before, after, replacements, (source) => presetInventory(source))

  const named = edits.map((edit) => `${edit.gender} ${edit.index}`).join(', ')
  return plan(
    path,
    PRESET_NAMES_PATH,
    before,
    after,
    replacements,
    `Set preset name ${named}`,
    notes
  )
}

/* -------------------------------------------------------------------------- */
/* Reading the four files                                                     */
/* -------------------------------------------------------------------------- */

interface CallSite {
  readonly name: string
  /** Offset of the call's first character in the file. */
  readonly start: number
  readonly end: number
  /** One span per argument, with absolute offsets, so a splice can use them. */
  readonly args: readonly SourceSpan[]
}

interface StartCalls {
  readonly functionName: string
  /**
   * The function the calls sit in.
   *
   * Carried because `guardBefore` looks backwards from a call for the `if` that
   * owns it, and the first call's search has to stop at the opening brace. Given
   * the whole file to walk back through, it would find the last `if` in whatever
   * function precedes this one and attribute that condition to the start.
   */
  readonly body: SourceSpan
  readonly calls: readonly CallSite[]
}

/**
 * The `SetWarpDestination` calls a new game runs, wherever they turned out to be.
 *
 * `NewGameInitData` does not make one itself; it calls `WarpToTruck`, which does.
 * Rather than hardcode that name — a hack that renames it to
 * `WarpToNewGameLocation` has not broken anything — this looks in
 * `NewGameInitData` first, then follows each function it calls that this file
 * also defines, and takes the first one that warps.
 */
function findStartCalls(source: string, notes: string[]): StartCalls {
  const init = requireFunctionBody(source, INIT_FUNCTION)

  const direct = findCalls(source, init, WARP_CALL)
  if (direct.length > 0) return { functionName: INIT_FUNCTION, body: init, calls: direct }

  const blanked = blankComments(source)
  for (const name of new Set(calleeNames(blanked.slice(init.start, init.end)))) {
    const body = functionBody(source, name)
    if (!body) continue
    const calls = findCalls(source, body, WARP_CALL)
    if (calls.length > 0) return { functionName: name, body, calls }
  }

  notes.push(
    `Neither ${INIT_FUNCTION} nor anything it calls in ${NEW_GAME_PATH} makes a ${WARP_CALL} ` +
      `call, so where a new game starts could not be read.`
  )
  return { functionName: INIT_FUNCTION, body: init, calls: [] }
}

/** The guard immediately before a call, so an `IS_FRLG` branch can be named. */
interface Guard {
  readonly kind: 'none' | 'if' | 'else'
  readonly condition: string | null
}

function guardBefore(blanked: string, from: number, to: number): Guard {
  const segment = blanked.slice(from, to)

  let best: Guard = { kind: 'none', condition: null }
  let bestAt = -1

  // `else` and `#else` both open the second arm; `#elif` opens a new condition
  // and is treated as an `if`, which is what it is.
  for (const match of segment.matchAll(/#\s*else\b|\belse\b(?!\s*if\b)/g)) {
    if (match.index > bestAt) {
      bestAt = match.index
      best = { kind: 'else', condition: null }
    }
  }
  for (const match of segment.matchAll(/\b(?:else\s+)?if\s*\(/g)) {
    const open = match.index + match[0].length - 1
    const close = matchParen(segment, open)
    if (close === null || match.index <= bestAt) continue
    bestAt = match.index
    best = { kind: 'if', condition: segment.slice(open + 1, close).trim() }
  }
  for (const match of segment.matchAll(/#\s*(if|ifdef|ifndef|elif)[ \t]+([^\n]*)/g)) {
    if (match.index <= bestAt) continue
    bestAt = match.index
    const negated = match[1] === 'ifndef'
    best = { kind: 'if', condition: negated ? `!${match[2].trim()}` : match[2].trim() }
  }

  return best
}

/** True for the conditions that mean "this is a FireRed or LeafGreen build". */
function isFrlgCondition(condition: string): boolean {
  return /^(?:IS_FRLG|defined\s*\(?\s*(?:FIRERED|LEAFGREEN)\s*\)?)$/.test(condition.trim())
}

function describeStart(
  source: string,
  context: StartCalls,
  index: number,
  frlgBuild: boolean,
  symbols: SymbolRegistry
): NewGameStart {
  const call = context.calls[index]
  const blanked = blankComments(source)
  const from = index === 0 ? context.body.start : context.calls[index - 1].end
  const guard = guardBefore(blanked, from, call.start)

  let appliesTo: StartAppliesTo
  if (guard.kind === 'none') {
    appliesTo = 'always'
  } else if (guard.kind === 'if') {
    const condition = guard.condition ?? ''
    appliesTo = isFrlgCondition(condition)
      ? 'frlg'
      : isFrlgCondition(condition.replace(/^!\s*/, '')) && condition.startsWith('!')
        ? 'non-frlg'
        : 'unknown'
  } else {
    // An `else` inverts the arm before it, which is the only thing that can have
    // opened it. Chained `else if` never reaches here — the `if` pattern above
    // matches `else if` and wins on position.
    const previous =
      index === 0 ? null : describeStart(source, context, index - 1, frlgBuild, symbols)
    appliesTo =
      previous?.appliesTo === 'frlg'
        ? 'non-frlg'
        : previous?.appliesTo === 'non-frlg'
          ? 'frlg'
          : 'unknown'
  }

  const groupMap = macroArgument(call.args[0]?.text ?? '', 'MAP_GROUP')
  const numberMap = macroArgument(call.args[1]?.text ?? '', 'MAP_NUM')
  const shape: StartMapShape =
    groupMap === null || numberMap === null ? 'literal' : groupMap === numberMap ? 'pair' : 'split'

  const warpId = call.args[2]?.text ?? ''
  const x = call.args[3]?.text ?? ''
  const y = call.args[4]?.text ?? ''

  return {
    index,
    condition: guard.condition,
    appliesTo,
    active:
      appliesTo === 'always'
        ? true
        : appliesTo === 'unknown'
          ? null
          : (appliesTo === 'frlg') === frlgBuild,
    shape,
    mapId: shape === 'pair' ? groupMap : null,
    groupMap,
    numberMap,
    group: groupMap === null ? null : mapGroupOf(symbols, groupMap),
    number: numberMap === null ? null : mapNumberOf(symbols, numberMap),
    warpId,
    x,
    y,
    positionMeaning: positionMeaning(warpId, x, y),
    source: collapse(source.slice(call.start, call.end)),
    line: lineOf(source, call.start)
  }
}

/**
 * Where the player lands, in the terms `SetPlayerCoordsFromWarp` decides it.
 *
 * A valid warp id wins over the coordinates, and only when both are negative
 * does the game fall back to the middle of the map. Stating this is the
 * difference between a panel showing "-1, -1" and showing what that does.
 */
function positionMeaning(warpId: string, x: string, y: string): string {
  const warp = Number.parseInt(warpId, 10)
  if (warpId !== 'WARP_ID_NONE' && Number.isInteger(warp) && warp >= 0) {
    return `at warp ${warp} of the map; the ${x}, ${y} arguments are ignored`
  }
  const numericX = Number.parseInt(x, 10)
  const numericY = Number.parseInt(y, 10)
  if (Number.isInteger(numericX) && numericX >= 0 && Number.isInteger(numericY) && numericY >= 0) {
    return `at ${numericX}, ${numericY}`
  }
  return 'in the centre of the map, because the warp id and both coordinates are negative'
}

interface StarterRead {
  readonly slots: readonly StarterSlot[]
  /** The span a write replaces, parallel to `slots`. */
  readonly spans: readonly SourceSpan[]
}

function readStarters(
  source: string,
  frlgBuild: boolean,
  symbols: SymbolRegistry,
  notes: string[]
): StarterRead {
  const body = findDeclarationBody(source, STARTER_SYMBOL)
  if (!body) {
    notes.push(`${STARTERS_PATH} declares no ${STARTER_SYMBOL}, so the starters could not be read.`)
    return { slots: [], spans: [] }
  }

  const slots: StarterSlot[] = []
  const spans: SourceSpan[] = []

  splitTopLevel(body.text).forEach((part, index) => {
    const entrySpan: SourceSpan = {
      text: part.text,
      start: body.start + part.start,
      end: body.start + part.start + part.text.length
    }

    // A slot written as a plain species is already the value; nothing to follow.
    if (SPECIES_CONSTANT.test(part.text)) {
      slots.push({
        index,
        entry: part.text,
        macro: null,
        frlgSpecies: null,
        nonFrlgSpecies: null,
        species: part.text,
        speciesId: resolve(symbols, part.text),
        editable: true,
        reason: null,
        line: lineOf(source, entrySpan.start)
      })
      spans.push(entrySpan)
      return
    }

    const macro = IDENTIFIER.test(part.text) ? defineArms(source, part.text) : null
    if (macro === null) {
      slots.push({
        index,
        entry: part.text,
        macro: null,
        frlgSpecies: null,
        nonFrlgSpecies: null,
        species: null,
        speciesId: null,
        editable: false,
        reason:
          `${STARTER_SYMBOL}[${index}] is ${collapse(part.text)}, which is neither a SPECIES_ ` +
          `constant nor a macro this file defines as an IS_FRLG choice between two of them`,
        line: lineOf(source, entrySpan.start)
      })
      spans.push(entrySpan)
      return
    }

    const chosen = frlgBuild ? macro.frlg : macro.nonFrlg
    const editable = SPECIES_CONSTANT.test(chosen.text)
    slots.push({
      index,
      entry: part.text,
      macro: part.text,
      frlgSpecies: macro.frlg.text,
      nonFrlgSpecies: macro.nonFrlg.text,
      species: editable ? chosen.text : null,
      speciesId: editable ? resolve(symbols, chosen.text) : null,
      editable,
      reason: editable
        ? null
        : `#define ${part.text} resolves to ${collapse(chosen.text)} on this build, which is not ` +
          `a SPECIES_ constant`,
      line: lineOf(source, chosen.start)
    })
    spans.push(chosen)
  })

  return { slots, spans }
}

/** The two arms of `#define NAME (IS_FRLG ? A : B)`, as spans in the file. */
function defineArms(
  source: string,
  name: string
): { frlg: SourceSpan; nonFrlg: SourceSpan } | null {
  const blanked = blankComments(source)
  const pattern = new RegExp(
    `^[ \\t]*#[ \\t]*define[ \\t]+${escapeRegExp(name)}[ \\t]+([^\\n]*)$`,
    'm'
  )
  const match = pattern.exec(blanked)
  if (!match) return null

  const bodyStart = match.index + match[0].length - match[1].length
  const arms = ternaryArms(match[1])
  if (!arms) return null

  const consequent = spanOf(
    source,
    bodyStart + arms.question + 1,
    match[1].slice(arms.question + 1, arms.colon)
  )
  const alternate = spanOf(
    source,
    bodyStart + arms.colon + 1,
    match[1].slice(arms.colon + 1, arms.end)
  )
  return consequent && alternate ? { frlg: consequent, nonFrlg: alternate } : null
}

/**
 * The `?`, `:` and closing `)` of a one-line ternary, by parenthesis depth.
 *
 * Depth is why this is not a regex. `#define WATER_STARTER (IS_FRLG ? SPECIES_SQUIRTLE   : SPECIES_MUDKIP )`
 * ends with the macro's own wrapping bracket, and a pattern that took everything
 * after the colon would hand back `SPECIES_MUDKIP )` — which fails the
 * `SPECIES_` test and would report the project's water starter as unreadable.
 */
function ternaryArms(body: string): { question: number; colon: number; end: number } | null {
  let depth = 0
  let question = -1
  let questionDepth = -1

  for (let index = 0; index < body.length; index += 1) {
    const character = body[index]
    if (character === '(') depth += 1
    else if (character === ')') {
      depth -= 1
      if (question !== -1 && depth < questionDepth) return null
    } else if (character === '?' && question === -1) {
      question = index
      questionDepth = depth
    } else if (character === ':' && question !== -1 && depth === questionDepth) {
      let end = body.length
      let inner = depth
      for (let scan = index + 1; scan < body.length; scan += 1) {
        if (body[scan] === '(') inner += 1
        else if (body[scan] === ')') {
          inner -= 1
          if (inner < questionDepth) {
            end = scan
            break
          }
        }
      }
      return { question, colon: index, end }
    }
  }

  return null
}

interface PcItemRead {
  readonly slots: readonly PcItemSlot[]
  readonly spans: readonly { item: SourceSpan; quantity: SourceSpan }[]
}

function readPcItems(source: string, symbols: SymbolRegistry, notes: string[]): PcItemRead {
  const body = findDeclarationBody(source, PC_ITEMS_SYMBOL)
  if (!body) {
    notes.push(`${PC_ITEMS_PATH} declares no ${PC_ITEMS_SYMBOL}.`)
    return { slots: [], spans: [] }
  }

  const slots: PcItemSlot[] = []
  const spans: { item: SourceSpan; quantity: SourceSpan }[] = []
  let terminated = false

  splitTopLevel(body.text).forEach((row, index) => {
    const open = row.text.indexOf('{')
    const close = row.text.lastIndexOf('}')
    if (open === -1 || close === -1) return

    const inner = row.text.slice(open + 1, close)
    const base = body.start + row.start + open + 1
    const columns = splitTopLevel(inner)
    if (columns.length < 2) return

    const item = {
      text: columns[0].text,
      start: base + columns[0].start,
      end: base + columns[0].start + columns[0].text.length
    }
    const quantity = {
      text: columns[1].text,
      start: base + columns[1].start,
      end: base + columns[1].start + columns[1].text.length
    }
    const quantityValue = numberOf(quantity.text, symbols)

    // `NewGameInitPCItems` stops on the first row that is ITEM_NONE *or* has a
    // zero quantity, so a row after that one is dead however it is written.
    const given = !terminated && item.text !== 'ITEM_NONE' && quantityValue !== 0
    if (!given) terminated = true

    slots.push({
      index,
      item: item.text,
      itemId: resolve(symbols, item.text),
      quantity: quantity.text,
      quantityValue,
      given,
      line: lineOf(source, item.start)
    })
    spans.push({ item, quantity })
  })

  return { slots, spans }
}

function readPresets(source: string, symbol: string, notes: string[]): PresetName[] {
  const spans = presetSpans(source, symbol)
  if (spans.length === 0) notes.push(`${PRESET_NAMES_PATH} declares no ${symbol}.`)
  return spans.map((span, index) => ({ index, name: span.text, line: lineOf(source, span.start) }))
}

/** The span *between the quotes* of each preset name, so a write keeps the macro. */
function presetSpans(source: string, symbol: string): SourceSpan[] {
  const body = findDeclarationBody(source, symbol)
  if (!body) return []

  const spans: SourceSpan[] = []
  for (const part of splitTopLevel(body.text)) {
    // The span is the bytes between the quotes, not the unescaped string: a
    // splice puts back what it is given, so the two have to be the same thing.
    const literal = /"((?:[^"\\]|\\.)*)"/.exec(part.text)
    if (!literal) continue
    const start = body.start + part.start + literal.index + 1
    spans.push({ text: literal[1], start, end: start + literal[1].length })
  }
  return spans
}

/* -------------------------------------------------------------------------- */
/* Reading C well enough for these four files, and no further                 */
/* -------------------------------------------------------------------------- */

function functionBody(source: string, name: string): SourceSpan | null {
  const blanked = blankComments(source)
  const pattern = new RegExp(`\\b${escapeRegExp(name)}\\s*\\([^()]*\\)\\s*\\{`)
  const match = pattern.exec(blanked)
  if (!match) return null

  const open = match.index + match[0].length - 1
  const close = matchBrace(blanked, open)
  return close === null
    ? null
    : { text: source.slice(open + 1, close), start: open + 1, end: close }
}

function requireFunctionBody(source: string, name: string): SourceSpan {
  const body = functionBody(source, name)
  if (!body) {
    throw new NewGameError(`${NEW_GAME_PATH} declares no ${name}, so there is nothing to read`)
  }
  return body
}

/** `NAME(a, b, c)` calls inside a span, with each argument's absolute offsets. */
function findCalls(source: string, within: SourceSpan, name: string): CallSite[] {
  const blanked = blankComments(source)
  const calls: CallSite[] = []
  const pattern = new RegExp(`\\b${escapeRegExp(name)}\\s*\\(`, 'g')
  pattern.lastIndex = within.start

  for (let match = pattern.exec(blanked); match !== null; match = pattern.exec(blanked)) {
    if (match.index >= within.end) break
    const open = match.index + match[0].length - 1
    const close = matchParen(blanked, open)
    if (close === null) continue

    const inner = source.slice(open + 1, close)
    const args = splitTopLevel(inner).map((argument) => ({
      text: argument.text,
      start: open + 1 + argument.start,
      end: open + 1 + argument.start + argument.text.length
    }))
    calls.push({ name, start: match.index, end: close + 1, args })
    pattern.lastIndex = close + 1
  }

  return calls
}

function requireCall(source: string, within: SourceSpan, name: string, arity: number): CallSite {
  const calls = findCalls(source, within, name)
  if (calls.length === 0) {
    throw new NewGameError(`${INIT_FUNCTION} makes no ${name} call, so there is nothing to change`)
  }
  if (calls.length > 1) {
    throw new NewGameError(
      `${INIT_FUNCTION} makes ${calls.length} ${name} calls; this tool rewrites a single one and ` +
        `will not guess which of them a new game is meant to end up with`
    )
  }
  if (calls[0].args.length < arity) {
    throw new NewGameError(
      `${name} is called with ${calls[0].args.length} arguments in ${INIT_FUNCTION}, and this ` +
        `tool expects at least ${arity}`
    )
  }
  return calls[0]
}

/** Names called as bare statements in a body — the candidates for a warp helper. */
function calleeNames(body: string): string[] {
  return [...body.matchAll(/(?:^|[;{}])\s*([A-Za-z_]\w*)\s*\(/g)].map((match) => match[1])
}

/** Arguments of every `NAME(x)` call in a span, as written. */
function callArguments(source: string, within: SourceSpan, name: string): string[] {
  return findCalls(source, within, name)
    .map((call) => call.args[0]?.text ?? '')
    .filter((argument) => argument !== '')
}

function valueAt(
  source: string,
  call: CallSite | undefined,
  argument: number,
  symbols: SymbolRegistry
): NewGameValue | null {
  const span = call?.args[argument]
  if (!span) return null
  return {
    expression: span.text,
    value: numberOf(span.text, symbols),
    line: lineOf(source, span.start)
  }
}

function numberOf(text: string, symbols: SymbolRegistry): number | null {
  const trimmed = text.trim()
  if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10)
  if (/^0[xX][0-9a-fA-F]+$/.test(trimmed)) return Number.parseInt(trimmed.slice(2), 16)
  return IDENTIFIER.test(trimmed) ? resolve(symbols, trimmed) : null
}

function macroArgument(text: string, macro: string): string | null {
  const match = new RegExp(`^${macro}\\s*\\(\\s*([A-Za-z_]\\w*)\\s*\\)$`).exec(text.trim())
  return match ? match[1] : null
}

// `map_groups.h` writes every map as `(num | (group << 8))`, so the two halves
// come back out of one resolved symbol rather than from two.
function mapGroupOf(symbols: SymbolRegistry, mapId: string): number | null {
  const value = resolve(symbols, mapId)
  return value === null ? null : (value >> 8) & 0xff
}

function mapNumberOf(symbols: SymbolRegistry, mapId: string): number | null {
  const value = resolve(symbols, mapId)
  return value === null ? null : value & 0xff
}

function matchBrace(source: string, open: number): number | null {
  return matchPair(source, open, '{', '}')
}

function matchParen(source: string, open: number): number | null {
  return matchPair(source, open, '(', ')')
}

function matchPair(source: string, open: number, opener: string, closer: string): number | null {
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

function spanOf(source: string, start: number, raw: string): SourceSpan | null {
  const leading = raw.length - raw.trimStart().length
  const text = raw.trim()
  if (text === '') return null
  const from = start + leading
  // A defensive equality: everything else here trusts offsets computed over a
  // comment-blanked copy, and a mismatch means an offset drifted.
  return source.slice(from, from + text.length) === text
    ? { text, start: from, end: from + text.length }
    : null
}

/* -------------------------------------------------------------------------- */
/* Splicing, and proving the splice landed where it was planned               */
/* -------------------------------------------------------------------------- */

interface Replacement extends NewGameChange {
  readonly start: number
  readonly end: number
}

function replace(
  into: Replacement[],
  source: string,
  field: string,
  span: SourceSpan,
  text: string
): void {
  into.push({
    field,
    before: span.text,
    after: text,
    line: lineOf(source, span.start),
    start: span.start,
    end: span.end
  })
}

function splice(source: string, replacements: readonly Replacement[]): string {
  let out = source
  // Back to front, so every remaining offset is still the one it was planned at.
  for (const replacement of [...replacements].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, replacement.start) + replacement.after + out.slice(replacement.end)
  }
  return out
}

/**
 * That the splice moved exactly the values it was planned to move.
 *
 * Not a restatement of the splice: the produced text is handed back to the same
 * finders, and the values they read out of it are compared to the values they
 * read out of the original. An offset that drifted by a byte writes a species
 * into the middle of a macro, which still compiles often enough to be worth
 * catching here rather than in somebody's build.
 */
function verifyOnlyTheseChanged(
  before: string,
  after: string,
  replacements: readonly Replacement[],
  inventory: (source: string) => ReadonlyMap<string, string>
): void {
  const was = inventory(before)
  const now = inventory(after)

  const wasKeys = [...was.keys()]
  const nowKeys = [...now.keys()]
  if (wasKeys.length !== nowKeys.length || wasKeys.some((key, at) => key !== nowKeys[at])) {
    throw new NewGameError(
      'This edit changed which values the file declares, not just their contents; it was ' +
        'discarded rather than written'
    )
  }

  const planned = new Map(replacements.map((replacement) => [replacement.field, replacement.after]))
  for (const key of wasKeys) {
    const expected = planned.get(key) ?? was.get(key)
    if (now.get(key) !== expected) {
      throw new NewGameError(
        `This edit would have left ${key} reading ${JSON.stringify(now.get(key))} rather than ` +
          `${JSON.stringify(expected)}; it was discarded rather than written`
      )
    }
  }
}

function newGameInventory(source: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>()
  const notes: string[] = []
  const warps = findStartCalls(source, notes)

  // Every call is inventoried, not only the one being edited: an Emerald edit
  // that landed on the FireRed branch is the exact mistake this catches, and it
  // is invisible unless the branch nobody asked for is watched too.
  warps.calls.forEach((call, index) => {
    values.set(`start[${index}].map.group`, call.args[0]?.text ?? '')
    values.set(`start[${index}].map.number`, call.args[1]?.text ?? '')
    values.set(`start[${index}].warpId`, call.args[2]?.text ?? '')
    values.set(`start[${index}].x`, call.args[3]?.text ?? '')
    values.set(`start[${index}].y`, call.args[4]?.text ?? '')
  })

  const init = requireFunctionBody(source, INIT_FUNCTION)
  values.set('money', findCalls(source, init, MONEY_CALL)[0]?.args[1]?.text ?? '')
  values.set('coins', findCalls(source, init, COINS_CALL)[0]?.args[0]?.text ?? '')
  values.set('difficulty', findCalls(source, init, DIFFICULTY_CALL)[0]?.args[0]?.text ?? '')
  return values
}

function starterInventory(
  source: string,
  frlgBuild: boolean,
  symbols: SymbolRegistry
): ReadonlyMap<string, string> {
  const { spans } = readStarters(source, frlgBuild, symbols, [])
  return new Map(spans.map((span, index) => [`starter[${index}]`, span.text]))
}

function pcItemInventory(source: string, symbols: SymbolRegistry): ReadonlyMap<string, string> {
  const values = new Map<string, string>()
  readPcItems(source, symbols, []).spans.forEach((row, index) => {
    values.set(`pcItem[${index}].item`, row.item.text)
    values.set(`pcItem[${index}].quantity`, row.quantity.text)
  })
  return values
}

function presetInventory(source: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>()
  for (const gender of ['male', 'female'] as const) {
    const symbol = gender === 'male' ? MALE_PRESET_SYMBOL : FEMALE_PRESET_SYMBOL
    presetSpans(source, symbol).forEach((span, index) => {
      values.set(`preset.${gender}[${index}]`, span.text)
    })
  }
  return values
}

/* -------------------------------------------------------------------------- */
/* Refusals                                                                   */
/* -------------------------------------------------------------------------- */

function requireMapConstant(value: string, symbols: SymbolRegistry): string {
  const trimmed = value.trim()
  if (!IDENTIFIER.test(trimmed) || !MAP_CONSTANT.test(trimmed)) {
    throw new NewGameError(
      `A new game starts on a map constant, so ${JSON.stringify(value)} cannot be written; this ` +
        `tool wraps what it is given in MAP_GROUP(...)/MAP_NUM(...)`
    )
  }
  if (resolve(symbols, trimmed) === null) {
    throw new NewGameError(
      `This project does not declare ${trimmed} in include/constants/map_groups.h, so ` +
        `MAP_GROUP(${trimmed}) would not compile. Add the map first.`
    )
  }
  return trimmed
}

function requireSpeciesConstant(value: string, symbols: SymbolRegistry): string {
  const trimmed = value.trim()
  if (!IDENTIFIER.test(trimmed) || !SPECIES_CONSTANT.test(trimmed)) {
    throw new NewGameError(
      `A starter is a species constant, so ${JSON.stringify(value)} cannot be written; ` +
        `${STARTER_SYMBOL} names species as SPECIES_*`
    )
  }
  if (resolve(symbols, trimmed) === null) {
    throw new NewGameError(
      `This project does not declare ${trimmed} in include/constants/species.h, so it would not ` +
        `compile as a starter.`
    )
  }
  return trimmed
}

function requireItemConstant(value: string, symbols: SymbolRegistry): string {
  const trimmed = value.trim()
  if (!IDENTIFIER.test(trimmed) || !ITEM_CONSTANT.test(trimmed)) {
    throw new NewGameError(
      `A PC item is an item constant, so ${JSON.stringify(value)} cannot be written; ` +
        `${PC_ITEMS_SYMBOL} names items as ITEM_*`
    )
  }
  if (resolve(symbols, trimmed) === null) {
    throw new NewGameError(
      `This project does not declare ${trimmed} in include/constants/items.h, so it would not ` +
        `compile in ${PC_ITEMS_SYMBOL}.`
    )
  }
  return trimmed
}

function requireDifficulty(value: string, symbols: SymbolRegistry): string {
  const trimmed = value.trim()
  if (!IDENTIFIER.test(trimmed) || !DIFFICULTY_CONSTANT.test(trimmed)) {
    throw new NewGameError(
      `${DIFFICULTY_CALL} takes a DIFFICULTY_* constant, so ${JSON.stringify(value)} cannot be written`
    )
  }
  if (resolve(symbols, trimmed) === null) {
    throw new NewGameError(
      `This project does not declare ${trimmed} in include/constants/difficulty.h. Note that ` +
        `DIFFICULTY_TEST only exists on a TESTING build, so it is not a value a released game can start at.`
    )
  }
  return trimmed
}

function requireMoney(amount: number, rootPath: string, notes: string[]): number {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new NewGameError(`Starting money is a whole number of zero or more, not ${amount}`)
  }
  const ceiling = readMaxMoney(rootPath, notes)
  if (amount > ceiling) {
    throw new NewGameError(
      `${amount} is over MAX_MONEY (${ceiling}). SetMoney clamps to it, so the game would start ` +
        `with ${ceiling} and the source would say otherwise. Raise MAX_MONEY in ${MONEY_HEADER} first.`
    )
  }
  return amount
}

function requireCoins(amount: number, symbols: SymbolRegistry): number {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new NewGameError(`Starting coins is a whole number of zero or more, not ${amount}`)
  }
  const ceiling = resolve(symbols, 'MAX_COINS')
  if (ceiling !== null && amount > ceiling) {
    throw new NewGameError(
      `${amount} is over MAX_COINS (${ceiling}); SetCoins clamps to it, so the source would say ` +
        `one thing and the save hold another`
    )
  }
  return amount
}

/**
 * A preset name, refused for the reasons the naming screen would refuse it.
 *
 * `PLAYER_NAME_LENGTH` is the hard one: a longer preset is silently truncated
 * when it is copied into the save, so the menu would offer a name the player
 * cannot end up with.
 */
function requirePresetName(name: string, limit: number, symbol: string): string {
  if (name.length === 0) throw new NewGameError(`${symbol} cannot hold an empty name`)
  if (name.length > limit) {
    throw new NewGameError(
      `${JSON.stringify(name)} is ${name.length} characters and PLAYER_NAME_LENGTH is ${limit}; ` +
        `the extra characters would be dropped when the name is copied into the save`
    )
  }
  if (/["\\\n\r]/.test(name)) {
    throw new NewGameError(
      `${JSON.stringify(name)} contains a quote, backslash or newline, which would have to be ` +
        `escaped inside COMPOUND_STRING and is not a character the naming screen offers`
    )
  }
  return name
}

/**
 * Two edits for one value, refused before they can be spliced.
 *
 * Overlapping replacements at the same offsets corrupt the text rather than
 * fighting over it — the second slices a range the first has already moved.
 * `verifyOnlyTheseChanged` would catch the damage, but it would report it as a
 * mysterious mismatch instead of as the caller's duplicate.
 */
function refuseDuplicates(keys: readonly string[], what: string): void {
  const seen = new Set<string>()
  for (const key of keys) {
    if (seen.has(key)) {
      throw new NewGameError(`${what} ${key} was given two values in one edit`)
    }
    seen.add(key)
  }
}

function coordinate(value: number, axis: string): string {
  // SetWarpDestination takes s8 for both, so 128 silently becomes -128.
  if (!Number.isInteger(value) || value < -128 || value > 127) {
    throw new NewGameError(
      `${WARP_CALL} takes ${axis} as an s8, so ${value} cannot be written; give -128 to 127, ` +
        `where -1 means "let the warp id decide"`
    )
  }
  return String(value)
}

function warpIdText(value: string | number): string {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < -128 || value > 127) {
      throw new NewGameError(`${WARP_CALL} takes a warp id as an s8, so ${value} cannot be written`)
    }
    return value === -1 ? 'WARP_ID_NONE' : String(value)
  }
  const trimmed = value.trim()
  if (trimmed !== 'WARP_ID_NONE' && !/^-?\d+$/.test(trimmed)) {
    throw new NewGameError(`A warp id is a number or WARP_ID_NONE, not ${JSON.stringify(value)}`)
  }
  return trimmed
}

function chooseStart(
  starts: readonly NewGameStart[],
  functionName: string,
  requested: number | undefined
): number {
  if (requested !== undefined) {
    if (!starts[requested]) {
      throw new NewGameError(
        `${functionName} makes ${starts.length} ${WARP_CALL} calls, so there is no call ${requested}`
      )
    }
    return requested
  }

  const live = starts.filter((start) => start.active === true)
  if (live.length === 1) return live[0].index
  if (starts.length === 0) {
    throw new NewGameError(
      `${functionName} makes no ${WARP_CALL} call, so there is no start to move`
    )
  }
  throw new NewGameError(
    `${live.length} of ${functionName}'s ${starts.length} ${WARP_CALL} calls apply to this build ` +
      `(${starts.map(describeApplies).join(', ')}). Pass startIndex to say which one to move.`
  )
}

function describeApplies(start: NewGameStart): string {
  switch (start.appliesTo) {
    case 'always':
      return `call ${start.index}: every build`
    case 'frlg':
      return `call ${start.index}: FireRed/LeafGreen builds`
    case 'non-frlg':
      return `call ${start.index}: Emerald builds`
    default:
      return `call ${start.index}: guarded by ${collapse(start.condition ?? 'something unread')}`
  }
}

/* -------------------------------------------------------------------------- */
/* Small shared plumbing                                                      */
/* -------------------------------------------------------------------------- */

function plan(
  path: string,
  relativePath: string,
  before: string,
  after: string,
  replacements: readonly Replacement[],
  reason: string,
  notes: readonly string[]
): NewGameWritePlan {
  return {
    path,
    relativePath,
    before,
    after,
    reason,
    unchanged: after === before,
    changes: replacements.map((replacement) => ({
      field: replacement.field,
      before: replacement.before,
      after: replacement.after,
      line: replacement.line
    })),
    notes: [...notes]
  }
}

function reasonFor(changes: NewGameChanges): string {
  const parts: string[] = []
  if (changes.startMapId !== undefined) parts.push(`start on ${changes.startMapId.trim()}`)
  if (changes.startWarpId !== undefined) parts.push(`start at warp ${changes.startWarpId}`)
  if (changes.startX !== undefined || changes.startY !== undefined) {
    parts.push(`start at ${changes.startX ?? '—'}, ${changes.startY ?? '—'}`)
  }
  if (changes.money !== undefined) parts.push(`start with ${changes.money} money`)
  if (changes.coins !== undefined) parts.push(`start with ${changes.coins} coins`)
  if (changes.difficulty !== undefined) parts.push(`start on ${changes.difficulty.trim()}`)
  return `New game: ${parts.join(', ')}`
}

function readSource(rootPath: string, relative: string): string {
  try {
    return readFileSync(join(rootPath, relative), 'utf8')
  } catch (cause) {
    throw new NewGameError(`Could not read ${relative}: ${(cause as Error).message}`)
  }
}

function tryReadSource(rootPath: string, relative: string, notes: string[]): string | null {
  try {
    return readFileSync(join(rootPath, relative), 'utf8')
  } catch {
    notes.push(`This project has no ${relative}, so the values it holds were not read.`)
    return null
  }
}

/**
 * The build the Makefile makes by default.
 *
 * `GAME_VERSION ?= EMERALD` is the first line of the Makefile; `make firered`
 * and `make leafgreen` override it by goal, which nothing on disk records. So
 * this is the default target and callers building the others say so.
 */
function readGameVersion(rootPath: string, notes: string[]): string {
  let makefile: string
  try {
    makefile = readFileSync(join(rootPath, 'Makefile'), 'utf8')
  } catch {
    notes.push('This project has no Makefile; assuming an Emerald build for every IS_FRLG choice.')
    return 'EMERALD'
  }

  const match = /^GAME_VERSION\s*\?=\s*(\w+)/m.exec(makefile)
  if (!match) {
    notes.push(
      'The Makefile sets no default GAME_VERSION; assuming Emerald for every IS_FRLG choice.'
    )
    return 'EMERALD'
  }
  return match[1]
}

function readMaxMoney(rootPath: string, notes: string[]): number {
  let header: string
  try {
    header = readFileSync(join(rootPath, MONEY_HEADER), 'utf8')
  } catch {
    notes.push(`Could not read ${MONEY_HEADER}; MAX_MONEY assumed to be ${ASSUMED_MAX_MONEY}.`)
    return ASSUMED_MAX_MONEY
  }

  const match = /^#define\s+MAX_MONEY\s+(\d+)/m.exec(header)
  if (!match) {
    notes.push(`${MONEY_HEADER} declares no MAX_MONEY; assumed to be ${ASSUMED_MAX_MONEY}.`)
    return ASSUMED_MAX_MONEY
  }
  return Number.parseInt(match[1], 10)
}

function lineOf(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === '\n') line += 1
  }
  return line
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
