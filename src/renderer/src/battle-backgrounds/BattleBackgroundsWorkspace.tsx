import type { BattleBackgroundsPayload } from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { BattleBackgroundCard } from './BattleBackgroundCard'
import { ProjectBattleBackgroundEditor } from './ProjectBattleBackgroundEditor'
import './battle-backgrounds.css'

/**
 * Read-only viewer for battle-move background layers, resolved live from
 * `gBattleAnimBackgroundTable` in the open ROM — see
 * `packages/rom-tables/src/profiles/emerald-us-battle-backgrounds.ts` for the
 * anchor evidence. No editing: a viewer, not an editor.
 */
export function BattleBackgroundsWorkspace({
  documentVersion,
  sessionId
}: {
  readonly documentVersion: number
  readonly sessionId: string | null
}): React.JSX.Element {
  const [payload, setPayload] = useState<BattleBackgroundsPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<number | null>(null)

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readBattleBackgrounds(sessionId)
      .then((result) => {
        if (!canceled) {
          setError(null)
          setPayload(result)
          if (result.backend === 'project')
            setSelectedId((held) => held ?? result.backgrounds[0]?.id ?? null)
        }
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(
            cause instanceof Error ? cause.message : 'Reading the battle backgrounds failed.'
          )
        }
      })
    return () => {
      canceled = true
    }
  }, [documentVersion, sessionId])

  if (!sessionId) {
    return (
      <div className="battle-bg-workspace battle-bg-empty-state">
        <p>Open a ROM to view its battle-move backgrounds.</p>
      </div>
    )
  }

  if (error || (payload && payload.status !== 'ready')) {
    return (
      <div className="battle-bg-workspace battle-bg-load-state">
        <span className="battle-bg-breadcrumb">Battles / Move Backgrounds</span>
        <div className="battle-bg-load-error">
          {error ?? payload?.reason ?? 'This ROM does not expose supported battle backgrounds.'}
        </div>
      </div>
    )
  }

  if (!payload) {
    return (
      <div className="battle-bg-workspace battle-bg-empty-state">
        <p>Reading battle-move backgrounds directly from ROM…</p>
      </div>
    )
  }

  const selectedEntry =
    payload.backend === 'project'
      ? (payload.backgrounds.find((entry) => entry.id === selectedId) ?? payload.backgrounds[0])
      : undefined

  return (
    <div className="battle-bg-workspace">
      <span className="battle-bg-breadcrumb">Battles / Move Backgrounds</span>
      {selectedEntry && (
        <ProjectBattleBackgroundEditor
          entry={selectedEntry}
          key={`${selectedEntry.id}:${selectedEntry.paletteBase64}`}
          sessionId={sessionId}
        />
      )}
      {payload.issues.length > 0 && (
        <details className="battle-bg-issues">
          <summary>
            {payload.issues.length} background{payload.issues.length === 1 ? '' : 's'} could not be
            read
          </summary>
          <ul>
            {payload.issues.map((issue, index) => (
              <li key={`${issue.symbol}:${index}`}>
                <strong>{issue.symbol}</strong>: {issue.detail}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="battle-bg-grid">
        {payload.backgrounds.map((entry) => (
          <BattleBackgroundCard
            entry={entry}
            key={entry.id}
            onSelect={payload.backend === 'project' ? () => setSelectedId(entry.id) : undefined}
            selected={selectedId === entry.id}
          />
        ))}
      </div>
    </div>
  )
}
