import type { ChangeSetPreview, LearnTablesView } from '@gen3/contracts'
import React, { useCallback, useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * What a trainer is called, and what beating one pays.
 *
 * On a ROM these are two tables that belong to the same idea and are stored
 * nowhere near each other. The names are a fixed-width array indexed by class
 * id; the money is a sparse list of `{class, multiplier}` that
 * `GetTrainerMoneyToGive` *scans*, paying 4 × level × multiplier and falling
 * through to a sentinel rate for any class it does not find.
 *
 * On a project they are one row of `gTrainerClasses` in `battle_main.c`, whose
 * money column is usually simply absent — the game reads `money ?: 5`, so the
 * rate is knowable and writing one is a change to that row and nothing else.
 *
 * **That difference is why the panel asks rather than infers.** The same null
 * money means "adding a row would change what every unlisted class pays" on a
 * ROM and "this row says nothing, so the game pays 5" on a project, and only
 * the backend can tell them apart. `canSetMoney` carries the answer, `key`
 * carries whichever identity the open document uses, and nothing here reads
 * the class id to decide what a document is.
 */
export function TrainerClassesPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<LearnTablesView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [money, setMoney] = useState<Record<string, number>>({})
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
        setNames({})
        setMoney({})
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading trainer classes failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const stage = useCallback(
    async (key: string, label: string): Promise<void> => {
      if (!sessionId) return
      setBusy(true)
      setError(null)
      try {
        const result = await requireStudioApi().previewTrainerClassEdit({
          sessionId,
          key,
          name: names[key],
          money: money[key]
        })
        setStaged({ label, preview: result, version })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [money, names, sessionId, version]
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
        <p>Open a ROM or a project to edit its trainer classes.</p>
      </div>
    )
  }

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Trainer Classes</h2>
        <p className="crud-command-note">
          The name shown before a trainer’s own, and the multiplier that decides the prize. Beating
          one pays <code>4 × level × multiplier</code>, taken from the highest-level Pokémon in the
          party.
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {view === null ? (
        <p className="crud-command-note">Reading…</p>
      ) : (
        <ol className="learn__classes">
          {view.classes.map((entry) => {
            const name = names[entry.key] ?? entry.name
            const declared = money[entry.key] ?? entry.money
            // A row that declares nothing still pays something. Showing the
            // default in the field means the number on screen is the number
            // the game uses, and typing over it writes the column.
            const rate = declared ?? entry.effectiveMoney
            const changed = name !== entry.name || declared !== entry.money
            return (
              <li key={entry.key}>
                <code className="learn__class-id" title={entry.constant ?? undefined}>
                  {entry.constant === null
                    ? (entry.id ?? 0).toString(16).padStart(2, '0').toUpperCase()
                    : entry.constant.replace(/^TRAINER_CLASS_/u, '')}
                </code>
                <input
                  aria-label={`Class ${entry.key} name`}
                  {...(entry.nameCapacityIsCharacters
                    ? { maxLength: entry.nameCapacity - 1 }
                    : undefined)}
                  onChange={(e) => setNames({ ...names, [entry.key]: e.target.value })}
                  type="text"
                  value={name}
                />
                {!entry.canSetMoney ? (
                  <span
                    className="learn__no-rate"
                    title={
                      entry.money === null
                        ? 'GetTrainerMoneyToGive falls through to the sentinel rate for this class'
                        : 'This row’s money column is an expression the build decides'
                    }
                  >
                    {entry.money === null ? 'not listed' : 'computed'}
                  </span>
                ) : (
                  <input
                    aria-label={`Class ${entry.key} prize multiplier`}
                    className="learn__rate"
                    max={255}
                    min={0}
                    onChange={(e) => setMoney({ ...money, [entry.key]: Number(e.target.value) })}
                    type="number"
                    value={rate ?? 0}
                  />
                )}
                {/* Always emitted, so the Prepare buttons stay in one column
                    whether or not a row has anything to say here. */}
                <span className="learn__no-rate" title="The row stops before its money column">
                  {entry.canSetMoney && entry.money === null ? 'default' : ''}
                </span>
                <button
                  disabled={busy || !changed}
                  onClick={() => void stage(entry.key, name || `Class ${entry.key}`)}
                  type="button"
                >
                  Prepare
                </button>
              </li>
            )
          })}
        </ol>
      )}

      {preview !== null && (
        <div className="card card--transaction">
          {/* A ROM patch is measured in bytes; a project's row edit is often the
              same length as what it replaced, so "0 bytes" would be the whole
              report. Where the plan names the file it changed, say that. */}
          {(preview.preview.files ?? []).length > 0 ? (
            (preview.preview.files ?? []).map((file) => (
              <p key={file.path}>
                <code>{file.path}</code> — {file.summary}
              </p>
            ))
          ) : (
            <p>
              {preview.label} — {preview.preview.changedByteCount} bytes.
            </p>
          )}
          {preview.preview.blockedReason !== null && (
            <p className="crud-command-note">{preview.preview.blockedReason}</p>
          )}
          <button
            disabled={busy || !preview.preview.canApply}
            onClick={() => void apply()}
            type="button"
          >
            Apply
          </button>
        </div>
      )}
    </div>
  )
}
