import type { MapList, RegionMapPayload } from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from './studio-api'

interface Problem {
  readonly source: string
  readonly root: string
  readonly detail: string
  readonly severity: 'issue' | 'warning'
}

/**
 * Everything the readers could not make sense of in the open ROM.
 *
 * The domain packages report rather than throw: a table that does not address
 * the ROM costs that table, not the whole map. That policy only pays off if the
 * reports reach somebody, and until now they were scattered — a line in the map
 * header, a silent null in the region map.
 *
 * A clean ROM shows nothing here, which is itself worth being able to confirm.
 */
export function ProblemsPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [problems, setProblems] = useState<readonly Problem[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!sessionId) return () => undefined

    let canceled = false
    const api = requireStudioApi()

    void Promise.all([api.listMaps(sessionId), api.readRegionMap(sessionId)])
      .then(([maps, region]: [MapList, RegionMapPayload]) => {
        if (canceled) return

        const found: Problem[] = [
          ...maps.issues.map((issue) => ({ source: 'Maps', ...issue, severity: 'issue' as const })),
          ...maps.warnings.map((issue) => ({
            source: 'Maps',
            ...issue,
            severity: 'warning' as const
          })),
          ...region.issues.map((issue) => ({
            source: 'Region map',
            ...issue,
            severity: 'issue' as const
          }))
        ]

        if (maps.status !== 'ready' && maps.reason) {
          found.unshift({
            source: 'Maps',
            root: 'profile',
            detail: maps.reason,
            severity: 'issue'
          })
        }
        if (region.status !== 'ready' && region.reason) {
          found.push({
            source: 'Region map',
            root: 'profile',
            detail: region.reason,
            severity: 'issue'
          })
        }

        setProblems(found)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the ROM failed.')
        }
      })

    return () => {
      canceled = true
    }
  }, [sessionId, version])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <div className="empty-glyph">!</div>
        <p>Open a ROM to see what could not be read.</p>
      </div>
    )
  }

  if (error) return <div className="error-card error-card--compact">{error}</div>
  if (!problems) return <p className="crud-command-note">Checking…</p>

  if (problems.length === 0) {
    return (
      <p className="crud-command-note">
        Nothing to report. Every root table resolved, every map header read, and the region map
        decoded — which for a hack is worth knowing rather than assuming.
      </p>
    )
  }

  return (
    <div className="problems-list">
      {problems.map((problem, index) => (
        <div className={`problem problem--${problem.severity}`} key={index}>
          <div className="problem-head">
            <span className="problem-source">{problem.source}</span>
            <span className="overview-datum">{problem.root}</span>
          </div>
          <p className="problem-detail">{problem.detail}</p>
        </div>
      ))}
    </div>
  )
}
