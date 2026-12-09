import { mergeBuildHistory } from './build-history'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  BuildDraftReport,
  BuildRecord,
  BuildRequest,
  BuildUpdate,
  ProjectBuildCommand,
  ProjectBuildWorkspace
} from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'
import './project-build.css'

type Props = {
  sessionId: string
  root: string
  draft: BuildDraftReport
  onApplied: (revision: string, planIds: string[]) => void
  onApplying: (applying: boolean) => void
}
const message = (error: unknown): string =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
    : String(error)
const sourceLabel = (record: BuildRecord): string =>
  ({
    pending: 'Source check pending',
    'no-change-observed': 'No source change observed',
    superseded: 'Source changed — this ROM is superseded',
    indeterminate: 'Source could not be verified'
  })[record.source.kind]

export function ProjectBuildControls({
  sessionId,
  root,
  draft,
  onApplied,
  onApplying
}: Props): React.JSX.Element {
  const [shown, setShown] = useState(false)
  const [workspace, setWorkspace] = useState<ProjectBuildWorkspace | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [updates, setUpdates] = useState<Record<string, BuildUpdate>>({})
  const [intent, setIntent] = useState<BuildRequest['intent'] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copyPath, setCopyPath] = useState<string | null>(null)
  const pendingReports = useRef<Promise<unknown>>(Promise.resolve())
  const latestDraft = useRef(draft)
  useLayoutEffect(() => {
    latestDraft.current = draft
  }, [draft])
  const applied = useRef(new Set<string>())
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const report = useCallback((): Promise<ProjectBuildWorkspace> => {
    const value = latestDraft.current
    const next = pendingReports.current
      .catch(() => {})
      .then(() => requireStudioApi().projectBuild({ kind: 'report', sessionId, draft: value }))
    pendingReports.current = next
    return next
  }, [sessionId])
  useEffect(() => {
    void report()
      .then((view) => {
        if (live.current)
          setWorkspace((current) => (current ? { ...current, inventory: view.inventory } : view))
      })
      .catch((cause) => {
        if (live.current) setError(message(cause))
      })
  }, [draft, report])
  useEffect(
    () =>
      requireStudioApi().onProjectBuildUpdate((update) => {
        if (update.record.projectRoot !== root) return
        setUpdates((current) =>
          (current[update.record.id]?.record.sequence ?? -1) >= update.record.sequence
            ? current
            : {
                ...current,
                [update.record.id]: {
                  ...update,
                  tail: update.tail || current[update.record.id]?.tail || ''
                }
              }
        )
        setWorkspace((current) =>
          current
            ? {
                ...current,
                activeBuildId:
                  update.record.lifecycle === 'finished' &&
                  update.record.result !== 'cleanup-failed'
                    ? undefined
                    : update.record.id,
                records: [
                  update.record,
                  ...current.records.filter((r) => r.id !== update.record.id)
                ].slice(0, 40)
              }
            : current
        )
        const inventory = update.record.draftInventory
        if (update.record.appliedOperationIds.length && !applied.current.has(update.record.id)) {
          const participant = inventory.participants.find(
            (p) =>
              p.revision === latestDraft.current.revision &&
              p.planIds.length &&
              p.planIds.every((id) => update.record.appliedOperationIds.includes(id))
          )
          if (participant) {
            applied.current.add(update.record.id)
            onApplied(participant.revision, participant.planIds)
          }
        }
        if (update.record.lifecycle !== 'preflight' && update.record.lifecycle !== 'applying')
          onApplying(false)
      }),
    [root, onApplied, onApplying]
  )
  const command = async (value: ProjectBuildCommand): Promise<ProjectBuildWorkspace | null> => {
    setBusy(true)
    setError(null)
    try {
      const next = await requireStudioApi().projectBuild(value)
      if (live.current) {
        setWorkspace(next)
        if (next.verificationPath) setCopyPath(next.verificationPath)
      }
      return next
    } catch (cause) {
      if (live.current) setError(message(cause))
      return null
    } finally {
      if (live.current) setBusy(false)
    }
  }
  const open = async (nextIntent: BuildRequest['intent'] | null): Promise<void> => {
    setBusy(true)
    setShown(true)
    setIntent(nextIntent)
    setError(null)
    try {
      await report()
      await command({ kind: 'inspect', sessionId })
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  const start = async (draftChoice: BuildRequest['draftChoice']): Promise<void> => {
    if (!intent || !workspace) return
    setBusy(true)
    setError(null)
    onApplying(draftChoice === 'apply-reviewed')
    try {
      // Flush renderer reports before capturing the exact main-owned revision.
      const current = await report()
      const next = await requireStudioApi().projectBuild({
        kind: 'start',
        sessionId,
        request: {
          requestId: crypto.randomUUID(),
          intent,
          draftChoice,
          inventoryRevision: current.inventory.revision,
          saveProfileId: workspace.selectedSaveProfileId
        }
      })
      setWorkspace(next)
      setSelected(next.activeBuildId ?? next.records[0]?.id ?? null)
      setIntent(null)
    } catch (cause) {
      setError(message(cause))
      onApplying(false)
    } finally {
      setBusy(false)
    }
  }
  const history = mergeBuildHistory(workspace?.records ?? [], Object.values(updates))
  const active =
    history.find((record) => record.lifecycle !== 'finished')?.id ??
    (workspace?.activeBuildId &&
    history.some(
      (record) => record.id === workspace.activeBuildId && record.result === 'cleanup-failed'
    )
      ? workspace.activeBuildId
      : undefined)
  const chosen = history.find((r) => r.id === selected) ?? history[0]
  const record = chosen
    ? updates[chosen.id]?.record.sequence > chosen.sequence
      ? updates[chosen.id].record
      : chosen
    : undefined
  const pending = workspace?.inventory.participants.filter((p) => p.state !== 'clean') ?? []
  const complete = workspace?.inventory.complete && pending.every((p) => p.state !== 'unknown')
  const canApply = complete && pending.length > 0 && pending.every((p) => p.state === 'reviewed')
  const ready =
    workspace?.tools.ready &&
    !workspace.ownershipBlocked &&
    !busy &&
    !active &&
    (intent !== 'build-and-play' ||
      Boolean(
        workspace.tools.emulator &&
        workspace.selectedSaveProfileId &&
        !workspace.saveProfiles.find((p) => p.id === workspace.selectedSaveProfileId)?.inUse
      ))
  return (
    <>
      <button
        className="button button--quiet"
        disabled={Boolean(active) || busy}
        onClick={() => void open('build')}
        type="button"
      >
        Build
      </button>
      <button
        className="button button--primary"
        disabled={Boolean(active) || busy}
        onClick={() => void open('build-and-play')}
        type="button"
      >
        Build &amp; Play
      </button>
      <button
        className="button button--quiet"
        onClick={() => (shown ? setShown(false) : void open(null))}
        type="button"
        aria-expanded={shown}
      >
        {active
          ? `Building · ${history.find((r) => r.id === active)?.lifecycle ?? 'preflight'}`
          : 'Build history'}
      </button>
      {shown && (
        <aside className="project-build-panel" aria-label="Project builds">
          <header>
            <div>
              <span className="eyebrow">PROJECT WORKFLOW</span>
              <h2>
                {intent === 'build-and-play'
                  ? 'Build & Play'
                  : intent
                    ? 'Build project'
                    : 'Build history'}
              </h2>
            </div>
            <button
              className="button button--quiet"
              onClick={() => setShown(false)}
              aria-label="Close build panel"
              type="button"
            >
              ×
            </button>
          </header>
          {workspace?.ownershipBlocked && (
            <p className="error-card">{workspace.ownershipBlocked}</p>
          )}
          {error && (
            <p className="error-card" role="alert">
              {error}
            </p>
          )}
          {!workspace ? (
            <p>Reading project build state…</p>
          ) : (
            <>
              {intent && (
                <section className="project-build-preflight" aria-label="Build preflight">
                  <p>
                    Build the source files in this project. Studio checks tools, generates source,
                    compiles the ROM, and keeps a verified copy.
                  </p>
                  <p>
                    <strong>
                      {complete && !pending.length
                        ? 'No pending editor drafts.'
                        : 'Choose what goes into this build.'}
                    </strong>
                  </p>
                  {pending.length > 0 && (
                    <ul>
                      {pending.map((p) => (
                        <li key={p.id}>
                          {p.editorId} —{' '}
                          {p.state === 'unknown'
                            ? 'draft coverage unavailable'
                            : p.state === 'reviewed'
                              ? 'reviewed changes'
                              : 'unreviewed changes'}
                        </li>
                      ))}
                    </ul>
                  )}
                  {!complete && (
                    <p className="project-build-note">
                      Some editors cannot yet report all their drafts. Build Current Source
                      explicitly excludes their unapplied work.
                    </p>
                  )}
                  <div className="project-build-actions">
                    {complete && !pending.length ? (
                      <button
                        className="button button--primary"
                        disabled={!ready}
                        onClick={() => void start('none')}
                        type="button"
                      >
                        {intent === 'build-and-play' ? 'Start Build & Play' : 'Start build'}
                      </button>
                    ) : (
                      <>
                        <button
                          className="button button--primary"
                          disabled={!ready || !canApply}
                          title="Every pending draft must have a current reviewed plan"
                          onClick={() => void start('apply-reviewed')}
                          type="button"
                        >
                          Apply &amp; Build{intent === 'build-and-play' ? ' & Play' : ''}
                        </button>
                        <button
                          className="button"
                          disabled={!ready}
                          onClick={() => void start('build-current-source')}
                          type="button"
                        >
                          Build Current Source{intent === 'build-and-play' ? ' & Play' : ''}
                        </button>
                      </>
                    )}
                    <button
                      className="button button--quiet"
                      disabled={busy}
                      onClick={() => setIntent(null)}
                      type="button"
                    >
                      Cancel
                    </button>
                  </div>
                  <p className="project-build-note">
                    You can keep editing drafts during compilation. Apply, undo and imports wait
                    until the build releases the project. External edits make the result superseded
                    or uncertain and prevent automatic play.
                  </p>
                </section>
              )}
              {active && (
                <section className="project-build-running" role="status">
                  <strong>Build running</strong>
                  <span>You can close this panel. The build stays in Studio.</span>
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() => void command({ kind: 'cancel', sessionId, buildId: active })}
                    type="button"
                  >
                    Cancel build
                  </button>
                </section>
              )}
              <details
                open={Boolean(intent && (!workspace.tools.ready || intent === 'build-and-play'))}
              >
                <summary>Build tools &amp; battery save</summary>
                <p>{workspace.tools.detail}</p>
                <div className="project-build-actions">
                  <button
                    className="button button--quiet"
                    disabled={busy || Boolean(active)}
                    onClick={() => void command({ kind: 'choose-tool', sessionId, tool: 'devkit' })}
                    type="button"
                  >
                    Choose devkitARM
                  </button>
                  <button
                    className="button button--quiet"
                    disabled={busy || Boolean(active)}
                    onClick={() => void command({ kind: 'choose-tool', sessionId, tool: 'libpng' })}
                    type="button"
                  >
                    Choose libpng pkgconfig
                  </button>
                  <button
                    className="button button--quiet"
                    disabled={busy || Boolean(active)}
                    onClick={() => void command({ kind: 'choose-tool', sessionId, tool: 'mgba' })}
                    type="button"
                  >
                    Choose mGBA
                  </button>
                </div>
                <p className="project-build-path">
                  {workspace.tools.emulator ?? workspace.tools.emulatorError}
                </p>
                <label className="project-build-save">
                  Battery save
                  <select
                    value={workspace.selectedSaveProfileId ?? ''}
                    disabled={busy}
                    onChange={(e) =>
                      void command({
                        kind: 'save-profile',
                        sessionId,
                        choice: 'select',
                        profileId: e.target.value
                      })
                    }
                  >
                    <option value="" disabled>
                      Choose or create a save profile
                    </option>
                    {workspace.saveProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.initialSave === 'copy' ? 'Imported copy' : 'New game'} ·{' '}
                        {new Date(p.createdAt).toLocaleString()}
                        {p.inUse ? ' · in use / ownership uncertain' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="project-build-actions">
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      void command({ kind: 'save-profile', sessionId, choice: 'empty' })
                    }
                    type="button"
                  >
                    New empty save
                  </button>
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      void command({ kind: 'save-profile', sessionId, choice: 'copy' })
                    }
                    type="button"
                  >
                    Import a save copy
                  </button>
                </div>
                <p className="project-build-note">
                  Play opens a new mGBA process using the selected battery save, with automatic save
                  states disabled. Close that emulator before reusing its save. Studio reports
                  process start; ROM load is unverified.
                </p>
              </details>
              <section aria-label="Build records">
                <h3>Recent builds</h3>
                {history.length ? (
                  <select
                    aria-label="Select build record"
                    value={record?.id ?? ''}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    {history.map((r) => (
                      <option key={r.id} value={r.id}>
                        {new Date(r.createdAt).toLocaleString()} ·{' '}
                        {r.lifecycle === 'finished' ? r.result : r.lifecycle}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p>No builds recorded yet.</p>
                )}
                {record && (
                  <>
                    <div className="project-build-facts">
                      <div>
                        <span>Compilation</span>
                        <strong>
                          {record.lifecycle === 'finished'
                            ? record.result === 'complete'
                              ? 'Completed'
                              : record.result.replaceAll('-', ' ')
                            : record.lifecycle}
                        </strong>
                      </div>
                      <div>
                        <span>Source</span>
                        <strong>{sourceLabel(record)}</strong>
                      </div>
                      <div>
                        <span>ROM</span>
                        <strong>
                          {record.artifactRemovedAt
                            ? 'Removed from retention'
                            : record.artifact.kind === 'retained'
                              ? 'Validated & retained'
                              : record.artifact.kind}
                        </strong>
                      </div>
                      <div>
                        <span>mGBA</span>
                        <strong>
                          {record.launches.at(-1)?.process ?? 'Not launched'}
                          {record.launches.length ? ' · ROM load unverified' : ''}
                        </strong>
                      </div>
                    </div>
                    {record.sourceAfter && (
                      <p className="project-build-note">
                        Source last checked{' '}
                        {new Date(record.sourceAfter.capturedAt).toLocaleString()}. Later edits are
                        not covered by this observation.
                      </p>
                    )}
                    {(record.error ||
                      record.launchBlockedReason ||
                      record.launches.at(-1)?.error) && (
                      <p className="error-card">
                        {record.error ??
                          record.launchBlockedReason ??
                          record.launches.at(-1)?.error}
                      </p>
                    )}
                    {record.source.kind === 'superseded' && (
                      <pre>{record.source.changedPaths.join('\n')}</pre>
                    )}
                    {record.source.kind === 'indeterminate' && (
                      <p>{record.source.reasons.join('\n')}</p>
                    )}
                    <ol className="project-build-phases">
                      {record.phases.map((p) => (
                        <li key={p.name}>
                          <strong>{p.name}</strong> ·{' '}
                          {p.outcome?.kind === 'exited'
                            ? `exit ${p.outcome.code}`
                            : (p.outcome?.kind ?? 'running')}{' '}
                          · cleanup {p.cleanup}
                        </li>
                      ))}
                    </ol>
                    <p className="project-build-note">
                      Draft choice: {record.request.draftChoice.replaceAll('-', ' ')} ·{' '}
                      {record.appliedOperationIds.length} reviewed plans applied.
                    </p>
                    {record.diagnostics.length > 0 && (
                      <details open>
                        <summary>
                          Diagnostics ({record.diagnostics.length}
                          {record.diagnosticsTruncated ? '+' : ''})
                        </summary>
                        <ul className="project-build-diagnostics">
                          {record.diagnostics.slice(-100).map((d, i) => (
                            <li key={i}>
                              <strong>{d.severity}</strong>{' '}
                              {d.file ? (
                                <button
                                  className="button button--quiet"
                                  title="Show this source file in Finder"
                                  type="button"
                                  onClick={() =>
                                    void command({
                                      kind: 'reveal',
                                      sessionId,
                                      buildId: record.id,
                                      target: 'diagnostic',
                                      diagnosticIndex:
                                        Math.max(0, record.diagnostics.length - 100) + i
                                    })
                                  }
                                >{`${d.file.replace(root + '/', '')}:${d.line ?? 1}`}</button>
                              ) : null}
                              {d.message}
                            </li>
                          ))}
                        </ul>
                        {record.diagnostics.length > 100 && (
                          <p>Showing the most recent 100; the full record and logs contain more.</p>
                        )}
                      </details>
                    )}
                    <details open={record.lifecycle !== 'finished'}>
                      <summary>
                        Live build log{record.log.truncated ? ' · retention limit reached' : ''}
                      </summary>
                      <pre className="project-build-log">
                        {updates[record.id]?.tail ||
                          'Open the retained stdout/stderr files below for this build’s complete log.'}
                      </pre>
                      {updates[record.id]?.tailTruncated && <p>Showing the end of the log.</p>}
                    </details>
                    <div className="project-build-actions">
                      {(['stdout', 'stderr', 'record'] as const).map((target) => (
                        <button
                          key={target}
                          className="button button--quiet"
                          onClick={() =>
                            void command({ kind: 'reveal', sessionId, buildId: record.id, target })
                          }
                          type="button"
                        >
                          Show {target}
                        </button>
                      ))}
                      {record.artifact.kind === 'retained' && !record.artifactRemovedAt && (
                        <>
                          <button
                            className="button"
                            onClick={() =>
                              void command({
                                kind: 'reveal',
                                sessionId,
                                buildId: record.id,
                                target: 'artifact'
                              })
                            }
                            type="button"
                          >
                            Show retained ROM
                          </button>
                          <button
                            className="button button--quiet"
                            disabled={busy || Boolean(active)}
                            onClick={() =>
                              void command({
                                kind: 'remove-artifact',
                                sessionId,
                                buildId: record.id
                              })
                            }
                            type="button"
                          >
                            Remove retained ROM
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </section>
              <details>
                <summary>Storage &amp; clean verification</summary>
                <p>
                  {Math.round(workspace.retainedBytes / 1024 / 1024)} /{' '}
                  {Math.round(workspace.retentionLimitBytes / 1024 / 1024)} MiB of retained ROMs.
                  Builds stop at the limit. Removing a ROM keeps its record, logs and battery saves.
                </p>
                <p>
                  If a build was interrupted or the toolchain changed, create a source copy without
                  build outputs and open that folder as a separate project for a clean verification
                  build. This leaves the current checkout and drafts intact.
                </p>
                <button
                  className="button"
                  disabled={busy || Boolean(active)}
                  onClick={() => void command({ kind: 'verification-copy', sessionId })}
                  type="button"
                >
                  Create verification copy
                </button>
                {copyPath && (
                  <p className="project-build-path">
                    Copy ready. Use Open project and select:
                    <br />
                    {copyPath}
                  </p>
                )}
              </details>
            </>
          )}
        </aside>
      )}
    </>
  )
}
