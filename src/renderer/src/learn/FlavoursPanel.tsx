import type { BerrySummary, ChangeSetPreview, FlavourTablesView } from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * Berries and natures — two tables that decide how a hack feels to play.
 *
 * Berry *trees* have been readable in scripts for a while; what a berry **is**
 * had no reader, so growth time, yield, and the five flavours behind Pokéblocks
 * and contests were unreachable. Natures are the other end of the same idea:
 * five signed bytes per nature is where every "+10% Attack" in the game comes
 * from, and reading them unsigned turns every fall into 255.
 *
 * The flavours are shown as bars because that is how they are used — a berry is
 * chosen by which flavour dominates, not by a number — and the nature grid is
 * five columns because a nature is a shape, one up and one down.
 */

const FLAVOURS = [
  { key: 'spicy', label: 'Spicy' },
  { key: 'dry', label: 'Dry' },
  { key: 'sweet', label: 'Sweet' },
  { key: 'bitter', label: 'Bitter' },
  { key: 'sour', label: 'Sour' }
] as const

export function FlavoursPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<FlavourTablesView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [berryDraft, setBerryDraft] = useState<Partial<BerrySummary>>({})
  const [natureDraft, setNatureDraft] = useState<Record<number, readonly number[]>>({})
  const [staged, setStaged] = useState<{
    readonly label: string
    readonly preview: ChangeSetPreview
    readonly version: number
  } | null>(null)
  const [busy, setBusy] = useState(false)

  const preview = staged !== null && staged.version === version ? staged : null

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readFlavourTables(sessionId)
      .then((result) => {
        if (canceled) return
        setView(result)
        setBerryDraft({})
        setNatureDraft({})
        setError(null)
        setSelected((current) => current ?? result.berries[0]?.id ?? null)
      })
      .catch((cause: unknown) => {
        if (!canceled) setError(cause instanceof Error ? cause.message : 'Reading failed.')
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const berry = useMemo(
    () => view?.berries.find((entry) => entry.id === selected) ?? null,
    [selected, view]
  )

  const stage = useCallback(
    async (label: string, run: () => Promise<ChangeSetPreview>): Promise<void> => {
      setBusy(true)
      setError(null)
      try {
        setStaged({ label, preview: await run(), version })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [version]
  )

  const apply = useCallback(async (): Promise<void> => {
    if (!sessionId || preview === null) return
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

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a ROM or a project to see its berries and natures.</p>
      </div>
    )
  }

  /**
   * Whether the open document can be asked to change these tables.
   *
   * Read from the view rather than worked out from what is open. A renderer
   * that infers a capability from a null is the shape every parity defect in
   * this repo has had, and the one fact the panel needs — "can this be written"
   * — is one each backend already answers for itself.
   */
  const editable = view?.canEdit === true

  const field = <K extends keyof BerrySummary>(key: K): BerrySummary[K] | undefined =>
    (berryDraft[key] ?? berry?.[key]) as BerrySummary[K] | undefined

  const berryChanged =
    berry !== null &&
    Object.entries(berryDraft).some(([key, value]) => value !== berry[key as keyof BerrySummary])

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Berries &amp; Natures</h2>
        <p className="crud-command-note">
          What a berry grows into and tastes of, and the stat every nature raises against the one it
          lowers.
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}
      {view !== null && !editable && (
        <div className="notice-card notice-card--compact">
          Read-only. This document states a berry as C with build-configuration macros in it —
          <code> YIELD_RATE</code> and <code>GROWTH_DURATION</code> pick a number per generation —
          and a nature as the pair of stats it raises and lowers rather than as five bytes. All of
          that is read here; writing a value back through it is a separate job and is not built.
        </div>
      )}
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
            <h2>Berries</h2>
            <div className="learn__layout">
              <ol className="learn__species">
                {view.berries.map((entry) => (
                  <li key={entry.id}>
                    <button
                      className={
                        entry.id === selected ? 'flavour__row flavour__row--active' : 'flavour__row'
                      }
                      onClick={() => {
                        setSelected(entry.id)
                        setBerryDraft({})
                      }}
                      type="button"
                    >
                      <span>{entry.name}</span>
                      <span className="flavour__mini">{dominant(entry)}</span>
                    </button>
                  </li>
                ))}
              </ol>

              <div className="learn__detail">
                {berry === null ? (
                  <p className="crud-command-note">Choose a berry.</p>
                ) : (
                  <>
                    <header className="card-heading-row">
                      <h2>{berry.name}</h2>
                      <code>#{berry.id}</code>
                    </header>

                    <div className="flavour__grid">
                      <label>
                        Name
                        <input
                          disabled={!editable}
                          maxLength={berry.nameCapacity - 1}
                          onChange={(e) => setBerryDraft({ ...berryDraft, name: e.target.value })}
                          type="text"
                          value={field('name') ?? ''}
                        />
                      </label>
                      <label>
                        Firmness
                        <select
                          disabled={!editable}
                          onChange={(e) =>
                            setBerryDraft({ ...berryDraft, firmness: Number(e.target.value) })
                          }
                          value={field('firmness') ?? 0}
                        >
                          {view.firmnessLabels.map((label, index) => (
                            <option key={label} value={index}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Size · tenths of a cm
                        <input
                          disabled={!editable}
                          min={0}
                          onChange={(e) =>
                            setBerryDraft({ ...berryDraft, size: Number(e.target.value) })
                          }
                          type="number"
                          value={field('size') ?? 0}
                        />
                      </label>
                      <label>
                        {view.stageDurationLabel}
                        <input
                          disabled={!editable}
                          min={0}
                          onChange={(e) =>
                            setBerryDraft({ ...berryDraft, stageDuration: Number(e.target.value) })
                          }
                          type="number"
                          value={field('stageDuration') ?? 0}
                        />
                      </label>
                      <label>
                        Yield · min
                        <input
                          disabled={!editable}
                          min={0}
                          onChange={(e) =>
                            setBerryDraft({ ...berryDraft, minYield: Number(e.target.value) })
                          }
                          type="number"
                          value={field('minYield') ?? 0}
                        />
                      </label>
                      <label>
                        Yield · max
                        <input
                          disabled={!editable}
                          min={0}
                          onChange={(e) =>
                            setBerryDraft({ ...berryDraft, maxYield: Number(e.target.value) })
                          }
                          type="number"
                          value={field('maxYield') ?? 0}
                        />
                      </label>
                    </div>

                    <h3 className="flavour__heading">Flavours</h3>
                    <ol className="flavour__bars">
                      {FLAVOURS.map((flavour) => {
                        const value = (field(flavour.key) as number | undefined) ?? 0
                        return (
                          <li key={flavour.key}>
                            <span className="flavour__label">{flavour.label}</span>
                            <span className="flavour__bar">
                              <span style={{ width: `${Math.min(100, (value / 40) * 100)}%` }} />
                            </span>
                            <input
                              aria-label={flavour.label}
                              disabled={!editable}
                              max={255}
                              min={0}
                              onChange={(e) =>
                                setBerryDraft({
                                  ...berryDraft,
                                  [flavour.key]: Number(e.target.value)
                                })
                              }
                              type="number"
                              value={value}
                            />
                          </li>
                        )
                      })}
                    </ol>

                    {editable && (
                      <button
                        disabled={busy || !berryChanged}
                        onClick={() =>
                          void stage(berry.name, () =>
                            requireStudioApi().previewBerryEdit({
                              sessionId,
                              id: berry.id,
                              ...berryDraft
                            })
                          )
                        }
                        type="button"
                      >
                        Prepare change
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </section>

          <section className="card card--wide">
            <h2>Natures</h2>
            {editable && (
              <p className="crud-command-note">
                <code>+1</code> is the 10% rise and <code>-1</code> the fall. The game switches on
                exactly those two values, so a larger number is not a larger boost unless the hack
                has patched <code>ModifyStatByNature</code> as well.
              </p>
            )}
            <table className="nature-table">
              <thead>
                <tr>
                  <th>Nature</th>
                  {view.statLabels.map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                  {editable && <th />}
                </tr>
              </thead>
              <tbody>
                {view.natures.map((nature) => {
                  const values = natureDraft[nature.id] ?? nature.modifiers
                  const changed = values.some((value, index) => value !== nature.modifiers[index])
                  return (
                    <tr key={nature.id}>
                      <th scope="row">{nature.name}</th>
                      {values.map((value, index) => (
                        <td key={index}>
                          <input
                            aria-label={`${nature.name} ${view.statLabels[index]}`}
                            disabled={!editable}
                            className={
                              value > 0
                                ? 'nature-cell nature-cell--up'
                                : value < 0
                                  ? 'nature-cell nature-cell--down'
                                  : 'nature-cell'
                            }
                            max={127}
                            min={-128}
                            onChange={(e) => {
                              const next = [...values]
                              next[index] = Number(e.target.value)
                              setNatureDraft({ ...natureDraft, [nature.id]: next })
                            }}
                            type="number"
                            value={value}
                          />
                        </td>
                      ))}
                      {editable && (
                        <td>
                          <button
                            disabled={busy || !changed}
                            onClick={() =>
                              void stage(nature.name, () =>
                                requireStudioApi().previewNatureEdit({
                                  sessionId,
                                  id: nature.id,
                                  modifiers: [...values]
                                })
                              )
                            }
                            type="button"
                          >
                            Prepare
                          </button>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>
        </>
      )}

      {preview !== null && (
        <div className="card card--transaction">
          <p>
            {preview.label} — {preview.preview.changedByteCount} bytes.
          </p>
          <button disabled={busy} onClick={() => void apply()} type="button">
            Apply
          </button>
        </div>
      )}
    </div>
  )
}

/** The flavour a berry leads with, which is how anyone picks one. */
function dominant(berry: BerrySummary): string {
  const best = FLAVOURS.map((flavour) => ({ flavour, value: berry[flavour.key] })).sort(
    (left, right) => right.value - left.value
  )[0]
  return best && best.value > 0 ? best.flavour.label : '—'
}
