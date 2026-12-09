import React, { useEffect, useState } from 'react'
import type { ProjectScriptView as ScriptViewPayload } from '@gen3/contracts'
import { requireStudioApi } from '@renderer/studio-api'
import { highlightPoryLine } from '../scripts/pory-highlight'
import type { MapRef } from './map-identity'

/**
 * A project's script, read in the row that runs it.
 *
 * Measured on this project's own maps: 79% of scripted events are one message,
 * and those are edited in the box above without any of this. The rest are the
 * interesting ones — a branch, a scene, a trainer with an approach — and for
 * those the events list could say what they were and not show them. The button
 * walked you out of the map into a file, which is the right way in when you
 * mean to rewrite something and far too much when you want to know what a
 * branch checks.
 *
 * Read-only on purpose. The words are edited above, where a message is a text
 * box rather than a line of source; rewriting the *shape* of a script is what
 * the Scripts workspace is for, and the link to it is here. Between those two
 * there is no third thing this should be.
 *
 * Following a `goto` stays here rather than opening anything, with the way back
 * kept — reading a branching script means going three deep and coming out, and
 * a viewer that loses your place makes you find it again each time.
 */
export function ProjectScriptView({
  mapRef,
  sessionId,
  kind,
  index,
  onOpenFile
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly kind: 'object' | 'coord' | 'background'
  readonly index: number
  /** Hand the whole file to the Scripts workspace, at this label. */
  readonly onOpenFile?: (label: string) => void
}): React.JSX.Element {
  const api = requireStudioApi()
  const [view, setView] = useState<ScriptViewPayload | null>(null)
  const [trail, setTrail] = useState<readonly string[]>([])
  const [error, setError] = useState<string | null>(null)

  const label = trail[trail.length - 1] ?? ''

  useEffect(() => {
    let live = true
    void api
      .readProjectScriptView({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        ...(label === '' ? { kind, index } : { label })
      })
      .then((result) => {
        if (live) setView(result)
      })
      .catch((cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      live = false
    }
  }, [api, sessionId, mapRef.group, mapRef.number, kind, index, label])

  if (error !== null) return <p className="map-note map-note--error">{error}</p>
  if (view === null) return <p className="crud-command-note">Reading…</p>
  if (view.status !== 'ready') return <p className="crud-command-note">{view.reason}</p>

  return (
    <div className="project-script">
      <div className="project-script__head">
        {trail.length > 0 ? (
          <button
            className="button button--quiet"
            onClick={() => setTrail(trail.slice(0, -1))}
            type="button"
          >
            ← Back
          </button>
        ) : null}
        <code className="project-script__label">{view.label}</code>
        <span className="project-script__where">
          {view.file}:{view.line}
        </span>
        {onOpenFile ? (
          <button
            className="button button--quiet"
            onClick={() => onOpenFile(view.label)}
            type="button"
          >
            Open in Scripts
          </button>
        ) : null}
      </div>

      {/* The file's own bytes. Assembly gets the same colouring: it is wrong
          about a few words and right about strings, comments and labels, which
          is most of what colour is for here. */}
      <pre className="project-script__body">
        {view.text.split('\n').map((line, at) => (
          <div className="line" key={at}>
            {highlightPoryLine(line).map((span, position) => (
              <span className={`pory-hl-${span.kind}`} key={position}>
                {span.text}
              </span>
            ))}
            {line.length === 0 ? ' ' : null}
          </div>
        ))}
      </pre>

      {view.reaches.length > 0 ? (
        <div className="project-script__reaches">
          <span className="eyebrow">Goes to</span>
          {view.reaches.map((reach) => (
            <button
              className={
                reach.isText
                  ? 'button button--quiet project-script__reach is-text'
                  : 'button button--quiet project-script__reach'
              }
              key={reach.label}
              onClick={() => setTrail([...trail, reach.label])}
              // Worth knowing before the click: a label another file declares
              // is shared, and reading it here is reading somebody else's.
              title={reach.here ? 'Declared in this same file' : 'Declared in another file'}
              type="button"
            >
              {reach.label}
              {reach.here ? null : <span className="project-script__elsewhere"> ·</span>}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
