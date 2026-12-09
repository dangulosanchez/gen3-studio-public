import type { MapSummary, StoryDocumentResult, StoryExportRequest } from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { mapLabel } from './map-identity'

type Scope = StoryExportRequest['scope']

const SCOPES: readonly { id: Scope; label: string; detail: string }[] = [
  {
    id: 'location',
    label: 'Named location',
    detail: 'This area and every interior that shares its map name.'
  },
  { id: 'map', label: 'Current map', detail: 'Only the map currently open.' },
  { id: 'rom', label: 'Entire ROM', detail: 'Every map the profile can read.' }
]

export function StoryExportDialog({
  map,
  onClose,
  sessionId
}: {
  readonly map: MapSummary
  readonly onClose: () => void
  readonly sessionId: string
}): React.JSX.Element {
  const [scope, setScope] = useState<Scope>('location')
  const [includeInherited, setIncludeInherited] = useState(false)
  const [referenceRevision, setReferenceRevision] = useState(0)
  const [answer, setAnswer] = useState<{
    readonly scope: Scope
    readonly includeInherited: boolean
    readonly referenceRevision: number
    readonly document: StoryDocumentResult | null
    readonly error: string | null
  } | null>(null)
  const [saving, setSaving] = useState(false)
  const [choosingReference, setChoosingReference] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => {
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [onClose])

  useEffect(() => {
    let live = true
    void requireStudioApi()
      .readStoryDocument({
        sessionId,
        scope,
        group: map.group,
        number: map.number,
        includeInherited
      })
      .then((result) => {
        if (live) {
          setAnswer({ scope, includeInherited, referenceRevision, document: result, error: null })
        }
      })
      .catch((cause: unknown) => {
        if (live) {
          setAnswer({
            scope,
            includeInherited,
            referenceRevision,
            document: null,
            error: cause instanceof Error ? cause.message : 'Building the document failed.'
          })
        }
      })
    return () => {
      live = false
    }
  }, [includeInherited, map.group, map.number, referenceRevision, scope, sessionId])

  const save = async (): Promise<void> => {
    setSaving(true)
    setNote('')
    try {
      const result = await requireStudioApi().exportStoryDocument({
        sessionId,
        scope,
        group: map.group,
        number: map.number,
        includeInherited
      })
      if (result.status === 'saved') {
        setNote(`Saved ${result.filePath.split(/[\\/]/u).at(-1) ?? result.filePath}`)
      } else if (result.status === 'cancelled') {
        setNote('Export canceled.')
      } else {
        setNote(result.reason)
      }
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : 'Saving the document failed.')
    } finally {
      setSaving(false)
    }
  }

  const copy = async (): Promise<void> => {
    if (!document || document.status !== 'ready') return
    try {
      await navigator.clipboard.writeText(document.markdown)
      setNote('Markdown copied.')
    } catch {
      setNote('The clipboard was not available.')
    }
  }

  const chooseReference = async (): Promise<void> => {
    setChoosingReference(true)
    setNote('')
    try {
      const result = await requireStudioApi().chooseStoryReferenceRom(sessionId)
      if (result.status === 'ready') {
        setIncludeInherited(false)
        setReferenceRevision((revision) => revision + 1)
        setNote(`Comparing against ${result.fileName}.`)
      } else if (result.status === 'unavailable') {
        setNote(result.reason)
      }
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : 'Choosing the reference ROM failed.')
    } finally {
      setChoosingReference(false)
    }
  }

  const current =
    answer?.scope === scope &&
    answer.includeInherited === includeInherited &&
    answer.referenceRevision === referenceRevision
      ? answer
      : null
  const document = current?.document ?? null
  const error = current?.error ?? null
  const ready = document?.status === 'ready'

  return (
    <div
      className="script-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      role="presentation"
    >
      <section aria-modal="true" className="story-export" role="dialog">
        <header className="story-export-head">
          <div>
            <span className="eyebrow">Dialogue document</span>
            <h2>{document?.title || mapLabel(map)}</h2>
          </div>
          <div className="script-viewer-actions">
            <span className="overview-datum">Esc</span>
            <button className="script-viewer-button" onClick={onClose} type="button">
              Close
            </button>
          </div>
        </header>

        <div className="story-export-controls">
          <div aria-label="Export scope" className="story-export-scopes" role="radiogroup">
            {SCOPES.map((candidate) => (
              <label
                className={
                  scope === candidate.id
                    ? 'story-export-scope story-export-scope--active'
                    : 'story-export-scope'
                }
                key={candidate.id}
              >
                <input
                  checked={scope === candidate.id}
                  name="story-scope"
                  onChange={() => {
                    setScope(candidate.id)
                    setNote('')
                  }}
                  type="radio"
                />
                <span>
                  <strong>{candidate.label}</strong>
                  <small>{candidate.detail}</small>
                </span>
              </label>
            ))}
          </div>

          <div className="story-export-summary">
            {ready ? (
              <>
                <span>{document.mapCount} maps</span>
                <span>{document.sceneCount} scenes</span>
                <span>{document.dialogueCount} dialogue passages</span>
                {document.referenceUsed ? (
                  <>
                    <span>{document.authoredSceneCount} original or modified</span>
                    <span>{document.inheritedSceneCount} inherited from Emerald</span>
                  </>
                ) : null}
                {document.warningCount > 0 ? (
                  <span>{document.warningCount} review notes</span>
                ) : null}
              </>
            ) : document === null && error === null ? (
              <span>Following scripts, flags, and variables…</span>
            ) : null}
          </div>

          <div className="story-export-reference">
            <button
              className="button button--quiet"
              disabled={choosingReference}
              onClick={() => void chooseReference()}
              type="button"
            >
              {document?.referenceUsed ? 'Change reference ROM' : 'Choose clean Emerald ROM'}
            </button>
            {document?.referenceUsed ? (
              <>
                <span className="overview-datum">Compared with {document.referenceFileName}</span>
                <label className="map-toggle">
                  <input
                    checked={includeInherited}
                    onChange={(event) => {
                      setIncludeInherited(event.target.checked)
                      setNote('')
                    }}
                    type="checkbox"
                  />
                  Include inherited Emerald dialogue
                </label>
              </>
            ) : (
              <span className="overview-datum">
                Without a reference, inherited Emerald dialogue remains in the document.
              </span>
            )}
          </div>

          <div className="story-export-actions">
            {note ? <span className="overview-datum">{note}</span> : null}
            <button
              className="button button--quiet"
              disabled={!ready}
              onClick={() => void copy()}
              type="button"
            >
              Copy Markdown
            </button>
            <button
              className="button button--primary"
              disabled={!ready || saving}
              onClick={() => void save()}
              type="button"
            >
              {saving ? 'Saving…' : 'Export .md'}
            </button>
          </div>
        </div>

        <div className="story-export-document">
          {error ? <div className="error-card error-card--compact">{error}</div> : null}
          {document?.status === 'unavailable' ? (
            <div className="error-card error-card--compact">{document.reason}</div>
          ) : null}
          {ready ? <pre>{document.markdown}</pre> : null}
        </div>
      </section>
    </div>
  )
}
