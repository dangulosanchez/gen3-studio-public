import React, { useEffect, useMemo, useState } from 'react'
import type {
  MapImportPlanView,
  MapImportResult,
  MigrationSource,
  MigrationSourceMap,
  ProjectCheckView,
  ProjectEncounterImportPlan,
  ProjectEncounterImportReport,
  ProjectNormalizeView,
  ProjectTrainerImportPlan,
  ProjectTrainerImportReport
} from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'

/**
 * Moving a map out of a binary hack and into the open project.
 *
 * These three operations existed only as harness commands, which meant the way
 * to bring a town across was a terminal and knowing its numeric map ID.
 * Nothing about that was hard; it was just unreachable, and unreachable is the
 * same as absent for a tool somebody uses.
 *
 * **The plan is the point.** An import writes forty-odd files and edits four
 * the project already owns, so the panel refuses to make that a single button.
 * Choosing a map plans it and shows what would land, what is already there, and
 * every note the import produced — then the button applies exactly that. It is
 * the same preview-and-confirm shape a ROM edit uses, for the same reason.
 *
 * **A ROM here is a file, not a document.** Choosing one does not open it as a
 * session, so the thing being edited stays the project throughout and there is
 * never a question of where a change lands.
 */

type Tab = 'import' | 'trainers' | 'encounters' | 'check'

export function ProjectMigrationPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('import')

  if (!sessionId) {
    return (
      <div className="learn">
        <h1 className="panel-heading">Migrate</h1>
        <p className="entity-empty-state">Open a project to migrate maps into it.</p>
      </div>
    )
  }

  return (
    <div className="learn">
      <div className="card-heading-row">
        <h1 className="panel-heading">Migrate</h1>
        <div>
          <button
            className={tab === 'import' ? 'button button--primary' : 'button'}
            onClick={() => setTab('import')}
            type="button"
          >
            Maps
          </button>{' '}
          <button
            className={tab === 'trainers' ? 'button button--primary' : 'button'}
            onClick={() => setTab('trainers')}
            type="button"
          >
            Trainers
          </button>{' '}
          <button
            className={tab === 'encounters' ? 'button button--primary' : 'button'}
            onClick={() => setTab('encounters')}
            type="button"
          >
            Wild Pokémon
          </button>{' '}
          <button
            className={tab === 'check' ? 'button button--primary' : 'button'}
            onClick={() => setTab('check')}
            type="button"
          >
            Check &amp; tidy
          </button>
        </div>
      </div>

      {tab === 'import' ? (
        <ImportTab sessionId={sessionId} />
      ) : tab === 'trainers' ? (
        <TrainerImportTab sessionId={sessionId} />
      ) : tab === 'encounters' ? (
        <EncounterImportTab sessionId={sessionId} />
      ) : (
        <CheckTab sessionId={sessionId} version={version} />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ import */

function ImportTab({ sessionId }: { readonly sessionId: string }): React.JSX.Element {
  const [source, setSource] = useState<MigrationSource | null>(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<MigrationSourceMap | null>(null)
  const [plan, setPlan] = useState<MapImportPlanView | null>(null)
  const [result, setResult] = useState<MapImportResult | null>(null)
  const [overwrite, setOverwrite] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const chooseRom = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const opened = await requireStudioApi().openMigrationSource(sessionId)
      // Null is a cancelled dialog, which is not a failure and must not clear
      // a source the person already had open.
      if (opened) {
        setSource(opened)
        setSelected(null)
        setPlan(null)
        setResult(null)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Opening the ROM failed.')
    } finally {
      setBusy(false)
    }
  }

  const choose = async (map: MigrationSourceMap): Promise<void> => {
    if (!source) return
    setSelected(map)
    setResult(null)
    setPlan(null)
    setOverwrite(false)
    setBusy(true)
    setError(null)
    try {
      setPlan(
        await requireStudioApi().planProjectMapImport(
          sessionId,
          source.romPath,
          map.group,
          map.number
        )
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Planning the import failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!source || !selected) return
    setBusy(true)
    setError(null)
    try {
      const report = await requireStudioApi().commitProjectMapImport(
        sessionId,
        source.romPath,
        selected.group,
        selected.number,
        overwrite
      )
      setResult(report)
      // The ledger changed, so every row's "already imported" answer may have.
      // Re-reading the source is cheaper than explaining a stale list.
      const refreshed = await requireStudioApi().openMigrationSource(sessionId, source.romPath)
      if (refreshed) setSource(refreshed)
      setPlan(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The import failed.')
    } finally {
      setBusy(false)
    }
  }

  const matches = useMemo(() => {
    if (!source) return []
    const needle = query.trim().toLowerCase()
    const rows = needle
      ? source.maps.filter(
          (map) =>
            map.name.toLowerCase().includes(needle) ||
            `${map.group}.${map.number}`.startsWith(needle) ||
            (map.importedAs ?? '').toLowerCase().includes(needle)
        )
      : source.maps
    return rows.slice(0, VISIBLE_ROWS)
  }, [source, query])

  if (!source) {
    return (
      <div className="card card--wide">
        <h2>Choose a ROM</h2>
        <p className="crud-command-note">
          Pick the binary hack to take maps from. It is read as a file — it does not become the open
          document, so the project stays the thing you are editing.
        </p>
        <button
          className="button button--primary"
          disabled={busy}
          onClick={chooseRom}
          type="button"
        >
          {busy ? 'Reading…' : 'Choose ROM…'}
        </button>
        {error ? <p className="error-card error-card--compact">{error}</p> : null}
      </div>
    )
  }

  const importedCount = source.maps.filter((map) => map.importedAs !== null).length

  return (
    <div className="learn__layout">
      <div className="card card--wide">
        <div className="card-heading-row">
          <h2>{source.title || 'ROM'}</h2>
          <button
            className="button button--quiet"
            disabled={busy}
            onClick={chooseRom}
            type="button"
          >
            Change…
          </button>
        </div>
        <dl className="facts">
          <dt>File</dt>
          {/* The basename, with the whole path on hover. A scratch copy's path
              runs to six wrapped lines and pushed the map list off the card —
              and which file it is was never in doubt after choosing it. */}
          <dd title={source.romPath}>{basename(source.romPath)}</dd>
          <dt>Maps</dt>
          <dd>
            {source.maps.length} — {importedCount} already imported
          </dd>
          <dt>SHA-1</dt>
          <dd>{source.romSha1}</dd>
        </dl>
        {source.warnings.map((warning) => (
          <p className="crud-command-note" key={warning}>
            {warning}
          </p>
        ))}

        <input
          className="learn__search"
          onChange={(changed) => setQuery(changed.target.value)}
          placeholder="Find a map by name or 0.9"
          type="search"
          value={query}
        />

        <ul className="learn__species">
          {matches.map((map) => {
            const key = `${map.group}.${map.number}`
            return (
              <li key={key}>
                <button
                  className={
                    selected && selected.group === map.group && selected.number === map.number
                      ? 'button button--primary'
                      : 'button button--quiet'
                  }
                  disabled={busy}
                  onClick={() => void choose(map)}
                  type="button"
                >
                  <span className="shops__entry-name">{map.name || `Map ${key}`}</span>{' '}
                  <span className="shops__entry-meta">
                    {key} · {map.width}×{map.height}
                    {map.importedAs ? ` · imported as ${map.importedAs}` : ''}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
        {source.maps.length > matches.length ? (
          <p className="learn__count">
            Showing {matches.length} of {source.maps.length}. Narrow the search to see the rest.
          </p>
        ) : null}
      </div>

      <div className="card card--wide">
        {error ? <p className="error-card error-card--compact">{error}</p> : null}
        {result ? <ImportReport result={result} /> : null}
        {plan ? (
          <ImportPlan
            busy={busy}
            onApply={() => void apply()}
            onOverwriteChange={setOverwrite}
            overwrite={overwrite}
            plan={plan}
          />
        ) : result ? null : (
          <p className="entity-empty-state">Choose a map to see what importing it would write.</p>
        )}
      </div>
    </div>
  )
}

/** Enough rows to browse, few enough that typing stays responsive. */
const VISIBLE_ROWS = 200

function basename(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at >= 0 ? path.slice(at + 1) : path
}

function ImportPlan({
  plan,
  overwrite,
  busy,
  onOverwriteChange,
  onApply
}: {
  readonly plan: MapImportPlanView
  readonly overwrite: boolean
  readonly busy: boolean
  readonly onOverwriteChange: (value: boolean) => void
  readonly onApply: () => void
}): React.JSX.Element {
  const created = plan.files.filter((file) => file.mode === 'create')
  const rewritten = plan.files.filter((file) => file.mode === 'rewrite')
  const blocked = plan.collisions.length > 0 && !overwrite

  return (
    <>
      <div className="card-heading-row">
        <h2>{plan.directory}</h2>
        <span className="shops__kind">{plan.minted ? 'new name' : 'name from the ledger'}</span>
      </div>

      <dl className="facts">
        <dt>Constant</dt>
        <dd>{plan.id}</dd>
        <dt>New files</dt>
        <dd>{created.length}</dd>
        <dt>Project files edited</dt>
        <dd>{rewritten.length}</dd>
      </dl>

      {plan.notes.length > 0 ? (
        <>
          <h3>Notes</h3>
          {plan.notes.map((note) => (
            <p className="crud-command-note" key={note}>
              {note}
            </p>
          ))}
        </>
      ) : null}

      {plan.collisions.length > 0 ? (
        <div className="error-card error-card--compact">
          <p>
            {plan.collisions.length} file{plan.collisions.length === 1 ? ' is' : 's are'} already
            there. This map has been imported before, and replacing them discards anything edited by
            hand since.
          </p>
          <label className="checkbox-label">
            <input
              checked={overwrite}
              onChange={(changed) => onOverwriteChange(changed.target.checked)}
              type="checkbox"
            />
            Replace them
          </label>
        </div>
      ) : null}

      <h3>Files</h3>
      <ul className="learn__egg-moves">
        {plan.files.map((file) => (
          <li key={file.path}>
            <span className="shops__entry-name">{file.path}</span>{' '}
            <span className="shops__entry-meta">
              {file.bytes} bytes
              {file.mode === 'rewrite' ? ' · rewritten' : file.exists ? ' · already there' : ''}
            </span>
          </li>
        ))}
      </ul>

      <button
        className="button button--primary"
        disabled={busy || blocked}
        onClick={onApply}
        type="button"
      >
        {busy ? 'Importing…' : `Import ${plan.directory}`}
      </button>
      {blocked ? (
        <p className="crud-command-note">Tick “Replace them” to import over the existing files.</p>
      ) : null}
    </>
  )
}

function ImportReport({ result }: { readonly result: MapImportResult }): React.JSX.Element {
  return (
    <>
      <h2>Imported {result.directory}</h2>
      <dl className="facts">
        <dt>Constant</dt>
        <dd>{result.id}</dd>
        <dt>Files written</dt>
        <dd>{result.written.length}</dd>
        {result.overwritten.length > 0 ? (
          <>
            <dt>Replaced</dt>
            <dd>{result.overwritten.length}</dd>
          </>
        ) : null}
      </dl>
      <p className="crud-command-note">
        Build the project to see it in game. Warps to maps that are not imported yet lead nowhere
        until both ends exist — Check &amp; tidy lists them.
      </p>
    </>
  )
}

/* ------------------------------------------------------------------- check */

function CheckTab({
  sessionId,
  version
}: {
  readonly sessionId: string
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<ProjectCheckView | null>(null)
  const [normalize, setNormalize] = useState<ProjectNormalizeView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // No `setBusy(true)` here: setting state synchronously in an effect body
  // cascades a render, and there is nothing to set — "the check has not come
  // back" is `view === null && error === null`, which is already known.
  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .checkProject(sessionId)
      .then((result) => {
        if (!canceled) {
          setView(result)
          setError(null)
        }
      })
      .catch((cause: unknown) => {
        if (!canceled) setError(cause instanceof Error ? cause.message : 'The check failed.')
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const checking = view === null && error === null

  const run = async (apply: boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setNormalize(await requireStudioApi().normalizeProjectMaps(sessionId, apply))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Normalising failed.')
    } finally {
      setBusy(false)
    }
  }

  const errors = view?.findings.filter((finding) => finding.severity === 'error') ?? []
  const warnings = view?.findings.filter((finding) => finding.severity === 'warning') ?? []

  // Stacked rather than in `learn__layout`'s two columns. The findings are the
  // content here, and in the narrow column each one wrapped over six lines —
  // nineteen warnings became a page of scrolling.
  return (
    <>
      <div className="card card--wide">
        <h2>Check</h2>
        {error ? <p className="error-card error-card--compact">{error}</p> : null}
        {view ? (
          <>
            <dl className="facts">
              <dt>Maps checked</dt>
              <dd>{view.mapsChecked}</dd>
              <dt>Script files scanned</dt>
              <dd>{view.scriptsScanned}</dd>
              <dt>Found</dt>
              <dd>
                {errors.length} error{errors.length === 1 ? '' : 's'}, {warnings.length} warning
                {warnings.length === 1 ? '' : 's'}
              </dd>
            </dl>

            {/* Errors first and never folded into the warnings: an error stops a
                build and a warning does not, and one list would hide that. */}
            <FindingList findings={errors} title="Errors" />
            <FindingList findings={warnings} title="Warnings" />

            {view.unusedTilesets.length > 0 ? (
              <p className="learn__count">
                {view.unusedTilesets.length} tilesets no layout names. They cost build time and
                nothing else.
              </p>
            ) : null}
          </>
        ) : (
          <p className="entity-empty-state">{checking ? 'Checking…' : 'Nothing to report.'}</p>
        )}
      </div>

      <div className="card card--wide">
        <h2>Canonical formatting</h2>
        <p className="crud-command-note">
          Rewrites every <code>map.json</code> the way the project writes them, changing no data.
          Worth doing as its own step before bulk edits: otherwise the first edit to an oddly
          formatted map reindents the whole file and buries one changed value in two thousand
          changed lines.
        </p>
        <button className="button" disabled={busy} onClick={() => void run(false)} type="button">
          What would change?
        </button>{' '}
        <button
          className="button button--primary"
          disabled={busy || !normalize || normalize.reformatted.length === 0}
          onClick={() => void run(true)}
          type="button"
        >
          Normalise
        </button>
        {normalize ? (
          <>
            <dl className="facts">
              <dt>Maps scanned</dt>
              <dd>{normalize.scanned}</dd>
              <dt>{normalize.applied ? 'Reformatted' : 'Would change'}</dt>
              <dd>{normalize.reformatted.length}</dd>
            </dl>
            {normalize.unreadable.length > 0 ? (
              <p className="crud-command-note">
                {normalize.unreadable.length} left alone — unparseable, or a rewrite would have
                altered a value.
              </p>
            ) : null}
            <ul className="learn__egg-moves">
              {normalize.reformatted.slice(0, 12).map((path) => (
                <li key={path}>{path}</li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </>
  )
}

function FindingList({
  title,
  findings
}: {
  readonly title: string
  readonly findings: readonly ProjectCheckView['findings'][number][]
}): React.JSX.Element | null {
  if (findings.length === 0) return null

  return (
    <>
      <h3>{title}</h3>
      <ul className="learn__egg-moves">
        {findings.slice(0, 100).map((finding, index) => (
          <li key={`${finding.subject}-${index}`}>
            <span className="shops__entry-name">{finding.subject}</span>{' '}
            <span className="shops__entry-meta">{finding.detail}</span>
            {/* The consequence only when it changes. Six unlinked warps in one
                map produced the same sentence six times, which doubled the
                length of the list and said nothing the first one had not. */}
            {finding.consequence !== findings[index - 1]?.consequence ? (
              <div className="learn__detail">{finding.consequence}</div>
            ) : null}
          </li>
        ))}
      </ul>
      {findings.length > 100 ? (
        <p className="learn__count">…and {findings.length - 100} more.</p>
      ) : null}
    </>
  )
}

/* --------------------------------------------------------------- trainers */

/**
 * Bringing a binary hack's trainers into the project's `.party` files.
 *
 * **The alignment table is the first thing on screen, and that is deliberate.**
 * A Gen 3 ROM and pokeemerald-expansion do not agree about what a number
 * means: measured against this user's hack, 637 of 889 resolvable species sit
 * at a different index, and of 281 resolvable items exactly *one* is at the
 * same index — `ITEM_POTION` is 13 in the ROM and 28 in the project. An
 * importer that copied numbers would build cleanly and be wrong about a third
 * of every party, invisibly. So everything resolves through the name the ROM
 * itself stores, and the panel shows the measurement rather than asking anyone
 * to take that on trust.
 *
 * Ids are typed rather than browsed, for now. Planning is what turns an id into
 * a name, so the list becomes readable after one plan — which is a poorer
 * first step than a browsable table and an honest one, rather than a table
 * built from a second guess at the ROM's numbering.
 */
function TrainerImportTab({ sessionId }: { readonly sessionId: string }): React.JSX.Element {
  const [source, setSource] = useState<MigrationSource | null>(null)
  const [ids, setIds] = useState('265-268')
  const [plan, setPlan] = useState<ProjectTrainerImportPlan | null>(null)
  const [report, setReport] = useState<ProjectTrainerImportReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const chooseRom = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const opened = await requireStudioApi().openMigrationSource(sessionId)
      if (opened) {
        setSource(opened)
        setPlan(null)
        setReport(null)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Opening the ROM failed.')
    } finally {
      setBusy(false)
    }
  }

  const run = async (commit: boolean): Promise<void> => {
    if (!source) return
    const parsed = parseIds(ids)
    if (parsed.length === 0) {
      setError('Give at least one trainer id — a number, a list, or a range like 265-268.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (commit) {
        setReport(
          await requireStudioApi().commitProjectTrainerImport({
            sessionId,
            romPath: source.romPath,
            romTrainerIds: parsed
          })
        )
        setPlan(null)
      } else {
        setReport(null)
        setPlan(
          await requireStudioApi().planProjectTrainerImport({
            sessionId,
            romPath: source.romPath,
            romTrainerIds: parsed
          })
        )
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The trainer import failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card card--wide">
      <RomChooser busy={busy} onChoose={() => void chooseRom()} source={source} />
      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {source !== null && (
        <>
          <label className="field-label">
            Which trainers <em>ROM table rows — 265-268 is the first four gyms in vanilla</em>
          </label>
          <input
            aria-label="ROM trainer ids"
            className="heal__constant"
            onChange={(changeEvent) => setIds(changeEvent.target.value)}
            placeholder="265-268, or 265,266,300"
            type="text"
            value={ids}
          />
          <div className="shops__actions">
            <button
              className="button"
              disabled={busy}
              onClick={() => void run(false)}
              type="button"
            >
              Plan the import
            </button>
          </div>
        </>
      )}

      {plan !== null && plan.status === 'unavailable' && (
        <div className="error-card error-card--compact">{plan.reason}</div>
      )}

      {plan !== null && plan.status === 'ready' && (
        <>
          <h2>What this would write</h2>
          <p className="crud-command-note">
            Into <code>{plan.path}</code>. {plan.replaced.length} replaced, {plan.created.length}{' '}
            created.
          </p>
          <ol className="learn__egg-moves">
            {plan.trainers.map((trainer) => (
              <li key={trainer.romTrainerId}>
                <div>
                  <strong>{trainer.name}</strong>{' '}
                  <span className="learn__count">
                    {trainer.partySize} Pokémon · {trainer.replaces ? 'replaces' : 'new'}
                  </span>
                </div>
                <div className="crud-command-note">
                  <code>{trainer.id}</code> — ROM row {trainer.romTrainerId}
                  {trainer.importable ? '' : ' — cannot be imported'}
                </div>
                {trainer.problems.map((problem) => (
                  <div className="crud-command-note" key={problem}>
                    {problem}
                  </div>
                ))}
              </li>
            ))}
          </ol>

          <h2>How much of this ROM&rsquo;s numbering can be trusted</h2>
          <p className="crud-command-note">
            Every value is resolved through the name the ROM stores, never its number. This is what
            that saved: a row with entries at a different index is a row an index-copying importer
            would get wrong.
          </p>
          <ol className="learn__egg-moves">
            {plan.alignment.map((entry) => (
              <li key={entry.label}>
                <div>
                  <strong>{entry.label}</strong>{' '}
                  <span className="learn__count">
                    {entry.resolved} of {entry.total} resolved by name
                  </span>
                </div>
                <div className="crud-command-note">
                  {entry.sameIndex} at the same number, <strong>{entry.differentIndex}</strong> at a
                  different one
                  {entry.indexUsable ? ' — the index agrees, so it is used as a fallback' : ''}
                </div>
              </li>
            ))}
          </ol>

          <p className="crud-command-note">
            Picture, class, encounter music and AI flags have no name anywhere in a ROM, so they are
            learned by pairing the two 855-row tables: {plan.calibration.agreeingRows} of{' '}
            {plan.calibration.pairedRows} rows still agree and teach{' '}
            {plan.calibration.fields.map((field) => `${field.learned} ${field.label}`).join(', ')}.
          </p>

          {plan.problems.map((problem) => (
            <div
              className="error-card error-card--compact"
              key={`${problem.scope}${problem.detail}`}
            >
              {problem.scope}: {problem.detail}
            </div>
          ))}
          {plan.notes.map((note) => (
            <p className="crud-command-note" key={note}>
              {note}
            </p>
          ))}

          <div className="shops__actions">
            <button
              className="button button--primary"
              disabled={busy || plan.trainers.every((trainer) => !trainer.importable)}
              onClick={() => void run(true)}
              type="button"
            >
              Import {plan.trainers.filter((trainer) => trainer.importable).length}
            </button>
          </div>
        </>
      )}

      {report !== null && (
        <div className="card card--transaction">
          <header className="card-heading-row">
            <h2>Imported</h2>
            <code>{report.path}</code>
          </header>
          <p className="crud-command-note">
            {report.written.length} written
            {report.skipped.length > 0 ? `, ${report.skipped.length} skipped` : ''}
            {report.unchanged ? ' — every one already said exactly this' : ''}.
          </p>
          {report.notes.map((note) => (
            <p className="crud-command-note" key={note}>
              {note}
            </p>
          ))}
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------- encounters */

/**
 * Bringing a binary hack's wild Pokémon across.
 *
 * No ids to choose: the migration ledger beside the ROM already records which
 * project map every imported ROM map became, so the import is "every map the
 * ledger names" and the plan says what it found.
 *
 * **The ledger is why the ROM has to be the right copy.** It lives at
 * `<rom>.migration.json` and is refused on a SHA-1 mismatch, so a second copy
 * of the same hack reports no maps and looks like the feature is broken. The
 * refusal names the path it looked for.
 */
function EncounterImportTab({ sessionId }: { readonly sessionId: string }): React.JSX.Element {
  const [source, setSource] = useState<MigrationSource | null>(null)
  const [plan, setPlan] = useState<ProjectEncounterImportPlan | null>(null)
  const [report, setReport] = useState<ProjectEncounterImportReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const chooseRom = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const opened = await requireStudioApi().openMigrationSource(sessionId)
      if (opened) {
        setSource(opened)
        setPlan(null)
        setReport(null)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Opening the ROM failed.')
    } finally {
      setBusy(false)
    }
  }

  const run = async (commit: boolean): Promise<void> => {
    if (!source) return
    setBusy(true)
    setError(null)
    try {
      if (commit) {
        setReport(
          await requireStudioApi().commitProjectEncounterImport({
            sessionId,
            romPath: source.romPath
          })
        )
        setPlan(null)
      } else {
        setReport(null)
        setPlan(
          await requireStudioApi().planProjectEncounterImport({
            sessionId,
            romPath: source.romPath
          })
        )
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The encounter import failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card card--wide">
      <RomChooser busy={busy} onChoose={() => void chooseRom()} source={source} />
      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {source !== null && (
        <div className="shops__actions">
          <button className="button" disabled={busy} onClick={() => void run(false)} type="button">
            Plan the import
          </button>
        </div>
      )}

      {plan !== null && plan.status === 'unavailable' && (
        <div className="error-card error-card--compact">{plan.reason}</div>
      )}

      {plan !== null && plan.status === 'ready' && (
        <>
          <h2>What this would write</h2>
          <p className="crud-command-note">
            {plan.targets.length} maps — {plan.targets.filter((t) => !t.replaces).length} with no
            table yet, {plan.targets.filter((t) => t.replaces).length} replacing one.
          </p>

          {!plan.numberingAligned && (
            // Not a warning. It is the difference between a copy and a
            // translation, and the reason the result is right.
            <p className="crud-command-note">
              This ROM does not number species the way the project does, so every slot is resolved
              through the name the ROM stores rather than its number. Nothing that failed to resolve
              was guessed.
            </p>
          )}

          <ol className="learn__egg-moves">
            {plan.targets.slice(0, 60).map((target) => (
              <li key={`${target.group}.${target.number}`}>
                <div>
                  <strong>{target.directory}</strong>{' '}
                  <span className="learn__count">
                    {target.areas
                      .map((area) => `${area.type.replace(/_mons$/, '')} ${area.slots}`)
                      .join(' · ')}
                  </span>
                </div>
                <div className="crud-command-note">
                  <code>{target.mapId}</code> — ROM {target.group}.{target.number}
                  {target.replaces ? ' — replaces the table it has' : ''}
                  {target.untouched.length > 0
                    ? ` — leaves ${target.untouched.join(', ')} alone`
                    : ''}
                </div>
              </li>
            ))}
          </ol>

          {plan.unresolvedSpecies.length > 0 && (
            <div className="error-card error-card--compact">
              {plan.unresolvedSpecies.length} species numbers in this ROM matched no constant this
              project declares: {plan.unresolvedSpecies.slice(0, 12).join(', ')}
              {plan.unresolvedSpecies.length > 12 ? ', …' : ''}. Their tables were refused rather
              than filled in.
            </div>
          )}
          {plan.refusals.map((refusal) => (
            <p className="crud-command-note" key={refusal}>
              {refusal}
            </p>
          ))}
          {plan.notes.map((note) => (
            <p className="crud-command-note" key={note}>
              {note}
            </p>
          ))}

          <div className="shops__actions">
            <button
              className="button button--primary"
              disabled={busy || plan.targets.length === 0}
              onClick={() => void run(true)}
              type="button"
            >
              Import {plan.targets.length} tables
            </button>
          </div>
        </>
      )}

      {report !== null && (
        <div className="card card--transaction">
          <header className="card-heading-row">
            <h2>Imported</h2>
          </header>
          <p className="crud-command-note">
            {report.added} added, {report.replaced} replaced.
          </p>
        </div>
      )}
    </section>
  )
}

/** The ROM picker both import tabs use — a file, never a second open document. */
function RomChooser({
  busy,
  onChoose,
  source
}: {
  readonly busy: boolean
  readonly onChoose: () => void
  readonly source: MigrationSource | null
}): React.JSX.Element {
  return (
    <>
      <div className="shops__actions">
        <button className="button" disabled={busy} onClick={onChoose} type="button">
          {source === null ? 'Choose a ROM' : 'Choose a different ROM'}
        </button>
      </div>
      {source !== null && (
        <p className="crud-command-note" title={source.romPath}>
          {source.title} — <code>{basename(source.romPath)}</code>, {source.maps.length} maps in it.
          What can be brought across depends on the ledger beside this file, not on this count:{' '}
          <code>{basename(source.romPath)}.migration.json</code> records which project map each ROM
          map became, and a different copy of the same hack has a different checksum and no ledger
          of its own.
        </p>
      )}
    </>
  )
}

/** `265-268, 300` → `[265, 266, 267, 268, 300]`. */
function parseIds(text: string): number[] {
  const out: number[] = []
  for (const part of text.split(',')) {
    const range = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(part)
    if (range) {
      const from = Number.parseInt(range[1], 10)
      const to = Number.parseInt(range[2], 10)
      // A backwards range is a typo, not a request for nothing: read it the
      // way it was plainly meant.
      for (let at = Math.min(from, to); at <= Math.max(from, to); at += 1) out.push(at)
      continue
    }
    const one = Number.parseInt(part.trim(), 10)
    if (Number.isInteger(one)) out.push(one)
  }
  return [...new Set(out)]
}
