import type { MapProblem, MapProblemsReport } from '@gen3/contracts'
import React, { useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { mapKey, type MapRef } from './map-identity'
import { groupMapProblems, problemMatchesQuery, type MapProblemGroup } from './map-problem-groups'
import './MapProblemsPanel.css'

type Scope = 'map' | 'rom'
type SeverityFilter = 'all' | MapProblem['severity']

/**
 * What the validators already know about the live ROM, made visible.
 *
 * This panel never stages a change. A diagnostic can be opened at its map, but
 * deciding how to repair it stays with the ordinary editor and its existing
 * preview/apply/undo path.
 */
export function MapProblemsPanel({
  current,
  onNavigate,
  revision,
  sessionId
}: {
  readonly current: MapRef
  readonly onNavigate: (key: string) => void
  /** Changes after apply, undo, redo, or an edit in another workspace. */
  readonly revision: number
  readonly sessionId: string
}): React.JSX.Element {
  const [report, setReport] = useState<MapProblemsReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [scope, setScope] = useState<Scope>('map')
  const [severity, setSeverity] = useState<SeverityFilter>('all')
  const [query, setQuery] = useState('')
  const [refreshToken, setRefreshToken] = useState(0)

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readMapProblems(sessionId)
      .then((next) => {
        if (canceled) return
        setReport(next)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (canceled) return
        setError(cause instanceof Error ? cause.message : 'The map report could not be read.')
      })
      .finally(() => {
        if (!canceled) setLoading(false)
      })
    return () => {
      canceled = true
    }
  }, [refreshToken, revision, sessionId])

  const refresh = (): void => {
    setLoading(true)
    setRefreshToken((token) => token + 1)
  }

  const scoped = useMemo(
    () =>
      (report?.problems ?? []).filter(
        (problem) =>
          scope === 'rom' ||
          (problem.map?.group === current.group && problem.map.number === current.number)
      ),
    [current.group, current.number, report, scope]
  )
  const scopedGroups = useMemo(() => groupMapProblems(scoped), [scoped])
  const visible = useMemo(
    () =>
      scopedGroups.filter(
        (group) =>
          (severity === 'all' || group.primary.severity === severity) &&
          group.occurrences.some((problem) => problemMatchesQuery(problem, query))
      ),
    [query, scopedGroups, severity]
  )
  const errors = scopedGroups.filter((group) => group.primary.severity === 'error').length
  const advisories = scopedGroups.length - errors
  const allCount = useMemo(
    () => groupMapProblems(report?.problems ?? []).length,
    [report?.problems]
  )
  const filtersActive = severity !== 'all' || query.trim().length > 0

  return (
    <section className="map-problems-panel" aria-busy={loading}>
      <div className="map-problems-head">
        <div>
          <span className="eyebrow">Read-only health report</span>
          <p className="crud-command-note">
            {/* Both documents land here, and a ROM is not the only thing
                that can be wrong. A project's findings are mostly failures the
                build has not reached yet. */}
            A read-only pass over every map. Opening a finding changes your view, never what is
            open.
          </p>
        </div>
        <button className="button button--quiet" disabled={loading} onClick={refresh} type="button">
          {loading ? 'Scanning…' : 'Refresh'}
        </button>
      </div>

      <div aria-label="Problem scope" className="map-view-tabs" role="tablist">
        <button
          aria-selected={scope === 'map'}
          className={scope === 'map' ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
          onClick={() => setScope('map')}
          role="tab"
          type="button"
        >
          This map
        </button>
        <button
          aria-selected={scope === 'rom'}
          className={scope === 'rom' ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
          onClick={() => setScope('rom')}
          role="tab"
          type="button"
        >
          All maps{report ? ` · ${allCount}` : ''}
        </button>
      </div>

      {error ? <p className="map-head-problem">{error}</p> : null}
      {report?.status === 'unavailable' ? (
        <p className="map-head-problem">{report.reason}</p>
      ) : null}

      {report?.status === 'ready' ? (
        <>
          <div className="map-problems-summary">
            <button
              aria-pressed={severity === 'all'}
              className="map-problem-filter"
              onClick={() => setSeverity('all')}
              type="button"
            >
              {scopedGroups.length} roots
            </button>
            <button
              aria-pressed={severity === 'error'}
              className="map-problem-count map-problem-count--error map-problem-filter"
              onClick={() => setSeverity(severity === 'error' ? 'all' : 'error')}
              type="button"
            >
              {errors} errors
            </button>
            <button
              aria-pressed={severity === 'warning'}
              className="map-problem-count map-problem-count--warning map-problem-filter"
              onClick={() => setSeverity(severity === 'warning' ? 'all' : 'warning')}
              type="button"
            >
              {advisories} advisories
            </button>
            <span className="overview-datum">{report.scannedMaps} maps scanned</span>
          </div>

          <label className="map-problems-search">
            <input
              aria-label="Search map problems"
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="Search map, code, or detail"
              type="search"
              value={query}
            />
          </label>

          {!loading && visible.length === 0 ? (
            <div className="map-problems-empty">
              <strong>
                {filtersActive
                  ? 'No findings match these filters.'
                  : `No problems found ${scope === 'map' ? 'on this map' : 'in the map data'}.`}
              </strong>
              {!filtersActive && scope === 'map' && allCount > 0 ? (
                <span className="crud-command-note">
                  The full report has {allCount} root {allCount === 1 ? 'finding' : 'findings'}{' '}
                  elsewhere. Advisories can describe deliberate map design.
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="map-problem-list">
            {visible.map((group) => (
              <ProblemGroupRow
                current={current}
                group={group}
                key={group.id}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        </>
      ) : null}
    </section>
  )
}

function ProblemGroupRow({
  current,
  group,
  onNavigate
}: {
  readonly current: MapRef
  readonly group: MapProblemGroup
  readonly onNavigate: (key: string) => void
}): React.JSX.Element {
  const problem = group.primary
  const shared = group.occurrences.length > 1
  const location = problem.map
    ? `${problem.map.name || 'Unnamed map'} · ${mapKey(problem.map)}`
    : 'ROM-wide structure'
  const subject = problem.index === null ? problem.subject : `${problem.subject} ${problem.index}`
  const alreadyOpen = problem.map?.group === current.group && problem.map.number === current.number

  return (
    <article
      className={`map-problem map-problem--${problem.severity}`}
      data-code={problem.code}
      data-map-count={group.occurrences.length}
      data-severity={problem.severity}
    >
      <div className="map-problem-title">
        <span className={`map-problem-severity map-problem-severity--${problem.severity}`}>
          {problem.severity === 'warning' ? 'advisory' : 'error'}
        </span>
        <strong>{problem.title}</strong>
      </div>
      <p>{problem.detail}</p>
      <div className="map-problem-location">
        <span>
          {shared ? `${group.occurrences.length} affected maps` : location} · {subject} ·{' '}
          <code>{problem.code}</code>
        </span>
        {!shared && problem.map ? (
          <button
            className="button button--quiet"
            disabled={alreadyOpen}
            onClick={() => onNavigate(mapKey(problem.map!))}
            type="button"
          >
            {alreadyOpen ? 'Map open' : 'Open map'}
          </button>
        ) : null}
      </div>
      {shared ? (
        <details className="map-problem-affected">
          <summary>{group.occurrences.length} maps share this exact payload</summary>
          <div className="map-problem-map-links">
            {group.occurrences.map((occurrence) => {
              if (!occurrence.map) return null
              const occurrenceOpen =
                occurrence.map.group === current.group && occurrence.map.number === current.number
              return (
                <button
                  className="button button--quiet"
                  disabled={occurrenceOpen}
                  key={occurrence.id}
                  onClick={() => onNavigate(mapKey(occurrence.map!))}
                  type="button"
                >
                  {occurrence.map.name || 'Unnamed map'} · {mapKey(occurrence.map)}
                </button>
              )
            })}
          </div>
        </details>
      ) : null}
    </article>
  )
}
