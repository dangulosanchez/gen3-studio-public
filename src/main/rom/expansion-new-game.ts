import { randomUUID } from 'node:crypto'
import {
  loadSymbolRegistry,
  planNewGameEdit,
  planStarterEdit,
  projectSpeciesIcon,
  readNewGameSetup,
  readSpeciesDisplayNames,
  type NewGameSetup,
  type NewGameWritePlan
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectNewGameEditRequest,
  ProjectNewGameView
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * What a new game does, read out of C instead of patched into compiled ARM.
 *
 * The ROM backend edits this by rewriting instructions and refusing when the
 * instruction it measured is no longer there. On a project the same four things
 * are arguments in `src/new_game.c` and `src/starter_choose.c`, and two facts
 * from `new-game-write.ts` decide what crosses:
 *
 * **The start is two calls, not one.** Both live in `WarpToTruck` under an
 * `IS_FRLG` guard; exactly one is compiled and the other is dead text. Both
 * cross, each saying which build it applies to, because a panel that showed one
 * would be showing the wrong one on a FireRed checkout and would never say so.
 *
 * **A starter is a macro, not a species.** `sStarterMon` holds
 * `GRASS_STARTER`, defined ten lines above as
 * `(IS_FRLG ? SPECIES_BULBASAUR : SPECIES_TREECKO)`. Both arms are plain
 * constants, so the editable site is the arm this build compiles — writing over
 * the array element would compile and leave the project's own macro defined and
 * unused.
 */
export const NEW_GAME_UNAVAILABLE: ProjectNewGameView = {
  status: 'unavailable',
  reason: "A new game's settings here come from a project's C; this session is a ROM",
  gameVersion: '',
  frlgBuild: false,
  warpFunction: '',
  starts: [],
  activeStartIndex: null,
  money: null,
  coins: null,
  difficulty: null,
  starters: [],
  speciesChoices: [],
  mapChoices: [],
  difficultyChoices: [],
  maxMoney: 0,
  playerNameLength: 0,
  notes: []
}

/**
 * The project's difficulty levels.
 *
 * Read from `difficulty.h` on purpose: these are an unvalued enum, and the
 * session's shared registry loads only the map-domain headers, so asking it
 * for `DIFFICULTY_` names returns an empty list — which is a picker that opens
 * onto nothing rather than a picker that is missing.
 */
function difficultyNames(rootPath: string): string[] {
  const registry = loadSymbolRegistry(rootPath, { headers: ['difficulty.h'] })
  return [...registry.values.keys()].filter((name) => name.startsWith('DIFFICULTY_')).sort()
}

/** Every constant this project declares under a prefix, sorted, for a picker. */
function namesWithPrefix(session: ExpansionDocumentSession, prefix: string): string[] {
  return [...session.symbols.values.keys()].filter((name) => name.startsWith(prefix)).sort()
}

/**
 * One species drawn, or nothing.
 *
 * A species with no art in this project is a blank space, not a failure: the
 * panel's job is to say which starter is in the slot, and it can still say that
 * with words.
 */
function speciesPicture(rootPath: string, speciesConstant: string): string {
  try {
    return projectSpeciesIcon(rootPath, speciesConstant)
  } catch {
    return ''
  }
}

export function readNewGameForProject(session: ExpansionDocumentSession): ProjectNewGameView {
  let setup: NewGameSetup
  try {
    setup = readNewGameSetup(session.rootPath)
  } catch (cause) {
    return {
      ...NEW_GAME_UNAVAILABLE,
      reason: cause instanceof Error ? cause.message : "This project's new game could not be read"
    }
  }

  return {
    status: 'ready',
    reason: '',
    gameVersion: setup.gameVersion,
    frlgBuild: setup.frlgBuild,
    warpFunction: setup.warpFunction,
    starts: setup.starts.map((start) => ({
      index: start.index,
      condition: start.condition,
      appliesTo: start.appliesTo,
      active: start.active,
      mapId: start.mapId,
      group: start.group,
      number: start.number,
      warpId: start.warpId,
      x: start.x,
      y: start.y,
      positionMeaning: start.positionMeaning,
      source: start.source,
      line: start.line
    })),
    activeStartIndex: setup.activeStart?.index ?? null,
    money: setup.money?.value ?? null,
    coins: setup.coins?.value ?? null,
    difficulty: setup.difficulty?.expression ?? null,
    starters: setup.starters.map((slot) => ({
      slot: slot.index,
      entry: slot.entry,
      species: slot.species,
      // The arm this build does *not* compile. Shown because a person editing
      // a starter on an Emerald checkout is leaving the FireRed one alone, and
      // that is worth seeing rather than discovering later.
      otherBuildSpecies: setup.frlgBuild ? slot.nonFrlgSpecies : slot.frlgSpecies,
      editable: slot.editable,
      image: slot.species === null ? '' : speciesPicture(session.rootPath, slot.species)
    })),
    speciesChoices: [...readSpeciesDisplayNames(session.rootPath).keys()],
    mapChoices: namesWithPrefix(session, 'MAP_'),
    difficultyChoices: difficultyNames(session.rootPath),
    maxMoney: setup.maxMoney,
    playerNameLength: setup.playerNameLength,
    notes: [...setup.notes]
  }
}

export function previewProjectNewGameEdit(
  session: ExpansionDocumentSession,
  request: ProjectNewGameEditRequest
): ChangeSetPreview {
  const edit = request.edit
  const plan: NewGameWritePlan =
    edit.kind === 'starters'
      ? planStarterEdit(
          session.rootPath,
          edit.starters.map((starter) => ({ slot: starter.slot, species: starter.species }))
        )
      : planNewGameEdit(
          session.rootPath,
          {
            ...(edit.startMapId === undefined ? {} : { startMapId: edit.startMapId }),
            ...(edit.startX === undefined ? {} : { startX: edit.startX }),
            ...(edit.startY === undefined ? {} : { startY: edit.startY }),
            ...(edit.startWarpId === undefined ? {} : { startWarpId: edit.startWarpId }),
            ...(edit.money === undefined ? {} : { money: edit.money }),
            ...(edit.coins === undefined ? {} : { coins: edit.coins }),
            ...(edit.difficulty === undefined ? {} : { difficulty: edit.difficulty })
          },
          edit.startIndex === undefined ? {} : { startIndex: edit.startIndex }
        )

  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That is already what a new game does' : null,
    patches: [],
    files: [
      {
        path: plan.relativePath,
        summary:
          plan.notes.length > 0 ? `${describe(plan)} — ${plan.notes.join('; ')}` : describe(plan),
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

function describe(plan: NewGameWritePlan): string {
  return plan.changes.length === 0
    ? plan.reason
    : plan.changes.map((change) => `${change.field}: ${change.before} → ${change.after}`).join('; ')
}
