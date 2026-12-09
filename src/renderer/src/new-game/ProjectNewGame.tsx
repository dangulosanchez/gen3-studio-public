import type {
  ChangeSetPreview,
  ProjectNewGameEditRequest,
  ProjectNewGameStart,
  ProjectNewGameView
} from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ConstantField } from '../map/ConstantField'
import { requireStudioApi } from '../studio-api'
import { SpeciesPicker } from '../species/SpeciesPicker'

/**
 * The New Game editor reading a project instead of a ROM.
 *
 * Not a second panel: `NewGamePanel` renders this when the open document is a
 * pokeemerald-expansion project and its own ROM sections when it is a ROM.
 * They are the same destination and the same subject — where a new game
 * starts, what it starts with — asked of the two kinds of document, which
 * answer in different vocabularies:
 *
 * - **The ROM's start is an immediate; a project's is a call.** The ROM half
 *   patches the instruction that loads the warp and refuses when that
 *   instruction has moved. Here it is `SetWarpDestination` in `WarpToTruck`,
 *   written with map *constants*, and there are two of them — one per side of
 *   `IS_FRLG`. Both are shown, saying which build compiles which, because a
 *   panel that showed "the start" would be right on an Emerald checkout and
 *   quietly wrong on a FireRed one.
 * - **The ROM's starter is a species id; a project's is a macro.** `u16` 277
 *   there, `GRASS_STARTER` here, defined as a ternary whose arms are species
 *   constants. So the box takes a name, and a name the project does not
 *   declare is refused by the writer rather than guessed at.
 *
 * Birch's speech and the naming screen's preset names have no section here on
 * purpose: on a project they are ordinary strings in `src/strings.c` and
 * `src/main_menu.c`, which the Text editor already finds and edits. A second
 * copy of those boxes would be a second place to edit one thing.
 */
/** The only warp id with a name; everything else in that box is a number. */
const WARP_ID_CHOICES = ['WARP_ID_NONE']

export function ProjectNewGame({
  sessionId,
  version
}: {
  readonly sessionId: string
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<ProjectNewGameView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [staged, setStaged] = useState<{
    readonly label: string
    readonly preview: ChangeSetPreview
  } | null>(null)
  /**
   * Applying an edit to a project does not bump the document version the way a
   * ROM change set does — `onStudioDocumentChange` only fires for the ROM
   * session — so the panel re-reads its own source after a write rather than
   * showing what the file said a moment ago.
   */
  const [reloads, setReloads] = useState(0)

  const [startIndex, setStartIndex] = useState<number | null>(null)
  const [startDraft, setStartDraft] = useState<StartDraft | null>(null)
  const [valueDraft, setValueDraft] = useState<ValueDraft | null>(null)
  const [starterDraft, setStarterDraft] = useState<Record<number, string>>({})

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readProjectNewGame(sessionId)
      .then((result) => {
        if (canceled) return
        setView(result)
        setError(null)
        setStaged(null)
        setStartIndex(result.activeStartIndex ?? result.starts[0]?.index ?? null)
        setStartDraft(null)
        setValueDraft(null)
        setStarterDraft({})
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(
            cause instanceof Error ? cause.message : "Reading the project's new game failed."
          )
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version, reloads])

  const selected = useMemo(
    () => view?.starts.find((start) => start.index === startIndex) ?? null,
    [startIndex, view]
  )
  const start = startDraft ?? (selected === null ? null : draftOf(selected))
  const values = valueDraft ?? (view === null ? null : valuesOf(view))

  const stage = useCallback(
    async (label: string, request: NewGameEdit): Promise<void> => {
      setBusy(true)
      setError(null)
      try {
        const preview = await previewEdit(sessionId, request)
        setStaged({ label, preview })
      } catch (cause: unknown) {
        setStaged(null)
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [sessionId]
  )

  const apply = useCallback(async (): Promise<void> => {
    if (staged === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.preview.id)
      setStaged(null)
      setReloads((count) => count + 1)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [sessionId, staged])

  const stageStart = useCallback((): void => {
    if (selected === null || start === null) return
    const wanted = changedStartFields(selected, start)
    if ('problem' in wanted) {
      setStaged(null)
      setError(wanted.problem)
      return
    }
    void stage(`Start of a new game`, {
      kind: 'start',
      startIndex: selected.index,
      ...wanted.changes
    })
  }, [selected, stage, start])

  const stageValues = useCallback((): void => {
    if (view === null || values === null) return
    const wanted = changedValueFields(view, values)
    if ('problem' in wanted) {
      setStaged(null)
      setError(wanted.problem)
      return
    }
    void stage('What a new game gives the player', { kind: 'start', ...wanted.changes })
  }, [stage, values, view])

  if (view !== null && view.status === 'unavailable') {
    return (
      <div className="entity-empty-state">
        <p>{view.reason}</p>
      </div>
    )
  }

  return (
    <div className="new-game">
      <div className="panel-heading">
        <h2>New Game</h2>
        <p className="crud-command-note">
          Where a new game starts, what it starts with, and the three starters — read out of{' '}
          <code>src/new_game.c</code> and <code>src/starter_choose.c</code> rather than out of
          compiled code.
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {view === null ? (
        <p className="crud-command-note">Reading…</p>
      ) : (
        <>
          {view.notes.map((note) => (
            <div className="notice-card notice-card--compact" key={note}>
              {note}
            </div>
          ))}

          <section className="card card--wide">
            <h2>Where a new game starts</h2>
            <p className="crud-command-note">
              Every <code>SetWarpDestination</code> in <code>{view.warpFunction}</code>, with the
              build each one applies to. This project builds <code>{view.gameVersion}</code>, so the
              marked call is the live one and the other is text the compiler drops.
            </p>

            <ul className="new-game__code-values">
              {view.starts.map((entry) => (
                <li className="new-game__code-value" key={entry.index}>
                  <header>
                    <label>
                      <input
                        checked={entry.index === startIndex}
                        name="project-new-game-start"
                        onChange={() => {
                          setStartIndex(entry.index)
                          setStartDraft(null)
                        }}
                        type="radio"
                      />{' '}
                      <strong>{entry.mapId ?? 'a map named in two halves'}</strong>
                    </label>
                    <span className="new-game__code-context">
                      {entry.active === true
                        ? `this ${view.gameVersion} build compiles this one`
                        : entry.active === false
                          ? `only a ${entry.appliesTo === 'frlg' ? 'FireRed/LeafGreen' : 'different'} build takes this one`
                          : 'this reader will not say which build takes this one'}
                    </span>
                  </header>
                  <p className="new-game__code-detail">
                    {entry.positionMeaning}. Warp <code>{entry.warpId}</code>, x{' '}
                    <code>{entry.x}</code>, y <code>{entry.y}</code> — <code>src/new_game.c</code>{' '}
                    line {entry.line}
                    {entry.condition === null ? '' : `, under ${entry.condition}`}.
                  </p>
                </li>
              ))}
            </ul>

            {selected !== null && start !== null && (
              <>
                <label className="field-label">
                  Start on which map{' '}
                  <em>a map constant; group and number are the build&rsquo;s job</em>
                </label>
                <ConstantField
                  choices={view.mapChoices}
                  fieldKey="Start map"
                  onChange={(mapId) => setStartDraft({ ...start, mapId })}
                  placeholder="MAP_LITTLEROOT_TOWN"
                  value={start.mapId}
                />

                <div className="new-game__code-controls">
                  <label className="field-label">
                    Warp
                    <ConstantField
                      choices={WARP_ID_CHOICES}
                      fieldKey="Start warp id"
                      onChange={(warpId) => setStartDraft({ ...start, warpId })}
                      placeholder="WARP_ID_NONE"
                      value={start.warpId}
                    />
                  </label>
                  <label className="field-label">
                    x
                    <input
                      aria-label="Start x"
                      className="new-game__coordinate"
                      onChange={(changeEvent) =>
                        setStartDraft({ ...start, x: changeEvent.target.value })
                      }
                      type="text"
                      value={start.x}
                    />
                  </label>
                  <label className="field-label">
                    y
                    <input
                      aria-label="Start y"
                      className="new-game__coordinate"
                      onChange={(changeEvent) =>
                        setStartDraft({ ...start, y: changeEvent.target.value })
                      }
                      type="text"
                      value={start.y}
                    />
                  </label>
                </div>
                <p className="crud-command-note">
                  <code>-1</code> is a value, not a blank: with no warp to use,{' '}
                  <code>SetPlayerCoordsFromWarp</code> puts the player in the middle of the map. A
                  warp id other than <code>WARP_ID_NONE</code> wins over both boxes.
                </p>

                <div className="new-game__code-controls">
                  <button
                    disabled={busy || !startChanged(selected, start)}
                    onClick={() => stageStart()}
                    type="button"
                  >
                    Prepare
                  </button>
                  <button
                    disabled={busy || !startChanged(selected, start)}
                    onClick={() => setStartDraft(null)}
                    type="button"
                  >
                    Reset
                  </button>
                </div>
              </>
            )}
          </section>

          <section className="card card--wide">
            <h2>What a new game gives the player</h2>
            <p className="crud-command-note">
              The arguments <code>NewGameInitData</code> passes to <code>SetMoney</code>,{' '}
              <code>SetCoins</code> and <code>SetCurrentDifficultyLevel</code>. A blank box is a
              call this project does not make, or one whose argument is not a plain value.
            </p>
            {values !== null && (
              <>
                <div className="new-game__code-controls">
                  <label className="field-label">
                    Money
                    <input
                      aria-label="Starting money"
                      disabled={view.money === null}
                      max={view.maxMoney}
                      min={0}
                      onChange={(changeEvent) =>
                        setValueDraft({ ...values, money: changeEvent.target.value })
                      }
                      type="number"
                      value={values.money}
                    />
                  </label>
                  <span className="new-game__code-range">0–{view.maxMoney.toLocaleString()}</span>
                  <label className="field-label">
                    Coins
                    <input
                      aria-label="Starting coins"
                      disabled={view.coins === null}
                      min={0}
                      onChange={(changeEvent) =>
                        setValueDraft({ ...values, coins: changeEvent.target.value })
                      }
                      type="number"
                      value={values.coins}
                    />
                  </label>
                  <label className="field-label">
                    Difficulty
                    <ConstantField
                      choices={view.difficultyChoices}
                      disabled={view.difficulty === null}
                      fieldKey="Starting difficulty"
                      onChange={(difficulty) => setValueDraft({ ...values, difficulty })}
                      placeholder="DIFFICULTY_NORMAL"
                      value={values.difficulty}
                    />
                  </label>
                </div>
                <div className="new-game__code-controls">
                  <button
                    disabled={busy || !valuesChanged(view, values)}
                    onClick={() => stageValues()}
                    type="button"
                  >
                    Prepare
                  </button>
                  <button
                    disabled={busy || !valuesChanged(view, values)}
                    onClick={() => setValueDraft(null)}
                    type="button"
                  >
                    Reset
                  </button>
                </div>
              </>
            )}
            <p className="crud-command-note">
              A name the naming screen accepts is {view.playerNameLength} characters long, which is{' '}
              <code>PLAYER_NAME_LENGTH</code> and not a setting.
            </p>
          </section>

          <section className="card card--wide">
            <h2>Starters</h2>
            <p className="crud-command-note">
              <code>sStarterMon</code> holds three macros rather than three species, so what is
              written here is the arm of the macro this build compiles — the project&rsquo;s own{' '}
              <code>#define</code> stays the name it already is.
            </p>
            <ul className="new-game__code-values">
              {view.starters.map((slot) => {
                const value = starterDraft[slot.slot] ?? slot.species ?? ''
                return (
                  <li className="new-game__code-value" key={slot.slot}>
                    <header>
                      {slot.image === '' ? (
                        <span className="new-game__starter-icon new-game__starter-icon--none" />
                      ) : (
                        <img alt="" className="new-game__starter-icon" src={slot.image} />
                      )}
                      <strong>{slot.entry}</strong>
                      {slot.otherBuildSpecies !== null && (
                        <span className="new-game__code-context">
                          the other build&rsquo;s arm is {slot.otherBuildSpecies}
                        </span>
                      )}
                    </header>
                    {slot.editable ? (
                      <div className="new-game__code-controls">
                        {/* A list, not a memory test. The species this project
                            declares are a thousand-odd constants and the old box
                            asked for one of them spelled exactly right, with no
                            way to see what was on offer. Still an input, so a
                            constant the list has not caught up with is typeable. */}
                        <SpeciesPicker
                          ariaLabel={`Choose starter ${slot.slot + 1}`}
                          emptyLabel="Browse Pokémon…"
                          onChange={(chosen) =>
                            chosen.constant &&
                            setStarterDraft({ ...starterDraft, [slot.slot]: chosen.constant })
                          }
                          sessionId={sessionId}
                          value={value.trim()}
                        />
                        <ConstantField
                          choices={view.speciesChoices}
                          fieldKey={`Starter ${slot.slot + 1}`}
                          onChange={(species) =>
                            setStarterDraft({ ...starterDraft, [slot.slot]: species })
                          }
                          placeholder="SPECIES_TREECKO"
                          value={value}
                        />
                        <button
                          disabled={busy || value.trim() === '' || value.trim() === slot.species}
                          onClick={() =>
                            void stage(`Starter ${slot.slot + 1}`, {
                              kind: 'starters',
                              starters: [{ slot: slot.slot, species: value.trim() }]
                            })
                          }
                          type="button"
                        >
                          Prepare
                        </button>
                      </div>
                    ) : (
                      <p className="error-card error-card--compact">
                        Nothing in this slot&rsquo;s chain is a plain species constant, so writing a
                        name here would change what the file says without changing what it compiles.
                      </p>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        </>
      )}

      {staged !== null && (
        <div className="card card--transaction">
          <header className="card-heading-row">
            <h2>{staged.label}</h2>
            <code>{staged.preview.title}</code>
          </header>
          <ol className="learn__egg-moves">
            {(staged.preview.files ?? []).map((entry) => (
              <li key={entry.path}>
                <div>
                  <strong>{entry.path}</strong>
                </div>
                <div className="crud-command-note">{entry.summary}</div>
              </li>
            ))}
          </ol>
          {!staged.preview.canApply && staged.preview.blockedReason !== null && (
            <div className="error-card error-card--compact">{staged.preview.blockedReason}</div>
          )}
          <div className="new-game__code-controls">
            <button
              disabled={busy || !staged.preview.canApply}
              onClick={() => void apply()}
              type="button"
            >
              Apply
            </button>
            <button disabled={busy} onClick={() => setStaged(null)} type="button">
              Discard
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** The start call's four editable arguments, as written, while being edited. */
interface StartDraft {
  readonly mapId: string
  readonly warpId: string
  readonly x: string
  readonly y: string
}

interface ValueDraft {
  readonly money: string
  readonly coins: string
  readonly difficulty: string
}

type NewGameEdit = ProjectNewGameEditRequest['edit']
type StartEdit = Extract<NewGameEdit, { kind: 'start' }>
type StartChanges = Omit<StartEdit, 'kind' | 'startIndex'>

async function previewEdit(sessionId: string, edit: NewGameEdit): Promise<ChangeSetPreview> {
  return requireStudioApi().previewProjectNewGameEdit({ sessionId, edit })
}

function draftOf(start: ProjectNewGameStart): StartDraft {
  return { mapId: start.mapId ?? '', warpId: start.warpId, x: start.x, y: start.y }
}

function valuesOf(view: ProjectNewGameView): ValueDraft {
  return {
    money: view.money === null ? '' : String(view.money),
    coins: view.coins === null ? '' : String(view.coins),
    difficulty: view.difficulty ?? ''
  }
}

function startChanged(start: ProjectNewGameStart, draft: StartDraft): boolean {
  const current = draftOf(start)
  return (
    draft.mapId.trim() !== current.mapId ||
    draft.warpId.trim() !== current.warpId ||
    draft.x.trim() !== current.x ||
    draft.y.trim() !== current.y
  )
}

function valuesChanged(view: ProjectNewGameView, draft: ValueDraft): boolean {
  const current = valuesOf(view)
  return (
    draft.money.trim() !== current.money ||
    draft.coins.trim() !== current.coins ||
    draft.difficulty.trim() !== current.difficulty
  )
}

/**
 * Only what moved is sent.
 *
 * Every field the request carries is spliced over the argument it addresses, so
 * sending the whole form would rewrite `MAP_GROUP(X), MAP_NUM(X)` on a call
 * whose two halves deliberately name different maps — the same reason the fly
 * table's editor sends its columns one at a time.
 */
function changedStartFields(
  start: ProjectNewGameStart,
  draft: StartDraft
): { changes: StartChanges } | { problem: string } {
  const current = draftOf(start)
  let changes: StartChanges = {}

  if (draft.mapId.trim() !== current.mapId) {
    if (draft.mapId.trim() === '') return { problem: 'A start needs a map constant.' }
    changes = { ...changes, startMapId: draft.mapId.trim() }
  }
  if (draft.warpId.trim() !== current.warpId) {
    if (draft.warpId.trim() === '') return { problem: 'A start needs a warp id.' }
    changes = { ...changes, startWarpId: draft.warpId.trim() }
  }
  for (const axis of ['x', 'y'] as const) {
    if (draft[axis].trim() === current[axis]) continue
    const parsed = Number(draft[axis].trim())
    if (draft[axis].trim() === '' || !Number.isInteger(parsed)) {
      return {
        problem: `${axis} has to be a whole number — -1 for “wherever the warp, or the middle of the map, puts the player”.`
      }
    }
    changes = axis === 'x' ? { ...changes, startX: parsed } : { ...changes, startY: parsed }
  }
  return { changes }
}

function changedValueFields(
  view: ProjectNewGameView,
  draft: ValueDraft
): { changes: StartChanges } | { problem: string } {
  const current = valuesOf(view)
  let changes: StartChanges = {}

  for (const field of ['money', 'coins'] as const) {
    if (draft[field].trim() === current[field]) continue
    const parsed = Number(draft[field].trim())
    if (draft[field].trim() === '' || !Number.isInteger(parsed) || parsed < 0) {
      return {
        problem: `The ${field} a new game gives has to be a whole number, and not negative.`
      }
    }
    if (field === 'money' && parsed > view.maxMoney) {
      return { problem: `A save cannot hold more than ${view.maxMoney.toLocaleString()} money.` }
    }
    changes = field === 'money' ? { ...changes, money: parsed } : { ...changes, coins: parsed }
  }
  if (draft.difficulty.trim() !== current.difficulty) {
    if (draft.difficulty.trim() === '') {
      return { problem: 'A difficulty is a constant, so there is no empty one to write.' }
    }
    changes = { ...changes, difficulty: draft.difficulty.trim() }
  }
  return { changes }
}
