import { randomUUID } from 'node:crypto'
import { planTrainerClassEdit, readTrainerClasses, type TrainerClassTable } from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectTrainerClassEditRequest,
  ProjectTrainerClassesView,
  TrainerClassSummary
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * The 116 trainer classes: a name, a prize-money multiplier, and a Poké Ball.
 *
 * `trainer-classes.ts` carries the facts. Three shape this layer:
 *
 * **There is no music column, and the panel must not imply one.**
 * `struct TrainerClass` is `{ u8 name[13]; u8 money; u16 ball; }`. Battle music
 * is a per-trainer field — the `Music:` line in a `.party` file — so it belongs
 * to the trainer editor and an edit here would have nowhere to land.
 *
 * **A missing column is a default, not a zero.** The game reads `money ?: 5`
 * and `ball ?: BALL_POKE`, and 92 of this project's 116 rows write no ball at
 * all. So each row carries both what the source says and what the game does,
 * the same way a heal location carries declared and effective coordinates.
 *
 * **A name is measured in bytes preproc emits, not characters.** `{PKMN}` is
 * two bytes, so `{PKMN} BREEDER` is ten bytes of the thirteen `name[13]`
 * allows, not fourteen. The capacity comes off the struct rather than a
 * constant here, so a project that widened it is believed.
 */
export const TRAINER_CLASSES_UNAVAILABLE: ProjectTrainerClassesView = {
  status: 'unavailable',
  reason: "Trainer classes here come from a project's battle_main.c; this session is a ROM",
  sourcePath: '',
  rows: [],
  nameCapacity: 0,
  moneyMax: 0,
  notes: []
}

export function readTrainerClassesForProject(
  session: ExpansionDocumentSession,
  countUsage = false
): ProjectTrainerClassesView {
  let table: TrainerClassTable
  try {
    table = readTrainerClasses(session.rootPath, { countUsage })
  } catch (cause) {
    return {
      ...TRAINER_CLASSES_UNAVAILABLE,
      reason: cause instanceof Error ? cause.message : 'The trainer classes could not be read'
    }
  }

  return {
    status: 'ready',
    reason: '',
    sourcePath: relativeTo(session.rootPath, table.path),
    rows: table.rows.map((row) => ({
      constant: row.constant,
      id: row.id,
      line: row.line,
      nameText: row.nameText,
      name: row.name,
      nameBytes: row.nameBytes,
      moneyText: row.moneyText,
      money: row.money,
      effectiveMoney: row.effectiveMoney,
      ballText: row.ballText,
      ball: row.ball,
      effectiveBall: row.effectiveBall,
      extraColumns: [...row.extraColumns],
      canonical: row.canonical,
      partyLabel: row.partyLabel,
      trainers: [...row.trainers]
    })),
    nameCapacity: table.nameCapacity,
    moneyMax: table.moneyMax,
    notes: [...table.notes]
  }
}

/**
 * The same table in the shape the Trainer Classes panel already consumes.
 *
 * The panel is a ROM editor that has been taught a second backend rather than
 * duplicated, so it reads `LearnTablesView.classes` on either document and the
 * project's extra columns — ball, usage, the raw text of each column — stay
 * behind `readProjectTrainerClasses` for whoever needs them. Two facts get
 * translated here rather than in the renderer:
 *
 * - **`canSetMoney` is answered, not inferred.** A row that stops before its
 *   money column can still be given one (the writer adds it inside the braces);
 *   a row whose money column is an expression the build decides cannot, because
 *   replacing that is a deliberate act and not what typing a number means.
 * - **A name that is not a string literal is shown as written.** `nameText`
 *   keeps `_("HIKER")`'s quotes out of the field for the ordinary row and shows
 *   the truth for a row this reader could not take a literal from.
 */
export function readProjectTrainerClassSummaries(session: ExpansionDocumentSession): {
  readonly classes: readonly TrainerClassSummary[]
  readonly issues: readonly string[]
} {
  const view = readTrainerClassesForProject(session)
  if (view.status !== 'ready') return { classes: [], issues: [view.reason] }

  return {
    classes: view.rows.map((row) => ({
      key: row.constant,
      id: row.id,
      constant: row.constant,
      name: row.name ?? row.nameText,
      nameCapacity: view.nameCapacity,
      nameCapacityIsCharacters: false,
      money: row.money,
      effectiveMoney: row.effectiveMoney,
      canSetMoney: row.moneyText === null || row.money !== null
    })),
    issues: view.notes
  }
}

export function previewProjectTrainerClassEdit(
  session: ExpansionDocumentSession,
  request: ProjectTrainerClassEditRequest
): ChangeSetPreview {
  const plan = planTrainerClassEdit(
    session.rootPath,
    request.constant,
    {
      ...(request.name === undefined ? {} : { name: request.name }),
      ...(request.money === undefined ? {} : { money: request.money }),
      ...(request.ball === undefined ? {} : { ball: request.ball })
    },
    { replaceConditionalValues: request.replaceConditionalValues }
  )

  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That row already says what you asked for' : null,
    patches: [],
    files: [
      {
        path: relativeTo(session.rootPath, plan.path),
        summary:
          plan.changes.length === 0
            ? plan.reason
            : plan.changes
                .map((change) => `${change.column}: ${change.before} → ${change.after}`)
                .join('; '),
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

function relativeTo(rootPath: string, path: string): string {
  return path.startsWith(rootPath) ? path.slice(rootPath.length + 1) : path
}
