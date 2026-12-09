import type {
  ChangeSetPreview,
  NewGameView,
  RomTextEditPreview,
  SpriteAssetList
} from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { SpeechEditor } from './SpeechEditor'
import { ProjectNewGame } from './ProjectNewGame'
import type { DestinationBackend } from '../shell/destinations'
import { requireStudioApi } from '../studio-api'
import { SpeciesPicker } from '../species/SpeciesPicker'

/**
 * The opening.
 *
 * Starters, Professor Birch's speech, and the names the naming screen offers —
 * the first five minutes of the game, and the part of a hack that gets edited
 * first. All three are ordinary data and all three were previously unreachable,
 * because none of them hangs off a script or a catalogued table.
 *
 * The panel also names the things next to them that are *not* data. The
 * starting map, the starting money, and the Pokémon Birch releases during the
 * speech are compiled immediates, so a field for them would write bytes the
 * game never reads. Saying where they live is more use than a control that
 * appears to work.
 *
 * All of that is true of a ROM. A project says the same things in C, and says
 * them in a different vocabulary — a call rather than an immediate, a map
 * constant rather than a group and a number, a macro rather than a species id —
 * so the sections below are the ROM's answer and `ProjectNewGame` is the
 * project's. One destination, because "where does a new game start" is one
 * subject; two readers, because the two documents genuinely disagree about what
 * the answer is made of. `backend` is passed in rather than inferred from a
 * failed read: which document is open is a fact the shell already has, and
 * every entry in `project-backend-parity.md` begins with a renderer guessing.
 */
export function NewGamePanel({
  backend,
  sessionId,
  version
}: {
  readonly backend: DestinationBackend | null
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  if (sessionId === null) {
    return (
      <div className="entity-empty-state">
        <p>Open a ROM or a pokeemerald-expansion project to edit its opening.</p>
      </div>
    )
  }
  return backend === 'expansion' ? (
    <ProjectNewGame sessionId={sessionId} version={version} />
  ) : (
    <RomNewGame sessionId={sessionId} version={version} />
  )
}

/** The ROM's opening: three tables and the compiled code around them. */
function RomNewGame({
  sessionId,
  version
}: {
  readonly sessionId: string
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<NewGameView | null>(null)
  /**
   * Every species' party icon and name, from the list Sprite Studio already
   * builds. One call covers the picker *and* keeps the picture live as the
   * choice changes, which a per-starter sprite in the payload could not.
   */
  const [species, setSpecies] = useState<SpriteAssetList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [starterDraft, setStarterDraft] = useState<Record<number, number>>({})
  const [textDraft, setTextDraft] = useState<Record<number, string>>({})
  const [codeDraft, setCodeDraft] = useState<Record<string, number>>({})
  const [staged, setStaged] = useState<{
    readonly label: string
    readonly preview: ChangeSetPreview | RomTextEditPreview
    readonly version: number
  } | null>(null)
  const [busy, setBusy] = useState(false)

  const preview = staged !== null && staged.version === version ? staged : null
  const speciesById = useMemo(
    () => new Map((species?.assets ?? []).map((asset) => [asset.id, asset])),
    [species]
  )

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readNewGame(sessionId)
      .then((result) => {
        if (canceled) return
        setView(result)
        setStarterDraft({})
        setTextDraft({})
        setCodeDraft({})
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the opening failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .listSpriteAssets(sessionId, 'species-icon')
      .then((list) => {
        // A missing icon table costs the pictures, never the editor.
        if (!canceled && list.status === 'ready') setSpecies(list)
      })
      .catch(() => undefined)
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const stageStarter = useCallback(
    async (slot: number, speciesId: number): Promise<void> => {
      setBusy(true)
      setError(null)
      try {
        const result = await requireStudioApi().previewStarterEdit({ sessionId, slot, speciesId })
        setStaged({ label: `Starter ${slot + 1}`, preview: result, version })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [sessionId, version]
  )

  const stageText = useCallback(
    async (offset: number, text: string, label: string): Promise<void> => {
      setBusy(true)
      setError(null)
      try {
        const result = await requireStudioApi().previewRomTextEdit({ sessionId, offset, text })
        setStaged({ label, preview: result, version })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [sessionId, version]
  )

  const stageRestore = useCallback(
    async (id: string, label: string): Promise<void> => {
      setBusy(true)
      setError(null)
      try {
        const result = await requireStudioApi().previewCodeRestore({ sessionId, id })
        setStaged({ label: `Restore ${label.toLowerCase()}`, preview: result, version })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the restore failed.')
      } finally {
        setBusy(false)
      }
    },
    [sessionId, version]
  )

  const stageCode = useCallback(
    async (id: string, value: number, label: string): Promise<void> => {
      setBusy(true)
      setError(null)
      try {
        const result = await requireStudioApi().previewCodeValueEdit({ sessionId, id, value })
        setStaged({ label, preview: result, version })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [sessionId, version]
  )

  const apply = useCallback(async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.preview.id)
      setStaged(null)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [preview, sessionId])

  const refusal = preview !== null && 'refusal' in preview.preview ? preview.preview.refusal : null

  return (
    <div className="new-game">
      <div className="panel-heading">
        <h2>New Game</h2>
        <p className="crud-command-note">
          The three starters, Birch’s speech, and the preset names — the first five minutes of the
          game.
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}
      {view?.issues.map((issue) => (
        <div className="notice-card notice-card--compact" key={issue}>
          {issue}
        </div>
      ))}

      {view === null ? (
        <p className="crud-command-note">Reading…</p>
      ) : (
        <>
          <section className="card card--wide">
            <h2>Starters</h2>
            <p className="crud-command-note">
              Three <code>u16</code> species ids, in the order the balls sit on the table.
            </p>
            <ol className="new-game__starters">
              {view.starters.map((starter) => {
                const value = starterDraft[starter.slot] ?? starter.speciesId
                const chosen = speciesById.get(value)
                return (
                  <li key={starter.slot}>
                    <span className="new-game__ball">{starter.slot + 1}</span>
                    {chosen?.image ? (
                      <img alt="" className="new-game__starter-icon" src={chosen.image} />
                    ) : (
                      <span className="new-game__starter-icon new-game__starter-icon--none" />
                    )}
                    {species !== null && species.assets.length > 0 ? (
                      <select
                        aria-label={`Starter ${starter.slot + 1}`}
                        onChange={(changeEvent) =>
                          setStarterDraft({
                            ...starterDraft,
                            [starter.slot]: Number(changeEvent.target.value)
                          })
                        }
                        value={value}
                      >
                        {/* A species the list does not cover is still the
                            current value, so it has to stay selectable. */}
                        {!speciesById.has(value) && (
                          <option value={value}>{starter.speciesName}</option>
                        )}
                        {species.assets.map((asset) => (
                          <option key={asset.id} value={asset.id}>
                            {asset.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        aria-label={`Starter ${starter.slot + 1} species id`}
                        max={0xffff}
                        min={0}
                        onChange={(changeEvent) =>
                          setStarterDraft({
                            ...starterDraft,
                            [starter.slot]: Number(changeEvent.target.value)
                          })
                        }
                        type="number"
                        value={value}
                      />
                    )}
                    <button
                      disabled={busy || value === starter.speciesId}
                      onClick={() => void stageStarter(starter.slot, value)}
                      type="button"
                    >
                      Prepare
                    </button>
                  </li>
                )
              })}
            </ol>
          </section>

          <section className="card card--wide">
            <h2>Birch’s speech</h2>
            <p className="crud-command-note">
              In the order the player hears it, drawn as the message box the player sees it in. Each
              line is anchored by the literal-pool word that names it, so a hack that already moved
              one is still found and still edited.
            </p>

            <SpeechEditor
              busy={busy}
              drafts={textDraft}
              lines={view.texts}
              onChange={(offset, text) => setTextDraft({ ...textDraft, [offset]: text })}
              onPrepare={(line, text) => void stageText(line.offset, text, line.symbol)}
            />
          </section>

          <section className="card card--wide">
            <h2>Preset names</h2>
            <p className="crud-command-note">
              What the naming screen offers. Each is its own string behind its own pointer, so a
              longer name is moved and repointed like any other text.
            </p>
            <div className="new-game__names">
              {(
                [
                  ['Boy', view.maleNames],
                  ['Girl', view.femaleNames]
                ] as const
              ).map(([label, names]) => (
                <div key={label}>
                  <h3>{label}</h3>
                  <ol className="new-game__name-list">
                    {names.map((name) => {
                      const value = textDraft[name.offset] ?? name.source
                      return (
                        <li key={name.offset}>
                          <input
                            aria-label={`${label} name ${name.index + 1}`}
                            onChange={(changeEvent) =>
                              setTextDraft({
                                ...textDraft,
                                [name.offset]: changeEvent.target.value
                              })
                            }
                            type="text"
                            value={value}
                          />
                          <button
                            disabled={busy || value === name.source}
                            onClick={() =>
                              void stageText(name.offset, value, `${label} name ${name.index + 1}`)
                            }
                            type="button"
                          >
                            Prepare
                          </button>
                        </li>
                      )
                    })}
                  </ol>
                </div>
              ))}
            </div>
          </section>

          <section className="card card--wide">
            <h2>Compiled into the game</h2>
            <p className="crud-command-note">
              These sit beside the values above in the same source files, but each one is an
              instruction operand rather than a table entry. They can be written — and each is
              offered only while the code that owns it still matches a shape this panel recognises:
              the reference build&rsquo;s own instructions, or the starting-map rewrite older map
              tools install. Writing into code that has moved crashes a new game rather than showing
              a wrong number.
            </p>

            <ul className="new-game__code-values">
              {view.codeValues.map((entry) => {
                const value = codeDraft[entry.id] ?? entry.value
                const chosen = entry.kind === 'species' ? speciesById.get(value) : undefined
                return (
                  <li className="new-game__code-value" key={entry.id}>
                    <header>
                      <strong>{entry.label}</strong>
                      {entry.context !== '' && (
                        <span className="new-game__code-context">{entry.context}</span>
                      )}
                      {entry.blockedReason === null &&
                        entry.reference !== null &&
                        entry.value !== entry.reference && (
                          <span className="new-game__changed">
                            retail was {entry.reference.toLocaleString()}
                          </span>
                        )}
                    </header>
                    <p className="new-game__code-detail">{entry.detail}</p>

                    {entry.blockedReason !== null ? (
                      <p className="error-card error-card--compact">{entry.blockedReason}</p>
                    ) : (
                      <div className="new-game__code-controls">
                        {entry.kind === 'species' && chosen?.image && (
                          <img alt="" className="new-game__starter-icon" src={chosen.image} />
                        )}
                        {entry.kind === 'species' ? (
                          <SpeciesPicker
                            ariaLabel={entry.label}
                            onChange={(chosen) =>
                              setCodeDraft({ ...codeDraft, [entry.id]: chosen.id })
                            }
                            sessionId={sessionId}
                            value={value}
                          />
                        ) : (
                          <input
                            aria-label={entry.label}
                            max={entry.maximum}
                            min={entry.minimum}
                            onChange={(changeEvent) =>
                              setCodeDraft({
                                ...codeDraft,
                                [entry.id]: Number(changeEvent.target.value)
                              })
                            }
                            type="number"
                            value={value}
                          />
                        )}
                        <span className="new-game__code-range">
                          {entry.minimum}–{entry.maximum.toLocaleString()}
                        </span>
                        <button
                          disabled={busy || value === entry.value}
                          onClick={() => void stageCode(entry.id, value, entry.label)}
                          type="button"
                        >
                          Prepare
                        </button>
                      </div>
                    )}

                    {entry.sitesDisagree && (
                      <p className="crud-command-note">
                        This value is written in more than one place and they no longer agree —
                        something changed one of them alone. Preparing a change here writes both.
                      </p>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>

          <section className="card card--wide">
            <h2>Back to retail</h2>
            <p className="crud-command-note">
              Older tools change the opening by rewriting whole instructions — the starting warp, or
              the literal that silences the truck ride. Each region here can be put back to the
              reference build byte for byte, offered only while the code around it still proves
              where it is.
            </p>
            <ul className="new-game__code-values">
              {view.codeRestores.map((entry) => (
                <li className="new-game__code-value new-game__code-restore" key={entry.id}>
                  <header>
                    <strong>{entry.label}</strong>
                    {entry.state === 'retail' && (
                      <span className="new-game__code-context">matches retail</span>
                    )}
                    {entry.state === 'edited' && (
                      <span className="new-game__changed">
                        edited — {entry.differingBytes}{' '}
                        {entry.differingBytes === 1 ? 'byte differs' : 'bytes differ'}
                      </span>
                    )}
                  </header>
                  <p className="new-game__code-detail">{entry.detail}</p>
                  {entry.blockedReason !== null ? (
                    <p className="error-card error-card--compact">{entry.blockedReason}</p>
                  ) : (
                    entry.state === 'edited' && (
                      <div className="new-game__code-controls">
                        <button
                          disabled={busy}
                          onClick={() => void stageRestore(entry.id, entry.label)}
                          type="button"
                        >
                          Restore retail
                        </button>
                      </div>
                    )
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {preview !== null && (
        <div className="card card--transaction">
          {refusal !== null && refusal !== undefined ? (
            <div className="error-card error-card--compact">{refusal}</div>
          ) : (
            <>
              <p>
                {preview.label} — {preview.preview.changedByteCount} bytes.
              </p>
              <button
                disabled={busy || !preview.preview.canApply}
                onClick={() => void apply()}
                type="button"
              >
                Apply
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
