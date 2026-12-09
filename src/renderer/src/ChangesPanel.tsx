import type { HistoryEntry, HistoryState, ProjectGitView } from '@gen3/contracts'
import React, { useEffect, useRef, useState } from 'react'
import { requireStudioApi } from './studio-api'

/**
 * Every change applied to the open ROM, down to the bytes.
 *
 * The whole write architecture rests on changes being reviewable `ChangeSet`s
 * with original-byte preconditions — and until now nothing showed one. A byte
 * count is not a review; the offsets, the reasons, and the before-and-after are.
 *
 * The list is derived from the undo stack rather than recorded separately, so
 * it cannot drift from what an undo would actually take back.
 *
 * A project's changes are files rather than byte ranges — a ROM edit is bytes
 * at an offset, a project edit is a file — and both are "what this changed", so
 * both are listed here. A project gets one thing more: somewhere to put the
 * work. A decomp *is* a git repository, and the app already knows what it did
 * and why, so it can offer the commit rather than leave you to discover a
 * hundred changed files under a message that describes none of them.
 */
export function ChangesPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  /** Bumped by the shell when something applied, undid, or saved. */
  readonly version: number
}): React.JSX.Element {
  const [history, setHistory] = useState<HistoryState | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!sessionId) return () => undefined

    let canceled = false
    void requireStudioApi()
      .readHistory(sessionId)
      .then((result) => {
        if (!canceled) setHistory(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the change history failed.')
        }
      })

    return () => {
      canceled = true
    }
  }, [sessionId, version])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <div className="empty-glyph">⇄</div>
        <p>Open a ROM to see what has changed.</p>
      </div>
    )
  }

  if (error) return <div className="error-card error-card--compact">{error}</div>
  if (!history) return <p className="crud-command-note">Reading changes…</p>

  const total = history.entries.reduce((sum, entry) => sum + entry.changedByteCount, 0)

  return (
    <div className="changes-panel">
      <CommitChanges sessionId={sessionId} version={version} />
      <div className="changes-summary">
        <strong>
          {history.entries.length} change{history.entries.length === 1 ? '' : 's'} applied
        </strong>
        <span className="overview-datum">
          {total} byte{total === 1 ? '' : 's'} ·{' '}
          {history.hasUnsavedChanges ? 'not yet saved to a file' : 'saved'}
        </span>
      </div>

      {history.entries.length === 0 ? (
        <p className="crud-command-note">No changes have been applied.</p>
      ) : (
        // Newest first: the thing just done is the thing worth checking.
        <div className="changes-list">
          {[...history.entries].reverse().map((entry, index) => (
            <ChangeRow entry={entry} key={history.entries.length - index} />
          ))}
        </div>
      )}
    </div>
  )
}

function ChangeRow({ entry }: { readonly entry: HistoryEntry }): React.JSX.Element {
  return (
    <details className="change-entry">
      <summary>
        <span className="change-title">{entry.title}</span>
        <span className="overview-datum">
          {entry.changedByteCount} byte{entry.changedByteCount === 1 ? '' : 's'} in{' '}
          {entry.patches.length > 0
            ? `${entry.patches.length} range${entry.patches.length === 1 ? '' : 's'}`
            : `${(entry.files ?? []).length} file${(entry.files ?? []).length === 1 ? '' : 's'}`}
        </span>
      </summary>

      <div className="change-patches">
        {entry.patches.map((patch, index) => (
          <div className="change-patch" key={index}>
            <span className="change-offset">0x{patch.offset.toString(16).toUpperCase()}</span>
            <span className="change-bytes">
              <s>{patch.beforeHex}</s> → {patch.afterHex}
            </span>
            <span className="change-reason">{patch.reason}</span>
          </div>
        ))}
        {/* A project edit is a file, which is the same answer in its own terms. */}
        {(entry.files ?? []).map((file) => (
          <div className="change-patch" key={file.path}>
            <span className="change-offset">
              {file.byteDelta >= 0 ? '+' : ''}
              {file.byteDelta}
            </span>
            <span className="change-bytes">{file.path}</span>
            <span className="change-reason">{file.summary}</span>
          </div>
        ))}
      </div>
    </details>
  )
}

/**
 * Somewhere to put the work.
 *
 * A decomp project is a git repository, and until now the app wrote into it and
 * said nothing — so a week arrives as a hundred changed files under one message
 * that describes none of them, and a mistake can only be undone by throwing
 * away everything else with it.
 *
 * It offers exactly the files this session wrote, with the reasons it already
 * recorded as the message. Two things it will not pretend:
 *
 * - **A path stages the whole file.** Git has no notion of the app's share of
 *   one, so a file you also edited by hand commits those edits too. Said here,
 *   before the commit, rather than found afterwards.
 * - **What it is not committing is shown.** A decomp holds work from an editor,
 *   from Porymap, from a half-finished experiment. Those stay dirty, and seeing
 *   them is how you know they were left alone on purpose.
 */
function CommitChanges({
  sessionId,
  version
}: {
  readonly sessionId: string
  readonly version: number
}): React.JSX.Element | null {
  const api = requireStudioApi()
  const [git, setGit] = useState<ProjectGitView | null>(null)
  const [message, setMessage] = useState('')
  /**
   * Whether the message on screen is one somebody typed rather than a
   * suggestion. A ref, not state: nothing on screen depends on it, and it must
   * be current when the read below lands rather than one render behind.
   */
  const typed = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void api
      .readProjectGit(sessionId)
      .then((result) => {
        if (!live) return
        setGit(result)
        // Suggested, never imposed: retyping a message you were happy with is
        // worse than a suggestion you have to clear.
        if (!typed.current) setMessage(suggestedMessage(result))
      })
      // A ROM answers "this session is a ROM", which is not a fault worth
      // showing: there is no repository to commit into and no offer to make.
      .catch(() => {
        if (live) setGit(null)
      })
    return () => {
      live = false
    }
  }, [api, sessionId, version])

  if (git === null) return null
  if (!git.available) return <p className="crud-command-note">{git.reason}</p>

  const paths = git.touched.map((entry) => entry.path)
  const others = git.changed.filter((entry) => !paths.includes(entry.path))

  async function commit(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const result = await api.commitProjectChanges({ sessionId, paths, message })
      setDone(`${result.sha} · ${result.subject}`)
      typed.current = false
      setMessage('')
      setGit(await api.readProjectGit(sessionId))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="commit-changes">
      <div className="commit-changes__head">
        <span className="eyebrow">On {git.branch || 'a detached head'}</span>
        <span className="overview-datum">last: {git.headSubject || 'nothing committed yet'}</span>
      </div>

      {git.interrupted !== '' ? (
        <p className="map-head-problem">
          This repository is in the middle of {git.interrupted}. Finish that first.
        </p>
      ) : paths.length === 0 ? (
        <p className="crud-command-note">
          Nothing this session wrote is waiting to be committed.
          {others.length > 0
            ? ` ${others.length} other file${others.length === 1 ? '' : 's'} changed outside the app.`
            : ''}
        </p>
      ) : (
        <>
          <ul className="commit-changes__files">
            {git.touched.map((entry) => (
              <li key={entry.path}>
                <code>{entry.path}</code>
                <span className="change-reason">{entry.reasons.join(' · ')}</span>
              </li>
            ))}
          </ul>

          <textarea
            className="commit-changes__message"
            disabled={busy || git.interrupted !== ''}
            onChange={(event) => {
              typed.current = true
              setMessage(event.target.value)
            }}
            rows={Math.min(5, message.split('\n').length + 1)}
            value={message}
          />

          <div className="commit-changes__actions">
            <button
              className="button"
              disabled={busy || message.trim() === ''}
              onClick={() => void commit()}
              type="button"
            >
              {busy ? 'Committing…' : `Commit ${paths.length} file${paths.length === 1 ? '' : 's'}`}
            </button>
            {others.length > 0 ? (
              <span className="crud-command-note">
                {others.length} other changed file{others.length === 1 ? '' : 's'} left alone
              </span>
            ) : null}
          </div>

          <p className="crud-command-note">
            Git stages whole files. If you also edited one of these by hand, those edits go in too.
          </p>
        </>
      )}

      {done !== null ? <p className="crud-command-note">Committed {done}</p> : null}
      {error !== null ? <p className="map-head-problem">{error}</p> : null}
    </div>
  )
}

/**
 * A message from what was actually done.
 *
 * One change is its own sentence. Several become a list, because a summary
 * invented over the top of them ("Update project files") is the thing this
 * exists to stop.
 */
function suggestedMessage(git: ProjectGitView): string {
  const reasons = [...new Set(git.touched.flatMap((entry) => entry.reasons))]
  if (reasons.length === 0) return ''
  if (reasons.length === 1) return reasons[0]
  return [
    `${reasons.length} changes from Gen III Studio`,
    '',
    ...reasons.map((r) => `- ${r}`)
  ].join('\n')
}
