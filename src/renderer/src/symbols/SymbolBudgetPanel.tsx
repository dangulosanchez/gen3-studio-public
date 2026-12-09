import type { FreeRunSummary, SymbolCensusView, SymbolRecordSummary } from '@gen3/contracts'
import React, { useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * What every flag and variable is doing, and which ones are spare.
 *
 * The question this exists to answer is "which flag can my new event use", and
 * the honest answer has a grade attached rather than a yes. A flag with no
 * references is unreferenced *by everything this tool can reach* — scripts and
 * map data — which is not the same as unused, because compiled code reads flags
 * too and nothing here can see that. So the panel leads with the runs the
 * reference build itself marks `FLAG_UNUSED_*`, and shows the weaker evidence
 * below it, labelled as weaker.
 */

const GRADE_LABEL: Record<string, string> = {
  'declared-unused': 'Declared unused',
  'unnamed-unreferenced': 'Unnamed, unreferenced',
  'named-unreferenced': 'Named, unreferenced',
  'in-use': 'In use'
}

const GRADE_NOTE: Record<string, string> = {
  'declared-unused':
    'The reference build names these FLAG_UNUSED. That is the game’s own source saying nothing uses them — the strongest evidence there is.',
  'unnamed-unreferenced':
    'No name in the reference build and no reference found. Very likely spare, but an absent name is the absence of evidence, not evidence of absence.',
  'named-unreferenced':
    'The build gave these a name, so something meant something by them — usually compiled code, which no script walk can see. Treated as spent.'
}

export function SymbolBudgetPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [census, setCensus] = useState<SymbolCensusView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<'flag' | 'variable'>('flag')
  const [query, setQuery] = useState('')
  const [onlyFree, setOnlyFree] = useState(false)
  const [expanded, setExpanded] = useState<number | null>(null)

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readSymbolCensus(sessionId)
      .then((result) => {
        if (canceled) return
        setCensus(result)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Counting flags failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const records: readonly SymbolRecordSummary[] = useMemo(() => {
    if (!census) return []
    return kind === 'flag' ? census.flags : census.variables
  }, [census, kind])

  const runs: readonly FreeRunSummary[] = useMemo(() => {
    if (!census) return []
    return kind === 'flag' ? census.flagRuns : census.variableRuns
  }, [census, kind])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return records.filter((record) => {
      if (onlyFree && record.grade === 'in-use') return false
      if (needle.length === 0) return true
      if (record.name?.toLowerCase().includes(needle)) return true
      return record.id.toString(16).includes(needle.replace(/^0x/u, ''))
    })
  }, [onlyFree, query, records])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a ROM to see how its flags and variables are spent.</p>
      </div>
    )
  }

  return (
    <div className="symbol-budget">
      <div className="panel-heading">
        <h2>Flags &amp; Variables</h2>
        <p className="crud-command-note">
          {census === null
            ? 'Walking every script and every map…'
            : `Counted across ${census.blocksWalked.toLocaleString()} script blocks from ${census.scriptsWalked.toLocaleString()} entry points and ${census.mapsRead} maps. Object visibility flags and coord-event triggers are counted too — they never appear in a script.`}
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      <div className="symbol-budget__controls">
        <button
          className={kind === 'flag' ? 'is-active' : undefined}
          onClick={() => setKind('flag')}
          type="button"
        >
          Flags
        </button>
        <button
          className={kind === 'variable' ? 'is-active' : undefined}
          onClick={() => setKind('variable')}
          type="button"
        >
          Variables
        </button>
        <input
          aria-label="Search by name or hex id"
          onChange={(changeEvent) => setQuery(changeEvent.target.value)}
          placeholder="Name or hex id"
          type="search"
          value={query}
        />
        <label>
          <input
            checked={onlyFree}
            onChange={(changeEvent) => setOnlyFree(changeEvent.target.checked)}
            type="checkbox"
          />
          Spare only
        </label>
      </div>

      <section className="symbol-budget__runs">
        <h3>Runs you could take</h3>
        {runs.length === 0 ? (
          <p className="crud-command-note">
            {census === null ? '' : 'No contiguous run of this kind is spare.'}
          </p>
        ) : (
          <ol>
            {runs.slice(0, 12).map((run) => (
              <li key={`${run.start}-${run.end}`} className={`symbol-run symbol-run--${run.grade}`}>
                <code>
                  0x{run.start.toString(16).toUpperCase()}–0x{run.end.toString(16).toUpperCase()}
                </code>
                <span>{run.length} in a row</span>
                <span className="symbol-run__grade">{GRADE_LABEL[run.grade]}</span>
              </li>
            ))}
          </ol>
        )}
        {runs.length > 0 && <p className="crud-command-note">{GRADE_NOTE[runs[0].grade] ?? ''}</p>}
      </section>

      <section className="symbol-budget__table">
        <ol>
          {visible.slice(0, 400).map((record) => (
            <li key={record.id}>
              <button
                className={`symbol-row symbol-row--${record.grade}`}
                onClick={() => setExpanded(expanded === record.id ? null : record.id)}
                type="button"
              >
                <code>0x{record.id.toString(16).toUpperCase()}</code>
                <span className="symbol-row__name">{record.name ?? '—'}</span>
                <span className="symbol-row__grade">{GRADE_LABEL[record.grade]}</span>
                <span className="symbol-row__count">
                  {record.useCount === 0
                    ? ''
                    : `${record.useCount} use${record.useCount === 1 ? '' : 's'}`}
                </span>
              </button>

              {expanded === record.id && record.uses.length > 0 && (
                <ul className="symbol-row__uses">
                  {record.uses.map((use) => (
                    <li key={`${use.offset}-${use.detail}`}>
                      <code>0x{use.offset.toString(16).toUpperCase()}</code> {use.source} —{' '}
                      {use.detail}
                    </li>
                  ))}
                  {record.useCount > record.uses.length && (
                    <li className="crud-command-note">
                      …and {record.useCount - record.uses.length} more.
                    </li>
                  )}
                </ul>
              )}
            </li>
          ))}
        </ol>
        {visible.length > 400 && (
          <p className="crud-command-note">
            Showing the first 400 of {visible.length}. Narrow the search to see the rest.
          </p>
        )}
      </section>
    </div>
  )
}
