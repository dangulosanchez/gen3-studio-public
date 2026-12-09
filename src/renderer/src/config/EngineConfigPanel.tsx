import React, { useCallback, useEffect, useState } from 'react'
import type { ChangeSetPreview, EngineConfigRow, EngineConfigView } from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'
import './engine-config.css'

/**
 * The expansion's own settings, editable rather than only read.
 *
 * `include/config/*.h` has no ROM counterpart — a hex ROM has already had
 * every one of these toggles compiled away — so this is the one panel in
 * this workstream that is not a data source for an existing workspace. Its
 * edit flow follows the catalog editors' grammar instead of inventing its
 * own: rows edit in place, a footer counts what changed, and one **Review
 * Changes** → **Apply** pair commits everything at once, the same
 * `.entity-editor-footer` / `.changeset-preview` shapes `CrudEditorWorkspace`
 * draws. The one gap the shared contract leaves is that
 * `engineConfigEditRequestSchema` stages exactly one `#define` per call —
 * unlike a catalog entity's single combined update — so Review Changes
 * previews each changed toggle in turn and Apply re-previews and applies
 * them one at a time, in the same order. Re-previewing right before each
 * apply (rather than replaying the Review step's stale previews) is what
 * keeps two edits inside the same header safe: `planEngineConfigEdit` reads
 * the header fresh off disk and refuses a preview whose `before` no longer
 * matches, so applying a batch's second edit only works if it is planned
 * after the first one has already landed.
 *
 * A row's control depends on what `@gen3/expansion`'s reader classified the
 * value as. `generation` and `boolean` are closed sets, so they get a
 * `<select>`; `number` gets a text box (a plain box, not `type="number"`,
 * because a handful of these are hex literals like `0x1D4127`); `expression`
 * gets read-only source and a title explaining why — a name like
 * `FLAG_NO_WHITEOUT` or a sum like `GEN_COUNT + 1` is not a value a form can
 * safely turn into a box, the same call the species editor makes for a
 * computed field.
 */

const GENERATIONS = [
  'GEN_1',
  'GEN_2',
  'GEN_3',
  'GEN_4',
  'GEN_5',
  'GEN_6',
  'GEN_7',
  'GEN_8',
  'GEN_9',
  'GEN_LATEST'
] as const

interface PendingEdit {
  readonly header: string
  readonly name: string
  readonly value: string
}

function editKey(header: string, name: string): string {
  return `${header}::${name}`
}

export function EngineConfigPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<EngineConfigView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [edits, setEdits] = useState<ReadonlyMap<string, PendingEdit>>(new Map())
  const [preview, setPreview] = useState<readonly ChangeSetPreview[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readEngineConfig(sessionId)
      .then((result) => {
        if (canceled) return
        setView(result)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the config headers failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  // A row's control writes here directly — there is no per-row Prepare step
  // any more. Reset clears the whole draft; a value typed back to its
  // baseline drops itself out rather than lingering as a no-op change.
  const updateEdit = useCallback(
    (header: string, name: string, value: string): void => {
      setPreview(null)
      setProblem(null)
      setEdits((current) => {
        const baseline = view?.headers
          .find((entry) => entry.header === header)
          ?.rows.find((row) => row.name === name)
        const next = new Map(current)
        const key = editKey(header, name)
        if (baseline && value === baseline.value) next.delete(key)
        else next.set(key, { header, name, value })
        return next
      })
    },
    [view]
  )

  const resetAll = useCallback((): void => {
    setEdits(new Map())
    setPreview(null)
    setProblem(null)
  }, [])

  const reviewChanges = useCallback(async (): Promise<void> => {
    if (!sessionId || edits.size === 0) return
    setBusy(true)
    setProblem(null)
    try {
      const previews: ChangeSetPreview[] = []
      for (const edit of edits.values()) {
        previews.push(
          await requireStudioApi().previewEngineConfigEdit({
            sessionId,
            header: edit.header,
            name: edit.name,
            value: edit.value
          })
        )
      }
      setPreview(previews)
    } catch (cause: unknown) {
      setPreview(null)
      setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }, [edits, sessionId])

  const apply = useCallback(async (): Promise<void> => {
    if (!sessionId || preview === null) return
    setBusy(true)
    setProblem(null)
    try {
      // Re-preview immediately ahead of each apply rather than replaying the
      // ids Review Changes staged — see the module comment for why two edits
      // sharing a header need this order to both land.
      for (const edit of edits.values()) {
        const fresh = await requireStudioApi().previewEngineConfigEdit({
          sessionId,
          header: edit.header,
          name: edit.name,
          value: edit.value
        })
        if (!fresh.canApply) {
          throw new Error(fresh.blockedReason ?? `${edit.name} could not be applied.`)
        }
        await requireStudioApi().applyChangeSet(sessionId, fresh.id)
      }
      setEdits(new Map())
      setPreview(null)
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [edits, preview, sessionId])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a pokeemerald-expansion project to see its engine config toggles.</p>
      </div>
    )
  }

  const needle = query.trim().toLowerCase()
  const totalRows = view === null ? 0 : view.headers.reduce((sum, h) => sum + h.rows.length, 0)
  const previewFileCount =
    preview === null ? 0 : preview.reduce((sum, entry) => sum + (entry.files?.length ?? 0), 0)
  const previewBlocked = preview !== null && preview.some((entry) => !entry.canApply)

  return (
    <div className="engine-config">
      <div className="crud-breadcrumb">Setup / Engine Config</div>

      <header className="crud-header">
        <div>
          <h1>Engine Config</h1>
          <p>
            {view === null
              ? 'Reading include/config…'
              : `${totalRows.toLocaleString()} toggles across ${view.headers.length} headers. Each is a #define in include/config; an edit rewrites its line and keeps the comment beside it.`}
          </p>
        </div>
      </header>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {view !== null && (
        <>
          <input
            aria-label="Search config toggles"
            className="engine-config__search"
            onChange={(changeEvent) => setQuery(changeEvent.target.value)}
            placeholder="B_CRIT_CHANCE, running indoors, critical hit…"
            type="search"
            value={query}
          />

          <div className="engine-config__cards">
            {view.headers.map((entry) => (
              <HeaderCard
                busy={busy}
                edits={edits}
                header={entry.header}
                key={entry.header}
                onChange={updateEdit}
                query={needle}
                rows={entry.rows}
                title={entry.title}
              />
            ))}
          </div>
        </>
      )}

      {preview !== null && (
        <section aria-label="Changes to apply" className="changeset-preview">
          <div className="changeset-preview__heading">
            <div>
              <span>Changes to apply</span>
              <strong>
                {preview.length} {preview.length === 1 ? 'toggle' : 'toggles'} changed
              </strong>
            </div>
            <span>
              {previewFileCount} {previewFileCount === 1 ? 'file' : 'files'}
            </span>
          </div>
          <div className="changeset-preview__patches">
            {preview.flatMap((entry) =>
              (entry.files ?? []).map((file) => (
                <div className="changeset-preview__file" key={`${entry.id}:${file.path}`}>
                  <code title={file.path}>{file.path}</code>
                  <span>{file.summary}</span>
                  <code>
                    {file.byteDelta === 0
                      ? 'same size'
                      : `${file.byteDelta > 0 ? '+' : ''}${file.byteDelta} bytes`}
                  </code>
                </div>
              ))
            )}
          </div>
          {previewBlocked && (
            <p>
              {preview
                .filter((entry) => !entry.canApply)
                .map((entry) => entry.blockedReason ?? 'That toggle could not be applied.')
                .join(' ')}
            </p>
          )}
        </section>
      )}

      <footer className="entity-editor-footer engine-config__footer">
        <span>
          {problem ??
            (edits.size > 0
              ? `${edits.size} unsaved ${edits.size === 1 ? 'change' : 'changes'}`
              : 'No changes')}
        </span>
        <div>
          <button
            className="button button--quiet"
            disabled={busy || edits.size === 0}
            onClick={resetAll}
            type="button"
          >
            Reset
          </button>
          {preview !== null ? (
            <button
              className="button button--primary"
              disabled={busy || previewBlocked}
              onClick={() => void apply()}
              type="button"
            >
              {busy ? 'Applying…' : 'Apply'}
            </button>
          ) : (
            <button
              className="button button--primary"
              disabled={busy || edits.size === 0}
              onClick={() => void reviewChanges()}
              type="button"
            >
              {busy ? 'Preparing…' : 'Review Changes'}
            </button>
          )}
        </div>
      </footer>
    </div>
  )
}

function matches(row: EngineConfigRow, needle: string): boolean {
  if (needle === '') return true
  return row.name.toLowerCase().includes(needle) || row.comment.toLowerCase().includes(needle)
}

/**
 * One header's card. `species_enabled.h` starts collapsed — its 572
 * `P_FAMILY_*` toggles would otherwise dwarf every other header on first
 * paint — every other header starts open. `open` is tracked in state and
 * synced from the `<details>` element's own toggle event rather than passed
 * straight through as the `open` attribute, so a person's own click is not
 * fought back closed the next time this card re-renders for an unrelated
 * reason (typing in the search box, another header's preview landing).
 */
function HeaderCard({
  busy,
  edits,
  header,
  onChange,
  query,
  rows,
  title
}: {
  readonly busy: boolean
  readonly edits: ReadonlyMap<string, PendingEdit>
  readonly header: string
  readonly onChange: (header: string, name: string, value: string) => void
  readonly query: string
  readonly rows: readonly EngineConfigRow[]
  readonly title: string
}): React.JSX.Element | null {
  const [open, setOpen] = useState(header !== 'species_enabled.h')
  const visibleRows = rows.filter((row) => matches(row, query))
  if (visibleRows.length === 0) return null

  const changedCount = rows.reduce(
    (sum, row) => sum + (edits.has(editKey(header, row.name)) ? 1 : 0),
    0
  )

  return (
    <details
      className="engine-config__card card"
      onToggle={(toggleEvent) => setOpen(toggleEvent.currentTarget.open)}
      open={open}
    >
      <summary>
        <span className="engine-config__card-title">{title}</span>
        <span className="crud-command-note">
          {header} — {rows.length.toLocaleString()} {rows.length === 1 ? 'toggle' : 'toggles'}
          {changedCount > 0 && ` · ${changedCount} changed`}
        </span>
      </summary>
      <ul className="engine-config__rows">
        {visibleRows.map((row) => (
          <ConfigRow
            busy={busy}
            header={header}
            key={row.name}
            onChange={onChange}
            pendingValue={edits.get(editKey(header, row.name))?.value}
            row={row}
          />
        ))}
      </ul>
    </details>
  )
}

/**
 * One `#define`. Its control depends on `row.valueKind` — see the module
 * comment for why `expression` gets source text and a refusal instead.
 *
 * The control is fully controlled from the panel's own `edits` map rather
 * than holding a local draft: a row with a pending edit shows the drafted
 * value and a changed marker, and typing back to the baseline clears both,
 * the same round trip a catalog field makes.
 */
function ConfigRow({
  busy,
  header,
  onChange,
  pendingValue,
  row
}: {
  readonly busy: boolean
  readonly header: string
  readonly onChange: (header: string, name: string, value: string) => void
  readonly pendingValue: string | undefined
  readonly row: EngineConfigRow
}): React.JSX.Element {
  const value = pendingValue ?? row.value
  const dirty = pendingValue !== undefined

  if (row.valueKind === 'expression') {
    return (
      <li className="engine-config__row engine-config__row--readonly">
        <div className="engine-config__row-name">
          <code>{row.name}</code>
        </div>
        <div
          className="engine-config__row-control engine-config__row-control--source"
          title={`${row.name} is written as ${row.value} in ${header}, and that is an expression the build evaluates, not a value this form can safely replace. Edit ${header} directly to change it.`}
        >
          <code>{row.value}</code>
        </div>
        {row.comment !== '' && <p className="engine-config__row-comment">{row.comment}</p>}
      </li>
    )
  }

  return (
    <li className={dirty ? 'engine-config__row engine-config__row--dirty' : 'engine-config__row'}>
      <div className="engine-config__row-name">
        <code>{row.name}</code>
        {dirty && (
          <span
            aria-hidden="true"
            className="engine-config__row-changed"
            title="Changed, not yet applied"
          >
            ●
          </span>
        )}
      </div>
      <div className="engine-config__row-control">
        {row.valueKind === 'generation' ? (
          <select
            aria-label={row.name}
            disabled={busy}
            onChange={(changeEvent) => onChange(header, row.name, changeEvent.target.value)}
            value={value}
          >
            {GENERATIONS.map((generation) => (
              <option key={generation} value={generation}>
                {generation}
              </option>
            ))}
          </select>
        ) : row.valueKind === 'boolean' ? (
          <select
            aria-label={row.name}
            disabled={busy}
            onChange={(changeEvent) => onChange(header, row.name, changeEvent.target.value)}
            value={value}
          >
            <option value="TRUE">TRUE</option>
            <option value="FALSE">FALSE</option>
          </select>
        ) : (
          <input
            aria-label={row.name}
            disabled={busy}
            onChange={(changeEvent) => onChange(header, row.name, changeEvent.target.value)}
            type="text"
            value={value}
          />
        )}
      </div>
      {row.comment !== '' && <p className="engine-config__row-comment">{row.comment}</p>}
    </li>
  )
}
