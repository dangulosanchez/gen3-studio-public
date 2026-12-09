import type { MapRemovalReportPayload } from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import type { MapRef } from './map-identity'

/**
 * Taking a map back out of the game.
 *
 * Mostly a report, and deliberately so. **A map's number is its index** in its
 * group, so only the last one in a group can go — removing any other slides
 * every later map down one and quietly redirects every warp, heal location and
 * script that names them. Nothing in the ROM would complain; a player would
 * walk through a door and arrive somewhere else.
 *
 * So the panel spends its space on what is in the way rather than on a button.
 * Measured across a stock Emerald: of the 34 maps that *could* be removed by
 * position, **32 are still referenced** by something. That is the honest shape
 * of this feature — nearly everything in a shipped game is reachable, and the
 * useful answer is usually "here is what still leads here".
 */
export function RemoveMapPanel({
  mapRef,
  sessionId,
  onRemoved
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onRemoved: () => void
}): React.JSX.Element | null {
  const api = requireStudioApi()
  const [report, setReport] = useState<MapRemovalReportPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)

  // Not reset here: the panel is keyed on the map in `MapPanels`, so opening
  // another one remounts it and the initial state above *is* the reset.
  // Disarming in an effect would render one frame still armed for the map that
  // was just left, on a button that removes things.
  useEffect(() => {
    let live = true
    void api
      .describeMapRemoval({ sessionId, group: mapRef.group, number: mapRef.number })
      .then((result) => {
        if (live) setReport(result)
      })
      .catch((cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      live = false
    }
  }, [api, sessionId, mapRef.group, mapRef.number])

  if (error) return <p className="map-note map-note--error">{error}</p>
  if (!report) return null

  async function remove(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const preview = await api.previewMapRemove({
        sessionId,
        group: mapRef.group,
        number: mapRef.number
      })
      await api.applyChangeSet(sessionId, preview.id)
      onRemoved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setArmed(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="remove-map">
      <span className="eyebrow">Remove this map</span>

      {report.canRemove ? (
        <>
          <p className="crud-command-note">
            Nothing in this ROM leads to {report.group}.{report.number}, and it is the last map in
            its group — so removing it renumbers nothing. Its header and events stay in the ROM as
            unused bytes; reclaiming those is a separate job.
          </p>
          {armed ? (
            <div className="event-editor-actions">
              <button
                className="button button--quiet"
                disabled={busy}
                onClick={() => setArmed(false)}
                type="button"
              >
                Keep it
              </button>
              <button
                className="button button--danger"
                disabled={busy}
                onClick={() => void remove()}
                type="button"
              >
                Remove {report.group}.{report.number}
              </button>
            </div>
          ) : (
            <button className="button button--quiet" onClick={() => setArmed(true)} type="button">
              Remove this map…
            </button>
          )}
        </>
      ) : (
        <>
          <p className="crud-command-note">{report.blockedReason}</p>
          {report.references.length > 0 ? (
            <ul className="tileset-missing">
              {report.references.slice(0, 8).map((reference) => (
                <li key={`${reference.kind}:${reference.describedBy}`}>{reference.describedBy}</li>
              ))}
              {report.references.length > 8 ? (
                <li className="crud-command-note">and {report.references.length - 8} more</li>
              ) : null}
            </ul>
          ) : null}
        </>
      )}
    </div>
  )
}
