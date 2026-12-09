import type { ChangeSetPreview, LearnTablesView } from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * The two ways a Pokémon learns a move that Species never covered.
 *
 * Species already answers "can Swampert learn TM26" — the compatibility
 * bitfield. It never answered "what *is* TM26", which is a different table
 * entirely, and it never had egg moves at all.
 *
 * Both are here because they are the same question from two directions, and
 * because the second has a shape worth seeing: **egg moves are one flat stream,
 * not a table.** A species header, then its moves, then the next header. No
 * species has a fixed slot, so adding a move to one shifts all 164 after it —
 * which is why the count is fixed here and the panel says so rather than
 * offering an Add button that would quietly move somebody else's moves.
 */
export function MachinesPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<LearnTablesView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [machineDraft, setMachineDraft] = useState<Record<number, number>>({})
  const [eggDraft, setEggDraft] = useState<Record<string, number>>({})
  const [selected, setSelected] = useState<number | null>(null)
  const [query, setQuery] = useState('')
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
      .readLearnTables(sessionId)
      .then((result) => {
        if (canceled) return
        setView(result)
        setMachineDraft({})
        setEggDraft({})
        setError(null)
        setSelected((current) => current ?? result.eggMoves[0]?.species ?? null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the tables failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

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

  const set = useMemo(
    () => view?.eggMoves.find((entry) => entry.species === selected) ?? null,
    [selected, view]
  )
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!view) return []
    if (needle.length === 0) return view.eggMoves
    return view.eggMoves.filter((entry) => entry.speciesName.toLowerCase().includes(needle))
  }, [query, view])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a ROM to see its machines and egg moves.</p>
      </div>
    )
  }

  const movePicker = (
    value: number,
    onChange: (id: number) => void,
    label: string
  ): React.JSX.Element =>
    view !== null && view.moveCatalog.length > 0 ? (
      <select aria-label={label} onChange={(e) => onChange(Number(e.target.value))} value={value}>
        {!view.moveCatalog.some((entry) => entry.id === value) && (
          <option value={value}>#{value}</option>
        )}
        {view.moveCatalog.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.name}
          </option>
        ))}
      </select>
    ) : (
      <input
        aria-label={label}
        max={0xffff}
        min={0}
        onChange={(e) => onChange(Number(e.target.value))}
        type="number"
        value={value}
      />
    )

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Machines &amp; Egg Moves</h2>
        <p className="crud-command-note">
          Which move each TM and HM teaches, and the fourth way a Pokémon learns one. Species
          already covers whether a Pokémon <em>can</em> learn a machine; this is what the machine
          is.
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
            <h2>Machines</h2>
            <ol className="learn__machines">
              {view.machines.map((machine) => {
                const value = machineDraft[machine.index] ?? machine.moveId
                return (
                  <li key={machine.index}>
                    <span
                      className={
                        machine.label.startsWith('HM')
                          ? 'learn__machine-label learn__machine-label--hm'
                          : 'learn__machine-label'
                      }
                    >
                      {machine.label}
                    </span>
                    {movePicker(
                      value,
                      (id) => setMachineDraft({ ...machineDraft, [machine.index]: id }),
                      machine.label
                    )}
                    <button
                      disabled={busy || value === machine.moveId}
                      onClick={() =>
                        void stage(machine.label, () =>
                          requireStudioApi().previewMachineMoveEdit({
                            sessionId,
                            index: machine.index,
                            moveId: value
                          })
                        )
                      }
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
            <h2>Egg moves</h2>
            <p className="crud-command-note">
              {view.eggMoves.length} species have them. The table is one shared stream, so a species
              keeps the number of moves it has — changing that shifts every species after it, which
              is a resize rather than an edit.
            </p>

            <div className="learn__layout">
              <div>
                <input
                  aria-label="Search species"
                  className="learn__search"
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Species"
                  type="search"
                  value={query}
                />
                <ol className="learn__species">
                  {visible.map((entry) => (
                    <li key={entry.species}>
                      <button
                        className={
                          entry.species === selected
                            ? 'learn__species-row learn__species-row--active'
                            : 'learn__species-row'
                        }
                        onClick={() => setSelected(entry.species)}
                        type="button"
                      >
                        {entry.speciesIcon ? (
                          <img alt="" className="learn__icon" src={entry.speciesIcon} />
                        ) : (
                          <span className="learn__icon" />
                        )}
                        <span>{entry.speciesName}</span>
                        <span className="learn__count">{entry.moves.length}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="learn__detail">
                {set === null ? (
                  <p className="crud-command-note">Choose a species.</p>
                ) : (
                  <>
                    <header className="card-heading-row">
                      <h2>{set.speciesName}</h2>
                      <code>#{set.species}</code>
                    </header>
                    <ol className="learn__egg-moves">
                      {set.moves.map((move, index) => {
                        const key = `${set.species}:${index}`
                        const value = eggDraft[key] ?? move
                        return (
                          <li key={key}>
                            {movePicker(
                              value,
                              (id) => setEggDraft({ ...eggDraft, [key]: id }),
                              `Egg move ${index + 1}`
                            )}
                          </li>
                        )
                      })}
                    </ol>
                    <button
                      disabled={
                        busy ||
                        set.moves.every(
                          (move, index) => (eggDraft[`${set.species}:${index}`] ?? move) === move
                        )
                      }
                      onClick={() =>
                        void stage(`${set.speciesName} egg moves`, () =>
                          requireStudioApi().previewEggMoveEdit({
                            sessionId,
                            species: set.species,
                            moves: set.moves.map(
                              (move, index) => eggDraft[`${set.species}:${index}`] ?? move
                            )
                          })
                        )
                      }
                      type="button"
                    >
                      Prepare change
                    </button>
                  </>
                )}
              </div>
            </div>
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
